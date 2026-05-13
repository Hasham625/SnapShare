import json
import os
import time
import uuid
import base64
import boto3
from boto3.dynamodb.conditions import Key

cognito = boto3.client("cognito-idp")
dynamodb = boto3.resource("dynamodb")
s3 = boto3.client("s3")

USER_POOL_ID = os.environ["USER_POOL_ID"]
TABLE_NAME = os.environ["TABLE_NAME"]
PROCESSED_BUCKET = os.environ["PROCESSED_BUCKET"]
table = dynamodb.Table(TABLE_NAME)


def log_activity(actor, action, target, details=""):
    """Write an audit log entry to DynamoDB."""
    try:
        ts = int(time.time() * 1000)
        ts_str = str(ts).zfill(15)
        table.put_item(Item={
            "PK": "ACTIVITY",
            "SK": f"{ts_str}#{uuid.uuid4().hex[:8]}",
            "action": action,
            "actor": actor,
            "target": target or "",
            "details": details or "",
            "createdAt": ts,
        })
    except Exception as e:
        print(f"Activity log error: {e}")

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "POST,DELETE,OPTIONS",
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


def respond(code, body):
    return {"statusCode": code, "headers": CORS, "body": json.dumps(body)}


# ---------- USER ACTIONS ----------
def change_role(actor, username, action):
    """action: 'promote' or 'demote'"""
    if action == "promote":
        cognito.admin_add_user_to_group(
            UserPoolId=USER_POOL_ID, Username=username, GroupName="admin"
        )
        log_activity(actor, "promote_user", username, "promoted to admin")
        return respond(200, {"ok": True, "username": username, "role": "admin"})
    elif action == "demote":
        try:
            cognito.admin_remove_user_from_group(
                UserPoolId=USER_POOL_ID, Username=username, GroupName="admin"
            )
        except cognito.exceptions.ResourceNotFoundException:
            pass
        log_activity(actor, "demote_user", username, "demoted to viewer")
        return respond(200, {"ok": True, "username": username, "role": "user"})
    else:
        return respond(400, {"error": "action must be 'promote' or 'demote'"})


def change_status(actor, username, action):
    """action: 'enable' or 'disable'"""
    if action == "disable":
        cognito.admin_disable_user(UserPoolId=USER_POOL_ID, Username=username)
        log_activity(actor, "disable_user", username, "account disabled")
        return respond(200, {"ok": True, "username": username, "enabled": False})
    elif action == "enable":
        cognito.admin_enable_user(UserPoolId=USER_POOL_ID, Username=username)
        log_activity(actor, "enable_user", username, "account enabled")
        return respond(200, {"ok": True, "username": username, "enabled": True})
    else:
        return respond(400, {"error": "action must be 'enable' or 'disable'"})


def delete_user(actor, username):
    cognito.admin_delete_user(UserPoolId=USER_POOL_ID, Username=username)
    log_activity(actor, "delete_user", username, "account permanently deleted")
    return respond(200, {"ok": True, "username": username, "deleted": True})


# ---------- IMAGE ACTIONS ----------
def delete_image(actor, image_id):
    """Delete an image: metadata, user index, tag indices, and S3 objects."""
    # Get metadata first to know the tags + uploader
    meta = table.get_item(
        Key={"PK": f"IMAGE#{image_id}", "SK": "METADATA"}
    ).get("Item")
    if not meta:
        return respond(404, {"error": "Image not found"})

    user_id = meta.get("userId", "")
    tags = list(meta.get("tags", [])) or []
    urls = json.loads(meta.get("urls", "{}"))
    created_at = int(meta.get("createdAt", 0))
    ts_str = str(created_at).zfill(15)

    # Delete S3 objects (best effort)
    try:
        # All variants live under images/<imageId>/
        listed = s3.list_objects_v2(Bucket=PROCESSED_BUCKET, Prefix=f"images/{image_id}/")
        if "Contents" in listed:
            s3.delete_objects(
                Bucket=PROCESSED_BUCKET,
                Delete={"Objects": [{"Key": o["Key"]} for o in listed["Contents"]]},
            )
    except Exception as e:
        print(f"S3 cleanup error: {e}")

    # Delete DynamoDB metadata
    table.delete_item(Key={"PK": f"IMAGE#{image_id}", "SK": "METADATA"})

    # Delete user -> image index
    if user_id:
        try:
            # SK = IMAGE#<ts>#<imageId>
            user_resp = table.query(
                KeyConditionExpression=Key("PK").eq(f"USER#{user_id}")
                & Key("SK").begins_with(f"IMAGE#{ts_str}#{image_id}")
            )
            for it in user_resp.get("Items", []):
                table.delete_item(Key={"PK": it["PK"], "SK": it["SK"]})
        except Exception as e:
            print(f"User index cleanup error: {e}")

    # Delete tag indices
    for tag in tags:
        try:
            table.delete_item(Key={"PK": f"TAG#{tag}", "SK": f"{ts_str}#{image_id}"})
        except Exception as e:
            print(f"Tag index cleanup error: {e}")

    log_activity(actor, "delete_image", image_id, f"removed image with caption '{meta.get('caption','')[:60]}'")
    return respond(200, {"ok": True, "imageId": image_id, "deleted": True})


# ---------- DISPATCH ----------
def handler(event, context):
    claims = get_claims(event) or {}
    if "admin" not in (claims.get("cognito:groups") or []):
        return respond(403, {"error": "Admin access required"})
    if not ip_allowed_for_admin(event):
        return respond(403, {"error": f"Admin features are restricted to authorized networks. Your IP {source_ip(event)} is not allowed."})

    actor = claims.get("email") or claims.get("sub") or "unknown"
    resource = event.get("resource", "")
    method = (event.get("httpMethod") or "").upper()
    path_params = event.get("pathParameters") or {}

    try:
        body = json.loads(event.get("body") or "{}")
    except Exception:
        body = {}

    try:
        if resource == "/admin/users/{username}/role" and method == "POST":
            return change_role(actor, path_params.get("username"), body.get("action"))
        if resource == "/admin/users/{username}/status" and method == "POST":
            return change_status(actor, path_params.get("username"), body.get("action"))
        if resource == "/admin/users/{username}" and method == "DELETE":
            return delete_user(actor, path_params.get("username"))
        if resource == "/admin/images/{imageId}" and method == "DELETE":
            return delete_image(actor, path_params.get("imageId"))

        return respond(404, {"error": f"No route for {method} {resource}"})
    except Exception as e:
        return respond(500, {"error": str(e)})
