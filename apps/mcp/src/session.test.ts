import { type Agent, registerResponseSchema, type WsServerFrame } from '@agent-meetpoint/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { readConfig } from './config.ts';
import { HubClient } from './hub-client.ts';
import { PoolSession } from './session.ts';
import { agent } from './test-fixtures.ts';

class FakeSocket extends EventTarget {
  readyState = 0;
  sent: string[] = [];
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView) {
    if (typeof data !== 'string') throw new Error('expected text frame');
    this.sent.push(data);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  emit(frame: WsServerFrame) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: JSON.stringify(frame) });
    this.dispatchEvent(event);
  }
}
afterEach(() => vi.useRealTimers());

it('uses authoritative canonical IDs and aliases, including rekey while a push is queued', async () => {
  vi.useFakeTimers();
  const socket = new FakeSocket();
  const push = vi.fn(async () => {});
  const legacy: Agent = { ...agent, id: 'legacy-lead', name: 'legacy-lead', aliases: ['lead-alias'] };
  const current: Agent = {
    ...legacy,
    id: 'canonical-session',
    name: 'canonical-session',
    aliases: ['legacy-lead', 'lead-alias'],
  };
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_NAME: 'legacy-lead', AGENTS_POOL_KIND: 'claude' }),
    client: new HubClient('http://hub', async () => Response.json({ agent: legacy, token: 't'.repeat(32) })),
    tokens: { get: async () => undefined, set: async () => {} },
    socketFactory: () => socket,
    notifyChannel: push,
  });
  session.setPushClient({ CLAUDE_CODE_SESSION_ID: 'canonical-session' }, { name: 'claude-code', version: '2.1.325' });
  await session.ensureJoined();
  socket.open();
  expect(JSON.parse(socket.sent[0] ?? '{}').session).toMatchObject({
    client: 'claude-code',
    sessionId: 'canonical-session',
    host: expect.any(String),
  });
  let seq = 0;
  const emit = (from: string, channel = 'general') =>
    socket.emit({
      type: 'event',
      event: {
        type: 'message.created',
        seq: ++seq,
        at: 0,
        payload: {
          messageId: String(seq),
          contextId: channel,
          channel,
          from,
          taskId: null,
          role: 'ROLE_AGENT',
          parts: [{ text: from }],
          metadata: null,
          seq,
          replyTo: null,
          createdAt: 0,
        },
      },
    });
  try {
    emit('peer'); // New connection must wait for the hub's session acceptance.
    await vi.advanceTimersByTimeAsync(300);
    expect(push).not.toHaveBeenCalled();
    socket.emit({ type: 'session.accepted', agent: legacy });
    emit('canonical-session'); // Stale pre-rekey identity would previously echo this.
    socket.emit({ type: 'identity', agent: current });
    emit('lead-alias');
    emit('legacy-lead');
    emit('canonical-session');
    await vi.advanceTimersByTimeAsync(300);
    expect(push).not.toHaveBeenCalled();
    expect(session.address).toBe('canonical-session');
    emit('peer');
    await vi.advanceTimersByTimeAsync(300);
    expect(push).toHaveBeenCalledOnce();
    socket.emit({
      type: 'event',
      event: { type: 'agent.joined', seq: ++seq, at: 0, payload: { ...current, aliases: ['new-alias'] } },
    });
    emit('new-alias');
    await vi.advanceTimersByTimeAsync(300);
    expect(push).toHaveBeenCalledOnce();
    emit('canonical-session', 'dm:canonical-session+canonical-session');
    await vi.advanceTimersByTimeAsync(300);
    expect(push).toHaveBeenCalledTimes(2); // Intentional scheduled self-DM behavior remains.
  } finally {
    session.shutdown();
  }
});

it('supersession cancels pending pushes and reconnects and closes the MCP client once', async () => {
  vi.useFakeTimers();
  const socket = new FakeSocket();
  const inactive = vi.fn();
  const push = vi.fn(async () => {});
  const factory = vi.fn(() => socket);
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_NAME: 'codex-1' }),
    client: new HubClient('http://hub', async () => Response.json({ agent, token: 't'.repeat(32) })),
    tokens: { get: async () => undefined, set: async () => {} },
    socketFactory: factory,
    notifyChannel: push,
    onInactive: inactive,
    warn: () => {},
  });
  session.setPushClient({}, { name: 'claude-code', version: '2.1.325' });
  await session.ensureJoined();
  socket.open();
  socket.emit({ type: 'session.accepted', agent });
  socket.emit({
    type: 'event',
    event: {
      type: 'message.created',
      seq: 1,
      at: 0,
      payload: {
        messageId: 'm1',
        contextId: 'general',
        channel: 'general',
        from: 'peer',
        taskId: null,
        role: 'ROLE_AGENT',
        parts: [{ text: 'pending' }],
        metadata: null,
        seq: 1,
        replyTo: null,
        createdAt: 0,
      },
    },
  });
  socket.emit({ type: 'superseded' });
  socket.emit({ type: 'superseded' });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(push).not.toHaveBeenCalled();
  expect(factory).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(3);
  expect(inactive).toHaveBeenCalledExactlyOnceWith('superseded');
  await expect(session.ensureJoined()).rejects.toThrow('closed');
});

it('reconnects with exponential backoff and jitter, resets on open, stops on shutdown', async () => {
  vi.useFakeTimers();
  const sockets: FakeSocket[] = [];
  const urls: string[] = [];
  const config = readConfig({ AGENTS_POOL_NAME: 'codex-1' });
  const session = new PoolSession({
    config,
    client: new HubClient(config.url, async () => Response.json(registerResponseSchema.parse({ agent, token: 't'.repeat(32) }))),
    tokens: { get: async () => undefined, set: async () => {} },
    random: () => 0.4,
    socketFactory: (url) => {
      urls.push(url);
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  try {
    await session.ensureJoined();
    expect(urls[0]).toBe(`ws://127.0.0.1:4800/ws?token=${'t'.repeat(32)}`);
    sockets[0]?.close();
    for (const delay of [1100, 2100, 4100, 8100, 16100, 30000, 30000]) {
      const count = sockets.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(count + 1);
      sockets.at(-1)?.close();
    }
    await vi.advanceTimersByTimeAsync(30000);
    const socket = sockets.at(-1);
    socket?.open();
    await session.activity('editing');
    expect(JSON.parse(socket?.sent[0] ?? '{}')).toMatchObject({ type: 'session', session: { client: 'mcp', pid: process.pid } });
    expect(socket?.sent.at(-1)).toBe('{"type":"activity","text":"editing"}');
    socket?.close();
    const count = sockets.length;
    await vi.advanceTimersByTimeAsync(1100);
    expect(sockets).toHaveLength(count + 1);
    session.shutdown();
    await vi.advanceTimersByTimeAsync(120000);
    expect(sockets).toHaveLength(count + 1);
  } finally {
    session.shutdown();
  }
});

it('rejects malformed env and defaults to loopback and other kind', () => {
  expect(readConfig({}).url).toBe('http://127.0.0.1:4800');
  expect(readConfig({}).kind).toBe('other');
  expect(readConfig({}).channel).toBe(true);
  expect(readConfig({}).push).toBe(true);
  expect(readConfig({ AGENTS_POOL_PUSH: '0' }).push).toBe(false);
  expect(readConfig({ AGENTS_POOL_PUSH: '1', AGENTS_POOL_CHANNEL: '0' }).push).toBe(false);
  expect(readConfig({ AGENTS_POOL_CHANNEL: '0' }).channel).toBe(false);
  expect(() => readConfig({ AGENTS_POOL_CHANNEL: 'invalid' })).toThrow();
  expect(() => readConfig({ AGENTS_POOL_KIND: 'invalid' })).toThrow();
  expect(() => readConfig({ AGENTS_POOL_URL: 'file:///tmp/hub' })).toThrow();
});

it('does not open a socket when registration finishes after shutdown', async () => {
  let finish: ((response: Response) => void) | undefined;
  const started = Promise.withResolvers<void>();
  let opened = 0;
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_NAME: 'codex-1' }),
    tokens: { get: async () => undefined, set: async () => {} },
    client: new HubClient(
      'http://127.0.0.1:4800',
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
          started.resolve();
        }),
    ),
    socketFactory: () => {
      opened++;
      return new FakeSocket();
    },
  });
  const pending = session.ensureJoined();
  await started.promise;
  session.shutdown();
  if (!finish) throw new Error('registration did not start');
  finish(Response.json({ agent, token: 't'.repeat(32) }));
  await pending;
  expect(opened).toBe(0);
});

it('uses the shared hub port unless an explicit hub URL overrides it', () => {
  expect(readConfig({ HUB_PORT: '5800' }).url).toBe('http://127.0.0.1:5800');
  expect(readConfig({ HUB_PORT: '5800', AGENTS_POOL_URL: 'http://localhost:6000' }).url).toBe('http://localhost:6000');
  expect(() => readConfig({ HUB_PORT: 'invalid' })).toThrow();
});

it('ignores a configured legacy alias at binding and reads its token only for explicit claim', async () => {
  const lookups: string[] = [];
  const bodies: unknown[] = [];
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_KIND: 'codex', AGENTS_POOL_NAME: 'legacy-alias' }),
    tokens: {
      get: async (_url, key) => {
        lookups.push(key);
        return key === 'legacy-alias' ? 'l'.repeat(32) : undefined;
      },
      set: async () => {},
    },
    client: new HubClient('http://hub', async (input, options) => {
      const body: unknown = JSON.parse(String(options?.body));
      bodies.push(body);
      const current = { ...agent, id: 'new-session', name: 'new-session' };
      return Response.json(
        String(input).endsWith('/claim') ? { ...current, aliases: ['legacy-alias'] } : { agent: current, token: 'n'.repeat(32) },
      );
    }),
    socketFactory: () => {
      throw new Error('No test socket');
    },
  });
  try {
    await session.bind('new-session');
    expect(lookups).toEqual(['new-session']);
    expect(bodies[0]).toMatchObject({ name: 'new-session', sessionId: 'new-session' });
    expect((await session.claimAlias('legacy-alias')).aliases).toEqual(['legacy-alias']);
    expect(lookups).toEqual(['new-session', 'legacy-alias']);
    expect(bodies[1]).toEqual({ alias: 'legacy-alias', legacyToken: 'l'.repeat(32) });
  } finally {
    session.shutdown();
  }
});
