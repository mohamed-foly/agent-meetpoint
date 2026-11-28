import { agentSchema, inboxResponseSchema, registerResponseSchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { parseConfig } from '../config.ts';
import { buildServer } from '../server.ts';
import type { resumeTarget } from './wake.ts';

const apps: FastifyInstance[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  vi.useRealTimers();
});

async function setup() {
  const resume = vi.fn<typeof resumeTarget>(async () => {});
  const app = await buildServer({
    config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'pool-no-web-dist' }),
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
  const send = (text: string) =>
    app.inject({
      method: 'POST',
      url: '/api/messages',
      headers: header(alice.token),
      payload: { to: '@bob', parts: [{ text }] },
    });
  const target = { client: 'codex', threadId: 'thread-1', url: 'ws://127.0.0.1:4810' };
  const wake = (enabled: boolean, selected: unknown = target) =>
    app.inject({ method: 'PUT', url: '/api/me/wake', headers: header(bob.token), payload: { enabled, target: selected } });
  return { app, resume, bob, header, send, wake, target };
}

it('wakes only opted-in offline agents, batches messages, and records delivery without reading', async () => {
  const { app, resume, bob, header, send, wake, target } = await setup();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await send('disabled by default');
  await vi.advanceTimersByTimeAsync(500);
  expect(resume).not.toHaveBeenCalled();
  expect(agentSchema.parse((await wake(true)).json()).wake).toEqual({ enabled: true, target });
  await send('first');
  await send('second');
  await vi.advanceTimersByTimeAsync(299);
  expect(resume).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(resume).toHaveBeenCalledOnce();
  expect(resume.mock.calls[0]).toEqual([target, expect.stringMatching(/first[\s\S]*second/), expect.any(AbortSignal)]);
  const inbox = inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json());
  expect(inbox.messages).toHaveLength(1);
  const recovery = inboxResponseSchema.parse(
    (await app.inject({ url: '/api/me/inbox?includeDelivered=true', headers: header(bob.token) })).json(),
  );
  expect(recovery.messages).toHaveLength(2);
  expect(resume.mock.calls[0]?.[1]).not.toContain('pool_inbox');
  await send('disable before dispatch');
  await wake(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(resume).toHaveBeenCalledOnce();
});

it('leaves failed wake messages in the default inbox without retrying the failed batch', async () => {
  const { app, resume, bob, header, send, wake } = await setup();
  resume.mockRejectedValueOnce(new Error('unreachable'));
  await wake(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await send('keep this');
  await vi.advanceTimersByTimeAsync(300);
  await vi.advanceTimersByTimeAsync(10000);
  expect(resume).toHaveBeenCalledOnce();
  expect(
    inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: header(bob.token) })).json()).messages[0]?.parts,
  ).toEqual([{ text: 'keep this' }]);
});

it('validates targets, supports Claude fallback, and cancels pending dispatch on shutdown', async () => {
  const { app, resume, send, wake } = await setup();
  expect((await wake(true, { client: 'codex', threadId: 'thread', url: 'ws://example.com' })).statusCode).toBe(400);
  expect((await app.inject({ method: 'PUT', url: '/api/me/wake', payload: { enabled: true, target: null } })).statusCode).toBe(
    401,
  );
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const target = { client: 'claude', sessionId: 'session-123' };
  await wake(true, target);
  await send('Claude wake');
  await vi.advanceTimersByTimeAsync(300);
  expect(resume).toHaveBeenCalledWith(target, expect.stringContaining('Claude wake'), expect.any(AbortSignal));
  await send('cancel on close');
  await app.close();
  apps.splice(apps.indexOf(app), 1);
  await vi.advanceTimersByTimeAsync(500);
  expect(resume).toHaveBeenCalledOnce();
});

it('skips wake if a live connection opens before the batch is dispatched', async () => {
  const { app, resume, bob, send, wake } = await setup();
  await wake(true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  await send('already connected');
  const socket = await app.injectWS(`/ws?token=${bob.token}`, { headers: { host: 'localhost' } });
  await vi.advanceTimersByTimeAsync(300);
  expect(resume).not.toHaveBeenCalled();
  socket.close();
});
