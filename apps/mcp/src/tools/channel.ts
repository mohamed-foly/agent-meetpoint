import { channelNameSchema, channelSchema, createChannelRequestSchema, inviteRequestSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { channelLine } from '../format.ts';
import { HubError } from '../hub-client.ts';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';
export function registerChannel(server: McpServer, session: PoolSession): void {
  const inputSchema = z.strictObject({
    action: z.enum(['create', 'join', 'leave', 'invite', 'list']),
    name: channelNameSchema.optional(),
    visibility: createChannelRequestSchema.shape.visibility.optional(),
    topic: createChannelRequestSchema.shape.topic,
    agent: inviteRequestSchema.shape.agent.optional(),
  });
  server.registerTool('pool_channel', { description: 'Create, join, leave, invite to, or list channels.', inputSchema }, (args) =>
    answer(async () => {
      const input = inputSchema.parse(args);
      await session.ensureJoined();
      if (input.action === 'list')
        return lines((await session.client.request('/api/channels', z.array(channelSchema))).map(channelLine), 'no channels');
      if (!input.name) throw new HubError('VALIDATION', 'name is required');
      if (input.action === 'create') {
        const body = createChannelRequestSchema.parse({
          name: input.name,
          visibility: input.visibility ?? 'public',
          ...(input.topic === undefined ? {} : { topic: input.topic }),
        });
        return channelLine(await session.client.request('/api/channels', channelSchema, { method: 'POST', body }));
      }
      const body = input.action === 'invite' ? inviteRequestSchema.parse({ agent: input.agent }) : undefined;
      await session.client.request(`/api/channels/${encodeURIComponent(input.name)}/${input.action}`, channelSchema, {
        method: 'POST',
        ...(body === undefined ? {} : { body }),
      });
      return `${input.action === 'join' ? 'joined' : input.action === 'leave' ? 'left' : `invited @${input.agent} to`} #${input.name}`;
    }, session),
  );
}
