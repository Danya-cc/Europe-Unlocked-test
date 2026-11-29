"""Register this deployment without reading either provider secret locally."""
import argparse
import hashlib
import http.client
import json
import re
import secrets


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--project-ref", required=True)
    parser.add_argument("--owner-id", required=True, type=int)
    args = parser.parse_args()
    if not re.fullmatch("[a-z0-9]{20}", args.project_ref) or args.owner_id <= 0:
        parser.error("Provide a Supabase project ref and positive numeric Telegram owner ID.")
    nonce = secrets.token_hex(32)
    digest = hashlib.sha256(nonce.encode()).hexdigest()
    print("Run the following SQL in the target project, then press Enter here.", flush=True)
    print(f"""insert into posting.telegram_editor (singleton, owner_id, setup_digest, setup_expires_at)
values (true, {args.owner_id}, '{digest}', now() + interval '10 minutes')
on conflict (singleton) do update set setup_digest = excluded.setup_digest,
setup_expires_at = excluded.setup_expires_at
where posting.telegram_editor.owner_id = excluded.owner_id returning owner_id;""", flush=True)
    input()
    connection = http.client.HTTPSConnection(args.project_ref + ".supabase.co", timeout=85)
    try:
        connection.request("POST", "/functions/v1/kira-editor/setup", body=b"{}",
                           headers={"X-Setup-Nonce": nonce, "Content-Type": "application/json"})
        reply = connection.getresponse()
        body = reply.read()
        print("HTTP", reply.status)
        try:
            result = json.loads(body)
        except (UnicodeError, ValueError):
            raise SystemExit("Unexpected response format.")
        fields = ("username", "webhook", "allowed_updates", "pending_updates", "model_test", "sample_length", "reason")
        print(json.dumps({k: result[k] for k in fields if k in result}, ensure_ascii=True))
        if reply.status != 200 or not result.get("webhook") or result.get("model_test") != "draft":
            raise SystemExit(1)
    finally:
        connection.close()


if __name__ == "__main__":
    main()
