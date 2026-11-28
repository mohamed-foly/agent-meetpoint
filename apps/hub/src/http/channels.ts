import { createChannelRequestSchema, historyQuerySchema, inviteRequestSchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Channels } from '../services/channels.ts';
import type { Messages } from '../services/messages.ts';
import type { Auth } from './auth.ts';

const params = z.strictObject({ name: z.string().min(1).max(100) });
export function channelRoutes(app: FastifyInstance, auth: Auth, channels: Channels, messages: Messages) {
  const name = (request: FastifyRequest) => params.parse(request.params).name;
  app.get('/api/channels', (request) => channels.list(auth.agent(request).name));
  app.post('/api/channels', (request) =>
    channels.create(auth.agent(request).name, createChannelRequestSchema.parse(request.body)),
  );
  app.post('/api/channels/:name/join', (request) => channels.join(auth.agent(request).name, name(request)));
  app.post('/api/channels/:name/leave', (request) => channels.leave(auth.agent(request).name, name(request)));
  app.post('/api/channels/:name/invite', (request) =>
    channels.invite(auth.agent(request).name, name(request), inviteRequestSchema.parse(request.body).agent),
  );
  app.get('/api/channels/:name/messages', (request) => {
    const agent = auth.agent(request);
    const query = historyQuerySchema.parse(request.query);
    return messages.history(agent.name, name(request), query);
  });
}
