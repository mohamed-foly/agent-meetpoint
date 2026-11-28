import { inboxQuerySchema, inboxResponseSchema, LIMITS } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { messageLine, oneLine, partsText } from '../format.ts';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';
export function registerInbox(server: McpServer, session: PoolSession): void {
  const inputSchema = z.strictObject({
    wait: z.number().int().optional().describe('Wait seconds, capped at 50'),
    limit: z.number().int().min(1).max(LIMITS.inboxMax).optional(),
    includeDelivered: z.boolean().optional(),
    peek: z.boolean().optional(),
  });
  server.registerTool(
    'pool_inbox',
    {
      description: 'Read new deliveries, or peek counts without consuming. includeDelivered recovers pushed unread messages.',
      inputSchema,
    },
    (args) =>
      answer(async () => {
        const input = inputSchema.parse(args);
        const query = inboxQuerySchema.parse({ ...input, wait: Math.max(0, Math.min(LIMITS.waitMaxSeconds, input.wait ?? 0)) });
        await session.ensureJoined();
        const params = new URLSearchParams({ wait: String(query.wait) });
        if (input.limit !== undefined) params.set('limit', String(query.limit));
        if (query.includeDelivered) params.set('includeDelivered', 'true');
        if (query.peek) params.set('peek', 'true');
        const result = await session.client.request(`/api/me/inbox?${params}`, inboxResponseSchema, { wait: query.wait });
        if (query.peek && !result.newCount) return `no new messages (latestSeq: ${result.latestSeq})`;
        if (query.peek)
          return lines(
            [
              ...result.channels.map(
                (channel) =>
                  `#${channel.channel}: ${channel.count} ${query.includeDelivered ? 'unread' : 'new'} (latest #${channel.latestSeq})`,
              ),
              ...(result.newest
                ? [
                    `newest #${result.newest.seq}: ${oneLine(partsText(result.newest.parts).split(/\r?\n/)[0] ?? '').slice(0, 160)}`,
                  ]
                : []),
              `latestSeq: ${result.latestSeq}`,
            ],
            'no new messages',
          );
        if (!result.messages.length) return `no new messages (latestSeq: ${result.latestSeq})`;
        return `${lines(
          result.messages.map((m) => messageLine(m)),
          'no new messages',
        )}\nlatestSeq: ${result.latestSeq}`;
      }, session),
  );
}
