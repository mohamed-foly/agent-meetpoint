import {
  type Channel,
  directChannelName,
  type historyQuerySchema,
  LIMITS,
  type Message,
  type sendMessageRequestSchema,
} from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import { AppError } from '../http/errors.ts';
import type { Channels } from './channels.ts';
import type { Context } from './context.ts';

export function createMessages(ctx: Context, channels: Channels, messageBytes: number = LIMITS.messageBytes) {
  const windows = new Map<string, number[]>();
  function checkSize(input: unknown) {
    if (Buffer.byteLength(JSON.stringify(input)) > messageBytes)
      throw new AppError('TOO_LARGE', `Message exceeds ${messageBytes} bytes`);
  }
  function rate(agent: string) {
    const time = ctx.now();
    const recent = (windows.get(agent) ?? []).filter((at) => at > time - LIMITS.windowSeconds * 1000);
    if (recent.length >= LIMITS.sendsPerWindow) throw new AppError('RATE_LIMITED', 'Too many messages');
    recent.push(time);
    windows.set(agent, recent);
  }
  function post(agent: string, channel: Channel, input: Omit<z.infer<typeof sendMessageRequestSchema>, 'to'>): Message {
    const sender = ctx.agents.get(agent);
    if (!sender) throw new AppError('NOT_FOUND', 'Agent not found');
    if (input.taskId) {
      const task = ctx.tasks.get(input.taskId);
      if (!task || task.contextId !== channel.id || (task.requester !== agent && task.assignee !== agent))
        throw new AppError('FORBIDDEN', 'Task does not belong to this conversation');
    }
    if (input.replyTo !== undefined && ctx.messages.get(input.replyTo)?.contextId !== channel.id)
      throw new AppError('VALIDATION', 'Reply must reference this channel');
    const message: Message = ctx.messages.insert({
      messageId: ctx.newId(),
      contextId: channel.id,
      taskId: input.taskId ?? null,
      role: sender.kind === 'human' ? 'ROLE_USER' : 'ROLE_AGENT',
      parts: input.parts,
      metadata: input.metadata ?? null,
      channel: channel.name,
      from: agent,
      replyTo: input.replyTo ?? null,
      createdAt: ctx.now(),
    });
    ctx.emit({ type: 'message.created', at: ctx.now(), payload: message });
    return message;
  }
  function validate(agent: string, input: z.infer<typeof sendMessageRequestSchema>): string {
    checkSize(input);
    if (!ctx.agents.get(agent)) throw new AppError('NOT_FOUND', 'Agent not found');
    let channel: Channel | undefined;
    let to = input.to;
    if (input.to.startsWith('@')) {
      const target = ctx.agents.get(input.to.slice(1));
      if (!target) throw new AppError('NOT_FOUND', 'Agent not found');
      to = `@${target.name}`;
      channel = ctx.channels.get(directChannelName(agent, target.name));
    } else channel = channels.readable(input.to.slice(1), agent);
    if (input.taskId) {
      const task = ctx.tasks.get(input.taskId);
      if (!task || task.contextId !== channel?.id || (task.requester !== agent && task.assignee !== agent))
        throw new AppError('FORBIDDEN', 'Task does not belong to this conversation');
    }
    if (input.replyTo !== undefined && ctx.messages.get(input.replyTo)?.contextId !== channel?.id)
      throw new AppError('VALIDATION', 'Reply must reference this channel');
    return to;
  }
  return {
    checkSize,
    rate,
    post,
    validate,
    send(agent: string, input: z.infer<typeof sendMessageRequestSchema>): Message {
      validate(agent, input);
      return ctx.change(() => {
        const channel = input.to.startsWith('@')
          ? channels.direct(agent, input.to.slice(1))
          : channels.readable(input.to.slice(1), agent);
        if (!ctx.channels.has(channel.id, agent)) {
          if (channel.visibility !== 'public') throw new AppError('FORBIDDEN', 'Join the channel before sending');
          channels.join(agent, channel.name);
        }
        rate(agent);
        return post(agent, channel, input);
      });
    },
    get(agent: string, seq: number): Message {
      const message = ctx.messages.get(seq);
      const channel = message ? ctx.channels.byId(message.contextId) : undefined;
      if (!message || !channel || (channel.visibility !== 'public' && !ctx.channels.has(channel.id, agent)))
        throw new AppError('NOT_FOUND', 'Message not found');
      return message;
    },
    history(agent: string, name: string, query: z.infer<typeof historyQuerySchema>) {
      const id = channels.readable(name, agent).id;
      const page =
        query.after === undefined
          ? ctx.messages.history(id, query.before ?? Number.MAX_SAFE_INTEGER, query.limit + 1)
          : ctx.messages.since(id, query.after, query.limit + 1);
      return {
        messages: query.after === undefined ? page.slice(-query.limit) : page.slice(0, query.limit),
        more: page.length > query.limit,
        latestSeq: ctx.messages.latestSeq(id),
      };
    },
  };
}
export type Messages = ReturnType<typeof createMessages>;
