import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createScheduleRequestSchema, scheduleListQuerySchema } from '@agent-meetpoint/protocol';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parseConfig } from '../config.ts';
import { openDatabase } from '../db/open.ts';
import { rekeyAgents } from '../db/rekey.ts';
import { createBus } from '../realtime/bus.ts';
import { createChannels } from './channels.ts';
import { createContext } from './context.ts';
import { createMessages } from './messages.ts';
import { createScheduler } from './scheduler.ts';
import { createSchedules } from './schedules.ts';

const start = Date.UTC(2026, 10, 16, 10);
const cleanups: (() => void)[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.setSystemTime(start);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fixture(path = ':memory:', autoStart = true, overrides = {}) {
  const config = parseConfig({ AGENTS_POOL_DB: path, ...overrides });
  const db = openDatabase(path);
  const bus = createBus();
  let id = 0;
  const ctx = createContext(
    db,
    bus,
    () => Date.now(),
    () => `schedule-${++id}`,
  );
  for (const name of ['alice', 'bob', 'eve'])
    if (!ctx.agents.get(name))
      ctx.agents.insert(
        {
          id: name,
          name,
          kind: 'script',
          card: { description: '', version: '0', skills: [] },
          presence: 'offline',
          activity: null,
          activityAt: null,
          createdAt: start,
          lastSeenAt: null,
        },
        'unused',
      );
  const channels = createChannels(ctx);
  const messages = createMessages(ctx, channels, config.AGENTS_POOL_MESSAGE_BYTES);
  const schedules = createSchedules(ctx, channels, messages, config);
  const warn = vi.fn();
  const engine = createScheduler(ctx, schedules, warn);
  if (autoStart) engine.start();
  const close = () => {
    engine.close();
    if (db.open) db.close();
  };
  cleanups.push(close);
  const create = (input: Record<string, unknown> = {}, owner = 'alice') =>
    schedules.create(
      owner,
      createScheduleRequestSchema.parse({
        inSeconds: 1,
        action: { kind: 'message', to: '@bob', parts: [{ text: 'reminder' }] },
        ...input,
      }),
    );
  return { db, ctx, bus, channels, messages, schedules, engine, create, warn, close };
}

function disk() {
  const directory = mkdtempSync(join(tmpdir(), 'pool-scheduler-'));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'pool.sqlite');
}

it('fires at due time through messages.post with owner, metadata, run and events, once only', async () => {
  const { create, ctx, schedules } = fixture();
  const result = create({ note: 'check work' });
  expect(result.dueUtc).toBe('2026-11-16T10:00:01.000Z');
  expect(result.dueLocal).toContain('[');
  await vi.advanceTimersByTimeAsync(999);
  expect(ctx.messages.recent(10)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  const message = ctx.messages.unread('bob', 10)[0];
  expect(message).toMatchObject({
    from: 'alice',
    parts: [{ text: 'reminder' }],
    metadata: { schedule: { id: result.schedule.id, dueAt: start + 1000, firedAt: start + 1000, late: false } },
  });
  expect(ctx.schedules.get(result.schedule.id)?.status).toBe('done');
  expect(ctx.schedules.run(result.schedule.id)).toMatchObject({
    n: 1,
    status: 'delivered',
    messageSeq: message?.seq,
    delayMs: 0,
  });
  expect(ctx.events.recent(10).map((event) => event.type)).toContain('schedule.fired');
  expect(schedules.list('alice', scheduleListQuerySchema.parse({}))).toEqual([]);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(ctx.messages.recent(10)).toHaveLength(1);
});

it('re-arms a single timer on create/cancel/fire and never sleeps longer than 60 seconds', async () => {
  const { create, schedules, ctx, engine } = fixture();
  const timeout = vi.spyOn(globalThis, 'setTimeout');
  const long = create({ inSeconds: 30 * 86_400 });
  expect(timeout.mock.calls.at(-1)?.[1]).toBe(60_000);
  expect(vi.getTimerCount()).toBe(1);
  const early = create({ inSeconds: 2 });
  expect(timeout.mock.calls.at(-1)?.[1]).toBe(2000);
  expect(vi.getTimerCount()).toBe(1);
  schedules.cancel('alice', early.schedule.id);
  expect(timeout.mock.calls.at(-1)?.[1]).toBe(60_000);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ctx.messages.recent(10)).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(1);
  vi.setSystemTime(Date.parse(long.schedule.trigger.at));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(ctx.messages.recent(10)).toHaveLength(1);
  expect(ctx.schedules.get(long.schedule.id)?.status).toBe('done');
  expect(vi.getTimerCount()).toBe(0);
  create();
  engine.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('preserves schedules through restart and catches up overdue messages oldest first with late metadata', async () => {
  const path = disk();
  const first = fixture(path);
  const one = first.create({ inSeconds: 1 });
  const two = first.create({ inSeconds: 2 });
  first.close();
  vi.setSystemTime(start + 10_000);
  const second = fixture(path);
  await vi.advanceTimersByTimeAsync(0);
  const delivered = second.ctx.messages.recent(10);
  expect(delivered.map((message) => message.metadata?.schedule)).toEqual([
    { id: one.schedule.id, dueAt: start + 1000, firedAt: start + 10_000, late: true },
    { id: two.schedule.id, dueAt: start + 2000, firedAt: start + 10_000, late: true },
  ]);
  expect(second.ctx.schedules.run(one.schedule.id)?.delayMs).toBe(9000);
  second.close();
  const third = fixture(path);
  await vi.advanceTimersByTimeAsync(0);
  expect(third.ctx.messages.recent(10)).toHaveLength(2);
});

it('upgrades a v2 database to v4 without losing messages, aliases or read cursors', () => {
  const path = disk();
  const first = fixture(path, false);
  first.ctx.agents.addAlias('bob', 'reviewer');
  const message = first.messages.send('alice', { to: '@reviewer', parts: [{ text: 'preserve' }] });
  first.ctx.messages.advance('bob', [message]);
  first.db.exec('DROP TABLE schedule_runs; DROP TABLE schedules; PRAGMA user_version=2;');
  first.close();
  const second = fixture(path, false);
  expect(second.db.pragma('user_version', { simple: true })).toBe(4);
  expect(second.ctx.messages.get(message.seq)).toEqual(message);
  expect(second.ctx.messages.unread('bob', 10)).toEqual([]);
  expect(second.ctx.agents.get('reviewer')?.name).toBe('bob');
  expect(second.create().schedule.status).toBe('pending');
});

it('recovers an expired claim after a crash before posting', async () => {
  const path = disk();
  const first = fixture(path, false);
  const { schedule } = first.create({ inSeconds: 0 });
  first.schedules.claimDue();
  first.close();
  const second = fixture(path);
  await vi.advanceTimersByTimeAsync(29_999);
  expect(second.ctx.messages.recent(10)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(second.ctx.messages.recent(10)).toHaveLength(1);
  expect(second.ctx.schedules.get(schedule.id)?.status).toBe('done');
});

it('does not send twice after a crash between message commit and final status write', async () => {
  const path = disk();
  const first = fixture(path, false);
  const { schedule } = first.create({ inSeconds: 0 });
  first.schedules.claimDue();
  const run = first.schedules.deliver(schedule.id);
  expect(run.messageSeq).toBe(1);
  expect(first.ctx.schedules.get(schedule.id)?.status).toBe('running');
  first.close(); // Simulate process exit without calling finish().
  vi.setSystemTime(start + 31_000);
  const second = fixture(path);
  await vi.advanceTimersByTimeAsync(0);
  expect(second.ctx.messages.recent(10)).toHaveLength(1);
  expect(second.ctx.schedules.get(schedule.id)?.status).toBe('done');
  expect(second.ctx.schedules.run(schedule.id)?.messageSeq).toBe(run.messageSeq);
});

it('rolls back the message if saving its run fails, so recovery can post exactly once', () => {
  const { create, schedules, ctx } = fixture(':memory:', false);
  const { schedule } = create({ inSeconds: 0 });
  schedules.claimDue();
  const save = vi.spyOn(ctx.schedules, 'saveRun').mockImplementation(() => {
    throw new Error('simulated crash');
  });
  expect(() => schedules.deliver(schedule.id)).toThrow('simulated crash');
  expect(ctx.messages.recent(10)).toHaveLength(0);
  save.mockRestore();
  schedules.deliver(schedule.id);
  schedules.finish(schedule.id);
  expect(ctx.messages.recent(10)).toHaveLength(1);
});

it('lists/cancels only the owner schedules and only while pending', async () => {
  const { create, schedules, ctx } = fixture();
  const { schedule } = create();
  expect(schedules.list('eve', scheduleListQuerySchema.parse({ status: 'all' }))).toEqual([]);
  expect(() => schedules.cancel('eve', schedule.id)).toThrow('Schedule not found');
  expect(schedules.cancel('alice', schedule.id).status).toBe('canceled');
  expect(() => schedules.cancel('alice', schedule.id)).toThrow('Only pending');
  expect(ctx.events.recent(10).at(-1)?.type).toBe('schedule.canceled');
  const fired = create();
  await vi.advanceTimersByTimeAsync(1000);
  expect(() => schedules.cancel('alice', fired.schedule.id)).toThrow('Only pending');
});

it('checks permission at create and fire, records failure and sends a self-inbox notice', async () => {
  const { create, schedules, channels, ctx } = fixture();
  channels.create('bob', { name: 'private-room', visibility: 'private' });
  const action = { kind: 'message', to: '#private-room', parts: [{ text: 'secret' }] };
  expect(() => create({ action })).toThrow('Channel is private');
  channels.invite('bob', 'private-room', 'alice');
  const { schedule } = create({ action });
  channels.leave('alice', 'private-room');
  await vi.advanceTimersByTimeAsync(1000);
  expect(ctx.schedules.get(schedule.id)?.status).toBe('failed');
  expect(ctx.schedules.run(schedule.id)).toMatchObject({ status: 'failed', error: 'Channel is private' });
  const notice = ctx.messages.unread('alice', 10)[0];
  expect(notice?.parts).toEqual([{ text: `Schedule ${schedule.id} failed: Channel is private` }]);
  expect(ctx.messages.unread('bob', 10)).toEqual([]);
  expect(ctx.events.recent(10).at(-1)?.type).toBe('schedule.failed');
  expect(schedules.list('alice', scheduleListQuerySchema.parse({ status: 'all' }))).toHaveLength(1);
});

it('enforces past grace, horizon, pending count, payload limits and rejects invalid kinds/offsets', async () => {
  const { create } = fixture(':memory:', true, { SCHEDULE_MAX_PENDING: 2, AGENTS_POOL_MESSAGE_BYTES: 512 });
  expect(() => create({ trigger: { kind: 'at', at: new Date(start - 60_001).toISOString() }, inSeconds: undefined })).toThrow(
    'past-time grace',
  );
  expect(() => create({ inSeconds: 366 * 86_400 + 1 })).toThrow('horizon');
  expect(() => create({ action: { kind: 'message', to: '@bob', parts: [{ text: 'x'.repeat(600) }] } })).toThrow('exceeds');
  expect(() => create({ trigger: { kind: 'cron', expr: '*' }, inSeconds: undefined })).toThrow('not supported yet');
  expect(() => create({ action: { kind: 'task' } })).toThrow('not supported yet');
  expect(() => create({ trigger: { kind: 'at', at: '2026-11-16T18:00:00' }, inSeconds: undefined })).toThrow();
  const grace = create({ trigger: { kind: 'at', at: new Date(start - 60_000).toISOString() }, inSeconds: undefined });
  create({ inSeconds: 366 * 86_400 });
  expect(() => create()).toThrow('Pending schedule limit');
  await vi.advanceTimersByTimeAsync(0);
  expect(grace.schedule.nextRunAt).toBe(start - 60_000);
  expect(() => create()).not.toThrow();
});

it('resolves aliases to durable targets and delivers self reminders into the normal inbox', async () => {
  const { create, ctx, channels } = fixture();
  ctx.agents.addAlias('bob', 'reviewer');
  const alias = create({ action: { kind: 'message', to: '@reviewer', parts: [{ text: 'review' }] } });
  expect(alias.schedule.action.to).toBe('@bob');
  ctx.agents.removeAlias('bob', 'reviewer');
  const self = create({ action: { kind: 'message', to: '@alice', parts: [{ text: 'self' }] } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ctx.messages.unread('bob', 10)[0]?.parts).toEqual([{ text: 'review' }]);
  const unread = ctx.messages.unread('alice', 10);
  expect(unread).toHaveLength(1);
  expect(unread[0]).toMatchObject({ from: 'alice', channel: 'dm:alice+alice', metadata: { schedule: { id: self.schedule.id } } });
  expect(channels.list('alice').find((channel) => channel.name === 'dm:alice+alice')?.unread).toBe(1);
  ctx.messages.advance('alice', unread);
  expect(ctx.messages.unread('alice', 10)).toEqual([]);
});

it('uses live-send rate limits and records rate-limit failures without losing the owner notice', async () => {
  const { create, ctx } = fixture();
  for (let index = 0; index < 61; index++) create({ inSeconds: 0 });
  await vi.advanceTimersByTimeAsync(0);
  expect(ctx.messages.unread('bob', 100)).toHaveLength(60);
  const failed = ctx.schedules.list('alice', 'all', 200).find((schedule) => schedule.status === 'failed');
  expect(failed).toBeDefined();
  expect(ctx.messages.unread('alice', 100)[0]?.parts).toEqual([{ text: `Schedule ${failed?.id} failed: Too many messages` }]);
  expect(ctx.schedules.run(failed?.id ?? '')?.status).toBe('failed');
});

it('rekeys schedule owners, targets and events atomically without losing their runs', async () => {
  const { create, db, ctx } = fixture();
  const { schedule } = create({ action: { kind: 'message', to: '@alice', parts: [{ text: 'rekeyed' }] } });
  db.transaction(() => rekeyAgents(db, new Map([['alice', 'new-session']])))();
  expect(ctx.schedules.get(schedule.id)).toMatchObject({ owner: 'new-session', action: { to: '@new-session' } });
  expect(db.prepare('SELECT owner FROM schedules WHERE id=?').get(schedule.id)).toEqual({ owner: 'new-session' });
  expect(ctx.events.recent(10)[0]).toMatchObject({ type: 'schedule.created', payload: { owner: 'new-session' } });
  await vi.advanceTimersByTimeAsync(1000);
  expect(ctx.messages.unread('new-session', 10)[0]?.from).toBe('new-session');
  expect(ctx.schedules.run(schedule.id)?.status).toBe('delivered');
});
