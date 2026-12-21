"""Local production workflow and scenario calculations."""

import base64
import binascii
import re
from uuid import uuid4

from datetime import date, datetime, timedelta, timezone

from demo import FIXTURE, INTEGRATIONS, STATE, read_campaign, save_campaign

TODAY = date(2026, 4, 7)
MILESTONES = (
    ("artwork", "Artwork due", "Creative lead", -1),
    ("proofs", "Proofs", "Production coordinator", 2),
    ("approved", "Approved", "Account lead", 4),
    ("printing", "Printing", "Print coordinator", 7),
    ("install", "Install", "Field supervisor", 10),
    ("photos", "Photos", "Field photographer", 13),
    ("recap", "Recap", "Campaign strategist", 16),
    ("invoiced", "Invoiced", "Finance coordinator", 19),
)
TASK_IDS = {row[0] for row in MILESTONES}
ALLOCATION = (
    ("Billboards", 12000),
    ("Wild postings", 6500),
    ("Production", 3500),
    ("Installation and photos", 2500),
)


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_campaign():
    try:
        return read_campaign(STATE), True
    except FileNotFoundError:
        return read_campaign(FIXTURE), False


def is_overdue(task):
    return task["completed_at"] is None and date.fromisoformat(task["due"]) < TODAY


def snapshot(campaign):
    workflow = campaign.get("production", {})
    submissions = review_records(workflow)
    latest = {record["task_id"]: record for record in submissions}
    tasks = [
        {
            **task,
            "status": task_status(task, latest.get(task["id"])),
            "revision": task.get("revision", workflow.get("id", "")),
            "feedback": (latest.get(task["id"]) or {}).get("reason", ""),
            "days_overdue": (TODAY - date.fromisoformat(task["due"])).days
            if is_overdue(task) else 0,
        }
        for task in workflow.get("tasks", [])
    ]
    return {
        "campaign": {key: campaign[key] for key in (
            "brand", "campaign", "markets", "formats", "duration_weeks", "budget"
        )},
        "scenario_date": TODAY.isoformat(),
        "tasks": tasks,
        "submissions": submissions,
        "history": workflow.get("history", []),
        "executions": workflow.get("executions", []),
        "outputs": workflow.get("outputs", []),
        "allocation": ALLOCATION,
        "integrations": INTEGRATIONS,
    }


def check_deadlines(campaign, workflow, now):
    artwork = next(task for task in workflow["tasks"] if task["id"] == "artwork")
    if not is_overdue(artwork):
        return "No incomplete overdue artwork."
    if workflow["outputs"]:
        return "Artwork outputs already generated for this scenario."
    days = (TODAY - date.fromisoformat(artwork["due"])).days
    elapsed = f"{days} {'day' if days == 1 else 'days'} overdue"
    identity = f"{campaign['brand']} / {campaign['campaign']}"
    context = f"{identity}\nMilestone: {artwork['name']}\nDeadline: {artwork['due']} ({elapsed})"
    workflow["outputs"] = [
        {
            "channel": "Slack alert",
            "created_at": now,
            "label": "SIMULATED",
            "body": f"{context}\nCreative lead: confirm the delivery ETA and flag any blockers.",
        },
        {
            "channel": "Gmail follow-up draft",
            "created_at": now,
            "label": "SIMULATED",
            "body": (
                f"Subject: Artwork follow-up for {identity}\n\n{context}\n\n"
                "Please share the final artwork or confirm the revised delivery date."
            ),
        },
    ]
    return "Generated one simulated Slack alert and one simulated Gmail draft."


PERSONA_ACTIONS = {"submit": "Team member", "approve": "Admin", "reject": "Admin", "reopen": "Admin"}


def apply_action(action, task_id=None, details=None, *, actor=None):
    if action in PERSONA_ACTIONS and actor != PERSONA_ACTIONS[action]:
        raise ValueError("The active demo persona cannot perform this action.")
    if action == "reset":
        campaign = read_campaign(FIXTURE)
        save_campaign(campaign, reset=True)
        return campaign, "Scenario reset. Activity log retained."

    campaign, exists = load_campaign()
    workflow = campaign.get("production")
    now = timestamp()
    if action == "signed-deal":
        if workflow is not None:
            return campaign, "Signed deal already recorded. Existing milestones retained."
        campaign["production"] = {
            "id": uuid4().hex,
            "tasks": [
                {
                    "id": task_id, "name": name, "role": role,
                    "due": (TODAY + timedelta(days=offset)).isoformat(),
                    "completed_at": None,
                }
                for task_id, name, role, offset in MILESTONES
            ],
            "history": [],
            "executions": [
                {"action": "Signed-deal simulation", "at": now,
                 "result": "Created eight production milestones.", "generated": 0}
            ],
            "outputs": [],
        }
        message = "Signed deal simulated. Eight production milestones created."
    elif workflow is None:
        raise ValueError("Simulate a signed deal in Demo controls first.")
    elif action == "deadline-check":
        before = len(workflow["outputs"])
        message = check_deadlines(campaign, workflow, now)
        workflow["executions"].append({
            "action": "Deadline check", "at": now, "result": message,
            "generated": len(workflow["outputs"]) - before,
        })
    else:
        task = next(task for task in workflow["tasks"] if task["id"] == task_id)
        message = transition(workflow, task, action, details or {}, now, campaign["campaign"], actor)

    save_campaign(campaign, reset=exists)
    return campaign, message


MAX_FILE = 10 * 1024**2
MAX_TOTAL = 25 * 1024**2
MAX_REQUEST = 36 * 1024**2


def task_status(task, latest):
    if task["completed_at"]:
        return "Completed"
    if latest and latest["status"] in ("Pending approval", "Changes required"):
        return latest["status"]
    return "Overdue" if is_overdue(task) else "Pending"


def review_records(workflow):
    decisions = {decision["id"]: decision for decision in workflow.get("decisions", [])}
    return [
        {**submission, **decisions.get(submission["id"], {"status": "Pending approval"})}
        for submission in workflow.get("submissions", [])
    ]


def evidence_type(data):
    if (len(data) >= 45 and data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
            and data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")):
        return "image/png", "png"
    if len(data) > 16 and data.startswith(b"\xff\xd8\xff") and data.endswith(b"\xff\xd9"):
        return "image/jpeg", "jpg"
    if (len(data) >= 20 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
            and int.from_bytes(data[4:8], "little") == len(data) - 8
            and data[12:16] in (b"VP8 ", b"VP8L", b"VP8X")):
        return "image/webp", "webp"
    if re.match(rb"%PDF-[12]\.[0-9][\r\n]", data) and data.rstrip().endswith(b"%%EOF"):
        return "application/pdf", "pdf"
    raise ValueError("Evidence must have a valid JPEG, PNG, WebP, or PDF signature.")


def validate_evidence(files):
    if not isinstance(files, list) or not 1 <= len(files) <= 5:
        raise ValueError("Attach one to five evidence files.")
    metadata, blobs = [], {}
    total = 0
    for file in files:
        if not isinstance(file, dict) or set(file) != {"name", "data"}:
            raise ValueError("Invalid evidence entry.")
        name, encoded = file["name"], file["data"]
        if (not isinstance(name, str) or not 1 <= len(name) <= 180
                or name in (".", "..") or not name.isprintable()
                or any(char in name for char in ("/", chr(92), ":"))):
            raise ValueError("Invalid attachment filename.")
        if not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_FILE + 2) // 3):
            raise ValueError("Evidence files must be at most 10 MiB each.")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error) as error:
            raise ValueError("Invalid attachment encoding.") from error
        total += len(data)
        if len(data) > MAX_FILE or total > MAX_TOTAL:
            raise ValueError("Evidence limits are 10 MiB per file and 25 MiB per submission.")
        mime, suffix = evidence_type(data)
        allowed = {"jpg", "jpeg"} if suffix == "jpg" else {suffix}
        if name.rsplit(".", 1)[-1].lower() not in allowed:
            raise ValueError("Attachment extension does not match its supported content type.")
        attachment_id = uuid4().hex
        metadata.append({"id": attachment_id, "name": name, "mime": mime,
                         "size": len(data), "filename": f"{attachment_id}.{suffix}"})
        blobs[attachment_id] = encoded
    return metadata, blobs


def transition(workflow, task, action, details, now, campaign_name, actor):
    task_id = task["id"]
    versions = [record for record in review_records(workflow) if record["task_id"] == task_id]
    latest = versions[-1] if versions else None
    status = task_status(task, latest)
    if details.get("revision") != task.get("revision", workflow.get("id", "")):
        raise ValueError("The milestone changed. Reload before trying again.")
    reason = ""
    feedback = ""
    if action == "submit":
        if status not in ("Pending", "Overdue", "Changes required"):
            raise ValueError("This milestone cannot accept a submission now.")
        attachments, blobs = validate_evidence(details["files"])
        submission = {
            "id": uuid4().hex, "task_id": task_id, "version": len(versions) + 1,
            "campaign": campaign_name,
            "submitted_at": now, "notes": details["notes"].strip(), "attachments": attachments,
        }
        # Evidence and workflow changes publish together in one atomic state write.
        workflow.setdefault("submissions", []).append(submission)
        workflow.setdefault("evidence", {}).update(blobs)
        event = "resubmit" if status == "Changes required" else "submit"
        message = "Evidence submitted for approval."
    elif action in ("approve", "reject"):
        if status != "Pending approval" or latest["id"] != details["submission_id"]:
            raise ValueError("Only the current pending submission can be reviewed.")
        reason = details.get("reason", "").strip()
        feedback = details.get("feedback", "").strip() if action == "approve" else ""
        if action == "reject" and not reason:
            raise ValueError("Enter a rejection reason.")
        workflow.setdefault("decisions", []).append({
            "id": latest["id"], "decided_at": now, "actor": actor,
            "status": "Approved" if action == "approve" else "Changes required",
            "reason": reason,
            **({"feedback": feedback} if feedback else {}),
        })
        if action == "approve":
            task["completed_at"] = now
        event = action
        message = "Milestone approved and completed." if action == "approve" else "Changes requested."
    elif action == "reopen" and status == "Completed":
        task["completed_at"] = None
        event, message = "reopen", "Milestone reopened. New evidence is required."
    else:
        raise ValueError("This milestone transition is unavailable.")

    task["revision"] = uuid4().hex
    workflow["history"].append({
        "task_id": task_id, "name": task["name"], "action": event,
        "at": now, "scenario_date": TODAY.isoformat(), "actor": actor,
        **({"reason": reason} if reason else {}),
        **({"feedback": feedback} if feedback else {}),
    })
    return message


def attachment_content(campaign, submission_id, attachment_id):
    workflow = campaign.get("production", {})
    for submission in workflow.get("submissions", []):
        if submission["id"] != submission_id:
            continue
        for attachment in submission["attachments"]:
            if attachment["id"] == attachment_id:
                return attachment, base64.b64decode(workflow["evidence"][attachment_id], validate=True)
    return None
