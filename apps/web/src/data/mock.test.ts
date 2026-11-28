import { eventSchema, snapshotSchema } from '@agent-meetpoint/protocol';
import { describe, expect, it, vi } from 'vitest';
import { mockEvent, mockSnapshot, startMock } from './mock.ts';

describe('mock pool', () => {
  it('produces deterministic, contract-valid snapshots and events', () => {
    expect(mockSnapshot(1000)).toEqual(mockSnapshot(1000));
    expect(snapshotSchema.safeParse(mockSnapshot()).success).toBe(true);
    for (let step = 0; step < 30; step++) {
      expect(eventSchema.safeParse(mockEvent(step, 1000 + step)).success).toBe(true);
      expect(mockEvent(step, 1000)).toEqual(mockEvent(step, 1000));
    }
  });
  it('emits on a timer and disposes cleanly', () => {
    vi.useFakeTimers();
    try {
      const snapshot = vi.fn();
      const event = vi.fn();
      const stop = startMock(snapshot, event, () => 1000);
      expect(snapshot).toHaveBeenCalledOnce();
      vi.advanceTimersByTime(4400);
      expect(event).toHaveBeenCalledTimes(2);
      stop();
      vi.advanceTimersByTime(4400);
      expect(event).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
