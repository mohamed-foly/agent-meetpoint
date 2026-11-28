import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentSchema, registerResponseSchema, type SessionIdentity, wsServerFrameSchema } from '@agent-meetpoint/protocol';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { readConfig } from '../../../mcp/src/config.ts';
import { PoolSession } from '../../../mcp/src/session.ts';
import { parseConfig } from '../config.ts';
import { rekeyAgents } from '../db/rekey.ts';
import { buildServer } from '../server.ts';
import { clientSessionKey, createSessionRegistry } from './sessions.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
const identity: SessionIdentity = { client: 'claude-code', host: 'host-a', sessionId: 'claude-session', pid: 10, startedAt: 10 };

it('keys actual host/client/session, replaces older processes and prevents stale reconnect takeover', () => {
  const registry = createSessionRegistry();
  const old = vi.fn();
  const fresh = vi.fn();
  const stale = vi.fn();
  expect(clientSessionKey('agent', { ...identity, host: 'HOST-A' })).toBe(clientSessionKey('agent', identity));
  expect(clientSessionKey('agent', { client: 'claude-code', pid: 10, startedAt: 10 })).toBeUndefined();
  expect(registry.claim('agent', identity, 'old', old)).toBe(true);
  expect(registry.claim('agent', { ...identity, pid: 20, startedAt: 20 }, 'fresh', fresh)).toBe(true);
  expect(old).toHaveBeenCalledOnce();
  registry.release('agent', identity, 'old');
  expect(registry.claim('agent', identity, 'stale', stale)).toBe(false);
  expect(stale).toHaveBeenCalledOnce();
  expect(fresh).not.toHaveBeenCalled();
  registry.release('agent', { ...identity, pid: 20, startedAt: 20 }, 'fresh');
  expect(registry.claim('agent', identity, 'stale-again', stale)).toBe(false);
  expect(registry.claim('agent', { ...identity, pid: 20, startedAt: 20 }, 'fresh', fresh)).toBe(true);
  expect(registry.claim('agent', { ...identity, pid: 30, startedAt: 30 }, 'newest', vi.fn())).toBe(true);
  expect(fresh).toHaveBeenCalledOnce();
  expect(registry.claim('agent', { ...identity, sessionId: 'other-session' }, 'other', vi.fn())).toBe(true);
  expect(registry.claim('agent', { ...identity, host: 'other-host' }, 'other-host', vi.fn())).toBe(true);
  expect(registry.claim('different-agent', identity, 'other-agent', vi.fn())).toBe(true);
});

async function fixture(database = ':memory:', name = 'claude-session') {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: database, AGENTS_POOL_WEB_DIST: 'missing-web' }) });
  cleanup.push(() => app.close());
  const register = async (value: string) =>
    registerResponseSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name: value, kind: 'claude' } })).json(),
    );
  const owner = await register(name);
  const sender = await register('sender');
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });
  const send = (text: string, token = sender.token, to = `@${name}`) =>
    app.inject({ method: 'POST', url: '/api/messages', headers: headers(token), payload: { to, parts: [{ text }] } });
  const read = async (address = name) =>
    agentSchema.parse((await app.inject({ url: `/api/agents/${address}`, headers: headers(sender.token) })).json());
  return { app, owner, sender, headers, send, read };
}

async function listeningFixture(attempt = 0): Promise<Awaited<ReturnType<typeof fixture>> & { url: string }> {
  const current = await fixture();
  const url = await current.app.listen({ host: '127.0.0.1', port: 0 });
  try {
    await fetch(new URL('/api/health', url));
  } catch (error) {
    await current.app.close();
    if (attempt < 20 && error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port')
      return listeningFixture(attempt + 1);
    throw error;
  }
  return { ...current, url };
}

it('two MCP clients for one actual session leave one pusher and exactly one incoming push', async () => {
  const { owner, send, read, url } = await listeningFixture();
  const make = (startedAt: number) => {
    const push = vi.fn(async () => {});
    const inactive = vi.fn();
    const session = new PoolSession({
      config: readConfig({ AGENTS_POOL_URL: url, AGENTS_POOL_KIND: 'claude', AGENTS_POOL_NAME: owner.agent.name }),
      host: 'host-a',
      now: () => startedAt,
      notifyChannel: push,
      onInactive: inactive,
      tokens: { get: async () => owner.token, set: async () => {} },
      warn: () => {},
    });
    session.setPushClient({ CLAUDE_CODE_SESSION_ID: owner.agent.name }, { name: 'claude-code', version: '2.1.325' });
    cleanup.push(() => session.shutdown());
    return { session, push, inactive };
  };
  const first = make(10);
  await first.session.ensureJoined();
  await expect.poll(async () => (await read()).connections?.length).toBe(1);
  const second = make(20);
  await second.session.ensureJoined();
  await expect.poll(() => first.inactive.mock.calls.length).toBe(1);
  expect(first.inactive).toHaveBeenCalledWith('superseded');
  await expect.poll(async () => (await read()).connections?.length).toBe(1);
  expect((await read()).connections?.[0]?.startedAt).toBe(20);
  await send('incoming');
  await expect.poll(() => second.push.mock.calls.length).toBe(1);
  expect(first.push).not.toHaveBeenCalled();
  await send('own outgoing', owner.token, '@sender');
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(second.push).toHaveBeenCalledOnce();
  expect(first.push).not.toHaveBeenCalled();
});

async function socket(app: FastifyInstance, token: string, session: SessionIdentity) {
  const ws = await app.injectWS(`/ws?token=${token}`, { headers: { host: 'localhost' } });
  const frames: ReturnType<typeof wsServerFrameSchema.parse>[] = [];
  ws.on('message', (data) => frames.push(wsServerFrameSchema.parse(JSON.parse(data.toString()))));
  ws.send(JSON.stringify({ type: 'session', session }));
  cleanup.push(() => ws.close());
  await expect.poll(() => frames.some((frame) => frame.type === 'session.accepted')).toBe(true);
  return { ws, frames };
}

it('keeps different sessions sharing an agent active and warns, with one delivery per connection', async () => {
  const { app, owner, send, read } = await fixture();
  const warn = vi.spyOn(app.log, 'warn');
  const first = await socket(app, owner.token, identity);
  const second = await socket(app, owner.token, { ...identity, pid: 20, startedAt: 20, sessionId: 'other-session' });
  expect((await read()).connections).toHaveLength(2);
  expect(warn).toHaveBeenCalledWith({ agent: owner.agent.name }, 'Multiple live sessions share this agent name and inbox');
  await send('both sessions');
  for (const current of [first, second])
    await expect
      .poll(() => current.frames.filter((frame) => frame.type === 'event' && frame.event.type === 'message.created').length)
      .toBe(1);
  expect(first.frames.some((frame) => frame.type === 'superseded')).toBe(false);
  expect(second.frames.some((frame) => frame.type === 'superseded')).toBe(false);
});

it('refreshes canonical identity after live rekey and never forwards ordinary own sends or aliases', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'pool-rekey-push-'));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'pool.sqlite');
  const { app, owner, headers, send, read } = await fixture(path, 'legacy-lead');
  const { frames } = await socket(app, owner.token, identity);
  await send('before rekey', owner.token, '@sender');
  const db = new Database(path);
  try {
    db.pragma('foreign_keys = ON');
    db.transaction(() => rekeyAgents(db, new Map([['legacy-lead', 'actual-session']])))();
  } finally {
    db.close();
  }
  await send('own after rekey', owner.token, '@sender');
  await expect.poll(() => frames.some((frame) => frame.type === 'identity' && frame.agent.name === 'actual-session')).toBe(true);
  expect((await read('actual-session')).connections).toHaveLength(1);
  expect(frames.filter((frame) => frame.type === 'event' && frame.event.type === 'message.created')).toEqual([]);
  await send('incoming after rekey'); // The old name is now an alias.
  await expect
    .poll(() => frames.filter((frame) => frame.type === 'event' && frame.event.type === 'message.created').length)
    .toBe(1);
  await app.inject({
    method: 'POST',
    url: '/api/me/aliases',
    headers: headers(owner.token),
    payload: { action: 'add', alias: 'lead-alias' },
  });
  await expect
    .poll(() => frames.some((frame) => frame.type === 'identity' && frame.agent.aliases?.includes('lead-alias')))
    .toBe(true);
});

it('requires re-registration when explicit mailbox adoption invalidates an old socket token', async () => {
  const { app, owner, headers, send } = await fixture(':memory:', 'legacy-lead');
  await send('legacy history', owner.token, '@sender');
  const legacy = await socket(app, owner.token, identity);
  const fresh = registerResponseSchema.parse(
    (
      await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name: 'fresh-session', kind: 'claude' } })
    ).json(),
  );
  const response = await app.inject({
    method: 'POST',
    url: '/api/me/aliases/claim',
    headers: headers(fresh.token),
    payload: { alias: 'legacy-lead', legacyToken: owner.token },
  });
  expect(response.statusCode).toBe(200);
  await expect.poll(() => legacy.frames.some((frame) => frame.type === 'reauthenticate')).toBe(true);
  await expect.poll(() => legacy.ws.readyState).toBe(3);
});
