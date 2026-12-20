# Agent Commerce Gateway (ACG)

> **Built for the Bharat Builds Tour Hackathon · Winter Hacks · AWS**

<p align="left">
  <img src="https://img.shields.io/badge/AWS-Deployed%20(ap--south--1)-FF9900?logo=amazonaws&logoColor=white" />
  <img src="https://img.shields.io/badge/Amazon%20SQS-Live%20%2B%20DLQs-FF4F8B?logo=amazonsqs&logoColor=white" />
  <img src="https://img.shields.io/badge/Amazon%20S3-AES--256%20%2B%20Versioned-569A31?logo=amazons3&logoColor=white" />
  <img src="https://img.shields.io/badge/Amazon%20Bedrock-Converse%20API-01A88D?logo=amazonaws&logoColor=white" />
  <img src="https://img.shields.io/badge/AWS%20CDK-5%20Stacks%20Live-232F3E?logo=amazonaws&logoColor=white" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" />
  <img src="https://img.shields.io/badge/Next.js-16-000000?logo=nextdotjs&logoColor=white" />
  <img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white" />
  <img src="https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white" />
  <img src="https://img.shields.io/badge/Fastify-4-000000?logo=fastify&logoColor=white" />
</p>

**Agent Commerce Gateway (ACG)** is an AWS-powered agentic commerce infrastructure platform that lets autonomous AI agents safely discover merchant products, build carts, validate deterministic spending rules, and execute commerce transactions — without ever giving an LLM direct access to payment capture, database credentials, or merchant secrets.

Instead of rebuilding a commerce backend from scratch, ACG layers **production AWS cloud primitives** around its Canonical Intermediate Representation (IR), two-phase **Money-Action Gate**, hash-chained audit trail, and **Razorpay manual-capture** flow.

---

## Live AWS Deployment (`ap-south-1`, Account `774888248178`)

| Endpoint | URL | Verified Status |
|---|---|---|
| **Web App & Landing Page (HTTPS)** | [https://16.4.26.104.nip.io](https://16.4.26.104.nip.io) | `HTTP/2 200` (Let's Encrypt TLS, HSTS) |
| **Login Portal** | [https://16.4.26.104.nip.io/login](https://16.4.26.104.nip.io/login) | `HTTP/2 200` |
| **Demo Agent Playground** | [https://16.4.26.104.nip.io/demo](https://16.4.26.104.nip.io/demo) | `HTTP/2 200` |
| **Admin AWS Status Dashboard** | [https://16.4.26.104.nip.io/admin/aws-status](https://16.4.26.104.nip.io/admin/aws-status) | `307` -> `/login` (admin auth enforced) |
| **Backend Health Endpoint** | [https://16.4.26.104.nip.io/health](https://16.4.26.104.nip.io/health) | `200` (`awsEnabled: true`, `queueProvider: sqs`) |
| **Ops Telemetry API** | `https://16.4.26.104.nip.io/api/v1/ops/aws-status` | `401` unauth · `200` w/ Bearer `OPS_API_TOKEN` |
| **Remote MCP Endpoint (AgentCore-Ready)** | `https://16.4.26.104.nip.io/mcp` | Streamable HTTP + legacy SSE & stdio |

---

## AWS Architecture

For full sequence diagrams, ER diagram, IAM matrix, and failure-recovery flows, see **[docs/DETAILED_ARCHITECTURE.md](docs/DETAILED_ARCHITECTURE.md)**.

```mermaid
flowchart TB
    subgraph External["External Clients & Providers"]
        Agents["AI Agents<br/>(CLI / MCP / AgentCore)"]
        Users["Merchant / Admin Users"]
        RZP["Razorpay PSP<br/>(Manual Capture + Webhooks)"]
        Merch["Merchant APIs<br/>(Mode A Poll / Mode B Push)"]
    end

    subgraph EC2["Amazon EC2 (i-0c6b251be846e3e46 · t3.medium · Ports 80/443 Only)"]
        Caddy["Caddy 2 Reverse Proxy<br/>(Auto TLS + HSTS + Security Headers)"]
        API["ACG Fastify API (:3000)<br/>REST / ACP / MCP / Ops / Webhooks"]
        UI["Next.js Dashboard (:3001)<br/>Admin / Merchant / Demo / AWS Status"]
        Pub["Outbox Publisher<br/>(Polls PENDING Outbox)"]
        Worker["SQS Consumer Worker<br/>(Idempotent Event Handler)"]
        PG[("PostgreSQL 16<br/>(Private Network)")]
        RD[("Redis 7<br/>(Private Network, Auth)")]
    end

    subgraph AWS["AWS Managed Services (ap-south-1)"]
        SQS["Amazon SQS (4 Queues + 4 DLQs)<br/>orders · notifications · reconciliation · catalog-sync"]
        EB["EventBridge Scheduler (5 Rules)<br/>5m Recon · 5m Cleanup · 10m Retry · 30m Sync · 1d Audit"]
        S3["Amazon S3 (2 Private Buckets)<br/>AES-256 · Versioned · Block Public Access"]
        CW["Amazon CloudWatch<br/>6 Log Groups · Dashboard · 8 Alarms -> SNS"]
        IAM["AWS IAM Workload Roles<br/>EC2 Instance Profile (No Static Keys)"]
        BR["Amazon Bedrock<br/>(Converse API · Tool-Use Loop)"]
    end

    Agents -->|"MCP Streamable HTTP / ACP"| Caddy
    Users -->|"HTTPS"| Caddy
    RZP -->|"HMAC Webhooks"| Caddy
    Caddy --> API
    Caddy --> UI

    API --> PG
    API --> RD
    API -->|"Converse API"| BR
    UI --> PG
    UI -->|"Server-side OPS_API_TOKEN"| API

    Pub -->|"Claim PENDING"| PG
    Pub -->|"Versioned CommerceEvent"| SQS
    EB -->|"execution-id"| SQS
    SQS -->|"20s Long Poll"| Worker
    Worker -->|"Atomic DB Transitions"| PG
    Worker --> RZP
    Worker -->|"HMAC Webhooks"| Merch
    Worker -->|"Redacted JSONL + SHA-256"| S3

    API -.->|"JSON Logs + EMF"| CW
    Pub -.->|"JSON Logs + EMF"| CW
    Worker -.->|"JSON Logs + EMF"| CW
    IAM -.->|"Scoped Credentials"| EC2
```

---

## AWS Services Used & Live Verification Status

| AWS Service | Role in ACG | Provisioned Resource (`ap-south-1`) | Verification Status |
|---|---|---|---|
| **Amazon EC2 + IAM Instance Profile** | Hosts Profile A Docker Compose stack with Caddy auto-HTTPS, private DB/Redis, and SSM management (no port 22) | `i-0c6b251be846e3e46` (`t3.medium`, `16.4.26.104`, `sg-09be97cb11ed7e09d`) | **Live & verified** (`https://16.4.26.104.nip.io`) |
| **Amazon SQS (+ Dead-Letter Queues)** | Durable async backbone decoupled from PostgreSQL via the transactional outbox pattern (20s long poll, SSE-SQS, SSL enforced) | `acg-demo-orders`, `acg-demo-notifications`, `acg-demo-reconciliation`, `acg-demo-catalog-sync` (+ 4 DLQs) | **Live & verified** (publish → receive → ack, `75ms`, EventBridge drain to `0` visible) |
| **Amazon EventBridge Scheduler** | Triggers scheduled background jobs into SQS with unique `<aws.scheduler.execution-id>` correlation IDs | `acg-demo-scheduler` (5 rules: reconciliation, cleanup, retries, catalog sync, daily audit export) | **Live & verified** (12 real scheduled messages processed by EC2 worker) |
| **Amazon S3** | Private archival storage for sanitized `.jsonl` audit trail batches and JSON catalog snapshots with SHA-256 integrity metadata | `acg-demo-audit-774888248178-ap-south-1`, `acg-demo-catalog-774888248178-ap-south-1` | **Live & verified** (`AES256`, versioned, Block Public Access 4/4 `true`, Bearer token `[REDACTED]`) |
| **Amazon CloudWatch + SNS** | Centralized JSON logs, EMF custom metrics, operations dashboard, and DLQ/backlog alarms | 6 log groups, dashboard `acg-demo-operations`, 8 alarms -> `acg-demo-alarms` | **Live & verified** (EMF metrics emitted by EC2 worker) |
| **AWS IAM** | Least-privilege workload roles with zero `Action: "*"` and zero static keys on EC2 | `acg-demo-api-role`, `acg-demo-worker-role`, `acg-demo-scheduler-role`, `acg-demo-ec2-profile` | **Live & verified** (scoped SQS consume + SSM enabled) |
| **AWS CDK (TypeScript IaC)** | Repeatable provisioning for queues, storage, IAM, scheduler, and observability | `infra/aws/` (`5` stacks deployed) | **Live & verified** (`cdk synth` + `cdk deploy`) |
| **Amazon Bedrock (`Converse` API)** | Optional AI reasoning & tool-selection layer with strict Zod validation, scope guards, and prompt-injection filtering | Model `apac.amazon.nova-lite-v1:0` (active in `ap-south-1`) | **Code complete & unit-tested** — live call blocked by AWS new-account verification/validation gate |
| **Bedrock AgentCore Gateway (MCP)** | AWS-native remote MCP connectivity | Remote Streamable HTTP `/mcp` + Bearer/JWT auth | **Code deployed on EC2** — Gateway target provisioning pending AWS account access |
| **AWS Secrets Manager** | Optional runtime secret provider with TTL caching and sanitized errors | `src/infrastructure/aws/secrets.service.ts` | **Implemented & unit-tested** (mocked SDK) |
| **ECS Fargate / RDS / ElastiCache (Profile B)** | Managed production upgrade path (`REDIS_TLS_ENABLED` already supported) | — | **Documented** in [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md) |

---

## Live AWS Verification Evidence (`2026-12-20`)

- **Local Quality Gates**:
  - `npm run typecheck` — **PASS (0 errors)** *(all 16 pre-existing TypeScript errors fixed)*
  - `npm run build` — **PASS (0 errors)** *(strict `tsc`, no workaround flags)*
  - `npm --prefix dashboard run build` — **PASS (0 errors)** *(fixed Prisma `Decimal` Server Action serialization bug)*
  - `npm run test:aws` — **19/19 PASS** *(0 Jest open handles)*
  - `npm --prefix infra/aws run build && npx cdk synth` — **PASS (5 stacks synthesized)**
- **Live AWS Smoke Tests & EC2 Execution**:
  - **SQS**: Real publish/receive/ack (`MessageId: 1795daa8-4d06-4410-a521-f35662f3594b`); EC2 `sqs-worker` drained 12 live EventBridge Scheduler messages cleanly to `0` visible.
  - **S3**: Live redacted audit archive uploaded (`audit/smoke-test/2026/12/20/smoke-1797765708198.jsonl`, `AES256`, `VersionId: V9mBxeSmR0adpyBM85Bd7IhiCAea7zFS`, SHA-256 verified, Bearer token confirmed `[REDACTED]`). Automated EventBridge export wrote `audit/platform/2026/12/20/audit-2026-12-20T11-43-41-466Z.jsonl`.
  - **Ops API**: `GET /api/v1/ops/aws-status` confirmed `sqs: healthy (75ms)` and `s3: healthy (46ms)`, and returns `401` without Bearer token.
  - **Reconciliation**: `POST /api/v1/ops/reconcile` returned `{"status":"completed","processed":0,"errors":0}`.
  - **Bedrock**: Live call to `apac.amazon.nova-lite-v1:0` reached AWS and returned the new-account verification/validation gate (`AccessDeniedException` / `ValidationException: Operation not allowed`). Retry once AWS finishes account verification.

---

## Core Commerce Flow & Transaction Guarantees

### Transactional Outbox + SQS Delivery

1. Commerce operation executes inside a PostgreSQL transaction (`Order` + `PaymentIntent` + `Outbox` row `PENDING`). **SQS is never called inside the DB transaction.**
2. **Outbox Publisher** (`src/sync/outbox/publisher.ts`) optimistically claims `PENDING` rows, strips secrets via `redactSensitiveData`, and publishes a versioned `CommerceEvent` envelope to Amazon SQS.
3. **SQS Consumer Worker** (`src/jobs/sqs-worker.ts`) long-polls all 4 queues, maintains visibility heartbeats, enforces **atomic DB state-transition claims** (`OUTBOX_WRITTEN -> PSP_PENDING`) to block concurrent duplicate Razorpay orders, and calls `DeleteMessage` **only after durable completion**.
4. Stuck `PROCESSING` rows recover safely up to `maxAttempts`, then transition to `FAILED` for DLQ inspection.

### Two-Phase Money-Action Gate

1. **Pre-Checkout Gate (`runGate`)**: Checks cart mandate `stateHash`, amount drift, per-transaction cap, per-session spend cap, hourly velocity limit, and SKU `agentPurchasable` flag. Rejections write `GATE_REJECTED` and release inventory locks with zero payment initiated.
2. **Pre-Capture Gate (`runPreCaptureGate`)**: Razorpay orders are created with `payment_capture: false`. When `payment.authorized` arrives, live stock and velocity are re-validated before calling manual capture; failures record `CAPTURE_SKIPPED` and release locks.

### Security & Isolation

- **No static AWS credentials on EC2** (uses `acg-demo-ec2-profile` + IMDSv2 enforced).
- **Only ports `80` and `443` open** on EC2 security group `sg-09be97cb11ed7e09d` (no SSH port `22`, no public DB/Redis).
- **LLM Isolation**: Amazon Bedrock can only call Zod-validated, merchant-scoped ACG tools; prompt-injection patterns in merchant product descriptions are filtered (`sanitizeUntrustedMerchantText`); Bedrock cannot directly capture payments, query Postgres/Redis, or modify policies.
- **Secret Redaction**: `redactSensitiveData` strips Bearer tokens, passwords, signing secrets, and Razorpay keys from structured CloudWatch logs, SQS envelopes, and S3 JSONL archives.
- **Dashboard Security**: `/admin/aws-status` is a server-rendered Next.js route protected by NextAuth admin role check; `OPS_API_TOKEN` never enters client JS bundles.

---

## Core Architecture Diagrams

![ACG High Level Architecture](assets/acg-architecture.png)
<p align="center"><em>Fig 1: Main ACG Architecture</em></p>

![ACG Process Flow](assets/acg-process-flow.jpeg)
<p align="center"><em>Fig 2: End-to-End Agentic Commerce Process Flow</em></p>

![ACG Translation Layer](assets/acg-translation-layer.png)
<p align="center"><em>Fig 3: Canonical IR Translation Layer</em></p>

![Phase A & B: Intent & Gate Validation](assets/acg-phase-a-b.png)
<p align="center"><em>Fig 4.1: Phase A &amp; B — Intent &amp; Money-Action Gate Validation</em></p>

![Phase C, D & E: PSP Orchestration & Fulfillment](assets/acg-phase-c-d-e.png)
<p align="center"><em>Fig 4.2: Phase C, D &amp; E — PSP Orchestration &amp; Fulfillment</em></p>

![Reconciliation Architecture](assets/acg-reconciliation-architecture.png)
<p align="center"><em>Fig 5: Resiliency &amp; Payment Reconciliation Architecture</em></p>

---

## Repository Structure

```text
.
├── assets/                       # Architecture diagrams and media assets
├── dashboard/                    # Next.js 16 Admin, Merchant, Demo & AWS Status UI
│   ├── Dockerfile                # Multi-stage non-root frontend image
│   └── src/app/admin/aws-status/ # Live AWS probes & outbox/reconciliation page
├── deploy/
│   └── Caddyfile                 # Auto-TLS reverse proxy (HTTP/2 + security headers)
├── docs/                         # Detailed AWS & architecture documentation
│   ├── DETAILED_ARCHITECTURE.md  # Full cloud/state/sequence/ER/IAM diagrams
│   ├── AWS_ARCHITECTURE.md       # AWS component mapping
│   ├── AWS_SETUP.md              # Env vars & IAM/CLI authentication
│   ├── AWS_DEPLOYMENT.md         # Profile A (EC2) & Profile B (ECS/RDS) guides
│   ├── AWS_AGENTCORE_MCP.md      # Remote MCP & AgentCore Gateway setup
│   ├── AWS_SECURITY.md           # Threat controls & least-privilege matrix
│   ├── AWS_COSTS.md              # Cost drivers & optimization notes
│   ├── AWS_DEMO.md               # Demo scenarios
│   ├── AWS_TESTING.md            # Unit/integration/live smoke test guide
│   └── AWS_TROUBLESHOOTING.md    # Common issues & fixes
├── infra/aws/                    # AWS CDK TypeScript IaC (5 stacks)
│   ├── bin/acg-infra.ts
│   ├── config/env.ts
│   └── stacks/
│       ├── queue-stack.ts        # 4 encrypted SQS queues + 4 DLQs
│       ├── storage-stack.ts      # 2 private versioned AES-256 S3 buckets
│       ├── iam-stack.ts          # Least-privilege workload roles + EC2 profile
│       ├── scheduler-stack.ts    # 5 EventBridge Scheduler -> SQS rules
│       └── observability-stack.ts# CloudWatch log groups, dashboard & alarms
├── prisma/                       # PostgreSQL schema & migrations
├── src/
│   ├── infrastructure/aws/       # Centralized AWS SDK v3 layer (SQS, Bedrock, S3, Secrets, EMF, Health)
│   ├── sync/outbox/              # Atomic outbox writer & durable publisher
│   ├── jobs/                     # BullMQ workers + idempotent SQS consumer worker
│   ├── ops/router.ts             # Auth-protected /api/v1/ops/* endpoints
│   ├── mcp/                      # Streamable HTTP (/mcp), SSE (/mcp/sse) & stdio (stdio.ts)
│   ├── acp/                      # Agent Commerce Protocol (OAuth + checkout)
│   ├── commerce/                 # Transaction engine, state hashing, locks
│   ├── payments/                 # Money-Action Gate, Razorpay, reconciler, event log
│   ├── ir/                       # Canonical Intermediate Representation
│   ├── ingestion/                # Mode A polling & Mode B push adapters
│   ├── webhooks/                 # HMAC-verified Razorpay & merchant webhooks
│   ├── server.ts                 # Fastify server setup
│   └── index.ts                  # Multi-mode entrypoint (all | api | outbox-publisher | sqs-worker | mcp)
├── test/                         # Unit (mocked AWS) & Testcontainers suites
├── DEMO_SCRIPT.md                # 3-minute hackathon demo script
├── Dockerfile                    # Multi-stage non-root backend image
├── docker-compose.yml            # Local Postgres & Redis
└── docker-compose.aws.yml        # Profile A EC2 production stack
```

---

## Quick Start

### 1. Local Development (AWS Disabled — Default)

```bash
npm install
cp .env.example .env            # Keep AWS_ENABLED=false, QUEUE_PROVIDER=existing
docker compose up -d postgres redis
npx prisma migrate deploy
npm run dev                     # Backend API on http://localhost:3000
cd dashboard && npm install && npm run dev   # UI on http://localhost:3001
```

### 2. Local App Connected to Real AWS

```bash
# Authenticate via AWS CLI / SSO (never commit keys)
aws configure sso
aws sts get-caller-identity

# Provision CDK stacks (review diff before deploying)
cd infra/aws && npm install && npm run build && npx cdk synth
npx cdk deploy --all
```

Populate your untracked `.env` with the CDK outputs (`AWS_ENABLED=true`, `QUEUE_PROVIDER=sqs`, `AWS_SQS_*`, `AWS_S3_*`, `AWS_BEDROCK_*`, `OUTBOX_PUBLISHER_ENABLED=true`) and run the local commands above.

### 3. Deploy Full Stack to EC2 (Profile A)

See [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md) to launch an EC2 host with `acg-demo-ec2-profile` and start `docker compose -f docker-compose.aws.yml --env-file .env.production up -d --build`.

### 4. Tests & Builds

```bash
npm run typecheck               # Backend strict TS check
npm run build                   # Backend production build
npm run test:aws                # Mocked AWS SDK unit tests (19/19, no Docker/AWS needed)
npm run test                    # Full Testcontainers suite (requires Docker)
npm --prefix dashboard run build
npm --prefix infra/aws run synth
```

### 5. Cleanup After Hackathon Demo

```bash
# Terminate EC2 & delete security group (if deployed)
aws ec2 terminate-instances --instance-ids i-0c6b251be846e3e46 --region ap-south-1
aws ec2 delete-security-group --group-id sg-09be97cb11ed7e09d --region ap-south-1

# Tear down CDK stacks (S3 buckets use RemovalPolicy.RETAIN)
cd infra/aws && npx cdk destroy --all
```

---

## Documentation

- [Detailed System & AWS Architecture](docs/DETAILED_ARCHITECTURE.md)
- [3-Minute Demo Script](DEMO_SCRIPT.md)
- [AWS Architecture](docs/AWS_ARCHITECTURE.md)
- [AWS Setup & Env Vars](docs/AWS_SETUP.md)
- [AWS Deployment](docs/AWS_DEPLOYMENT.md)
- [AgentCore Gateway & MCP](docs/AWS_AGENTCORE_MCP.md)
- [AWS Security Model](docs/AWS_SECURITY.md)
- [AWS Cost Considerations](docs/AWS_COSTS.md)
- [AWS Demo Workflow](docs/AWS_DEMO.md)
- [AWS Testing Guide](docs/AWS_TESTING.md)
- [AWS Troubleshooting](docs/AWS_TROUBLESHOOTING.md)
- [Test Suite Guide](test/README.md)

## Known Limitations

- Live **Amazon Bedrock** inference is awaiting AWS new-account verification/validation clearance (`apac.amazon.nova-lite-v1:0` is active in `ap-south-1`).
- `/opt/acg/.env.production` on the EC2 host uses placeholder `RAZORPAY_*` keys until real Razorpay test-mode keys are configured via SSM.
- **Bedrock AgentCore Gateway** remote MCP target provisioning is documented but pending AWS account access/region setup.
- The `dashboard/` app has pre-existing ESLint warnings/errors in legacy UI effect components (`0` errors in `/admin/aws-status` and `AdminSidebar`).
- Not a claim of PCI DSS compliance; Razorpay handles all raw card instruments and CVVs.

## Hackathon & License

Built for the **Bharat Builds Tour Hackathon — Winter Hacks (AWS)** by [Koustubh Verma](https://github.com/koustubh-v). Provided "as is" without warranty of any kind.
