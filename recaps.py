"""Generate recap and social drafts from verified local campaign records."""

from base64 import b64encode

from production import attachment_content, snapshot, timestamp


def recap_content(campaign, deliverables):
    production = snapshot(campaign)
    tasks = production["tasks"]
    latest = {record["task_id"]: record for record in production["submissions"]}
    evidence = []
    for task in tasks:
        approved = latest.get(task["id"])
        if task["status"] != "Completed" or not approved or approved["status"] != "Approved":
            continue
        for file in approved["attachments"]:
            evidence.append({
                "milestone": task["name"], "task_id": task["id"], "name": file["name"],
                "id": file["id"], "submission": approved["id"], "mime": file["mime"],
                "size": file["size"],
            })

    completed = sum(task["status"] == "Completed" for task in tasks)
    coverage = {file["task_id"] for file in evidence}
    return {
        "fields": {
            "narrative": "This recap summarizes the production status and evidence recorded in Fieldframe.",
            "summary": f"{completed} of {len(tasks)} milestones are recorded as complete."
            if tasks else "The local production schedule has not been initialized.",
            "description": "Approved evidence is listed by production milestone.",
        },
        "evidence": evidence,
        "sections": [
            {"title": "Snapshot date", "items": [f"Production records captured {timestamp()} (UTC)."]},
            {"title": "Recorded production progress", "items":
                [f"{completed} of {len(tasks)} milestones completed."] +
                [f"{task['name']} · {task['status']} · scheduled {task['due']}" for task in tasks]
                if tasks else ["No production milestones have been scheduled."]},
            {"title": "Planned deliverables", "items": list(deliverables)},
            {"title": "Evidence and results to confirm", "items": [
                "See the evidence list for approved installation milestone files." if "install" in coverage
                else "No current approved installation milestone files are available.",
                "See the evidence list for approved photography milestone files." if "photos" in coverage
                else "No current approved photography milestone files are available.",
                "Placement counts, audience metrics and campaign outcomes have not been verified.",
            ]},
        ],
    }


def social_content(campaign):
    markets = " and ".join(campaign["markets"])
    formats = " and ".join(campaign["formats"])
    return {
        "fields": {"caption": (
            f"{campaign['brand']} · {campaign['campaign']}. "
            f"The outdoor plan brings the collection into the everyday streetscape in {markets}, "
            f"with {formats} in the mix."
        )},
        "sections": [{"title": "Publication preparation", "items": [
            "Instagram caption draft. Planned placements and publication timing still need confirmation.",
            "Buffer remains unconfigured. Approval records a local decision only.",
        ]}],
    }


def embedded_evidence(campaign, evidence):
    """Use the same record-linked evidence accessor as the local UI."""
    remaining = 3 * 1024 * 1024
    for file in evidence:
        data_url = None
        if file["mime"] in ("image/png", "image/jpeg", "image/webp") and file["size"] <= remaining:
            attachment = attachment_content(campaign, file["submission"], file["id"])
            if attachment and attachment[0]["mime"] == file["mime"]:
                data = attachment[1]
                if len(data) <= remaining:
                    remaining -= len(data)
                    data_url = f"data:{file['mime']};base64,{b64encode(data).decode('ascii')}"
        yield file, data_url
