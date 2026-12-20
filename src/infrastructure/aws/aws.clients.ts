import { SQSClient } from '@aws-sdk/client-sqs';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { S3Client } from '@aws-sdk/client-s3';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { getAwsConfig } from './aws.config.js';

let sqsClient: SQSClient | null = null;
let bedrockClient: BedrockRuntimeClient | null = null;
let s3Client: S3Client | null = null;
let secretsClient: SecretsManagerClient | null = null;

/**
 * All AWS SDK v3 clients use the default credential provider chain:
 * - Locally: AWS CLI profiles / IAM Identity Center (`AWS_PROFILE`) or env vars
 * - Production: EC2 instance profile or ECS task role (no long-lived keys needed)
 */
export function getSqsClient(): SQSClient {
  if (!sqsClient) {
    const cfg = getAwsConfig();
    sqsClient = new SQSClient({
      region: cfg.region,
      maxAttempts: 3,
      ...(cfg.sqs.endpointUrl ? { endpoint: cfg.sqs.endpointUrl } : {}),
    });
  }
  return sqsClient;
}

export function getBedrockClient(): BedrockRuntimeClient {
  if (!bedrockClient) {
    const cfg = getAwsConfig();
    bedrockClient = new BedrockRuntimeClient({
      region: cfg.bedrock.region,
      maxAttempts: cfg.bedrock.maxRetries + 1,
    });
  }
  return bedrockClient;
}

export function getS3Client(): S3Client {
  if (!s3Client) {
    const cfg = getAwsConfig();
    s3Client = new S3Client({
      region: cfg.region,
      maxAttempts: 3,
      ...(cfg.s3.endpointUrl ? { endpoint: cfg.s3.endpointUrl, forcePathStyle: true } : {}),
    });
  }
  return s3Client;
}

export function getSecretsManagerClient(): SecretsManagerClient {
  if (!secretsClient) {
    const cfg = getAwsConfig();
    secretsClient = new SecretsManagerClient({
      region: cfg.region,
      maxAttempts: 3,
    });
  }
  return secretsClient;
}

export function destroyAwsClients(): void {
  sqsClient?.destroy();
  bedrockClient?.destroy();
  s3Client?.destroy();
  secretsClient?.destroy();
  sqsClient = null;
  bedrockClient = null;
  s3Client = null;
  secretsClient = null;
}
