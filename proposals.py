"""Local proposal template and versioned review for campaign documents."""

import re
from copy import deepcopy
from html import escape
from uuid import uuid4

from demo import save_campaign
from invoices import invoice_content, money, pricing, reminder_content
from production import timestamp
from recaps import embedded_evidence, recap_content, social_content

TITLES = {"proposal": "Proposal", "invoice": "Invoice", "reminder": "Payment reminder",
          "recap": "Campaign recap", "social": "Instagram caption"}
EDITABLE_FIELDS = {
    "proposal": {"narrative", "objective", "scope", "deliverables"},
    "invoice": {"billing_contact", "billing_address", "invoice_description", "payment_terms",
                "payment_instructions", "notes"},
    "reminder": {"subject", "message"}, "recap": {"narrative", "summary", "description"},
    "social": {"caption"},
}
REQUIRED_FIELDS = {
    "proposal": {"narrative", "objective", "scope", "deliverables"},
    "invoice": set(), "reminder": {"subject", "message"}, "recap": {"narrative"}, "social": {"caption"},
}
FIELD_LIMITS = {
    "subject": 200, "objective": 1000, "scope": 1000, "deliverables": 1000,
    "billing_contact": 700, "billing_address": 700, "invoice_description": 700,
    "payment_terms": 700, "payment_instructions": 700, "summary": 1000, "description": 1000,
}
TEAM_ACTIONS = {"document-generate", "document-save", "document-submit",
                "document-create-invoice", "document-refresh-recap", "document-regenerate"}
ACTIONS = TEAM_ACTIONS | {"document-approve", "document-reject"}
EDITABLE = {"Draft", "Changes required"}
OBJECTIVE = "Introduce the collection and increase brand visibility through outdoor placements."
DELIVERABLES = ("Billboard placements", "Wild postings", "Production and installation coordination",
                "Installation photography", "Campaign recap")


def proposal_content(campaign):
    return {
        "fields": {
            "narrative": ("Billboards provide broad visibility, with wild postings reinforcing the "
                          "collection at street level in the target markets."),
            "objective": OBJECTIVE,
            "scope": (f"{campaign['duration_weeks']} weeks across "
                      f"{' and '.join(campaign['markets'])} using {' and '.join(campaign['formats'])}."),
            "deliverables": "\n".join(DELIVERABLES),
        },
        "pricing": pricing(campaign),
        "sections": [
            {"title": "Assumptions and open items", "items": [
                "Pricing reflects the illustrative campaign allocation. Inventory, placement counts and booking dates are unconfirmed.",
                "Supplier rates, reach estimates, client commitments and final terms require human confirmation.",
            ]},
        ],
    }


def build_content(kind, campaign, records):
    if kind == "proposal":
        content = proposal_content(campaign)
        tasks = campaign.get("production", {}).get("tasks", [])
        if tasks:
            content["sections"].append({"title": "Local production schedule", "items": [
                f"{task['name']} · planned {task['due']}" for task in tasks
            ]})
    elif kind == "invoice":
        content = invoice_content(campaign)
    elif kind == "reminder":
        content = reminder_content(records.get("invoice"))
    elif kind == "recap":
        content = recap_content(campaign, DELIVERABLES)
    else:
        content = social_content(campaign)

    if kind == "reminder":
        source = records["invoice"]
        version = source["local_invoice"]["version"]
        content["campaign"] = next(item["campaign"] for item in source["versions"] if item["version"] == version)
    else:
        content["campaign"] = {
            "brand": campaign["brand"], "name": campaign["campaign"],
            "markets": campaign["markets"], "formats": campaign["formats"],
            "duration_weeks": campaign["duration_weeks"], "objective": OBJECTIVE,
            "schedule": (
                "Dates below refer to the local production milestone schedule. Campaign flight dates require confirmation."
                if kind == "recap" else "Specific flight dates and placement schedule require confirmation."
            ),
        }
    return content


def is_identifier(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value) is not None


def validate_text(value, limit, required=False):
    if (not isinstance(value, str) or len(value) > limit
            or any((ord(char) < 32 and char not in "\n\r\t") or 0xD800 <= ord(char) <= 0xDFFF
                   for char in value)):
        raise ValueError(f"Use valid text up to {limit:,} characters.")
    if required and not value.strip():
        raise ValueError("Complete the required text before submitting.")


def validate_action(request):
    action, kind = request["action"], request.get("kind")
    if not isinstance(kind, str) or kind not in TITLES:
        raise ValueError("Unknown document workflow.")
    keys = {"action", "kind"}
    if action != "document-generate":
        keys.update(("record_id", "revision"))
        if not all(is_identifier(request.get(key)) for key in ("record_id", "revision")):
            raise ValueError("Invalid document reference.")
    if action in ("document-save", "document-submit"):
        keys.add("fields")
        fields = request.get("fields")
        if not isinstance(fields, dict) or set(fields) != EDITABLE_FIELDS[kind]:
            raise ValueError("Only the displayed narrative fields can be edited.")
        for name, value in fields.items():
            validate_text(value, FIELD_LIMITS.get(name, 4000),
                          action == "document-submit" and name in REQUIRED_FIELDS[kind])
            if name == "subject" and ("\n" in value or "\r" in value):
                raise ValueError("Enter a single-line subject.")
    if action in ("document-approve", "document-reject", "document-create-invoice"):
        keys.add("version")
        if type(request.get("version")) is not int or request["version"] < 1:
            raise ValueError("Invalid submitted version.")
    if action in ("document-approve", "document-reject"):
        keys.add("comment")
        validate_text(request.get("comment"), 2000, action == "document-reject")
    if set(request) != keys:
        raise ValueError("Unexpected document fields.")


def apply_document(campaign, exists, action, request, actor):
    if actor != ("Team member" if action in TEAM_ACTIONS else "Admin"):
        raise ValueError("Switch to the appropriate demo persona for this action.")
    workflow = campaign.setdefault("documents", {"records": {}, "activity": []})
    records = workflow["records"]
    kind = request["kind"]
    title, now = TITLES[kind], timestamp()
    record = records.get(kind)
    notification = None

    if action == "document-generate":
        if record:
            raise ValueError("A local record already exists. Reload to view it.")
        content = build_content(kind, campaign, records)
        record = {"id": uuid4().hex, "kind": kind, "status": "Draft", "draft": content,
                  "versions": [], "decisions": []}
        records[kind] = record
        message = f"{title} draft prepared locally."
    else:
        if (not record or record["id"] != request["record_id"]
                or record["revision"] != request["revision"]):
            raise ValueError("This record changed. Reload before trying again.")
        status = record["status"]
        latest = record["versions"][-1] if record["versions"] else None

        if action in ("document-save", "document-submit"):
            if status not in EDITABLE:
                raise ValueError("Only editable drafts can be saved or submitted.")
            record["draft"]["fields"] = dict(request["fields"])
            if action == "document-submit":
                version = len(record["versions"]) + 1
                record["versions"].append({
                    **deepcopy(record["draft"]), "version": version,
                    "submitted_at": now, "actor": actor,
                })
                record["status"] = "Pending approval"
                notification = ("Admin", f"{title} {'resubmitted' if version > 1 else 'submitted'}", version)
                message = f"{notification[1]} for approval (v{version})."
            else:
                message = f"{title} draft saved."
        elif action == "document-regenerate":
            if status not in EDITABLE or record.get("local_invoice"):
                raise ValueError("Only the current editable draft can be regenerated.")
            content = build_content(kind, campaign, records)
            if kind == "invoice":
                for name in ("billing_contact", "billing_address", "payment_terms", "payment_instructions", "notes"):
                    content["fields"][name] = record["draft"]["fields"].get(name, "")
            record["draft"] = content
            message = f"{title} draft regenerated from local campaign data."
        elif action == "document-refresh-recap":
            if kind != "recap" or status not in EDITABLE:
                raise ValueError("Only an editable recap can refresh production evidence.")
            fields = record["draft"]["fields"]
            record["draft"] = build_content(kind, campaign, records)
            record["draft"]["fields"] = fields
            message = "Recap updated from current production records."
        elif action == "document-create-invoice":
            if (kind != "invoice" or status != "Approved" or record.get("local_invoice")
                    or not latest or latest["version"] != request["version"]
                    or version_status(record, latest["version"]) != "Approved"):
                raise ValueError("Create the local invoice from the latest approved version only once.")
            record["local_invoice"] = {
                "reference": "FF-SIM-" + record["id"].upper(), "version": latest["version"],
                "at": now, "actor": actor,
            }
            message = "Local simulated invoice created. No QuickBooks transaction was made."
        else:
            post_approval = action == "document-reject" and status == "Approved"
            if (not latest or latest["version"] != request["version"]
                    or (status != "Pending approval" and not post_approval)):
                raise ValueError("Only the exact current version can be reviewed.")
            approved = action == "document-approve"
            comment = request["comment"].strip()
            if not approved and not comment:
                raise ValueError("Enter a reason for the requested changes.")
            if post_approval:
                if record.get("local_invoice"):
                    raise ValueError("A created local invoice cannot be revised or replaced.")
                if version_status(record, latest["version"]) != "Approved":
                    raise ValueError("This version has no current approval.")
                record["draft"] = deepcopy(latest)
                for key in ("version", "submitted_at", "actor"):
                    del record["draft"][key]
            record["status"] = "Approved" if approved else "Changes required"
            record.setdefault("change_requests" if post_approval else "decisions", []).append({
                "version": latest["version"], "status": record["status"], "actor": actor, "at": now,
                "comment": comment,
            })
            message = f"{title} v{latest['version']} " + (
                "approved." if approved else "returned for changes after approval." if post_approval
                else "returned for changes.")
            notification = ("Team member", f"{title} {'approved' if approved else 'changes requested'}",
                            latest["version"])

    record["revision"] = uuid4().hex
    workflow["activity"].append({
        "kind": kind, "record_id": record["id"], "at": now, "actor": actor, "message": message,
    })
    if notification:
        recipient, label, version = notification
        campaign_name = record["draft"]["campaign"]["brand"]
        campaign.setdefault("outreach", {}).setdefault("notifications", []).append({
            "id": uuid4().hex, "persona": recipient, "title": label, "company": campaign_name,
            "workflow": kind, "record_id": record["id"], "version": version,
            "status": record["status"], "at": now, "read": False,
        })
    save_campaign(campaign, reset=exists)
    return message


def version_status(record, version):
    return next((decision["status"] for decision in record["decisions"]
                 if decision["version"] == version), "Pending approval")


def document_snapshot(campaign):
    workflow = campaign.get("documents", {})
    return {"records": workflow.get("records", {}), "activity": workflow.get("activity", [])}


def document_download(campaign, kind, record_id, target):
    record = document_snapshot(campaign)["records"].get(kind)
    if not record or record["id"] != record_id:
        return None
    local = record.get("local_invoice")
    if target.startswith("draft-"):
        if record["status"] not in EDITABLE or target[6:] != record["revision"]:
            return None
        content, label = record["draft"], "DRAFT - NOT APPROVED"
    else:
        content = next((item for item in record["versions"] if str(item["version"]) == target), None)
        if not content:
            return None
        status = version_status(record, content["version"])
        label = {
            "Approved": "APPROVED · LOCAL DEMO", "Pending approval": "DRAFT - NOT APPROVED · PENDING REVIEW",
            "Changes required": "CHANGES REQUIRED - NOT APPROVED",
        }[status]
        if any(request["version"] == content["version"] for request in record.get("change_requests", [])):
            label = "HISTORICALLY APPROVED · CHANGES LATER REQUESTED"
        if local and local["version"] == content["version"]:
            label = "LOCALLY CREATED SIMULATED INVOICE · " + local["reference"]
    return render_document(campaign, kind, content, label).encode("utf-8")


def render_document(campaign, kind, content, label):
    brief = content["campaign"]
    title = escape(TITLES[kind])
    parts = [f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<title>{title} · {escape(brief['name'])}</title>
<style>body{{font:16px/1.55 system-ui,sans-serif;color:#17241c;margin:2rem auto;max-width:48rem;padding:0 1rem}}
h1,h2{{line-height:1.2}}h2{{font-size:1.18rem;margin-top:1.5rem}}header{{border-bottom:1px solid #b4c3b8}}
small{{color:#405248}}dd{{margin:0 0 .5rem}}dt{{font-weight:650}}p{{white-space:pre-wrap;overflow-wrap:anywhere}}
img{{display:block;max-width:100%;max-height:24rem}}table{{width:100%;border-collapse:collapse}}
th,td{{padding:.4rem;border-bottom:1px solid #cad5cd;text-align:left}}td{{text-align:right}}
@media print{{body{{margin:0}}.screen-only{{display:none}}figure,tr{{break-inside:avoid}}}}</style></head><body>
<header><p><strong>{escape(label)}</strong></p><h1>{title}</h1>
<p>{escape(brief['brand'])} · {escape(brief['name'])}</p>
<p><small>Fieldframe local demonstration · no external delivery or service connection.</small></p></header>
<p class="screen-only"><small>Narrative fields can be edited in the browser for printing or in the saved HTML source for reuse. Local edits do not change the Fieldframe approval record.</small></p>"""]
    if "version" in content:
        parts.append(f"<p>Version {content['version']} · Submitted {escape(content['submitted_at'])} (UTC)</p>")
    parts.append("<h2>Campaign context</h2><dl>")
    for name, value in (("Objective", content["fields"].get("objective", brief["objective"])),
                        ("Markets", ", ".join(brief["markets"])),
                        ("Formats", ", ".join(brief["formats"])), ("Duration", f"{brief['duration_weeks']} weeks"),
                        ("Schedule", brief["schedule"])):
        parts.append(f"<dt>{name}</dt><dd>{escape(value)}</dd>")
    parts.append("</dl>")
    for name, value in content["fields"].items():
        if name == "objective":
            continue
        field_title = name.replace("_", " ").capitalize()
        parts.append(f'<h2>{escape(field_title)}</h2><p contenteditable="plaintext-only">{escape(value or "Not provided")}</p>')
    if budget := content.get("pricing"):
        parts.append('<h2>Campaign pricing</h2><table><thead><tr><th scope="col">Line item</th><th scope="col">Amount</th></tr></thead><tbody>')
        for row in budget["items"]:
            parts.append(f"<tr><th scope=\"row\">{escape(row['label'])}</th><td>{money(row['minor'])}</td></tr>")
        parts.append(f"<tr><th scope=\"row\">Campaign total</th><td>{money(budget['total_minor'])}</td></tr></tbody></table>")
    for section in content["sections"]:
        if "deliverables" in content["fields"] and section["title"] == "Planned deliverables":
            continue
        parts.append(f"<h2>{escape(section['title'])}</h2><ul>")
        parts.extend(f"<li>{escape(item)}</li>" for item in section["items"])
        parts.append("</ul>")
    if "evidence" in content:
        parts.append("<h2>Approved milestone evidence</h2>")
        if not content["evidence"]:
            parts.append("<p>No approved files are recorded in this recap.</p>")
        for file, data_url in embedded_evidence(campaign, content["evidence"]):
            caption = f"{escape(file['milestone'])} · {escape(file['name'])}"
            if data_url:
                parts.append(f'<figure><img alt="{caption}" src="{data_url}"><figcaption>{caption}</figcaption></figure>')
            else:
                parts.append(f"<p>{caption} · file identified, available in Fieldframe.</p>")
    parts.append("</body></html>")
    return "".join(parts)
