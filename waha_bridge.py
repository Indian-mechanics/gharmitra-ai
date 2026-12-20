#!/usr/bin/env python3
"""
GharMitra <-> WAHA (WhatsApp HTTP API) Bridge (zero external dependencies).

Runs a lightweight webhook server on port 3095:
- Receives incoming WhatsApp messages from WAHA (`http://localhost:3000`)
- Forwards them to GharMitra AI (`http://localhost:3090/api/chat`)
- Sends Mitra's reply back to the sender via WAHA `/api/sendText`

Usage:
    1. docker compose -f docker-compose.waha.yml up -d
    2. Open http://localhost:3000/dashboard -> Start "default" session -> Scan QR code
    3. node server.js (in another terminal, if not already running)
    4. python waha_bridge.py
"""

import json
import os
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

WAHA_URL = os.getenv("WAHA_URL", "http://localhost:3000").rstrip("/")
WAHA_API_KEY = os.getenv("WAHA_API_KEY", "")
WAHA_SESSION = os.getenv("WAHA_SESSION", "default")
GHARMITRA_URL = os.getenv("GHARMITRA_URL", "http://localhost:3090").rstrip("/")
BRIDGE_PORT = int(os.getenv("WAHA_BRIDGE_PORT", "3095"))

# Keep short per-chat history so Mitra remembers context naturally
chat_histories: dict[str, list[dict]] = {}


def post_json(url: str, payload: dict, headers: dict | None = None, timeout: int = 60) -> dict:
    hdrs = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=hdrs,
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def send_waha_text(chat_id: str, text: str) -> None:
    headers = {"X-Api-Key": WAHA_API_KEY} if WAHA_API_KEY else {}
    post_json(
        f"{WAHA_URL}/api/sendText",
        {
            "session": WAHA_SESSION,
            "chatId": chat_id,
            "text": text[:4000],
        },
        headers=headers,
        timeout=20,
    )


def ask_gharmitra(chat_id: str, message: str) -> str:
    history = chat_histories.get(chat_id, [])[-10:]
    data = post_json(
        f"{GHARMITRA_URL}/api/chat",
        {"message": message, "history": history},
        timeout=60,
    )
    reply = str(data.get("reply") or "").strip()
    if reply:
        history.append({"role": "user", "content": message})
        history.append({"role": "assistant", "content": reply})
        chat_histories[chat_id] = history[-10:]
    return reply


class WahaWebhookHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/health":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps({"status": "ok", "waha": WAHA_URL, "gharmitra": GHARMITRA_URL}).encode())
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        if self.path != "/webhook":
            self.send_response(404)
            self.end_headers()
            return

        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length).decode("utf-8", errors="replace")

        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(b'{"received":true}')

        try:
            event = json.loads(body)
            if event.get("event") != "message":
                return
            payload = event.get("payload") or {}
            # Skip messages sent by the bot itself or group status broadcasts
            if payload.get("fromMe"):
                return
            chat_id = str(payload.get("from") or "")
            text = str(payload.get("body") or "").strip()
            if not chat_id or not text or chat_id.endswith("@broadcast"):
                return

            print(f"[WAHA IN] {chat_id}: {text}")
            reply = ask_gharmitra(chat_id, text)
            if reply:
                send_waha_text(chat_id, reply)
                print(f"[WAHA OUT] {chat_id}: {reply[:120]}")
        except (urllib.error.URLError, json.JSONDecodeError, Exception) as exc:
            print(f"[WAHA ERROR] {exc}")

    def log_message(self, fmt, *args):
        return


if __name__ == "__main__":
    print(f"WAHA Bridge listening on http://localhost:{BRIDGE_PORT}/webhook")
    print(f"WAHA API: {WAHA_URL} (session: {WAHA_SESSION})")
    print(f"GharMitra AI: {GHARMITRA_URL}")
    server = ThreadingHTTPServer(("0.0.0.0", BRIDGE_PORT), WahaWebhookHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")
