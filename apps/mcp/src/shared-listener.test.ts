import { eventSchema, registerResponseSchema, snapshotSchema } from '@agent-meetpoint/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { Codex, Rpc, type Wire } from '../../codex-bridge/src/codex.ts';
import { SharedBridge } from '../../codex-bridge/src/shared.ts';
import { parseConfig } from '../../hub/src/config.ts';
import { buildServer } from '../../hub/src/server.ts';
import { readConfig } from './config.ts';
import { HubClient } from './hub-client.ts';
import { createPoolMcpServer } from './server.ts';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const close of cleanup.splice(0).reverse()) await close();
});
const requestSchema = z.object({
  id: z.number().optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
type Request = z.infer<typeof requestSchema>;

async function child(app: Awaited<ReturnType<typeof buildServer>>) {
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(new Headers(options?.headers));
    const body = typeof options?.body === 'string' ? options.body : undefined;
    const response = await app.inject({
      method: options?.method === 'POST' ? 'POST' : 'GET',
      url: url.pathname,
      headers,
      ...(body ? { payload: body } : {}),
    });
    return new Response(response.body, { status: response.statusCode, headers: { 'Content-Type': 'application/json' } });
  };
  const tokens = new Map<string, string>();
  const mcp = createPoolMcpServer({
    config: readConfig({ AGENTS_POOL_KIND: 'codex' }),
    pushEnv: {},
    client: new HubClient('http://hub', fetcher),
    tokens: {
      get: async (_url, key) => tokens.get(key),
      set: async (_url, key, token) => {
        tokens.set(key, token);
      },
    },
    socketFactory: () => {
      throw new Error('No live sockets in this test');
    },
  });
  const client = new Client({ name: 'codex', version: '0.167.0' });
  const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
  await mcp.connect(serverTransport);
  await client.connect(clientTransport);
  cleanup.push(async () => {
    await client.close();
    await mcp.close();
  });
  return client;
}

class Listener implements Wire {
  requests: Request[] = [];
  children: Map<string, Client>;
  ownerNotifications: { method: string; params: unknown }[] = [];
  bridgeNotifications: string[] = [];
  statusCalls = new Map<string, number>();
  readyAfter = new Map<string, number>();
  private line: (line: string) => void = () => {};
  constructor(children: Map<string, Client>) {
    this.children = children;
  }
  listen(line: (line: string) => void) {
    this.line = line;
  }
  close() {}
  notify(method: string, params: unknown) {
    // Real app-server startup status is private to the owning TUI connection.
    if (method === 'mcpServer/startupStatus/updated') {
      this.ownerNotifications.push({ method, params });
      return;
    }
    this.bridgeNotifications.push(method);
    this.line(JSON.stringify({ method, params }));
  }
  addThread(threadId: string, client: Client, broadcastStarted = true, readyAfter = 1) {
    this.children.set(threadId, client);
    this.readyAfter.set(threadId, readyAfter);
    this.notify('mcpServer/startupStatus/updated', { threadId, name: 'agents-pool', status: 'ready' });
    if (broadcastStarted) this.notify('thread/started', { thread: { id: threadId, name: 'Late thread' } });
  }
  send(text: string) {
    const request = requestSchema.parse(JSON.parse(text));
    this.requests.push(request);
    if (request.id === undefined) return;
    void this.reply(request).then((result) => this.line(JSON.stringify({ id: request.id, result })));
  }
  private async reply(request: Request): Promise<unknown> {
    if (request.method === 'initialize') {
      this.notify('remoteControl/status/changed', { status: 'disabled' });
      return {};
    }
    if (request.method === 'mcpServer/tool/call') {
      const params = z
        .object({
          threadId: z.string(),
          server: z.literal('agents-pool'),
          tool: z.literal('pool_bind'),
          arguments: z.object({ sessionId: z.string() }),
        })
        .parse(request.params);
      const child = this.children.get(params.threadId);
      if (!child) throw new Error('Unknown child');
      return child.callTool({ name: params.tool, arguments: params.arguments });
    }
    if (request.method === 'thread/loaded/list') return { data: [...this.children.keys()], nextCursor: null };
    if (request.method === 'mcpServerStatus/list') {
      const id = z.string().parse(request.params?.threadId);
      const count = (this.statusCalls.get(id) ?? 0) + 1;
      this.statusCalls.set(id, count);
      return {
        data: [{ name: 'agents-pool', runtimeStatus: count >= (this.readyAfter.get(id) ?? 1) ? 'connected' : 'starting' }],
        nextCursor: null,
      };
    }
    if (request.method === 'thread/read') return { thread: { id: request.params?.threadId, name: 'Thread label', turns: [] } };
    if (request.method === 'turn/start') return { turn: { id: 'new-turn', status: 'inProgress' } };
    if (request.method === 'turn/steer') return { turnId: request.params?.expectedTurnId };
    return {};
  }
}

it('binds two MCP children on one listener; aliases route to the correct thread, with rename and disconnect', async () => {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web' }) });
  cleanup.push(() => app.close());
  const firstId = '11111111-1111-4111-8111-111111111111';
  const secondId = '22222222-2222-4222-8222-222222222222';
  const first = await child(app);
  const second = await child(app);
  const unbound = await first.callTool({ name: 'pool_who', arguments: {} });
  expect(unbound).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('not bound yet') }] });
  const listener = new Listener(
    new Map([
      [firstId, first],
      [secondId, second],
    ]),
  );
  const rpc = new Rpc(listener);
  cleanup.push(async () => rpc.close());
  const codex = new Codex(rpc);
  const connected = vi.fn(async (id: string, value: boolean) => {
    const response = await app.inject({ method: 'PUT', url: `/api/agents/${id}/connection`, payload: { connected: value } });
    expect(response.statusCode).toBe(200);
  });
  let beforeProfile: (() => Promise<void>) | undefined;
  const shared = new SharedBridge(
    {
      connected,
      profile: async (id, displayName) => {
        await beforeProfile?.();
        expect((await app.inject({ method: 'PUT', url: `/api/agents/${id}/profile`, payload: { displayName } })).statusCode).toBe(
          200,
        );
      },
    },
    () => {},
  );
  cleanup.push(async () => shared.stop());
  shared.attach(rpc, codex);
  await rpc.initialize();
  for (const threadId of [firstId, secondId])
    listener.notify('mcpServer/startupStatus/updated', { threadId, name: 'agents-pool', status: 'ready' });
  expect(listener.bridgeNotifications).not.toContain('mcpServer/startupStatus/updated');
  await shared.discover();
  let snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  expect(snapshot.agents.map((a) => [a.id, a.name]).sort()).toEqual([
    [firstId, firstId],
    [secondId, secondId],
  ]);
  expect(await second.callTool({ name: 'pool_alias', arguments: { action: 'add', alias: 'reviewer' } })).not.toHaveProperty(
    'isError',
    true,
  );
  expect(await first.callTool({ name: 'pool_alias', arguments: { action: 'add', alias: 'reviewer' } })).toHaveProperty(
    'isError',
    true,
  );
  expect(await first.callTool({ name: 'pool_alias', arguments: { action: 'add', alias: secondId } })).toHaveProperty(
    'isError',
    true,
  );
  const rebound = await first.callTool({ name: 'pool_bind', arguments: { sessionId: secondId } });
  expect(rebound).toMatchObject({ isError: true });
  snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  shared.snapshot(snapshot);
  const startSeq = snapshot.lastEventSeq;
  expect(await first.callTool({ name: 'pool_send', arguments: { to: '@reviewer', text: 'Please review' } })).not.toHaveProperty(
    'isError',
    true,
  );
  snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  vi.useFakeTimers();
  for (const event of snapshot.events.filter((e) => e.seq > startSeq)) shared.event(event);
  await vi.advanceTimersByTimeAsync(300);
  const turns = listener.requests.filter((r) => r.method === 'turn/start');
  expect(turns).toHaveLength(1);
  expect(turns[0]?.params?.threadId).toBe(secondId);
  expect(snapshot.messages.at(-1)?.channel).toBe(`dm:${firstId}+${secondId}`);
  vi.useRealTimers();
  await shared.notification('thread/name/updated', { threadId: secondId, threadName: 'Reviewer label' });
  const directory = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  expect(directory.agents.find((a) => a.name === secondId)?.displayName).toBe('Reviewer label');
  shared.event(
    eventSchema.parse({
      type: 'agent.rename',
      seq: snapshot.lastEventSeq + 10,
      at: 1,
      payload: { agent: secondId, displayName: 'Dashboard label' },
    }),
  );
  expect(listener.requests).toContainEqual(
    expect.objectContaining({ method: 'thread/name/set', params: { threadId: secondId, name: 'Dashboard label' } }),
  );
  await shared.notification('thread/closed', { threadId: secondId });
  expect(connected).toHaveBeenCalledWith(secondId, false);
  await shared.disconnect();
  expect(connected).toHaveBeenCalledWith(firstId, false);
  // Reconnect discovers both pre-existing children without requiring a new ready notification.
  shared.attach(rpc, codex);
  await shared.discover();
  expect(listener.requests.filter((r) => r.method === 'mcpServer/tool/call')).toHaveLength(4);
  // Closing a thread while its bind is awaiting a hub write must not revive presence.
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  beforeProfile = () => {
    entered.resolve();
    return release.promise;
  };
  const binding = shared.notification('thread/started', { thread: { id: firstId, name: 'Reopened' } });
  await entered.promise;
  await shared.notification('thread/closed', { threadId: firstId });
  release.resolve();
  await binding;
  expect(connected.mock.calls.filter(([id]) => id === firstId).at(-1)).toEqual([firstId, false]);
});

it('uses the inherited Claude session id, with the configured name as an alias', async () => {
  let body: unknown;
  const mcp = createPoolMcpServer({
    config: readConfig({ AGENTS_POOL_KIND: 'claude', AGENTS_POOL_NAME: 'claude-lead' }),
    pushEnv: { CLAUDE_CODE_SESSION_ID: 'claude-session' },
    tokens: { get: async () => undefined, set: async () => {} },
    client: new HubClient('http://hub', async (_url, options) => {
      body = JSON.parse(String(options?.body));
      return Response.json(
        registerResponseSchema.parse({
          agent: {
            id: 'claude-session',
            name: 'claude-session',
            kind: 'claude',
            card: { description: '', version: '', skills: [] },
            presence: 'offline',
            activity: null,
            activityAt: null,
            createdAt: 0,
            lastSeenAt: null,
          },
          token: 't'.repeat(32),
        }),
      );
    }),
    socketFactory: () => {
      throw new Error('No sockets');
    },
  });
  const client = new Client({ name: 'claude-code', version: '2.1.325' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await mcp.connect(a);
  await client.connect(b);
  cleanup.push(async () => {
    await client.close();
    await mcp.close();
  });
  expect(await client.callTool({ name: 'pool_bind', arguments: { sessionId: 'claude-session' } })).not.toHaveProperty(
    'isError',
    true,
  );
  expect(body).toMatchObject({ name: 'claude-session', sessionId: 'claude-session', kind: 'claude' });
});

async function lateFixture() {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web' }) });
  cleanup.push(() => app.close());
  const listener = new Listener(new Map());
  const rpc = new Rpc(listener);
  cleanup.push(async () => rpc.close());
  const logs: string[] = [];
  const shared = new SharedBridge(
    {
      profile: async (id, displayName) => {
        expect((await app.inject({ method: 'PUT', url: `/api/agents/${id}/profile`, payload: { displayName } })).statusCode).toBe(
          200,
        );
      },
      connected: async (id, connected) => {
        expect(
          (await app.inject({ method: 'PUT', url: `/api/agents/${id}/connection`, payload: { connected } })).statusCode,
        ).toBe(200);
      },
    },
    (line) => logs.push(line),
  );
  cleanup.push(async () => {
    await shared.disconnect();
    shared.stop();
  });
  await rpc.initialize();
  shared.attach(rpc, new Codex(rpc));
  shared.snapshot(snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()));
  expect(await shared.discover()).toBe(0);
  return { app, listener, shared, logs };
}

it('binds a late broadcast thread after bounded MCP startup retries without receiving owner-only startup status', async () => {
  const { app, listener, logs } = await lateFixture();
  const client = await child(app);
  listener.addThread('late-session', client, true, 2);
  await vi.waitFor(() => expect(logs).toContain('Bound Codex session late-session'));
  expect(listener.statusCalls.get('late-session')).toBe(2);
  expect(listener.ownerNotifications).toHaveLength(1);
  expect(listener.bridgeNotifications).not.toContain('mcpServer/startupStatus/updated');
  expect(listener.requests).toContainEqual(
    expect.objectContaining({
      method: 'mcpServer/tool/call',
      params: {
        threadId: 'late-session',
        server: 'agents-pool',
        tool: 'pool_bind',
        arguments: { sessionId: 'late-session' },
      },
    }),
  );
  const joined = await client.callTool({ name: 'pool_join', arguments: { name: 'A free text name that is ignored' } });
  expect(joined).not.toHaveProperty('isError', true);
  const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  expect(snapshot.agents.map((a) => [a.id, a.name, a.aliases])).toEqual([['late-session', 'late-session', []]]);
});

it('recovers a silent resume through the unbound MCP hub event and coalesces discovery requests', async () => {
  const { app, listener, shared, logs } = await lateFixture();
  const client = await child(app);
  listener.addThread('resumed-session', client, false, 2);
  expect(listener.bridgeNotifications).not.toContain('thread/started');
  for (let i = 0; i < 2; i++) {
    expect(await client.callTool({ name: 'pool_join', arguments: { name: 'Free text before binding' } })).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('binding requested, retry in a few seconds') }],
    });
  }
  const pending = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
  const requests = pending.events.filter((e) => e.type === 'codex.bindingRequested');
  expect(requests).toHaveLength(2);
  // Deliver exactly the events emitted by the real endpoint, as observer SSE does.
  for (const event of requests) shared.event(event);
  await vi.waitFor(() => expect(logs).toContain('Bound Codex session resumed-session'));
  expect(listener.requests.filter((r) => r.method === 'thread/loaded/list').length).toBeLessThanOrEqual(3);
  expect(await client.callTool({ name: 'pool_join', arguments: {} })).not.toHaveProperty('isError', true);
  expect(
    (await app.inject({ method: 'POST', url: '/api/codex/binding-request', payload: { threadId: 'forbidden-extra' } }))
      .statusCode,
  ).toBe(400);
});

it('binds an unknown thread on a name broadcast and stops retrying after the readiness deadline', async () => {
  const { app, listener, shared, logs } = await lateFixture();
  listener.addThread('named-session', await child(app), false);
  await shared.notification('thread/name/updated', { threadId: 'named-session', threadName: 'Renamed before binding' });
  expect(logs).toContain('Bound Codex session named-session');
  listener.addThread('never-ready', await child(app), false, Number.POSITIVE_INFINITY);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const binding = shared.notification('thread/started', { thread: { id: 'never-ready' } });
  const failure = expect(binding).rejects.toThrow('not ready within 30s');
  await vi.advanceTimersByTimeAsync(30_000);
  await failure;
  expect(logs.some((line) => line.includes('Bind failed for never-ready:') && line.includes('30s'))).toBe(true);
  const calls = listener.statusCalls.get('never-ready');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(listener.statusCalls.get('never-ready')).toBe(calls);
  expect(
    listener.requests.filter((r) => r.method === 'mcpServer/tool/call' && r.params?.threadId === 'never-ready'),
  ).toHaveLength(0);
});
