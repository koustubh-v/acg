import type {
  CommerceEvent,
  IntegrationProbeResult,
  QueueChannel,
  QueueMessage,
  QueueProvider,
} from './types.js';

/**
 * Local BullMQ-backed QueueProvider adapter.
 * Keeps ACG fully functional when AWS_ENABLED=false or QUEUE_PROVIDER=existing.
 */
export class LocalBullMqQueueProvider implements QueueProvider {
  public readonly name = 'existing-bullmq';

  async publish(event: CommerceEvent, _channel?: QueueChannel): Promise<{ messageId: string }> {
    const { addOutboxJob, addReconcilerJob, addSyncJob } = await import('../../jobs/queues.js');
    const outboxId = typeof event.payload['outboxId'] === 'string'
      ? event.payload['outboxId']
      : event.aggregateId;

    switch (event.eventType) {
      case 'CATALOG_SYNC_REQUESTED':
        if (event.merchantId) {
          await addSyncJob({
            merchantId: event.merchantId,
            entityType: 'products',
            triggeredBy: 'manual',
          });
        }
        break;
      case 'PAYMENT_RECONCILIATION_REQUESTED':
        if (event.transactionId) {
          await addReconcilerJob({
            paymentIntentId: event.transactionId,
            correlationId: event.correlationId,
          });
        }
        break;
      default:
        await addOutboxJob({
          outboxId,
          correlationId: event.correlationId,
        });
        break;
    }

    return { messageId: event.eventId };
  }

  async receive(): Promise<QueueMessage[]> {
    // BullMQ uses push-style workers in src/jobs/workers.ts
    return [];
  }

  async acknowledge(): Promise<void> {
    // Handled automatically by BullMQ worker completion
  }

  async extendVisibility(): Promise<void> {
    // Handled automatically by BullMQ lock renewal
  }

  async healthCheck(): Promise<IntegrationProbeResult> {
    return {
      service: 'sqs',
      enabled: false,
      configured: true,
      status: 'disabled',
      message: 'Using existing local BullMQ queue provider (QUEUE_PROVIDER=existing).',
    };
  }
}
