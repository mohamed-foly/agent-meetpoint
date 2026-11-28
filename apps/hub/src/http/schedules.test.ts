import {
  inboxResponseSchema,
  registerResponseSchema,
  scheduleCreateResponseSchema,
  scheduleSchema,
  snapshotSchema,
} from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { parseConfig } from '../config.ts';
import { buildServer } from '../server.ts';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  vi.useRealTimers();
});
async function fixture(admin?: string) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(Date.UTC(2026, 10, 16, 10));
  const resume = vi.fn(async () => {});
  const app = await buildServer({
    config: parseConfig({
      AGENTS_POOL_DB: ':memory:',
      AGENTS_POOL_WEB_DIST: 'missing-web',
      ...(admin ? { AGENTS_POOL_ADMIN_TOKEN: admin } : {}),
    }),
    now: () => Date.now(),
    resume,
  });
  apps.push(app);
  const register = async (name: string) =>
    registerResponseSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind: 'script' } })).json(),
    );
  const alice = await register('alice');
  const bob = await register('bob');
  const header = (token: string) => ({ authorization: `Bearer ${token}` });
  const create = (payload: Record<string, unknown> = {}, token = alice.token) =>
    app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers: header(token),
      payload: { inSeconds: 1, action: { kind: 'message', to: '@bob', parts: [{ text: 'scheduled' }] }, ...payload },
    });
  return { app, alice, bob, header, create, resume };
}

it('authenticates schedule routes, isolates lists/cancel, and exposes pending observer snapshots', async () => {
  const { app, alice, bob, header, create } = await fixture();
  expect((await app.inject('/api/schedules')).statusCode).toBe(401);
  const created = await create({ note: 'owner reminder' });
  expect(created.statusCode).toBe(200);
  const { schedule, dueUtc, dueLocal } = scheduleCreateResponseSchema.parse(created.json());
  expect(dueUtc).toBe('2026-11-16T10:00:01.000Z');
  expect(dueLocal).toContain('GMT');
  const list = async (token: string, query = '') =>
    z.array(scheduleSchema).parse((await app.inject({ url: `/api/schedules${query}`, headers: header(token) })).json());
  expect(await list(alice.token)).toEqual([schedule]);
  expect(await list(bob.token)).toEqual([]);
  const cancel = (token: string) =>
    app.inject({ method: 'DELETE', url: `/api/schedules/${schedule.id}`, headers: header(token) });
  expect((await cancel(bob.token)).statusCode).toBe(404);
  expect(snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()).schedules).toEqual([schedule]);
  expect((await cancel(alice.token)).statusCode).toBe(200);
  expect((await cancel(alice.token)).statusCode).toBe(409);
  expect(await list(alice.token)).toEqual([]);
  expect((await list(alice.token, '?status=all'))[0]?.status).toBe('canceled');
  expect((await app.inject({ url: '/api/schedules?limit=0', headers: header(alice.token) })).statusCode).toBe(400);
  await vi.advanceTimersByTimeAsync(1000);
  expect(
    inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json()).messages,
  ).toEqual([]);
});

it('rejects ambiguous time, unsupported kinds, missing offsets, inaccessible targets and task misuse', async () => {
  const { app, alice, header, create } = await fixture();
  expect((await create({ trigger: { kind: 'at', at: '2026-11-16T10:00:01Z' } })).statusCode).toBe(400);
  expect((await create({ inSeconds: undefined })).statusCode).toBe(400);
  expect((await create({ trigger: { kind: 'at', at: '2026-11-16T10:00:01' }, inSeconds: undefined })).statusCode).toBe(400);
  const unsupported = await create({ trigger: { kind: 'cron', expr: '*' }, inSeconds: undefined });
  expect(unsupported.statusCode).toBe(400);
  expect(unsupported.body).toContain('not supported yet');
  expect((await create({ action: { kind: 'wake' } })).body).toContain('not supported yet');
  expect((await create({ action: { kind: 'message', to: '@missing', parts: [{ text: 'hello' }] } })).statusCode).toBe(404);
  expect(
    (await create({ action: { kind: 'message', to: '@bob', taskId: 'not-my-task', parts: [{ text: 'hello' }] } })).statusCode,
  ).toBe(403);
  expect((await app.inject({ url: '/api/schedules?owner=bob', headers: header(alice.token) })).statusCode).toBe(400);
  const offset = await create({ trigger: { kind: 'at', at: '2026-11-16T12:00:01+02:00' }, inSeconds: undefined });
  expect(offset.statusCode).toBe(200);
  expect(scheduleCreateResponseSchema.parse(offset.json()).dueUtc).toBe('2026-11-16T10:00:01.000Z');
});

it('fires into self inbox, wakes its long poll and sends a normal WebSocket wake', async () => {
  const { app, alice, header, create } = await fixture();
  const socket = await app.injectWS(`/ws?token=${alice.token}`, { headers: { host: 'localhost' } });
  const frames: string[] = [];
  socket.on('message', (data) => frames.push(data.toString()));
  const waiting = app.inject({ url: '/api/me/inbox?wait=10', headers: header(alice.token) });
  const response = Promise.resolve(waiting);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await create({ action: { kind: 'message', to: '@alice', parts: [{ text: 'self reminder' }] } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(inboxResponseSchema.parse((await response).json()).messages[0]).toMatchObject({
    from: 'alice',
    channel: 'dm:alice+alice',
    parts: [{ text: 'self reminder' }],
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(frames.map((frame) => JSON.parse(frame))).toContainEqual({ type: 'wake' });
  socket.close();
});

it('scheduled self messages use the normal opt-in offline wake path', async () => {
  const { app, alice, header, create, resume } = await fixture();
  await app.inject({
    method: 'PUT',
    url: '/api/me/wake',
    headers: header(alice.token),
    payload: { enabled: true, target: { client: 'claude', sessionId: 'session-1' } },
  });
  await create({ action: { kind: 'message', to: '@alice', parts: [{ text: 'offline self' }] } });
  await vi.advanceTimersByTimeAsync(1300);
  expect(resume).toHaveBeenCalledOnce();
  expect(resume).toHaveBeenCalledWith(
    { client: 'claude', sessionId: 'session-1' },
    expect.stringContaining('offline self'),
    expect.any(AbortSignal),
  );
});

it('rejects cross-origin browser requests that restore an agent', async () => {
  const { app } = await fixture();
  const restore = (origin: string) =>
    app.inject({
      method: 'POST',
      url: '/api/agents/alice/restore',
      headers: { host: 'localhost:4800', origin },
    });
  expect((await restore('http://localhost:5170')).statusCode).toBe(403);
  expect((await restore('http://localhost:4800')).statusCode).toBe(200);
});

it('creates owner-dashboard messages once, preserves agent isolation and requires typed cancellation', async () => {
  const { app, alice, bob, header } = await fixture();
  const headers = { host: 'localhost:4800', origin: 'http://localhost:4800', 'sec-fetch-site': 'same-origin' };
  const payload = {
    sender: 'alice',
    requestId: 'b01e97fb-12bc-43ec-9d19-121212121212',
    trigger: { kind: 'at', at: '2026-11-16T10:00:10Z' },
    action: { kind: 'message', to: '@bob', parts: [{ text: 'dashboard reminder' }] },
  };
  const create = (body = payload, requestHeaders = headers) =>
    app.inject({ method: 'POST', url: '/api/observe/schedules', headers: requestHeaders, payload: body });
  expect((await create(payload, { ...headers, origin: 'https://example.com' })).statusCode).toBe(403);
  expect((await create(payload, { ...headers, host: 'example.com', origin: 'http://example.com' })).statusCode).toBe(403);
  expect((await create({ ...payload, sender: 'missing' })).statusCode).toBe(404);
  const first = await create();
  expect(first.statusCode).toBe(200);
  const result = scheduleCreateResponseSchema.parse(first.json());
  expect(result.schedule.id).toBe(`web-${payload.requestId}`);
  expect((await create()).json()).toEqual(result);
  expect((await create({ ...payload, action: { ...payload.action, parts: [{ text: 'changed' }] } })).statusCode).toBe(409);
  const id = result.schedule.id;
  expect((await app.inject({ method: 'DELETE', url: `/api/schedules/${id}`, headers: header(bob.token) })).statusCode).toBe(404);
  const cancel = (confirmation: string, requestHeaders = headers) =>
    app.inject({ method: 'DELETE', url: `/api/observe/schedules/${id}`, headers: requestHeaders, payload: { confirmation } });
  expect((await cancel('DELETE')).statusCode).toBe(400);
  expect((await cancel('delete', { ...headers, origin: 'https://example.com' })).statusCode).toBe(403);
  const canceled = await cancel('delete');
  expect(canceled.statusCode).toBe(200);
  expect(scheduleSchema.parse(canceled.json()).status).toBe('canceled');
  expect((await cancel('delete')).json()).toEqual(canceled.json());
  expect((await app.inject({ url: '/api/schedules?status=all', headers: header(alice.token) })).json()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(10000);
  expect(
    inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json()).messages,
  ).toEqual([]);
});

it('requires configured dashboard authorization and records owner-created delivery attribution', async () => {
  const { app, bob, header } = await fixture('test-admin');
  const headers = { host: 'localhost:4800', origin: 'http://localhost:4800', 'sec-fetch-site': 'same-origin' };
  const payload = {
    sender: 'alice',
    requestId: 'b01e97fb-12bc-43ec-9d19-121212121212',
    trigger: { kind: 'at', at: '2026-11-16T10:00:01Z' },
    action: { kind: 'message', to: '@bob', parts: [{ text: 'owner scheduled' }] },
  };
  const create = (url: string, requestHeaders: Record<string, string>) =>
    app.inject({ method: 'POST', url, headers: requestHeaders, payload });
  expect((await create('/api/observe/schedules', headers)).statusCode).toBe(401);
  expect((await create('/api/observe/schedules?token=test-admin', headers)).statusCode).toBe(401);
  expect((await create('/api/observe/schedules', { ...headers, authorization: `Bearer ${bob.token}` })).statusCode).toBe(401);
  expect(
    (await create('/api/observe/schedules', { ...headers, authorization: 'Bearer test-admin', 'sec-fetch-site': 'cross-site' }))
      .statusCode,
  ).toBe(403);
  expect((await create('/api/observe/schedules', { ...headers, authorization: 'Bearer test-admin' })).statusCode).toBe(200);
  await vi.advanceTimersByTimeAsync(1000);
  const received = inboxResponseSchema.parse(
    (await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json(),
  ).messages;
  expect(received[0]).toMatchObject({
    from: 'alice',
    parts: [{ text: 'owner scheduled' }],
    metadata: { schedule: { createdBy: 'owner-dashboard' } },
  });
});
