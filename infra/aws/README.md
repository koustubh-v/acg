# ACG AWS Infrastructure (AWS CDK)

Modular TypeScript AWS CDK stacks for Agent Commerce Gateway:

- `stacks/queue-stack.ts` — 4 encrypted SQS queues (`orders`, `notifications`, `reconciliation`, `catalog-sync`) with dead-letter queues and 20s long polling.
- `stacks/storage-stack.ts` — Private, encrypted, versioned S3 buckets for audit JSONL archives and catalog snapshots with Block Public Access and lifecycle rules.
- `stacks/iam-stack.ts` — Least-privilege workload IAM roles (`api-role`, `worker-role`) and EC2 instance profile (no `Action: "*"`).
- `stacks/scheduler-stack.ts` — EventBridge Scheduler rules targeting SQS queues (reconciliation, inventory cleanup, callback retry, catalog sync, audit export).
- `stacks/observability-stack.ts` — CloudWatch log groups, SNS alarm topic, DLQ/backlog alarms, and operational dashboard.

## Commands

```bash
cd infra/aws
npm install
npm run build        # Validate TypeScript
npm run synth        # Generate CloudFormation templates (no AWS changes)
npm run diff         # Preview changes against target AWS account/region
npm run deploy       # Provision stacks (requires AWS auth & approval)
npm run destroy      # Tear down demo stacks (S3 buckets have RETAIN policy)
```

> **Note:** S3 buckets use `RemovalPolicy.RETAIN` to protect audit and catalog data from accidental deletion. Delete buckets manually only after confirming backups.
> Profile B (ECS Fargate, RDS PostgreSQL, ElastiCache Valkey/Redis, ALB) is documented in `docs/AWS_DEPLOYMENT.md` and `docs/AWS_COSTS.md` before provisioning billable managed networking (NAT Gateways, ALB, RDS).
