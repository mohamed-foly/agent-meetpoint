import type { PoolEvent } from '@agent-meetpoint/protocol';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import type { Auth } from '../http/auth.ts';
import type { Context } from '../services/context.ts';
import { observerEvent } from './observer-event.ts';

const querySchema = z.strictObject({ token: z.string().optional(), since: z.coerce.number().int().nonnegative().optional() });
export function sseRoutes(app: FastifyInstance, ctx: Context, auth: Auth) {
  const clients = new Set<FastifyReply>();
  app.addHook('preClose', async () => {
    for (const reply of clients) reply.raw.end();
  });
  app.get('/api/observe/stream', (request, reply) => {
    auth.observer(request);
    const query = querySchema.parse(request.query);
    const header = request.headers['last-event-id'];
    const since = header === undefined ? query.since : z.coerce.number().int().nonnegative().parse(header);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    reply.raw.write(': connected\n\n');
    clients.add(reply);
    const write = (event: PoolEvent) => {
      if (!reply.raw.destroyed && observerEvent(event))
        reply.raw.write(`event: ${event.type}\nid: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`);
    };
    // Synchronous replay and subscription cannot interleave with a state change.
    if (since !== undefined) for (const event of ctx.events.since(since)) write(event);
    const unsubscribe = ctx.bus.subscribe(write);
    const heartbeat = setInterval(() => reply.raw.write(': heartbeat\n\n'), 15_000);
    reply.raw.once('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      clients.delete(reply);
    });
  });
}
