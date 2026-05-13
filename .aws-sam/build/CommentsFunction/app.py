import json
import os
import uuid
import base64
import time
import boto3
from boto3.dynamodb.conditions import Key

dynamodb = boto3.resource("dynamodb")
TABLE_NAME = os.environ["TABLE_NAME"]
table = dynamodb.Table(TABLE_NAME)

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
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


def list_comments(image_id):
    resp = table.query(
        KeyConditionExpression=Key("PK").eq(f"IMAGE#{image_id}") & Key("SK").begins_with("COMMENT#"),
        ScanIndexForward=False,
        Limit=50,
    )
    items = []
    for it in resp.get("Items", []):
        items.append({
            "commentId": it.get("commentId"),
            "text": it.get("text"),
            "userId": it.get("userId"),
            "userName": it.get("userName"),
            "createdAt": int(it.get("createdAt", 0)),
        })
    return respond(200, {"items": items, "count": len(items)})


def add_comment(image_id, claims, body):
    text = (body.get("text") or "").strip()
    if not text:
        return respond(400, {"error": "Comment text required"})
    if len(text) > 500:
        text = text[:500]

    comment_id = str(uuid.uuid4())
    ts = int(time.time() * 1000)
    ts_str = str(ts).zfill(15)

    user_email = claims.get("email") or "unknown"
    user_name = claims.get("name") or user_email

    table.put_item(Item={
        "PK": f"IMAGE#{image_id}",
        "SK": f"COMMENT#{ts_str}#{comment_id}",
        "commentId": comment_id,
        "text": text,
        "userId": user_email,
        "userName": user_name,
        "createdAt": ts,
    })

    return respond(200, {
        "commentId": comment_id,
        "text": text,
        "userId": user_email,
        "userName": user_name,
        "createdAt": ts,
    })


def delete_comment(image_id, comment_id, claims):
    # Only admin OR comment author can delete
    is_admin = "admin" in (claims.get("cognito:groups") or [])
    user_email = claims.get("email")

    # Need to find the comment (we don't know its timestamp)
    resp = table.query(
        KeyConditionExpression=Key("PK").eq(f"IMAGE#{image_id}") & Key("SK").begins_with("COMMENT#"),
    )
    target = None
    for it in resp.get("Items", []):
        if it.get("commentId") == comment_id:
            target = it
            break

    if not target:
        return respond(404, {"error": "Comment not found"})

    if not is_admin and target.get("userId") != user_email:
        return respond(403, {"error": "Cannot delete another user's comment"})

    table.delete_item(Key={"PK": target["PK"], "SK": target["SK"]})
    return respond(200, {"deleted": True, "commentId": comment_id})


def handler(event, context):
    method = (event.get("httpMethod") or "").upper()
    resource = event.get("resource", "")
    path_params = event.get("pathParameters") or {}
    image_id = path_params.get("imageId")

    if method == "GET" and resource == "/images/{imageId}/comments":
        return list_comments(image_id)

    # All write operations require auth
    claims = get_claims(event)
    if not claims:
        return respond(401, {"error": "Authentication required"})

    try:
        body = json.loads(event.get("body") or "{}")
    except Exception:
        body = {}

    if method == "POST" and resource == "/images/{imageId}/comments":
        return add_comment(image_id, claims, body)

    if method == "DELETE" and resource == "/images/{imageId}/comments/{commentId}":
        return delete_comment(image_id, path_params.get("commentId"), claims)

    return respond(404, {"error": "Not found"})
