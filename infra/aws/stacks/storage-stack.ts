import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import type { Construct } from 'constructs';
import type { AcgInfraConfig } from '../config/env';

export class AcgStorageStack extends cdk.Stack {
  public readonly auditBucket: s3.Bucket;
  public readonly catalogBucket: s3.Bucket;

  constructor(scope: Construct, id: string, cfg: AcgInfraConfig, props?: cdk.StackProps) {
    super(scope, id, props);

    this.auditBucket = new s3.Bucket(this, 'AuditArchiveBucket', {
      bucketName: `${cfg.prefix}-audit-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'TransitionAuditToIA',
          transitions: [
            { storageClass: s3.StorageClass.INFREQUENT_ACCESS, transitionAfter: cdk.Duration.days(90) },
          ],
          expiration: cdk.Duration.days(365),
        },
      ],
    });

    this.catalogBucket = new s3.Bucket(this, 'CatalogSnapshotBucket', {
      bucketName: `${cfg.prefix}-catalog-${cdk.Aws.ACCOUNT_ID}-${cdk.Aws.REGION}`,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      versioned: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          id: 'ExpireOldCatalogSnapshots',
          expiration: cdk.Duration.days(90),
        },
      ],
    });

    new cdk.CfnOutput(this, 'AuditBucketName', { value: this.auditBucket.bucketName });
    new cdk.CfnOutput(this, 'CatalogBucketName', { value: this.catalogBucket.bucketName });
  }
}
