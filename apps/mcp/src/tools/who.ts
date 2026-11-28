import { agentSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { agentLine } from '../format.ts';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';
export function registerWho(server: McpServer, session: PoolSession): void {
  server.registerTool('pool_who', { description: 'List agents and activity.', inputSchema: z.strictObject({}) }, () =>
    answer(async () => {
      await session.ensureJoined();
      return lines((await session.client.request('/api/agents', z.array(agentSchema))).map(agentLine), 'no agents');
    }, session),
  );
}
