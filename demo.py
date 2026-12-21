"""Local campaign demo. No service connections or credential loading."""

import argparse
import json
import logging
import os
from pathlib import Path
import sys
import tempfile
import time


ROOT = Path(__file__).resolve().parent
FIXTURE = ROOT / "fixtures" / "campaign.json"
LOCAL_DIR = ROOT / ".demo-state"
STATE = LOCAL_DIR / "campaign.json"
ACTIVITY_LOG = LOCAL_DIR / "activity.log"

INTEGRATIONS = (
    "Pipedrive",
    "Zapier",
    "Apollo",
    "Gmail",
    "Google Drive",
    "Google Slides",
    "Slack",
    "QuickBooks",
    "Buffer",
    "AI service",
)


def read_campaign(path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        raise ValueError(f"Invalid campaign JSON in {path}: {error}") from error


def save_campaign(campaign, *, reset):
    # Publish a complete file. The exclusive link protects concurrent init calls.
    with tempfile.TemporaryDirectory(dir=LOCAL_DIR) as directory:
        staged = Path(directory) / STATE.name
        staged.write_text(json.dumps(campaign, indent=2) + "\n", encoding="utf-8")
        if reset:
            staged.replace(STATE)
        else:
            os.link(staged, STATE)


def initialize_campaign(*, reset):
    from leads import lead_baseline

    campaign = read_campaign(FIXTURE)
    campaign["leads"] = lead_baseline()
    save_campaign(campaign, reset=reset)
    return campaign


def show_status():
    try:
        campaign = read_campaign(STATE)
        source = "Local state"
    except FileNotFoundError:
        campaign = read_campaign(FIXTURE)
        source = "Fixture (local state uninitialized)"

    print(f"Campaign source: {source}")
    print(f"{campaign['brand']} — {campaign['campaign']}")
    print(f"Markets: {', '.join(campaign['markets'])}")
    print(f"Formats: {', '.join(campaign['formats'])}")
    print(f"Duration: {campaign['duration_weeks']} weeks")
    budget = campaign["budget"]
    print(f"Budget: {budget['currency']} {budget['amount']:,}")
    print("Planned integrations:")
    for integration in INTEGRATIONS:
        print(f"  {integration}: NOT CONFIGURED")


def activity_logger():
    LOCAL_DIR.mkdir(exist_ok=True)
    handler = logging.FileHandler(ACTIVITY_LOG, encoding="utf-8")
    formatter = logging.Formatter(
        "%(asctime)sZ %(levelname)s %(message)s", datefmt="%Y-%m-%dT%H:%M:%S"
    )
    formatter.converter = time.gmtime
    handler.setFormatter(formatter)
    logger = logging.getLogger("campaign_demo")
    logger.setLevel(logging.INFO)
    logger.addHandler(handler)
    return logger


def main():
    parser = argparse.ArgumentParser(description="Manage the local campaign demo.")
    parser.add_argument("command", choices=("status", "init", "reset"))
    command = parser.parse_args().command

    try:
        logger = activity_logger()
    except OSError as error:
        print(f"Error preparing local activity log: {error}", file=sys.stderr)
        return 1

    try:
        if command == "status":
            show_status()
        else:
            initialize_campaign(reset=command == "reset")
            print("Local campaign state restored." if command == "reset"
                  else "Local campaign state initialized.")
    except FileExistsError as error:
        message = (
            "Local campaign state already exists. Use reset to restore the fixture."
            if command == "init" and error.filename2 == str(STATE)
            else str(error)
        )
        logger.error("%s failed: %s", command, message)
        print(f"Error: {message}", file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError) as error:
        logger.error("%s failed: %s", command, error)
        print(f"Error running {command}: {error}", file=sys.stderr)
        return 1

    logger.info("%s completed", command)
    return 0


if __name__ == "__main__":
    sys.exit(main())
