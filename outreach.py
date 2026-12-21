"""Local outreach drafting, versioned review and simulated sending."""

import re
from datetime import datetime, timezone
from uuid import uuid4

from demo import save_campaign
from leads import classify

ACTIONS = {
    "outreach-generate": "Team member",
    "outreach-save": "Team member",
    "outreach-submit": "Team member",
    "outreach-approve": "Admin",
    "outreach-reject": "Admin",
    "outreach-send": "Team member",
}
EDITABLE = ("Draft", "Changes required")


def validate_action(request):
    action = request["action"]
    fields = {"action", "lead_id"}
    if action != "outreach-generate":
        fields |= {"draft_id", "revision"}
    if action in ("outreach-save", "outreach-submit"):
        fields |= {"subject", "message"}
    if action in ("outreach-approve", "outreach-reject", "outreach-send"):
        fields.add("version")
    if action == "outreach-approve" and "feedback" in request:
        fields.add("feedback")
    if action == "outreach-reject":
        fields.add("reason")
    if action == "outreach-send":
        fields.add("confirmed")
    if set(request) != fields:
        raise ValueError("Unexpected fields for the outreach action.")
    for key, pattern in (("lead_id", r"[a-z-]{1,50}"), ("draft_id", r"[0-9a-f]{32}"),
                         ("revision", r"[0-9a-f]{32}")):
        if key in fields and (not isinstance(request[key], str) or not re.fullmatch(pattern, request[key])):
            raise ValueError("Invalid outreach record identifier.")
    for key, limit in (("subject", 240), ("message", 12000), ("feedback", 4000), ("reason", 4000)):
        if key not in fields:
            continue
        value = request[key]
        if (not isinstance(value, str) or len(value) > limit
                or any(0xD800 <= ord(char) <= 0xDFFF or char == "\x00" for char in value)
                or (key != "feedback" and not value.strip())
                or (key == "subject" and ("\n" in value or "\r" in value))):
            raise ValueError(f"Enter valid {key} text within {limit:,} characters.")
    if "version" in fields and (type(request["version"]) is not int or request["version"] < 1):
        raise ValueError("Invalid outreach version.")
    if "confirmed" in fields and request["confirmed"] is not True:
        raise ValueError("Confirm the simulated send first.")


def snapshot_outreach(campaign):
    workflow = campaign.get("outreach", {})
    return {"drafts": list(workflow.get("drafts", {}).values()),
            "activity": [{key: event[key] for key in ("at", "action", "actor", "lead_id", "message")}
                         for event in workflow.get("activity", [])]}


def generate_content(campaign, lead):
    contact = lead["contact"].split()[0]
    last = lead["replies"][-1] if lead["replies"] else None
    if last and last["scenario"] == "interested" and lead["market"] == "Los Angeles" and last["at"]:
        opening = "Thanks for sharing your interest in Los Angeles billboards and wild postings."
    elif last and last["scenario"] == "interested":
        opening = "Thanks for sharing your interest in outdoor placements."
    else:
        opening = "I wanted to share an outdoor campaign idea for your team."
    formats = " and ".join(campaign["formats"])
    return {
        "subject": f"{lead['company']} · Outdoor ideas for {lead['market']}",
        "message": (
            f"Hi {contact},\n\n{opening} Given your role as {lead['role']} at {lead['company']}, "
            f"I thought a {lead['market']} plan for a {lead['industry'].lower()} brand could be relevant.\n\n"
            f"Our fictional {campaign['brand']} {campaign['campaign']} example uses {formats}. "
            f"Would it be useful to discuss which of those formats fits your goals in {lead['market']} "
            "and when an outdoor campaign might make sense?\n\n"
            "Fieldframe demo team"
        ),
    }


def record_activity(workflow, lead, action, actor, now, message, **metadata):
    workflow.setdefault("activity", []).append({
        "at": now, "action": action, "actor": actor, "lead_id": lead["id"], "message": message,
        **metadata,
    })


def check_eligible(campaign, exists, workflow, lead, draft, action, actor, now):
    status, _ = classify(lead)
    if status == "Qualified":
        return
    if action == "outreach-send":
        key = f"{draft['id']}:{draft['revision']}:{status}"
        if not any(event.get("block_key") == key for event in workflow.get("activity", [])):
            record_activity(workflow, lead, "outreach-send-blocked", actor, now,
                            f"Simulated send blocked for {lead['company']}: {status}.", block_key=key)
            save_campaign(campaign, reset=exists)
    raise ValueError(f"Outreach is unavailable for {lead['company']}: {status}.")


def apply_outreach(campaign, exists, action, request, actor):
    if ACTIONS.get(action) != actor:
        raise ValueError("The active demo persona cannot perform this outreach action.")
    lead = campaign.get("leads", {}).get("prospects", {}).get(request["lead_id"])
    if not lead:
        raise ValueError("Prospect unavailable.")
    workflow = campaign.setdefault("outreach", {})
    drafts = workflow.setdefault("drafts", {})
    draft = drafts.get(lead["id"])
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")

    notification = None
    if action == "outreach-generate":
        check_eligible(campaign, exists, workflow, lead, draft, action, actor, now)
        if draft:
            raise ValueError("This prospect already has an outreach record.")
        draft = {
            "id": uuid4().hex, "lead_id": lead["id"], "recipient": lead["email"],
            "status": "Draft", "versions": [], "decisions": [],
            **generate_content(campaign, lead),
        }
        drafts[lead["id"]] = draft
        message = f"Simulated AI-assisted draft generated for {lead['company']}."
    else:
        if (not draft or request["draft_id"] != draft["id"] or request["revision"] != draft["revision"]
                or draft["recipient"] != lead["email"]):
            raise ValueError("The outreach record changed. Refresh before trying again.")
        status = draft["status"]
        if action in ("outreach-save", "outreach-submit"):
            if status not in EDITABLE:
                raise ValueError("Only editable outreach drafts can be changed or submitted.")
            check_eligible(campaign, exists, workflow, lead, draft, action, actor, now)
            content = {key: request[key] for key in ("subject", "message")}
            if action == "outreach-save":
                if all(draft[key] == value for key, value in content.items()):
                    return "The outreach draft is already saved."
                message = f"Outreach draft edits saved for {lead['company']}."
            else:
                version = len(draft["versions"]) + 1
                draft["versions"].append({
                    "version": version, "recipient": draft["recipient"], **content,
                    "submitted_at": now, "actor": actor,
                })
                draft["status"] = "Pending approval"
                verb = "resubmitted" if status == "Changes required" else "submitted"
                message = f"Outreach v{version} {verb} for {lead['company']}."
                notification = ("Admin", "Revised outreach submitted" if status == "Changes required"
                                else "New outreach approval request", version)
            draft.update(content)
        else:
            latest = draft["versions"][-1] if draft["versions"] else None
            expected = "Approved" if action == "outreach-send" else "Pending approval"
            if (status != expected or not latest or latest["version"] != request["version"]
                    or latest["recipient"] != lead["email"]):
                raise ValueError("Only the current eligible outreach version can be reviewed or sent.")
            version = latest["version"]
            if action in ("outreach-approve", "outreach-send"):
                check_eligible(campaign, exists, workflow, lead, draft, action, actor, now)
            if action == "outreach-send":
                decision = draft["decisions"][-1] if draft["decisions"] else None
                if not decision or decision["status"] != "Approved" or decision["version"] != version:
                    raise ValueError("The current outreach version has no matching approval.")
                draft["status"] = "Sent (simulated)"
                draft["delivery"] = {
                    **{key: latest[key] for key in ("version", "recipient", "subject", "message")},
                    "draft_id": draft["id"], "actor": actor, "at": now, "status": "Sent (simulated)",
                }
                message = f"Gmail simulation recorded outreach v{version} for {lead['company']}."
            else:
                approved = action == "outreach-approve"
                draft["status"] = "Approved" if approved else "Changes required"
                key = "feedback" if approved else "reason"
                comment = request.get(key, "").strip()
                draft["decisions"].append({
                    "version": version, "status": draft["status"], "actor": actor, "at": now,
                    **({key: comment} if comment else {}),
                })
                verb = "approved" if approved else "returned for changes"
                message = f"Outreach v{version} {verb} for {lead['company']}."
                notification = ("Team member", "Outreach approved" if approved else "Changes requested",
                                version)

    draft["revision"] = uuid4().hex
    record_activity(workflow, lead, action, actor, now, message)
    if notification:
        recipient, title, version = notification
        workflow.setdefault("notifications", []).append({
            "id": uuid4().hex, "persona": recipient, "title": title, "company": lead["company"],
            "lead_id": lead["id"], "draft_id": draft["id"], "version": version,
            "status": draft["status"], "at": now, "read": False,
        })
    save_campaign(campaign, reset=exists)
    return message


NOTIFICATION_ACTIONS = ("outreach-notification-read", "outreach-notifications-read-all")


def validate_notification_action(request):
    if request["action"] == "outreach-notification-read":
        if (set(request) != {"action", "notification_id"}
                or not isinstance(request["notification_id"], str)
                or not re.fullmatch(r"[0-9a-f]{32}", request["notification_id"])):
            raise ValueError("Invalid notification reference.")
    elif set(request) != {"action"}:
        raise ValueError("Unexpected fields for notification action.")


def notifications_for(campaign, persona):
    return [
        {key: value for key, value in entry.items() if key != "persona"}
        for entry in campaign.get("outreach", {}).get("notifications", [])
        if entry["persona"] == persona
    ]


def mark_notifications(campaign, exists, request, actor):
    target = request.get("notification_id")
    entries = [
        entry for entry in campaign.get("outreach", {}).get("notifications", [])
        if entry["persona"] == actor and (target is None or entry["id"] == target)
    ]
    if target is not None and not entries:
        raise ValueError("Notification unavailable for the active demo persona.")
    if any(not entry["read"] for entry in entries):
        for entry in entries:
            entry["read"] = True
        save_campaign(campaign, reset=exists)
    return "Notification marked as read." if target else "Notifications marked as read."
