#!/usr/bin/env python3
"""
GharMitra WhatsApp Cloud API Helper (zero external dependencies).

Uses Python's standard library to:
1. Send a real WhatsApp template or text message via Meta Cloud API.
2. Ask GharMitra AI (Mitra) a question and deliver the reply to WhatsApp.
3. Verify your WhatsApp Phone Number ID & token configuration.

Setup in f:/dhurandhar/gharmitra-ai/.env:
    WHATSAPP_ACCESS_TOKEN=<paste your Meta token here>
    WHATSAPP_PHONE_NUMBER_ID=1586568181202601
    WHATSAPP_BUSINESS_ACCOUNT_ID=1171525885248028
    WHATSAPP_RECIPIENT=91XXXXXXXXXX
    WHATSAPP_API_VERSION=v25.0

Examples:
    python whatsapp_bot.py --check
    python whatsapp_bot.py --to 91XXXXXXXXXX --template hello_world
    python whatsapp_bot.py --to 91XXXXXXXXXX --text "Hi from GharMitra!"
    python whatsapp_bot.py --to 91XXXXXXXXXX --ask "Draft a short Hinglish message to find a morning maid"
"""

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
ENV_FILE = BASE_DIR / ".env"


def load_env(env_path: Path = ENV_FILE) -> None:
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


def graph_request(url: str, token: str, payload: dict | None = None) -> tuple[int, dict]:
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    method = "POST" if payload is not None else "GET"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(body)
        except json.JSONDecodeError:
            return err.code, {"error": body}


def normalize_phone(raw: str) -> str:
    return "".join(ch for ch in raw if ch.isdigit())


def send_text_message(token: str, phone_number_id: str, api_version: str, to: str, text: str) -> tuple[int, dict]:
    url = f"https://graph.facebook.com/{api_version}/{phone_number_id}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "to": normalize_phone(to),
        "type": "text",
        "text": {"preview_url": False, "body": text[:4096]},
    }
    return graph_request(url, token, payload)


def send_template_message(
    token: str,
    phone_number_id: str,
    api_version: str,
    to: str,
    template_name: str,
    language_code: str = "en_US",
) -> tuple[int, dict]:
    url = f"https://graph.facebook.com/{api_version}/{phone_number_id}/messages"
    payload = {
        "messaging_product": "whatsapp",
        "to": normalize_phone(to),
        "type": "template",
        "template": {
            "name": template_name,
            "language": {"code": language_code},
        },
    }
    return graph_request(url, token, payload)


def ask_gharmitra(prompt: str, server_url: str) -> str:
    url = f"{server_url.rstrip('/')}/api/chat"
    req = urllib.request.Request(
        url,
        data=json.dumps({"message": prompt, "history": []}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if "error" in data:
        raise RuntimeError(data["error"])
    return str(data.get("reply", "")).strip()


def check_config(token: str, phone_number_id: str, api_version: str) -> tuple[int, dict]:
    url = f"https://graph.facebook.com/{api_version}/{phone_number_id}?fields=display_phone_number,verified_name,quality_rating"
    return graph_request(url, token)


def main() -> int:
    load_env()

    parser = argparse.ArgumentParser(description="Send WhatsApp messages via Meta Cloud API for GharMitra.")
    parser.add_argument("--to", default=os.getenv("WHATSAPP_RECIPIENT", ""), help="Recipient number with country code (e.g. 91XXXXXXXXXX)")
    parser.add_argument("--text", help="Send a plain text WhatsApp message")
    parser.add_argument("--template", help="Send a Meta template message (e.g. hello_world)")
    parser.add_argument("--lang", default="en_US", help="Template language code (default: en_US)")
    parser.add_argument("--ask", help="Ask GharMitra AI (Mitra) and send the reply to WhatsApp")
    parser.add_argument("--server", default=f"http://localhost:{os.getenv('PORT', '3090')}", help="GharMitra server URL")
    parser.add_argument("--check", action="store_true", help="Verify your Meta token and Phone Number ID")
    args = parser.parse_args()

    token = os.getenv("WHATSAPP_ACCESS_TOKEN", "").strip()
    phone_number_id = os.getenv("WHATSAPP_PHONE_NUMBER_ID", "1586568181202601").strip()
    api_version = os.getenv("WHATSAPP_API_VERSION", "v25.0").strip()

    if not token:
        print("ERROR: WHATSAPP_ACCESS_TOKEN is not set.")
        print(f"Add it to {ENV_FILE} (never commit it) or export it in your shell.")
        return 1

    if args.check:
        status, res = check_config(token, phone_number_id, api_version)
        print(f"HTTP {status}:")
        print(json.dumps(res, indent=2))
        return 0 if 200 <= status < 300 else 1

    if not args.to:
        print("ERROR: Provide --to <countrycode+number> or set WHATSAPP_RECIPIENT in .env.")
        return 1

    if args.template:
        status, res = send_template_message(token, phone_number_id, api_version, args.to, args.template, args.lang)
    elif args.ask:
        print(f"Asking GharMitra: {args.ask}")
        reply = ask_gharmitra(args.ask, args.server)
        print(f"\nMitra reply:\n{reply}\n")
        status, res = send_text_message(token, phone_number_id, api_version, args.to, reply)
    elif args.text:
        status, res = send_text_message(token, phone_number_id, api_version, args.to, args.text)
    else:
        parser.print_help()
        return 1

    print(f"WhatsApp API HTTP {status}:")
    print(json.dumps(res, indent=2))
    return 0 if 200 <= status < 300 else 1


if __name__ == "__main__":
    sys.exit(main())
