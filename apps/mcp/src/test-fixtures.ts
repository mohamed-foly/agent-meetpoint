import type { Agent, Channel, Message, Task } from '@agent-meetpoint/protocol';

export const agent: Agent = {
  id: 'agent-1',
  name: 'codex-1',
  kind: 'codex',
  card: { description: '', version: '0.0.0', skills: [] },
  presence: 'online',
  activity: null,
  activityAt: null,
  createdAt: 0,
  lastSeenAt: null,
};
export const message: Message = {
  messageId: 'message-1',
  contextId: 'channel-1',
  taskId: null,
  role: 'ROLE_AGENT',
  parts: [{ text: 'hello' }],
  metadata: null,
  seq: 1,
  channel: 'general',
  from: 'codex-1',
  replyTo: null,
  createdAt: 0,
};
export const channel: Channel = {
  id: 'channel-1',
  name: 'general',
  visibility: 'public',
  topic: null,
  createdBy: 'codex-1',
  createdAt: 0,
  members: [{ agent: 'codex-1', role: 'owner' }],
  unread: 0,
};
export const task: Task = {
  id: 'task-1',
  contextId: 'channel-1',
  status: { state: 'TASK_STATE_SUBMITTED', message: null, timestamp: 0 },
  artifacts: [],
  title: 'Build it',
  requester: 'codex-1',
  assignee: 'claude-1',
  createdAt: 0,
  updatedAt: 0,
};
