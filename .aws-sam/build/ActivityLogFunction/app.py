import json
import os
import base64
import boto3
from boto3.dynamodb.conditions import Key

dynamodb = boto3.resource("dynamodb")
TABLE_NAME = os.environ["TABLE_NAME"]
table = dynamodb.Table(TABLE_NAME)

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,OPTIONS",
    "Content-Type": "application/json",
}


def get_claims(event):
    headers = event.get("headers") or {}
    auth = headers.get("authorization") or headers.get("Authorization")
    if not auth:
        return None
    token = auth.replace("Bearer ", "").strip()
    parts = token.split(".")
    if len(parts) != 3:
        return None
    payload = parts[1]
    payload += "=" * (-len(payload) % 4)
    try:
        return json.loads(base64.urlsafe_b64decode(payload).decode("utf-8"))
    except Exception:
        return None


ALLOWED_ADMIN_IPS = [ip.strip() for ip in os.environ.get("ADMIN_ALLOWED_IPS", "").split(",") if ip.strip()]


def source_ip(event):
    return ((event.get("requestContext") or {}).get("identity") or {}).get("sourceIp", "")


def ip_allowed_for_admin(event):
    if not ALLOWED_ADMIN_IPS:
        return True
    return source_ip(event) in ALLOWED_ADMIN_IPS


def is_admin(event):
    claims = get_claims(event) or {}
    if "admin" not in (claims.get("cognito:groups") or []):
        return False
    return ip_allowed_for_admin(event)


def respond(code, body):
    return {"statusCode": code, "headers": CORS, "body": json.dumps(body)}


def handler(event, context):
    if not is_admin(event):
        msg = "Admin access required"
        if not ip_allowed_for_admin(event):
            msg = f"Admin features are restricted to authorized networks. Your IP {source_ip(event)} is not allowed."
        return respond(403, {"error": msg})

    resp = table.query(
        KeyConditionExpression=Key("PK").eq("ACTIVITY"),
        ScanIndexForward=False,
        Limit=50,
    )

    items = []
    for it in resp.get("Items", []):
        items.append({
            "action": it.get("action"),
            "actor": it.get("actor"),
            "target": it.get("target"),
            "details": it.get("details", ""),
            "createdAt": int(it.get("createdAt", 0)),
        })

    return respond(200, {"items": items, "count": len(items)})
