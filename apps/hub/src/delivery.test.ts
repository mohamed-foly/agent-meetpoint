import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  deliveryResponseSchema,
  historyResponseSchema,
  inboxResponseSchema,
  messageSchema,
  registerResponseSchema,
  snapshotSchema,
} from '@agent-meetpoint/protocol';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { buildServer } from './server.ts';

async function fixture(path = ':memory:') {
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: path, AGENTS_POOL_WEB_DIST: 'missing-web' }) });
  const register = async (name: string) =>
    registerResponseSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name, kind: 'script' } })).json(),
    );
  const alice = await register('alice');
  const bob = await register('bob');
  const headers = { authorization: `Bearer ${bob.token}` };
  const send = async (text: string) =>
    messageSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/messages',
          headers: { authorization: `Bearer ${alice.token}` },
          payload: { to: '@bob', parts: [{ text }] },
        })
      ).json(),
    );
  const inbox = async (query = '') =>
    inboxResponseSchema.parse((await app.inject({ url: `/api/me/inbox${query}`, headers })).json());
  return { app, headers, send, inbox };
}

it('marks successful deliveries without reading, recovers them explicitly, and preserves failed gaps', async () => {
  const { app, headers, send, inbox } = await fixture();
  try {
    const failed = await send('not delivered');
    const pushed = await send('delivered');
    const receipt = await app.inject({ method: 'POST', url: '/api/me/delivered', headers, payload: { seqs: [pushed.seq] } });
    expect(receipt.statusCode).toBe(200);
    expect(deliveryResponseSchema.parse(receipt.json()).deliveries).toEqual([
      { seq: pushed.seq, agent: 'bob', channel: pushed.channel, delivered: true, read: false },
    ]);
    const peek = await inbox('?peek=true');
    expect(peek.latestSeq).toBe(pushed.seq);
    expect(peek.newest?.seq).toBe(failed.seq);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.deliveries).toContainEqual({
      seq: failed.seq,
      agent: 'bob',
      channel: failed.channel,
      delivered: false,
      read: false,
    });
    expect((await inbox()).messages.map((m) => m.seq)).toEqual([failed.seq]);
    expect((await inbox('?includeDelivered=true')).messages.map((m) => m.seq)).toEqual([pushed.seq]);
    expect((await inbox()).messages).toEqual([]);
    const read = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(read.deliveries?.every((d) => d.delivered && d.read)).toBe(true);
    expect((await app.inject({ method: 'POST', url: '/api/me/delivered', headers, payload: { seqs: [9999] } })).statusCode).toBe(
      404,
    );
  } finally {
    await app.close();
  }
});

it('peeks counts with limit and wait without advancing delivery or read cursors', async () => {
  const { app, headers, send, inbox } = await fixture();
  try {
    const before = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()).lastEventSeq;
    const waiting = inbox('?peek=true&wait=3&limit=1');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const first = await send('first line\nrest');
    const awakened = await waiting;
    expect(awakened.messages).toEqual([]);
    expect(awakened.newCount).toBe(1);
    expect(awakened.latestSeq).toBe(first.seq);
    const second = await send('newest');
    const peek = await inbox('?peek=true&wait=3&limit=1');
    expect(peek).toMatchObject({
      messages: [],
      newCount: 2,
      latestSeq: second.seq,
      newest: second,
      channels: [{ channel: second.channel, count: 2, latestSeq: second.seq }],
    });
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.deliveries?.every((d) => !d.delivered && !d.read)).toBe(true);
    expect(snapshot.events.filter((e) => e.seq > before && e.type === 'message.delivery')).toHaveLength(0);
    expect((await inbox('?limit=1')).messages.map((m) => m.seq)).toEqual([first.seq]);
    expect((await inbox('?peek=true&limit=1')).newCount).toBe(1);
    expect((await inbox()).messages.map((m) => m.seq)).toEqual([second.seq]);
    const latest = await inbox('?peek=true');
    expect(latest.newCount).toBe(0);
    expect(latest.latestSeq).toBe(second.seq);
    expect((await inbox('?peek=true&wait=0')).newest).toBeNull();
    expect((await app.inject({ url: '/api/me/inbox?peek=invalid', headers })).statusCode).toBe(400);
  } finally {
    await app.close();
  }
});

it('reports previously delivered messages as read when a later inbox read advances the channel prefix', async () => {
  const { app, headers, send, inbox } = await fixture();
  try {
    const pushed = await send('pushed but unread');
    await app.inject({ method: 'POST', url: '/api/me/delivered', headers, payload: { seqs: [pushed.seq] } });
    const later = await send('new message');
    expect((await inbox()).messages.map((m) => m.seq)).toEqual([later.seq]);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    const event = snapshot.events.filter((event) => event.type === 'message.delivery').at(-1);
    expect(event?.payload.deliveries).toContainEqual({
      seq: pushed.seq,
      agent: 'bob',
      channel: pushed.channel,
      delivered: true,
      read: true,
    });
  } finally {
    await app.close();
  }
});

it('pages forward ascending with a stable channel watermark and rejects conflicting cursors', async () => {
  const { app, headers, send } = await fixture();
  try {
    const first = await send('one');
    const second = await send('two');
    const third = await send('three');
    const fourth = await send('four');
    const history = async (query: string) =>
      historyResponseSchema.parse(
        (await app.inject({ url: `/api/channels/${encodeURIComponent(first.channel)}/messages?${query}`, headers })).json(),
      );
    expect(await history(`after=${first.seq}&limit=2`)).toEqual({ messages: [second, third], latestSeq: fourth.seq, more: true });
    expect(await history(`after=${third.seq}&limit=2`)).toEqual({ messages: [fourth], latestSeq: fourth.seq, more: false });
    expect(await history(`after=${fourth.seq}&limit=2`)).toEqual({ messages: [], latestSeq: fourth.seq, more: false });
    expect((await history(`before=${fourth.seq}&limit=2`)).messages).toEqual([second, third]);
    const invalid = await app.inject({
      url: `/api/channels/${encodeURIComponent(first.channel)}/messages?before=${fourth.seq}&after=0`,
      headers,
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).toContain('before and after');
  } finally {
    await app.close();
  }
});

it('migrates existing v3 read cursors and persists delivery receipts across restart', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pool-delivery-'));
  const path = join(home, 'pool.sqlite');
  const first = await fixture(path);
  const read = await first.send('already read');
  await first.inbox();
  const pending = await first.send('pending');
  await first.app.close();
  const db = new Database(path);
  db.exec('DROP TABLE message_deliveries; ALTER TABLE members DROP COLUMN delivered_seq; PRAGMA user_version=3');
  db.close();
  let app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: path, AGENTS_POOL_WEB_DIST: 'missing-web' }) });
  try {
    const check = new Database(path);
    expect(check.pragma('user_version', { simple: true })).toBe(4);
    expect(check.prepare('SELECT last_read_seq,delivered_seq FROM members WHERE agent=?').get('bob')).toEqual({
      last_read_seq: read.seq,
      delivered_seq: read.seq,
    });
    check.close();
    await app.inject({ method: 'POST', url: '/api/me/delivered', headers: first.headers, payload: { seqs: [pending.seq] } });
    await app.close();
    app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: path, AGENTS_POOL_WEB_DIST: 'missing-web' }) });
    expect(
      inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers: first.headers })).json()).messages,
    ).toEqual([]);
    expect(
      inboxResponseSchema
        .parse((await app.inject({ url: '/api/me/inbox?includeDelivered=true', headers: first.headers })).json())
        .messages.map((m) => m.seq),
    ).toEqual([pending.seq]);
  } finally {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  }
});
