import json
import os
import base64
import boto3
from boto3.dynamodb.conditions import Key
from collections import Counter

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
        msg = "Admin only"
        if not ip_allowed_for_admin(event):
            msg = f"Admin features are restricted to authorized networks. Your IP {source_ip(event)} is not allowed."
        return {"statusCode": 403, "headers": CORS, "body": json.dumps({"error": msg})}

    try:
        # ---- USERS ----
        total_users = 0
        admin_count = 0
        confirmed_users = 0
        paginator = cognito.get_paginator("list_users")
        for page in paginator.paginate(UserPoolId=USER_POOL_ID, Limit=60):
            for u in page.get("Users", []):
                total_users += 1
                if u.get("UserStatus") == "CONFIRMED":
                    confirmed_users += 1
                groups_resp = cognito.admin_list_groups_for_user(
                    Username=u["Username"], UserPoolId=USER_POOL_ID
                )
                if any(g["GroupName"] == "admin" for g in groups_resp.get("Groups", [])):
                    admin_count += 1

        # ---- IMAGES (via FEED GSI) ----
        feed_resp = table.query(
            IndexName="GSI1",
            KeyConditionExpression=Key("GSI1PK").eq("FEED"),
            ScanIndexForward=False,
        )
        feed_items = feed_resp.get("Items", [])

        total_images = len(feed_items)

        # Top tags + top uploaders + recent uploads
        tag_counter = Counter()
        uploader_counter = Counter()
        uploader_display = {}  # userId -> friendly label (name/email)
        recent = []
        for it in feed_items:
            for t in it.get("tags", []):
                if t != "untagged":
                    tag_counter[t] += 1
            uid = it.get("userId", "unknown")
            uploader_counter[uid] += 1
            # Remember the best display name we've seen for this user
            label = it.get("userName") or it.get("userEmail") or uid
            if uid not in uploader_display or len(label) > len(uploader_display[uid]):
                uploader_display[uid] = label
            if len(recent) < 8:
                recent.append({
                    "imageId": it.get("imageId"),
                    "userId": uid,
                    "userName": it.get("userName", ""),
                    "userEmail": it.get("userEmail", ""),
                    "caption": it.get("caption", ""),
                    "tags": list(it.get("tags", []))[:3],
                    "urls": json.loads(it.get("urls", "{}")),
                    "createdAt": int(it.get("createdAt", 0)),
                })

        top_tags = [{"tag": t, "count": c} for t, c in tag_counter.most_common(8)]
        top_uploaders = [
            {"userId": u, "label": uploader_display.get(u, u), "count": c}
            for u, c in uploader_counter.most_common(5)
        ]

        return {
            "statusCode": 200,
            "headers": CORS,
            "body": json.dumps({
                "users": {
                    "total": total_users,
                    "confirmed": confirmed_users,
                    "admins": admin_count,
                    "viewers": max(0, total_users - admin_count),
                },
                "images": {
                    "total": total_images,
                    "uniqueTags": len(tag_counter),
                },
                "topTags": top_tags,
                "topUploaders": top_uploaders,
                "recentUploads": recent,
            }),
        }
    except Exception as e:
        return {
            "statusCode": 500,
            "headers": CORS,
            "body": json.dumps({"error": str(e)}),
        }
