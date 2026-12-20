import crypto from 'crypto';
import { prisma } from '../db/client.js';
import { getAwsConfig } from '../infrastructure/aws/aws.config.js';
import { getQueueProvider, getS3StorageProvider } from '../infrastructure/aws/aws.module.js';
import { logStructured, emitCloudWatchMetric } from '../infrastructure/aws/logger.js';
import { createRazorpayOrder } from '../payments/razorpay.js';
import { appendTransactionEvent } from '../payments/event-log.js';
import { runReconciliation } from '../payments/reconciler.js';
import { mapRazorpayError } from '../commerce/errors.js';
import { releaseAllLocksForCheckout } from '../commerce/inventory-lock.js';
import { addSyncJob } from './queues.js';
import type { CommerceEvent, QueueChannel, QueueMessage, QueueProvider } from '../infrastructure/aws/types.js';

/**
 * Processes a single CommerceEvent idempotently.
 * - Safe under duplicate delivery (at-least-once SQS semantics)
 * - Safe under out-of-order delivery
 * - Never captures payments directly inside reconciliation jobs
 */
export async function processCommerceEvent(event: CommerceEvent): Promise<void> {
  const started = Date.now();
  const cfg = getAwsConfig();

  try {
    switch (event.eventType) {
      case 'CREATE_RAZORPAY_ORDER_REQUESTED':
      case 'ORDER_FULFILLMENT_REQUESTED':
      case 'AGENT_NOTIFICATION_REQUESTED': {
        const outboxId = typeof event.payload['outboxId'] === 'string'
          ? event.payload['outboxId']
          : event.aggregateId;
        await processOutboxEventIdempotent(outboxId);
        break;
      }

      case 'PAYMENT_RECONCILIATION_REQUESTED': {
        const result = await runReconciliation();
        logStructured('INFO', {
          service: 'acg-reconciliation',
          eventType: event.eventType,
          correlationId: event.correlationId,
          executionDuration: Date.now() - started,
          outcome: result.errors > 0 ? 'failure' : 'success',
          message: 'Scheduled payment reconciliation completed',
          details: result,
        });
        break;
      }

      case 'INVENTORY_CLEANUP_REQUESTED': {
        const expiredCarts = await prisma.cart.findMany({
          where: {
            status: 'ACTIVE',
            expiresAt: { lt: new Date() },
          },
          include: { items: true },
          take: 50,
        });
        for (const cart of expiredCarts) {
          const variantIds = cart.items
            .map((i) => i.variantId)
            .filter((v): v is string => v !== null);
          if (variantIds.length > 0) {
            await releaseAllLocksForCheckout(variantIds, cart.id);
          }
          await prisma.cart.update({
            where: { id: cart.id },
            data: { status: 'EXPIRED' },
          });
        }
        logStructured('INFO', {
          service: 'acg-sqs-worker',
          eventType: event.eventType,
          correlationId: event.correlationId,
          executionDuration: Date.now() - started,
          outcome: 'success',
          message: `Expired ${expiredCarts.length} stale cart reservation(s)`,
        });
        break;
      }

      case 'CALLBACK_RETRY_REQUESTED': {
        const failedOutbox = await prisma.outbox.findMany({
          where: {
            actionType: { in: ['NOTIFY_MERCHANT', 'NOTIFY_AGENT'] },
            status: 'PENDING',
            attempts: { gt: 0, lt: 5 },
          },
          take: 25,
          orderBy: { createdAt: 'asc' },
        });
        for (const entry of failedOutbox) {
          await processOutboxEventIdempotent(entry.id);
        }
        break;
      }

      case 'CATALOG_SYNC_REQUESTED': {
        if (event.merchantId) {
          await addSyncJob({
            merchantId: event.merchantId,
            entityType: 'products',
            triggeredBy: 'scheduler',
          });
        } else {
          const configs = await prisma.merchantSyncConfig.findMany({
            where: { active: true },
            select: { merchantId: true },
            take: 100,
          });
          for (const c of configs) {
            await addSyncJob({
              merchantId: c.merchantId,
              entityType: 'products',
              triggeredBy: 'scheduler',
            });
          }
        }
        break;
      }

      case 'AUDIT_EXPORT_REQUESTED': {
        const s3 = getS3StorageProvider(cfg.s3.auditBucket);
        if (!s3) {
          logStructured('WARN', {
            service: 'acg-sqs-worker',
            eventType: event.eventType,
            correlationId: event.correlationId,
            outcome: 'skipped',
            message: 'AUDIT_EXPORT_REQUESTED skipped because S3 is disabled.',
          });
          return;
        }
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const events = await prisma.transactionEvent.findMany({
          where: { createdAt: { gte: since } },
          orderBy: { createdAt: 'asc' },
          take: 500,
        });
        const tenantId = event.tenantId ?? event.merchantId ?? 'platform';
        const batchId = `audit-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        await s3.archiveAuditBatch(
          tenantId,
          batchId,
          events.map((e) => ({
            id: e.id,
            paymentIntentId: e.paymentIntentId,
            orderId: e.orderId,
            eventType: e.eventType,
            actor: e.actor,
            correlationId: e.correlationId,
            prevHash: e.prevHash,
            cartStateHash: e.cartStateHash,
            createdAt: e.createdAt.toISOString(),
            payload: e.payload,
          })),
        );
        break;
      }

      default:
        logStructured('INFO', {
          service: 'acg-sqs-worker',
          eventType: event.eventType,
          correlationId: event.correlationId,
          outcome: 'skipped',
          message: `No handler registered for eventType "${event.eventType}"`,
        });
    }

    emitCloudWatchMetric({
      namespace: cfg.cloudWatch.namespace,
      service: 'acg-sqs-worker',
      environment: cfg.cloudWatch.environment,
      dimensions: { EventType: event.eventType },
      metrics: [
        { name: 'WorkerProcessedCount', value: 1, unit: 'Count' },
        { name: 'WorkerProcessingDurationMs', value: Date.now() - started, unit: 'Milliseconds' },
      ],
    });
  } catch (err) {
    emitCloudWatchMetric({
      namespace: cfg.cloudWatch.namespace,
      service: 'acg-sqs-worker',
      environment: cfg.cloudWatch.environment,
      dimensions: { EventType: event.eventType },
      metrics: [{ name: 'WorkerFailureCount', value: 1, unit: 'Count' }],
    });
    throw err;
  }
}

async function processOutboxEventIdempotent(outboxId: string): Promise<void> {
  const entry = await prisma.outbox.findUnique({ where: { id: outboxId } });
  if (!entry) {
    logStructured('WARN', {
      service: 'acg-sqs-worker',
      outcome: 'skipped',
      message: `Outbox entry ${outboxId} not found. Ignoring duplicate/orphan message.`,
    });
    return;
  }

  if (entry.status === 'DONE') {
    logStructured('INFO', {
      service: 'acg-sqs-worker',
      eventType: entry.actionType,
      correlationId: entry.correlationId,
      transactionId: entry.paymentIntentId,
      outcome: 'skipped',
      message: `Outbox entry ${outboxId} already DONE (idempotent skip).`,
    });
    return;
  }

  const payload = entry.payload as Record<string, unknown>;

  switch (entry.actionType) {
    case 'CREATE_RAZORPAY_ORDER': {
      const intent = await prisma.paymentIntent.findUniqueOrThrow({
        where: { id: entry.paymentIntentId },
        include: { order: { include: { cart: { include: { items: true } } } } },
      });

      // Guard against duplicate Razorpay order creation on retries/duplicates
      if (intent.pspOrderId && intent.status !== 'OUTBOX_WRITTEN') {
        await prisma.outbox.update({
          where: { id: outboxId },
          data: { status: 'DONE', processedAt: new Date() },
        });
        return;
      }

      // Atomic DB state-transition claim prevents concurrent duplicate workers
      // from creating two Razorpay orders for the same PaymentIntent.
      const claimedIntent = await prisma.paymentIntent.updateMany({
        where: { id: entry.paymentIntentId, status: 'OUTBOX_WRITTEN', pspOrderId: null },
        data: { status: 'PSP_PENDING' },
      });
      if (claimedIntent.count === 0) {
        logStructured('INFO', {
          service: 'acg-sqs-worker',
          eventType: 'CREATE_RAZORPAY_ORDER',
          correlationId: entry.correlationId,
          transactionId: entry.paymentIntentId,
          outcome: 'skipped',
          message: `PaymentIntent ${entry.paymentIntentId} already claimed or initiated (idempotent skip).`,
        });
        return;
      }

      try {
        const razorpayOrder = await createRazorpayOrder(payload as unknown as Parameters<typeof createRazorpayOrder>[0]);
        await prisma.paymentIntent.update({
          where: { id: entry.paymentIntentId },
          data: { status: 'PSP_INITIATED', pspOrderId: razorpayOrder.id },
        });
        await appendTransactionEvent({
          paymentIntentId: entry.paymentIntentId,
          orderId: intent.orderId,
          eventType: 'PSP_INITIATED',
          actor: 'system:sqs-worker',
          payload: {
            razorpayOrderId: razorpayOrder.id,
            amount: razorpayOrder.amount,
            currency: razorpayOrder.currency,
            paymentCapture: 0,
          },
          correlationId: entry.correlationId,
        });
      } catch (err) {
        await prisma.paymentIntent.update({
          where: { id: entry.paymentIntentId },
          data: { status: 'PSP_FAILED' },
        });
        const variantIds = intent.order.cart.items
          .map((i) => i.variantId)
          .filter((v): v is string => v !== null);
        await releaseAllLocksForCheckout(variantIds, intent.order.cartId);
        const rzpErr = err as { error?: { code?: string } };
        const mapped = mapRazorpayError(rzpErr?.error?.code);
        throw new Error(mapped.message);
      }
      break;
    }

    case 'NOTIFY_MERCHANT': {
      const intent = await prisma.paymentIntent.findUniqueOrThrow({
        where: { id: entry.paymentIntentId },
      });
      const merchant = await prisma.merchant.findUnique({
        where: { id: intent.merchantId },
        select: { fulfillmentWebhookUrl: true, webhookSigningSecret: true },
      });

      const targetUrl = (payload['webhookUrl'] as string | undefined) ?? merchant?.fulfillmentWebhookUrl;
      const signingSecret = merchant?.webhookSigningSecret ?? (payload['signingSecret'] as string | undefined);
      if (!targetUrl || !signingSecret) {
        break;
      }

      // Check idempotency: skip if already delivered successfully
      const priorSuccess = await prisma.webhookDelivery.findFirst({
        where: { outboxId, succeeded: true },
        select: { id: true },
      });
      if (priorSuccess) {
        break;
      }

      const body = JSON.stringify({
        event: 'order.created',
        data: payload['orderData'] ?? payload,
        correlationId: entry.correlationId,
        timestamp: Date.now(),
      });
      const signature = crypto.createHmac('sha256', signingSecret).update(body).digest('hex');

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-ACG-Signature': `sha256=${signature}`,
          'X-ACG-Event': 'order.created',
          'X-Correlation-ID': entry.correlationId,
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      const responseBody = await response.text().catch(() => null);

      await prisma.webhookDelivery.create({
        data: {
          outboxId,
          merchantId: intent.merchantId,
          url: targetUrl,
          statusCode: response.status,
          responseBody: responseBody ? responseBody.slice(0, 1000) : null,
          succeeded: response.ok,
          attempt: entry.attempts,
        },
      });

      if (!response.ok) {
        throw new Error(`Merchant webhook returned ${response.status}`);
      }
      break;
    }

    case 'NOTIFY_AGENT': {
      const targetUrl = payload['webhookUrl'] as string | undefined;
      if (!targetUrl) break;

      const response = await fetch(targetUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`Agent callback returned ${response.status}`);
      }
      break;
    }

    default:
      logStructured('WARN', {
        service: 'acg-sqs-worker',
        outcome: 'skipped',
        message: `Unknown outbox actionType "${entry.actionType}"`,
      });
  }

  await prisma.outbox.update({
    where: { id: outboxId },
    data: { status: 'DONE', processedAt: new Date() },
  });
}

export async function handleQueueMessage(
  queue: QueueProvider,
  message: QueueMessage,
): Promise<boolean> {
  const cfg = getAwsConfig();
  const heartbeatMs = Math.max(10_000, Math.floor((cfg.sqs.visibilityTimeoutSeconds * 1000) / 2));
  const heartbeat = setInterval(() => {
    void queue.extendVisibility(message, cfg.sqs.visibilityTimeoutSeconds).catch(() => {});
  }, heartbeatMs);

  try {
    await processCommerceEvent(message.event);
    await queue.acknowledge(message);
    return true;
  } catch (err) {
    logStructured('ERROR', {
      service: 'acg-sqs-worker',
      eventType: message.event.eventType,
      correlationId: message.event.correlationId,
      transactionId: message.event.transactionId,
      outcome: 'failure',
      message: `Failed processing SQS message ${message.messageId} (attempt ${message.receiveCount}): ${err instanceof Error ? err.message : String(err)}`,
    });
    // Do not acknowledge: SQS will retry and eventually route to DLQ
    return false;
  } finally {
    clearInterval(heartbeat);
  }
}

export function startSqsConsumers(): () => void {
  const cfg = getAwsConfig();
  if (!cfg.sqs.enabled) {
    return () => {};
  }

  const queue = getQueueProvider();
  const channels: QueueChannel[] = ['order', 'notification', 'reconciliation', 'catalog'];
  let stopped = false;

  const loop = async (channel: QueueChannel) => {
    while (!stopped) {
      try {
        const messages = await queue.receive(channel, {
          maxMessages: Math.min(cfg.sqs.maxMessagesPerReceive, cfg.sqs.workerConcurrency),
          waitTimeSeconds: cfg.sqs.longPollWaitSeconds,
          visibilityTimeoutSeconds: cfg.sqs.visibilityTimeoutSeconds,
        });
        if (messages.length > 0) {
          await Promise.allSettled(messages.map((msg) => handleQueueMessage(queue, msg)));
        }
      } catch (err) {
        if (!stopped) {
          logStructured('ERROR', {
            service: 'acg-sqs-worker',
            outcome: 'failure',
            message: `SQS poll loop error on channel "${channel}": ${err instanceof Error ? err.message : String(err)}`,
          });
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    }
  };

  for (const ch of channels) {
    void loop(ch);
  }

  logStructured('INFO', {
    service: 'acg-sqs-worker',
    outcome: 'started',
    message: `Started SQS consumers for channels: ${channels.join(', ')}`,
  });

  return () => {
    stopped = true;
  };
}
