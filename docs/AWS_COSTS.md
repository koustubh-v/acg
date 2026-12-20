# AWS Cost Considerations

## Profile A: Minimal Demo Deployment (Recommended)

| Service | Estimate Drivers | Notes |
|---|---|---|
| Amazon EC2 (`t3.small` / `t3.medium`) | Instance hours + EBS volume + public IPv4 | Single host runs API, workers, dashboard, Postgres, Redis, Caddy |
| Amazon SQS (4 queues + 4 DLQs) | Requests (1M free tier/month) | Negligible for demo traffic |
| EventBridge Scheduler | Invocations (14M free tier/month) | 5 schedules ≈ 18k invocations/month |
| Amazon Bedrock | Input/output tokens per model | Pay-per-use; capped by `AWS_BEDROCK_MAX_TOKENS` and `AWS_BEDROCK_MAX_TOOL_CALLS` |
| Amazon S3 | Storage + PUT/GET requests | Lifecycle policies expire snapshots after 90d, audit archives transition to IA at 90d |
| CloudWatch Logs & Alarms | Log ingestion + retention | Retention defaults to 14 days to control cost |
| AWS Secrets Manager | Per-secret monthly fee + API calls | Optional; cached in-process (`AWS_SECRETS_CACHE_TTL_SECONDS`) |

## Profile B: Managed Production Cost Drivers (Why Optional for Deadline)

- **ECS Fargate tasks** (4 separate services)
- **Application Load Balancer** (hourly + LCU charges)
- **Amazon RDS PostgreSQL** (instance hours + storage + backups)
- **Amazon ElastiCache** (node hours)
- **NAT Gateways** (significant hourly + per-GB data processing fee if private subnets reach Bedrock, Razorpay, and merchant APIs without VPC endpoints)
- **Public IPv4 addresses** (per-hour charge on ALB / NAT / public EC2)

> Always check current AWS regional pricing before provisioning billable resources.
