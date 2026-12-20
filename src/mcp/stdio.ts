import 'dotenv/config';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { prisma } from '../db/client.js';
import { connectRedis, disconnectRedis } from '../cache/client.js';
import { createMcpServer } from './server.js';

/**
 * Local stdio MCP transport entrypoint (preserved alongside remote HTTP /mcp for AgentCore Gateway).
 */
async function main() {
  await connectRedis();
  await prisma.$connect();

  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const shutdown = async () => {
    await server.close();
    await disconnectRedis();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  console.error('MCP stdio startup error:', err);
  process.exit(1);
});
