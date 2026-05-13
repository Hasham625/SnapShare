#!/bin/bash
set -e

REGION="${AWS_REGION:-us-east-1}"
STACK_NAME="snapshare"

echo "==> Building SAM project..."
sam build

echo "==> Deploying stack (this takes 3-6 minutes)..."
sam deploy --region "$REGION"

echo "==> Fetching stack outputs..."
OUTPUTS=$(aws cloudformation describe-stacks \
  --stack-name "$STACK_NAME" \
  --region "$REGION" \
  --query "Stacks[0].Outputs" \
  --output json)

API_URL=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='ApiUrl'][0])")
UPLOADS=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='UploadsBucket'][0])")
FRONTEND_URL=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='FrontendBucketUrl'][0])")
FRONTEND_BUCKET=$(echo "$FRONTEND_URL" | sed 's|http://||' | sed 's|.s3-website.*||')
USER_POOL=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='UserPoolId'][0])")
CLIENT_ID=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='UserPoolClientId'][0])")
QUEUE_ARN=$(echo "$OUTPUTS" | python3 -c "import sys,json;print([o['OutputValue'] for o in json.load(sys.stdin) if o['OutputKey']=='ProcessingQueueArn'][0])")

echo "==> Configuring S3 -> SQS notification on uploads bucket..."
aws s3api put-bucket-notification-configuration \
  --bucket "$UPLOADS" \
  --notification-configuration "{
    \"QueueConfigurations\": [{
      \"QueueArn\": \"$QUEUE_ARN\",
      \"Events\": [\"s3:ObjectCreated:*\"],
      \"Filter\": {\"Key\": {\"FilterRules\": [{\"Name\": \"prefix\", \"Value\": \"uploads/\"}]}}
    }]
  }"

echo "==> Generating frontend/config.js..."
cat > frontend/config.js <<EOF
window.SNAPSHARE_CONFIG = {
  API_URL: "$API_URL",
  USER_POOL_ID: "$USER_POOL",
  USER_POOL_CLIENT_ID: "$CLIENT_ID",
  REGION: "$REGION",
};
EOF

echo "==> Uploading frontend to S3..."
aws s3 cp frontend/ "s3://$FRONTEND_BUCKET/" --recursive

echo ""
echo "============================================================"
echo "  Done! Open your app at:"
echo "  $FRONTEND_URL"
echo "============================================================"
