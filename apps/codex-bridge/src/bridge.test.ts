import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  channelSchema,
  eventSchema,
  formatPushMessage,
  inboxResponseSchema,
  type Message,
  messageSchema,
  type PoolEvent,
  registerResponseSchema,
  snapshotSchema,
} from '@agent-meetpoint/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseConfig } from '../../hub/src/config.ts';
import { buildServer } from '../../hub/src/server.ts';
import { Bridge } from './bridge.ts';
import { accountQuota, Codex, codexUrlSchema, Rpc, type Wire, webSocketWire } from './codex.ts';
import { sharedHub } from './hub.ts';
import { observe, readSse } from './observer.ts';
import { SharedBridge } from './shared.ts';

const requestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.number().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type Request = z.infer<typeof requestSchema>;

class FakeDaemon implements Wire {
  requests: Request[] = [];
  loaded = ['throwaway'];
  turns: { id: string; status: string }[] = [];
  failNext = false;
  beforeReply: ((request: Request) => void) | undefined;
  pages: { data: string[]; nextCursor: string | null }[] | undefined;
  remoteControl: unknown = { status: 'disabled' };
  emitRemoteControl = true;
  private onLine: (line: string) => void = () => {};
  private onClose: () => void = () => {};

  listen(onLine: (line: string) => void, onClose: () => void) {
    this.onLine = onLine;
    this.onClose = onClose;
  }
  close() {}
  disconnect() {
    this.onClose();
  }
  notify(method: string, params: unknown) {
    this.onLine(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }
  send(line: string) {
    const request = requestSchema.parse(JSON.parse(line));
    this.requests.push(request);
    if (request.id === undefined) return;
    if (this.failNext && request.method.startsWith('turn/')) {
      this.failNext = false;
      this.onLine(JSON.stringify({ id: request.id, error: { code: -32000, message: 'active turn changed' } }));
      return;
    }
    let result: unknown = {};
    if (request.method === 'initialize') {
      result = { userAgent: 'fake-codex', codexHome: '/throwaway', platformFamily: 'windows' };
      if (this.emitRemoteControl) this.notify('remoteControl/status/changed', this.remoteControl);
      this.notify('account/updated', { account: null });
    }
    if (request.method === 'thread/loaded/list') {
      result = this.pages?.[Number(request.params?.cursor ?? 0)] ?? { data: this.loaded, nextCursor: null };
    }
    if (request.method === 'mcpServerStatus/list')
      result = { data: [{ name: 'agents-pool', runtimeStatus: 'connected' }], nextCursor: null };
    if (request.method === 'mcpServer/tool/call') result = { content: [{ type: 'text', text: 'bound' }] };
    if (request.method === 'account/rateLimits/read')
      result = { rateLimits: { primary: { usedPercent: 50, resetsAt: 1700000000 }, secondary: null } };
    if (request.method === 'thread/resume' || request.method === 'thread/read')
      result = { thread: { id: 'throwaway', turns: this.turns } };
    if (request.method === 'turn/start') result = { turn: { id: 'turn-new', status: 'inProgress' } };
    if (request.method === 'turn/steer') result = { turnId: request.params?.expectedTurnId };
    this.beforeReply?.(request);
    this.onLine(JSON.stringify({ id: request.id, result }));
  }
}

// Minimal test-only RFC 6455 server: no dependency on ws or the real Codex process.
// The client under test is Node's actual global WebSocket.
async function fakeWsServer(daemon: FakeDaemon) {
  const server = createServer();
  const sockets = new Set<Duplex>();
  const encode = (text: string) => {
    const payload = Buffer.from(text);
    const header = Buffer.alloc(payload.length < 126 ? 2 : 4);
    header[0] = 0x81;
    header[1] = Math.min(payload.length, 126);
    if (payload.length >= 126) header.writeUInt16BE(payload.length, 2);
    return Buffer.concat([header, payload]);
  };
  server.on('upgrade', (request, socket, head) => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    const key = z.string().parse(request.headers['sec-websocket-key']);
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    daemon.listen(
      (line) => socket.write(encode(line)),
      () => socket.destroy(),
    );
    let buffer = Buffer.alloc(0);
    const feed = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const opcode = (buffer[0] ?? 0) & 15;
        let size = (buffer[1] ?? 0) & 127;
        let offset = 2;
        if (size === 126) {
          if (buffer.length < 4) return;
          size = buffer.readUInt16BE(2);
          offset = 4;
        }
        if (size === 127) {
          socket.destroy();
          return;
        }
        const masked = ((buffer[1] ?? 0) & 128) !== 0;
        const mask = buffer.subarray(offset, offset + 4);
        if (masked) offset += 4;
        if (buffer.length < offset + size) return;
        const payload = Buffer.from(buffer.subarray(offset, offset + size));
        if (masked) for (let i = 0; i < size; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i % 4] ?? 0);
        buffer = buffer.subarray(offset + size);
        if (opcode === 8) {
          socket.end(Buffer.from([0x88, 0]));
          return;
        }
        if (opcode === 1) daemon.send(payload.toString());
      }
    };
    socket.on('data', feed);
    if (head.length) feed(head);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a loopback TCP listener');
  return {
    url: `ws://127.0.0.1:${address.port}`,
    disconnect() {
      for (const socket of sockets) socket.destroy();
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

function message(seq: number, channel = 'general', from = 'claude'): PoolEvent {
  return eventSchema.parse({
    seq,
    at: 1,
    type: 'message.created',
    payload: {
      messageId: `m${seq}`,
      contextId: channel,
      taskId: null,
      role: 'ROLE_AGENT',
      parts: [{ text: `message ${seq}` }],
      metadata: null,
      seq: seq + 1000,
      channel,
      from,
      replyTo: null,
      createdAt: 1,
    },
  });
}

function snapshot() {
  return snapshotSchema.parse({
    agents: [],
    channels: [
      channelSchema.parse({
        id: 'general',
        name: 'general',
        visibility: 'public',
        topic: null,
        createdBy: 'claude',
        createdAt: 1,
        members: [{ agent: 'codex-1', role: 'member' }],
      }),
    ],
    tasks: [],
    messages: [],
    events: [],
    lastEventSeq: 0,
  });
}

function source(events: PoolEvent[]): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(
    `: heartbeat\r\n\r\n${events.map((event) => `id: ${event.seq}\r\nevent: ${event.type}\r\ndata: ${JSON.stringify(event)}\r\n\r\n`).join('')}`,
  );
  return new ReadableStream({
    start(controller) {
      // Exercise arbitrary byte boundaries, including within UTF-8 characters.
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
      controller.close();
    },
  });
}

afterEach(() => vi.useRealTimers());

it('delivers a self DM into its thread but continues excluding other own sends', async () => {
  vi.useFakeTimers();
  const bridge = new Bridge('codex-1', () => {});
  const deliver = vi.fn(async () => {});
  bridge.snapshot(snapshot());
  bridge.setDelivery(deliver);
  bridge.event(message(1, 'general', 'codex-1'));
  bridge.event(message(2, 'dm:codex-1+codex-1', 'codex-1'));
  await vi.advanceTimersByTimeAsync(300);
  expect(deliver).toHaveBeenCalledOnce();
  expect(deliver).toHaveBeenCalledWith(expect.stringContaining('message 2'), [1002]);
  bridge.stop();
});

it('leaves offline opt-in wake delivery to the hub and resumes bridge push once online', async () => {
  vi.useFakeTimers();
  const initial = snapshot();
  initial.agents.push({
    id: 'worker',
    name: 'codex-1',
    kind: 'codex',
    card: { description: '', version: '0', skills: [] },
    presence: 'offline',
    activity: null,
    activityAt: null,
    createdAt: 0,
    lastSeenAt: null,
    wake: { enabled: true, target: { client: 'codex', threadId: 'thread', url: 'ws://127.0.0.1:4810' } },
  });
  const bridge = new Bridge('codex-1', () => {});
  const deliver = vi.fn(async () => {});
  bridge.snapshot(initial);
  bridge.setDelivery(deliver);
  bridge.event(message(1));
  await vi.advanceTimersByTimeAsync(300);
  expect(deliver).not.toHaveBeenCalled();
  bridge.event({ type: 'agent.presence', seq: 2, at: 2, payload: { agent: 'codex-1', presence: 'online' } });
  bridge.event(message(3));
  await vi.advanceTimersByTimeAsync(300);
  expect(deliver).toHaveBeenCalledOnce();
  bridge.stop();
});

describe('Codex JSON-RPC delivery', () => {
  it('reads initial account quota and forwards valid rate-limit notifications', async () => {
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    try {
      await rpc.initialize();
      const codex = new Codex(rpc);
      const quota = vi.fn();
      codex.onQuota = quota;
      await codex.readQuota();
      expect(daemon.requests.at(-1)?.method).toBe('account/rateLimits/read');
      expect(quota).toHaveBeenLastCalledWith({
        primaryPct: 50,
        secondaryPct: null,
        resetsAt: 1700000000000,
        secondaryResetsAt: null,
        readAt: expect.any(Number),
      });
      daemon.notify('account/rateLimits/updated', {
        rateLimits: { primary: { usedPercent: 95, resetsAt: null }, secondary: { usedPercent: 20 } },
      });
      expect(quota).toHaveBeenLastCalledWith({
        primaryPct: 95,
        secondaryPct: 20,
        resetsAt: null,
        secondaryResetsAt: null,
        readAt: expect.any(Number),
      });
      daemon.notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 101 } } });
      expect(quota).toHaveBeenCalledTimes(2);
      expect(() => accountQuota({})).toThrow();
    } finally {
      rpc.close();
    }
  });
  it('initializes, starts an idle thread and steers the active turn; completion returns to start', async () => {
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    await codex.bind('throwaway');
    await codex.deliver('throwaway', 'one', false, () => {});
    await codex.deliver('throwaway', 'two', false, () => {});
    expect(daemon.requests.at(-1)).toMatchObject({
      method: 'turn/steer',
      params: { expectedTurnId: 'turn-new', input: [{ type: 'text', text: 'two' }] },
    });
    daemon.notify('turn/completed', { threadId: 'throwaway', turn: { id: 'turn-new', status: 'completed' } });
    await codex.deliver('throwaway', 'three', false, () => {});
    expect(daemon.requests.at(-1)?.method).toBe('turn/start');
    expect(daemon.requests.slice(0, 2).map((r) => r.method)).toEqual(['initialize', 'initialized']);
    rpc.close();
  });

  it('hydrates an already running TUI turn and follows turn notifications', async () => {
    const daemon = new FakeDaemon();
    daemon.turns = [{ id: 'existing', status: 'inProgress' }];
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    await codex.bind('throwaway');
    await codex.deliver('throwaway', 'one', false, () => {});
    expect(daemon.requests.at(-1)?.params?.expectedTurnId).toBe('existing');
    daemon.notify('turn/started', { threadId: 'throwaway', turn: { id: 'newer', status: 'inProgress' } });
    daemon.notify('turn/completed', { threadId: 'throwaway', turn: { id: 'existing', status: 'completed' } });
    await codex.deliver('throwaway', 'two', false, () => {});
    expect(daemon.requests.at(-1)?.params?.expectedTurnId).toBe('newer');
    rpc.close();
  });

  it('reconciles a stale steer before the queued retry', async () => {
    const daemon = new FakeDaemon();
    daemon.turns = [{ id: 'old', status: 'inProgress' }];
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    await codex.bind('throwaway');
    daemon.turns = [];
    daemon.failNext = true;
    await expect(codex.deliver('throwaway', 'one', false, () => {})).rejects.toThrow('active turn changed');
    await codex.deliver('throwaway', 'one', false, () => {});
    expect(daemon.requests.slice(-2).map((r) => r.method)).toEqual(['thread/read', 'turn/start']);
    rpc.close();
  });

  it('auto selects exactly one loaded thread, waiting for zero or multiple', async () => {
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    daemon.loaded = [];
    expect(await codex.select('auto')).toBeUndefined();
    daemon.loaded = ['one', 'two'];
    expect(await codex.select('auto')).toBeUndefined();
    daemon.loaded = ['only'];
    expect(await codex.select('auto')).toBe('only');
    expect(await codex.select('explicit')).toBe('explicit');
    rpc.close();
  });

  it('counts all loaded-thread pages before auto selection', async () => {
    const daemon = new FakeDaemon();
    daemon.pages = [
      { data: ['one'], nextCursor: '1' },
      { data: ['two'], nextCursor: null },
    ];
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    expect(await codex.select('auto')).toBeUndefined();
    expect(daemon.requests.at(-1)?.params?.cursor).toBe('1');
    rpc.close();
  });

  it('does not overwrite completion notifications with an older start response', async () => {
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    daemon.beforeReply = (request) => {
      if (request.method !== 'turn/start') return;
      daemon.notify('turn/started', { threadId: 'throwaway', turn: { id: 'turn-new', status: 'inProgress' } });
      daemon.notify('turn/completed', { threadId: 'throwaway', turn: { id: 'turn-new', status: 'completed' } });
    };
    await codex.deliver('throwaway', 'first', false, () => {});
    await codex.deliver('throwaway', 'second', false, () => {});
    expect(daemon.requests.filter((request) => request.method.startsWith('turn/')).map((request) => request.method)).toEqual([
      'turn/start',
      'turn/start',
    ]);
    rpc.close();
  });

  it('hydrates the selected thread even when another thread emits notifications', async () => {
    const daemon = new FakeDaemon();
    daemon.turns = [{ id: 'existing', status: 'inProgress' }];
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    daemon.beforeReply = (request) => {
      if (request.method === 'thread/resume')
        daemon.notify('turn/started', {
          threadId: 'unrelated',
          turn: { id: 'other-turn', status: 'inProgress' },
        });
    };
    await codex.bind('throwaway');
    await codex.deliver('throwaway', 'input', false, () => {});
    expect(daemon.requests.at(-1)).toMatchObject({ method: 'turn/steer', params: { expectedTurnId: 'existing' } });
    rpc.close();
  });

  it('dry-run logs without sending a turn request', async () => {
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    const log = vi.fn();
    await codex.deliver('throwaway', 'preview', true, log);
    expect(daemon.requests.filter((request) => request.method.startsWith('turn/'))).toEqual([]);
    expect(log).toHaveBeenCalledWith('dry-run turn/start throwaway: preview');
    rpc.close();
  });

  it('rejects pending requests on disconnect', async () => {
    let onClose = () => {};
    const rpc = new Rpc({
      send() {},
      close() {},
      listen(_line, close) {
        onClose = close;
      },
    });
    const pending = rpc.request('initialize', {});
    onClose();
    await expect(pending).rejects.toThrow('disconnected');
  });
});

describe('Codex WebSocket transport and privacy', () => {
  it('uses real WebSocket JSON-RPC frames, ignores unknown notifications, and starts/steers', async () => {
    const daemon = new FakeDaemon();
    const server = await fakeWsServer(daemon);
    const rpc = new Rpc(webSocketWire(server.url));
    try {
      await rpc.initialize();
      const codex = new Codex(rpc);
      expect(await codex.select('auto')).toBe('throwaway');
      await codex.bind('throwaway');
      daemon.notify('future/unknown', { arbitrary: true });
      daemon.notify('account/updated', { account: null });
      await codex.deliver('throwaway', 'first', false, () => {});
      daemon.notify('turn/started', { threadId: 'throwaway', turn: { id: 'from-tui', status: 'inProgress' } });
      // A round trip fences preceding notifications without polling the model.
      await rpc.request('thread/loaded/list', {});
      await codex.deliver('throwaway', 'second', false, () => {});
      expect(daemon.requests.at(-1)).toMatchObject({
        jsonrpc: '2.0',
        method: 'turn/steer',
        params: { expectedTurnId: 'from-tui' },
      });
      daemon.notify('turn/completed', { threadId: 'throwaway', turn: { id: 'from-tui', status: 'completed' } });
      await rpc.request('thread/loaded/list', {});
      await codex.deliver('throwaway', 'third', false, () => {});
      expect(daemon.requests.at(-1)?.method).toBe('turn/start');
    } finally {
      rpc.close();
      await server.close();
    }
  });

  it.each(['enabled', 'connecting', 'unknown'])('refuses remote-control status %s over WebSocket', async (status) => {
    const daemon = new FakeDaemon();
    daemon.remoteControl = { status };
    const server = await fakeWsServer(daemon);
    const rpc = new Rpc(webSocketWire(server.url));
    const refused = vi.fn();
    rpc.onPrivacyViolation = refused;
    try {
      await expect(rpc.initialize()).rejects.toThrow('remote control must be disabled');
      expect(refused).toHaveBeenCalledTimes(1);
      expect(daemon.requests.some((request) => request.method.startsWith('thread/') || request.method.startsWith('turn/'))).toBe(
        false,
      );
    } finally {
      rpc.close();
      await server.close();
    }
  });

  it('terminates an established WebSocket connection when remote control becomes enabled', async () => {
    const daemon = new FakeDaemon();
    const server = await fakeWsServer(daemon);
    const rpc = new Rpc(webSocketWire(server.url));
    try {
      await rpc.initialize();
      const refused = new Promise<Error>((resolve) => {
        rpc.onPrivacyViolation = resolve;
      });
      daemon.notify('remoteControl/status/changed', { status: 'enabled' });
      expect((await refused).message).toContain('owner privacy rule');
      await expect(rpc.request('turn/start', { threadId: 'throwaway' })).rejects.toThrow('remote control must be disabled');
      expect(daemon.requests.some((request) => request.method === 'turn/start')).toBe(false);
    } finally {
      rpc.close();
      await server.close();
    }
  });

  it('can reconnect to the WebSocket server and initialize again after a dropped connection', async () => {
    const daemon = new FakeDaemon();
    const server = await fakeWsServer(daemon);
    const first = new Rpc(webSocketWire(server.url));
    let second: Rpc | undefined;
    try {
      await first.initialize();
      const closed = new Promise<void>((resolve) => {
        first.onClose = resolve;
      });
      server.disconnect();
      await closed;
      second = new Rpc(webSocketWire(server.url));
      await second.initialize();
      expect(await new Codex(second).select('auto')).toBe('throwaway');
      expect(daemon.requests.filter((request) => request.method === 'initialize')).toHaveLength(2);
    } finally {
      first.close();
      second?.close();
      await server.close();
    }
  });

  it('waits for a disabled status and prevents injection until it is confirmed', async () => {
    const daemon = new FakeDaemon();
    daemon.emitRemoteControl = false;
    const rpc = new Rpc(daemon);
    try {
      const initialized = rpc.initialize();
      await expect(rpc.request('turn/start', {})).rejects.toThrow('Waiting for Codex');
      daemon.notify('remoteControl/status/changed', { status: 'disabled' });
      await initialized;
      expect(daemon.requests.some((request) => request.method === 'turn/start')).toBe(false);
    } finally {
      rpc.close();
    }
  });

  it('refuses missing confirmation and malformed remote-control status', async () => {
    vi.useFakeTimers();
    const daemon = new FakeDaemon();
    daemon.emitRemoteControl = false;
    const rpc = new Rpc(daemon);
    const refused = vi.fn();
    rpc.onPrivacyViolation = refused;
    const initialized = expect(rpc.initialize()).rejects.toThrow('disabled status was not confirmed');
    await vi.advanceTimersByTimeAsync(15_000);
    await initialized;
    expect(refused).toHaveBeenCalledTimes(1);
    const invalidDaemon = new FakeDaemon();
    invalidDaemon.remoteControl = {};
    const invalidRpc = new Rpc(invalidDaemon);
    await expect(invalidRpc.initialize()).rejects.toThrow('invalid or missing status');
    invalidRpc.close();
    rpc.close();
  });

  it('accepts loopback ws endpoints and rejects remote or authenticated endpoints', () => {
    expect(codexUrlSchema.parse('ws://127.0.0.1:4810')).toBe('ws://127.0.0.1:4810');
    const authenticated = new URL('ws://127.0.0.1:4810');
    authenticated.username = 'fixture-user';
    authenticated.password = 'fixture-password';
    for (const url of [
      'ws://example.com:4810',
      'wss://127.0.0.1:4810',
      authenticated.href,
      'ws://127.0.0.1:4810/?token=secret',
    ]) {
      expect(codexUrlSchema.safeParse(url).success).toBe(false);
    }
  });
});

describe('observer to bridge', () => {
  it('coalesces a 300ms SSE burst, dedupes event seq and filters membership/self', async () => {
    vi.useFakeTimers();
    const delivered = vi.fn(async (_text: string) => {});
    const bridge = new Bridge('codex-1', () => {});
    bridge.snapshot(snapshot());
    bridge.setDelivery(delivered);
    await readSse(
      source([
        message(1),
        message(1),
        message(2, 'outsiders'),
        message(3, 'general', 'codex-1'),
        message(4, 'dm:claude+codex-1'),
        message(5, 'dm:claude+codex-10'),
      ]),
      (event) => bridge.event(event),
      new AbortController().signal,
    );
    await vi.advanceTimersByTimeAsync(299);
    expect(delivered).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered.mock.calls[0]?.[0].split('\n')).toHaveLength(3);
    expect(delivered.mock.calls[0]?.[0]).toContain('[#general] @claude');
    expect(delivered.mock.calls[0]?.[0]).not.toContain('pool_inbox');
    bridge.stop();
  });

  it('applies membership changes and does not inject historical snapshot messages', async () => {
    vi.useFakeTimers();
    const delivered = vi.fn(async (_text: string) => {});
    const bridge = new Bridge('codex-1', () => {});
    bridge.snapshot(snapshot());
    bridge.setDelivery(delivered);
    bridge.event(
      eventSchema.parse({
        seq: 1,
        at: 1,
        type: 'channel.member',
        payload: { agent: 'codex-1', channel: 'general', change: 'left' },
      }),
    );
    bridge.event(message(2));
    bridge.event(
      eventSchema.parse({
        seq: 3,
        at: 1,
        type: 'channel.member',
        payload: { agent: 'codex-1', channel: 'private', change: 'invited' },
      }),
    );
    bridge.event(message(4, 'private'));
    await vi.advanceTimersByTimeAsync(300);
    expect(delivered).toHaveBeenCalledTimes(1);
    expect(delivered.mock.calls[0]?.[0]).toContain('#private');
    bridge.stop();
  });

  it('keeps pending messages while daemon is unavailable and retries a failed batch', async () => {
    vi.useFakeTimers();
    const bridge = new Bridge('codex-1', () => {});
    bridge.snapshot(snapshot());
    bridge.event(message(1));
    await vi.advanceTimersByTimeAsync(300);
    const delivered = vi
      .fn<(text: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    bridge.setDelivery(delivered);
    await vi.advanceTimersByTimeAsync(300);
    expect(delivered).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(delivered).toHaveBeenCalledTimes(2);
    expect(delivered.mock.calls[0]).toEqual(delivered.mock.calls[1]);
    bridge.stop();
  });

  it('reconnects SSE with Last-Event-ID and dedupes replayed events', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const seen: number[] = [];
    const lastIds: (string | null)[] = [];
    let streams = 0;
    const fetcher: typeof fetch = async (url, init) => {
      if (String(url).endsWith('/snapshot')) return new Response(JSON.stringify(snapshot()));
      lastIds.push(new Headers(init?.headers).get('Last-Event-ID'));
      streams++;
      return new Response(source(streams === 1 ? [message(1)] : [message(1), message(2)]));
    };
    const running = observe({
      url: 'http://127.0.0.1:4800',
      token: undefined,
      signal: controller.signal,
      snapshot: () => {},
      event(event) {
        seen.push(event.seq);
        if (event.seq === 2) controller.abort();
      },
      log: () => {},
      fetcher,
    });
    await vi.advanceTimersByTimeAsync(1100);
    await running;
    expect(seen).toEqual([1, 2]);
    expect(lastIds).toEqual(['0', '1']);
  });

  it('pushes SSE through the queue into a fake JSON-RPC daemon', async () => {
    vi.useFakeTimers();
    const daemon = new FakeDaemon();
    const rpc = new Rpc(daemon);
    await rpc.initialize();
    const codex = new Codex(rpc);
    await codex.bind('throwaway');
    const bridge = new Bridge('codex-1', () => {});
    bridge.snapshot(snapshot());
    bridge.setDelivery((text) => codex.deliver('throwaway', text, false, () => {}));
    await readSse(source([message(1), message(2)]), (event) => bridge.event(event), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(300);
    bridge.event(message(3));
    await vi.advanceTimersByTimeAsync(300);
    expect(daemon.requests.filter((r) => r.method.startsWith('turn/')).map((r) => r.method)).toEqual([
      'turn/start',
      'turn/steer',
    ]);
    bridge.stop();
    rpc.close();
  });
});

// Real delivery/inbox routes with in-memory SQLite; only the app-server is mocked.
async function deliveryFixture(dryRun = false) {
  const observerToken = 'observer-only';
  const app = await buildServer({
    config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web', AGENTS_POOL_ADMIN_TOKEN: observerToken }),
  });
  const join = async (name: string, kind: 'claude' | 'codex') =>
    registerResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/agents/register',
          payload: { name, kind, displayName: name === 'claude' ? 'Claude Lead' : name },
        })
      ).json(),
    );
  const sender = await join('claude', 'claude');
  const first = await join('codex-1', 'codex');
  const second = await join('codex-2', 'codex');
  const savedTokens = new Map([
    [first.agent.name, first.token],
    [second.agent.name, second.token],
  ]);
  const requests: { path: string; authorization: string | null; body: unknown }[] = [];
  let failReceipt = false;
  const pending = new Set<Promise<unknown>>();
  const settle = async () => {
    await Promise.all([...pending]);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ path: url.pathname, authorization: headers.get('authorization'), body });
    if (url.pathname === '/api/me/delivered' && failReceipt) {
      failReceipt = false;
      return Response.json({ error: { code: 'INTERNAL', message: 'receipt temporarily unavailable' } }, { status: 503 });
    }
    const work = Promise.resolve(
      app.inject({
        method: z.enum(['GET', 'POST', 'PUT']).parse(init?.method ?? 'GET'),
        url: `${url.pathname}${url.search}`,
        headers: Object.fromEntries(headers),
        ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
      }),
    );
    pending.add(work);
    const result = await work.finally(() => pending.delete(work));
    return new Response(result.body, { status: result.statusCode, headers: { 'Content-Type': 'application/json' } });
  };
  const url = 'http://127.0.0.1:4800';
  const tokens = { get: vi.fn(async (_url: string, threadId: string) => savedTokens.get(threadId)) };
  const controller = new AbortController();
  const hub = sharedHub(url, observerToken, controller.signal, fetcher, tokens);
  const logs: string[] = [];
  const bridge = new SharedBridge(hub, (line) => logs.push(line), dryRun);
  const daemon = new FakeDaemon();
  daemon.loaded = ['codex-1', 'codex-2'];
  const rpc = new Rpc(daemon);
  await rpc.initialize();
  bridge.attach(rpc, new Codex(rpc));
  await bridge.discover();
  const takeSnapshot = async () =>
    snapshotSchema.parse(
      (await app.inject({ url: '/api/observe/snapshot', headers: { authorization: `Bearer ${observerToken}` } })).json(),
    );
  const initial = await takeSnapshot();
  bridge.snapshot(initial);
  let cursor = initial.lastEventSeq;
  const send = async (to = '@codex-1', parts: Message['parts'] = [{ text: 'Hello from Claude' }]) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers: { authorization: `Bearer ${sender.token}` },
      payload: { to, parts },
    });
    const message = messageSchema.parse(response.json());
    const snapshot = await takeSnapshot();
    for (const event of snapshot.events.filter((event) => event.seq > cursor)) bridge.event(event);
    cursor = snapshot.lastEventSeq;
    return message;
  };
  const inbox = async (agent = first, query = '') =>
    inboxResponseSchema.parse(
      (
        await app.inject({
          url: `/api/me/inbox${query}`,
          headers: { authorization: `Bearer ${agent.token}` },
        })
      ).json(),
    );
  return {
    app,
    first,
    second,
    savedTokens,
    tokens,
    daemon,
    requests,
    logs,
    bridge,
    send,
    inbox,
    initial,
    settle,
    failNextReceipt: () => {
      failReceipt = true;
    },
    close: async () => {
      bridge.stop();
      controller.abort();
      rpc.close();
      await settle();
      await app.close();
    },
  };
}

describe('authenticated Codex delivery receipts', () => {
  it('records only the recipient batch after start/steer and default inbox excludes pushed unread messages', async () => {
    const test = await deliveryFixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const first = await test.send();
      const second = await test.send();
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      const receipt = test.requests.filter((r) => r.path === '/api/me/delivered');
      expect(receipt).toEqual([
        { path: '/api/me/delivered', authorization: `Bearer ${test.first.token}`, body: { seqs: [first.seq, second.seq] } },
      ]);
      expect(test.daemon.requests.filter((r) => r.method === 'turn/start')).toHaveLength(1);
      expect((await test.inbox()).messages).toEqual([]);
      expect((await test.inbox(test.first, '?includeDelivered=true')).messages.map((m) => m.seq)).toEqual([
        first.seq,
        second.seq,
      ]);
      const other = await test.send('@codex-2');
      const steered = await test.send();
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      expect(test.requests.filter((r) => r.path === '/api/me/delivered')).toContainEqual({
        path: '/api/me/delivered',
        authorization: `Bearer ${test.second.token}`,
        body: { seqs: [other.seq] },
      });
      expect(test.requests.filter((r) => r.path === '/api/me/delivered')).toContainEqual({
        path: '/api/me/delivered',
        authorization: `Bearer ${test.first.token}`,
        body: { seqs: [steered.seq] },
      });
      expect(test.daemon.requests.filter((r) => r.method === 'turn/steer').some((r) => r.params?.threadId === 'codex-1')).toBe(
        true,
      );
      expect((await test.inbox()).messages).toEqual([]);
      expect((await test.inbox(test.second)).messages).toEqual([]);
      expect(test.tokens.get).toHaveBeenCalledWith('http://127.0.0.1:4800', 'codex-1');
      expect(test.tokens.get).toHaveBeenCalledWith('http://127.0.0.1:4800', 'codex-2');
    } finally {
      vi.useRealTimers();
      await test.close();
    }
  });

  it.each(['turn/start', 'turn/steer'])('a failed %s leaves messages undelivered', async (method) => {
    const test = await deliveryFixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      if (method === 'turn/steer') {
        await test.send();
        await vi.advanceTimersByTimeAsync(300);
        await test.settle();
      }
      const before = test.requests.filter((r) => r.path === '/api/me/delivered').length;
      test.daemon.failNext = true;
      const failed = await test.send();
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      expect(test.daemon.requests.filter((r) => r.method === method).at(-1)?.params?.threadId).toBe('codex-1');
      expect(test.requests.filter((r) => r.path === '/api/me/delivered')).toHaveLength(before);
      expect((await test.inbox()).messages.map((m) => m.seq)).toEqual([failed.seq]);
    } finally {
      vi.useRealTimers();
      await test.close();
    }
  });

  it('uses the shared readable task notice and sender label without JSON or an inbox instruction', async () => {
    const test = await deliveryFixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const pushed = await test.send('@codex-1', [
        {
          data: {
            kind: 'task.status',
            taskId: 'review-task',
            state: 'TASK_STATE_WORKING',
            title: 'Review change',
            note: 'Compiling',
            artifactName: 'report.txt',
          },
        },
      ]);
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      const input = test.daemon.requests.find((r) => r.method === 'turn/start')?.params?.input;
      const text = z.array(z.object({ text: z.string() })).parse(input)[0]?.text ?? '';
      expect(text).toContain(formatPushMessage({ ...pushed, from: 'claude' }, undefined, test.initial.agents));
      expect(text).toContain('@Claude Lead');
      expect(text).toContain('Task review-task -> WORKING: Review change');
      expect(text).toContain('Compiling');
      expect(text).toContain('report.txt');
      expect(text).not.toContain('{');
      expect(text).not.toContain('"kind"');
      expect(text).not.toContain('pool_inbox');
      expect(test.requests.filter((r) => r.path === '/api/me/delivered').at(-1)?.body).toEqual({ seqs: [pushed.seq] });
    } finally {
      vi.useRealTimers();
      await test.close();
    }
  });

  it.each(['HTTP failure', 'missing credential'])('retries only the receipt after %s, without another turn', async (failure) => {
    const test = await deliveryFixture();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      if (failure === 'HTTP failure') test.failNextReceipt();
      else test.savedTokens.delete('codex-1');
      const pushed = await test.send();
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      expect(test.daemon.requests.filter((r) => r.method.startsWith('turn/'))).toHaveLength(1);
      expect((await test.inbox(test.first, '?peek=true')).newCount).toBe(1);
      if (failure === 'missing credential') expect(test.requests.filter((r) => r.path === '/api/me/delivered')).toHaveLength(0);
      test.savedTokens.set('codex-1', test.first.token);
      await vi.advanceTimersByTimeAsync(1000);
      await test.settle();
      expect(test.daemon.requests.filter((r) => r.method.startsWith('turn/'))).toHaveLength(1);
      expect((await test.inbox()).messages).toEqual([]);
      expect(test.requests.filter((r) => r.path === '/api/me/delivered').at(-1)?.body).toEqual({ seqs: [pushed.seq] });
    } finally {
      vi.useRealTimers();
      await test.close();
    }
  });

  it('dry-run previews do not inject or record delivery', async () => {
    const test = await deliveryFixture(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const pushed = await test.send();
      await vi.advanceTimersByTimeAsync(300);
      await test.settle();
      expect(test.daemon.requests.filter((r) => r.method.startsWith('turn/'))).toHaveLength(0);
      expect(test.requests.filter((r) => r.path === '/api/me/delivered')).toHaveLength(0);
      expect((await test.inbox()).messages.map((m) => m.seq)).toEqual([pushed.seq]);
    } finally {
      vi.useRealTimers();
      await test.close();
    }
  });
});
