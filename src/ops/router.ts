import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env.js';
import { API_PREFIX } from '../config/constants.js';
import { prisma } from '../db/client.js';
import { getAwsConfig } from '../infrastructure/aws/aws.config.js';
import { getAwsIntegrationHealth } from '../infrastructure/aws/health.service.js';
import { getBedrockProvider, getS3StorageProvider } from '../infrastructure/aws/aws.module.js';
import { publishPendingOutboxBatch } from '../sync/outbox/publisher.js';
import { runReconciliation } from '../payments/reconciler.js';
import { getProducts } from '../ir/products.js';

function timingSafeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

async function authorizeOpsRequest(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const authHeader = request.headers.authorization;
  if (env.OPS_API_TOKEN && authHeader?.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (timingSafeEquals(token, env.OPS_API_TOKEN)) {
      return;
    }
  }

  // Fallback to JWT with ops/admin scope
  try {
    await request.jwtVerify();
    const user = request.user as { scopes?: string[]; role?: string } | undefined;
    if (
      user?.role === 'admin'
      || user?.scopes?.includes('ops:read')
      || user?.scopes?.includes('ops:write')
      || user?.scopes?.includes('*')
    ) {
      return;
    }
    return reply.code(403).send({ error: 'insufficient_scope' });
  } catch {
    if (!env.OPS_API_TOKEN && env.NODE_ENV === 'development') {
      return;
    }
    return reply.code(401).send({ error: 'unauthorized' });
  }
}

export async function opsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    `${API_PREFIX}/ops/aws-status`,
    { preHandler: authorizeOpsRequest },
    async (_req, reply) => {
      const [awsHealth, outboxPending, outboxProcessing, outboxFailed, outboxDone, lastReconciled, lastSync, gateRejections] =
        await Promise.all([
          getAwsIntegrationHealth(),
          prisma.outbox.count({ where: { status: 'PENDING' } }),
          prisma.outbox.count({ where: { status: 'PROCESSING' } }),
          prisma.outbox.count({ where: { status: 'FAILED' } }),
          prisma.outbox.count({ where: { status: 'DONE' } }),
          prisma.transactionEvent.findFirst({
            where: { eventType: 'RECONCILED' },
            orderBy: { createdAt: 'desc' },
            select: { createdAt: true, payload: true },
          }),
          prisma.syncRun.findFirst({
            where: { status: { in: ['SUCCESS', 'PARTIAL'] } },
            orderBy: { finishedAt: 'desc' },
            select: { finishedAt: true, itemsUpserted: true, status: true },
          }),
          prisma.paymentIntent.count({ where: { gateDecision: 'REJECTED' } }),
        ]);

      return reply.send({
        aws: awsHealth,
        outbox: {
          pending: outboxPending,
          processing: outboxProcessing,
          failed: outboxFailed,
          done: outboxDone,
        },
        reconciliation: {
          lastRunAt: lastReconciled?.createdAt?.toISOString() ?? null,
          lastOutcome: lastReconciled?.payload ?? null,
        },
        catalogSync: {
          lastSuccessAt: lastSync?.finishedAt?.toISOString() ?? null,
          lastStatus: lastSync?.status ?? null,
          lastItemsUpserted: lastSync?.itemsUpserted ?? 0,
        },
        policy: {
          totalGateRejections: gateRejections,
        },
      });
    },
  );

  app.post(
    `${API_PREFIX}/ops/agent/chat`,
    { preHandler: authorizeOpsRequest },
    async (req, reply) => {
      const bedrock = getBedrockProvider();
      if (!bedrock) {
        return reply.code(503).send({
          error: 'bedrock_disabled',
          message: 'Amazon Bedrock is not enabled. Set AWS_ENABLED=true, AWS_BEDROCK_ENABLED=true, and AWS_BEDROCK_MODEL_ID.',
        });
      }

      const body = req.body as {
        merchantId?: string;
        prompt?: string;
        agentSessionId?: string;
        allowCheckoutInitiation?: boolean;
      };

      if (!body.merchantId || !body.prompt?.trim()) {
        return reply.code(400).send({ error: 'merchantId and prompt are required.' });
      }

      const merchant = await prisma.merchant.findUnique({
        where: { id: body.merchantId },
        select: { id: true, status: true },
      });
      if (!merchant) {
        return reply.code(404).send({ error: 'Merchant not found.' });
      }

      const correlationId = `bedrock:${uuidv4()}`;
      const agentSessionId = body.agentSessionId ?? uuidv4();

      try {
        const result = await bedrock.runShoppingAgent(body.prompt.trim().slice(0, 1000), {
          merchantId: merchant.id,
          agentSessionId,
          correlationId,
          allowedScopes: ['catalog:read', 'checkout:read', 'checkout:write'],
          allowCheckoutInitiation: Boolean(body.allowCheckoutInitiation),
        });
        return reply.send({
          correlationId,
          agentSessionId,
          ...result,
        });
      } catch (err) {
        req.log.error(err);
        return reply.code(502).send({
          error: 'bedrock_invocation_failed',
          message: err instanceof Error ? err.message : 'Bedrock request failed.',
        });
      }
    },
  );

  app.post(
    `${API_PREFIX}/ops/s3/snapshot/:merchantId`,
    { preHandler: authorizeOpsRequest },
    async (req, reply) => {
      const cfg = getAwsConfig();
      const s3 = getS3StorageProvider(cfg.s3.catalogBucket ?? cfg.s3.auditBucket);
      if (!s3) {
        return reply.code(503).send({
          error: 's3_disabled',
          message: 'Amazon S3 is disabled. Set AWS_ENABLED=true, AWS_S3_ENABLED=true, and AWS_S3_CATALOG_BUCKET.',
        });
      }

      const { merchantId } = req.params as { merchantId: string };
      const catalog = await getProducts(merchantId, { limit: 200 });
      const snapshotId = uuidv4();
      const stored = await s3.snapshotMerchantCatalog(merchantId, snapshotId, catalog.data);

      return reply.code(201).send({
        snapshotId,
        bucket: stored.bucket,
        key: stored.key,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        productCount: catalog.data.length,
      });
    },
  );

  app.post(
    `${API_PREFIX}/ops/s3/archive-audit`,
    { preHandler: authorizeOpsRequest },
    async (req, reply) => {
      const cfg = getAwsConfig();
      const s3 = getS3StorageProvider(cfg.s3.auditBucket ?? cfg.s3.catalogBucket);
      if (!s3) {
        return reply.code(503).send({
          error: 's3_disabled',
          message: 'Amazon S3 is disabled. Set AWS_ENABLED=true, AWS_S3_ENABLED=true, and AWS_S3_AUDIT_BUCKET.',
        });
      }

      const body = (req.body ?? {}) as { tenantId?: string; hours?: number };
      const hours = Math.min(Math.max(body.hours ?? 24, 1), 720);
      const since = new Date(Date.now() - hours * 60 * 60 * 1000);

      const events = await prisma.transactionEvent.findMany({
        where: { createdAt: { gte: since } },
        orderBy: { createdAt: 'asc' },
        take: 1000,
      });

      const batchId = `audit-${uuidv4()}`;
      const stored = await s3.archiveAuditBatch(
        body.tenantId ?? 'platform',
        batchId,
        events.map((e) => ({
          id: e.id,
          paymentIntentId: e.paymentIntentId,
          orderId: e.orderId,
          eventType: e.eventType,
          actor: e.actor,
          correlationId: e.correlationId,
          prevHash: e.prevHash,
          cartStateHash: e.cartStateHash,
          createdAt: e.createdAt.toISOString(),
          payload: e.payload,
        })),
      );

      return reply.code(201).send({
        batchId,
        bucket: stored.bucket,
        key: stored.key,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        recordCount: events.length,
      });
    },
  );

  app.post(
    `${API_PREFIX}/ops/reconcile`,
    { preHandler: authorizeOpsRequest },
    async (_req, reply) => {
      const result = await runReconciliation();
      return reply.send({ status: 'completed', ...result });
    },
  );

  app.post(
    `${API_PREFIX}/ops/outbox/publish`,
    { preHandler: authorizeOpsRequest },
    async (_req, reply) => {
      const result = await publishPendingOutboxBatch();
      return reply.send({ status: 'completed', ...result });
    },
  );
}
