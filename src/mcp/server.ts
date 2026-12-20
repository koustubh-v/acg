import crypto from 'crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { getProducts, getProduct } from '../ir/products.js';
import {
  commerceCreateCart,
  commerceAddItem,
  commerceInitiateCheckout,
  commerceGetTransactionStatus,
} from '../commerce/actions.js';
import { GateRejectionError, CartStateError, InventoryLockError } from '../commerce/errors.js';
import { getAwsConfig } from '../infrastructure/aws/aws.config.js';
import { logStructured } from '../infrastructure/aws/logger.js';
import { v4 as uuidv4 } from 'uuid';

const sseTransports = new Map<string, SSEServerTransport>();
const httpTransports = new Map<string, StreamableHTTPServerTransport>();

function safeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authorizes remote MCP requests when MCP_AUTH_REQUIRED=true (required for production / AgentCore Gateway).
 * Accepts either a static configured MCP_AUTH_TOKEN or a valid ACG OAuth JWT from /acp/oauth/token.
 */
async function authorizeMcpRequest(request: FastifyRequest, reply: FastifyReply): Promise<boolean> {
  const cfg = getAwsConfig();
  if (!cfg.agentCore.mcpAuthRequired) {
    return true;
  }

  const authHeader = request.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    await reply.status(401).send({ error: 'missing_authorization_header' });
    return false;
  }

  const token = authHeader.slice(7).trim();
  if (cfg.agentCore.mcpAuthToken && safeEquals(token, cfg.agentCore.mcpAuthToken)) {
    return true;
  }

  try {
    await request.jwtVerify();
    return true;
  } catch {
    await reply.status(401).send({ error: 'invalid_mcp_token' });
    return false;
  }
}

export function createMcpServer(): Server {
  const server = new Server(
    { name: 'agent-commerce-gateway', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'search_products',
        description: 'Search for products by query, category, or price range.',
        inputSchema: {
          type: 'object',
          properties: {
            merchantId: { type: 'string', description: 'The merchant to search within' },
            query: { type: 'string', description: 'Search term for product title/description' },
            category: { type: 'string' },
            maxPrice: { type: 'number' },
          },
          required: ['merchantId'],
        },
      },
      {
        name: 'get_product_details',
        description: 'Get full details for a product including variants, inventory, and pricing.',
        inputSchema: {
          type: 'object',
          properties: {
            merchantId: { type: 'string' },
            productId: { type: 'string' },
          },
          required: ['merchantId', 'productId'],
        },
      },
      {
        name: 'create_cart',
        description: 'Create a new shopping cart for this session.',
        inputSchema: {
          type: 'object',
          properties: { merchantId: { type: 'string' } },
          required: ['merchantId'],
        },
      },
      {
        name: 'add_to_cart',
        description: 'Add a product to the cart. Returns the updated cart with a state_hash for checkout.',
        inputSchema: {
          type: 'object',
          properties: {
            cartId: { type: 'string' },
            productId: { type: 'string' },
            variantId: { type: 'string' },
            quantity: { type: 'number', default: 1 },
          },
          required: ['cartId', 'productId'],
        },
      },
      {
        name: 'initiate_checkout',
        description: 'Initiate checkout for a cart. Requires the state_hash from the last cart operation. Returns a checkout token and enforces the Money-Action Gate.',
        inputSchema: {
          type: 'object',
          properties: {
            cartId: { type: 'string' },
            stateHash: { type: 'string', description: 'The state_hash from the last add_to_cart response' },
            idempotencyKey: { type: 'string', description: 'Unique key to prevent duplicate checkouts' },
          },
          required: ['cartId', 'stateHash'],
        },
      },
      {
        name: 'get_transaction_status',
        description: 'Get the status of a payment transaction including its full audit trail.',
        inputSchema: {
          type: 'object',
          properties: { transactionId: { type: 'string' } },
          required: ['transactionId'],
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArgs } = request.params;
    const args = (rawArgs ?? {}) as Record<string, unknown>;
    const correlationId = uuidv4();
    const started = Date.now();

    try {
      let result: unknown;
      switch (name) {
        case 'search_products': {
          const merchantId = String(args['merchantId'] ?? '');
          if (!merchantId) throw new Error('merchantId is required.');
          result = await getProducts(merchantId, {
            ...(typeof args['query'] === 'string' ? { search: args['query'] } : {}),
            ...(typeof args['category'] === 'string' ? { category: args['category'] } : {}),
            ...(typeof args['maxPrice'] === 'number' ? { maxPrice: args['maxPrice'] } : {}),
          });
          break;
        }

        case 'get_product_details': {
          const merchantId = String(args['merchantId'] ?? '');
          const productId = String(args['productId'] ?? '');
          if (!merchantId || !productId) throw new Error('merchantId and productId are required.');
          result = await getProduct(merchantId, productId);
          break;
        }

        case 'create_cart': {
          const merchantId = String(args['merchantId'] ?? '');
          if (!merchantId) throw new Error('merchantId is required.');
          const agentSessionId = uuidv4();
          const cart = await commerceCreateCart(merchantId, agentSessionId);
          result = { ...cart, agentSessionId };
          break;
        }

        case 'add_to_cart': {
          const cartId = String(args['cartId'] ?? '');
          const productId = String(args['productId'] ?? '');
          if (!cartId || !productId) throw new Error('cartId and productId are required.');
          const variantId = typeof args['variantId'] === 'string' ? args['variantId'] : undefined;
          const quantity = typeof args['quantity'] === 'number' && args['quantity'] > 0 ? Math.floor(args['quantity']) : 1;
          result = await commerceAddItem(cartId, productId, variantId, quantity);
          break;
        }

        case 'initiate_checkout': {
          const cartId = String(args['cartId'] ?? '');
          const stateHash = String(args['stateHash'] ?? '');
          if (!cartId || !stateHash) throw new Error('cartId and stateHash are required.');
          const idempotencyKey = typeof args['idempotencyKey'] === 'string' ? args['idempotencyKey'] : uuidv4();
          const agentSessionId = uuidv4();
          result = await commerceInitiateCheckout(cartId, stateHash, idempotencyKey, agentSessionId);
          break;
        }

        case 'get_transaction_status': {
          const transactionId = String(args['transactionId'] ?? '');
          if (!transactionId) throw new Error('transactionId is required.');
          result = await commerceGetTransactionStatus(transactionId);
          break;
        }

        default:
          return { content: [{ type: 'text', text: `Unknown tool: ${name}` }], isError: true };
      }

      logStructured('INFO', {
        service: 'acg-mcp-server',
        eventType: `MCP_TOOL_${name.toUpperCase()}`,
        correlationId,
        executionDuration: Date.now() - started,
        outcome: 'success',
        message: `MCP tool "${name}" executed`,
      });

      return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
    } catch (error: unknown) {
      logStructured('WARN', {
        service: 'acg-mcp-server',
        eventType: `MCP_TOOL_${name.toUpperCase()}`,
        correlationId,
        executionDuration: Date.now() - started,
        outcome: error instanceof GateRejectionError ? 'rejected' : 'failure',
        message: error instanceof Error ? error.message : 'MCP tool error',
      });

      if (error instanceof GateRejectionError) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              error: 'gate_rejected',
              rule: error.rule,
              decision: error.decision,
              message: error.message,
            }, null, 2),
          }],
          isError: true,
        };
      }
      if (error instanceof CartStateError) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              error: 'cart_state_changed',
              message: error.message,
            }, null, 2),
          }],
          isError: true,
        };
      }
      if (error instanceof InventoryLockError) {
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              error: 'inventory_locked',
              variantId: error.variantId,
              message: error.message,
            }, null, 2),
          }],
          isError: true,
        };
      }
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            error: 'commerce_error',
            message: error instanceof Error ? error.message : 'An unexpected error occurred.',
          }, null, 2),
        }],
        isError: true,
      };
    }
  });

  return server;
}

export function registerMcpServer(app: FastifyInstance) {
  // Streamable HTTP MCP transport (compatible with Amazon Bedrock AgentCore Gateway remote MCP targets)
  app.all('/mcp', async (request: FastifyRequest, reply: FastifyReply) => {
    const authorized = await authorizeMcpRequest(request, reply);
    if (!authorized) return;

    const sessionIdHeader = request.headers['mcp-session-id'];
    const existingSessionId = typeof sessionIdHeader === 'string' ? sessionIdHeader : undefined;

    if (request.method === 'DELETE' && existingSessionId) {
      const transport = httpTransports.get(existingSessionId);
      if (transport) {
        await transport.close();
        httpTransports.delete(existingSessionId);
      }
      return reply.status(200).send({ closed: true });
    }

    let transport = existingSessionId ? httpTransports.get(existingSessionId) : undefined;
    if (!transport) {
      const newSessionId = existingSessionId ?? uuidv4();
      const mcpServer = createMcpServer();
      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => newSessionId,
      });
      transport.onclose = () => {
        httpTransports.delete(newSessionId);
      };
      httpTransports.set(newSessionId, transport);
      await mcpServer.connect(transport as unknown as Parameters<Server['connect']>[0]);
    }

    reply.hijack();
    await transport.handleRequest(request.raw, reply.raw, request.body);
  });

  // Legacy SSE transport preserved for backward compatibility (session-isolated server per client)
  app.get('/mcp/sse', async (request: FastifyRequest, reply: FastifyReply) => {
    const authorized = await authorizeMcpRequest(request, reply);
    if (!authorized) return;

    const sessionId = uuidv4();
    const mcpServer = createMcpServer();
    const transport = new SSEServerTransport(`/mcp/message?sessionId=${sessionId}`, reply.raw);
    sseTransports.set(sessionId, transport);
    request.raw.on('close', () => {
      sseTransports.delete(sessionId);
      void mcpServer.close();
    });
    await mcpServer.connect(transport);
  });

  app.post('/mcp/message', async (request: FastifyRequest, reply: FastifyReply) => {
    const authorized = await authorizeMcpRequest(request, reply);
    if (!authorized) return;

    const query = request.query as { sessionId?: string };
    const transport = query.sessionId
      ? sseTransports.get(query.sessionId)
      : sseTransports.values().next().value;

    if (!transport) {
      return reply.status(404).send('No active SSE connection for session');
    }
    await transport.handlePostMessage(request.raw, reply.raw);
  });
}
