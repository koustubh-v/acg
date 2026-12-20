const REDACTED = '[REDACTED]';

const SENSITIVE_KEY_PATTERN = /(secret|token|password|authorization|cookie|api[-_]?key|signature|cvv|card|pan|credential|signing)/i;

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 8) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;

  if (typeof value === 'string') {
    // Redact obvious Bearer tokens or Razorpay live/test secret patterns
    if (/^Bearer\s+\S+/i.test(value)) return 'Bearer [REDACTED]';
    if (/^rzp_(live|test)_[A-Za-z0-9]+$/.test(value)) return REDACTED;
    return value;
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item, depth + 1));
  }

  if (typeof value === 'object') {
    if (value instanceof Error) {
      return { name: value.name, message: value.message };
    }
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        result[k] = REDACTED;
      } else {
        result[k] = redactSensitiveData(v, depth + 1);
      }
    }
    return result;
  }

  return value;
}

export type LogSeverity = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR';

export interface StructuredLogEntry {
  service: string;
  eventType?: string | undefined;
  requestId?: string | undefined;
  correlationId?: string | undefined;
  transactionId?: string | undefined;
  orderId?: string | undefined;
  merchantId?: string | undefined;
  executionDuration?: number | undefined;
  outcome?: 'success' | 'failure' | 'rejected' | 'skipped' | 'started' | undefined;
  message: string;
  details?: Record<string, unknown> | undefined;
}

export function logStructured(severity: LogSeverity, entry: StructuredLogEntry): void {
  const record = redactSensitiveData({
    timestamp: new Date().toISOString(),
    severity,
    service: entry.service,
    environment: process.env['NODE_ENV'] ?? 'development',
    ...(entry.requestId ? { requestId: entry.requestId } : {}),
    ...(entry.correlationId ? { correlationId: entry.correlationId } : {}),
    ...(entry.transactionId ? { transactionId: entry.transactionId } : {}),
    ...(entry.orderId ? { orderId: entry.orderId } : {}),
    ...(entry.merchantId ? { merchantId: entry.merchantId } : {}),
    ...(entry.eventType ? { eventType: entry.eventType } : {}),
    ...(entry.executionDuration !== undefined ? { executionDuration: entry.executionDuration } : {}),
    ...(entry.outcome ? { outcome: entry.outcome } : {}),
    message: entry.message,
    ...(entry.details ? { details: entry.details } : {}),
  });

  const line = JSON.stringify(record);
  if (severity === 'ERROR') {
    console.error(line);
  } else if (severity === 'WARN') {
    console.warn(line);
  } else {
    console.info(line);
  }
}

export interface EmfMetricOptions {
  namespace: string;
  service: string;
  environment: string;
  metrics: Array<{
    name: string;
    value: number;
    unit?: 'Count' | 'Milliseconds' | 'Seconds' | 'None';
  }>;
  dimensions?: Record<string, string> | undefined;
}

/**
 * Emits a CloudWatch Embedded Metric Format (EMF) JSON log line to stdout.
 * Uses only low-cardinality dimensions (service, environment, optional channel/eventType).
 */
export function emitCloudWatchMetric(opts: EmfMetricOptions): void {
  if (process.env['AWS_CLOUDWATCH_EMF_ENABLED'] !== 'true') {
    return;
  }

  const dimObj: Record<string, string> = {
    Service: opts.service,
    Environment: opts.environment,
    ...(opts.dimensions ?? {}),
  };

  const payload: Record<string, unknown> = {
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [
        {
          Namespace: opts.namespace,
          Dimensions: [Object.keys(dimObj)],
          Metrics: opts.metrics.map((m) => ({
            Name: m.name,
            Unit: m.unit ?? 'Count',
          })),
        },
      ],
    },
    ...dimObj,
  };

  for (const m of opts.metrics) {
    payload[m.name] = m.value;
  }

  console.info(JSON.stringify(payload));
}
