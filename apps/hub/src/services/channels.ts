import { type Channel, type createChannelRequestSchema, directChannelName } from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import { AppError } from '../http/errors.ts';
import type { Context } from './context.ts';

export function createChannels(ctx: Context) {
  function get(name: string): Channel {
    const channel = ctx.channels.get(name);
    if (!channel) throw new AppError('NOT_FOUND', 'Channel not found');
    return channel;
  }
  function readable(name: string, agent: string): Channel {
    const channel = get(name);
    if (channel.visibility !== 'public' && !ctx.channels.has(channel.id, agent))
      throw new AppError('FORBIDDEN', 'Channel is private');
    return channel;
  }
  function ensureAgent(name: string) {
    if (!ctx.agents.get(name)) throw new AppError('NOT_FOUND', 'Agent not found');
  }
  function add(channel: Channel, agent: string, change: 'joined' | 'invited', role: 'owner' | 'member' = 'member') {
    ensureAgent(agent);
    if (ctx.channels.has(channel.id, agent)) return;
    ctx.channels.add(channel.id, agent, role);
    ctx.emit({ type: 'channel.member', at: ctx.now(), payload: { channel: channel.name, agent, change } });
  }
  function insert(
    name: string,
    visibility: Channel['visibility'],
    creator: string,
    topic: string | null,
    members: string[],
  ): Channel {
    for (const member of members) ensureAgent(member);
    const channel: Channel = { id: ctx.newId(), name, visibility, topic, createdBy: creator, createdAt: ctx.now(), members: [] };
    ctx.channels.insert(channel);
    ctx.emit({
      type: 'channel.created',
      at: ctx.now(),
      payload: {
        ...channel,
        members: [...new Set([creator, ...members])].map((agent) => ({ agent, role: agent === creator ? 'owner' : 'member' })),
      },
    });
    add(channel, creator, 'joined', 'owner');
    for (const member of members) add(channel, member, 'invited');
    return get(name);
  }
  return {
    get,
    readable,
    list: (agent: string) =>
      ctx.channels
        .all()
        .filter((c) => c.visibility === 'public' || ctx.channels.has(c.id, agent))
        .map((c): Channel => ({ ...c, unread: ctx.channels.unread(c.id, agent) })),
    create(agent: string, input: z.infer<typeof createChannelRequestSchema>): Channel {
      return ctx.change(() => {
        if (ctx.channels.get(input.name)) throw new AppError('CONFLICT', 'Channel name is taken');
        return insert(
          input.name,
          input.visibility,
          agent,
          input.topic ?? null,
          input.members?.map((name) => ctx.agents.get(name)?.name ?? name) ?? [],
        );
      });
    },
    direct(a: string, b: string): Channel {
      a = ctx.agents.get(a)?.name ?? a;
      b = ctx.agents.get(b)?.name ?? b;
      const name = directChannelName(a, b);
      const existing = ctx.channels.get(name);
      return existing ?? insert(name, 'direct', a, null, [b]);
    },
    join(agent: string, name: string): Channel {
      return ctx.change(() => {
        const channel = get(name);
        if (channel.visibility !== 'public') throw new AppError('FORBIDDEN', 'Only public channels can be joined');
        add(channel, agent, 'joined');
        return get(name);
      });
    },
    leave(agent: string, name: string): Channel {
      return ctx.change(() => {
        const channel = readable(name, agent);
        if (channel.visibility === 'direct') throw new AppError('FORBIDDEN', 'Direct channel membership is fixed');
        if (ctx.channels.has(channel.id, agent)) {
          ctx.channels.remove(channel.id, agent);
          ctx.emit({ type: 'channel.member', at: ctx.now(), payload: { channel: name, agent, change: 'left' } });
        }
        return get(name);
      });
    },
    invite(agent: string, name: string, target: string): Channel {
      return ctx.change(() => {
        const channel = readable(name, agent);
        if (channel.visibility !== 'private' || !ctx.channels.has(channel.id, agent))
          throw new AppError('FORBIDDEN', 'Only private channel members can invite');
        add(channel, ctx.agents.get(target)?.name ?? target, 'invited');
        return get(name);
      });
    },
  };
}
export type Channels = ReturnType<typeof createChannels>;
