# AWS Technical Demo Workflow

## Scenario 1: Winter Shopping Purchase (Within Budget)

1. Prompt the Bedrock-backed endpoint (`POST /api/v1/ops/agent/chat`) with:
   > "Find a winter jacket and gloves within a total budget of ₹3,000, compare available products, and prepare my cart."
2. Show the returned `toolTrace`:
   - `search_products` → reads Canonical IR catalog
   - `compare_products` → compares candidates
   - `create_cart` / `add_cart_item` → reserves items and returns `stateHash`
   - `validate_spending_policy` → Money-Action Gate approves within ₹3,000
3. Complete checkout via Razorpay **test mode** (`payment_capture: false`).
4. Show `payment.authorized` webhook → `runPreCaptureGate` → manual capture → DB `outbox` row committed → **Outbox Publisher** sends versioned event to **Amazon SQS** → **SQS Worker** delivers signed merchant webhook & marks outbox `DONE`.
5. Open `/admin/aws-status` and CloudWatch Logs to inspect structured JSON logs and queue/reconciliation telemetry.

## Scenario 2: Spending Policy Violation

- Ask the agent to buy an item exceeding `perTransactionCapINR`.
- Money-Action Gate rejects it (`gate_rejected`, `per_transaction_cap`).
- No Razorpay order is created; rejection count increments on `/admin/aws-status`.

## Scenario 3: Automated Recovery via EventBridge Scheduler

- Trigger `PAYMENT_RECONCILIATION_REQUESTED` via EventBridge Scheduler (or `POST /api/v1/ops/reconcile`).
- Worker verifies authoritative Razorpay state, applies safe transitions, appends `RECONCILED` audit event, and releases locks for failed/expired intents.
