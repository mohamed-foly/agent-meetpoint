import { type Schedule, type Snapshot, snapshotSchema } from '@agent-meetpoint/protocol';
import { mockSnapshot } from '../src/data/mock.ts';

export const fixtureNow = 1795795200000;
export function usabilitySnapshot(): Snapshot {
  const snapshot = mockSnapshot(fixtureNow);
  const original = snapshot.agents[0];
  const worker = snapshot.agents[1];
  const offline = snapshot.agents[2];
  if (!original || !worker || !offline) throw new Error('Missing mock fixtures');
  const uuid = '0a000000-0000-4000-8000-000000000001';
  snapshot.agents.push({
    ...worker,
    id: uuid,
    name: uuid,
    displayName: 'Shared workspace',
    activity: 'Reviewing the delivery',
    connections: [{ client: 'Codex', host: 'workstation', pid: 105, startedAt: fixtureNow - 30000, threadId: uuid }],
    quota: { primaryPct: 26, secondaryPct: 73, resetsAt: fixtureNow + 3600000 },
  });
  snapshot.agents.push({
    ...worker,
    id: '0b000000-0000-4000-8000-000000000002',
    name: '0b000000-0000-4000-8000-000000000002',
    displayName: 'Shared workspace',
    connections: [{ client: 'Codex', pid: 106, startedAt: fixtureNow - 60000 }],
    quota: { primaryPct: 26, secondaryPct: 73, resetsAt: fixtureNow + 3600000 },
  });
  snapshot.agents.push({
    ...worker,
    id: '0c000000-0000-4000-8000-000000000003',
    name: '0c000000-0000-4000-8000-000000000003',
    connections: [{ client: 'Codex', host: 'build-host', pid: 107, startedAt: fixtureNow - 90000 }],
  });
  worker.quota = { primaryPct: 26, secondaryPct: 73, resetsAt: fixtureNow + 3600000 };
  worker.connections = [
    { client: 'Codex', pid: 101, startedAt: fixtureNow - 120000 },
    { client: 'Codex', pid: 102, startedAt: fixtureNow - 60000 },
  ];
  offline.quota = { primaryPct: 85, secondaryPct: 90, resetsAt: fixtureNow + 3600000 };
  offline.activityAt = fixtureNow + 500;
  const dm = `dm:${uuid}+claude-lead`;
  snapshot.channels.push({
    id: dm,
    name: dm,
    visibility: 'direct',
    topic: null,
    createdBy: 'claude-lead',
    createdAt: fixtureNow,
    members: [
      { agent: uuid, role: 'member' },
      { agent: 'claude-lead', role: 'member' },
    ],
  });
  const task = snapshot.tasks[0];
  const message = snapshot.messages[0];
  if (!task || !message) throw new Error('Missing task or message fixture');
  task.id = '0d000000-0000-4000-8000-000000000004';
  task.contextId = dm;
  task.requester = uuid;
  task.assignee = 'claude-lead';
  task.createdAt = fixtureNow - (12 * 24 + 5) * 3600000;
  task.status.message = null;
  snapshot.messages.push({
    ...message,
    messageId: 'status-fixture',
    channel: dm,
    contextId: dm,
    from: task.assignee,
    taskId: task.id,
    seq: 2,
    parts: [{ data: { kind: 'task.status', taskId: task.id, state: 'TASK_STATE_WORKING', artifactName: null } }],
  });
  snapshot.messages.push({
    ...message,
    messageId: 'untrusted-fixture',
    seq: 3,
    parts: [{ data: { unsafe: '<img src=x onerror="window.injected=true">' } }],
  });
  snapshot.deliveries = [
    { seq: 1, agent: 'codex-1', channel: 'general', delivered: false, read: false },
    { seq: 1, agent: 'codex-2', channel: 'general', delivered: true, read: false },
    { seq: 1, agent: 'owner', channel: 'general', delivered: true, read: true },
    { seq: 2, agent: uuid, channel: dm, delivered: false, read: false },
  ];
  const pending: Schedule = {
    id: 'schedule-pending',
    owner: uuid,
    status: 'pending',
    trigger: { kind: 'at', at: new Date(fixtureNow + 3600000).toISOString() },
    action: { kind: 'message', to: '@claude-lead', parts: [{ text: 'Review the delivery' }] },
    nextRunAt: fixtureNow + 3600000,
    leaseUntil: null,
    createdAt: fixtureNow,
    updatedAt: fixtureNow,
    note: 'Review reminder',
  };
  const completed: Schedule = {
    ...pending,
    id: 'schedule-done',
    status: 'done',
    nextRunAt: null,
    note: 'Delivered reminder',
    updatedAt: fixtureNow + 1000,
  };
  const failed: Schedule = {
    ...pending,
    id: 'schedule-failed',
    status: 'failed',
    nextRunAt: null,
    note: 'Failed reminder',
    updatedAt: fixtureNow + 2000,
  };
  snapshot.schedules = [pending];
  snapshot.events = [
    {
      seq: 4,
      at: fixtureNow + 1000,
      type: 'schedule.fired',
      payload: {
        schedule: completed,
        run: {
          scheduleId: completed.id,
          n: 1,
          dueAt: fixtureNow,
          firedAt: fixtureNow + 1000,
          late: true,
          delayMs: 1000,
          status: 'delivered',
          messageSeq: 2,
        },
      },
    },
    {
      seq: 5,
      at: fixtureNow + 2000,
      type: 'schedule.failed',
      payload: {
        schedule: failed,
        run: {
          scheduleId: failed.id,
          n: 1,
          dueAt: fixtureNow,
          firedAt: fixtureNow + 2000,
          late: true,
          delayMs: 2000,
          status: 'failed',
          error: 'Recipient unavailable',
        },
      },
    },
  ];
  snapshot.lastEventSeq = 5;
  original.displayNameSource = 'auto';
  for (const agent of snapshot.agents)
    if (agent.quota)
      agent.quota = {
        ...agent.quota,
        accountId: 'account-main',
        secondaryResetsAt: fixtureNow + 604800000,
        readAt: fixtureNow,
        stale: true,
      };
  return snapshotSchema.parse(snapshot);
}

export function metadataSnapshot(): Snapshot {
  const snapshot = usabilitySnapshot();
  const template = snapshot.agents[2];
  if (!template) throw new Error('Missing offline fixture');
  snapshot.agents.push({
    ...template,
    id: 'archived-worker',
    name: 'archived-worker',
    displayName: 'Archived review worker',
    displayNameSource: 'auto',
    archivedAt: fixtureNow - 86400000,
    lastSeenAt: fixtureNow - 30 * 86400000,
    quota: {
      primaryPct: 15,
      secondaryPct: 25,
      resetsAt: fixtureNow - 1000,
      secondaryResetsAt: fixtureNow - 1000,
      accountId: 'account-secondary',
      readAt: fixtureNow - 3600000,
      stale: true,
    },
  });
  snapshot.agentCounts = { online: 6, recent: 1, archived: 1 };
  return snapshotSchema.parse(snapshot);
}
