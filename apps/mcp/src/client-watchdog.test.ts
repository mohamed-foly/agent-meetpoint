import { afterEach, expect, it, vi } from 'vitest';
import { createClientWatchdog } from './client-watchdog.ts';

afterEach(() => vi.useRealTimers());

it('keeps an idle responding client alive and stops all probes on shutdown', async () => {
  vi.useFakeTimers();
  const ping = vi.fn(async () => {});
  const onLost = vi.fn();
  const watchdog = createClientWatchdog({ intervalMs: 1000, ping, onLost });
  watchdog.start();
  watchdog.start();
  expect(vi.getTimerCount()).toBe(1);
  await vi.advanceTimersByTimeAsync(5000);
  expect(ping).toHaveBeenCalledTimes(5);
  expect(onLost).not.toHaveBeenCalled();
  watchdog.close();
  await vi.advanceTimersByTimeAsync(5000);
  expect(ping).toHaveBeenCalledTimes(5);
  expect(vi.getTimerCount()).toBe(0);
});

it('deactivates an orphan once on ping failure and aborts a probe on ordinary close', async () => {
  vi.useFakeTimers();
  const onLost = vi.fn();
  const watchdog = createClientWatchdog({
    intervalMs: 1000,
    ping: async () => {
      throw new Error('no client');
    },
    onLost,
  });
  watchdog.start();
  await vi.advanceTimersByTimeAsync(1000);
  expect(onLost).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5000);
  expect(onLost).toHaveBeenCalledOnce();
  const otherLost = vi.fn();
  let pendingSignal: AbortSignal | undefined;
  const other = createClientWatchdog({
    intervalMs: 1000,
    ping: (signal) => {
      pendingSignal = signal;
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }),
      );
    },
    onLost: otherLost,
  });
  other.start();
  await vi.advanceTimersByTimeAsync(1000);
  other.close();
  await Promise.resolve();
  expect(pendingSignal?.aborted).toBe(true);
  expect(otherLost).not.toHaveBeenCalled();
});
