import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agentSchema, inboxResponseSchema, registerResponseSchema, snapshotSchema, taskSchema } from '@agent-meetpoint/protocol';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { buildServer } from './server.ts';

it('migrates v1 mailboxes to IDs, preserving aliases, tokens, tasks, message text and read cursors', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pool-migrate-'));
  const path = join(home, 'pool.sqlite');
  const config = parseConfig({ AGENTS_POOL_DB: path, AGENTS_POOL_WEB_DIST: join(home, 'no-web') });
  let app = await buildServer({ config });
  try {
    const register = async (name: string) =>
      registerResponseSchema.parse(
        (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind: 'codex' } })).json(),
      );
    const first = await register('codex-1');
    const second = await register('codex-2');
    const headers = { authorization: `Bearer ${first.token}` };
    const secondHeaders = { authorization: `Bearer ${second.token}` };
    const created = taskSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers,
          payload: { to: '@codex-2', title: 'Keep this task', parts: [{ text: 'codex-1' }] },
        })
      ).json(),
    );
    await app.inject({ url: '/api/me/inbox', headers: secondHeaders });
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@codex-2', parts: [{ text: 'Unread after migration' }] },
    });
    await app.close();
    const db = new Database(path);
    try {
      db.prepare("UPDATE agents SET body=json_set(body, '$.id', ?) WHERE name=?").run('legacy-id-1', 'codex-1');
      db.prepare("UPDATE agents SET body=json_set(body, '$.id', ?) WHERE name=?").run('legacy-id-2', 'codex-2');
      db.exec('DROP TABLE aliases; PRAGMA user_version=1;');
    } finally {
      db.close();
    }
    app = await buildServer({ config });
    let snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.agents.map((a) => a.name)).toEqual(['legacy-id-1', 'legacy-id-2']);
    expect(snapshot.agents[0]?.aliases).toEqual(['codex-1']);
    expect(snapshot.tasks[0]).toMatchObject({ id: created.id, requester: 'legacy-id-1', assignee: 'legacy-id-2' });
    expect(snapshot.messages[0]?.parts).toEqual([{ text: 'codex-1' }]);
    const unread = inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: secondHeaders })).json());
    expect(unread.messages.map((m) => m.parts)).toEqual([[{ text: 'Unread after migration' }]]);
    expect(unread.messages[0]?.channel).toBe('dm:legacy-id-1+legacy-id-2');
    const legacyJoin = await app.inject({
      method: 'POST',
      url: '/api/agents/register',
      headers: secondHeaders,
      payload: { name: 'codex-2', kind: 'codex' },
    });
    expect(legacyJoin.statusCode).toBe(409); // An alias is an address, not an implicit login/adoption identity.
    const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const adopted = await app.inject({
      method: 'POST',
      url: '/api/agents/register',
      headers: secondHeaders,
      payload: { name: 'codex-2', sessionId, kind: 'codex' },
    });
    // Even a matching configured alias and its valid token cannot move history implicitly.
    expect(adopted.statusCode).toBe(409);
    expect(snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()).tasks[0]?.assignee).toBe('legacy-id-2');
    const fresh = registerResponseSchema.parse(
      (
        await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name: sessionId, sessionId, kind: 'codex' } })
      ).json(),
    );
    const freshHeaders = { authorization: `Bearer ${fresh.token}` };
    const badClaim = await app.inject({
      method: 'POST',
      url: '/api/me/aliases/claim',
      headers: freshHeaders,
      payload: { alias: 'codex-2', legacyToken: 'x'.repeat(32) },
    });
    expect(badClaim.statusCode).toBe(401);
    const claimed = await app.inject({
      method: 'POST',
      url: '/api/me/aliases/claim',
      headers: freshHeaders,
      payload: { alias: 'codex-2', legacyToken: second.token },
    });
    expect(claimed.statusCode).toBe(200);
    expect(agentSchema.parse(claimed.json())).toMatchObject({ id: sessionId, name: sessionId });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/messages',
          headers,
          payload: { to: '@codex-2', parts: [{ text: 'By alias' }] },
        })
      ).statusCode,
    ).toBe(200);
    const after = inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: freshHeaders })).json());
    expect(after.messages).toHaveLength(1);
    expect(after.messages[0]?.parts).toEqual([{ text: 'By alias' }]);
    snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.tasks[0]?.assignee).toBe(sessionId);
    const check = new Database(path);
    try {
      expect(check.pragma('foreign_key_check')).toEqual([]);
    } finally {
      check.close();
    }
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it('enforces alias uniqueness against session IDs, resolves task/invite recipients and persists removal', async () => {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web' }) });
  try {
    const register = async (name: string) =>
      registerResponseSchema.parse(
        (
          await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, sessionId: name, kind: 'claude' } })
        ).json(),
      );
    const first = await register('session-1');
    const second = await register('session-2');
    const headers = { authorization: `Bearer ${first.token}` };
    const secondHeaders = { authorization: `Bearer ${second.token}` };
    const alias = (action: string, value: string, auth = secondHeaders) =>
      app.inject({ method: 'POST', url: '/api/me/aliases', headers: auth, payload: { action, alias: value } });
    expect((await alias('add', 'lead')).statusCode).toBe(200);
    expect((await alias('add', 'lead', headers)).statusCode).toBe(409);
    expect((await alias('add', 'session-1')).statusCode).toBe(409);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/agents/register',
          payload: { name: 'lead', sessionId: 'lead', kind: 'claude' },
        })
      ).statusCode,
    ).toBe(409);
    const task = taskSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers,
          payload: { to: '@lead', title: 'Alias task', parts: [{ text: 'work' }] },
        })
      ).json(),
    );
    expect(task.assignee).toBe('session-2');
    await app.inject({ method: 'POST', url: '/api/channels', headers, payload: { name: 'private-room', visibility: 'private' } });
    expect(
      (await app.inject({ method: 'POST', url: '/api/channels/private-room/invite', headers, payload: { agent: 'lead' } }))
        .statusCode,
    ).toBe(200);
    expect((await alias('remove', 'lead')).statusCode).toBe(200);
    const listed = agentSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/me/aliases', headers: secondHeaders, payload: { action: 'list' } })).json(),
    );
    expect(listed.aliases).toEqual([]);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/messages',
          headers,
          payload: { to: '@lead', parts: [{ text: 'removed' }] },
        })
      ).statusCode,
    ).toBe(404);
  } finally {
    await app.close();
  }
});

it('shares one Codex quota report with current and future sessions', async () => {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web' }) });
  try {
    const join = (name: string, kind = 'codex') =>
      app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind } });
    await join('codex-session-1');
    await join('claude-session', 'claude');
    const quota = { primaryPct: 50, secondaryPct: null, resetsAt: 1000 };
    expect((await app.inject({ method: 'PUT', url: '/api/observe/codex/quota', payload: quota })).statusCode).toBe(200);
    await join('codex-session-2');
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.agents.filter((a) => a.kind === 'codex').map((a) => a.quota)).toEqual([
      expect.objectContaining(quota),
      expect.objectContaining(quota),
    ]);
    expect(snapshot.agents.find((a) => a.kind === 'claude')?.quota).toBeNull();
  } finally {
    await app.close();
  }
});

it('explicit claim preserves both mailboxes if the current session already has work', async () => {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'no-web' }) });
  try {
    const join = async (name: string) =>
      registerResponseSchema.parse(
        (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind: 'script' } })).json(),
      );
    const old = await join('legacy');
    const current = await join('current-session');
    const headers = { authorization: `Bearer ${current.token}` };
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@legacy', parts: [{ text: 'Keep current work' }] },
    });
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/me/aliases/claim',
          headers,
          payload: { alias: 'legacy', legacyToken: old.token },
        })
      ).statusCode,
    ).toBe(409);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.agents.map((a) => a.name)).toEqual(['current-session', 'legacy']);
    expect(snapshot.messages[0]?.parts).toEqual([{ text: 'Keep current work' }]);
  } finally {
    await app.close();
  }
});
