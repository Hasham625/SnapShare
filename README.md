# SnapShare — Serverless Image Processing & Sharing Platform

A fully serverless, event-driven image sharing platform on AWS Free Tier.
Users sign up, upload images that are automatically processed (resize, watermark,
EXIF strip, AI-tagged via Rekognition), and share them via a global CDN.

## Architecture

```
                      ┌────────────────┐
   Browser ───────►   │   CloudFront    │ ◄─── (serves processed images)
       │              └────────────────┘
       │                      ▲
       │                      │
       ▼                      │
┌──────────────┐      ┌──────────────┐
│ S3 (frontend)│      │ S3 (processed)│
└──────────────┘      └──────────────┘
                              ▲
                              │ writes
       ┌──────────────────────┴────────────┐
       │                                    │
       │     ┌────────┐   ┌───────────┐    │
       │     │ SQS    │──►│  Lambda   │────┘
       │     └────────┘   │ Processor │
       │         ▲        │ (Pillow + │
       │         │        │ Rekognition)
       │   S3 events      └─────┬─────┘
       │         │              │
       │         │              ▼
┌──────┴───────┐ │      ┌──────────────┐
│ S3 (uploads) │◄┘      │  DynamoDB    │
└──────────────┘        │ (single-table│
       ▲                │  + GSI feed) │
       │                └──────────────┘
       │ presigned PUT          ▲
       │                        │
       │                ┌───────┴────────┐
       │                │ API Gateway    │
       │   ┌────────────┤ /presign       │
       │   │            │ /feed          │
       │   ▼            │ /search        │
   Browser              └────────────────┘
       │                        ▲
       └───── Cognito ──────────┘
              (login/signup)
```

## AWS Services Used (10)
| Service | Role |
|---|---|
| **S3** (3 buckets) | Uploads, processed images, static frontend |
| **Lambda** (4 functions) | Presign, async image processor, feed, search |
| **API Gateway** | REST endpoints |
| **DynamoDB** | Metadata, feed index (GSI1), tag indices |
| **SQS** | Async pipeline between S3 events and processor |
| **Cognito** | User authentication |
| **CloudFront** | Global CDN for processed images |
| **Rekognition** | AI tag detection + content moderation |
| **CloudWatch** | Logs + metrics |
| **IAM** | Least-privilege roles per Lambda |

## Prerequisites

```
brew install aws-sam-cli awscli
aws configure        # set access key, secret, default region (us-east-1)
```

## One-command deploy

```
cd "Cloud Project"
./deploy.sh
```

The script:
1. Runs `sam build` to package Lambdas
2. Runs `sam deploy` (creates ~30 AWS resources)
3. Wires the S3 → SQS notification (done post-deploy to avoid a circular dependency)
4. Generates `frontend/config.js` with stack outputs
5. Uploads the frontend to its S3 bucket
6. Prints the public URL

Total time: **5–8 minutes** from clean account.

## Manual fallback (if deploy.sh fails)

```
sam build
sam deploy --guided    # accept defaults
```

Then grab the outputs:
```
aws cloudformation describe-stacks --stack-name snapshare \
  --query "Stacks[0].Outputs" --output table
```

Configure S3 → SQS notification:
```
aws s3api put-bucket-notification-configuration \
  --bucket <UploadsBucket> \
  --notification-configuration '{
    "QueueConfigurations": [{
      "QueueArn": "<ProcessingQueueArn>",
      "Events": ["s3:ObjectCreated:*"],
      "Filter": {"Key": {"FilterRules": [{"Name":"prefix","Value":"uploads/"}]}}
    }]
  }'
```

Paste the outputs into `frontend/config.js`, then:
```
aws s3 cp frontend/ s3://<FrontendBucket>/ --recursive
```

## Using the app

1. Open the frontend URL printed at the end of `deploy.sh`
2. Click **Sign Up** → enter email + password (min 8 chars)
3. Check your email for the 6-digit verification code, then click **Confirm**
4. **Log in**
5. Pick an image, optionally add a caption, click **Upload**
6. Wait ~5 seconds → refresh the feed → image appears with auto-generated tags
7. Search by tag (e.g., "dog", "person", "outdoors")

## Team Work Breakdown (2 members)

### Member 1 — Backend & Data
- Authentication (Cognito User Pool + Client)
- Upload service (`presign_upload` Lambda + S3 presigned URLs)
- Async processing pipeline (S3 → SQS → Lambda)
- Image processor (`process_image`: Pillow resize, watermark, EXIF strip, Rekognition tagging + moderation)
- DynamoDB single-table schema with GSI1 for the feed and tag indices

### Member 2 — API, Frontend & DevOps
- REST API (`list_feed`, `search_tags` Lambdas via API Gateway)
- Frontend (HTML/JS with Cognito SDK, deployed to S3 + CloudFront)
- SAM Infrastructure-as-Code (`template.yaml`)
- Deployment automation (`deploy.sh`, CI-ready)
- CloudWatch logging, alarms, cost budgets

## Complexity Justification
- **Event-driven async architecture** — not request/response CRUD
- **AI/ML integration** — Rekognition auto-tagging + content moderation
- **DynamoDB single-table design** — PK/SK + GSI1 modeling for feed and tags
- **Multi-service orchestration** — 10 AWS services wired together
- **Full IaC + scripted deploy** — production-style deployment
- **Cost-aware design** — Pay-per-request DynamoDB, S3 lifecycle rules
  delete originals after 7 days, on-demand Lambdas, CloudFront PriceClass_100

## Free Tier Cost Guard
- **Set a billing alarm** at $1 in AWS Billing dashboard
- Lifecycle rule auto-deletes original uploads after 7 days
- All compute is pay-per-request (zero idle cost)
- Rekognition gives 5,000 free image analyses/month (first 12 months)

## Cleanup
```
aws s3 rm s3://snapshare-uploads-$(aws sts get-caller-identity --query Account --output text) --recursive
aws s3 rm s3://snapshare-processed-$(aws sts get-caller-identity --query Account --output text) --recursive
aws s3 rm s3://snapshare-frontend-$(aws sts get-caller-identity --query Account --output text) --recursive
sam delete --stack-name snapshare --no-prompts
```

## Project Layout
```
.
├── template.yaml              # SAM/CloudFormation infrastructure
├── samconfig.toml             # SAM CLI config
├── deploy.sh                  # One-shot deploy script
├── functions/
│   ├── presign_upload/app.py  # Issues S3 presigned PUT URLs
│   ├── process_image/app.py   # SQS-triggered image processor
│   ├── list_feed/app.py       # Returns public feed (GSI1 query)
│   └── search_tags/app.py     # Search by tag (TAG# partition)
└── frontend/
    ├── index.html
    ├── style.css
    ├── app.js                 # Cognito auth + upload + feed UI
    └── config.js              # Filled in by deploy.sh
```
