# AWS Security Model — Agent Commerce Gateway

## Core Principles

- **No long-lived AWS access keys in production**: Default SDK credential chain uses EC2 instance profiles or ECS task roles.
- **Least-privilege IAM** (`infra/aws/stacks/iam-stack.ts`):
  - `acg-<env>-api-role`: `sqs:SendMessage`, `sqs:GetQueueAttributes`, scoped `bedrock:InvokeModel*`, scoped S3 buckets, optional single-ARN `secretsmanager:GetSecretValue`, CloudWatch log group write.
  - `acg-<env>-worker-role`: SQS receive/delete/visibility/send on ACG queues only, scoped S3 buckets, optional single-ARN Secrets Manager read, CloudWatch log group write.
  - `acg-<env>-scheduler-role`: `sqs:SendMessage` only on reconciliation, notification, and catalog queues.
- **LLM isolation**: Amazon Bedrock can only invoke strictly validated ACG tool wrappers (`src/infrastructure/aws/bedrock.service.ts`). It has zero direct access to Razorpay capture APIs, PostgreSQL, Redis, AWS IAM/admin APIs, or policy mutations.
- **Prompt injection defense**: Merchant titles/descriptions are sanitized by `sanitizeUntrustedMerchantText` before returning to the model, and tool arguments are validated with Zod + merchant ownership checks.
- **No secrets in SQS or S3**: `buildOutboxCommerceEvent` and `archiveAuditBatch` pass payloads through `redactSensitiveData` so signing secrets, Bearer tokens, passwords, and Razorpay keys are never stored in queue messages or archive files.
- **Money-Action Gate cannot be bypassed**: Every checkout runs `runGate` (cap, session spend, velocity, SKU allowlist, amount drift) and every capture runs `runPreCaptureGate` (live stock + velocity) inside PostgreSQL-backed services.
- **Network & transport**: HTTPS via Caddy (Profile A) or ALB+ACM (Profile B). PostgreSQL and Redis are never exposed publicly. Strict CORS via `CORS_ALLOWED_ORIGINS`. Authenticated `/api/v1/ops/*` (`OPS_API_TOKEN` or admin JWT) and `/mcp*` (`MCP_AUTH_REQUIRED=true`).
- **Storage**: S3 buckets enforce SSL, AES-256 server-side encryption, Block Public Access, versioning, and SHA-256 metadata verification on download.
- **Compliance note**: ACG does not store raw card numbers or CVVs (Razorpay handles payment instruments). Using AWS and Razorpay does not by itself confer PCI DSS compliance.
