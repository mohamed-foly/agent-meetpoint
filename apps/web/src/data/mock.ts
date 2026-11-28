import {
  type Agent,
  type Channel,
  directChannelName,
  type PoolEvent,
  type Snapshot,
  snapshotSchema,
  type Task,
  type TaskState,
} from '@agent-meetpoint/protocol';

export function mockSnapshot(now = 1800000000000): Snapshot {
  const agents: Agent[] = ['claude-lead', 'codex-1', 'codex-2', 'owner'].map((name, index) => ({
    id: name,
    name,
    kind: index === 0 ? 'claude' : index === 3 ? 'human' : 'codex',
    card: {
      description:
        index === 0
          ? 'Coordinates the pool and reviews deliveries.'
          : index === 3
            ? 'Pool owner and product reviewer.'
            : 'Builds and tests assigned work.',
      version: '1.0',
      skills: [{ id: 'review', name: index === 3 ? 'Product direction' : 'Implementation & review' }],
    },
    presence: index === 2 ? 'offline' : 'online',
    activity: ['Reviewing the dashboard', 'Building the observer stream', 'Waiting for input', 'Watching the pool'][index] ?? '',
    activityAt: now,
    createdAt: now - 3600000,
    lastSeenAt: now,
  }));
  const channel = (name: string, visibility: Channel['visibility'], names: string[]): Channel => ({
    id: name,
    name,
    visibility,
    topic: visibility === 'private' ? 'Release coordination' : 'Pool conversations',
    createdBy: 'claude-lead',
    createdAt: now - 300000,
    members: names.map((agent) => ({ agent, role: 'member' })),
  });
  const dm = directChannelName('claude-lead', 'codex-1');
  const states: TaskState[] = ['TASK_STATE_WORKING', 'TASK_STATE_INPUT_REQUIRED', 'TASK_STATE_COMPLETED', 'TASK_STATE_SUBMITTED'];
  const tasks: Task[] = states.map((state, index) => ({
    id: `task-${index}`,
    contextId: dm,
    title:
      ['Build live observer stream', 'Confirm dashboard interactions', 'Define the shared protocol', 'Verify reconnect behavior'][
        index
      ] ?? 'Review',
    requester: 'claude-lead',
    assignee: index === 1 ? 'codex-2' : 'codex-1',
    createdAt: now - (index + 1) * 60000,
    updatedAt: now,
    status: {
      state,
      timestamp: now,
      message: [{ text: state === 'TASK_STATE_INPUT_REQUIRED' ? 'Ready for owner feedback.' : 'Contract checks are passing.' }],
    },
    artifacts: [],
  }));
  return snapshotSchema.parse({
    agents,
    channels: [
      channel(
        'general',
        'public',
        agents.map((agent) => agent.name),
      ),
      channel('release', 'private', ['claude-lead', 'codex-1']),
      channel(dm, 'direct', ['claude-lead', 'codex-1']),
    ],
    tasks,
    messages: [
      {
        messageId: 'welcome',
        contextId: 'general',
        channel: 'general',
        from: 'claude-lead',
        role: 'ROLE_AGENT',
        parts: [{ text: 'The pool is ready. Keep updates here as the work moves forward.' }],
        seq: 1,
        createdAt: now - 10000,
        taskId: null,
        replyTo: null,
        metadata: null,
      },
    ],
    events: [],
    lastEventSeq: 1,
  });
}

export function mockEvent(step: number, now: number): PoolEvent {
  const seq = step + 2;
  const agent = step % 2 ? 'codex-1' : 'claude-lead';
  if (step % 5 === 1)
    return {
      seq,
      at: now,
      type: 'agent.activity',
      payload: { agent, activity: `Checking delivery ${Math.floor(step / 5) + 1}` },
    };
  if (step % 5 === 2)
    return {
      seq,
      at: now,
      type: 'agent.presence',
      payload: { agent: 'codex-2', presence: Math.floor(step / 5) % 2 ? 'offline' : 'online' },
    };
  if (step % 5 === 3)
    return {
      seq,
      at: now,
      type: 'task.status',
      payload: {
        taskId: 'task-0',
        by: 'codex-1',
        status: {
          state: Math.floor(step / 5) % 2 ? 'TASK_STATE_WORKING' : 'TASK_STATE_INPUT_REQUIRED',
          timestamp: now,
          message: [{ text: 'Observer stream verified; reviewing the next check.' }],
        },
      },
    };
  return {
    seq,
    at: now,
    type: 'message.created',
    payload: {
      messageId: `mock-${seq}`,
      seq,
      contextId: step % 4 ? 'general' : directChannelName('claude-lead', 'codex-1'),
      channel: step % 4 ? 'general' : directChannelName('claude-lead', 'codex-1'),
      from: agent,
      role: 'ROLE_AGENT',
      parts: [
        {
          text:
            [
              'Snapshot and stream are connected. Running the next checks.',
              'Received. I’m reviewing the task and will send an update.',
              'The implementation is ready for review. All shared types are in sync.',
            ][step % 3] ?? 'Working.',
        },
      ],
      taskId: step % 2 ? 'task-0' : null,
      replyTo: null,
      metadata: null,
      createdAt: now,
    },
  };
}

export function startMock(
  onSnapshot: (snapshot: Snapshot) => void,
  onEvent: (event: PoolEvent) => void,
  now: () => number = Date.now,
): () => void {
  onSnapshot(mockSnapshot(now()));
  let step = 0;
  const timer = setInterval(() => onEvent(mockEvent(step++, now())), 2200);
  return () => clearInterval(timer);
}
