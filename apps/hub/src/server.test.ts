import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  agentSchema,
  channelSchema,
  eventSchema,
  healthSchema,
  historyResponseSchema,
  inboxResponseSchema,
  messageSchema,
  registerResponseSchema,
  snapshotSchema,
  taskSchema,
  taskWithHistorySchema,
  wsServerFrameSchema,
} from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { z } from 'zod';
import { parseConfig } from './config.ts';
import { buildServer } from './server.ts';

const apps = new Set<FastifyInstance>();
const testRoot = fileURLToPath(new URL('./', import.meta.url));
const cleanups: (() => void)[] = [];
afterEach(async () => {
  await Promise.all([...apps].map((app) => app.close()));
  apps.clear();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function fixture(database = ':memory:') {
  let clock = 1_700_000_000_000;
  let id = 0;
  const app = await buildServer({
    config: parseConfig({ AGENTS_POOL_DB: database, AGENTS_POOL_WEB_DIST: join(testRoot, 'pool-no-web-dist') }),
    now: () => clock,
    newId: () => `id-${++id}`,
  });
  apps.add(app);
  const register = async (name: string) => {
    const response = await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind: 'script' } });
    expect(response.statusCode).toBe(200);
    return registerResponseSchema.parse(response.json());
  };
  const alice = await register('alice');
  const bob = await register('bob');
  const header = (token: string) => ({ authorization: `Bearer ${token}` });
  const send = (text: string, to = '@bob', token = alice.token) =>
    app.inject({ method: 'POST', url: '/api/messages', headers: header(token), payload: { to, parts: [{ text }] } });
  const inbox = async (token = bob.token, query = '') => {
    const response = await app.inject({ url: `/api/me/inbox${query}`, headers: header(token) });
    expect(response.statusCode).toBe(200);
    return inboxResponseSchema.parse(response.json());
  };
  return {
    app,
    alice,
    bob,
    register,
    header,
    send,
    inbox,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('hub REST', () => {
  it('queues tasks before registration and delivers the durable queue to the claimed name', async () => {
    const directory = mkdtempSync(join(testRoot, 'queued-task-'));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const database = join(directory, 'pool.sqlite');
    const { app, alice, bob, header } = await fixture(database);
    const create = (to: string) =>
      app.inject({
        method: 'POST',
        url: '/api/tasks',
        headers: header(alice.token),
        payload: { to, title: 'Queued work', parts: [{ text: 'Read this after joining' }] },
      });
    const queued = taskSchema.parse((await create('@new-worker')).json());
    expect((await create('@bob')).statusCode).toBe(200);
    expect(
      inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json()).messages,
    ).toHaveLength(2);
    await app.close();
    apps.delete(app);
    const reopened = await buildServer({
      config: parseConfig({ AGENTS_POOL_DB: database, AGENTS_POOL_WEB_DIST: join(testRoot, 'pool-no-web-dist') }),
    });
    apps.add(reopened);
    const response = await reopened.inject({
      method: 'POST',
      url: '/api/agents/register',
      payload: { name: 'new-worker', kind: 'codex' },
    });
    expect(response.statusCode).toBe(200);
    const worker = registerResponseSchema.parse(response.json());
    expect(worker.agent.reserved).not.toBe(true);
    const inbox = inboxResponseSchema.parse(
      (await reopened.inject({ url: '/api/me/inbox', headers: header(worker.token) })).json(),
    );
    expect(inbox.messages).toHaveLength(2);
    expect(inbox.messages[0]).toMatchObject({ taskId: queued.id, parts: [{ text: 'Read this after joining' }] });
    expect(
      taskWithHistorySchema.parse(
        (await reopened.inject({ url: `/api/tasks/${queued.id}`, headers: header(worker.token) })).json(),
      ).assignee,
    ).toBe('new-worker');
    expect(
      (await reopened.inject({ method: 'POST', url: '/api/agents/register', payload: { name: 'new-worker', kind: 'codex' } }))
        .statusCode,
    ).toBe(409);
  });

  it('gets one full visible message without consuming inbox and hides private message existence', async () => {
    const { app, alice, bob, header, send, inbox, register } = await fixture();
    const outsider = await register('outsider');
    const message = messageSchema.parse((await send('x'.repeat(3000))).json());
    const read = (seq: string, token: string) => app.inject({ url: `/api/messages/${seq}`, headers: header(token) });
    expect(messageSchema.parse((await read(String(message.seq), bob.token)).json())).toEqual(message);
    expect((await inbox()).messages[0]).toEqual(message);
    expect((await read(String(message.seq), outsider.token)).statusCode).toBe(404);
    expect((await read('999999', alice.token)).statusCode).toBe(404);
    expect((await read('bad', alice.token)).statusCode).toBe(400);
    expect((await app.inject(`/api/messages/${message.seq}`)).statusCode).toBe(401);
    await app.inject({
      method: 'POST',
      url: '/api/channels',
      headers: header(alice.token),
      payload: { name: 'public-room', visibility: 'public' },
    });
    const publicMessage = messageSchema.parse((await send('public', '#public-room')).json());
    expect((await read(String(publicMessage.seq), outsider.token)).statusCode).toBe(200);
  });

  it('auto-joins public channels on send and receives later messages, but does not join private channels', async () => {
    const { app, alice, bob, header, send, inbox } = await fixture();
    for (const visibility of ['public', 'private']) {
      await app.inject({
        method: 'POST',
        url: '/api/channels',
        headers: header(alice.token),
        payload: { name: `${visibility}-room`, visibility },
      });
    }
    expect((await send('join on send', '#public-room', bob.token)).statusCode).toBe(200);
    await send('response', '#public-room');
    expect((await inbox()).messages.map((message) => message.parts)).toEqual([[{ text: 'response' }]]);
    expect((await send('blocked', '#private-room', bob.token)).statusCode).toBe(403);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.channels.find((channel) => channel.name === 'public-room')?.members).toContainEqual({
      agent: 'bob',
      role: 'member',
    });
    expect(snapshot.channels.find((channel) => channel.name === 'private-room')?.members).toEqual([
      { agent: 'alice', role: 'owner' },
    ]);
  });

  it('validates quota updates and emits them in observer events and decorated agent snapshots', async () => {
    const { app, alice, header } = await fixture();
    const quota = { primaryPct: 91, secondaryPct: 20, resetsAt: 1700000000000 };
    const update = (payload: { primaryPct: number; secondaryPct: number; resetsAt: number }) =>
      app.inject({ method: 'PUT', url: '/api/agents/alice/quota', payload });
    expect((await update({ ...quota, primaryPct: 101 })).statusCode).toBe(400);
    expect(agentSchema.parse((await update(quota)).json()).quota).toMatchObject(quota);
    expect(
      agentSchema.parse((await app.inject({ url: '/api/agents/alice', headers: header(alice.token) })).json()).quota,
    ).toMatchObject(quota);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.events.at(-1)).toMatchObject({ type: 'agent.quota', payload: { agent: 'alice', quota } });
    expect(snapshot.agents.find((agent) => agent.name === 'alice')?.quota).toMatchObject(quota);
  });
  it('serves health and card, authenticates registration updates and rejects token theft', async () => {
    const { app, alice, header } = await fixture();
    expect(healthSchema.parse((await app.inject('/api/health')).json()).ok).toBe(true);
    expect((await app.inject('/.well-known/agent-card.json')).json()).toMatchObject({
      name: 'agent-meetpoint',
      capabilities: { streaming: true },
    });
    expect((await app.inject('/api/agents')).statusCode).toBe(401);
    const register = (headers = {}) =>
      app.inject({
        method: 'POST',
        url: '/api/agents/register',
        headers,
        payload: { name: 'alice', kind: 'codex', card: { description: 'Updated' } },
      });
    expect((await register()).statusCode).toBe(409);
    const updated = registerResponseSchema.parse((await register(header(alice.token))).json());
    expect(updated.token).toBe(alice.token);
    expect(updated.agent.card.description).toBe('Updated');
    expect((await app.inject({ url: '/api/agents', headers: header('wrong') })).statusCode).toBe(401);
  });

  it('delivers direct messages once, excludes own sends and advances only returned channel cursors', async () => {
    const { app, alice, bob, header, send, inbox } = await fixture();
    const first = messageSchema.parse((await send('one')).json());
    expect(first.channel).toBe('dm:alice+bob');
    await app.inject({
      method: 'POST',
      url: '/api/channels',
      headers: header(alice.token),
      payload: { name: 'general', visibility: 'public', members: ['bob'] },
    });
    await send('two', '#general');
    await send('three');
    const page = await inbox(bob.token, '?limit=1');
    expect(page.messages.map((m) => m.parts)).toEqual([[{ text: 'one' }]]);
    expect(page.more).toBe(true);
    const channels = z
      .array(channelSchema)
      .parse((await app.inject({ url: '/api/channels', headers: header(bob.token) })).json());
    expect(channels.find((c) => c.name === 'general')?.unread).toBe(1);
    expect((await inbox()).messages.map((m) => m.parts)).toEqual([[{ text: 'two' }], [{ text: 'three' }]]);
    expect((await inbox()).messages).toEqual([]);
    expect((await inbox(alice.token)).messages).toEqual([]);
    const history = historyResponseSchema.parse(
      (
        await app.inject({
          url: `/api/channels/${encodeURIComponent(first.channel)}/messages?before=${first.seq + 1}`,
          headers: header(bob.token),
        })
      ).json(),
    );
    expect(history.messages).toEqual([first]);
  });

  it('wakes a long poll promptly and times out an empty poll', async () => {
    const { send, inbox } = await fixture();
    const started = Date.now();
    const pending = inbox(undefined, '?wait=5');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await send('wake up');
    expect((await pending).messages).toHaveLength(1);
    expect(Date.now() - started).toBeLessThan(1000);
    const timeout = Date.now();
    expect((await inbox(undefined, '?wait=5')).messages).toEqual([]);
    expect(Date.now() - timeout).toBeGreaterThanOrEqual(4900);
    expect(Date.now() - timeout).toBeLessThan(6000);
  }, 10_000);

  it('hides private channels and messages until invited and refuses direct membership changes', async () => {
    const { app, alice, bob, header, send } = await fixture();
    const response = await app.inject({
      method: 'POST',
      url: '/api/channels',
      headers: header(alice.token),
      payload: { name: 'secret', visibility: 'private' },
    });
    expect(response.statusCode).toBe(200);
    await send('private', '#secret');
    const list = () => app.inject({ url: '/api/channels', headers: header(bob.token) });
    expect((await list()).json()).toEqual([]);
    const read = () => app.inject({ url: '/api/channels/secret/messages', headers: header(bob.token) });
    expect((await read()).statusCode).toBe(403);
    expect((await send('intruder', '#secret', bob.token)).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/channels/secret/join', headers: header(bob.token) })).statusCode).toBe(
      403,
    );
    await app.inject({
      method: 'POST',
      url: '/api/channels/secret/invite',
      headers: header(alice.token),
      payload: { agent: 'bob' },
    });
    expect(z.array(channelSchema).parse((await list()).json())).toHaveLength(1);
    expect(historyResponseSchema.parse((await read()).json()).messages).toHaveLength(1);
    await send('direct');
    expect(
      (await app.inject({ method: 'POST', url: '/api/channels/dm:alice+bob/leave', headers: header(bob.token) })).statusCode,
    ).toBe(403);
  });

  it('runs the task state machine with artifacts, history and system inbox messages', async () => {
    const { app, alice, bob, header, inbox } = await fixture();
    const task = taskSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers: header(alice.token),
          payload: { to: '@bob', title: 'Build it', parts: [{ text: 'Instructions' }] },
        })
      ).json(),
    );
    const initial = await inbox(bob.token);
    expect(initial.messages).toHaveLength(2);
    const status = (state: string, token = bob.token, artifact?: { name: string; parts: { text: string }[] }) =>
      app.inject({
        method: 'POST',
        url: `/api/tasks/${task.id}/status`,
        headers: header(token),
        payload: { state, message: [{ text: `Note for ${state}` }], ...(artifact ? { artifact } : {}) },
      });
    expect((await status('TASK_STATE_COMPLETED')).statusCode).toBe(409);
    expect((await status('TASK_STATE_WORKING', alice.token)).statusCode).toBe(403);
    for (const state of ['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_WORKING', 'TASK_STATE_COMPLETED']) {
      const response = await status(
        state,
        bob.token,
        state === 'TASK_STATE_COMPLETED' ? { name: 'result', parts: [{ text: 'Done' }] } : undefined,
      );
      expect(response.statusCode).toBe(200);
      expect(taskSchema.parse(response.json()).status.state).toBe(state);
      const notification = await inbox(alice.token);
      expect(notification.messages).toHaveLength(1);
      expect(notification.messages[0]?.parts).toEqual([
        {
          data: {
            kind: 'task.status',
            taskId: task.id,
            title: task.title,
            state,
            artifactName: state === 'TASK_STATE_COMPLETED' ? 'result' : null,
          },
        },
        { text: `Note for ${state}` },
        ...(state === 'TASK_STATE_COMPLETED' ? [{ text: 'Artifact: result' }] : []),
      ]);
    }
    expect((await status('TASK_STATE_WORKING')).statusCode).toBe(409);
    const full = taskWithHistorySchema.parse(
      (await app.inject({ url: `/api/tasks/${task.id}`, headers: header(alice.token) })).json(),
    );
    expect(full.history).toHaveLength(6);
    expect(full.artifacts[0]?.name).toBe('result');
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.events.filter((e) => e.type === 'task.status')).toHaveLength(4);
    expect(snapshot.events.filter((e) => e.type === 'task.artifact')).toHaveLength(1);
  });

  it('enforces bytes, rate windows and strict schemas', async () => {
    const { app, alice, header, send, advance } = await fixture();
    const oversized = await send('é'.repeat(34_000));
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json().error.code).toBe('TOO_LARGE');
    const extra = await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers: header(alice.token),
      payload: { to: '@bob', parts: [{ text: 'hi' }], unknown: true },
    });
    expect(extra.statusCode).toBe(400);
    expect(extra.json().error.code).toBe('VALIDATION');
    expect((await app.inject({ url: '/api/me/inbox?unknown=1', headers: header(alice.token) })).statusCode).toBe(400);
    for (let i = 0; i < 60; i++) expect((await send(`send ${i}`)).statusCode).toBe(200);
    expect((await send('limited')).json().error.code).toBe('RATE_LIMITED');
    advance(10_000);
    expect((await send('new window')).statusCode).toBe(200);
  });

  it('rolls back channel creation and its events when a send fails', async () => {
    const { app, alice, header } = await fixture();
    const response = await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers: header(alice.token),
      payload: { to: '@bob', parts: [{ text: 'wrong task' }], taskId: 'missing' },
    });
    expect(response.statusCode).toBe(403);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.channels).toEqual([]);
    expect(snapshot.messages).toEqual([]);
    expect(snapshot.events.map((e) => e.type)).toEqual(['agent.joined', 'agent.joined']);
  });

  it('guards observers and dashboard assets, serves SPA paths, and preserves API 404s', async () => {
    const directory = mkdtempSync(join(testRoot, '.agents-pool-static-'));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    writeFileSync(join(directory, 'index.html'), '<html>Pool dashboard</html>');
    mkdirSync(join(directory, 'assets'));
    writeFileSync(join(directory, 'assets', 'app-hash.js'), 'console.log("public bundle");');
    writeFileSync(join(directory, 'app.js'), 'console.log("pool");');
    const app = await buildServer({
      config: parseConfig({
        AGENTS_POOL_DB: ':memory:',
        AGENTS_POOL_ADMIN_TOKEN: 'admin-secret',
        AGENTS_POOL_WEB_DIST: directory,
      }),
    });
    apps.add(app);
    expect((await app.inject('/api/observe/snapshot')).statusCode).toBe(401);
    expect((await app.inject('/api/observe/stream')).statusCode).toBe(401);
    expect((await app.inject('/')).statusCode).toBe(401);
    expect((await app.inject('/app.js')).statusCode).toBe(401);
    expect((await app.inject('/assets/app-hash.js')).body).toContain('public bundle');
    expect((await app.inject('/assets/missing.js')).statusCode).toBe(404);
    expect((await app.inject('/?token=admin-secret')).body).toContain('Pool dashboard');
    expect((await app.inject('/nested/route?token=admin-secret')).body).toContain('Pool dashboard');
    expect((await app.inject('/app.js?token=admin-secret')).body).toContain('console.log');
    expect(
      (await app.inject({ url: '/api/observe/snapshot', headers: { authorization: 'Bearer admin-secret' } })).statusCode,
    ).toBe(200);
    const missing = await app.inject('/api/missing?token=admin-secret');
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
  });

  it('persists agents, channels, tasks, artifacts, messages and read cursors on restart', async () => {
    const directory = mkdtempSync(join(testRoot, '.agents-pool-test-'));
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
    const database = join(directory, 'pool.sqlite');
    const { app, alice, bob, header, send, inbox } = await fixture(database);
    await send('read before restart');
    expect((await inbox()).messages).toHaveLength(1);
    await send('unread after restart');
    const task = taskSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers: header(alice.token),
          payload: { to: '@bob', title: 'Durable task', parts: [{ text: 'Start' }] },
        })
      ).json(),
    );
    await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/status`,
      headers: header(bob.token),
      payload: { state: 'TASK_STATE_WORKING' },
    });
    await app.inject({
      method: 'POST',
      url: `/api/tasks/${task.id}/status`,
      headers: header(bob.token),
      payload: { state: 'TASK_STATE_COMPLETED', artifact: { name: 'saved', parts: [{ text: 'artifact' }] } },
    });
    await app.close();
    apps.delete(app);
    const restarted = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: database }) });
    apps.add(restarted);
    const snapshot = snapshotSchema.parse((await restarted.inject('/api/observe/snapshot?archived=include')).json());
    expect(snapshot.agents).toHaveLength(2);
    expect(snapshot.channels).toHaveLength(1);
    expect(snapshot.tasks[0]?.artifacts[0]?.name).toBe('saved');
    const response = inboxResponseSchema.parse(
      (await restarted.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json(),
    );
    expect(response.messages[0]?.parts).toEqual([{ text: 'unread after restart' }]);
    expect(response.messages).toHaveLength(3);
  });
});

async function streamEvents(url: string, headers: Record<string, string> = {}) {
  const abort = new AbortController();
  const response = await fetch(url, { headers, signal: abort.signal });
  expect(response.status).toBe(200);
  if (!response.body) throw new Error('Missing SSE body');
  const reader = response.body.getReader();
  let buffer = '';
  const decoder = new TextDecoder();
  return {
    close: () => abort.abort(),
    async next(type: string) {
      while (true) {
        const boundary = buffer.indexOf('\n\n');
        if (boundary >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block.split('\n').find((line) => line.startsWith('data: '));
          if (data) {
            const event = eventSchema.parse(JSON.parse(data.slice(6)));
            expect(block).toContain(`event: ${event.type}`);
            expect(block).toContain(`id: ${event.seq}`);
            if (event.type === type) return event;
          }
          continue;
        }
        const chunk = await reader.read();
        if (chunk.done) throw new Error('SSE ended');
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    },
  };
}

describe('hub realtime', () => {
  it('streams messages immediately and replays missed events with Last-Event-ID', async () => {
    const { app, send } = await fixture();
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const stream = await streamEvents(`${address}/api/observe/stream`);
    try {
      const next = stream.next('message.created');
      const start = Date.now();
      await send('live');
      const event = await next;
      expect(Date.now() - start).toBeLessThan(100);
      stream.close();
      const missed = messageSchema.parse((await send('missed')).json());
      const replay = await streamEvents(`${address}/api/observe/stream`, { 'Last-Event-ID': String(event.seq) });
      try {
        const replayed = await replay.next('message.created');
        expect(replayed.payload).toEqual(missed);
      } finally {
        replay.close();
      }
    } finally {
      stream.close();
    }
  });

  it('tracks multiple sockets, activity, channel privacy, wake frames and final disconnect', async () => {
    const { app, alice, bob, header, send } = await fixture();
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const sockets: WebSocket[] = [];
    const connect = async () => {
      const socket = new WebSocket(`${address.replace('http:', 'ws:')}/ws?token=${bob.token}`);
      sockets.push(socket);
      const frames: z.infer<typeof wsServerFrameSchema>[] = [];
      socket.on('message', (data) => frames.push(wsServerFrameSchema.parse(JSON.parse(data.toString()))));
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('error', reject);
      });
      return { socket, frames };
    };
    const readBob = async () =>
      agentSchema.parse((await app.inject({ url: '/api/agents/bob', headers: header(alice.token) })).json());
    try {
      const first = await connect();
      const second = await connect();
      const identity = { client: 'codex', pid: 123, startedAt: 1700000000000, threadId: 'thread-1' };
      first.socket.send(JSON.stringify({ type: 'session', session: identity }));
      second.socket.send(JSON.stringify({ type: 'session', session: { ...identity, pid: 124 } }));
      await expect.poll(async () => (await readBob()).connections?.length).toBe(2);
      expect((await readBob()).connections).toContainEqual(identity);
      await expect
        .poll(() =>
          first.frames.some(
            (frame) =>
              frame.type === 'event' && frame.event.type === 'agent.connections' && frame.event.payload.connections.length === 2,
          ),
        )
        .toBe(true);
      await expect.poll(async () => (await readBob()).presence).toBe('online');
      expect(first.frames[0]).toMatchObject({ type: 'hello', agent: 'bob' });
      first.socket.send(JSON.stringify({ type: 'activity', text: 'Working now' }));
      await expect.poll(async () => (await readBob()).activity).toBe('Working now');
      await expect.poll(() => first.frames.some((f) => f.type === 'event' && f.event.type === 'agent.activity')).toBe(true);
      await send('wake');
      await expect.poll(() => first.frames.some((f) => f.type === 'wake')).toBe(true);
      await app.inject({
        method: 'POST',
        url: '/api/channels',
        headers: header(alice.token),
        payload: { name: 'hidden', visibility: 'private' },
      });
      await send('hidden', '#hidden');
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        first.frames.some(
          (f) => f.type === 'event' && f.event.type === 'message.created' && f.event.payload.channel === 'hidden',
        ),
      ).toBe(false);
      first.socket.close();
      await new Promise<void>((resolve) => first.socket.once('close', () => resolve()));
      expect((await readBob()).presence).toBe('online');
      await expect.poll(async () => (await readBob()).connections?.length).toBe(1);
      second.socket.close();
      await new Promise<void>((resolve) => second.socket.once('close', () => resolve()));
      await expect.poll(async () => (await readBob()).presence).toBe('offline');
      expect((await readBob()).connections).toEqual([]);
      const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
      const presences = snapshot.events.filter((e) => e.type === 'agent.presence').map((e) => e.payload.presence);
      expect(presences).toEqual(['online', 'offline']);
    } finally {
      for (const socket of sockets) socket.terminate();
    }
  });

  it('aborts an HTTP long poll and remains usable; closes active realtime connections without hanging', async () => {
    const { app, bob, header, send, inbox } = await fixture();
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const controller = new AbortController();
    const pending = fetch(`${address}/api/me/inbox?wait=50`, { headers: header(bob.token), signal: controller.signal });
    const rejection = expect(pending).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 30));
    controller.abort();
    await rejection;
    // A fetch rejection is local; allow its TCP close to reach the server before the next send.
    await new Promise((resolve) => setTimeout(resolve, 30));
    await send('after abort');
    expect((await inbox()).messages).toHaveLength(1);
    const stream = await streamEvents(`${address}/api/observe/stream`);
    const socket = new WebSocket(`${address.replace('http:', 'ws:')}/ws?token=${bob.token}`);
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    const start = Date.now();
    await app.close();
    apps.delete(app);
    stream.close();
    socket.terminate();
    expect(Date.now() - start).toBeLessThan(1000);
  });
});
