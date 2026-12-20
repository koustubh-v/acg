import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { getAwsConfig } from './aws.config.js';
import { getSecretsManagerClient } from './aws.clients.js';
import type { IntegrationProbeResult, SecretsProvider } from './types.js';

interface CachedSecret {
  value: string;
  expiresAt: number;
}

export class SecretsManagerProvider implements SecretsProvider {
  public readonly name = 'aws-secrets-manager';
  private readonly cache = new Map<string, CachedSecret>();
  private readonly client: SecretsManagerClient;

  constructor(client?: SecretsManagerClient) {
    this.client = client ?? getSecretsManagerClient();
  }

  async getSecret(secretId: string): Promise<string> {
    const cfg = getAwsConfig();
    if (!cfg.secretsManager.enabled) {
      throw new Error('AWS Secrets Manager is disabled. Set AWS_ENABLED=true and AWS_SECRETS_MANAGER_ENABLED=true.');
    }

    const now = Date.now();
    const cached = this.cache.get(secretId);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    try {
      const result = await this.client.send(
        new GetSecretValueCommand({ SecretId: secretId }),
      );
      const value = result.SecretString
        ?? (result.SecretBinary ? Buffer.from(result.SecretBinary).toString('utf8') : undefined);

      if (!value) {
        throw new Error(`Secret "${secretId}" returned an empty payload.`);
      }

      this.cache.set(secretId, {
        value,
        expiresAt: now + cfg.secretsManager.cacheTtlSeconds * 1000,
      });

      return value;
    } catch (err) {
      // Never include raw secret values or SDK internal dumps in errors
      const code = err instanceof Error ? err.name : 'SecretsError';
      throw new Error(`Failed to retrieve secret "${secretId}" from AWS Secrets Manager (${code}).`);
    }
  }

  async getJsonSecret<T = Record<string, unknown>>(secretId: string): Promise<T> {
    const raw = await this.getSecret(secretId);
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new Error(`Secret "${secretId}" is not valid JSON.`);
    }
  }

  clearCache(): void {
    this.cache.clear();
  }

  async healthCheck(): Promise<IntegrationProbeResult> {
    const cfg = getAwsConfig();
    if (!cfg.secretsManager.enabled) {
      return {
        service: 'secretsManager',
        enabled: false,
        configured: Boolean(cfg.secretsManager.secretId),
        status: 'disabled',
        message: 'AWS Secrets Manager is disabled (using environment variables).',
      };
    }

    if (!cfg.secretsManager.secretId) {
      return {
        service: 'secretsManager',
        enabled: true,
        configured: false,
        status: 'unconfigured',
        message: 'AWS_SECRET_ID is not configured.',
      };
    }

    const started = Date.now();
    try {
      await this.getSecret(cfg.secretsManager.secretId);
      return {
        service: 'secretsManager',
        enabled: true,
        configured: true,
        status: 'healthy',
        latencyMs: Date.now() - started,
        message: 'Successfully verified Secrets Manager access.',
      };
    } catch (err) {
      return {
        service: 'secretsManager',
        enabled: true,
        configured: true,
        status: 'unavailable',
        latencyMs: Date.now() - started,
        message: err instanceof Error ? err.message : 'Secrets Manager probe failed.',
      };
    }
  }
}
