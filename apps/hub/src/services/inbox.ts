import { type inboxResponseSchema, isIncomingMessage, type Message } from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import { AppError } from '../http/errors.ts';
import type { Waiters } from '../realtime/waiters.ts';
import type { Context } from './context.ts';

export function createInbox(ctx: Context, waiters: Waiters) {
  function take(agent: string, limit: number, includeDelivered: boolean, peek: boolean): z.infer<typeof inboxResponseSchema> {
    return ctx.change(() => {
      if (peek) return { messages: [], more: false, ...ctx.messages.summary(agent, includeDelivered) };
      const unread = includeDelivered ? ctx.messages.unread(agent, limit + 1) : ctx.messages.undelivered(agent, limit + 1);
      const messages = unread.slice(0, limit);
      const affected = ctx.messages.readAffected(agent, messages);
      ctx.messages.advance(agent, messages);
      if (messages.length)
        ctx.emit({
          type: 'message.delivery',
          at: ctx.now(),
          payload: { deliveries: ctx.messages.deliveries(affected).filter((d) => d.agent === agent) },
        });
      return { messages, more: unread.length > limit, ...ctx.messages.summary(agent, includeDelivered) };
    });
  }
  return {
    deliver(agent: string, seqs: number[]) {
      return ctx.change(() => {
        const messages: Message[] = [...new Set(seqs)].map((seq) => {
          const message = ctx.messages.get(seq);
          if (!message || !ctx.channels.has(message.contextId, agent) || !isIncomingMessage(message, agent))
            throw new AppError('NOT_FOUND', 'Incoming member message not found');
          return message;
        });
        ctx.messages.deliver(agent, messages);
        const deliveries = ctx.messages.deliveries(messages).filter((d) => d.agent === agent);
        ctx.emit({ type: 'message.delivery', at: ctx.now(), payload: { deliveries } });
        return { deliveries };
      });
    },
    async read(agent: string, limit: number, wait: number, signal: AbortSignal, includeDelivered = false, peek = false) {
      let response = take(agent, limit, includeDelivered, peek);
      if (response.messages.length || response.newCount || !wait || signal.aborted) return response;
      const deadline = Date.now() + wait * 1000;
      while (!signal.aborted && Date.now() < deadline) {
        await waiters.wait(agent, deadline - Date.now(), signal);
        if (signal.aborted) return response;
        response = take(agent, limit, includeDelivered, peek);
        if (response.messages.length || response.newCount) return response;
      }
      return response;
    },
  };
}
