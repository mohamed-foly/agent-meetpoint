import {
  type Agent,
  type Channel,
  formatPushMessage,
  LIMITS,
  type Message,
  type Part,
  type Task,
} from '@agent-meetpoint/protocol';

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
export function time(at: number): string {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
function dataText(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.map((item: unknown) => dataText(item)).join(', ');
  if (typeof value === 'object')
    return Object.entries(value)
      .map(([key, item]) => `${key}=${dataText(item)}`)
      .join(' ');
  return String(value);
}
export function partsText(parts: Part[]): string {
  return parts
    .map((part) =>
      'text' in part ? part.text : 'url' in part ? `[file: ${part.filename ?? part.url}]` : `[data ${dataText(part.data)}]`,
    )
    .join(' ');
}
export function messageLine(message: Message, full = false): string {
  const text = oneLine(partsText(message.parts));
  const preview =
    !full && text.length > LIMITS.previewChars
      ? `${text.slice(0, LIMITS.previewChars)}… (+${text.length - LIMITS.previewChars} chars: pool_read seq=${message.seq})`
      : text;
  return `#${message.seq} [#${message.channel}] @${message.from} ${time(message.createdAt)}: ${preview}`;
}
export const channelMessageLine = formatPushMessage;
export const agentLine = (agent: Agent) =>
  `@${agent.name}${agent.displayName && agent.displayName !== agent.name ? ` label=${oneLine(agent.displayName)}` : ''}${agent.aliases?.length ? ` aliases=${agent.aliases.map((alias) => `@${alias}`).join(',')}` : ''} ${agent.kind} ${agent.presence}${agent.activity ? ` · ${oneLine(agent.activity)}` : ''}${
    agent.quota
      ? ` · quota primary=${agent.quota.primaryPct ?? '?'}% secondary=${agent.quota.secondaryPct ?? '?'}% resetsAt=${agent.quota.resetsAt ?? '?'}${(agent.quota.primaryPct ?? 0) > 90 ? ' WARNING >90%' : ''}`
      : ''
  }${(agent.connections ?? [])
    .map(
      (session) =>
        ` · ${session.client} pid=${session.pid} startedAt=${session.startedAt}${session.threadId ? ` thread=${session.threadId}` : ''}${session.host ? ` host=${session.host}` : ''}${session.sessionId ? ` session=${session.sessionId}` : ''}`,
    )
    .join('')}${(agent.connections?.length ?? 0) > 1 ? ' WARNING shared inbox' : ''}`;
export const channelLine = (channel: Channel) =>
  `#${channel.name} ${channel.visibility} ${channel.members.length} members · ${channel.unread ?? 0} unread${channel.topic ? ` · ${oneLine(channel.topic)}` : ''}`;
export const taskLine = (task: Task) =>
  `task ${task.id} ${task.status.state.replace('TASK_STATE_', '')} to @${task.assignee} · ${oneLine(task.title)}`;
export function taskDetail(task: Task & { history: Message[] }): string {
  return [
    taskLine(task),
    ...(task.status.message ? [`status: ${oneLine(partsText(task.status.message))}`] : []),
    ...task.artifacts.map((a) => `artifact ${oneLine(a.name)}: ${oneLine(partsText(a.parts))}`),
    ...task.history.slice(-10).map((m) => messageLine(m)),
  ].join('\n');
}
