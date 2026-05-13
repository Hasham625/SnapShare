import json
import os
import base64
import boto3
from boto3.dynamodb.conditions import Key

cognito = boto3.client("cognito-idp")
dynamodb = boto3.resource("dynamodb")

USER_POOL_ID = os.environ["USER_POOL_ID"]
TABLE_NAME = os.environ["TABLE_NAME"]
table = dynamodb.Table(TABLE_NAME)

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,OPTIONS",
    "Content-Type": "application/json",
}


def get_claims(event):
    """Decode JWT payload (without signature verification — demo only)."""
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
    groups = claims.get("cognito:groups", []) or []
    if "admin" not in groups:
        return False
    return ip_allowed_for_admin(event)


def handler(event, context):
    if not is_admin(event):
        msg = "Admin access required"
        if not ip_allowed_for_admin(event):
            msg = f"Admin features are restricted to authorized networks. Your IP {source_ip(event)} is not allowed."
        return {
            "statusCode": 403,
            "headers": CORS,
            "body": json.dumps({"error": msg}),
        }

    try:
        users = []
        paginator = cognito.get_paginator("list_users")
        for page in paginator.paginate(UserPoolId=USER_POOL_ID, Limit=60):
            for u in page.get("Users", []):
                attrs = {a["Name"]: a["Value"] for a in u.get("Attributes", [])}
                email = attrs.get("email", u["Username"])
                display_name = attrs.get("name", "")

                # Groups
                groups_resp = cognito.admin_list_groups_for_user(
                    Username=u["Username"], UserPoolId=USER_POOL_ID
                )
                groups = [g["GroupName"] for g in groups_resp.get("Groups", [])]

                # Image count + latest images for this user. The user index
                # may have been written under email or sub depending on when
                # the upload happened — try both.
                sub = u["Username"]
                candidates = {sub, sub.lower(), email, email.lower() if email else ""}
                ddb_resp = {"Items": [], "Count": 0}
                _seen_sk = set()
                for key in candidates:
                    if not key:
                        continue
                    r = table.query(
                        KeyConditionExpression=Key("PK").eq(f"USER#{key}"),
                        ScanIndexForward=False,
                        Limit=3,
                    )
                    for it in r.get("Items", []):
                        sk = it.get("SK")
                        if sk in _seen_sk:
                            continue
                        _seen_sk.add(sk)
                        ddb_resp["Items"].append(it)
                    ddb_resp["Count"] += int(r.get("Count", 0))
                ddb_resp["Items"] = ddb_resp["Items"][:3]
                recent = []
                for it in ddb_resp.get("Items", []):
                    img_id = it.get("imageId")
                    if not img_id:
                        continue
                    meta = table.get_item(
                        Key={"PK": f"IMAGE#{img_id}", "SK": "METADATA"}
                    ).get("Item")
                    if not meta:
                        continue
                    recent.append({
                        "imageId": meta.get("imageId"),
                        "caption": meta.get("caption", ""),
                        "tags": list(meta.get("tags", []))[:3],
                        "urls": json.loads(meta.get("urls", "{}")),
                        "createdAt": int(meta.get("createdAt", 0)),
                    })

                users.append({
                    "email": email,
                    "name": display_name,
                    "username": u["Username"],
                    "status": u.get("UserStatus", ""),
                    "enabled": u.get("Enabled", False),
                    "createdAt": u["UserCreateDate"].isoformat()
                        if u.get("UserCreateDate") else None,
                    "groups": groups,
                    "imageCount": int(ddb_resp.get("Count", 0)),
                    "recentImages": recent,
                })

        return {
            "statusCode": 200,
            "headers": CORS,
            "body": json.dumps({"users": users, "count": len(users)}),
        }
    except Exception as e:
        return {
            "statusCode": 500,
            "headers": CORS,
            "body": json.dumps({"error": str(e)}),
        }
