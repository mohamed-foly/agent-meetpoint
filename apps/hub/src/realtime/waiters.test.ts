import { expect, it } from 'vitest';
import { openDatabase } from '../db/open.ts';
import { createContext } from '../services/context.ts';
import { createBus } from './bus.ts';
import { createWaiters } from './waiters.ts';

it('removes aborted and timed-out waiters and releases all waiters at shutdown', async () => {
  const db = openDatabase(':memory:');
  const bus = createBus();
  const waiters = createWaiters(
    createContext(
      db,
      bus,
      () => 1,
      () => 'id',
    ),
    bus,
  );
  try {
    const controller = new AbortController();
    const aborted = waiters.wait('alice', 50_000, controller.signal);
    expect(waiters.size).toBe(1);
    controller.abort();
    await aborted;
    expect(waiters.size).toBe(0);
    await waiters.wait('alice', 1, new AbortController().signal);
    expect(waiters.size).toBe(0);
    const shutdown = waiters.wait('bob', 50_000, new AbortController().signal);
    waiters.close();
    await shutdown;
    expect(waiters.size).toBe(0);
  } finally {
    waiters.close();
    db.close();
  }
});
