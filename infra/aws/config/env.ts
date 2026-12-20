export interface AcgInfraConfig {
  environment: string;
  region: string;
  account?: string;
  prefix: string;
  enableBedrock: boolean;
  bedrockModelArns: string[];
  enableS3Archives: boolean;
  enableScheduler: boolean;
  logRetentionDays: number;
  alarmEmail?: string;
  secretArn?: string;
  tags: Record<string, string>;
}

export function loadInfraConfig(contextGetter: (key: string) => unknown): AcgInfraConfig {
  const environment = String(process.env.ACG_ENV ?? contextGetter('environment') ?? 'demo');
  const region = String(process.env.AWS_REGION ?? process.env.CDK_DEFAULT_REGION ?? contextGetter('region') ?? 'ap-south-1');
  const account = process.env.CDK_DEFAULT_ACCOUNT;
  const prefix = `acg-${environment}`;

  const toBool = (val: unknown, fallback: boolean): boolean => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'string') return val === 'true';
    return fallback;
  };

  return {
    environment,
    region,
    account,
    prefix,
    enableBedrock: toBool(process.env.ACG_ENABLE_BEDROCK ?? contextGetter('enableBedrock'), true),
    bedrockModelArns: process.env.ACG_BEDROCK_MODEL_ARNS
      ? process.env.ACG_BEDROCK_MODEL_ARNS.split(',').map((s) => s.trim()).filter(Boolean)
      : [`arn:aws:bedrock:${region}::foundation-model/*`],
    enableS3Archives: toBool(process.env.ACG_ENABLE_S3 ?? contextGetter('enableS3Archives'), true),
    enableScheduler: toBool(process.env.ACG_ENABLE_SCHEDULER ?? contextGetter('enableScheduler'), true),
    logRetentionDays: Number(process.env.ACG_LOG_RETENTION_DAYS ?? contextGetter('logRetentionDays') ?? 14),
    alarmEmail: process.env.ACG_ALARM_EMAIL,
    secretArn: process.env.ACG_SECRET_ARN,
    tags: {
      Project: 'AgentCommerceGateway',
      Environment: environment,
      ManagedBy: 'AWS-CDK',
    },
  };
}
