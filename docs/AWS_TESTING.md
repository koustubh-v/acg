# AWS Testing & Validation Guide

## Unit Tests (Mocked AWS SDK — No Docker or AWS Required)

```bash
npm run test:aws
```

Covers (`test/unit/aws-integration.test.ts`):
- Central AWS config validation (`AWS_ENABLED=false`, SQS/Bedrock/S3/Secrets misconfiguration)
- Sensitive data redaction (`redactSensitiveData`)
- SQS channel routing, FIFO detection, envelope schema validation, secret stripping (`buildOutboxCommerceEvent`)
- Mocked `SqsQueueProvider` publish, receive (skipping malformed JSON for DLQ), acknowledge, visibility extension
- Bedrock tool argument validation, scope enforcement, unknown tool blocking, prompt-injection sanitization
- Mocked `S3StorageProvider` key formatting, AES-256 encryption, SHA-256 integrity verification, content-type enforcement, sanitized audit JSONL archives
- Mocked `SecretsManagerProvider` TTL caching and sanitized error messages

## Existing Testcontainers Suite (Requires Docker)

```bash
npm run test
npm run test:unit
npm run test:integration
```

## Real AWS Smoke Tests (After Provisioning)

1. `GET /api/v1/ops/aws-status` (with `Authorization: Bearer $OPS_API_TOKEN`) — confirms live SQS queue attributes and S3 `HeadBucket`.
2. `POST /api/v1/ops/outbox/publish` — publishes pending outbox rows to SQS.
3. `POST /api/v1/ops/s3/snapshot/<merchantId>` — uploads a real catalog snapshot to S3 and returns SHA-256 checksum.
4. `POST /api/v1/ops/s3/archive-audit` — exports sanitized audit JSONL batch to S3.
5. `POST /api/v1/ops/agent/chat` — tests live Bedrock `Converse` tool loop.
6. `POST /api/v1/ops/reconcile` — runs payment reconciliation against Razorpay test mode.

> Do not conflate mocked unit tests with live AWS smoke tests. Real AWS execution must be verified only after CDK provisioning and credential setup.
