# AWS Architecture — Agent Commerce Gateway (ACG)

## Integration Status Summary

| Component | Status | Code Location |
|---|---|---|
| Centralized AWS Config & Clients | Implemented and tested locally | `src/infrastructure/aws/aws.config.ts`, `aws.clients.ts`, `aws.module.ts` |
| Amazon SQS + Transactional Outbox | Implemented and tested locally (mocked SDK) | `src/infrastructure/aws/sqs.service.ts`, `src/sync/outbox/publisher.ts`, `src/jobs/sqs-worker.ts` |
| Amazon Bedrock (`Converse` API) | Implemented and tested locally (tool guards/sanitization) | `src/infrastructure/aws/bedrock.service.ts`, `src/ops/router.ts` |
| Remote MCP Streamable HTTP (AgentCore-ready) | Implemented locally, pending AgentCore provisioning | `src/mcp/server.ts`, `src/mcp/stdio.ts` |
| EventBridge Scheduler → SQS | Implemented locally + CDK stack, pending provisioning | `src/jobs/sqs-worker.ts`, `infra/aws/stacks/scheduler-stack.ts` |
| Amazon S3 Catalog & Audit Archives | Implemented and tested locally (mocked SDK) | `src/infrastructure/aws/s3.service.ts` |
| AWS Secrets Manager | Implemented and tested locally (mocked SDK) | `src/infrastructure/aws/secrets.service.ts` |
| CloudWatch Structured JSON & EMF Metrics | Implemented locally + CDK dashboard/alarms | `src/infrastructure/aws/logger.ts`, `infra/aws/stacks/observability-stack.ts` |
| Admin AWS Status & Recovery Page | Implemented locally | `dashboard/src/app/admin/aws-status/page.tsx` |
| EC2 Docker Compose (Profile A) | Config ready, pending AWS deployment | `Dockerfile`, `dashboard/Dockerfile`, `docker-compose.aws.yml`, `deploy/Caddyfile` |
| ECS Fargate / RDS / ElastiCache (Profile B) | Proposed future enhancement | Documented in `docs/AWS_DEPLOYMENT.md` |

## Overall System Architecture

```mermaid
flowchart TD
    Agents["AI Agents (CLI / External / AgentCore)"] -->|"MCP HTTP / ACP / REST"| Proxy["Caddy HTTPS Proxy (Profile A) or ALB (Profile B)"]
    Proxy --> API["ACG Fastify API (src/server.ts)"]
    Proxy --> UI["Next.js Dashboard (dashboard/)"]

    API --> IR["Canonical IR"]
    API --> Gate["Money-Action Gate"]
    API --> Engine["Commerce Transaction Engine"]
    API -->|"Converse API"| Bedrock["Amazon Bedrock"]
    Bedrock -.->|"Validated Tool Calls"| API

    IR --> DB[("PostgreSQL / Amazon RDS")]
    IR --> Redis[("Redis / ElastiCache")]
    Engine --> DB

    DB -->|"Transactional Outbox Table"| Pub["Outbox Publisher"]
    Pub -->|"Versioned CommerceEvent"| SQS["Amazon SQS + DLQs"]
    Sched["EventBridge Scheduler"] -->|"Scheduled Jobs"| SQS
    SQS --> Worker["SQS Consumer Worker"]
    Worker --> Merchant["Merchant APIs"]
    Worker --> Razorpay["Razorpay (Manual Capture)"]
    Worker --> S3["Amazon S3 (Catalog & Audit Archives)"]

    API --> CW["CloudWatch Logs & EMF Metrics"]
    Pub --> CW
    Worker --> CW
    API --> SM["AWS Secrets Manager"]
```

## Transactional Outbox & SQS Flow

```mermaid
sequenceDiagram
    participant C as Commerce Engine
    participant DB as PostgreSQL
    participant P as Outbox Publisher
    participant Q as Amazon SQS
    participant W as SQS Worker
    participant M as Merchant / Razorpay

    C->>DB: Begin TX: write order + paymentIntent + outbox (PENDING)
    DB-->>C: Commit OK
    P->>DB: Poll PENDING outbox rows
    P->>DB: Optimistically mark PROCESSING
    P->>Q: SendMessage (versioned envelope, no secrets)
    W->>Q: ReceiveMessage (20s long poll)
    W->>DB: Check outbox status != DONE (idempotency)
    W->>M: Execute fulfillment / order creation
    M-->>W: Success
    W->>DB: Mark outbox DONE + audit event
    W->>Q: DeleteMessage (acknowledge)
```

## Money-Action Gate & Payment Capture Lifecycle

```mermaid
sequenceDiagram
    participant A as AI Agent / Bedrock
    participant G as Money-Action Gate
    participant R as Razorpay
    participant D as PostgreSQL

    A->>G: initiate_checkout (cartId, stateHash)
    G->>D: Verify mandate, stateHash, caps, velocity, SKU allowlist
    alt Policy Denied
        G->>D: Record GATE_REJECTED + release locks
        G-->>A: 403 / gate_rejected (no payment initiated)
    else Approved
        G->>D: Write OUTBOX_WRITTEN (CREATE_RAZORPAY_ORDER)
        R-->>D: Webhook: payment.authorized
        D->>G: runPreCaptureGate (live stock + velocity check)
        alt Pre-capture Approved
            G->>R: Manual capturePayment
            G->>D: Mark PSP_SUCCEEDED + CONFIRMED + trigger fulfillment outbox
        else Pre-capture Rejected
            G->>D: Mark CAPTURE_SKIPPED + release locks (funds auto-release)
        end
    end
```

## Payment Reconciliation Flow

```mermaid
flowchart LR
    EB["EventBridge Scheduler (rate 5m)"] --> SQS["SQS Reconciliation Queue"]
    SQS --> W["ACG SQS Worker"]
    W --> DB[("PostgreSQL: Stuck Intents")]
    W --> RZP["Razorpay: fetchOrderStatus"]
    RZP -->|"captured"| C["Mark PSP_SUCCEEDED / CONFIRMED"]
    RZP -->|"authorized"| P["Re-run handlePaymentAuthorized (Pre-Capture Gate)"]
    RZP -->|"failed / expired"| F["Mark PSP_FAILED + Release Locks"]
    C --> Audit["Append RECONCILED Audit Event"]
    P --> Audit
    F --> Audit
```

> Reconciliation never captures a payment blindly after a timeout; it always verifies authoritative Razorpay state and re-runs pre-capture validation.
