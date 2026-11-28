import { historyQuerySchema, historyResponseSchema, LIMITS, messageSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { messageLine } from '../format.ts';
import { HubError } from '../hub-client.ts';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';
export function registerRead(server: McpServer, session: PoolSession): void {
  const inputSchema = z.strictObject({
    channel: z.string().min(1).optional(),
    seq: z.number().int().positive().optional(),
    before: z.number().int().positive().optional(),
    after: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(LIMITS.pageSize).optional(),
  });
  server.registerTool('pool_read', { description: 'Read channel history or one full message by seq.', inputSchema }, (args) =>
    answer(async () => {
      await session.assertBound();
      const input = inputSchema.parse(args);
      const query = historyQuerySchema.parse({ before: input.before, after: input.after, limit: input.limit });
      if (!input.channel && input.seq === undefined) throw new HubError('VALIDATION', 'provide channel or seq');
      await session.ensureJoined();
      if (input.seq !== undefined) {
        const message = await session.client.request(`/api/messages/${input.seq}`, messageSchema);
        const history = await session.client.request(
          `/api/channels/${encodeURIComponent(message.channel)}/messages?limit=1`,
          historyResponseSchema,
        );
        return `${messageLine(message, true)}\nlatestSeq: ${history.latestSeq}`;
      }
      if (!input.channel) throw new HubError('VALIDATION', 'provide channel or seq');
      const channel = input.channel.replace(/^#/, '');
      const params = new URLSearchParams({ limit: String(query.limit) });
      if (query.before !== undefined) params.set('before', String(query.before));
      if (query.after !== undefined) params.set('after', String(query.after));
      const messages = await session.client.request(
        `/api/channels/${encodeURIComponent(channel)}/messages?${params}`,
        historyResponseSchema,
      );
      if (!messages.messages.length) return `no messages (latestSeq: ${messages.latestSeq})`;
      return `${lines(
        messages.messages.map((m) => messageLine(m)),
        'no messages',
      )}\nlatestSeq: ${messages.latestSeq}${messages.more ? ' (more)' : ''}`;
    }, session),
  );
}
