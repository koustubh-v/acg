# AWS Deployment Guide

## Profile A: Minimal AWS EC2 Deployment (Recommended for Deadline & Budget)

Runs PostgreSQL and Redis privately inside Docker Compose (not exposed publicly), HTTPS via Caddy, and connects to real AWS SQS, Bedrock, S3, EventBridge Scheduler, and CloudWatch using an EC2 IAM instance profile.

### 1. Provision Core AWS Services (CDK)

```bash
cd infra/aws
npm install
npm run build
npx cdk synth
# Confirm AWS account/region and review billable resources before deploying:
aws sts get-caller-identity
npx cdk deploy --all
```

Record the stack outputs (`OrderQueueUrl`, `NotificationQueueUrl`, `ReconciliationQueueUrl`, `CatalogQueueUrl`, `AuditBucketName`, `CatalogBucketName`).

### 2. Configure EC2 Instance

1. Launch an Ubuntu/Amazon Linux EC2 instance (e.g., `t3.small` or `t3.medium`).
2. Attach the `acg-demo-ec2-profile` IAM instance profile created by `AcgIamStack`.
3. Security Group inbound rules: only ports `80` and `443` (use AWS Systems Manager Session Manager instead of opening SSH `22` publicly).
4. Install Docker and Docker Compose v2.

### 3. Deploy ACG

```bash
cp .env.example .env.production
# Populate DATABASE_URL (pointing to internal host `postgres:5432`), REDIS_URL (`redis://redis:6379`),
# POSTGRES_PASSWORD, REDIS_PASSWORD, JWT_SECRET, WEBHOOK_SIGNING_SECRET, OPS_API_TOKEN,
# RAZORPAY_*, ACG_DOMAIN, and AWS_* outputs from CDK.

docker compose -f docker-compose.aws.yml --env-file .env.production up -d --build
docker compose -f docker-compose.aws.yml exec api npx prisma migrate deploy
```

### 4. Verify

- `https://<your-domain>/health` → returns `{ "status": "ok", "awsEnabled": true, "queueProvider": "sqs" }`
- Authenticated Admin Dashboard → `/admin/aws-status`

## Profile B: Managed Production Deployment (Proposed Future Enhancement)

For production scale:
- Push `Dockerfile` and `dashboard/Dockerfile` images to **Amazon ECR**.
- Run **ECS Fargate** services (`api`, `outbox-publisher`, `sqs-worker`, `dashboard`) in private subnets behind an **Application Load Balancer** with ACM TLS certificates.
- Replace containerized PostgreSQL with **Amazon RDS PostgreSQL 16** (private subnet, SSL enforced, automated backups, `prisma migrate deploy`).
- Replace containerized Redis with **Amazon ElastiCache (Redis OSS or Valkey)** (`rediss://`, `REDIS_TLS_ENABLED=true`).
- Account for outbound access (NAT Gateway or VPC endpoints for SQS, S3, Bedrock Runtime, Secrets Manager, CloudWatch Logs).

## Safe Cleanup

```bash
docker compose -f docker-compose.aws.yml down
cd infra/aws && npx cdk destroy --all
```

> S3 buckets are configured with `RemovalPolicy.RETAIN` to prevent accidental loss of archived data.
