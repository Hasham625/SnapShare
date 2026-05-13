import json
import os
import uuid
import base64
import boto3

s3 = boto3.client("s3")
UPLOADS_BUCKET = os.environ["UPLOADS_BUCKET"]

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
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


def is_admin(event):
    claims = get_claims(event) or {}
    groups = claims.get("cognito:groups", []) or []
    return "admin" in groups


def handler(event, context):
    claims = get_claims(event)
    if not claims:
        return {
            "statusCode": 401,
            "headers": {**CORS, "Content-Type": "application/json"},
            "body": json.dumps({"error": "Authentication required to upload"}),
        }

    try:
        body = json.loads(event.get("body") or "{}")
        filename = body.get("filename", "image.jpg")
        content_type = body.get("contentType", "image/jpeg")
        # Use the Cognito sub as the canonical user identifier — it's always
        # present in the id_token and stable across email changes.
        user_id = (claims.get("sub") or claims.get("email") or "anonymous").lower()
        user_name = (claims.get("name") or "").strip()
        user_email = (claims.get("email") or "").strip().lower()
        caption = body.get("caption", "")

        image_id = str(uuid.uuid4())
        ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else "jpg"
        key = f"uploads/{user_id}/{image_id}.{ext}"

        # S3 metadata values are HTTP header values — keep them ASCII-only.
        def safe(s):
            try:
                return s.encode("ascii", "ignore").decode("ascii")[:200]
            except Exception:
                return ""

        metadata = {
            "userid": user_id,
            "imageid": image_id,
            "caption": safe(caption),
            "username": safe(user_name),
            "useremail": safe(user_email),
        }

        url = s3.generate_presigned_url(
            "put_object",
            Params={
                "Bucket": UPLOADS_BUCKET,
                "Key": key,
                "ContentType": content_type,
                "Metadata": metadata,
            },
            ExpiresIn=300,
        )

        return {
            "statusCode": 200,
            "headers": {**CORS, "Content-Type": "application/json"},
            "body": json.dumps({
                "uploadUrl": url,
                "imageId": image_id,
                "key": key,
                "userId": user_id,
                "userName": metadata["username"],
                "userEmail": metadata["useremail"],
                "caption": metadata["caption"],
            }),
        }
    except Exception as e:
        return {
            "statusCode": 500,
            "headers": CORS,
            "body": json.dumps({"error": str(e)}),
        }
