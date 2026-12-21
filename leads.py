"""Deterministic local lead acquisition and CRM simulation."""

from datetime import datetime, timezone

from demo import ROOT, read_campaign, save_campaign

FIXTURE = ROOT / "fixtures" / "leads.json"
ACTIONS = ("lead-import", "lead-reply", "lead-sync")
INDUSTRIES = {"Fashion", "Beauty", "Lifestyle", "Retail"}
MARKETS = {"Los Angeles", "New York"}
DECISION_ROLES = {"Marketing Director", "Brand Director", "Founder", "Head of Growth"}
REPLIES = {
    "interested": ("LA campaign interest", "We are interested in a Los Angeles campaign with billboards and wild postings."),
    "more-information": ("More information", "Please share more information about the formats and campaign options."),
    "ambiguous": ("Ambiguous response", "Maybe. We haven't decided who will handle this or when."),
    "decline": ("Decline", "Thanks for reaching out. We are not interested in this campaign."),
    "unsubscribe": ("Unsubscribe", "Please remove us from your contact list and do not follow up."),
}


def classify(lead):
    intent = lead["intent"]
    if intent == "unsubscribe":
        return "Opted out", ["Explicit unsubscribe. Follow-up is suppressed."]
    if intent == "decline":
        return "Declined", ["Explicit decline. Follow-up is suppressed."]

    reasons, conflicts, gaps = [], [], []
    for field, allowed, label in (
        ("industry", INDUSTRIES, "Industry"),
        ("market", MARKETS, "Market"),
        ("campaign_fit", {"Relevant"}, "Campaign relevance"),
    ):
        value = lead.get(field)
        if value in allowed:
            reasons.append(f"{label} matches: {value}.")
        elif not value or value == "Unknown":
            gaps.append(f"{label} requires confirmation.")
        else:
            conflicts.append(f"{label} is outside the target: {value}.")
    if lead.get("role") in DECISION_ROLES:
        reasons.append("Contact has a target decision-making role.")
    else:
        gaps.append("Decision-making authority is unclear.")
    if intent == "interested":
        reasons.append("Explicit interest recorded.")
    elif intent == "more-information":
        gaps.append("Requested information without confirming interest.")
    else:
        gaps.append("No clear reply intent recorded.")

    if conflicts:
        return "Not qualified", conflicts + reasons + gaps
    if gaps:
        return "Needs review", gaps + reasons
    return "Qualified", reasons


def lead_baseline():
    prospects = {}
    for prospect in read_campaign(FIXTURE):
        intent = prospect["intent"]
        initial = [] if intent == "none" else [{
            "scenario": intent, "text": REPLIES[intent][1] if intent != "interested" else
            "We're interested in outdoor placements for our upcoming campaign.",
            "at": None,
        }]
        prospects[prospect["id"]] = {
            **prospect, "source": "Apollo simulation", "replies": initial,
        }
    return {"prospects": prospects, "crm": {}, "activity": []}


def snapshot_leads(campaign):
    workflow = campaign.get("leads", {})
    crm = workflow.get("crm", {})
    prospects = []
    for lead in workflow.get("prospects", {}).values():
        status, reasons = classify(lead)
        record = crm.get(lead["id"])
        crm_status = "Not synchronized"
        if record:
            crm_status = {
                "qualified": "Synchronized",
                "inactive": "Inactive · no longer qualified",
                "stale": "Update required",
            }[record["status"]]
        prospects.append({
            **{key: lead[key] for key in ("id", "company", "contact", "role", "email",
                                        "industry", "market", "source", "campaign_fit", "replies")},
            "status": status, "reasons": reasons, "crm_status": crm_status,
            "crm_id": record["id"] if record else None,
            "crm_at": record["at"] if record else None,
        })
    return {"prospects": prospects, "activity": workflow.get("activity", []),
            "scenarios": [{"id": key, "label": label} for key, (label, _) in REPLIES.items()]}


def validate_action(request):
    action = request["action"]
    expected = {
        "lead-import": {"action"},
        "lead-reply": {"action", "lead_id", "scenario"},
        "lead-sync": {"action", "lead_id"},
    }[action]
    if set(request) != expected:
        raise ValueError("Unexpected fields for the Leads action.")
    if "lead_id" in expected and (
        not isinstance(request["lead_id"], str) or not 1 <= len(request["lead_id"]) <= 50
        or any(char not in "abcdefghijklmnopqrstuvwxyz-" for char in request["lead_id"])
    ):
        raise ValueError("Invalid prospect identifier.")
    if action == "lead-reply" and (
        not isinstance(request["scenario"], str) or request["scenario"] not in REPLIES
    ):
        raise ValueError("Unknown fictional reply scenario.")


def apply_lead_action(campaign, exists, action, details):
    workflow = campaign.setdefault("leads", {"prospects": {}, "crm": {}, "activity": []})
    prospects, crm = workflow["prospects"], workflow["crm"]
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    lead = None
    if action == "lead-import":
        added = {key: value for key, value in lead_baseline()["prospects"].items() if key not in prospects}
        if not added:
            return "Apollo simulation found no new prospects. Existing classifications were retained."
        prospects.update(added)
        message = f"Apollo simulation imported {len(added)} fictional prospects."
    else:
        lead = prospects.get(details["lead_id"])
        if lead is None:
            raise ValueError("Prospect unavailable. Import the fictional prospect list first.")
        status, _ = classify(lead)
        if action == "lead-reply":
            scenario = details["scenario"]
            if lead["intent"] == scenario:
                return "This is already the latest reply for the prospect."
            if status == "Opted out" or (status == "Declined" and scenario != "unsubscribe"):
                raise ValueError("This prospect is suppressed. Its opt-out or decline is retained.")
            if scenario == "interested" and lead["market"] != "Los Angeles":
                raise ValueError("The Los Angeles interest scenario applies to Los Angeles prospects.")
            lead["intent"] = scenario
            if scenario == "interested":
                lead["campaign_fit"] = "Relevant"
            lead["replies"].append({"scenario": scenario, "text": REPLIES[scenario][1], "at": now})
            status, _ = classify(lead)
            if lead["id"] in crm:
                crm[lead["id"]]["status"] = "stale" if status == "Qualified" else "inactive"
            message = f"Simulated reply recorded for {lead['company']}. Qualification: {status}."
        elif action == "lead-sync":
            if status != "Qualified":
                raise ValueError("Only qualified prospects can be synchronized to the local CRM.")
            lead_id = lead["id"]
            existed = lead_id in crm
            crm[lead_id] = {
                "id": f"demo-crm-{lead_id}", "status": "qualified", "at": now,
                **{key: lead[key] for key in ("company", "contact", "email", "market")},
            }
            message = f"Local Pipedrive simulation {'updated' if existed else 'created'} a CRM record for {lead['company']}."
        else:
            raise ValueError("Unknown lead action.")

    workflow["activity"].append({"at": now, "action": action, "message": message,
                                 **({"lead_id": lead["id"]} if lead else {})})
    save_campaign(campaign, reset=exists)
    return message
