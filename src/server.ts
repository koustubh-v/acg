import Fastify from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyJwt from '@fastify/jwt';
import { env } from './config/env.js';
import { merchantRoutes } from './merchants/router.js';
import { irRoutes } from './ir/router.js';
import { razorpayWebhookRoutes } from './webhooks/razorpay.js';
import { merchantWebhookRoutes } from './webhooks/merchant.js';
import { acpRouter } from './acp/router.js';
import { discoveryRouter } from './discovery/router.js';
import { registerMcpServer } from './mcp/server.js';
import { opsRoutes } from './ops/router.js';
import { v4 as uuidv4 } from 'uuid';

export async function buildServer() {
  const app = Fastify({
    logger: {
      level: env.LOG_LEVEL,
      ...(env.NODE_ENV === 'development'
        ? { transport: { target: 'pino-pretty', options: { colorize: true } } }
        : {}),
      redact: [
        'req.headers.authorization',
        'req.headers.cookie',
        '*.password',
        '*.secret',
        '*.token',
      ],
    },
    genReqId: (req) => {
      const incoming = req.headers['x-correlation-id'];
      return typeof incoming === 'string' && incoming.length > 0 ? incoming : uuidv4();
    },
  });

  await app.register(helmet, {
    contentSecurityPolicy: false, 
  });

  const allowedOrigins = env.CORS_ALLOWED_ORIGINS
    ? env.CORS_ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
    : [];

  await app.register(cors, {
    origin: env.NODE_ENV === 'production'
      ? (allowedOrigins.length > 0 ? allowedOrigins : false)
      : true,
  });

  await app.register(rateLimit, {
    max: 200,
    timeWindow: '1 minute',
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'Rate limit exceeded. Please retry after a moment.',
    }),
  });

  await app.register(fastifyJwt, {
    secret: env.JWT_SECRET,
  });

  app.addHook('onResponse', async (req, reply) => {
    reply.header('x-correlation-id', req.id);
  });

  app.get('/health', async () => ({
    status: 'ok',
    service: 'agent-commerce-gateway',
    version: '0.1.0',
    mode: env.ACG_RUN_MODE,
    awsEnabled: env.AWS_ENABLED,
    queueProvider: env.QUEUE_PROVIDER,
    timestamp: new Date().toISOString(),
  }));

  await app.register(merchantRoutes);
  await app.register(irRoutes);
  await app.register(razorpayWebhookRoutes);
  await app.register(merchantWebhookRoutes);
  await app.register(opsRoutes);

  await app.register(acpRouter, { prefix: '/acp' });
  await app.register(discoveryRouter);

  registerMcpServer(app);

  app.setErrorHandler((error, _req, reply) => {
    app.log.error(error);

    const statusCode = error.statusCode ?? 500;
    const message = statusCode === 500 ? 'Internal server error.' : error.message;

    return reply.code(statusCode).send({ error: message });
  });

  return app;
}
