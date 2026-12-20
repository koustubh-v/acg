import { prisma } from '../../db/client.js';
import { addOutboxJob } from '../../jobs/queues.js';
import { getAwsConfig } from '../../infrastructure/aws/aws.config.js';
import type { IROrder } from '../../types/ir.js';
import type { Prisma } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';

export interface OutboxEntryData {
  paymentIntentId: string;
  actionType: 'CREATE_RAZORPAY_ORDER' | 'NOTIFY_MERCHANT' | 'NOTIFY_AGENT';
  payload: Record<string, unknown>;
  correlationId?: string;
}

/**
 * Write an outbox entry atomically inside the caller's Prisma transaction.
 * - When QUEUE_PROVIDER=existing: preserves existing BullMQ enqueue behavior.
 * - When QUEUE_PROVIDER=sqs: commits only the DB row; the OutboxPublisher
 *   picks up committed PENDING rows and publishes versioned envelopes to SQS.
 *   Never performs an SQS network call inside a DB transaction.
 *
 * @returns the outbox entry ID
 */
export async function writeOutboxEntry(
  data: OutboxEntryData,
  tx?: typeof prisma,
): Promise<string> {
  const client = tx ?? prisma;
  const correlationId = data.correlationId ?? uuidv4();
  const outboxId = uuidv4();

  await (client as typeof prisma).outbox.create({
    data: {
      id: outboxId,
      paymentIntentId: data.paymentIntentId,
      actionType: data.actionType,
      payload: data.payload as unknown as Prisma.InputJsonValue,
      correlationId,
    },
  });

  const awsCfg = getAwsConfig();
  const useExternalPublisher = awsCfg.queueProvider === 'sqs' && awsCfg.sqs.enabled;

  if (!useExternalPublisher) {
    // Preserve backward-compatible BullMQ enqueueing with short delay so callers inside $transaction can commit.
    await addOutboxJob({ outboxId, correlationId }, { delay: 100 });
  }

  return outboxId;
}

/**
 * Write a "NOTIFY_MERCHANT" outbox entry when an order is confirmed.
 * This fans out to the merchant's fulfillmentWebhookUrl.
 */
export async function notifyMerchantOfOrder(
  paymentIntentId: string,
  order: IROrder,
  merchantWebhookUrl: string,
  merchantWebhookSecret: string,
  correlationId: string,
): Promise<void> {
  await writeOutboxEntry({
    paymentIntentId,
    actionType: 'NOTIFY_MERCHANT',
    correlationId,
    payload: {
      webhookUrl: merchantWebhookUrl,
      signingSecret: merchantWebhookSecret,
      orderData: {
        orderId: order.id,
        externalOrderId: order.externalOrderId,
        total: order.total,
        currency: order.currency,
        status: order.status,
        customerEmail: order.customerEmail,
        customerName: order.customerName,
        shippingAddress: order.shippingAddress,
        items: [], 
      },
    },
  });
}
