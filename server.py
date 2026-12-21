"""Serve Fieldframe locally or as a restricted hosted demo."""

import base64
import hmac
import json
import os
import re
from http.server import BaseHTTPRequestHandler, HTTPServer
from uuid import uuid4

from demo import ROOT, activity_logger, initialize_campaign
from leads import ACTIONS as LEAD_ACTIONS, apply_lead_action, snapshot_leads, validate_action as validate_lead_action
from outreach import (
    ACTIONS as OUTREACH_ACTIONS, NOTIFICATION_ACTIONS, apply_outreach, mark_notifications,
    notifications_for, snapshot_outreach, validate_action as validate_outreach_action,
    validate_notification_action,
)
from proposals import (
    ACTIONS as DOCUMENT_ACTIONS, apply_document, document_download, document_snapshot,
    validate_action as validate_document_action,
)
from production import (
    MAX_REQUEST, PERSONA_ACTIONS, TASK_IDS, apply_action, attachment_content, load_campaign, snapshot,
)

ADDRESS = ("127.0.0.1", 8000)
HOST = f"{ADDRESS[0]}:{ADDRESS[1]}"
ORIGIN = f"http://{HOST}"
ASSETS = {
    "/": ("index.html", "text/html"),
    "/styles.css": ("styles.css", "text/css"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
    "/app.js": ("app.js", "text/javascript"),
}


def server_configuration():
    mode = os.environ.get("FIELDFRAME_HOSTED", "0")
    if mode == "0" and "RENDER" not in os.environ:
        return ADDRESS, HOST, ORIGIN, None
    if mode != "1":
        raise SystemExit("Hosted startup requires FIELDFRAME_HOSTED=1.")

    port = os.environ.get("PORT", "")
    origin = os.environ.get("FIELDFRAME_ORIGIN", "")
    username = os.environ.get("FIELDFRAME_DEMO_USERNAME", "")
    password = os.environ.get("FIELDFRAME_DEMO_PASSWORD", "")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        raise SystemExit("Hosted startup requires a valid PORT.")
    label = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
    match = re.fullmatch(rf"https://({label}(?:\.{label})+)", origin)
    if not match or len(match[1]) > 253:
        raise SystemExit("FIELDFRAME_ORIGIN must be a canonical HTTPS origin with a lowercase DNS hostname.")
    if (not re.fullmatch(r"[!-~]+", username) or ":" in username
            or not re.fullmatch(r"[!-~]+", password)):
        raise SystemExit("Hosted startup requires valid FIELDFRAME_DEMO_USERNAME and FIELDFRAME_DEMO_PASSWORD.")
    credentials = base64.b64encode(f"{username}:{password}".encode("ascii"))
    return ("0.0.0.0", int(port)), match[1], origin, credentials


class FieldframeHandler(BaseHTTPRequestHandler):
    def parse_request(self):
        if not super().parse_request():
            return False
        credentials = self.server.demo_credentials
        if credentials is None:
            return True
        # Render terminates TLS at the public edge. Forwarded headers are ignored.
        if self.headers.get_all("Host") != [self.server.allowed_host]:
            self.json_reply(400, {"error": f"Open {self.server.origin} directly."})
            return False
        origins = self.headers.get_all("Origin")
        if origins is not None and origins != [self.server.origin]:
            self.json_reply(403, {"error": "Use the configured Fieldframe page."})
            return False
        values = self.headers.get_all("Authorization") or []
        scheme, _, token = values[0].partition(" ") if len(values) == 1 else ("", "", "")
        if (scheme.lower() == "basic" and token.isascii()
                and hmac.compare_digest(token.encode("ascii"), credentials)):
            return True
        self.reply(401, b"Authentication required.", "text/plain")
        return False

    def reply(self, status, body, content_type):
        self.send_response(status)
        if status == 401:
            self.send_header("WWW-Authenticate", 'Basic realm="Fieldframe demo"')
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", (
            "default-src 'self'; object-src 'none'; base-uri 'none'; "
            "img-src 'self' blob:; frame-ancestors 'none'; form-action 'none'"
        ))
        self.end_headers()
        self.wfile.write(body)

    def json_reply(self, status, data):
        self.reply(status, json.dumps(data).encode("utf-8"), "application/json")

    def do_GET(self):
        if self.headers.get_all("Host") != [self.server.allowed_host]:
            self.json_reply(400, {"error": f"Open {self.server.origin} directly."})
            return

        try:
            if self.path == "/api/state":
                campaign, _ = load_campaign()
                self.json_reply(200, self.workspace_state(campaign))
            elif match := re.fullmatch(r"/api/evidence/([0-9a-f]{32})/([0-9a-f]{32})", self.path):
                self.send_evidence(*match.groups())
            elif match := re.fullmatch(
                r"/api/documents/(proposal|invoice|recap)/([0-9a-f]{32})/([1-9][0-9]{0,8}|draft-[0-9a-f]{32})",
                self.path
            ):
                self.send_document(*match.groups())
            elif self.path in ASSETS:
                filename, content_type = ASSETS[self.path]
                self.reply(200, (ROOT / "web" / filename).read_bytes(), content_type)
            else:
                self.json_reply(404, {"error": "Page unavailable."})
        except (OSError, ValueError, KeyError, TypeError):
            self.server.activity.exception("Unable to read dashboard data")
            self.json_reply(500, {"error": "Unable to load dashboard data. Check the activity log."})

    def do_POST(self):
        if self.path != "/api/action":
            self.json_reply(404, {"error": "Action endpoint unavailable."})
            return
        if (self.headers.get_all("Host") != [self.server.allowed_host]
                or self.headers.get_all("Origin") != [self.server.origin]):
            self.json_reply(403, {"error": "Actions require the Fieldframe page."})
            return
        try:
            action, task_id, details = self.read_action()
        except (ValueError, OSError) as error:
            self.server.activity.warning("Rejected invalid action request")
            self.json_reply(400, {"error": str(error)})
            return

        persona = self.server.persona
        if (action in PERSONA_ACTIONS or action in OUTREACH_ACTIONS
                or action in DOCUMENT_ACTIONS or action in NOTIFICATION_ACTIONS or action == "switch-persona"):
            if self.headers.get_all("X-Demo-Persona-Context") != [persona["context"]]:
                self.server.activity.warning("%s rejected: stale or missing demo persona context", action)
                self.json_reply(409, {"error": "Demo persona changed or is missing. Refresh the workspace and try again."})
                return
        try:
            if action == "switch-persona":
                campaign, _ = load_campaign()
                next_persona = {"name": details["name"], "context": uuid4().hex}
                notifications = notifications_for(campaign, next_persona["name"])
                self.server.persona = next_persona
                self.json_reply(200, {"persona": next_persona, "notifications": notifications})
                return
            if action in LEAD_ACTIONS:
                campaign, exists = load_campaign()
                message = apply_lead_action(campaign, exists, action, details)
            elif action in OUTREACH_ACTIONS:
                campaign, exists = load_campaign()
                message = apply_outreach(campaign, exists, action, details, persona["name"])
            elif action in DOCUMENT_ACTIONS:
                campaign, exists = load_campaign()
                message = apply_document(campaign, exists, action, details, persona["name"])
            elif action in NOTIFICATION_ACTIONS:
                campaign, exists = load_campaign()
                message = mark_notifications(campaign, exists, details, persona["name"])
            elif action == "reset":
                campaign = initialize_campaign(reset=True)
                message = "Scenario reset. Activity log retained."
            else:
                campaign, message = apply_action(action, task_id, details, actor=persona["name"])
            data = self.workspace_state(campaign)
        except ValueError as error:
            self.server.activity.warning("%s rejected: %s", action, error)
            self.json_reply(409, {"error": str(error)})
            return
        except (OSError, StopIteration, KeyError, TypeError):
            self.server.activity.exception("%s failed", action)
            self.json_reply(500, {"error": "Action could not finish. Reload and check the activity log."})
            return
        self.server.activity.info("%s%s: %s", action, f" {task_id}" if task_id else "", message)
        self.json_reply(200, {"state": data, "message": message})

    def workspace_state(self, campaign):
        return {**snapshot(campaign), "persona": self.server.persona, "leads": snapshot_leads(campaign),
                "outreach": snapshot_outreach(campaign), "documents": document_snapshot(campaign),
                "notifications": notifications_for(campaign, self.server.persona["name"])}

    def read_action(self):
        lengths = self.headers.get_all("Content-Length") or []
        if (self.headers.get("Transfer-Encoding") or len(lengths) != 1
                or self.headers.get_content_type() != "application/json"
                or not lengths[0].isascii() or not lengths[0].isdigit()
                or len(lengths[0]) > 8 or not 0 < int(lengths[0]) <= MAX_REQUEST):
            raise ValueError("Expected a JSON request within the evidence upload limit.")
        size = int(lengths[0])
        body = self.rfile.read(size)
        try:
            request = json.loads(body)
        except (ValueError, RecursionError) as error:
            raise ValueError("Invalid JSON action.") from error
        if len(body) != size or not isinstance(request, dict):
            raise ValueError("Expected an action object.")
        action = request.get("action")
        task_id = request.get("task_id")
        if not isinstance(action, str):
            raise ValueError("Invalid action name.")
        if action in NOTIFICATION_ACTIONS:
            validate_notification_action(request)
            return action, None, request
        if action in DOCUMENT_ACTIONS:
            if size > 32768:
                raise ValueError("Document action exceeds the 32 KiB limit.")
            validate_document_action(request)
            return action, None, request
        if action in OUTREACH_ACTIONS:
            validate_outreach_action(request)
            return action, None, request
        if action in LEAD_ACTIONS:
            validate_lead_action(request)
            return action, None, request
        if action in ("submit", "reopen", "approve", "reject"):
            fields = {"action", "task_id", "revision"}
            required = {
                "submit": {"files", "notes"},
                "reopen": set(),
                "approve": {"submission_id"},
                "reject": {"submission_id", "reason"},
            }[action]
            if action == "approve" and "feedback" in request:
                required.add("feedback")
            revision = request.get("revision")
            if (set(request) != fields | required or not isinstance(task_id, str)
                    or task_id not in TASK_IDS or not isinstance(revision, str)
                    or not re.fullmatch(r"(?:[0-9a-f]{32})?", revision)):
                raise ValueError("Invalid milestone request.")
            for key in ("notes", "reason", "feedback"):
                if key in required and (
                    not isinstance(request[key], str) or len(request[key]) > 4000
                    or any(0xD800 <= ord(char) <= 0xDFFF for char in request[key])
                ):
                    raise ValueError("Notes, reasons and feedback must be valid text up to 4,000 characters.")
            if "submission_id" in required and (
                not isinstance(request["submission_id"], str)
                or not re.fullmatch(r"[0-9a-f]{32}", request["submission_id"])
            ):
                raise ValueError("Invalid submission identifier.")
            return action, task_id, request
        if action == "switch-persona" and set(request) == {"action", "name"}:
            if request["name"] in ("Team member", "Admin"):
                return action, None, request
        if action == "reset" and set(request) == {"action", "confirmed"} and request["confirmed"] is True:
            return action, None, {}
        if action in ("signed-deal", "deadline-check") and set(request) == {"action"}:
            return action, None, {}
        raise ValueError("Unknown action, invalid milestone, or missing reset confirmation.")

    def send_document(self, kind, record_id, target):
        persona = self.server.persona
        if self.headers.get_all("X-Demo-Persona-Context") != [persona["context"]]:
            self.json_reply(403, {"error": "Download from the current Fieldframe workspace."})
            return
        campaign, _ = load_campaign()
        data = document_download(campaign, kind, record_id, target)
        if data is None:
            self.json_reply(404, {"error": "This document version is no longer available. Refresh the workspace."})
            return
        version = "draft" if target.startswith("draft-") else f"v{target}"
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Disposition", f'attachment; filename="fieldframe-{kind}-{version}.html"')
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'none'")
        self.end_headers()
        self.wfile.write(data)
        self.server.activity.info("Local %s HTML prepared (%s) for %s", kind, version, persona["name"])

    def send_evidence(self, submission_id, attachment_id):
        campaign, _ = load_campaign()
        result = attachment_content(campaign, submission_id, attachment_id)
        if result is None:
            self.json_reply(404, {"error": "Evidence unavailable."})
            return
        attachment, data = result
        disposition = "attachment" if attachment["mime"] == "application/pdf" else "inline"
        self.send_response(200)
        self.send_header("Content-Type", attachment["mime"])
        self.send_header("Content-Disposition", f'{disposition}; filename="{attachment["filename"]}"')
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'none'; sandbox")
        self.end_headers()
        self.wfile.write(data)


class LocalServer(HTTPServer):
    # Serialize dashboard actions.
    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(5)
        return connection, address


def main():
    address, allowed_host, origin, credentials = server_configuration()
    try:
        with LocalServer(address, FieldframeHandler) as server:
            server.allowed_host = allowed_host
            server.origin = origin
            server.demo_credentials = credentials
            server.activity = activity_logger()
            server.persona = {"name": "Team member", "context": uuid4().hex}
            print(f"Fieldframe is available at {origin}/", flush=True)
            server.serve_forever()
    except KeyboardInterrupt:
        print("\nFieldframe stopped.")
    except OSError as error:
        raise SystemExit(f"Unable to start Fieldframe: {error}") from error


if __name__ == "__main__":
    main()
