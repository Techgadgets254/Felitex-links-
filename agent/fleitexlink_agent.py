#!/usr/bin/env python3
"""fleitexLink outbound Ubuntu connector. Supports read-only RouterOS discovery only."""
import hashlib
import json
import os
import re
import socket
import ssl
import sys
import time
import urllib.error
import urllib.request

VERSION = "0.2.0"
API_BASE = os.environ.get("FLEITEX_API_URL", "https://fleitexlink.vercel.app").rstrip("/")
AGENT_TOKEN = os.environ.get("FLEITEX_AGENT_TOKEN", "")
ROUTER_HOST = os.environ.get("MIKROTIK_HOST", "")
ROUTER_PORT = int(os.environ.get("MIKROTIK_API_PORT", "8728"))
ROUTER_USER = os.environ.get("MIKROTIK_USERNAME", "")
ROUTER_PASSWORD = os.environ.get("MIKROTIK_PASSWORD", "")
POLL_SECONDS = max(3, int(os.environ.get("FLEITEX_POLL_SECONDS", "5")))

def api_request(path, method="GET", payload=None):
    if not API_BASE.startswith("https://"):
        raise RuntimeError("FLEITEX_API_URL must use HTTPS.")
    data = json.dumps(payload).encode() if payload is not None else None
    request = urllib.request.Request(
        API_BASE + "/api/mikrotik/agents" + path,
        data=data,
        method=method,
        headers={"Authorization": "Bearer " + AGENT_TOKEN, "Content-Type": "application/json"},
    )
    context = ssl.create_default_context()
    with urllib.request.urlopen(request, timeout=20, context=context) as response:
        return json.loads(response.read().decode() or "{}")

def encode_length(length):
    if length < 0x80:
        return bytes([length])
    if length < 0x4000:
        length |= 0x8000
        return bytes([(length >> 8) & 0xff, length & 0xff])
    if length < 0x200000:
        length |= 0xC00000
        return bytes([(length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff])
    if length < 0x10000000:
        length |= 0xE0000000
        return bytes([(length >> 24) & 0xff, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff])
    return b"\xF0" + length.to_bytes(4, "big")

def read_length(sock):
    first = sock.recv(1)
    if not first:
        raise ConnectionError("Router closed the API connection.")
    c = first[0]
    if c < 0x80:
        return c
    if c < 0xC0:
        return ((c & 0x3f) << 8) + int.from_bytes(recv_exact(sock, 1), 'big')
    if c < 0xE0:
        b = recv_exact(sock, 2)
        return ((c & 0x1f) << 16) + int.from_bytes(b, "big")
    if c < 0xF0:
        b = recv_exact(sock, 3)
        return ((c & 0x0f) << 24) + int.from_bytes(b, "big")
    return int.from_bytes(recv_exact(sock, 4), "big")

def recv_exact(sock, length):
    chunks = bytearray()
    while len(chunks) < length:
        part = sock.recv(length - len(chunks))
        if not part:
            raise ConnectionError("Incomplete RouterOS API response.")
        chunks.extend(part)
    return bytes(chunks)

def read_sentence(sock):
    words = []
    while True:
        length = read_length(sock)
        if length == 0:
            return words
        words.append(recv_exact(sock, length).decode("utf-8", "replace"))

def write_sentence(sock, words):
    for word in words:
        data = word.encode()
        sock.sendall(encode_length(len(data)) + data)
    sock.sendall(b"\x00")

def parse_sentence(words):
    result = {"type": words[0] if words else ""}
    for word in words[1:]:
        if word.startswith("="):
            key, _, value = word[1:].partition("=")
            result[key] = value
    return result

class RouterOS:
    def __init__(self):
        self.sock = socket.create_connection((ROUTER_HOST, ROUTER_PORT), timeout=6)
        self.sock.settimeout(8)
        write_sentence(self.sock, ["/login", "=name=" + ROUTER_USER, "=password=" + ROUTER_PASSWORD])
        response = read_sentence(self.sock)
        if not response or response[0] == "!trap":
            self.sock.close()
            raise RuntimeError("RouterOS API authentication failed.")
        challenge = next((word.split("=", 1)[1] for word in response[1:] if word.startswith("ret=")), None)
        if response[0] == "!done" and challenge:
            try:
                challenge_bytes = bytes.fromhex(challenge)
            except ValueError:
                self.sock.close()
                raise RuntimeError("RouterOS returned an invalid legacy login challenge.")
            digest = hashlib.md5(b"\x00" + ROUTER_PASSWORD.encode("utf-8") + challenge_bytes).hexdigest()
            write_sentence(self.sock, ["/login", "=name=" + ROUTER_USER, "=response=00" + digest])
            response = read_sentence(self.sock)
            if not response or response[0] != "!done":
                self.sock.close()
                raise RuntimeError("RouterOS API challenge authentication failed.")

    def command(self, words):
        if isinstance(words, str):
            words = [words]
        write_sentence(self.sock, words)
        rows = []
        while True:
            sentence = read_sentence(self.sock)
            if not sentence:
                continue
            parsed = parse_sentence(sentence)
            if parsed["type"] == "!re":
                rows.append({k: v for k, v in parsed.items() if k != "type"})
            elif parsed["type"] == "!trap":
                raise RuntimeError(parsed.get("message", "RouterOS command rejected."))
            elif parsed["type"] == "!done":
                return rows

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass

def provision_hotspot_user(router, payload, job_id):
    if not isinstance(payload, dict) or not isinstance(job_id, str):
        raise RuntimeError("Invalid provisioning job.")
    username = payload.get("username", "")
    password = payload.get("password", "")
    profile = payload.get("profileName", "")
    if not re.fullmatch(r"fx-test-[a-z0-9]{4,10}", username):
        raise RuntimeError("Rejected username format.")
    if not re.fullmatch(r"[A-Za-z0-9!@#$%^&*()_+=.-]{10,64}", password):
        raise RuntimeError("Rejected password format.")
    allowed_profiles = {
        "Fleitex-Basic-5M",
        "Fleitex-Home-10M",
        "Fleitex-Family-15M",
        "Fleitex-Plus-20M",
    }
    if profile not in allowed_profiles:
        raise RuntimeError("Rejected hotspot profile.")
    comment = "fleitexlink:" + job_id

    # Idempotency: only accept an existing account carrying this exact job marker.
    existing = router.command([
        "/ip/hotspot/user/print",
        "?name=" + username,
        "=.proplist=name,profile,comment,disabled",
    ])
    if existing:
        if (len(existing) == 1 and existing[0].get("name") == username
                and existing[0].get("comment") == comment
                and existing[0].get("profile") == profile
                and existing[0].get("disabled", "false") != "true"):
            return {
                "username": username,
                "profileName": profile,
                "alreadyPresent": True,
                "verified": True,
            }
        raise RuntimeError("Username already exists; refusing to modify an existing hotspot user.")

    # The connector accepts no arbitrary RouterOS command from the cloud.
    router.command([
        "/ip/hotspot/user/add",
        "=name=" + username,
        "=password=" + password,
        "=profile=" + profile,
        "=comment=" + comment,
        "=disabled=no",
    ])
    verified = router.command([
        "/ip/hotspot/user/print",
        "?name=" + username,
        "=.proplist=name,profile,comment,disabled",
    ])
    if not (len(verified) == 1
            and verified[0].get("name") == username
            and verified[0].get("profile") == profile
            and verified[0].get("comment") == comment
            and verified[0].get("disabled", "false") != "true"):
        raise RuntimeError("RouterOS did not confirm the new hotspot user.")
    return {
        "username": username,
        "profileName": profile,
        "alreadyPresent": False,
        "verified": True,
    }


def run_router_job(job_type, payload=None, job_id=None):
    allowed = {
        "health_check": ["/system/identity/print", "/system/resource/print"],
        "readonly_discovery": [
            "/system/identity/print",
            "/system/resource/print",
            "/interface/print",
            "/ip/address/print",
            "/ip/route/print",
            "/ip/dhcp-client/print",
            "/ip/hotspot/print",
            "/ip/hotspot/profile/print",
            "/ip/hotspot/user/profile/print",
        ],
    }
    if job_type not in allowed and job_type != "provision_hotspot_user":
        raise RuntimeError("Unsupported router job type.")
    router = RouterOS()
    try:
        if job_type == "provision_hotspot_user":
            result = provision_hotspot_user(router, payload, job_id)
            result["connector"] = {"version": VERSION, "read_only": False, "operation": "single_hotspot_user_add"}
            return result
        result = {}
        for command in allowed[job_type]:
            key = command.strip("/").replace("/", "_").replace("-", "_")
            result[key] = router.command(command)
        result["connector"] = {"version": VERSION, "read_only": True}
        return result
    finally:
        router.close()

def main():
    required = [AGENT_TOKEN, ROUTER_HOST, ROUTER_USER, ROUTER_PASSWORD]
    if not all(required):
        print("Missing required FLEITEX_AGENT_TOKEN / MIKROTIK_* environment values.", file=sys.stderr)
        return 2
    if not API_BASE.startswith("https://"):
        print("Refusing non-HTTPS cloud endpoint.", file=sys.stderr)
        return 2
    print("fleitexLink connector starting; outbound HTTPS only; RouterOS writes limited to approved hotspot-user provisioning jobs.", flush=True)
    while True:
        try:
            api_request("/heartbeat", "POST", {"version": VERSION})
            response = api_request("/jobs/next")
            job = response.get("job")
            if job:
                try:
                    result = run_router_job(job["job_type"], job.get("payload") or {}, job.get("id"))
                    api_request("/jobs/result", "POST", {"jobId": job["id"], "ok": True, "result": result})
                    print("Completed router job " + job["id"], flush=True)
                except Exception as exc:
                    safe_error = ("Hotspot provisioning failed; check API write permission and the selected profile." if job.get("job_type") == "provision_hotspot_user" else str(exc)[:900])
                    api_request("/jobs/result", "POST", {"jobId": job["id"], "ok": False, "error": safe_error})
                    print("Router job failed: " + safe_error, file=sys.stderr, flush=True)
            time.sleep(POLL_SECONDS)
        except urllib.error.HTTPError as exc:
            if exc.code == 401:
                print("Connector token rejected/revoked. Stopping.", file=sys.stderr, flush=True)
                return 3
            print("Cloud API HTTP error: " + str(exc.code), file=sys.stderr, flush=True)
            time.sleep(10)
        except Exception as exc:
            print("Connector temporarily offline: " + str(exc), file=sys.stderr, flush=True)
            time.sleep(10)

if __name__ == "__main__":
    raise SystemExit(main())
