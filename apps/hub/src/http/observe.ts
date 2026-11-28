import { isSelfDirectChannel, observerSnapshotQuerySchema, type Snapshot } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { observerEvent } from '../realtime/observer-event.ts';
import type { Agents } from '../services/agents.ts';
import type { Context } from '../services/context.ts';
import type { Auth } from './auth.ts';

export function observeRoutes(app: FastifyInstance, auth: Auth, ctx: Context, agents: Agents) {
  app.get('/api/observe/snapshot', (request) => {
    auth.observer(request);
    const query = observerSnapshotQuerySchema.parse(request.query);
    const directory = agents.all(query.archived);
    const events = ctx.events.recent(500);
    const messages = ctx.messages.recent(200);
    const snapshot: Snapshot = {
      agents: directory,
      agentCounts: agents.counts(),
      channels: ctx.channels.all().filter((channel) => !isSelfDirectChannel(channel.name)),
      tasks: ctx.tasks.all(),
      messages,
      deliveries: ctx.messages.deliveries(messages),
      events: events.filter(observerEvent),
      lastEventSeq: events.at(-1)?.seq ?? 0,
      schedules: ctx.schedules.allPending(),
    };
    return snapshot;
  });
}
