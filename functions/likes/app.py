import json
import os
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
    "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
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


def handler(event, context):
    claims = get_claims(event)
    if not claims:
        return respond(401, {"error": "Authentication required"})
    user_email = claims.get("email") or claims.get("sub")

    path_params = event.get("pathParameters") or {}
    image_id = path_params.get("imageId")
    if not image_id:
        return respond(400, {"error": "imageId required"})

    # Toggle like
    pk = f"IMAGE#{image_id}"
    sk = f"LIKE#{user_email}"

    existing = table.get_item(Key={"PK": pk, "SK": sk}).get("Item")
    if existing:
        table.delete_item(Key={"PK": pk, "SK": sk})
        liked = False
    else:
        table.put_item(Item={
            "PK": pk,
            "SK": sk,
            "userId": user_email,
            "createdAt": int(time.time() * 1000),
        })
        liked = True

    # Count likes
    cnt = table.query(
        KeyConditionExpression=Key("PK").eq(pk) & Key("SK").begins_with("LIKE#"),
        Select="COUNT",
    )

    return respond(200, {
        "imageId": image_id,
        "liked": liked,
        "likeCount": int(cnt.get("Count", 0)),
    })
