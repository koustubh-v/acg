import * as cdk from 'aws-cdk-lib';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import type { Construct } from 'constructs';
import type { AcgInfraConfig } from '../config/env';

export interface QueueBundle {
  queue: sqs.Queue;
  dlq: sqs.Queue;
}

export class AcgQueueStack extends cdk.Stack {
  public readonly orderQueue: QueueBundle;
  public readonly notificationQueue: QueueBundle;
  public readonly reconciliationQueue: QueueBundle;
  public readonly catalogQueue: QueueBundle;

  constructor(scope: Construct, id: string, cfg: AcgInfraConfig, props?: cdk.StackProps) {
    super(scope, id, props);

    const createQueueWithDlq = (name: string, visibilitySeconds: number, maxReceiveCount: number): QueueBundle => {
      const dlq = new sqs.Queue(this, `${name}Dlq`, {
        queueName: `${cfg.prefix}-${name}-dlq`,
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        retentionPeriod: cdk.Duration.days(14),
        enforceSSL: true,
      });

      const queue = new sqs.Queue(this, `${name}Queue`, {
        queueName: `${cfg.prefix}-${name}`,
        encryption: sqs.QueueEncryption.SQS_MANAGED,
        visibilityTimeout: cdk.Duration.seconds(visibilitySeconds),
        receiveMessageWaitTime: cdk.Duration.seconds(20), // Long polling
        retentionPeriod: cdk.Duration.days(4),
        enforceSSL: true,
        deadLetterQueue: {
          queue: dlq,
          maxReceiveCount,
        },
      });

      return { queue, dlq };
    };

    this.orderQueue = createQueueWithDlq('orders', 90, 5);
    this.notificationQueue = createQueueWithDlq('notifications', 60, 5);
    this.reconciliationQueue = createQueueWithDlq('reconciliation', 120, 3);
    this.catalogQueue = createQueueWithDlq('catalog-sync', 180, 3);

    new cdk.CfnOutput(this, 'OrderQueueUrl', { value: this.orderQueue.queue.queueUrl });
    new cdk.CfnOutput(this, 'NotificationQueueUrl', { value: this.notificationQueue.queue.queueUrl });
    new cdk.CfnOutput(this, 'ReconciliationQueueUrl', { value: this.reconciliationQueue.queue.queueUrl });
    new cdk.CfnOutput(this, 'CatalogQueueUrl', { value: this.catalogQueue.queue.queueUrl });
    new cdk.CfnOutput(this, 'OrdersDlqUrl', { value: this.orderQueue.dlq.queueUrl });
  }
}
