import { messageSchema, sendMessageRequestSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PoolSession } from '../session.ts';
import { answer } from './shared.ts';
export function registerSend(server: McpServer, session: PoolSession): void {
  const inputSchema = sendMessageRequestSchema
    .omit({ parts: true, metadata: true })
    .extend({ text: z.string().min(1), data: z.unknown().optional() });
  server.registerTool('pool_send', { description: 'Send text to @agent or #channel.', inputSchema }, (args) =>
    answer(async () => {
      const { text, data, ...rest } = inputSchema.parse(args);
      const body = sendMessageRequestSchema.parse({ ...rest, parts: [{ text }, ...(data === undefined ? [] : [{ data }])] });
      await session.ensureJoined();
      const message = await session.client.request('/api/messages', messageSchema, { method: 'POST', body });
      return `sent #${message.seq} to #${message.channel}`;
    }, session),
  );
}
