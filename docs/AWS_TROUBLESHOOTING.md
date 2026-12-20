# AWS Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Startup fails: `AWS_SQS_ORDER_QUEUE_URL is required` | `AWS_SQS_ENABLED=true` or `QUEUE_PROVIDER=sqs` without queue URL | Populate `AWS_SQS_ORDER_QUEUE_URL` from CDK outputs or set `QUEUE_PROVIDER=existing` |
| Startup fails: `AWS_BEDROCK_MODEL_ID is required` | `AWS_BEDROCK_ENABLED=true` without model ID | Set a model ID enabled in your configured `AWS_BEDROCK_REGION` |
| `401 unauthorized` on `/api/v1/ops/aws-status` | Missing/mismatched `OPS_API_TOKEN` | Set matching `OPS_API_TOKEN` in both backend and dashboard `.env.production` |
| `503 bedrock_disabled` / `s3_disabled` | Integration toggle off | Enable `AWS_ENABLED=true` + service toggle + required resource identifiers |
| Duplicate SQS messages processed | Standard SQS at-least-once delivery or publisher crash | Expected behavior — ACG enforces DB idempotency via `outbox.status === 'DONE'`, `webhookDelivery`, and `pspOrderId` checks |
| Messages piling up in DLQ | Downstream merchant API down, invalid payload, or Razorpay error | Inspect CloudWatch logs for `acg-sqs-worker`, check `outbox.errorMessage`, fix root cause, then redrive DLQ |
| Bedrock `AccessDeniedException` | Model access not enabled or IAM role missing policy | Enable model access in Bedrock console and check `AcgIamStack` `bedrockModelArns` |
| Local & AWS reconciler both firing | `AWS_DISABLE_LOCAL_SCHEDULER=false` | Set `AWS_DISABLE_LOCAL_SCHEDULER=true` when EventBridge Scheduler owns the schedule |
