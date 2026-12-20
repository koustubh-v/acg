# Amazon Bedrock AgentCore Gateway & Remote MCP Setup

> **Status:** Implemented remote Streamable HTTP transport (`/mcp`) and session-isolated SSE transport (`/mcp/sse`, `/mcp/message`) with optional Bearer JWT/token authentication in `src/mcp/server.ts`, plus preserved local stdio entrypoint (`src/mcp/stdio.ts`). **Actual AgentCore Gateway provisioning is pending AWS account access/regional availability.**

## Existing MCP Capabilities

| Tool | Purpose | Auth / Guard |
|---|---|---|
| `search_products` | Search active merchant catalog in Canonical IR | `MCP_AUTH_REQUIRED` |
| `get_product_details` | Fetch product, variants, and inventory | `MCP_AUTH_REQUIRED` |
| `create_cart` | Create isolated shopping cart | `MCP_AUTH_REQUIRED` |
| `add_to_cart` | Reserve item and return updated `stateHash` | `MCP_AUTH_REQUIRED` |
| `initiate_checkout` | Create order and enforce Money-Action Gate | `MCP_AUTH_REQUIRED` + Gate |
| `get_transaction_status` | Read transaction status & hash-chained audit trail | `MCP_AUTH_REQUIRED` |

## AgentCore Gateway Configuration Checklist

1. **Required AWS Permissions**: `bedrock-agentcore:*` (or scoped gateway/target actions) in a supported Bedrock AgentCore region.
2. **Backend MCP Endpoint**: Ensure ACG is deployed over HTTPS with:
   ```env
   MCP_AUTH_REQUIRED=true
   MCP_AUTH_TOKEN=<strong-random-token>
   # Or issue short-lived OAuth JWTs via POST /acp/oauth/token
   ```
3. **Create AgentCore Gateway Target**:
   - Target type: **Remote MCP server**
   - Endpoint URL: `https://<your-domain>/mcp` (Streamable HTTP)
   - Outbound auth: Bearer token credential provider (stored in Secrets Manager / AgentCore Identity)
4. **Inbound Authorization**: Configure OAuth / IAM authorization on the AgentCore Gateway so anonymous callers cannot invoke mutating commerce tools.
5. **Target Synchronization**: Trigger target sync in AgentCore so it discovers the 6 ACG MCP tools (`search_products` through `get_transaction_status`).
6. **Verify Demonstration**:
   - Call `search_products` and `get_product_details` via the authorized gateway client.
   - Create a cart and add items.
   - Attempt a checkout exceeding the merchant's `perTransactionCapINR` → verify `gate_rejected`.
   - Complete an authorized checkout and inspect `/admin/aws-status`.

## Troubleshooting

- `401 missing_authorization_header` / `invalid_mcp_token`: Confirm outbound Bearer auth header matches `MCP_AUTH_TOKEN` or a valid `/acp/oauth/token` JWT.
- `404 No active SSE connection`: Legacy SSE clients must pass `?sessionId=<id>` on `POST /mcp/message`. Prefer Streamable HTTP at `POST /mcp`.
