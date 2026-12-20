import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import type { Construct } from 'constructs';
import type { AcgInfraConfig } from '../config/env';
import type { AcgQueueStack } from './queue-stack';

export class AcgSchedulerStack extends cdk.Stack {
  public readonly schedulerRole: iam.Role;

  constructor(
    scope: Construct,
    id: string,
    cfg: AcgInfraConfig,
    queues: AcgQueueStack,
    props?: cdk.StackProps,
  ) {
    super(scope, id, props);

    // Least-privilege EventBridge Scheduler execution role: can only SendMessage to ACG queues
    this.schedulerRole = new iam.Role(this, 'SchedulerExecutionRole', {
      roleName: `${cfg.prefix}-scheduler-role`,
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com'),
    });

    this.schedulerRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sqs:SendMessage'],
        resources: [
          queues.reconciliationQueue.queue.queueArn,
          queues.notificationQueue.queue.queueArn,
          queues.catalogQueue.queue.queueArn,
        ],
      }),
    );

    const makeJobPayload = (eventType: string, aggregateType: string) =>
      JSON.stringify({
        eventId: `sched-${eventType.toLowerCase()}-<aws.scheduler.execution-id>`,
        eventType,
        schemaVersion: '1.0',
        aggregateId: 'scheduler',
        aggregateType,
        correlationId: `sched:${eventType.toLowerCase()}:<aws.scheduler.execution-id>`,
        idempotencyKey: `sched:${eventType.toLowerCase()}:<aws.scheduler.execution-id>`,
        occurredAt: '<aws.scheduler.scheduled-time>',
        payload: { source: 'eventbridge-scheduler' },
      });

    const schedules = [
      {
        id: 'PaymentReconciliationSchedule',
        name: `${cfg.prefix}-payment-reconciliation`,
        expression: 'rate(5 minutes)',
        queueArn: queues.reconciliationQueue.queue.queueArn,
        eventType: 'PAYMENT_RECONCILIATION_REQUESTED',
        aggregateType: 'payment_intent',
      },
      {
        id: 'InventoryCleanupSchedule',
        name: `${cfg.prefix}-inventory-cleanup`,
        expression: 'rate(5 minutes)',
        queueArn: queues.reconciliationQueue.queue.queueArn,
        eventType: 'INVENTORY_CLEANUP_REQUESTED',
        aggregateType: 'inventory',
      },
      {
        id: 'CallbackRetrySchedule',
        name: `${cfg.prefix}-callback-retry`,
        expression: 'rate(10 minutes)',
        queueArn: queues.notificationQueue.queue.queueArn,
        eventType: 'CALLBACK_RETRY_REQUESTED',
        aggregateType: 'system',
      },
      {
        id: 'CatalogSyncSchedule',
        name: `${cfg.prefix}-catalog-sync`,
        expression: 'rate(30 minutes)',
        queueArn: queues.catalogQueue.queue.queueArn,
        eventType: 'CATALOG_SYNC_REQUESTED',
        aggregateType: 'merchant',
      },
      {
        id: 'AuditExportSchedule',
        name: `${cfg.prefix}-audit-export`,
        expression: 'rate(1 day)',
        queueArn: queues.catalogQueue.queue.queueArn,
        eventType: 'AUDIT_EXPORT_REQUESTED',
        aggregateType: 'audit',
      },
    ];

    for (const s of schedules) {
      new scheduler.CfnSchedule(this, s.id, {
        name: s.name,
        scheduleExpression: s.expression,
        flexibleTimeWindow: { mode: 'OFF' },
        target: {
          arn: s.queueArn,
          roleArn: this.schedulerRole.roleArn,
          input: makeJobPayload(s.eventType, s.aggregateType),
          retryPolicy: {
            maximumRetryAttempts: 3,
            maximumEventAgeInSeconds: 3600,
          },
        },
      });
    }

    new cdk.CfnOutput(this, 'SchedulerRoleArn', { value: this.schedulerRole.roleArn });
  }
}
