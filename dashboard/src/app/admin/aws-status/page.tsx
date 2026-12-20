import { Cloud, Activity, Database, RefreshCw, ShieldAlert, AlertTriangle, CheckCircle2, MinusCircle } from 'lucide-react';
import { prisma } from '@/lib/prisma';
import styles from '@/app/dashboard.module.css';

export const dynamic = 'force-dynamic';

interface ProbeResult {
  service: string;
  enabled: boolean;
  configured: boolean;
  status: 'healthy' | 'degraded' | 'unavailable' | 'disabled' | 'unconfigured';
  latencyMs?: number;
  message: string;
  details?: Record<string, unknown>;
}

interface OpsAwsStatusResponse {
  aws: {
    awsEnabled: boolean;
    region: string;
    queueProvider: string;
    overallStatus: 'healthy' | 'degraded' | 'disabled';
    checkedAt: string;
    services: Record<string, ProbeResult>;
  };
  outbox: {
    pending: number;
    processing: number;
    failed: number;
    done: number;
  };
  reconciliation: {
    lastRunAt: string | null;
    lastOutcome: unknown;
  };
  catalogSync: {
    lastSuccessAt: string | null;
    lastStatus: string | null;
    lastItemsUpserted: number;
  };
  policy: {
    totalGateRejections: number;
  };
}

async function fetchOpsStatus(): Promise<{ data: OpsAwsStatusResponse | null; error: string | null }> {
  const apiUrl = process.env.ACG_API_URL ?? 'http://127.0.0.1:3000';
  const opsToken = process.env.OPS_API_TOKEN;

  try {
    const res = await fetch(`${apiUrl}/api/v1/ops/aws-status`, {
      headers: opsToken ? { Authorization: `Bearer ${opsToken}` } : {},
      cache: 'no-store',
      signal: AbortSignal.timeout(4000),
    });

    if (!res.ok) {
      return { data: null, error: `Backend returned HTTP ${res.status}` };
    }
    const json = (await res.json()) as OpsAwsStatusResponse;
    return { data: json, error: null };
  } catch (err) {
    return {
      data: null,
      error: err instanceof Error ? err.message : 'Unable to reach ACG backend API',
    };
  }
}

function StatusBadge({ status }: { status: ProbeResult['status'] }) {
  if (status === 'healthy') {
    return (
      <span className={styles.statusSuccess} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
        <CheckCircle2 size={13} /> Healthy
      </span>
    );
  }
  if (status === 'degraded' || status === 'unconfigured') {
    return (
      <span className={styles.statusWarning} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
        <AlertTriangle size={13} /> {status === 'degraded' ? 'Configured / Degraded' : 'Unconfigured'}
      </span>
    );
  }
  if (status === 'unavailable') {
    return (
      <span className={styles.statusError} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
        <AlertTriangle size={13} /> Unavailable
      </span>
    );
  }
  return (
    <span style={{ color: 'var(--text-tertiary)', display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.8rem' }}>
      <MinusCircle size={13} /> Disabled
    </span>
  );
}

const SERVICE_LABELS: Record<string, string> = {
  sqs: 'Amazon SQS (Outbox & Workers)',
  bedrock: 'Amazon Bedrock (AI Provider)',
  s3: 'Amazon S3 (Catalog & Audit Archives)',
  secretsManager: 'AWS Secrets Manager',
  agentCore: 'Bedrock AgentCore Gateway (MCP)',
  eventBridgeScheduler: 'EventBridge Scheduler',
};

export default async function AwsStatusPage() {
  const [{ data, error }, recentEvents, dbOutboxPending, dbOutboxFailed, dbGateRejections] = await Promise.all([
    fetchOpsStatus(),
    prisma.transactionEvent.findMany({
      orderBy: { createdAt: 'desc' },
      take: 8,
      select: { id: true, eventType: true, actor: true, orderId: true, createdAt: true },
    }).catch(() => []),
    prisma.outbox.count({ where: { status: 'PENDING' } }).catch(() => 0),
    prisma.outbox.count({ where: { status: 'FAILED' } }).catch(() => 0),
    prisma.paymentIntent.count({ where: { gateDecision: 'REJECTED' } }).catch(() => 0),
  ]);

  const outboxPending = data?.outbox.pending ?? dbOutboxPending;
  const outboxFailed = data?.outbox.failed ?? dbOutboxFailed;
  const gateRejections = data?.policy.totalGateRejections ?? dbGateRejections;

  return (
    <div className={styles.page}>
      <div className={styles.pageHeader}>
        <div>
          <h1 className={styles.pageTitle}>AWS Integration & Recovery</h1>
          <p className={styles.pageSubtitle}>
            Live health probes, transactional outbox status, and reconciliation telemetry
          </p>
        </div>
        <div style={{ fontSize: '0.8rem', color: 'var(--text-tertiary)' }}>
          {data ? `Region: ${data.aws.region} · Queue: ${data.aws.queueProvider}` : 'Backend probe offline'}
        </div>
      </div>

      {error && (
        <div style={{
          padding: '0.85rem 1rem',
          borderRadius: '8px',
          background: '#fef2f2',
          border: '1px solid #fecaca',
          color: '#991b1b',
          fontSize: '0.85rem',
          marginBottom: '1.5rem',
        }}>
          Could not query live AWS probes from backend API ({error}). Showing database-backed counts only.
        </div>
      )}

      <div className={styles.dashboardGrid}>
        {[
          { label: 'Pending Outbox Events', value: outboxPending, icon: Database, color: '#2563eb', bg: '#eff6ff' },
          { label: 'Failed Outbox Events', value: outboxFailed, icon: AlertTriangle, color: '#dc2626', bg: '#fef2f2' },
          { label: 'Gate Policy Rejections', value: gateRejections, icon: ShieldAlert, color: '#d97706', bg: '#fffbeb' },
          { label: 'Queue Provider', value: data?.aws.queueProvider ?? 'unknown', icon: Cloud, color: '#171717', bg: '#f5f5f5' },
        ].map(({ label, value, icon: Icon, color, bg }) => (
          <div key={label} className={styles.metricCard}>
            <div className={styles.iconBadge} style={{ background: bg, color }}>
              <Icon size={18} />
            </div>
            <div className={styles.metricValue}>{value}</div>
            <div className={styles.metricLabel}>{label}</div>
          </div>
        ))}
      </div>

      <div className={styles.activityCard} style={{ marginBottom: '1.5rem' }}>
        <div className={styles.activityCardHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>AWS Service Probes</span>
          {data && (
            <span style={{ fontSize: '0.75rem', fontWeight: 400, color: 'var(--text-tertiary)' }}>
              Checked {new Date(data.aws.checkedAt).toLocaleString()}
            </span>
          )}
        </div>
        <ul className={styles.activityList}>
          {data ? (
            Object.entries(data.aws.services).map(([key, probe]) => (
              <li key={key} className={styles.activityItem}>
                <div style={{ flex: 1 }}>
                  <div className={styles.activityItemTitle}>
                    {SERVICE_LABELS[key] ?? probe.service}
                  </div>
                  <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                    {probe.message}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '1.5rem' }}>
                  {probe.latencyMs !== undefined && (
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', fontFamily: 'monospace' }}>
                      {probe.latencyMs}ms
                    </span>
                  )}
                  <StatusBadge status={probe.status} />
                </div>
              </li>
            ))
          ) : (
            <li className={styles.activityItem}>
              <div style={{ color: 'var(--text-tertiary)', fontSize: '0.85rem' }}>
                Start the ACG backend API with AWS credentials (or local dev mode) to view live service probes.
              </div>
            </li>
          )}
        </ul>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1.25rem', marginBottom: '1.5rem' }}>
        <div className={styles.activityCard}>
          <div className={styles.activityCardHeader} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <RefreshCw size={15} /> Last Reconciliation
          </div>
          <div style={{ padding: '1.25rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {data?.reconciliation.lastRunAt
              ? `Last reconciled at ${new Date(data.reconciliation.lastRunAt).toLocaleString()}`
              : 'No reconciliation events recorded yet.'}
          </div>
        </div>
        <div className={styles.activityCard}>
          <div className={styles.activityCardHeader} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <Activity size={15} /> Last Catalog Sync
          </div>
          <div style={{ padding: '1.25rem', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {data?.catalogSync.lastSuccessAt
              ? `${data.catalogSync.lastStatus ?? 'SUCCESS'} · ${data.catalogSync.lastItemsUpserted} items upserted (${new Date(data.catalogSync.lastSuccessAt).toLocaleString()})`
              : 'No completed catalog sync runs recorded yet.'}
          </div>
        </div>
      </div>

      <div className={styles.activityCard}>
        <div className={styles.activityCardHeader}>Recent Audit Trail Events</div>
        <ul className={styles.activityList}>
          {recentEvents.length > 0 ? recentEvents.map((evt) => (
            <li key={evt.id} className={styles.activityItem}>
              <div style={{ flex: 1 }}>
                <div className={styles.activityItemTitle} style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>
                  {evt.eventType}
                </div>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', marginTop: '0.15rem' }}>
                  Actor: {evt.actor} · Order: {evt.orderId.slice(0, 8)}...
                </div>
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)' }}>
                {evt.createdAt.toLocaleString()}
              </div>
            </li>
          )) : (
            <li className={styles.activityItem}>
              <div style={{ fontSize: '0.85rem', color: 'var(--text-tertiary)' }}>
                No transaction events recorded in PostgreSQL yet.
              </div>
            </li>
          )}
        </ul>
      </div>
    </div>
  );
}
