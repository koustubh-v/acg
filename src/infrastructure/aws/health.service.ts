import { getAwsConfig } from './aws.config.js';
import { getQueueProvider, getBedrockProvider, getStorageProvider, getSecretsProvider } from './aws.module.js';
import { BedrockProvider } from './bedrock.service.js';
import type { AwsIntegrationHealth, IntegrationProbeResult } from './types.js';

export async function getAwsIntegrationHealth(): Promise<AwsIntegrationHealth> {
  const cfg = getAwsConfig();

  const queueProvider = getQueueProvider();
  const bedrock = getBedrockProvider() ?? new BedrockProvider();
  const storage = getStorageProvider();
  const secrets = getSecretsProvider();

  const [sqsProbe, bedrockProbe, s3Probe, secretsProbe] = await Promise.all([
    queueProvider.healthCheck(),
    bedrock.healthCheck(),
    storage
      ? storage.healthCheck()
      : Promise.resolve<IntegrationProbeResult>({
          service: 's3',
          enabled: false,
          configured: Boolean(cfg.s3.auditBucket || cfg.s3.catalogBucket),
          status: 'disabled',
          message: 'Amazon S3 archival storage is disabled.',
        }),
    secrets.healthCheck(),
  ]);

  const agentCoreProbe: IntegrationProbeResult = {
    service: 'agentCore',
    enabled: cfg.agentCore.enabled,
    configured: Boolean(cfg.agentCore.gatewayUrl),
    status: !cfg.agentCore.enabled
      ? 'disabled'
      : cfg.agentCore.gatewayUrl
        ? 'degraded'
        : 'unconfigured',
    message: !cfg.agentCore.enabled
      ? 'Bedrock AgentCore Gateway integration is disabled.'
      : cfg.agentCore.gatewayUrl
        ? 'AgentCore Gateway URL configured; MCP remote HTTP transport ready. Verify target sync in AWS console.'
        : 'AWS_AGENTCORE_GATEWAY_URL is not configured.',
    ...(cfg.agentCore.gatewayUrl ? { details: { mcpAuthRequired: cfg.agentCore.mcpAuthRequired } } : {}),
  };

  const schedulerProbe: IntegrationProbeResult = {
    service: 'eventBridgeScheduler',
    enabled: cfg.scheduler.enabled,
    configured: cfg.scheduler.enabled && Boolean(cfg.sqs.reconciliationQueueUrl || cfg.sqs.orderQueueUrl),
    status: !cfg.scheduler.enabled
      ? 'disabled'
      : cfg.sqs.reconciliationQueueUrl || cfg.sqs.orderQueueUrl
        ? 'degraded'
        : 'unconfigured',
    message: !cfg.scheduler.enabled
      ? 'EventBridge Scheduler integration is disabled (local in-process reconciler active).'
      : 'EventBridge Scheduler flag enabled; AWS schedule execution is verified externally via SQS consumer logs.',
    details: { localSchedulerDisabled: cfg.scheduler.disableLocalSchedulerWhenAwsActive },
  };

  const probes = [sqsProbe, bedrockProbe, s3Probe, secretsProbe, agentCoreProbe, schedulerProbe];
  const enabledProbes = probes.filter((p) => p.enabled);

  let overallStatus: AwsIntegrationHealth['overallStatus'] = 'disabled';
  if (cfg.enabled && enabledProbes.length > 0) {
    const anyUnavailable = enabledProbes.some((p) => p.status === 'unavailable' || p.status === 'unconfigured');
    const anyDegraded = enabledProbes.some((p) => p.status === 'degraded');
    overallStatus = anyUnavailable || anyDegraded ? 'degraded' : 'healthy';
  }

  return {
    awsEnabled: cfg.enabled,
    region: cfg.region,
    queueProvider: cfg.queueProvider,
    overallStatus,
    checkedAt: new Date().toISOString(),
    services: {
      sqs: sqsProbe,
      bedrock: bedrockProbe,
      s3: s3Probe,
      secretsManager: secretsProbe,
      agentCore: agentCoreProbe,
      eventBridgeScheduler: schedulerProbe,
    },
  };
}
