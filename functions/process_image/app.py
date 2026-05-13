import json
import os
import time
import urllib.parse
import boto3

s3 = boto3.client("s3")
ddb = boto3.client("dynamodb")
rek = boto3.client("rekognition")

TABLE_NAME = os.environ["TABLE_NAME"]
PROCESSED_BUCKET = os.environ["PROCESSED_BUCKET"]
CLOUDFRONT_DOMAIN = os.environ.get("CLOUDFRONT_DOMAIN", "")


def detect_tags(bucket, key):
    """Use Rekognition to detect labels (tags) from the S3 object directly."""
    try:
        resp = rek.detect_labels(
            Image={"S3Object": {"Bucket": bucket, "Name": key}},
            MaxLabels=10,
            MinConfidence=70,
        )
        return [label["Name"].lower() for label in resp.get("Labels", [])]
    except Exception as e:
        print(f"Rekognition labels error: {e}")
        return []


def is_safe(bucket, key):
    """Moderation check via Rekognition."""
    try:
        resp = rek.detect_moderation_labels(
            Image={"S3Object": {"Bucket": bucket, "Name": key}},
            MinConfidence=80,
        )
        return len(resp.get("ModerationLabels", [])) == 0
    except Exception as e:
        print(f"Rekognition moderation error: {e}")
        return True


def copy_to_processed(src_bucket, src_key, image_id):
    """Copy the original image into the processed bucket under a clean key."""
    ext = src_key.rsplit(".", 1)[-1].lower() if "." in src_key else "jpg"
    out_key = f"images/{image_id}/original.{ext}"
    s3.copy_object(
        Bucket=PROCESSED_BUCKET,
        Key=out_key,
        CopySource={"Bucket": src_bucket, "Key": src_key},
        MetadataDirective="REPLACE",
        ContentType=f"image/{ 'jpeg' if ext in ('jpg','jpeg') else ext }",
        CacheControl="public, max-age=86400",
    )
    return out_key


def build_urls(out_key):
    if CLOUDFRONT_DOMAIN:
        base = f"https://{CLOUDFRONT_DOMAIN}/{out_key}"
    else:
        base = f"https://{PROCESSED_BUCKET}.s3.amazonaws.com/{out_key}"
    # All variants point to the same original (no resize step in this version).
    return {"thumb": base, "medium": base, "large": base}


def process_one(bucket, key):
    print(f"Processing s3://{bucket}/{key}")
    head = s3.head_object(Bucket=bucket, Key=key)
    metadata = head.get("Metadata", {})
    user_id = metadata.get("userid", "anonymous")
    image_id = metadata.get("imageid", key.split("/")[-1].split(".")[0])
    caption = metadata.get("caption", "")
    user_name = metadata.get("username", "")
    user_email = metadata.get("useremail", "")

    # Content moderation via Rekognition
    if not is_safe(bucket, key):
        print(f"Image {image_id} flagged by moderation; skipping.")
        return

    # AI tagging via Rekognition
    tags = detect_tags(bucket, key)

    # Copy original into processed bucket for public CDN access
    out_key = copy_to_processed(bucket, key, image_id)
    urls = build_urls(out_key)

    timestamp = int(time.time() * 1000)
    ts_str = str(timestamp).zfill(15)

    # Image metadata record (with GSI1 for the public feed)
    image_item = {
        "PK": {"S": f"IMAGE#{image_id}"},
        "SK": {"S": "METADATA"},
        "imageId": {"S": image_id},
        "userId": {"S": user_id},
        "caption": {"S": caption},
        "tags": {"SS": tags if tags else ["untagged"]},
        "urls": {"S": json.dumps(urls)},
        "createdAt": {"N": str(timestamp)},
        "GSI1PK": {"S": "FEED"},
        "GSI1SK": {"S": ts_str},
    }
    if user_name:
        image_item["userName"] = {"S": user_name}
    if user_email:
        image_item["userEmail"] = {"S": user_email}
    ddb.put_item(TableName=TABLE_NAME, Item=image_item)

    # User -> image index
    ddb.put_item(
        TableName=TABLE_NAME,
        Item={
            "PK": {"S": f"USER#{user_id}"},
            "SK": {"S": f"IMAGE#{ts_str}#{image_id}"},
            "imageId": {"S": image_id},
            "createdAt": {"N": str(timestamp)},
        },
    )

    # Tag indices for tag-based search
    for tag in tags:
        ddb.put_item(
            TableName=TABLE_NAME,
            Item={
                "PK": {"S": f"TAG#{tag}"},
                "SK": {"S": f"{ts_str}#{image_id}"},
                "imageId": {"S": image_id},
                "userId": {"S": user_id},
                "createdAt": {"N": str(timestamp)},
            },
        )

    print(f"Processed image {image_id} with tags {tags}")


def handler(event, context):
    """Triggered by SQS messages containing S3 event notifications."""
    for record in event.get("Records", []):
        try:
            body = json.loads(record["body"])
            for s3_record in body.get("Records", []):
                bucket = s3_record["s3"]["bucket"]["name"]
                key = urllib.parse.unquote_plus(s3_record["s3"]["object"]["key"])
                process_one(bucket, key)
        except Exception as e:
            print(f"Error processing record: {e}")
            raise
    return {"statusCode": 200}
