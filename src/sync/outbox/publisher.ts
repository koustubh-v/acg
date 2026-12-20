import { prisma } from '../../db/client.js';
import { getAwsConfig } from '../../infrastructure/aws/aws.config.js';
import { getQueueProvider } from '../../infrastructure/aws/aws.module.js';
import { logStructured, emitCloudWatchMetric, redactSensitiveData } from '../../infrastructure/aws/logger.js';
import type { CommerceEvent, CommerceEventType, QueueProvider } from '../../infrastructure/aws/types.js';

export const EVENT_SCHEMA_VERSION = '1.0';

export function mapActionTypeToEventType(actionType: string): CommerceEventType {
  switch (actionType) {
    case 'CREATE_RAZORPAY_ORDER':
      return 'CREATE_RAZORPAY_ORDER_REQUESTED';
    case 'NOTIFY_MERCHANT':
      return 'ORDER_FULFILLMENT_REQUESTED';
    case 'NOTIFY_AGENT':
      return 'AGENT_NOTIFICATION_REQUESTED';
    default:
      return 'ORDER_CREATED';
  }
}

export function buildOutboxCommerceEvent(entry: {
  id: string;
  paymentIntentId: string;
  actionType: string;
  payload: unknown;
  correlationId: string;
  createdAt: Date;
  paymentIntent?: { merchantId: string; orderId: string } | null;
}): CommerceEvent {
  // Never include signing secrets, tokens, or payment credentials in SQS message envelopes.
  const rawPayload = (entry.payload && typeof entry.payload === 'object'
    ? entry.payload
    : {}) as Record<string, unknown>;
  const sanitizedPayload = redactSensitiveData(rawPayload) as Record<string, unknown>;

  return {
    eventId: `outbox:${entry.id}`,
    eventType: mapActionTypeToEventType(entry.actionType),
    schemaVersion: EVENT_SCHEMA_VERSION,
    aggregateId: entry.id,
    aggregateType: 'payment_intent',
    merchantId: entry.paymentIntent?.merchantId,
    transactionId: entry.paymentIntentId,
    correlationId: entry.correlationId,
    idempotencyKey: `outbox:${entry.id}`,
    occurredAt: entry.createdAt.toISOString(),
    payload: {
      outboxId: entry.id,
      actionType: entry.actionType,
      orderId: entry.paymentIntent?.orderId,
      // Consumers load authoritative secrets/data from PostgreSQL by outboxId
      metadata: sanitizedPayload,
    },
  };
}

/**
 * Publishes committed PENDING outbox entries to the configured QueueProvider (SQS or local BullMQ).
 * Safe against crashes after publish: consumers are strictly idempotent by outboxId.
 */
export async function publishPendingOutboxBatch(
  provider?: QueueProvider,
  batchSize?: number,
): Promise<{ published: number; failed: number }> {
  const cfg = getAwsConfig();
  const queue = provider ?? getQueueProvider();
  const take = batchSize ?? cfg.outboxPublisher.batchSize;
  const now = new Date();

  const pending = await prisma.outbox.findMany({
    where: {
      status: 'PENDING',
      OR: [
        { nextRetryAt: null },
        { nextRetryAt: { lte: now } },
      ],
    },
    include: {
      paymentIntent: {
        select: { merchantId: true, orderId: true },
      },
    },
    orderBy: { createdAt: 'asc' },
    take,
  });

  let published = 0;
  let failed = 0;

  for (const entry of pending) {
    // Claim row optimistically before publishing to avoid duplicate concurrent publishers
    const claimed = await prisma.outbox.updateMany({
      where: { id: entry.id, status: 'PENDING' },
      data: {
        status: 'PROCESSING',
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
      },
    });
    if (claimed.count === 0) continue;

    try {
      const event = buildOutboxCommerceEvent(entry);
      await queue.publish(event);
      published++;
    } catch (err) {
      failed++;
      const errorMessage = err instanceof Error ? err.message : String(err);
      const canRetry = entry.attempts + 1 < entry.maxAttempts;
      const nextRetryAt = canRetry
        ? new Date(Date.now() + Math.min(2 ** (entry.attempts + 1) * 1000, 60_000))
        : null;

      await prisma.outbox.update({
        where: { id: entry.id },
        data: {
          status: canRetry ? 'PENDING' : 'FAILED',
          errorMessage,
          nextRetryAt,
        },
      });

      logStructured('ERROR', {
        service: 'acg-outbox-publisher',
        eventType: entry.actionType,
        correlationId: entry.correlationId,
        transactionId: entry.paymentIntentId,
        outcome: 'failure',
        message: `Failed to publish outbox entry ${entry.id}: ${errorMessage}`,
      });
    }
  }

  if (published > 0 || failed > 0) {
    emitCloudWatchMetric({
      namespace: cfg.cloudWatch.namespace,
      service: 'acg-outbox-publisher',
      environment: cfg.cloudWatch.environment,
      metrics: [
        { name: 'OutboxPublishedCount', value: published, unit: 'Count' },
        { name: 'OutboxPublishFailureCount', value: failed, unit: 'Count' },
      ],
    });
  }

  return { published, failed };
}

/**
 * Recovers outbox rows stuck in PROCESSING beyond a stale threshold (e.g., publisher crash).
 * Reposting is safe because downstream consumers enforce DB-level idempotency.
 * Rows that already exhausted maxAttempts are moved to FAILED instead of looping forever.
 */
export async function recoverStuckOutboxEntries(staleAfterMs = 5 * 60 * 1000): Promise<number> {
  const cutoff = new Date(Date.now() - staleAfterMs);
  const stuck = await prisma.outbox.findMany({
    where: {
      status: 'PROCESSING',
      lastAttemptAt: { lt: cutoff },
    },
    select: { id: true, attempts: true, maxAttempts: true },
    take: 100,
  });

  let recovered = 0;
  for (const row of stuck) {
    if (row.attempts >= row.maxAttempts) {
      await prisma.outbox.update({
        where: { id: row.id },
        data: { status: 'FAILED', errorMessage: 'Exceeded maxAttempts after stuck PROCESSING recovery.' },
      });
    } else {
      await prisma.outbox.update({
        where: { id: row.id },
        data: { status: 'PENDING', nextRetryAt: new Date() },
      });
      recovered++;
    }
  }
  return recovered;
}

export function startOutboxPublisher(): () => void {
  const cfg = getAwsConfig();
  let stopped = false;
  let running = false;

  const timer = setInterval(async () => {
    if (stopped || running) return;
    running = true;
    try {
      await recoverStuckOutboxEntries();
      const result = await publishPendingOutboxBatch();
      if (result.published > 0 || result.failed > 0) {
        logStructured('INFO', {
          service: 'acg-outbox-publisher',
          outcome: result.failed > 0 ? 'failure' : 'success',
          message: `Outbox publisher cycle complete`,
          details: result,
        });
      }
    } catch (err) {
      logStructured('ERROR', {
        service: 'acg-outbox-publisher',
        outcome: 'failure',
        message: `Outbox publisher loop error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      running = false;
    }
  }, cfg.outboxPublisher.pollIntervalMs);

  logStructured('INFO', {
    service: 'acg-outbox-publisher',
    outcome: 'started',
    message: `Outbox publisher started (interval=${cfg.outboxPublisher.pollIntervalMs}ms, provider=${cfg.queueProvider})`,
  });

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
