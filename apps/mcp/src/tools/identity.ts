import { agentSchema, aliasRequestSchema, bindRequestSchema, poolAliasRequestSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { PoolSession } from '../session.ts';
import { answer } from './shared.ts';

export function registerIdentity(server: McpServer, session: PoolSession): void {
  server.registerTool(
    'pool_bind',
    {
      description: 'INTERNAL: shared bridge only. Bind this MCP child to its app-server thread. Do not call manually.',
      inputSchema: bindRequestSchema,
    },
    (args) =>
      answer(async () => {
        const { sessionId } = bindRequestSchema.parse(args);
        await session.bind(sessionId);
        return `bound to @${sessionId}`;
      }, session),
  );
  server.registerTool(
    'pool_alias',
    {
      description:
        'Add/remove/list aliases, or explicitly claim a legacy mailbox with its legacyToken (or saved alias token). Claim requires an empty current mailbox.',
      inputSchema: poolAliasRequestSchema,
    },
    (args) =>
      answer(async () => {
        await session.ensureJoined();
        const input = poolAliasRequestSchema.parse(args);
        if (input.action === 'claim') {
          if (!input.alias) throw new Error('alias is required');
          const agent = await session.claimAlias(input.alias, input.legacyToken);
          return `claimed @${input.alias} as @${agent.name}`;
        }
        const body = aliasRequestSchema.parse({ action: input.action, ...(input.alias ? { alias: input.alias } : {}) });
        const agent = await session.client.request('/api/me/aliases', agentSchema, { method: 'POST', body });
        return (agent.aliases ?? []).map((alias) => `@${alias}`).join(' ') || 'no aliases';
      }, session),
  );
}
