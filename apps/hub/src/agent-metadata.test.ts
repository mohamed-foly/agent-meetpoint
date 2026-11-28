import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentSchema,
  inboxResponseSchema,
  registerResponseSchema,
  scheduleCreateResponseSchema,
  snapshotSchema,
  TERMINAL_STATES,
  taskSchema,
  taskWithHistorySchema,
} from '@agent-meetpoint/protocol';
import { expect, it } from 'vitest';
import { parseConfig } from './config.ts';
import { buildServer } from './server.ts';

async function fixture(path = ':memory:', days = 14) {
  let now = 1700000000000;
  const config = parseConfig({ AGENTS_POOL_DB: path, AGENTS_POOL_WEB_DIST: 'no-web', AGENTS_POOL_RETENTION_DAYS: days });
  const app = await buildServer({ config, now: () => now });
  const joinAgent = async (name: string, extra: Record<string, unknown> = {}, token?: string) =>
    registerResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/agents/register',
          ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
          payload: { name, kind: 'claude', ...extra },
        })
      ).json(),
    );
  return {
    app,
    config,
    joinAgent,
    advance: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

it('fills missing session labels without renaming IDs, colliding labels, or replacing manual/thread titles', async () => {
  const { app, joinAgent } = await fixture();
  try {
    const first = await joinAgent('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', { autoDisplayName: 'robotics (claude)' });
    const second = await joinAgent('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', { autoDisplayName: 'robotics (claude)' });
    expect(first.agent.displayName).toBe(second.agent.displayName);
    expect(first.agent.id).not.toBe(second.agent.id);
    expect((await joinAgent(first.agent.name, { autoDisplayName: 'other (claude)' }, first.token)).token).toBe(first.token);
    await app.inject({ method: 'POST', url: `/api/agents/${first.agent.name}/rename`, payload: { displayName: 'Manual label' } });
    expect((await joinAgent(first.agent.name, { autoDisplayName: 'replacement' }, first.token)).agent.displayName).toBe(
      'Manual label',
    );
    const codex = await joinAgent('codex-session', { kind: 'codex', autoDisplayName: 'robotics (codex)' });
    await app.inject({ method: 'PUT', url: '/api/agents/codex-session/profile', payload: { displayName: 'Thread title' } });
    expect(
      (await joinAgent('codex-session', { kind: 'codex', autoDisplayName: 'replacement' }, codex.token)).agent.displayName,
    ).toBe('Thread title');
    const old = await joinAgent('legacy-uuid');
    expect((await joinAgent(old.agent.name, { autoDisplayName: 'Filled label' }, old.token)).agent.displayName).toBe(
      'Filled label',
    );
  } finally {
    await app.close();
  }
});

it('hides self-DM channels and channel-list events from observers but retains self-note inbox delivery', async () => {
  const { app, joinAgent } = await fixture();
  try {
    const self = await joinAgent('self-session');
    const headers = { authorization: `Bearer ${self.token}` };
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@self-session', parts: [{ text: 'remember this' }] },
    });
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.channels).toEqual([]);
    expect(snapshot.events.some((e) => e.type === 'channel.created' || e.type === 'channel.member')).toBe(false);
    const inbox = inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers })).json());
    expect(inbox.messages[0]?.parts).toEqual([{ text: 'remember this' }]);
    expect((await app.inject({ url: '/api/channels', headers })).json()).toHaveLength(1);
  } finally {
    await app.close();
  }
});

it('preserves account identity and both reset times and flags readings stale when a window expires', async () => {
  const { app, joinAgent, now, advance } = await fixture();
  try {
    await joinAgent('codex-session', { kind: 'codex' });
    const quota = {
      accountId: 'account-1',
      primaryPct: 26,
      secondaryPct: 73,
      resetsAt: now() + 1000,
      secondaryResetsAt: now() + 2000,
    };
    const update = await app.inject({ method: 'PUT', url: '/api/observe/codex/quota', payload: quota });
    expect(update.json()).toEqual({ ...quota, readAt: now(), stale: false });
    const snapshot = () => app.inject('/api/observe/snapshot').then((response) => snapshotSchema.parse(response.json()));
    expect((await snapshot()).agents[0]?.quota).toMatchObject({ ...quota, stale: false });
    advance(1001);
    expect((await snapshot()).agents[0]?.quota).toMatchObject({ ...quota, readAt: now() - 1001, stale: true });
    const legacy = await app.inject({
      method: 'PUT',
      url: '/api/observe/codex/quota',
      payload: { primaryPct: null, secondaryPct: null, resetsAt: null },
    });
    expect(legacy.statusCode).toBe(200);
    expect(legacy.json()).toMatchObject({ stale: false });
  } finally {
    await app.close();
  }
});

it('archives inactive task-free agents after retention, restores them, and retains all durable data on restart', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pool-archive-'));
  const path = join(home, 'pool.sqlite');
  const { app, config, joinAgent, advance, now } = await fixture(path);
  let reopened: Awaited<ReturnType<typeof buildServer>> | undefined;
  try {
    expect(parseConfig({}).AGENTS_POOL_RETENTION_DAYS).toBe(14);
    const old = await joinAgent('old-session');
    const pinned = await joinAgent('pinned-session');
    const headers = { authorization: `Bearer ${pinned.token}` };
    await app.inject({
      method: 'POST',
      url: '/api/tasks',
      headers,
      payload: { to: '@pinned-session', title: 'Keep task history', parts: [{ text: 'work' }] },
    });
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@old-session', parts: [{ text: 'durable message' }] },
    });
    advance(14 * 86400000 + 1);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.agents.map((a) => a.name)).toEqual(['pinned-session']);
    expect(snapshot.agentCounts).toEqual({ online: 0, recent: 1, archived: 1 });
    const archived = snapshotSchema.parse((await app.inject('/api/observe/snapshot?archived=only')).json());
    expect(archived.agents.map((a) => a.name)).toEqual(['old-session']);
    await app.close();
    reopened = await buildServer({ config, now });
    expect(snapshotSchema.parse((await reopened.inject('/api/observe/snapshot?archived=include')).json()).tasks).toHaveLength(1);
    const oldHeaders = { authorization: `Bearer ${old.token}` };
    const recovered = inboxResponseSchema.parse((await reopened.inject({ url: '/api/me/inbox', headers: oldHeaders })).json());
    expect(recovered.messages[0]?.parts).toEqual([{ text: 'durable message' }]);
    const restored = await reopened.inject({ method: 'POST', url: '/api/agents/old-session/restore', payload: {} });
    expect(agentSchema.parse(restored.json()).archivedAt).toBeNull();
    expect(snapshotSchema.parse((await reopened.inject('/api/observe/snapshot')).json()).agentCounts).toEqual({
      online: 0,
      recent: 2,
      archived: 0,
    });
    expect(
      inboxResponseSchema.parse((await reopened.inject({ url: '/api/me/inbox', headers: oldHeaders })).json()).messages,
    ).toEqual([]);
    const rejoin = await reopened.inject({
      method: 'POST',
      url: '/api/agents/register',
      headers: oldHeaders,
      payload: { name: 'old-session', kind: 'claude' },
    });
    expect(registerResponseSchema.parse(rejoin.json()).token).toBe(old.token);
  } finally {
    await app.close();
    await reopened?.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it.each(TERMINAL_STATES)(
  'archives offline agents with only %s history and preserves history, credentials and restore',
  async (state) => {
    const { app, joinAgent, advance } = await fixture();
    try {
      const requester = await joinAgent('requester');
      const assignee = await joinAgent('assignee');
      const requesterHeaders = { authorization: `Bearer ${requester.token}` };
      const headers = { authorization: `Bearer ${assignee.token}` };
      await app.inject({ method: 'POST', url: '/api/me/aliases', headers, payload: { action: 'add', alias: 'worker' } });
      const task = taskSchema.parse(
        (
          await app.inject({
            method: 'POST',
            url: '/api/tasks',
            headers: requesterHeaders,
            payload: { to: '@worker', title: 'Retain completed work', parts: [{ text: 'Keep the original brief' }] },
          })
        ).json(),
      );
      if (state === 'TASK_STATE_COMPLETED' || state === 'TASK_STATE_FAILED') {
        expect(
          (
            await app.inject({
              method: 'POST',
              url: `/api/tasks/${task.id}/status`,
              headers,
              payload: { state: 'TASK_STATE_WORKING' },
            })
          ).statusCode,
        ).toBe(200);
      }
      const finished = await app.inject({
        method: 'POST',
        url: `/api/tasks/${task.id}/status`,
        headers: state === 'TASK_STATE_CANCELED' ? requesterHeaders : headers,
        payload: {
          state,
          message: [{ text: 'Keep the final note' }],
          ...(state === 'TASK_STATE_COMPLETED' ? { artifact: { name: 'result', parts: [{ text: 'Keep the artifact' }] } } : {}),
        },
      });
      expect(finished.statusCode).toBe(200);
      const readTask = async () =>
        taskWithHistorySchema.parse((await app.inject({ url: `/api/tasks/${task.id}`, headers })).json());
      const before = await readTask();
      expect(before.status.state).toBe(state);
      await app.inject({ url: '/api/me/inbox', headers });
      await app.inject({ url: '/api/me/inbox', headers: requesterHeaders });
      const history = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
      advance(14 * 86400000 + 1);
      const archived = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
      expect(archived.agents).toEqual([]);
      expect(archived.agentCounts).toEqual({ online: 0, recent: 0, archived: 2 });
      expect(archived.messages).toEqual(history.messages);
      expect(archived.tasks).toEqual(history.tasks);
      expect(archived.deliveries).toEqual(history.deliveries);
      expect(await readTask()).toEqual(before);
      const restored = agentSchema.parse(
        (await app.inject({ method: 'POST', url: '/api/agents/assignee/restore', payload: {} })).json(),
      );
      expect(restored).toMatchObject({ id: assignee.agent.id, archivedAt: null, aliases: ['worker'] });
      expect(snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()).agents.map((agent) => agent.name)).toEqual([
        'assignee',
      ]);
      expect(await readTask()).toEqual(before);
      expect(inboxResponseSchema.parse((await app.inject({ url: '/api/me/inbox', headers })).json()).messages).toEqual([]);
      expect((await joinAgent('assignee', {}, assignee.token)).token).toBe(assignee.token);
    } finally {
      await app.close();
    }
  },
);

it.each(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED'])(
  'protects both participants while a %s task remains open',
  async (state) => {
    const { app, joinAgent, advance } = await fixture();
    try {
      const requester = await joinAgent('requester');
      const assignee = await joinAgent('assignee');
      const headers = { authorization: `Bearer ${assignee.token}` };
      const task = taskSchema.parse(
        (
          await app.inject({
            method: 'POST',
            url: '/api/tasks',
            headers: { authorization: `Bearer ${requester.token}` },
            payload: { to: '@assignee', title: 'Still active', parts: [{ text: 'Keep working' }] },
          })
        ).json(),
      );
      if (state !== 'TASK_STATE_SUBMITTED')
        expect(
          (
            await app.inject({
              method: 'POST',
              url: `/api/tasks/${task.id}/status`,
              headers,
              payload: { state: 'TASK_STATE_WORKING' },
            })
          ).statusCode,
        ).toBe(200);
      if (state === 'TASK_STATE_INPUT_REQUIRED')
        expect(
          (await app.inject({ method: 'POST', url: `/api/tasks/${task.id}/status`, headers, payload: { state } })).statusCode,
        ).toBe(200);
      advance(60 * 86400000);
      const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
      expect(snapshot.agents.map((agent) => agent.name)).toEqual(['assignee', 'requester']);
      expect(snapshot.agentCounts).toEqual({ online: 0, recent: 2, archived: 0 });
      expect(snapshot.tasks[0]?.status.state).toBe(state);
    } finally {
      await app.close();
    }
  },
);

it('protects pending schedule owners and releases the exemption after cancellation', async () => {
  const { app, joinAgent, advance } = await fixture();
  try {
    const owner = await joinAgent('schedule-owner');
    const headers = { authorization: `Bearer ${owner.token}` };
    const created = await app.inject({
      method: 'POST',
      url: '/api/schedules',
      headers,
      payload: {
        inSeconds: 60 * 86400,
        action: { kind: 'message', to: '@schedule-owner', parts: [{ text: 'Future reminder' }] },
      },
    });
    expect(created.statusCode).toBe(200);
    const { schedule } = scheduleCreateResponseSchema.parse(created.json());
    advance(30 * 86400000);
    const pending = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(pending.agents.map((agent) => agent.name)).toEqual(['schedule-owner']);
    expect(pending.schedules?.[0]?.status).toBe('pending');
    expect((await app.inject({ method: 'DELETE', url: `/api/schedules/${schedule.id}`, headers })).statusCode).toBe(200);
    const expired = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(expired.agents).toEqual([]);
    expect(expired.agentCounts?.archived).toBe(1);
    expect((await app.inject({ url: '/api/schedules?status=all', headers })).json()).toEqual([
      expect.objectContaining({ id: schedule.id, status: 'canceled' }),
    ]);
  } finally {
    await app.close();
  }
});

it('derives activity from heartbeat, latest message and task status, with explicit status taking priority', async () => {
  const { app, joinAgent, advance, now } = await fixture();
  try {
    const self = await joinAgent('active-session');
    const headers = { authorization: `Bearer ${self.token}` };
    const socket = await app.injectWS(`/ws?token=${self.token}`, { headers: { host: 'localhost' } });
    const read = async () => agentSchema.parse((await app.inject({ url: '/api/agents/active-session', headers })).json());
    expect(await read()).toMatchObject({
      activity: 'Connected',
      activitySource: 'heartbeat',
      lastSeenAt: now(),
      presence: 'online',
    });
    advance(100);
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@active-session', parts: [{ text: 'hi' }] },
    });
    expect(await read()).toMatchObject({ activity: 'Sent a message', activitySource: 'message', lastSeenAt: now() });
    const task = taskSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/tasks',
          headers,
          payload: { to: '@active-session', title: 'Implement it', parts: [{ text: 'start' }] },
        })
      ).json(),
    );
    advance(100);
    await app.inject({ method: 'POST', url: `/api/tasks/${task.id}/status`, headers, payload: { state: 'TASK_STATE_WORKING' } });
    expect(await read()).toMatchObject({ activity: 'Task WORKING: Implement it', activitySource: 'task' });
    await app.inject({ method: 'PUT', url: '/api/me/activity', headers, payload: { text: 'reviewing' } });
    advance(100);
    await app.inject({
      method: 'POST',
      url: '/api/messages',
      headers,
      payload: { to: '@active-session', parts: [{ text: 'later' }] },
    });
    expect(await read()).toMatchObject({ activity: 'reviewing', activitySource: 'manual' });
    advance(100);
    for (const serverSocket of app.websocketServer.clients) serverSocket.emit('pong');
    expect(await read()).toMatchObject({ activity: 'reviewing', activitySource: 'manual', lastSeenAt: now() });
    await app.inject({ method: 'PUT', url: '/api/me/activity', headers, payload: { text: '' } });
    expect(await read()).toMatchObject({ activity: 'Sent a message', activitySource: 'message' });
    socket.terminate();
    await expect.poll(async () => (await read()).presence).toBe('offline');
    expect((await read()).lastSeenAt).toBe(now());
  } finally {
    await app.close();
  }
});

it('honors a custom retention period, exempts online sessions, and exposes archived directory filters', async () => {
  const { app, joinAgent, advance } = await fixture(':memory:', 1);
  try {
    const offline = await joinAgent('offline-session');
    const online = await joinAgent('online-session');
    const socket = await app.injectWS(`/ws?token=${online.token}`, { headers: { host: 'localhost' } });
    advance(86400000 + 1);
    const snapshot = snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json());
    expect(snapshot.agents.map((agent) => agent.name)).toEqual(['online-session']);
    expect(snapshot.agentCounts).toEqual({ online: 1, recent: 0, archived: 1 });
    const headers = { authorization: `Bearer ${online.token}` };
    expect((await app.inject({ url: '/api/agents?archived=only', headers })).json()).toEqual([
      expect.objectContaining({ name: offline.agent.name }),
    ]);
    const restored = agentSchema.parse(
      (await app.inject({ method: 'POST', url: '/api/agents/offline-session/restore', payload: {} })).json(),
    );
    expect(restored.lastSeenAt).toBeNull();
    expect(snapshotSchema.parse((await app.inject('/api/observe/snapshot')).json()).agentCounts).toEqual({
      online: 1,
      recent: 1,
      archived: 0,
    });
    socket.terminate();
  } finally {
    await app.close();
  }
});
