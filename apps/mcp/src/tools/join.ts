import { agentKindSchema, agentSchema, agentSkillSchema, wakeRequestSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PoolSession } from '../session.ts';
import { answer } from './shared.ts';

export function registerJoin(server: McpServer, session: PoolSession): void {
  const inputSchema = z.strictObject({
    name: z.string().optional().describe('Ignored for Codex; identity comes from thread binding. Use pool_alias for aliases.'),
    kind: agentKindSchema.optional(),
    description: z.string().max(1000).optional(),
    skills: z.array(agentSkillSchema).max(50).optional(),
    wake: wakeRequestSchema.optional(),
  });
  server.registerTool(
    'pool_join',
    {
      description:
        'Join the pool. Codex name is optional and ignored: identity comes from thread binding. Use pool_alias for aliases.',
      inputSchema,
    },
    (args) =>
      answer(async () => {
        await session.assertBound();
        const input = inputSchema.parse(args);
        const name = session.codex ? session.address : (input.name ?? session.config.name);
        if (!name) {
          await session.ensureJoined();
          return 'joined with session identity';
        }
        await session.join({
          name,
          kind: input.kind ?? session.kind,
          card: { description: input.description ?? session.config.description, version: '0.0.0', skills: input.skills ?? [] },
          ...(input.wake ? { wake: input.wake } : {}),
        });
        const agents = await session.client.request('/api/agents', z.array(agentSchema));
        return `joined as @${name} (${agents.filter((a) => a.presence === 'online').length} online)`;
      }, session),
  );
}
