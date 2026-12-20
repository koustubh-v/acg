import 'dotenv/config';
import { buildServer } from './server.js';
import { connectRedis, disconnectRedis } from './cache/client.js';
import { prisma } from './db/client.js';
import { bootstrapAllSyncJobs } from './ingestion/adapters/modeA/poller.js';
import { syncWorker, outboxWorker, webhookNotifyWorker, closeAllWorkers } from './jobs/workers.js';
import { closeAllQueues } from './jobs/queues.js';
import { startReconciler } from './payments/reconciler.js';
import { startOutboxPublisher } from './sync/outbox/publisher.js';
import { startSqsConsumers } from './jobs/sqs-worker.js';
import { getAwsConfig, validateAwsConfig } from './infrastructure/aws/aws.config.js';
import { destroyAwsClients } from './infrastructure/aws/aws.clients.js';
import { logStructured } from './infrastructure/aws/logger.js';
import { env } from './config/env.js';

async function main() {
  const mode = env.ACG_RUN_MODE;
  const awsCfg = getAwsConfig();
  const awsValidation = validateAwsConfig(awsCfg);

  for (const warning of awsValidation.warnings) {
    logStructured('WARN', { service: 'acg-bootstrap', message: warning });
  }
  if (!awsValidation.valid) {
    for (const error of awsValidation.errors) {
      logStructured('ERROR', { service: 'acg-bootstrap', outcome: 'failure', message: error });
    }
    throw new Error(`Invalid AWS configuration: ${awsValidation.errors.join('; ')}`);
  }

  logStructured('INFO', {
    service: 'acg-bootstrap',
    outcome: 'started',
    message: `Starting Agent Commerce Gateway (mode=${mode}, awsEnabled=${awsCfg.enabled}, queueProvider=${awsCfg.queueProvider})`,
  });

  await connectRedis();
  await prisma.$connect();

  const stoppers: Array<() => void> = [];
  let app: Awaited<ReturnType<typeof buildServer>> | null = null;
  const runWorkers = mode === 'all' || mode === 'sqs-worker';
  const runPublisher = mode === 'outbox-publisher' || (mode === 'all' && (awsCfg.outboxPublisher.enabled || awsCfg.sqs.enabled));
  const runHttp = mode === 'all' || mode === 'api' || mode === 'mcp';

  if (mode === 'all') {
    await bootstrapAllSyncJobs();
    void syncWorker; void outboxWorker; void webhookNotifyWorker;
  }

  const localSchedulerAllowed = !(awsCfg.scheduler.enabled && awsCfg.scheduler.disableLocalSchedulerWhenAwsActive);
  if ((mode === 'all' || mode === 'sqs-worker') && localSchedulerAllowed) {
    stoppers.push(startReconciler());
    logStructured('INFO', { service: 'acg-reconciliation', message: 'Local in-process reconciler started' });
  }

  if (runPublisher) {
    stoppers.push(startOutboxPublisher());
  }

  if (runWorkers && awsCfg.sqs.enabled) {
    stoppers.push(startSqsConsumers());
  }

  if (runHttp) {
    app = await buildServer();
    await app.listen({ port: env.PORT, host: env.HOST });
    logStructured('INFO', {
      service: 'acg-api',
      outcome: 'success',
      message: `HTTP server listening on http://${env.HOST}:${env.PORT}`,
    });
  }

  const shutdown = async (signal: string) => {
    logStructured('INFO', { service: 'acg-bootstrap', message: `Received ${signal}. Shutting down gracefully...` });

    for (const stop of stoppers) {
      stop();
    }

    if (app) await app.close();
    if (mode === 'all') {
      await closeAllWorkers();
      await closeAllQueues();
    }
    destroyAwsClients();
    await disconnectRedis();
    await prisma.$disconnect();

    logStructured('INFO', { service: 'acg-bootstrap', outcome: 'success', message: 'Shutdown complete.' });
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
