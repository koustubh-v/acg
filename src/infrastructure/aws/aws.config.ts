import { env } from '../../config/env.js';

export type QueueProviderMode = 'existing' | 'sqs';

export interface AwsConfig {
  enabled: boolean;
  region: string;
  profile?: string | undefined;
  queueProvider: QueueProviderMode;
  sqs: {
    enabled: boolean;
    orderQueueUrl?: string | undefined;
    notificationQueueUrl?: string | undefined;
    reconciliationQueueUrl?: string | undefined;
    catalogQueueUrl?: string | undefined;
    longPollWaitSeconds: number;
    visibilityTimeoutSeconds: number;
    maxMessagesPerReceive: number;
    workerConcurrency: number;
    endpointUrl?: string | undefined;
  };
  bedrock: {
    enabled: boolean;
    region: string;
    modelId?: string | undefined;
    maxTokens: number;
    maxToolCalls: number;
    timeoutMs: number;
    maxRetries: number;
  };
  agentCore: {
    enabled: boolean;
    gatewayUrl?: string | undefined;
    mcpAuthRequired: boolean;
    mcpAuthToken?: string | undefined;
  };
  s3: {
    enabled: boolean;
    auditBucket?: string | undefined;
    catalogBucket?: string | undefined;
    signedUrlTtlSeconds: number;
    maxUploadBytes: number;
    endpointUrl?: string | undefined;
  };
  secretsManager: {
    enabled: boolean;
    secretId?: string | undefined;
    cacheTtlSeconds: number;
  };
  scheduler: {
    enabled: boolean;
    disableLocalSchedulerWhenAwsActive: boolean;
  };
  cloudWatch: {
    enabled: boolean;
    namespace: string;
    environment: string;
  };
  outboxPublisher: {
    pollIntervalMs: number;
    batchSize: number;
    enabled: boolean;
  };
}

export function getAwsConfig(): AwsConfig {
  const enabled = env.AWS_ENABLED;
  const region = env.AWS_REGION;

  return {
    enabled,
    region,
    profile: env.AWS_PROFILE,
    queueProvider: env.QUEUE_PROVIDER,
    sqs: {
      enabled: enabled && env.AWS_SQS_ENABLED,
      orderQueueUrl: env.AWS_SQS_ORDER_QUEUE_URL,
      notificationQueueUrl: env.AWS_SQS_NOTIFICATION_QUEUE_URL,
      reconciliationQueueUrl: env.AWS_SQS_RECONCILIATION_QUEUE_URL,
      catalogQueueUrl: env.AWS_SQS_CATALOG_QUEUE_URL,
      longPollWaitSeconds: env.AWS_SQS_LONG_POLL_SECONDS,
      visibilityTimeoutSeconds: env.AWS_SQS_VISIBILITY_TIMEOUT_SECONDS,
      maxMessagesPerReceive: env.AWS_SQS_MAX_MESSAGES,
      workerConcurrency: env.AWS_SQS_WORKER_CONCURRENCY,
      endpointUrl: env.AWS_SQS_ENDPOINT_URL,
    },
    bedrock: {
      enabled: enabled && env.AWS_BEDROCK_ENABLED,
      region: env.AWS_BEDROCK_REGION ?? region,
      modelId: env.AWS_BEDROCK_MODEL_ID,
      maxTokens: env.AWS_BEDROCK_MAX_TOKENS,
      maxToolCalls: env.AWS_BEDROCK_MAX_TOOL_CALLS,
      timeoutMs: env.AWS_BEDROCK_TIMEOUT_MS,
      maxRetries: env.AWS_BEDROCK_MAX_RETRIES,
    },
    agentCore: {
      enabled: enabled && env.AWS_AGENTCORE_ENABLED,
      gatewayUrl: env.AWS_AGENTCORE_GATEWAY_URL,
      mcpAuthRequired: env.MCP_AUTH_REQUIRED,
      mcpAuthToken: env.MCP_AUTH_TOKEN,
    },
    s3: {
      enabled: enabled && env.AWS_S3_ENABLED,
      auditBucket: env.AWS_S3_AUDIT_BUCKET,
      catalogBucket: env.AWS_S3_CATALOG_BUCKET,
      signedUrlTtlSeconds: env.AWS_S3_SIGNED_URL_TTL_SECONDS,
      maxUploadBytes: env.AWS_S3_MAX_UPLOAD_BYTES,
      endpointUrl: env.AWS_S3_ENDPOINT_URL,
    },
    secretsManager: {
      enabled: enabled && env.AWS_SECRETS_MANAGER_ENABLED,
      secretId: env.AWS_SECRET_ID,
      cacheTtlSeconds: env.AWS_SECRETS_CACHE_TTL_SECONDS,
    },
    scheduler: {
      enabled: enabled && env.AWS_SCHEDULER_ENABLED,
      disableLocalSchedulerWhenAwsActive: env.AWS_DISABLE_LOCAL_SCHEDULER,
    },
    cloudWatch: {
      enabled: env.AWS_CLOUDWATCH_EMF_ENABLED,
      namespace: env.AWS_CLOUDWATCH_NAMESPACE,
      environment: env.NODE_ENV,
    },
    outboxPublisher: {
      pollIntervalMs: env.OUTBOX_PUBLISHER_POLL_INTERVAL_MS,
      batchSize: env.OUTBOX_PUBLISHER_BATCH_SIZE,
      enabled: env.OUTBOX_PUBLISHER_ENABLED,
    },
  };
}

export interface ConfigValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export function validateAwsConfig(cfg: AwsConfig = getAwsConfig()): ConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!cfg.enabled) {
    if (cfg.queueProvider === 'sqs') {
      errors.push('QUEUE_PROVIDER is set to "sqs" but AWS_ENABLED is false. Enable AWS_ENABLED or set QUEUE_PROVIDER=existing.');
    }
    return { valid: errors.length === 0, errors, warnings };
  }

  if (!cfg.region || cfg.region.trim().length === 0) {
    errors.push('AWS_REGION is required when AWS_ENABLED=true.');
  }

  if (cfg.sqs.enabled || cfg.queueProvider === 'sqs') {
    if (!cfg.sqs.orderQueueUrl) {
      errors.push('AWS_SQS_ORDER_QUEUE_URL is required when SQS is enabled.');
    }
    if (!cfg.sqs.notificationQueueUrl) {
      warnings.push('AWS_SQS_NOTIFICATION_QUEUE_URL not set; notifications will fall back to AWS_SQS_ORDER_QUEUE_URL.');
    }
    if (!cfg.sqs.reconciliationQueueUrl) {
      warnings.push('AWS_SQS_RECONCILIATION_QUEUE_URL not set; reconciliation jobs will fall back to AWS_SQS_ORDER_QUEUE_URL.');
    }
    if (!cfg.sqs.catalogQueueUrl) {
      warnings.push('AWS_SQS_CATALOG_QUEUE_URL not set; catalog sync jobs will fall back to AWS_SQS_ORDER_QUEUE_URL.');
    }
    if (cfg.sqs.longPollWaitSeconds < 0 || cfg.sqs.longPollWaitSeconds > 20) {
      errors.push('AWS_SQS_LONG_POLL_SECONDS must be between 0 and 20.');
    }
    if (cfg.sqs.visibilityTimeoutSeconds < 10) {
      errors.push('AWS_SQS_VISIBILITY_TIMEOUT_SECONDS must be at least 10 seconds.');
    }
  }

  if (cfg.bedrock.enabled) {
    if (!cfg.bedrock.modelId) {
      errors.push('AWS_BEDROCK_MODEL_ID is required when AWS_BEDROCK_ENABLED=true (do not rely on hardcoded regional model IDs).');
    }
    if (!cfg.bedrock.region) {
      errors.push('AWS_BEDROCK_REGION (or AWS_REGION) is required when AWS_BEDROCK_ENABLED=true.');
    }
  }

  if (cfg.agentCore.enabled && !cfg.agentCore.gatewayUrl) {
    errors.push('AWS_AGENTCORE_GATEWAY_URL is required when AWS_AGENTCORE_ENABLED=true.');
  }

  if (env.NODE_ENV === 'production' && cfg.agentCore.enabled && !cfg.agentCore.mcpAuthRequired) {
    errors.push('MCP_AUTH_REQUIRED must be true in production when AgentCore Gateway integration is enabled.');
  }

  if (cfg.s3.enabled) {
    if (!cfg.s3.auditBucket && !cfg.s3.catalogBucket) {
      errors.push('At least one of AWS_S3_AUDIT_BUCKET or AWS_S3_CATALOG_BUCKET is required when AWS_S3_ENABLED=true.');
    }
  }

  if (cfg.secretsManager.enabled && !cfg.secretsManager.secretId) {
    errors.push('AWS_SECRET_ID is required when AWS_SECRETS_MANAGER_ENABLED=true.');
  }

  if (env.NODE_ENV === 'production' && process.env['AWS_ACCESS_KEY_ID'] && !cfg.sqs.endpointUrl) {
    warnings.push('Long-lived AWS_ACCESS_KEY_ID detected in production. Prefer IAM roles (EC2 instance profile or ECS task role).');
  }

  return { valid: errors.length === 0, errors, warnings };
}
