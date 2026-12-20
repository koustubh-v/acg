# Demo Script — Agent Commerce Gateway (AWS Integration)

> **Status Note:** This script documents the intended 3-minute live demonstration once AWS CLI authentication, CDK minimal provisioning (`acg-demo-queues`, `acg-demo-storage`, `acg-demo-iam`), and Bedrock model access are completed on your MacBook.

## Local Startup (2–3 Terminals)

```bash
# Terminal 1: Local PostgreSQL + Redis
docker compose up -d postgres redis

# Terminal 2: ACG Backend API + Outbox Publisher + SQS Worker (AWS enabled in .env)
npx prisma migrate deploy
npm run dev

# Terminal 3: Next.js Merchant & Admin Dashboard
cd dashboard && npm run dev
```

## 3-Minute Flow

1. **0:00–0:30 — Overview & Admin AWS Status**
   - Open `http://localhost:3001/admin/aws-status`.
   - Show live backend probes (SQS, S3, Bedrock), outbox queue counts, and policy rejection counter.
2. **0:30–1:15 — Amazon Bedrock Shopping Agent**
   - Send prompt to `POST /api/v1/ops/agent/chat`:
     > "Find a winter jacket and gloves within a total budget of ₹3,000, compare available products, and prepare my cart."
   - Show `toolTrace`: `search_products` → `compare_products` → `create_cart` / `add_cart_item` → `validate_spending_policy`.
3. **1:15–1:45 — Money-Action Gate Enforcement**
   - Attempt a purchase above `perTransactionCapINR`.
   - Show deterministic `gate_rejected` response (`per_transaction_cap`) with zero payment order created.
4. **1:45–2:30 — Razorpay Test Payment + Transactional Outbox → Amazon SQS**
   - Approve an in-budget cart in Razorpay **test mode** (`payment_capture: false`).
   - Trigger `payment.authorized` webhook → pre-capture gate → manual capture → outbox row committed → publisher sends versioned envelope to **Amazon SQS** → worker processes fulfillment & marks outbox `DONE`.
   - Show the **AWS SQS Console** (queue metrics / messages processed) and verify duplicate delivery is safely skipped.
5. **2:30–3:00 — Amazon S3 Archive & Recovery**
   - Call `POST /api/v1/ops/s3/archive-audit` (or show scheduled export).
   - Open the **AWS S3 Console** and show the encrypted, sanitized `.jsonl` archive object and SHA-256 checksum.
   - Show `POST /api/v1/ops/reconcile` (or EventBridge schedule) recovering any interrupted transaction safely.
