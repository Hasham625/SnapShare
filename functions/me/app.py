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


def respond(code, body):
    return {"statusCode": code, "headers": CORS, "body": json.dumps(body)}


ALLOWED_ADMIN_IPS = [ip.strip() for ip in os.environ.get("ADMIN_ALLOWED_IPS", "").split(",") if ip.strip()]


def source_ip(event):
    return ((event.get("requestContext") or {}).get("identity") or {}).get("sourceIp", "")


def ip_allowed_for_admin(event):
    if not ALLOWED_ADMIN_IPS:
        return True
    return source_ip(event) in ALLOWED_ADMIN_IPS


def handler(event, context):
    claims = get_claims(event)
    if not claims:
        return respond(401, {"error": "Authentication required"})

    email = claims.get("email")
    name = claims.get("name")
    groups = claims.get("cognito:groups") or []
    sub = claims.get("sub")
    cognito_username = claims.get("cognito:username")
    in_admin_group = "admin" in groups
    admin_ip_ok = ip_allowed_for_admin(event)
    effective_admin = in_admin_group and admin_ip_ok

    # The user index PK may have been written under any of: sub, email,
    # cognito:username, or a lower-cased variant. Query each candidate and
    # merge results so we never miss the user's uploads.
    candidates = set()
    for v in (sub, email, cognito_username):
        if v:
            candidates.add(v)
            candidates.add(v.lower())

    items_acc = []
    seen = set()
    for key in candidates:
        r = table.query(
            KeyConditionExpression=Key("PK").eq(f"USER#{key}"),
            ScanIndexForward=False,
            Limit=12,
        )
        for it in r.get("Items", []):
            sk = it.get("SK")
            if sk in seen:
                continue
            seen.add(sk)
            items_acc.append(it)
    # Newest first across all sources
    items_acc.sort(key=lambda it: int(it.get("createdAt", 0)), reverse=True)
    user_items = items_acc

    recent = []
    for it in user_items[:8]:
        img_id = it.get("imageId")
        if not img_id:
            continue
        meta = table.get_item(Key={"PK": f"IMAGE#{img_id}", "SK": "METADATA"}).get("Item")
        if not meta:
            continue
        recent.append({
            "imageId": meta.get("imageId"),
            "userId": meta.get("userId"),
            "userName": meta.get("userName", ""),
            "userEmail": meta.get("userEmail", ""),
            "caption": meta.get("caption", ""),
            "tags": list(meta.get("tags", []))[:5],
            "urls": json.loads(meta.get("urls", "{}")),
            "createdAt": int(meta.get("createdAt", 0)),
        })

    # Count total likes given by this user across the platform
    # (Scan the GSI? We don't have one — count locally by checking user's own image likes)
    return respond(200, {
        "email": email,
        "name": name,
        "groups": groups,
        "role": "admin" if effective_admin else "user",
        "isInAdminGroup": in_admin_group,
        "adminIpAllowed": admin_ip_ok,
        "yourIp": source_ip(event),
        "adminAllowedIps": ALLOWED_ADMIN_IPS,
        "uploadCount": len(user_items),
        "recentUploads": recent,
    })
