import { messageSeqParamsSchema, sendMessageRequestSchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import type { Messages } from '../services/messages.ts';
import type { Auth } from './auth.ts';

export function messageRoutes(app: FastifyInstance, auth: Auth, messages: Messages) {
  app.get('/api/messages/:seq', (request) =>
    messages.get(auth.agent(request).name, messageSeqParamsSchema.parse(request.params).seq),
  );
  app.post('/api/messages', (request) => messages.send(auth.agent(request).name, sendMessageRequestSchema.parse(request.body)));
}
