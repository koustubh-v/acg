import {
  SQSClient,
  SendMessageCommand,
  ReceiveMessageCommand,
  DeleteMessageCommand,
  ChangeMessageVisibilityCommand,
  GetQueueAttributesCommand,
} from '@aws-sdk/client-sqs';
import { getAwsConfig } from './aws.config.js';
import { getSqsClient } from './aws.clients.js';
import { logStructured, emitCloudWatchMetric } from './logger.js';
import type {
  CommerceEvent,
  CommerceEventType,
  IntegrationProbeResult,
  QueueChannel,
  QueueMessage,
  QueueProvider,
} from './types.js';

export function resolveChannelForEvent(eventType: CommerceEventType): QueueChannel {
  switch (eventType) {
    case 'AGENT_NOTIFICATION_REQUESTED':
    case 'CALLBACK_RETRY_REQUESTED':
      return 'notification';
    case 'PAYMENT_RECONCILIATION_REQUESTED':
    case 'INVENTORY_CLEANUP_REQUESTED':
      return 'reconciliation';
    case 'CATALOG_SYNC_REQUESTED':
    case 'AUDIT_EXPORT_REQUESTED':
      return 'catalog';
    default:
      return 'order';
  }
}

export function resolveQueueUrl(channel: QueueChannel): string {
  const cfg = getAwsConfig();
  const fallback = cfg.sqs.orderQueueUrl;
  let url: string | undefined;

  switch (channel) {
    case 'order':
      url = cfg.sqs.orderQueueUrl;
      break;
    case 'notification':
      url = cfg.sqs.notificationQueueUrl ?? fallback;
      break;
    case 'reconciliation':
      url = cfg.sqs.reconciliationQueueUrl ?? fallback;
      break;
    case 'catalog':
      url = cfg.sqs.catalogQueueUrl ?? fallback;
      break;
  }

  if (!url) {
    throw new Error(`No SQS queue URL configured for channel "${channel}". Set AWS_SQS_ORDER_QUEUE_URL (or channel-specific URL).`);
  }
  return url;
}

export function isFifoQueueUrl(queueUrl: string): boolean {
  return queueUrl.endsWith('.fifo');
}

export function validateCommerceEvent(raw: unknown): CommerceEvent {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid commerce event: payload must be an object.');
  }
  const evt = raw as Partial<CommerceEvent>;
  const required: Array<keyof CommerceEvent> = [
    'eventId',
    'eventType',
    'schemaVersion',
    'aggregateId',
    'aggregateType',
    'correlationId',
    'idempotencyKey',
    'occurredAt',
  ];
  for (const field of required) {
    if (!evt[field] || typeof evt[field] !== 'string') {
      throw new Error(`Invalid commerce event: missing or non-string field "${field}".`);
    }
  }
  if (!evt.payload || typeof evt.payload !== 'object') {
    throw new Error('Invalid commerce event: "payload" must be an object.');
  }
  return evt as CommerceEvent;
}

export class SqsQueueProvider implements QueueProvider {
  public readonly name = 'sqs';
  private readonly client: SQSClient;

  constructor(client?: SQSClient) {
    this.client = client ?? getSqsClient();
  }

  async publish(event: CommerceEvent, channel?: QueueChannel): Promise<{ messageId: string }> {
    const started = Date.now();
    const resolvedChannel = channel ?? resolveChannelForEvent(event.eventType);
    const queueUrl = resolveQueueUrl(resolvedChannel);
    const body = JSON.stringify(event);
    const fifo = isFifoQueueUrl(queueUrl);

    const command = new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: body,
      MessageAttributes: {
        eventType: { DataType: 'String', StringValue: event.eventType },
        schemaVersion: { DataType: 'String', StringValue: event.schemaVersion },
        correlationId: { DataType: 'String', StringValue: event.correlationId },
        ...(event.merchantId ? { merchantId: { DataType: 'String', StringValue: event.merchantId } } : {}),
      },
      ...(fifo
        ? {
            MessageGroupId: event.merchantId ?? event.aggregateId,
            MessageDeduplicationId: event.idempotencyKey,
          }
        : {}),
    });

    const response = await this.client.send(command);
    const messageId = response.MessageId ?? event.eventId;
    const duration = Date.now() - started;

    logStructured('INFO', {
      service: 'acg-sqs-publisher',
      eventType: event.eventType,
      correlationId: event.correlationId,
      transactionId: event.transactionId,
      merchantId: event.merchantId,
      executionDuration: duration,
      outcome: 'success',
      message: `Published event ${event.eventId} to SQS channel ${resolvedChannel}`,
      details: { messageId, channel: resolvedChannel, fifo },
    });

    emitCloudWatchMetric({
      namespace: getAwsConfig().cloudWatch.namespace,
      service: 'acg-sqs-publisher',
      environment: getAwsConfig().cloudWatch.environment,
      dimensions: { Channel: resolvedChannel },
      metrics: [
        { name: 'SqsPublishedCount', value: 1, unit: 'Count' },
        { name: 'SqsPublishLatencyMs', value: duration, unit: 'Milliseconds' },
      ],
    });

    return { messageId };
  }

  async receive(
    channel: QueueChannel,
    options?: { maxMessages?: number; waitTimeSeconds?: number; visibilityTimeoutSeconds?: number },
  ): Promise<QueueMessage[]> {
    const cfg = getAwsConfig();
    const queueUrl = resolveQueueUrl(channel);

    const command = new ReceiveMessageCommand({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: Math.min(options?.maxMessages ?? cfg.sqs.maxMessagesPerReceive, 10),
      WaitTimeSeconds: Math.min(options?.waitTimeSeconds ?? cfg.sqs.longPollWaitSeconds, 20),
      VisibilityTimeout: options?.visibilityTimeoutSeconds ?? cfg.sqs.visibilityTimeoutSeconds,
      MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'],
      MessageAttributeNames: ['All'],
    });

    const response = await this.client.send(command);
    const messages = response.Messages ?? [];

    const parsed: QueueMessage[] = [];
    for (const msg of messages) {
      if (!msg.Body || !msg.ReceiptHandle || !msg.MessageId) continue;
      let event: CommerceEvent;
      try {
        event = validateCommerceEvent(JSON.parse(msg.Body));
      } catch (err) {
        logStructured('ERROR', {
          service: 'acg-sqs-worker',
          outcome: 'failure',
          message: `Malformed SQS message ${msg.MessageId}; leaving for DLQ redrive`,
          details: { error: err instanceof Error ? err.message : String(err), channel },
        });
        continue;
      }

      parsed.push({
        messageId: msg.MessageId,
        receiptHandle: msg.ReceiptHandle,
        queueUrl,
        body: msg.Body,
        event,
        receiveCount: Number(msg.Attributes?.['ApproximateReceiveCount'] ?? '1'),
        sentAt: msg.Attributes?.['SentTimestamp'],
      });
    }

    return parsed;
  }

  async acknowledge(message: QueueMessage): Promise<void> {
    await this.client.send(
      new DeleteMessageCommand({
        QueueUrl: message.queueUrl,
        ReceiptHandle: message.receiptHandle,
      }),
    );
  }

  async extendVisibility(message: QueueMessage, visibilityTimeoutSeconds: number): Promise<void> {
    await this.client.send(
      new ChangeMessageVisibilityCommand({
        QueueUrl: message.queueUrl,
        ReceiptHandle: message.receiptHandle,
        VisibilityTimeout: Math.max(1, Math.min(43200, Math.round(visibilityTimeoutSeconds))),
      }),
    );
  }

  async healthCheck(): Promise<IntegrationProbeResult> {
    const cfg = getAwsConfig();
    if (!cfg.sqs.enabled && cfg.queueProvider !== 'sqs') {
      return {
        service: 'sqs',
        enabled: false,
        configured: Boolean(cfg.sqs.orderQueueUrl),
        status: 'disabled',
        message: 'Amazon SQS is disabled (using local BullMQ queues).',
      };
    }

    if (!cfg.sqs.orderQueueUrl) {
      return {
        service: 'sqs',
        enabled: true,
        configured: false,
        status: 'unconfigured',
        message: 'AWS_SQS_ORDER_QUEUE_URL is missing.',
      };
    }

    const started = Date.now();
    try {
      const channels: QueueChannel[] = ['order', 'notification', 'reconciliation', 'catalog'];
      const uniqueUrls = Array.from(
        new Set(
          channels
            .map((ch) => {
              try {
                return resolveQueueUrl(ch);
              } catch {
                return null;
              }
            })
            .filter((u): u is string => Boolean(u)),
        ),
      );

      let totalVisible = 0;
      let totalInFlight = 0;
      for (const url of uniqueUrls) {
        const attrs = await this.client.send(
          new GetQueueAttributesCommand({
            QueueUrl: url,
            AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
          }),
        );
        totalVisible += Number(attrs.Attributes?.['ApproximateNumberOfMessages'] ?? '0');
        totalInFlight += Number(attrs.Attributes?.['ApproximateNumberOfMessagesNotVisible'] ?? '0');
      }

      return {
        service: 'sqs',
        enabled: true,
        configured: true,
        status: 'healthy',
        latencyMs: Date.now() - started,
        message: `Connected to ${uniqueUrls.length} SQS queue(s).`,
        details: {
          queuesChecked: uniqueUrls.length,
          approximateMessagesVisible: totalVisible,
          approximateMessagesInFlight: totalInFlight,
        },
      };
    } catch (err) {
      return {
        service: 'sqs',
        enabled: true,
        configured: true,
        status: 'unavailable',
        latencyMs: Date.now() - started,
        message: `SQS probe failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
}
