import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  activityRequestSchema,
  createChannelRequestSchema,
  createScheduleRequestSchema,
  createTaskRequestSchema,
  deliveryRequestSchema,
  inboxQuerySchema,
  type Message,
  type PoolEvent,
  registerRequestSchema,
  scheduleSchema,
  sendMessageRequestSchema,
  taskStatusRequestSchema,
} from '@agent-meetpoint/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { readConfig } from './config.ts';
import { channelMessageLine, messageLine } from './format.ts';
import { HubClient } from './hub-client.ts';
import { createPoolMcpServer } from './server.ts';
import type { SessionDeps } from './session.ts';
import { agent, channel, message, task } from './test-fixtures.ts';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fakeHub(attempt = 0): Promise<{
  url: string;
  paths: string[];
  registrations: (string | undefined)[];
  bodies: unknown[];
  publish: (next: Message) => void;
}> {
  const token = 't'.repeat(32);
  let registered = false;
  const messages: Message[] = [];
  const delivered = new Set<number>();
  const readSeqs = new Set<number>();
  let currentTask = task;
  let currentSchedule = scheduleSchema.parse({
    id: 'schedule-1',
    owner: agent.name,
    trigger: { kind: 'at', at: '2026-11-16T18:00:00Z' },
    action: { kind: 'message', to: '@claude-1', parts: [{ text: 'reminder' }] },
    status: 'pending',
    nextRunAt: 1794852000000,
    leaseUntil: null,
    createdAt: 1,
    updatedAt: 1,
  });
  const paths: string[] = [];
  const registrations: (string | undefined)[] = [];
  const bodies: unknown[] = [];
  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      paths.push(`${request.method} ${url.pathname}${url.search}`);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
      if (body !== undefined) bodies.push(body);
      const send = (value: unknown, status = 200) => {
        response.writeHead(status, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      if (url.pathname === '/api/agents/register') {
        registerRequestSchema.parse(body);
        registrations.push(request.headers.authorization);
        if (registered && request.headers.authorization !== `Bearer ${token}`)
          return send({ error: { code: 'NAME_TAKEN', message: 'name taken' } }, 409);
        registered = true;
        return send({ agent, token });
      }
      if (request.headers.authorization !== `Bearer ${token}`)
        return send({ error: { code: 'UNAUTHORIZED', message: 'invalid token' } }, 401);
      if (url.pathname === '/api/agents') return send([agent]);
      if (url.pathname === '/api/me/aliases') return send(agent);
      if (url.pathname === '/api/schedules' && request.method === 'POST') {
        const parsed = createScheduleRequestSchema.parse(body);
        currentSchedule = { ...currentSchedule, action: parsed.action };
        return send({
          schedule: currentSchedule,
          dueUtc: currentSchedule.trigger.at,
          dueLocal: 'Mon Nov 16 2026 20:00:00 GMT+0200 [Africa/Cairo]',
        });
      }
      if (url.pathname === '/api/schedules') return send([currentSchedule]);
      if (url.pathname === '/api/schedules/schedule-1' && request.method === 'DELETE') {
        currentSchedule = { ...currentSchedule, status: 'canceled', nextRunAt: null };
        return send(currentSchedule);
      }
      if (url.pathname === '/api/messages/1') return send(message);
      if (url.pathname === '/api/messages') {
        const parsed = sendMessageRequestSchema.parse(body);
        const next = { ...message, seq: messages.length + 1, parts: parsed.parts };
        messages.push(next);
        return send(next);
      }
      if (url.pathname === '/api/me/inbox') {
        const query = inboxQuerySchema.parse(Object.fromEntries(url.searchParams));
        const eligible = () =>
          messages
            .filter((m) => !readSeqs.has(m.seq) && (query.includeDelivered || !delivered.has(m.seq)))
            .sort((a, b) => a.seq - b.seq);
        if (eligible().length === 0 && query.wait > 0) await new Promise((resolve) => setTimeout(resolve, 30));
        const unread = query.peek ? [] : eligible().slice(0, query.limit);
        for (const message of unread) {
          delivered.add(message.seq);
          readSeqs.add(message.seq);
        }
        const remaining = eligible();
        const channels = [...new Set(remaining.map((m) => m.channel))].map((channel) => ({
          channel,
          count: remaining.filter((m) => m.channel === channel).length,
          latestSeq: Math.max(...remaining.filter((m) => m.channel === channel).map((m) => m.seq)),
        }));
        return send({
          messages: unread,
          more: remaining.length > 0,
          latestSeq: Math.max(0, ...messages.map((m) => m.seq)),
          newCount: remaining.length,
          channels,
          newest: remaining.at(-1) ?? null,
        });
      }
      if (url.pathname === '/api/me/delivered') {
        const { seqs } = deliveryRequestSchema.parse(body);
        for (const seq of seqs) delivered.add(seq);
        return send({
          deliveries: messages
            .filter((m) => seqs.includes(m.seq))
            .map((m) => ({ seq: m.seq, agent: agent.name, channel: m.channel, delivered: true, read: readSeqs.has(m.seq) })),
        });
      }
      if (url.pathname === '/api/channels') {
        if (request.method === 'POST') createChannelRequestSchema.parse(body);
        return send(request.method === 'POST' ? channel : [channel]);
      }
      if (url.pathname === '/api/channels/general/messages') {
        const after = Number(url.searchParams.get('after') ?? -1);
        const before = Number(url.searchParams.get('before') ?? Number.MAX_SAFE_INTEGER);
        const limit = Number(url.searchParams.get('limit') ?? 50);
        const found = messages.filter((m) => m.seq > after && m.seq < before);
        return send({
          messages: found.slice(0, limit),
          latestSeq: Math.max(0, ...messages.map((m) => m.seq)),
          more: found.length > limit,
        });
      }
      if (url.pathname.startsWith('/api/channels/general/')) return send(channel);
      if (url.pathname === '/api/tasks' && request.method === 'POST') {
        createTaskRequestSchema.parse(body);
        return send(currentTask);
      }
      if (url.pathname === '/api/tasks/task-1/status') {
        const parsed = taskStatusRequestSchema.parse(body);
        currentTask = { ...currentTask, status: { state: parsed.state, message: parsed.message ?? null, timestamp: 1 } };
        return send(currentTask);
      }
      if (url.pathname === '/api/tasks/task-1') return send({ ...currentTask, history: [message] });
      if (url.pathname === '/api/tasks') return send([currentTask]);
      if (url.pathname === '/api/me/activity') {
        activityRequestSchema.parse(body);
        return send(agent);
      }
      return send({ error: { code: 'NOT_FOUND', message: 'not found' } }, 404);
    })().catch(() => {
      response.writeHead(500);
      response.end('{}');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing listen address');
  try {
    await fetch(`http://127.0.0.1:${address.port}/api/health`);
  } catch (error) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (attempt < 20 && error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port')
      return fakeHub(attempt + 1);
    throw error;
  }
  cleanup.push(
    () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  );
  return {
    url: `http://127.0.0.1:${address.port}`,
    paths,
    registrations,
    bodies,
    publish: (next: Message) => {
      messages.push(next);
    },
  };
}

async function connect(
  url: string,
  overrides: Partial<SessionDeps> = {},
  clientInfo = { name: 'claude-code', version: '2.1.325' },
) {
  const home = await mkdtemp(join(tmpdir(), 'pool-mcp-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const config = readConfig({
    AGENTS_POOL_URL: url,
    AGENTS_POOL_HOME: home,
    AGENTS_POOL_NAME: 'codex-1',
    AGENTS_POOL_KIND: 'claude',
  });
  const mcp = createPoolMcpServer({
    config,
    pushEnv: {}, // Never deliver tests into the real parent session.
    socketFactory: () => {
      throw new Error('test socket disabled');
    },
    ...overrides,
  });
  const client = new Client(clientInfo);
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  cleanup.push(async () => {
    await client.close();
    await mcp.close();
  });
  return { client, config, mcp };
}

it('advertises and drives pool_schedule create, list and cancel through SDK transports', async () => {
  const hub = await fakeHub();
  const { client } = await connect(hub.url);
  const tools = await client.listTools();
  expect(tools.tools.find((tool) => tool.name === 'pool_schedule')?.inputSchema.properties).toHaveProperty('action');
  const call = (args: Record<string, unknown>) => client.callTool({ name: 'pool_schedule', arguments: args });
  const created = await call({
    action: 'create',
    to: '@claude-1',
    text: 'check work',
    data: { task: 42 },
    at: '2026-11-16T18:00:00+02:00',
    note: 'follow up',
  });
  expect(created).toMatchObject({ content: [{ text: expect.stringContaining('schedule schedule-1 pending') }] });
  expect(created).toMatchObject({ content: [{ text: expect.stringContaining('hub local:') }] });
  expect(hub.bodies).toContainEqual({
    trigger: { kind: 'at', at: '2026-11-16T18:00:00+02:00' },
    action: { kind: 'message', to: '@claude-1', parts: [{ text: 'check work' }, { data: { task: 42 } }] },
    note: 'follow up',
  });
  expect(await call({ action: 'create', to: '@claude-1', text: 'delay', inSeconds: 60, taskId: 'task-1' })).not.toHaveProperty(
    'isError',
    true,
  );
  expect(hub.bodies).toContainEqual({
    inSeconds: 60,
    action: { kind: 'message', to: '@claude-1', parts: [{ text: 'delay' }], taskId: 'task-1' },
  });
  expect(await call({ action: 'list' })).toMatchObject({ content: [{ text: expect.stringContaining('schedule-1') }] });
  expect(hub.paths).toContain('GET /api/schedules?status=pending&limit=50');
  await call({ action: 'list', status: 'all', limit: 5 });
  expect(hub.paths).toContain('GET /api/schedules?status=all&limit=5');
  expect(await call({ action: 'cancel', id: 'schedule-1' })).toMatchObject({
    content: [{ text: expect.stringContaining('canceled') }],
  });
  expect(hub.paths).toContain('DELETE /api/schedules/schedule-1');
  const count = hub.paths.length;
  for (const args of [
    { action: 'create', to: '@claude-1', text: 'missing time' },
    { action: 'create', to: '@claude-1', text: 'ambiguous', at: '2026-11-16T18:00:00Z', inSeconds: 1 },
    { action: 'create', to: '@claude-1', text: 'no offset', at: '2026-11-16T18:00:00' },
    { action: 'cancel' },
    { action: 'list', to: '@claude-1' },
  ])
    expect(await call(args)).toHaveProperty('isError', true);
  expect(hub.paths).toHaveLength(count);
});

it('drives join, send, inbox including wait, read, channels, tasks and status through SDK transports', async () => {
  const hub = await fakeHub();
  const timeouts: number[] = [];
  const hubClient = new HubClient(hub.url, fetch, (ms) => {
    timeouts.push(ms);
    return AbortSignal.timeout(ms);
  });
  const { client } = await connect(hub.url, { client: hubClient });
  const tools = await client.listTools();
  expect(tools.tools).toHaveLength(11);
  expect(tools.tools.find((tool) => tool.name === 'pool_task')?.inputSchema.properties).toHaveProperty('action');
  const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  expect(await call('pool_join')).toMatchObject({ content: [{ type: 'text', text: 'joined as @codex-1 (1 online)' }] });
  expect(await call('pool_send', { to: '#general', text: 'hello', data: { x: 1 } })).toMatchObject({
    content: [{ text: expect.stringContaining('sent #1 to #general') }],
  });
  expect(hub.bodies).toContainEqual({ to: '#general', parts: [{ text: 'hello' }, { data: { x: 1 } }] });
  expect(await call('pool_inbox')).toMatchObject({ content: [{ text: expect.stringContaining('#1 [#general] @codex-1') }] });
  expect(await call('pool_inbox', { wait: 3 })).toMatchObject({ content: [{ text: 'no new messages (latestSeq: 1)' }] });
  expect(hub.paths).toContain('GET /api/me/inbox?wait=3');
  expect(timeouts).toContain(13000);
  await call('pool_inbox', { wait: 80 });
  await call('pool_inbox', { wait: -2 });
  expect(hub.paths).toContain('GET /api/me/inbox?wait=50');
  expect(hub.paths).toContain('GET /api/me/inbox?wait=0');
  expect(timeouts).toContain(60000);
  expect(await call('pool_read', { seq: 1 })).toMatchObject({ content: [{ text: expect.stringContaining('hello') }] });
  expect(hub.paths).toContain('GET /api/messages/1');
  expect(await call('pool_channel', { action: 'create', name: 'general' })).toMatchObject({
    content: [{ text: '#general public 1 members · 0 unread' }],
  });
  for (const action of ['join', 'leave', 'invite'])
    expect(await call('pool_channel', { action, name: 'general', agent: 'claude-1' })).not.toHaveProperty('isError', true);
  expect(await call('pool_task', { action: 'create', to: '@claude-1', title: 'Build it', text: 'please' })).toMatchObject({
    content: [{ text: 'task task-1 SUBMITTED to @claude-1' }],
  });
  expect(await call('pool_task', { action: 'update', id: 'task-1', state: 'TASK_STATE_CANCELED' })).toMatchObject({
    content: [{ text: 'task task-1 CANCELED to @claude-1 · Build it' }],
  });
  expect(await call('pool_task', { action: 'get', id: 'task-1' })).toMatchObject({
    content: [{ text: expect.stringContaining('CANCELED') }],
  });
  expect(await call('pool_status', { activity: 'editing' })).toMatchObject({ content: [{ text: 'ok' }] });
  expect(await call('pool_read', {})).toMatchObject({ isError: true, content: [{ text: 'provide channel or seq' }] });
  expect(await call('pool_send', { to: 'invalid', text: '' })).toHaveProperty('isError', true);
});

it('auto-joins and reuses the saved token after a process restart', async () => {
  const hub = await fakeHub();
  const first = await connect(hub.url);
  expect(await first.client.callTool({ name: 'pool_who', arguments: {} })).toMatchObject({
    content: [{ text: '@codex-1 codex online' }],
  });
  await first.mcp.close();
  const second = await connect(hub.url, { config: first.config });
  expect(await second.client.callTool({ name: 'pool_who', arguments: {} })).not.toHaveProperty('isError', true);
  expect(hub.registrations).toEqual([undefined, `Bearer ${'t'.repeat(32)}`]);
  const third = await connect(hub.url);
  expect(await third.client.callTool({ name: 'pool_join', arguments: {} })).toMatchObject({
    isError: true,
    content: [{ text: '@codex-1 is taken; pick another name' }],
  });
});

it('keeps serving all tools when the hub is down', async () => {
  const hub = await fakeHub();
  const hubClient = new HubClient(hub.url, async () => {
    throw new TypeError('connection refused');
  });
  const { client } = await connect(hub.url, { client: hubClient });
  const calls = [
    { name: 'pool_join', arguments: {} },
    { name: 'pool_who', arguments: {} },
    { name: 'pool_send', arguments: { to: '#general', text: 'hello' } },
    { name: 'pool_inbox', arguments: { wait: 3 } },
    { name: 'pool_read', arguments: { seq: 1 } },
    { name: 'pool_channel', arguments: { action: 'list' } },
    { name: 'pool_task', arguments: { action: 'list' } },
    { name: 'pool_status', arguments: { activity: 'working' } },
  ];
  for (const call of calls)
    expect(await client.callTool(call)).toMatchObject({
      isError: true,
      content: [{ type: 'text', text: `agent-meetpoint hub not reachable at ${hub.url}; start it with: pnpm hub` }],
    });
  expect((await client.listTools()).tools).toHaveLength(11);
});

class ChannelSocket extends EventTarget {
  readyState = 1;
  send(data: unknown) {
    if (typeof data === 'string' && JSON.parse(data).type === 'session') {
      const event = new Event('message');
      Object.defineProperty(event, 'data', { value: JSON.stringify({ type: 'session.accepted', agent }) });
      this.dispatchEvent(event);
    }
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  emit(payload: Message) {
    this.emitEvent({ type: 'message.created', seq: payload.seq + 100, at: payload.createdAt, payload });
  }
  emitEvent(payload: PoolEvent) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', {
      value: JSON.stringify({
        type: 'event',
        event: payload,
      }),
    });
    this.dispatchEvent(event);
  }
}

const channelNotificationSchema = z.object({
  method: z.literal('notifications/claude/channel'),
  params: z.object({ content: z.string(), meta: z.record(z.string(), z.string()) }),
});

it('pushes a compact channel notification and records delivery without reading', async () => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const { client } = await connect(hub.url, { socketFactory: () => socket });
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  expect(client.getServerCapabilities()?.experimental).toHaveProperty('claude/channel');
  expect(client.getInstructions()).toContain('Successful pushes are marked delivered');
  await client.callTool({ name: 'pool_join', arguments: {} });
  const incoming = { ...message, from: 'claude-1', taskId: 'task-1' };
  hub.publish(incoming);
  const paths = [...hub.paths];
  vi.useFakeTimers();
  try {
    socket.emit(incoming);
    socket.emit(incoming);
    socket.emit(message); // Ignore our own messages.
    await vi.advanceTimersByTimeAsync(299);
    expect(notifications).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(notifications).toEqual([
      {
        method: 'notifications/claude/channel',
        params: {
          content: messageLine(incoming),
          meta: { from: 'claude-1', channel: 'general', seq: '1', task_id: 'task-1' },
        },
      },
    ]);
    expect(Object.keys(notifications[0]?.params.meta ?? {}).every((key) => /^[a-zA-Z0-9_]+$/.test(key))).toBe(true);
    socket.emit(incoming); // Dedupe also applies after a batch is sent.
    await vi.advanceTimersByTimeAsync(300);
    expect(notifications).toHaveLength(1);
    expect(hub.paths.filter((path) => path !== 'POST /api/me/delivered')).toEqual(paths);
  } finally {
    vi.useRealTimers();
  }
  expect(await client.callTool({ name: 'pool_inbox', arguments: {} })).toMatchObject({
    content: [{ text: 'no new messages (latestSeq: 1)' }],
  });
});

it('coalesces messages from multiple senders and channels into one notification', async () => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const { client, mcp } = await connect(hub.url, { socketFactory: () => socket });
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  await client.callTool({ name: 'pool_join', arguments: {} });
  vi.useFakeTimers();
  try {
    const first = { ...message, from: 'claude-1' };
    const second = { ...message, seq: 2, from: 'other-1', channel: 'work', taskId: 'task-2' };
    socket.emit(first);
    socket.emit(second);
    await vi.advanceTimersByTimeAsync(300);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.params).toEqual({
      content: `${messageLine(first)}\n${messageLine(second)}`,
      meta: {
        from: 'claude-1,other-1',
        channel: 'general,work',
        seq: '1,2',
        task_id: 'task-2',
      },
    });
    socket.emit({ ...first, seq: 3 });
    await mcp.close();
    await vi.advanceTimersByTimeAsync(300);
    expect(notifications).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it('pushes self-DM reminders while excluding other own sends', async () => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const { client } = await connect(hub.url, { socketFactory: () => socket });
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  await client.callTool({ name: 'pool_join', arguments: {} });
  vi.useFakeTimers();
  try {
    socket.emit(message);
    const self = { ...message, seq: 2, channel: 'dm:codex-1+codex-1', parts: [{ text: 'self reminder' }] };
    socket.emit(self);
    await vi.advanceTimersByTimeAsync(300);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.params.content).toBe(channelMessageLine(self));
    expect(notifications[0]?.params.meta.channel).toBe('DM');
  } finally {
    vi.useRealTimers();
  }
});

it.each(['AGENTS_POOL_CHANNEL', 'AGENTS_POOL_PUSH'])('disables all push when %s=0', async (flag) => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const post = vi.fn(async () => true);
  const { client } = await connect(hub.url, {
    config: readConfig({ AGENTS_POOL_URL: hub.url, AGENTS_POOL_NAME: 'codex-1', [flag]: '0' }),
    pushEnv: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/test-session.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'test-only-token' },
    postToSession: post,
    tokens: { get: async () => undefined, set: async () => {} },
    socketFactory: () => socket,
  });
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  expect(client.getServerCapabilities()?.experimental).toBeUndefined();
  await client.callTool({ name: 'pool_join', arguments: {} });
  vi.useFakeTimers();
  try {
    socket.emit({ ...message, from: 'claude-1' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(notifications).toHaveLength(0);
    expect(post).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])('prefers session push, preserves task questions, and never loops after success=%s', async (success) => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const post = vi.fn(async () => success);
  const warnings: string[] = [];
  const { client } = await connect(hub.url, {
    socketFactory: () => socket,
    pushEnv: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/test-session.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'test-only-token' },
    postToSession: post,
    warn: (text) => {
      warnings.push(text);
    },
  });
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  await client.callTool({ name: 'pool_join', arguments: {} });
  const incoming: Message = {
    ...message,
    from: 'claude-1',
    taskId: 'task-1',
    parts: [{ data: { kind: 'task.status', taskId: 'task-1', state: 'TASK_STATE_INPUT_REQUIRED' } }],
  };
  hub.publish(incoming);
  const paths = [...hub.paths];
  vi.useFakeTimers();
  try {
    socket.emit(incoming);
    socket.emit(incoming);
    socket.emit(message);
    socket.emitEvent({
      type: 'task.status',
      seq: 102,
      at: 0,
      payload: {
        taskId: 'task-1',
        by: 'claude-1',
        status: { state: 'TASK_STATE_INPUT_REQUIRED', timestamp: 0, message: [{ text: 'Which API should I use?' }] },
      },
    });
    await vi.advanceTimersByTimeAsync(300);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      { socket: '/tmp/test-session.sock', token: 'test-only-token' },
      expect.stringMatching(
        /^\[agents-pool\] #1 .*Task task-1 -> INPUT_REQUIRED: Which API should I use\?\nReply with pool_send or pool_task\.$/,
      ),
      undefined,
      expect.any(AbortSignal),
    );
    socket.emit(incoming);
    await vi.advanceTimersByTimeAsync(30000);
    expect(post).toHaveBeenCalledTimes(1);
    expect(notifications).toHaveLength(0);
    expect(hub.paths.filter((path) => path !== 'POST /api/me/delivered')).toEqual(paths);
    expect(warnings.join(' ')).not.toContain('test-only-token');
    expect(warnings.filter((text) => !text.includes('Claude session id unavailable'))).toHaveLength(success ? 0 : 1);
  } finally {
    vi.useRealTimers();
  }
  expect(await client.callTool({ name: 'pool_inbox', arguments: {} })).toMatchObject({
    content: [{ text: success ? 'no new messages (latestSeq: 1)' : expect.stringContaining('#1 ') }],
  });
  if (success)
    expect(await client.callTool({ name: 'pool_inbox', arguments: { includeDelivered: true } })).toMatchObject({
      content: [{ text: expect.stringContaining('#1 ') }],
    });
});

it('does not push to non-Claude clients even when messaging variables are present', async () => {
  const hub = await fakeHub();
  const socket = new ChannelSocket();
  const post = vi.fn(async () => true);
  const { client } = await connect(
    hub.url,
    {
      socketFactory: () => socket,
      pushEnv: { CLAUDE_CODE_MESSAGING_SOCKET: '/tmp/test-session.sock', CLAUDE_CODE_MESSAGING_TOKEN: 'test-only-token' },
      postToSession: post,
    },
    { name: 'codex', version: '2.1.325' },
  );
  const notifications: z.infer<typeof channelNotificationSchema>[] = [];
  client.setNotificationHandler(channelNotificationSchema, (notification) => {
    notifications.push(notification);
  });
  await client.callTool({ name: 'pool_join', arguments: {} });
  vi.useFakeTimers();
  try {
    socket.emit({ ...message, from: 'claude-1' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(post).not.toHaveBeenCalled();
    expect(notifications).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it('adds a compact non-consuming new-message footer to every pool tool, including handled errors', async () => {
  const hub = await fakeHub();
  const { client } = await connect(hub.url);
  hub.publish({ ...message, seq: 131, from: 'claude-1', parts: [{ text: 'First line\nKeep the second line out of peek' }] });
  const calls = [
    { name: 'pool_join', arguments: {} },
    { name: 'pool_bind', arguments: { sessionId: 'codex-1' } },
    { name: 'pool_alias', arguments: { action: 'list' } },
    { name: 'pool_who', arguments: {} },
    { name: 'pool_send', arguments: { to: '@claude-1', text: 'outgoing' } },
    { name: 'pool_status', arguments: { activity: 'testing' } },
    { name: 'pool_channel', arguments: { action: 'list' } },
    { name: 'pool_task', arguments: { action: 'get', id: 'task-1' } },
    { name: 'pool_schedule', arguments: { action: 'list' } },
    { name: 'pool_read', arguments: { seq: 1 } },
    { name: 'pool_inbox', arguments: { peek: true, wait: 3, limit: 1 } },
    { name: 'pool_read', arguments: {} },
  ];
  for (const call of calls) {
    const result = await client.callTool(call);
    const parsed = z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })) }).parse(result);
    const footer = parsed.content[0]?.text.split('\n').at(-1) ?? '';
    expect(footer).toMatch(/^inbox: \d+ new \(latest #131\)$/);
    expect(footer.length).toBeLessThan(80);
  }
  expect(hub.paths).toContain('GET /api/me/inbox?wait=3&limit=1&peek=true');
  const peek = await client.callTool({ name: 'pool_inbox', arguments: { peek: true, limit: 1 } });
  expect(peek).toMatchObject({ content: [{ text: expect.stringContaining('latestSeq: 131') }] });
  expect(peek).toMatchObject({ content: [{ text: expect.stringContaining('newest #131: First line') }] });
  expect(JSON.stringify(peek)).not.toContain('Keep the second line out of peek');
  const consumed = await client.callTool({ name: 'pool_inbox', arguments: {} });
  expect(consumed).toMatchObject({ content: [{ text: expect.stringContaining('#131 ') }] });
  expect(await client.callTool({ name: 'pool_who', arguments: {} })).toMatchObject({
    content: [{ text: '@codex-1 codex online' }],
  });
});

it('reads forward and reports a watermark without consuming or accepting conflicting cursors', async () => {
  const hub = await fakeHub();
  const { client } = await connect(hub.url);
  for (const seq of [1, 2, 3, 4]) hub.publish({ ...message, seq, from: 'claude-1' });
  const result = await client.callTool({ name: 'pool_read', arguments: { channel: 'general', after: 1, limit: 2 } });
  expect(result).toMatchObject({
    content: [
      {
        text: `${messageLine({ ...message, seq: 2, from: 'claude-1' })}\n${messageLine({ ...message, seq: 3, from: 'claude-1' })}\nlatestSeq: 4 (more)\ninbox: 4 new (latest #4)`,
      },
    ],
  });
  expect(hub.paths).toContain('GET /api/channels/general/messages?limit=2&after=1');
  const conflict = await client.callTool({ name: 'pool_read', arguments: { channel: 'general', before: 4, after: 1 } });
  expect(conflict).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('before and after') }] });
});

it('joins as soon as the MCP client initializes, without any pool tool call', async () => {
  const hub = await fakeHub();
  await connect(hub.url);
  await vi.waitFor(() => expect(hub.registrations).toHaveLength(1), { timeout: 2_000 });
});

it('stays lazy when AGENTS_POOL_AUTO_JOIN=0', async () => {
  const hub = await fakeHub();
  const home = await mkdtemp(join(tmpdir(), 'pool-mcp-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const config = readConfig({
    AGENTS_POOL_URL: hub.url,
    AGENTS_POOL_HOME: home,
    AGENTS_POOL_NAME: 'codex-1',
    AGENTS_POOL_KIND: 'claude',
    AGENTS_POOL_AUTO_JOIN: '0',
  });
  const lazy = await connect(hub.url, { config });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(hub.registrations).toHaveLength(0);
  await lazy.client.callTool({ name: 'pool_who', arguments: {} });
  expect(hub.registrations).toHaveLength(1);
});
