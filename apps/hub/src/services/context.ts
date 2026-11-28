import type { PoolEvent } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import type { Bus } from '../realtime/bus.ts';
import { agentsRepository } from '../repo/agents.ts';
import { channelsRepository } from '../repo/channels.ts';
import { type EventInput, eventsRepository } from '../repo/events.ts';
import { messagesRepository } from '../repo/messages.ts';
import { schedulesRepository } from '../repo/schedules.ts';
import { tasksRepository } from '../repo/tasks.ts';

export function createContext(db: Database.Database, bus: Bus, now: () => number, newId: () => string) {
  const events = eventsRepository(db);
  let pending: PoolEvent[] | undefined;
  return {
    db,
    bus,
    now,
    newId,
    events,
    agents: agentsRepository(db),
    channels: channelsRepository(db),
    messages: messagesRepository(db),
    tasks: tasksRepository(db),
    schedules: schedulesRepository(db),
    emit(input: EventInput) {
      if (!pending) throw new Error('Events must be written inside a change');
      const event = events.insert(input);
      pending.push(event);
    },
    change<T>(work: () => T): T {
      if (pending) return work();
      const committed: PoolEvent[] = [];
      pending = committed;
      let result: T;
      try {
        result = db.transaction(work)();
      } finally {
        pending = undefined;
      }
      for (const event of committed) bus.publish(event);
      return result;
    },
  };
}
export type Context = ReturnType<typeof createContext>;
