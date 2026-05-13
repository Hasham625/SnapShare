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


def handler(event, context):
    try:
        params = event.get("queryStringParameters") or {}
        tag = (params.get("tag") or "").strip().lower()
        if not tag:
            return {
                "statusCode": 400,
                "headers": CORS,
                "body": json.dumps({"error": "tag query parameter required"}),
            }

        resp = table.query(
            KeyConditionExpression=Key("PK").eq(f"TAG#{tag}"),
            ScanIndexForward=False,
            Limit=20,
        )

        image_ids = [it["imageId"] for it in resp.get("Items", [])]
        items = []
        for image_id in image_ids:
            r = table.get_item(Key={"PK": f"IMAGE#{image_id}", "SK": "METADATA"})
            it = r.get("Item")
            if not it:
                continue
            items.append({
                "imageId": it.get("imageId"),
                "userId": it.get("userId"),
                "userName": it.get("userName", ""),
                "userEmail": it.get("userEmail", ""),
                "caption": it.get("caption", ""),
                "tags": list(it.get("tags", [])),
                "urls": json.loads(it.get("urls", "{}")),
                "createdAt": int(it.get("createdAt", 0)),
            })

        return {
            "statusCode": 200,
            "headers": CORS,
            "body": json.dumps({"tag": tag, "items": items, "count": len(items)}),
        }
    except Exception as e:
        return {
            "statusCode": 500,
            "headers": CORS,
            "body": json.dumps({"error": str(e)}),
        }
