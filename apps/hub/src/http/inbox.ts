import { deliveryRequestSchema, inboxQuerySchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import type { createInbox } from '../services/inbox.ts';
import type { Auth } from './auth.ts';

export function inboxRoutes(app: FastifyInstance, auth: Auth, inbox: ReturnType<typeof createInbox>) {
  app.post('/api/me/delivered', (request) =>
    inbox.deliver(auth.agent(request).name, deliveryRequestSchema.parse(request.body).seqs),
  );
  const pending = new Set<AbortController>();
  app.addHook('preClose', async () => {
    for (const controller of pending) controller.abort();
  });
  app.get('/api/me/inbox', async (request, reply) => {
    const agent = auth.agent(request);
    const query = inboxQuerySchema.parse(request.query);
    const controller = new AbortController();
    pending.add(controller);
    const abort = () => controller.abort();
    request.raw.on('aborted', abort);
    reply.raw.on('close', abort);
    try {
      return await inbox.read(agent.name, query.limit, query.wait, controller.signal, query.includeDelivered, query.peek);
    } finally {
      request.raw.off('aborted', abort);
      reply.raw.off('close', abort);
      pending.delete(controller);
    }
  });
}
