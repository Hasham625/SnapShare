import json
import os
import base64
import secrets
import string
import boto3

cognito = boto3.client("cognito-idp")
USER_POOL_ID = os.environ["USER_POOL_ID"]

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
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
    if "admin" not in (claims.get("cognito:groups") or []):
        return False
    return ip_allowed_for_admin(event)


def respond(code, body):
    return {"statusCode": code, "headers": CORS, "body": json.dumps(body)}


def gen_temp_password():
    alphabet = string.ascii_letters + string.digits
    return "Tmp!" + "".join(secrets.choice(alphabet) for _ in range(10))


def handler(event, context):
    if not is_admin(event):
        msg = "Admin access required"
        if not ip_allowed_for_admin(event):
            msg = f"Admin features are restricted to authorized networks. Your IP {source_ip(event)} is not allowed."
        return respond(403, {"error": msg})

    try:
        body = json.loads(event.get("body") or "{}")
    except Exception:
        body = {}

    email = (body.get("email") or "").strip().lower()
    name = (body.get("name") or "").strip()
    role = body.get("role") or "user"

    if not email or "@" not in email:
        return respond(400, {"error": "Valid email is required"})
    if not name:
        return respond(400, {"error": "Name is required"})

    temp_password = gen_temp_password()

    try:
        cognito.admin_create_user(
            UserPoolId=USER_POOL_ID,
            Username=email,
            UserAttributes=[
                {"Name": "email", "Value": email},
                {"Name": "email_verified", "Value": "true"},
                {"Name": "name", "Value": name},
            ],
            TemporaryPassword=temp_password,
            DesiredDeliveryMediums=["EMAIL"],
        )

        if role == "admin":
            cognito.admin_add_user_to_group(
                UserPoolId=USER_POOL_ID,
                Username=email,
                GroupName="admin",
            )

        return respond(200, {
            "ok": True,
            "email": email,
            "name": name,
            "role": role,
            "tempPassword": temp_password,
        })
    except cognito.exceptions.UsernameExistsException:
        return respond(409, {"error": "A user with this email already exists"})
    except Exception as e:
        return respond(500, {"error": str(e)})
