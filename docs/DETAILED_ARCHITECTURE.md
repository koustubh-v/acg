# Agent Commerce Gateway (ACG) — Detailed System & AWS Architecture

This document provides the complete technical architecture of **Agent Commerce Gateway (ACG)**, covering the backend gateway, security boundaries, transactional guarantees, AWS infrastructure, and deployment topology.

---

## 1. High-Level Cloud & Runtime Architecture

```mermaid
flowchart TB
    subgraph External["External Clients & Providers"]
        Agent["Autonomous AI Agents<br/>(CLI / MCP / AgentCore)"]
        User["Merchant / Admin Users<br/>(Browser)"]
        RZP["Razorpay PSP<br/>(Auth + Manual Capture + Webhooks)"]
        Merch["Connected Merchant APIs<br/>(Mode A Poll / Mode B Push)"]
    end

    subgraph Edge["AWS Edge & Public Entry (EC2 Profile A)"]
        Caddy["Caddy 2 Reverse Proxy<br/>(Ports 80 / 443, Security Headers, Gzip)"]
    end

    subgraph App["Private Docker Network (acg_internal)"]
        API["ACG Fastify API<br/>(ACG_RUN_MODE=api, :3000)<br/>REST / ACP / MCP / Webhooks / Ops"]
        UI["Next.js Dashboard<br/>(:3001, NextAuth v5)<br/>Admin / Merchant / Demo / AWS Status"]
        Pub["Outbox Publisher<br/>(ACG_RUN_MODE=outbox-publisher)<br/>Polls PENDING Outbox"]
        Worker["SQS Consumer Worker<br/>(ACG_RUN_MODE=sqs-worker)<br/>Idempotent Event Handler"]
        PG[("PostgreSQL 16<br/>(Private :5432, Persistent Volume)")]
        RD[("Redis 7<br/>(Private :6379, AOF, Auth)")]
    end

    subgraph AWS["AWS Managed Services (ap-south-1)"]
        SQS["Amazon SQS (4 Queues + 4 DLQs)<br/>orders · notifications · reconciliation · catalog-sync<br/>SSE-SQS · 20s Long Poll · SSL Only"]
        S3["Amazon S3 (2 Private Buckets)<br/>Audit JSONL Archives · Catalog Snapshots<br/>AES-256 · Versioned · Block Public Access"]
        IAM["AWS IAM Workload Roles<br/>acg-demo-api-role · acg-demo-worker-role<br/>EC2 Instance Profile (No Static Keys)"]
        EB["EventBridge Scheduler<br/>5m Recon · 5m Inv Cleanup · 10m Callback<br/>30m Catalog · Daily Audit Export"]
        CW["Amazon CloudWatch<br/>6 Log Groups · Ops Dashboard<br/>DLQ & Backlog Alarms -> SNS"]
        BR["Amazon Bedrock<br/>(Converse API, apac.amazon.nova-lite-v1:0)<br/>Tool-Use Reasoning Layer"]
    end

    Agent -->|"Bearer JWT / MCP Streamable HTTP"| Caddy
    User -->|"HTTPS"| Caddy
    RZP -->|"HMAC Signed Webhooks"| Caddy
    Caddy -->|"/api/v1/* /acp/* /mcp /health"| API
    Caddy -->|"/*"| UI

    API --> PG
    API --> RD
    API -->|"Converse API (Optional)"| BR
    API -->|"Ops Snapshot / Archive"| S3
    UI --> PG
    UI -->|"Server-side OPS_API_TOKEN"| API

    Pub -->|"Claim PENDING Rows"| PG
    Pub -->|"SendMessage (No Secrets)"| SQS
    EB -->|"SendMessage (execution-id)"| SQS
    SQS -->|"Long Poll ReceiveMessage"| Worker
    Worker -->|"Idempotent State Transitions"| PG
    Worker -->|"Create Order / Status"| RZP
    Worker -->|"Signed Webhooks"| Merch
    Worker -->|"Audit JSONL / Snapshots"| S3

    API -.->|"Structured JSON + EMF"| CW
    Pub -.->|"Structured JSON + EMF"| CW
    Worker -.->|"Structured JSON + EMF"| CW
    IAM -.->|"Scoped Instance Profile"| App
```

---

## 2. Transaction Engine & Money-Action Gate State Machine

```mermaid
stateDiagram-v2
    [*] --> INTENT_CREATED: commerceInitiateCheckout()
    INTENT_CREATED --> GATE_REJECTED: Policy Denied (Cap / Session / Velocity / SKU / Drift)
    GATE_REJECTED --> [*]: Locks Released + Audit Event

    INTENT_CREATED --> GATE_APPROVED: All Deterministic Checks Pass
    GATE_APPROVED --> OUTBOX_WRITTEN: Atomic DB Write (Order + PaymentIntent + Outbox)
    OUTBOX_WRITTEN --> PSP_PENDING: Atomic Worker Claim (updateMany status=OUTBOX_WRITTEN)
    PSP_PENDING --> PSP_INITIATED: Razorpay Order Created (payment_capture=false)
    PSP_PENDING --> PSP_FAILED: Razorpay Error (Locks Released)

    PSP_INITIATED --> PSP_AUTHORIZED: Webhook payment.authorized
    PSP_AUTHORIZED --> CAPTURE_SKIPPED: Pre-Capture Gate Fails (Stock / Velocity)
    CAPTURE_SKIPPED --> [*]: Locks Released (Auth Auto-Releases)

    PSP_AUTHORIZED --> PSP_SUCCEEDED: Pre-Capture Gate Passes -> Manual Capture
    PSP_SUCCEEDED --> CONFIRMED: Order CONFIRMED + Outbox NOTIFY_MERCHANT + NOTIFY_AGENT

    PSP_INITIATED --> UNCERTAIN: Timeout / Webhook Dropped
    PSP_AUTHORIZED --> UNCERTAIN: Capture Network Timeout
    UNCERTAIN --> PSP_SUCCEEDED: Reconciler Confirms Captured
    UNCERTAIN --> PSP_FAILED: Reconciler Confirms Failed / Expired
    INTENT_CREATED --> FAILED: commerceCancelCheckout() (Order CANCELLED)
    PSP_SUCCEEDED --> REFUNDED: Webhook refund.processed
```

**Deterministic Guarantees**
- The LLM (**Bedrock**) never accesses Razorpay capture APIs, database credentials, Redis credentials, or policy mutations.
- **State hashing** (`CartMandate`) binds cart items, quantities, prices, and total to the checkout mandate so silent cart tampering fails with `CartStateError`.
- **Two-phase Money-Action Gate**:
  1. `runGate()` runs before creating any Razorpay order (per-transaction cap, per-session spend cap, hourly velocity cap, SKU `agentPurchasable` flag, amount drift check).
  2. `runPreCaptureGate()` runs after `payment.authorized` and **before** manual capture (live inventory stock check + concurrent velocity check).
- **Idempotency at DB level**:
  - `PaymentIntent.idempotencyKey` (`@unique`)
  - `TransactionEvent.pspEventId` (`@unique`) + SHA-256 hash chain (`prevHash`)
  - Conditional `updateMany` claim on `OUTBOX_WRITTEN -> PSP_PENDING` prevents concurrent duplicate SQS deliveries from creating two Razorpay orders.
  - `WebhookDelivery` checked for `succeeded: true` before re-delivering merchant webhooks.

---

## 3. Transactional Outbox + Amazon SQS Delivery Sequence

```mermaid
sequenceDiagram
    participant C as Commerce Engine
    participant DB as PostgreSQL
    participant P as Outbox Publisher
    participant Q as Amazon SQS (+ DLQ)
    participant W as SQS Consumer Worker
    participant M as Merchant / Razorpay

    C->>DB: TX: insert Order + PaymentIntent + Outbox (PENDING)
    DB-->>C: Commit OK (no SQS call inside TX)

    loop Every 3s (pollIntervalMs)
        P->>DB: Recover stuck PROCESSING rows (>5m; mark FAILED if attempts >= maxAttempts)
        P->>DB: Select PENDING rows (nextRetryAt <= now)
        P->>DB: Optimistic claim (PENDING -> PROCESSING, attempts + 1)
        P->>Q: SendMessage (versioned CommerceEvent v1.0, secrets redacted)
        Note over P,Q: Publisher crash after send is safe: worker is idempotent by outboxId
    end

    loop 20s Long Poll (4 channels)
        W->>Q: ReceiveMessage (VisibilityTimeout=60-180s)
        W->>W: Start visibility heartbeat (every timeout/2)
        W->>DB: Verify outbox.status != DONE & atomic state claim
        W->>M: Execute Razorpay order creation / HMAC-signed webhook
        M-->>W: 2xx OK
        W->>DB: Mark outbox DONE + append hash-chained TransactionEvent
        W->>Q: DeleteMessage (acknowledge ONLY after durable DB commit)
    end
```

---

## 4. EventBridge Scheduler & Payment Reconciliation Flow

```mermaid
flowchart LR
    subgraph Schedules["EventBridge Scheduler (acg-demo-scheduler)"]
        S1["Payment Reconciliation<br/>rate(5 minutes)"]
        S2["Inventory Cleanup<br/>rate(5 minutes)"]
        S3["Callback Retry<br/>rate(10 minutes)"]
        S4["Catalog Sync<br/>rate(30 minutes)"]
        S5["Audit Archive Export<br/>rate(1 day)"]
    end

    S1 -->|"execution-id"| QR["SQS: reconciliation"]
    S2 -->|"execution-id"| QR
    S3 -->|"execution-id"| QN["SQS: notifications"]
    S4 -->|"execution-id"| QC["SQS: catalog-sync"]
    S5 -->|"execution-id"| QC

    QR --> W["ACG SQS Worker"]
    QN --> W
    QC --> W

    W -->|"Fetch stuck intents"| PG[("PostgreSQL")]
    W -->|"fetchRazorpayOrderStatus()"| RZP["Razorpay API"]
    RZP -->|"captured"| OK["Update PSP_SUCCEEDED + CONFIRMED"]
    RZP -->|"authorized"| PRE["Re-run handlePaymentAuthorized<br/>(Pre-Capture Gate!)"]
    RZP -->|"failed / >15m empty"| FAIL["Mark PSP_FAILED + Release Locks"]
    OK --> EV["Append RECONCILED Event"]
    PRE --> EV
    FAIL --> EV
    W -->|"Daily JSONL (redacted + SHA-256)"| S3B["S3: audit bucket"]
```

---

## 5. Multi-Agent Protocol & Security Boundaries

```mermaid
flowchart LR
    subgraph Agents["AI Agent Ecosystem"]
        CLI["CLI Agent (agent-client/)"]
        AC["Bedrock AgentCore Gateway"]
        ACPClient["ACP OAuth Client"]
    end

    subgraph Auth["Authentication & Validation Layer"]
        JWT["/acp/oauth/token<br/>(client_credentials JWT)"]
        MCPAuth["MCP Bearer / JWT Auth<br/>(MCP_AUTH_REQUIRED=true)"]
        Zod["Zod Schema Validation<br/>& Prompt-Injection Sanitizer"]
    end

    subgraph Transports["ACG Transports"]
        HTTP["Streamable HTTP: /mcp<br/>(Session-isolated)"]
        SSE["Legacy SSE: /mcp/sse<br/>(Per-session Server)"]
        STDIO["Local stdio: src/mcp/stdio.ts"]
        ACP["ACP REST: /acp/*"]
    end

    subgraph Core["Deterministic Commerce Core"]
        IR["Canonical IR (Products / Cart / Orders)"]
        Gate["Money-Action Gate"]
        Log["Hash-Chained Audit Log"]
    end

    CLI --> STDIO
    CLI --> SSE
    AC --> MCPAuth --> HTTP
    ACPClient --> JWT --> ACP

    HTTP --> Zod --> Core
    SSE --> Zod
    STDIO --> Zod
    ACP --> Core
    Core --> Log
```

---

## 6. Key Data Model (PostgreSQL / Prisma)

```mermaid
erDiagram
    Merchant ||--o| MerchantSyncConfig : configures
    Merchant ||--o{ Product : owns
    Merchant ||--o{ Cart : hosts
    Merchant ||--o{ Order : fulfills
    Merchant ||--o{ PaymentIntent : settles
    Merchant ||--o{ User : has

    Product ||--o{ ProductVariant : has
    ProductVariant ||--o| Inventory : tracks

    Cart ||--o{ CartItem : contains
    Cart ||--o{ CartMandate : binds_state_hash
    Cart ||--o| Order : converts_to

    Order ||--o{ PaymentIntent : pays_via
    PaymentIntent ||--o{ TransactionEvent : audits_hash_chain
    PaymentIntent ||--o{ Outbox : emits_atomically
    Outbox ||--o{ WebhookDelivery : tracks_attempts
```

---

## 7. Security & IAM Isolation Matrix

| Role / Component | Permitted Actions | Explicitly Denied |
|---|---|---|
| `acg-demo-api-role` (EC2 instance profile) | `sqs:SendMessage`, `sqs:GetQueueAttributes`, scoped `bedrock:InvokeModel*`, scoped S3 audit/catalog buckets, ACG CloudWatch log groups, optional single-ARN Secrets Manager, SSM core | No `Action: "*"`, no IAM mutations, no public DB/Redis access |
| `acg-demo-worker-role` | SQS receive/delete/visibility/send on ACG queues only, scoped S3 buckets, ACG log groups, optional single-ARN secret read | No Bedrock invocation needed, no IAM mutations |
| `acg-demo-scheduler-role` | `sqs:SendMessage` only on reconciliation, notification, and catalog queues | No read/delete/admin permissions |
| Bedrock LLM Tools | Read catalog, manage scoped cart, check gate, request approval, initiate gated checkout | No direct Razorpay capture, no DB/Redis creds, no policy writes, no cross-merchant access |
| Dashboard Client JS | Public UI + NextAuth session cookies | `OPS_API_TOKEN`, DB URL, Razorpay secrets, and AWS credentials stay strictly server-side |

---

## 8. Execution Modes (Single Backend Image)

| `ACG_RUN_MODE` | HTTP Server | Outbox Publisher | SQS Consumers | Local Reconciler | Use Case |
|---|---|---|---|---|---|
| `all` | Yes | If enabled | If SQS enabled | Unless disabled | Local dev |
| `api` | Yes | No | No | No | Profile A/B API container |
| `outbox-publisher` | No | Yes | No | No | Dedicated durable publisher |
| `sqs-worker` | No | No | Yes | Unless disabled | Dedicated scalable worker |
| `mcp` | Yes | No | No | No | Dedicated MCP server endpoint |
