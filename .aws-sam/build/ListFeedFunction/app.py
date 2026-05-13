import json
import os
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


def count_engagement(image_id):
    """Return (likes, comments) for an image."""
    likes = table.query(
        KeyConditionExpression=Key("PK").eq(f"IMAGE#{image_id}") & Key("SK").begins_with("LIKE#"),
        Select="COUNT",
    ).get("Count", 0)
    comments = table.query(
        KeyConditionExpression=Key("PK").eq(f"IMAGE#{image_id}") & Key("SK").begins_with("COMMENT#"),
        Select="COUNT",
    ).get("Count", 0)
    return int(likes), int(comments)


def handler(event, context):
    try:
        params = event.get("queryStringParameters") or {}
        limit = int(params.get("limit", "20"))

        resp = table.query(
            IndexName="GSI1",
            KeyConditionExpression=Key("GSI1PK").eq("FEED"),
            ScanIndexForward=False,
            Limit=limit,
        )

        items = []
        for it in resp.get("Items", []):
            img_id = it.get("imageId")
            likes, comments = count_engagement(img_id) if img_id else (0, 0)
            items.append({
                "imageId": img_id,
                "userId": it.get("userId"),
                "userName": it.get("userName", ""),
                "userEmail": it.get("userEmail", ""),
                "caption": it.get("caption", ""),
                "tags": list(it.get("tags", [])),
                "urls": json.loads(it.get("urls", "{}")),
                "createdAt": int(it.get("createdAt", 0)),
                "likeCount": likes,
                "commentCount": comments,
            })

        return {
            "statusCode": 200,
            "headers": CORS,
            "body": json.dumps({"items": items, "count": len(items)}),
        }
    except Exception as e:
        return {
            "statusCode": 500,
            "headers": CORS,
            "body": json.dumps({"error": str(e)}),
        }
