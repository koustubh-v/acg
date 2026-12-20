import * as cdk from 'aws-cdk-lib';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as actions from 'aws-cdk-lib/aws-cloudwatch-actions';
import type { Construct } from 'constructs';
import type { AcgInfraConfig } from '../config/env';
import type { AcgQueueStack } from './queue-stack';

export class AcgObservabilityStack extends cdk.Stack {
  constructor(
    scope: Construct,
    id: string,
    cfg: AcgInfraConfig,
    queues: AcgQueueStack,
    props?: cdk.StackProps,
  ) {
    super(scope, id, props);

    const retention = (logs.RetentionDays as unknown as Record<string, logs.RetentionDays>)[`DAYS_${cfg.logRetentionDays}`]
      ?? logs.RetentionDays.TWO_WEEKS;

    const services = [
      'api',
      'mcp-server',
      'outbox-publisher',
      'sqs-workers',
      'reconciliation',
      'catalog-sync',
    ];

    for (const svc of services) {
      new logs.LogGroup(this, `LogGroup-${svc}`, {
        logGroupName: `/acg/${cfg.environment}/${svc}`,
        retention,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
    }

    const alarmTopic = new sns.Topic(this, 'AcgAlarmTopic', {
      topicName: `${cfg.prefix}-alarms`,
    });
    if (cfg.alarmEmail) {
      alarmTopic.addSubscription(new subscriptions.EmailSubscription(cfg.alarmEmail));
    }

    const queueBundles = [
      { label: 'Orders', bundle: queues.orderQueue },
      { label: 'Notifications', bundle: queues.notificationQueue },
      { label: 'Reconciliation', bundle: queues.reconciliationQueue },
      { label: 'Catalog', bundle: queues.catalogQueue },
    ];

    const dashboard = new cloudwatch.Dashboard(this, 'AcgDashboard', {
      dashboardName: `${cfg.prefix}-operations`,
    });

    const queueWidgets: cloudwatch.IWidget[] = [];
    for (const q of queueBundles) {
      const dlqAlarm = new cloudwatch.Alarm(this, `${q.label}DlqAlarm`, {
        alarmName: `${cfg.prefix}-${q.label.toLowerCase()}-dlq-non-empty`,
        alarmDescription: `Messages entered the ${q.label} dead-letter queue.`,
        metric: q.bundle.dlq.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(1) }),
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      });
      dlqAlarm.addAlarmAction(new actions.SnsAction(alarmTopic));

      const backlogAlarm = new cloudwatch.Alarm(this, `${q.label}BacklogAlarm`, {
        alarmName: `${cfg.prefix}-${q.label.toLowerCase()}-backlog-high`,
        alarmDescription: `SQS backlog growing on ${q.label} queue.`,
        metric: q.bundle.queue.metricApproximateNumberOfMessagesVisible({ period: cdk.Duration.minutes(5) }),
        threshold: 100,
        evaluationPeriods: 2,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      });
      backlogAlarm.addAlarmAction(new actions.SnsAction(alarmTopic));

      queueWidgets.push(
        new cloudwatch.GraphWidget({
          title: `${q.label} Queue Depth vs DLQ`,
          left: [
            q.bundle.queue.metricApproximateNumberOfMessagesVisible(),
            q.bundle.dlq.metricApproximateNumberOfMessagesVisible(),
          ],
        }),
      );
    }

    dashboard.addWidgets(...queueWidgets);

    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Outbox & SQS Worker Metrics (EMF)',
        left: [
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'OutboxPublishedCount' }),
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'OutboxPublishFailureCount' }),
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'WorkerFailureCount' }),
        ],
      }),
      new cloudwatch.GraphWidget({
        title: 'Bedrock Agent Activity (EMF)',
        left: [
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'BedrockInvocationCount' }),
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'BedrockFailureCount' }),
        ],
        right: [
          new cloudwatch.Metric({ namespace: 'ACG/Gateway', metricName: 'BedrockTotalTokens' }),
        ],
      }),
    );

    new cdk.CfnOutput(this, 'DashboardName', { value: dashboard.dashboardName });
    new cdk.CfnOutput(this, 'AlarmTopicArn', { value: alarmTopic.topicArn });
  }
}
