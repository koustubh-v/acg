export type CommerceEventType =
  | 'CART_CREATED'
  | 'CART_UPDATED'
  | 'INVENTORY_RESERVED'
  | 'INVENTORY_RELEASED'
  | 'PAYMENT_AUTHORIZED'
  | 'PAYMENT_CAPTURED'
  | 'PAYMENT_FAILED'
  | 'ORDER_CREATED'
  | 'ORDER_CONFIRMED'
  | 'ORDER_FULFILLMENT_REQUESTED'
  | 'ORDER_FULFILLMENT_FAILED'
  | 'AGENT_NOTIFICATION_REQUESTED'
  | 'CATALOG_SYNC_REQUESTED'
  | 'PAYMENT_RECONCILIATION_REQUESTED'
  | 'CREATE_RAZORPAY_ORDER_REQUESTED'
  | 'INVENTORY_CLEANUP_REQUESTED'
  | 'CALLBACK_RETRY_REQUESTED'
  | 'AUDIT_EXPORT_REQUESTED';

export interface CommerceEvent<TPayload extends Record<string, unknown> = Record<string, unknown>> {
  eventId: string;
  eventType: CommerceEventType;
  schemaVersion: string;
  aggregateId: string;
  aggregateType: 'cart' | 'order' | 'payment_intent' | 'merchant' | 'inventory' | 'audit' | 'system';
  merchantId?: string | undefined;
  tenantId?: string | undefined;
  transactionId?: string | undefined;
  correlationId: string;
  idempotencyKey: string;
  occurredAt: string;
  payload: TPayload;
}

export type QueueChannel = 'order' | 'notification' | 'reconciliation' | 'catalog';

export interface QueueMessage {
  messageId: string;
  receiptHandle: string;
  queueUrl: string;
  body: string;
  event: CommerceEvent;
  receiveCount: number;
  sentAt?: string | undefined;
}

export interface QueueProvider {
  readonly name: string;
  publish(event: CommerceEvent, channel?: QueueChannel): Promise<{ messageId: string }>;
  receive(channel: QueueChannel, options?: { maxMessages?: number; waitTimeSeconds?: number; visibilityTimeoutSeconds?: number }): Promise<QueueMessage[]>;
  acknowledge(message: QueueMessage): Promise<void>;
  extendVisibility(message: QueueMessage, visibilityTimeoutSeconds: number): Promise<void>;
  healthCheck(): Promise<IntegrationProbeResult>;
}

export interface AgentToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface AgentToolCall {
  toolUseId: string;
  name: string;
  input: Record<string, unknown>;
}

export interface AgentMessageContentBlock {
  text?: string | undefined;
  toolUse?: AgentToolCall | undefined;
  toolResult?: {
    toolUseId: string;
    content: Record<string, unknown> | string;
    status?: 'success' | 'error' | undefined;
  } | undefined;
}

export interface AgentMessage {
  role: 'user' | 'assistant';
  content: AgentMessageContentBlock[];
}

export interface AgentRequest {
  systemPrompt?: string | undefined;
  messages: AgentMessage[];
  tools?: AgentToolDefinition[] | undefined;
  maxTokens?: number | undefined;
  temperature?: number | undefined;
  correlationId: string;
  timeoutMs?: number | undefined;
}

export interface AgentResponse {
  stopReason: string;
  message: AgentMessage;
  toolCalls: AgentToolCall[];
  text: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
  };
  modelId: string;
  latencyMs: number;
}

export interface AIProvider {
  readonly name: string;
  generate(request: AgentRequest): Promise<AgentResponse>;
  healthCheck(): Promise<IntegrationProbeResult>;
}

export interface UploadRequest {
  key: string;
  body: Buffer | string;
  contentType: string;
  metadata?: Record<string, string> | undefined;
}

export interface StoredObject {
  key: string;
  bucket: string;
  body?: Buffer | undefined;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  etag?: string | undefined;
  versionId?: string | undefined;
}

export interface StorageProvider {
  readonly name: string;
  upload(request: UploadRequest): Promise<StoredObject>;
  download(key: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
  getSignedUrl(key: string, expiresInSeconds?: number): Promise<string>;
  healthCheck(): Promise<IntegrationProbeResult>;
}

export interface SecretsProvider {
  readonly name: string;
  getSecret(secretId: string): Promise<string>;
  getJsonSecret<T = Record<string, unknown>>(secretId: string): Promise<T>;
  clearCache(): void;
  healthCheck(): Promise<IntegrationProbeResult>;
}

export interface IntegrationProbeResult {
  service: string;
  enabled: boolean;
  configured: boolean;
  status: 'healthy' | 'degraded' | 'unavailable' | 'disabled' | 'unconfigured';
  latencyMs?: number | undefined;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export interface AwsIntegrationHealth {
  awsEnabled: boolean;
  region: string;
  queueProvider: string;
  overallStatus: 'healthy' | 'degraded' | 'disabled';
  checkedAt: string;
  services: {
    sqs: IntegrationProbeResult;
    bedrock: IntegrationProbeResult;
    s3: IntegrationProbeResult;
    secretsManager: IntegrationProbeResult;
    agentCore: IntegrationProbeResult;
    eventBridgeScheduler: IntegrationProbeResult;
  };
}
