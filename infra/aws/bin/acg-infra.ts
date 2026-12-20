#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { loadInfraConfig } from '../config/env';
import { AcgQueueStack } from '../stacks/queue-stack';
import { AcgStorageStack } from '../stacks/storage-stack';
import { AcgSchedulerStack } from '../stacks/scheduler-stack';
import { AcgIamStack } from '../stacks/iam-stack';
import { AcgObservabilityStack } from '../stacks/observability-stack';

const app = new cdk.App();
const cfg = loadInfraConfig((key) => app.node.tryGetContext(key));
const envProps = {
  region: cfg.region,
  ...(cfg.account ? { account: cfg.account } : {}),
};

for (const [k, v] of Object.entries(cfg.tags)) {
  cdk.Tags.of(app).add(k, v);
}

const queues = new AcgQueueStack(app, `${cfg.prefix}-queues`, cfg, { env: envProps });

const storage = cfg.enableS3Archives
  ? new AcgStorageStack(app, `${cfg.prefix}-storage`, cfg, { env: envProps })
  : undefined;

new AcgIamStack(app, `${cfg.prefix}-iam`, cfg, queues, storage, { env: envProps });

if (cfg.enableScheduler) {
  new AcgSchedulerStack(app, `${cfg.prefix}-scheduler`, cfg, queues, { env: envProps });
}

new AcgObservabilityStack(app, `${cfg.prefix}-observability`, cfg, queues, { env: envProps });
