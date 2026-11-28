import { randomUUID } from 'node:crypto';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyRequest } from 'fastify';
import { type Config, parseConfig } from './config.ts';
import { openDatabase } from './db/open.ts';
import { agentRoutes } from './http/agents.ts';
import { createAuth } from './http/auth.ts';
import { cardRoutes } from './http/card.ts';
import { channelRoutes } from './http/channels.ts';
import { installErrors } from './http/errors.ts';
import { healthRoutes } from './http/health.ts';
import { inboxRoutes } from './http/inbox.ts';
import { messageRoutes } from './http/messages.ts';
import { observeRoutes } from './http/observe.ts';
import { scheduleRoutes } from './http/schedules.ts';
import { taskRoutes } from './http/tasks.ts';
import { createBus } from './realtime/bus.ts';
import { createPresence } from './realtime/presence.ts';
import { sseRoutes } from './realtime/sse.ts';
import { createWaiters } from './realtime/waiters.ts';
import { websocketRoutes } from './realtime/ws.ts';
import { createAgents } from './services/agents.ts';
import { createChannels } from './services/channels.ts';
import { createContext } from './services/context.ts';
import { createInbox } from './services/inbox.ts';
import { createMessages } from './services/messages.ts';
import { createScheduler } from './services/scheduler.ts';
import { createSchedules } from './services/schedules.ts';
import { createTasks } from './services/tasks.ts';
import { createWakeDispatcher, type resumeTarget } from './services/wake.ts';
import { serveStatic } from './static.ts';

export async function buildServer(
  options: { config?: Config; now?: () => number; newId?: () => string; resume?: typeof resumeTarget } = {},
) {
  const config = parseConfig(options.config ?? process.env);
  const now = options.now ?? Date.now;
  const app = Fastify({
    logger: {
      serializers: {
        req(request: FastifyRequest) {
          return {
            method: request.method,
            url: request.url.split('?', 1)[0] ?? '',
            hostname: request.hostname,
          };
        },
      },
    },
    bodyLimit: 1024 * 1024,
  });
  installErrors(app);
  const db = openDatabase(config.AGENTS_POOL_DB);
  const bus = createBus();
  const ctx = createContext(db, bus, now, options.newId ?? randomUUID);
  const presence = createPresence(ctx);
  const waiters = createWaiters(ctx, bus);
  const agents = createAgents(ctx, presence, config.AGENTS_POOL_RETENTION_DAYS);
  const channels = createChannels(ctx);
  const messages = createMessages(ctx, channels, config.AGENTS_POOL_MESSAGE_BYTES);
  const tasks = createTasks(ctx, channels, messages);
  const schedules = createSchedules(ctx, channels, messages, config);
  const scheduler = createScheduler(ctx, schedules, (text) => app.log.warn(text));
  const wake = createWakeDispatcher(ctx, presence, (text) => app.log.warn(text), options.resume);
  const auth = createAuth(agents, config);
  app.addHook('onRequest', async (request, reply) => {
    auth.localBoundary(request);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
  });
  app.addHook('onClose', async () => {
    presence.shutdown();
    scheduler.close();
    wake.close();
    waiters.close();
    bus.clear();
    db.close();
  });
  try {
    await app.register(websocket, {
      preClose(done) {
        for (const socket of app.websocketServer.clients) socket.terminate();
        app.websocketServer.close(done);
      },
    });
    healthRoutes(app, now());
    cardRoutes(app);
    agentRoutes(app, auth, agents, presence, ctx);
    channelRoutes(app, auth, channels, messages);
    messageRoutes(app, auth, messages);
    inboxRoutes(app, auth, createInbox(ctx, waiters));
    taskRoutes(app, auth, tasks);
    scheduleRoutes(app, auth, schedules, agents);
    observeRoutes(app, auth, ctx, agents);
    websocketRoutes(app, ctx, agents, presence);
    sseRoutes(app, ctx, auth);
    await serveStatic(app, config.AGENTS_POOL_WEB_DIST, auth);
    await app.ready();
    scheduler.start();
    return app;
  } catch (error) {
    await app.close();
    throw error;
  }
}
