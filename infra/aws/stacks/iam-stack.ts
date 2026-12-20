import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import type { Construct } from 'constructs';
import type { AcgInfraConfig } from '../config/env';
import type { AcgQueueStack } from './queue-stack';
import type { AcgStorageStack } from './storage-stack';

export class AcgIamStack extends cdk.Stack {
  public readonly apiRole: iam.Role;
  public readonly workerRole: iam.Role;

  constructor(
    scope: Construct,
    id: string,
    cfg: AcgInfraConfig,
    queues: AcgQueueStack,
    storage?: AcgStorageStack,
    props?: cdk.StackProps,
  ) {
    super(scope, id, props);

    const queueArns = [
      queues.orderQueue.queue.queueArn,
      queues.notificationQueue.queue.queueArn,
      queues.reconciliationQueue.queue.queueArn,
      queues.catalogQueue.queue.queueArn,
    ];

    // Workload role for ACG API / EC2 instance profile
    this.apiRole = new iam.Role(this, 'AcgApiRole', {
      roleName: `${cfg.prefix}-api-role`,
      assumedBy: new iam.CompositePrincipal(
        new iam.ServicePrincipal('ec2.amazonaws.com'),
        new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      ),
    });

    this.apiRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'sqs:SendMessage',
          'sqs:ReceiveMessage',
          'sqs:DeleteMessage',
          'sqs:ChangeMessageVisibility',
          'sqs:GetQueueAttributes',
        ],
        resources: queueArns,
      }),
    );

    if (cfg.enableBedrock) {
      this.apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
          resources: cfg.bedrockModelArns,
        }),
      );
    }

    if (storage) {
      this.apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:PutObject', 's3:GetObject', 's3:ListBucket'],
          resources: [
            storage.auditBucket.bucketArn,
            `${storage.auditBucket.bucketArn}/*`,
            storage.catalogBucket.bucketArn,
            `${storage.catalogBucket.bucketArn}/*`,
          ],
        }),
      );
    }

    if (cfg.secretArn) {
      this.apiRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['secretsmanager:GetSecretValue'],
          resources: [cfg.secretArn],
        }),
      );
    }

    // Workload role for ACG outbox publisher + SQS workers
    this.workerRole = new iam.Role(this, 'AcgWorkerRole', {
      roleName: `${cfg.prefix}-worker-role`,
      assumedBy: new iam.CompositePrincipal(
        new iam.ServicePrincipal('ec2.amazonaws.com'),
        new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      ),
    });

    this.workerRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'sqs:ReceiveMessage',
          'sqs:DeleteMessage',
          'sqs:ChangeMessageVisibility',
          'sqs:GetQueueAttributes',
          'sqs:SendMessage',
        ],
        resources: queueArns,
      }),
    );

    if (storage) {
      this.workerRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['s3:PutObject', 's3:GetObject', 's3:ListBucket'],
          resources: [
            storage.auditBucket.bucketArn,
            `${storage.auditBucket.bucketArn}/*`,
            storage.catalogBucket.bucketArn,
            `${storage.catalogBucket.bucketArn}/*`,
          ],
        }),
      );
    }

    if (cfg.secretArn) {
      this.workerRole.addToPolicy(
        new iam.PolicyStatement({
          actions: ['secretsmanager:GetSecretValue'],
          resources: [cfg.secretArn],
        }),
      );
    }

    // CloudWatch Logs write scope for ACG log groups
    const logArn = `arn:aws:logs:${cfg.region}:${cdk.Aws.ACCOUNT_ID}:log-group:/acg/${cfg.environment}/*`;
    for (const role of [this.apiRole, this.workerRole]) {
      role.addToPolicy(
        new iam.PolicyStatement({
          actions: ['logs:CreateLogStream', 'logs:PutLogEvents', 'logs:DescribeLogStreams'],
          resources: [logArn],
        }),
      );
    }

    // Instance profile for EC2 minimal demo deployment
    new iam.CfnInstanceProfile(this, 'AcgEc2InstanceProfile', {
      instanceProfileName: `${cfg.prefix}-ec2-profile`,
      roles: [this.apiRole.roleName],
    });

    new cdk.CfnOutput(this, 'ApiRoleArn', { value: this.apiRole.roleArn });
    new cdk.CfnOutput(this, 'WorkerRoleArn', { value: this.workerRole.roleArn });
  }
}
