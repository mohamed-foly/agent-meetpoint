import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockEvent, mockSnapshot } from './mock.ts';
import { connectStream, type StreamOptions, type StreamSource } from './stream.ts';

class FakeSource implements StreamSource {
  onopen: StreamSource['onopen'] = null;
  onerror: StreamSource['onerror'] = null;
  onmessage: StreamSource['onmessage'] = null;
  listeners = new Map<string, (event: MessageEvent<string>) => void>();
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void) {
    this.listeners.set(type, listener);
  }
  dispatchEvent(event: MessageEvent<string>) {
    this.listeners.get(event.type)?.(event);
  }
  close = vi.fn();
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};
afterEach(() => vi.useRealTimers());

describe('snapshot and resumable SSE', () => {
  it('subscribes to message.delivery and forwards validated recipient updates', async () => {
    const source = new FakeSource();
    const onEvent = vi.fn();
    const onInvalid = vi.fn();
    const stop = connectStream({
      fetchSnapshot: async () => mockSnapshot(),
      createSource: () => source,
      onSnapshot: () => {},
      onEvent,
      onStatus: () => {},
      onInvalid,
    });
    await flush();
    const event = {
      seq: 6,
      at: 6,
      type: 'message.delivery',
      payload: { deliveries: [{ seq: 1, agent: 'codex-1', channel: 'general', delivered: true, read: false }] },
    };
    expect(source.listeners.has('message.delivery')).toBe(true);
    source.dispatchEvent(new MessageEvent('message.delivery', { data: JSON.stringify(event) }));
    source.dispatchEvent(
      new MessageEvent('message.delivery', {
        data: JSON.stringify({ ...event, seq: 7, payload: { deliveries: [{ seq: 'invalid' }] } }),
      }),
    );
    expect(onEvent).toHaveBeenCalledExactlyOnceWith(event);
    expect(onInvalid).toHaveBeenCalledWith(1);
    stop();
  });
  it('loads archived directory records so hidden counts and Restore remain available', async () => {
    const fetchSnapshot = vi.fn<NonNullable<StreamOptions['fetchSnapshot']>>(async () => mockSnapshot());
    const stop = connectStream({
      fetchSnapshot,
      createSource: () => new FakeSource(),
      onSnapshot: () => {},
      onEvent: () => {},
      onStatus: () => {},
      onInvalid: () => {},
    });
    await flush();
    expect(fetchSnapshot.mock.calls[0]?.[0]).toBe('/api/observe/snapshot?archived=include');
    stop();
  });
  it('subscribes to live quota and connection updates', async () => {
    const source = new FakeSource();
    const onEvent = vi.fn();
    const stop = connectStream({
      fetchSnapshot: async () => mockSnapshot(),
      createSource: () => source,
      onSnapshot: () => {},
      onEvent,
      onStatus: () => {},
      onInvalid: () => {},
    });
    await flush();
    const events = [
      {
        type: 'agent.quota',
        seq: 100,
        at: 1,
        payload: { agent: 'codex-1', quota: { primaryPct: 95, secondaryPct: 20, resetsAt: 1000 } },
      },
      {
        type: 'agent.connections',
        seq: 101,
        at: 1,
        payload: { agent: 'codex-1', connections: [{ client: 'codex', pid: 123, startedAt: 0 }] },
      },
      {
        type: 'schedule.created',
        seq: 102,
        at: 1,
        payload: {
          id: 's1',
          owner: 'codex-1',
          trigger: { kind: 'at', at: '2026-11-16T18:00:00Z' },
          action: { kind: 'message', to: '@owner', parts: [{ text: 'reminder' }] },
          status: 'pending',
          nextRunAt: 1,
          leaseUntil: null,
          createdAt: 0,
          updatedAt: 0,
        },
      },
    ];
    for (const event of events) source.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }));
    expect(onEvent.mock.calls.map(([event]) => event)).toEqual(events);
    stop();
  });
  it('validates frames, counts invalid data, deduplicates and reconnects from the last event seq', async () => {
    vi.useFakeTimers();
    const sources: FakeSource[] = [];
    const createSource = vi.fn(() => {
      const source = new FakeSource();
      sources.push(source);
      return source;
    });
    const options: StreamOptions = {
      fetchSnapshot: vi.fn(async () => mockSnapshot()),
      createSource,
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus: vi.fn(),
      onInvalid: vi.fn(),
      token: 'test token',
    };
    const stop = connectStream(options);
    await flush();
    expect(createSource).toHaveBeenCalledWith('/api/observe/stream?token=test+token&since=1');
    const source = sources[0];
    if (!source) throw new Error('Missing source');
    source.onopen?.call(source, new Event('open'));
    expect(options.onStatus).toHaveBeenLastCalledWith('live');
    const event = mockEvent(0, 100);
    source.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }));
    source.dispatchEvent(new MessageEvent(event.type, { data: JSON.stringify(event) }));
    source.dispatchEvent(new MessageEvent('message.created', { data: '{}' }));
    source.dispatchEvent(new MessageEvent('message.created', { data: '{' }));
    expect(options.onEvent).toHaveBeenCalledOnce();
    expect(options.onInvalid).toHaveBeenLastCalledWith(2);
    source.onerror?.call(source, new Event('error'));
    expect(options.onStatus).toHaveBeenLastCalledWith('reconnecting');
    await vi.advanceTimersByTimeAsync(1000);
    expect(createSource).toHaveBeenLastCalledWith('/api/observe/stream?token=test+token&since=2');
    expect(options.fetchSnapshot).toHaveBeenCalledOnce();
    stop();
    expect(sources[1]?.close).toHaveBeenCalledOnce();
  });

  it('retries failed or invalid snapshots and cancels pending work', async () => {
    vi.useFakeTimers();
    const options: StreamOptions = {
      fetchSnapshot: vi.fn(async () => ({})),
      createSource: vi.fn(() => new FakeSource()),
      onSnapshot: vi.fn(),
      onEvent: vi.fn(),
      onStatus: vi.fn(),
      onInvalid: vi.fn(),
    };
    const stop = connectStream(options);
    await flush();
    expect(options.onSnapshot).not.toHaveBeenCalled();
    expect(options.createSource).not.toHaveBeenCalled();
    expect(options.onStatus).toHaveBeenLastCalledWith('reconnecting');
    await vi.advanceTimersByTimeAsync(7000);
    expect(options.onStatus).toHaveBeenLastCalledWith('offline');
    stop();
    if (!options.fetchSnapshot) throw new Error('Missing snapshot fetcher');
    const calls = vi.mocked(options.fetchSnapshot).mock.calls.length;
    await vi.advanceTimersByTimeAsync(30000);
    expect(options.fetchSnapshot).toHaveBeenCalledTimes(calls);
  });
});
