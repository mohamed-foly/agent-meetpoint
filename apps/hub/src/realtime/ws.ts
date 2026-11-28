import {
  type Agent,
  isPushMessage,
  PROTOCOL_VERSION,
  type SessionIdentity,
  type WsServerFrame,
  wsClientFrameSchema,
} from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type Agents, matchesToken } from '../services/agents.ts';
import type { Context } from '../services/context.ts';
import type { Presence } from './presence.ts';
import { createSessionRegistry } from './sessions.ts';
import { visible } from './visibility.ts';

export function websocketRoutes(app: FastifyInstance, ctx: Context, agents: Agents, presence: Presence) {
  const sessions = createSessionRegistry();
  app.get(
    '/ws',
    {
      websocket: true,
      preValidation: async (request) => {
        const query = z.strictObject({ token: z.string().min(1) }).parse(request.query);
        agents.authenticate(query.token);
      },
    },
    (socket, request) => {
      const token = z.strictObject({ token: z.string() }).parse(request.query).token;
      let agent = agents.authenticate(token);
      let identity: SessionIdentity | undefined;
      let retired = false;
      const connectionId = ctx.newId();
      const send = (frame: WsServerFrame) => {
        if (socket.readyState === 1) socket.send(JSON.stringify(frame));
      };
      send({ type: 'hello', agent: agent.name, protocol: PROTOCOL_VERSION });
      const refresh = () => {
        let current: Agent;
        try {
          current = agents.get(agent.name);
          if (!matchesToken(token, ctx.agents.hash(current.name))) throw new Error('Credentials changed');
        } catch {
          send({ type: 'reauthenticate' });
          retire();
          socket.close(4003, 'Agent credentials changed; re-register');
          return false;
        }
        const old = agent;
        agent = current;
        if (old.name !== agent.name) {
          if (identity) sessions.release(old.name, identity, connectionId);
          presence.move(old.name, agent.name, connectionId, identity);
          if (identity && !sessions.claim(agent.name, identity, connectionId, supersede)) return false;
        }
        if (old.name !== agent.name || JSON.stringify(old.aliases) !== JSON.stringify(agent.aliases))
          send({ type: 'identity', agent: agents.get(agent.name) });
        return true;
      };
      const unsubscribe = ctx.bus.subscribe((event) => {
        if (retired || !refresh()) return;
        if (event.type === 'agent.joined' && event.payload.id === agent.id)
          send({ type: 'identity', agent: agents.get(agent.name) });
        if (!visible(ctx, agent.name, event)) return;
        if (event.type === 'message.created' && !ctx.channels.has(event.payload.contextId, agent.name)) return;
        if (event.type === 'message.created' && !isPushMessage(event.payload, agent)) return;
        send({ type: 'event', event });
        if (
          event.type === 'message.created' &&
          isPushMessage(event.payload, agent) &&
          ctx.channels.has(event.payload.contextId, agent.name)
        )
          send({ type: 'wake' });
      });
      let missed = 0;
      const timer = setInterval(() => {
        if (missed >= 2) {
          socket.terminate();
          return;
        }
        missed++;
        socket.ping();
      }, 20_000);
      function retire() {
        if (retired) return;
        retired = true;
        clearInterval(timer);
        unsubscribe();
        if (identity) sessions.release(agent.name, identity, connectionId);
        presence.close(agent.name, connectionId);
      }
      const supersede = () => {
        if (retired) return;
        retire();
        send({ type: 'superseded' });
        socket.close(4001, 'Client session superseded');
      };
      socket.on('pong', () => {
        missed = 0;
        if (!retired) presence.heartbeat(agent.name);
      });
      socket.on('message', (data) => {
        if (retired || !refresh()) return;
        try {
          const frame = wsClientFrameSchema.parse(JSON.parse(data.toString()));
          if (frame.type === 'activity') presence.activity(agent.name, frame.text);
          else {
            if (identity) sessions.release(agent.name, identity, connectionId);
            identity = frame.session;
            if (!sessions.claim(agent.name, identity, connectionId, supersede)) return;
            if (presence.session(agent.name, connectionId, identity) > 1)
              app.log.warn({ agent: agent.name }, 'Multiple live sessions share this agent name and inbox');
            send({ type: 'session.accepted', agent: agents.get(agent.name) });
          }
        } catch {
          socket.close(1008, 'Invalid activity frame');
        }
      });
      socket.on('error', () => {
        socket.terminate();
      });
      socket.once('close', () => {
        retire();
      });
      presence.open(agent.name);
    },
  );
}
