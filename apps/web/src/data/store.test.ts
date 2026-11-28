import { type PoolEvent, scheduleSchema } from '@agent-meetpoint/protocol';
import { describe, expect, it } from 'vitest';
import { mockSnapshot } from './mock.ts';
import { applyAgentResponse, emptyState, fromSnapshot, reduceEvent } from './store.ts';

describe('normalised pool reducer', () => {
  it('ignores a response proven older than a later confirmed edit to the same field', () => {
    const initial = fromSnapshot(mockSnapshot());
    const agent = Object.values(initial.agents)[0];
    if (!agent) throw new Error('Missing fixture');
    const requested = { ...agent, displayName: 'First edit', aliases: ['first'] };
    const confirmed = reduceEvent(initial, { seq: 101, at: 101, type: 'agent.joined', payload: requested });
    const newer = reduceEvent(confirmed, {
      seq: 102,
      at: 102,
      type: 'agent.joined',
      payload: { ...agent, displayName: 'Later edit', aliases: ['later'] },
    });
    expect(applyAgentResponse(newer, requested, 'profile', 100)).toBe(newer);
    expect(applyAgentResponse(newer, requested, 'aliases', 100)).toBe(newer);
    // A newly issued edit to a previously used name is still valid; old history cannot reject it.
    expect(applyAgentResponse(newer, requested, 'profile', 102).agents[agent.name]?.displayName).toBe('First edit');
  });
  it('merges delayed mutation responses without replacing newer live fields', () => {
    const snapshot = mockSnapshot();
    const original = snapshot.agents[0];
    if (!original) throw new Error('Missing fixture');
    const archived = { ...original, archivedAt: 1, aliases: ['before'] };
    const initial = fromSnapshot({ ...snapshot, agents: [archived], agentCounts: { online: 0, recent: 0, archived: 1 } });
    const live = reduceEvent(initial, {
      seq: 100,
      at: 200,
      type: 'agent.joined',
      payload: { ...archived, activity: 'New live activity', presence: 'offline', aliases: ['newer'], displayName: 'Newer name' },
    });
    const restored = applyAgentResponse(live, { ...archived, archivedAt: null, restoredAt: 201 }, 'restore');
    expect(restored.agents[archived.name]).toMatchObject({
      archivedAt: null,
      restoredAt: 201,
      presence: 'offline',
      activity: 'New live activity',
      aliases: ['newer'],
      displayName: 'Newer name',
    });
    expect(restored.agentCounts).toEqual({ online: 0, recent: 1, archived: 0 });
    const renamed = applyAgentResponse(restored, { ...archived, displayName: 'Renamed', displayNameSource: 'manual' }, 'profile');
    expect(renamed.agents[archived.name]).toMatchObject({
      displayName: 'Renamed',
      aliases: ['newer'],
      activity: 'New live activity',
      archivedAt: null,
    });
    const aliased = applyAgentResponse(renamed, { ...archived, aliases: ['updated'] }, 'aliases');
    expect(aliased.agents[archived.name]).toMatchObject({
      displayName: 'Renamed',
      aliases: ['updated'],
      activity: 'New live activity',
      archivedAt: null,
    });
    expect(live.agents[archived.name]?.archivedAt).toBe(1);
    expect(applyAgentResponse(emptyState(), original, 'restore').agents).toEqual({});
  });
  it('loads pending schedules and applies scheduler events through terminal status', () => {
    const schedule = scheduleSchema.parse({
      id: 's1',
      owner: 'codex-1',
      trigger: { kind: 'at', at: '2026-11-16T18:00:00Z' },
      action: { kind: 'message', to: '@owner', parts: [{ text: 'reminder' }] },
      status: 'pending',
      nextRunAt: 1,
      leaseUntil: null,
      createdAt: 0,
      updatedAt: 0,
    });
    const initial = fromSnapshot({ ...mockSnapshot(), schedules: [schedule] });
    expect(initial.schedules.s1).toEqual(schedule);
    const created = reduceEvent(initial, { seq: 100, at: 1, type: 'schedule.created', payload: { ...schedule, id: 's2' } });
    const canceled = reduceEvent(created, {
      seq: 101,
      at: 1,
      type: 'schedule.canceled',
      payload: { ...schedule, id: 's2', status: 'canceled' },
    });
    expect(canceled.schedules.s2?.status).toBe('canceled');
    const done = reduceEvent(canceled, {
      seq: 102,
      at: 1,
      type: 'schedule.fired',
      payload: {
        schedule: { ...schedule, status: 'done' },
        run: { scheduleId: 's1', n: 1, dueAt: 1, firedAt: 1, late: false, delayMs: 0, status: 'delivered', messageSeq: 1 },
      },
    });
    expect(done.schedules.s1?.status).toBe('done');
    expect(initial.schedules.s1?.status).toBe('pending');
  });
  it('updates quota and connections from live events without mutating the previous snapshot', () => {
    const initial = fromSnapshot(mockSnapshot());
    const name = Object.keys(initial.agents)[0];
    if (!name) throw new Error('Missing agent');
    const quota = { primaryPct: 95, secondaryPct: 20, resetsAt: 1000 };
    const connections = [{ client: 'codex', pid: 123, startedAt: 0, threadId: 'thread-1' }];
    const withQuota = reduceEvent(initial, { seq: 100, at: 100, type: 'agent.quota', payload: { agent: name, quota } });
    const withConnections = reduceEvent(withQuota, {
      seq: 101,
      at: 101,
      type: 'agent.connections',
      payload: { agent: name, connections },
    });
    expect(withConnections.agents[name]).toMatchObject({ quota, connections });
    expect(initial.agents[name]?.quota).toBeUndefined();
    expect(initial.agents[name]?.connections).toBeUndefined();
    const closed = reduceEvent(withConnections, {
      seq: 102,
      at: 102,
      type: 'agent.connections',
      payload: { agent: name, connections: [] },
    });
    expect(closed.agents[name]?.connections).toEqual([]);
  });
  it('normalises snapshots and honours the snapshot cursor', () => {
    const snapshot = mockSnapshot();
    const state = fromSnapshot(snapshot);
    expect(Object.keys(state.agents)).toHaveLength(4);
    expect(Object.keys(state.channels)).toHaveLength(3);
    expect(Object.keys(state.tasks)).toHaveLength(4);
    expect(state.lastEventSeq).toBe(snapshot.lastEventSeq);
    expect(emptyState().messages).toEqual([]);
  });

  it('applies every contract event without mutating the previous state, with idempotent replay', () => {
    const snapshot = mockSnapshot();
    const agent = snapshot.agents[0];
    const channel = snapshot.channels[0];
    const task = snapshot.tasks[0];
    const message = snapshot.messages[0];
    if (!agent || !channel || !task || !message) throw new Error('Missing fixtures');
    const events: PoolEvent[] = [
      { seq: 2, at: 10, type: 'agent.joined', payload: agent },
      { seq: 3, at: 11, type: 'agent.presence', payload: { agent: agent.name, presence: 'offline' } },
      { seq: 4, at: 12, type: 'agent.activity', payload: { agent: agent.name, activity: 'Testing' } },
      { seq: 5, at: 13, type: 'channel.created', payload: channel },
      { seq: 6, at: 14, type: 'channel.member', payload: { channel: channel.name, agent: 'guest', change: 'invited' } },
      { seq: 7, at: 15, type: 'message.created', payload: message },
      { seq: 8, at: 16, type: 'task.created', payload: task },
      {
        seq: 9,
        at: 17,
        type: 'task.status',
        payload: {
          taskId: task.id,
          by: task.assignee,
          status: { state: 'TASK_STATE_COMPLETED', message: [{ text: 'Done' }], timestamp: 17 },
        },
      },
      {
        seq: 10,
        at: 18,
        type: 'task.artifact',
        payload: { taskId: task.id, artifact: { artifactId: 'result', name: 'Result', parts: [{ text: 'Output' }] } },
      },
    ];
    let state = emptyState();
    for (const event of events) {
      const before = structuredClone(state);
      const next = reduceEvent(state, event);
      expect(state).toEqual(before);
      expect(next).not.toBe(state);
      expect(reduceEvent(next, event)).toBe(next);
      state = next;
    }
    expect(state.agents[agent.name]).toMatchObject({ presence: 'offline', activity: 'Testing', activityAt: 12, lastSeenAt: 11 });
    expect(state.channels[channel.name]?.members).toContainEqual({ agent: 'guest', role: 'member' });
    expect(state.messages).toEqual([message]);
    expect(state.tasks[task.id]?.status.state).toBe('TASK_STATE_COMPLETED');
    expect(state.tasks[task.id]?.artifacts).toHaveLength(1);
    expect(state.events).toHaveLength(9);
    const first = events[0];
    if (!first) throw new Error('Missing first event');
    expect(reduceEvent(state, first)).toBe(state);
  });

  it('handles joins, leaves, duplicate membership and unknown entities', () => {
    let state = fromSnapshot(mockSnapshot());
    const membership = (seq: number, change: 'joined' | 'left' | 'invited'): PoolEvent => ({
      seq,
      at: seq,
      type: 'channel.member',
      payload: { channel: 'general', agent: 'guest', change },
    });
    state = reduceEvent(state, membership(2, 'joined'));
    state = reduceEvent(state, membership(3, 'invited'));
    expect(state.channels.general?.members.filter((member) => member.agent === 'guest')).toHaveLength(1);
    state = reduceEvent(state, membership(4, 'left'));
    expect(state.channels.general?.members.some((member) => member.agent === 'guest')).toBe(false);
    const next = reduceEvent(state, { seq: 5, at: 5, type: 'agent.activity', payload: { agent: 'missing', activity: null } });
    expect(next.agents).toBe(state.agents);
    expect(next.lastEventSeq).toBe(5);
  });

  it('bounds event and message rings at 500 and deduplicates message IDs', () => {
    let state = emptyState();
    const template = mockSnapshot().messages[0];
    if (!template) throw new Error('Missing fixture');
    for (let seq = 1; seq <= 520; seq++)
      state = reduceEvent(state, {
        seq,
        at: seq,
        type: 'message.created',
        payload: { ...template, seq, messageId: `message-${seq}` },
      });
    expect(state.messages).toHaveLength(500);
    expect(state.events).toHaveLength(500);
    expect(state.messages[0]?.seq).toBe(21);
    const latest = state.messages.at(-1);
    if (!latest) throw new Error('Missing latest message');
    state = reduceEvent(state, { seq: 521, at: 521, type: 'message.created', payload: latest });
    expect(state.messages.at(-1)?.seq).toBe(520);
  });
});
