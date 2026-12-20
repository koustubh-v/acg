import { getAwsConfig } from './aws.config.js';
import { LocalBullMqQueueProvider } from './local-queue.service.js';
import { SqsQueueProvider } from './sqs.service.js';
import { BedrockProvider } from './bedrock.service.js';
import { S3StorageProvider } from './s3.service.js';
import { SecretsManagerProvider } from './secrets.service.js';
import type { AIProvider, QueueProvider, SecretsProvider, StorageProvider } from './types.js';

let queueProviderInstance: QueueProvider | null = null;
let bedrockProviderInstance: BedrockProvider | null = null;
let s3ProviderInstance: S3StorageProvider | null = null;
let secretsProviderInstance: SecretsManagerProvider | null = null;

export function getQueueProvider(): QueueProvider {
  if (!queueProviderInstance) {
    const cfg = getAwsConfig();
    queueProviderInstance = cfg.queueProvider === 'sqs' && cfg.sqs.enabled
      ? new SqsQueueProvider()
      : new LocalBullMqQueueProvider();
  }
  return queueProviderInstance;
}

export function getBedrockProvider(): BedrockProvider | null {
  const cfg = getAwsConfig();
  if (!cfg.bedrock.enabled) return null;
  if (!bedrockProviderInstance) {
    bedrockProviderInstance = new BedrockProvider();
  }
  return bedrockProviderInstance;
}

export function getAIProvider(): AIProvider | null {
  return getBedrockProvider();
}

export function getStorageProvider(bucket?: string): StorageProvider | null {
  const cfg = getAwsConfig();
  if (!cfg.s3.enabled) return null;
  if (bucket) {
    return new S3StorageProvider(bucket);
  }
  if (!s3ProviderInstance) {
    s3ProviderInstance = new S3StorageProvider();
  }
  return s3ProviderInstance;
}

export function getS3StorageProvider(bucket?: string): S3StorageProvider | null {
  const cfg = getAwsConfig();
  if (!cfg.s3.enabled) return null;
  if (bucket) {
    return new S3StorageProvider(bucket);
  }
  if (!s3ProviderInstance) {
    s3ProviderInstance = new S3StorageProvider();
  }
  return s3ProviderInstance;
}

export function getSecretsProvider(): SecretsProvider {
  if (!secretsProviderInstance) {
    secretsProviderInstance = new SecretsManagerProvider();
  }
  return secretsProviderInstance;
}

export function resetAwsModuleCache(): void {
  queueProviderInstance = null;
  bedrockProviderInstance = null;
  s3ProviderInstance = null;
  secretsProviderInstance = null;
}
