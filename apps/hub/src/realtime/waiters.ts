import { isIncomingMessage } from '@agent-meetpoint/protocol';
import type { Context } from '../services/context.ts';
import type { Bus } from './bus.ts';

export function createWaiters(ctx: Context, bus: Bus) {
  const pending = new Map<string, Set<() => void>>();
  const unsubscribe = bus.subscribe((event) => {
    if (event.type !== 'message.created') return;
    for (const [agent, waiters] of pending) {
      if (isIncomingMessage(event.payload, agent) && ctx.channels.has(event.payload.contextId, agent)) {
        for (const wake of [...waiters]) wake();
      }
    }
  });
  return {
    get size() {
      return [...pending.values()].reduce((n, set) => n + set.size, 0);
    },
    wait(agent: string, milliseconds: number, signal: AbortSignal): Promise<void> {
      if (signal.aborted) return Promise.resolve();
      return new Promise((resolve) => {
        const group = pending.get(agent) ?? new Set<() => void>();
        pending.set(agent, group);
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          group.delete(done);
          if (group.size === 0) pending.delete(agent);
          resolve();
        };
        const timer = setTimeout(done, milliseconds);
        group.add(done);
        signal.addEventListener('abort', done, { once: true });
      });
    },
    close() {
      unsubscribe();
      for (const group of [...pending.values()]) for (const wake of [...group]) wake();
    },
  };
}
export type Waiters = ReturnType<typeof createWaiters>;
