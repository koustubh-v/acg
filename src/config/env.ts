import { z } from 'zod';
import 'dotenv/config';

const envSchema = z.object({
  
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default('0.0.0.0'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  DATABASE_URL: z.string().url(),

  REDIS_URL: z.string().default('redis://localhost:6379'),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_TLS_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),

  JWT_SECRET: z.string().min(32),
  JWT_EXPIRY: z.string().default('7d'),

  RAZORPAY_KEY_ID: z.string().min(1),
  RAZORPAY_KEY_SECRET: z.string().min(1),
  RAZORPAY_WEBHOOK_SECRET: z.string().min(1),

  GATE_DEFAULT_PER_TRANSACTION_CAP_INR: z.coerce.number().default(10000),
  GATE_DEFAULT_PER_SESSION_CAP_INR: z.coerce.number().default(50000),
  GATE_DEFAULT_VELOCITY_TRANSACTIONS_PER_HOUR: z.coerce.number().default(10),

  SYNC_DEFAULT_POLL_INTERVAL_MINUTES: z.coerce.number().default(5),
  SYNC_STALE_AFTER_SECONDS: z.coerce.number().default(600),

  BULLMQ_SYNC_CONCURRENCY: z.coerce.number().default(5),
  BULLMQ_OUTBOX_CONCURRENCY: z.coerce.number().default(10),

  CACHE_PRODUCT_TTL_SECONDS: z.coerce.number().default(300),
  CACHE_INVENTORY_TTL_SECONDS: z.coerce.number().default(60),
  CACHE_CART_TTL_SECONDS: z.coerce.number().default(1800),
  CACHE_ORDER_TTL_SECONDS: z.coerce.number().default(120),

  WEBHOOK_SIGNING_SECRET: z.string().min(32),

  RECONCILER_POLL_INTERVAL_MS: z.coerce.number().default(90000),
  RECONCILER_THRESHOLD_SECONDS: z.coerce.number().default(120),

  // --- Execution Mode (api | outbox-publisher | sqs-worker | mcp | all) ---
  ACG_RUN_MODE: z.enum(['all', 'api', 'outbox-publisher', 'sqs-worker', 'mcp']).default('all'),

  // --- CORS & Security ---
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  OPS_API_TOKEN: z.string().optional(),

  // --- Outbox Publisher ---
  OUTBOX_PUBLISHER_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  OUTBOX_PUBLISHER_POLL_INTERVAL_MS: z.coerce.number().default(3000),
  OUTBOX_PUBLISHER_BATCH_SIZE: z.coerce.number().default(25),

  // --- AWS Integration (disabled by default for local dev) ---
  AWS_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_REGION: z.string().default('ap-south-1'),
  AWS_PROFILE: z.string().optional(),

  QUEUE_PROVIDER: z.enum(['existing', 'sqs']).default('existing'),
  AWS_SQS_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_SQS_ORDER_QUEUE_URL: z.string().optional(),
  AWS_SQS_NOTIFICATION_QUEUE_URL: z.string().optional(),
  AWS_SQS_RECONCILIATION_QUEUE_URL: z.string().optional(),
  AWS_SQS_CATALOG_QUEUE_URL: z.string().optional(),
  AWS_SQS_LONG_POLL_SECONDS: z.coerce.number().default(20),
  AWS_SQS_VISIBILITY_TIMEOUT_SECONDS: z.coerce.number().default(60),
  AWS_SQS_MAX_MESSAGES: z.coerce.number().default(10),
  AWS_SQS_WORKER_CONCURRENCY: z.coerce.number().default(5),
  AWS_SQS_ENDPOINT_URL: z.string().optional(),

  AWS_BEDROCK_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_BEDROCK_REGION: z.string().optional(),
  AWS_BEDROCK_MODEL_ID: z.string().optional(),
  AWS_BEDROCK_MAX_TOKENS: z.coerce.number().default(1024),
  AWS_BEDROCK_MAX_TOOL_CALLS: z.coerce.number().default(8),
  AWS_BEDROCK_TIMEOUT_MS: z.coerce.number().default(25000),
  AWS_BEDROCK_MAX_RETRIES: z.coerce.number().default(2),

  AWS_AGENTCORE_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_AGENTCORE_GATEWAY_URL: z.string().optional(),
  MCP_AUTH_REQUIRED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  MCP_AUTH_TOKEN: z.string().optional(),

  AWS_S3_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_S3_AUDIT_BUCKET: z.string().optional(),
  AWS_S3_CATALOG_BUCKET: z.string().optional(),
  AWS_S3_SIGNED_URL_TTL_SECONDS: z.coerce.number().default(900),
  AWS_S3_MAX_UPLOAD_BYTES: z.coerce.number().default(10 * 1024 * 1024),
  AWS_S3_ENDPOINT_URL: z.string().optional(),

  AWS_SECRETS_MANAGER_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_SECRET_ID: z.string().optional(),
  AWS_SECRETS_CACHE_TTL_SECONDS: z.coerce.number().default(300),

  AWS_SCHEDULER_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_DISABLE_LOCAL_SCHEDULER: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),

  AWS_CLOUDWATCH_EMF_ENABLED: z.preprocess((v) => v === 'true' || v === true, z.boolean()).default(false),
  AWS_CLOUDWATCH_NAMESPACE: z.string().default('ACG/Gateway'),
});

export type Env = z.infer<typeof envSchema>;

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error(' Invalid environment variables:');
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;
