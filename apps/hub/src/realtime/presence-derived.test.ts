import { expect, it } from 'vitest';
import { openDatabase } from '../db/open.ts';
import { createAgents } from '../services/agents.ts';
import { createChannels } from '../services/channels.ts';
import { createContext } from '../services/context.ts';
import { createMessages } from '../services/messages.ts';
import { createTasks } from '../services/tasks.ts';
import { createBus } from './bus.ts';
import { createPresence } from './presence.ts';

it('emits derived activity after the committed task/message batch without reordering event sequences', async () => {
  const db = openDatabase(':memory:');
  const bus = createBus();
  let id = 0;
  const ctx = createContext(
    db,
    bus,
    () => 1700000000000,
    () => `id-${++id}`,
  );
  const presence = createPresence(ctx);
  try {
    const agents = createAgents(ctx, presence);
    agents.register({ name: 'alice', kind: 'claude' });
    agents.register({ name: 'bob', kind: 'codex' });
    const channels = createChannels(ctx);
    const tasks = createTasks(ctx, channels, createMessages(ctx, channels));
    const seen: number[] = [];
    bus.subscribe((event) => {
      seen.push(event.seq);
    });
    tasks.create('alice', { to: '@bob', title: 'Implement it', parts: [{ text: 'brief' }] });
    await Promise.resolve();
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.length).toBeGreaterThan(3);
    expect(presence.decorate(agents.get('alice'))).toMatchObject({
      activity: 'Task SUBMITTED: Implement it',
      activitySource: 'task',
    });
  } finally {
    presence.shutdown();
    bus.clear();
    db.close();
  }
});
