"""Deterministic local billing preparation. No financial service calls."""

from decimal import Decimal, InvalidOperation

from demo import FIXTURE, read_campaign
from production import ALLOCATION


def minor_units(value):
    if type(value) not in (int, str, float):
        raise ValueError("Campaign pricing format is invalid.")
    try:
        amount = Decimal(str(value))
        if not amount.is_finite() or not 0 <= amount <= Decimal("1000000000"):
            raise ValueError("Campaign pricing is outside the supported range.")
        cents = amount * 100
        if cents != cents.to_integral_value():
            raise ValueError("Campaign pricing must be expressible in cents.")
        return int(cents)
    except InvalidOperation as error:
        raise ValueError("Campaign pricing format is invalid.") from error


def pricing(campaign):
    fixture = read_campaign(FIXTURE)["budget"]
    if fixture["currency"] != "USD" or campaign["budget"]["currency"] != fixture["currency"]:
        raise ValueError("Campaign currency does not match the USD demo fixture.")
    total = minor_units(fixture["amount"])
    items = [{"label": label, "minor": minor_units(amount)} for label, amount in ALLOCATION]
    if total != minor_units(campaign["budget"]["amount"]) or total != sum(row["minor"] for row in items):
        raise ValueError("Campaign budget and production allocation do not match.")
    return {"currency": fixture["currency"], "items": items, "total_minor": total}


def money(minor):
    whole, cents = divmod(minor, 100)
    return f"USD {whole:,}.{cents:02d}"


def invoice_content(campaign):
    return {
        "fields": {
            "billing_contact": "", "billing_address": "",
            "invoice_description": f"Outdoor campaign services for {campaign['campaign']}.",
            "payment_terms": "", "payment_instructions": "", "notes": "",
        },
        "pricing": pricing(campaign),
        "sections": [{"title": "Billing information to confirm", "items": [
            "Blank billing fields are unconfirmed. Applicable tax has not been established.",
            "Amounts show the campaign allocation before any unresolved tax. No payable transaction has been created.",
        ]}],
    }


def reminder_content(invoice):
    if not invoice or not invoice.get("local_invoice"):
        raise ValueError("Create the approved local simulated invoice first.")
    local = invoice["local_invoice"]
    source = next(item for item in invoice["versions"] if item["version"] == local["version"])
    reference = local["reference"]
    return {
        "fields": {
            "subject": f"Invoice follow-up for {source['campaign']['name']} ({reference})",
            "message": (
                f"Hello {source['campaign']['brand']} team,\n\n"
                f"I’m following up on the {source['campaign']['name']} invoice. "
                f"The reference is {reference}, with a campaign allocation of "
                f"{money(source['pricing']['total_minor'])} before any unresolved tax.\n\n"
                "Could you confirm the billing contact and let us know if you need "
                "anything to review the invoice?\n\nThank you"
            ),
        },
        "invoice_reference": reference,
        "sections": [{"title": "Collection preparation", "items": [
            f"Source: local simulated invoice {reference}, approved version {local['version']}.",
            "Recipient, payment due date and settlement status have not been confirmed.",
        ]}],
    }
