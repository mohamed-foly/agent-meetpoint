import type { z } from 'zod';
import { type Agent, LIMITS, type Message, type Part, taskStatusMessageDataSchema, type taskStatusSchema } from './schemas.ts';

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
function time(at: number): string {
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
function partsText(parts: Part[]): string {
  return parts
    .map((part) =>
      'text' in part ? part.text : 'url' in part ? `[file: ${part.filename ?? part.url}]` : `[data ${dataText(part.data)}]`,
    )
    .join(' ');
}
export function formatPushMessage(
  message: Message,
  taskStatus?: z.infer<typeof taskStatusSchema>,
  agents: readonly Agent[] = [],
): string {
  const short = (id: string) => (id.length > 32 ? id.slice(0, 8) : id);
  const label = (id: string) => {
    const agent = agents.find((agent) => agent.id === id || agent.name === id);
    const displayName =
      agent?.displayName && agent.displayName !== agent.id && agent.displayName !== agent.name ? agent.displayName : undefined;
    return oneLine(displayName ?? agent?.aliases?.[0] ?? short(id));
  };
  let text = oneLine(partsText(message.parts));
  for (const part of message.parts) {
    if (!('data' in part)) continue;
    const result = taskStatusMessageDataSchema.safeParse(part.data);
    if (!result.success) continue;
    const status = result.data;
    const note =
      message.parts.flatMap((p) => ('text' in p ? [p.text] : [])).join(' ') ||
      status.note ||
      (taskStatus?.state === status.state && taskStatus.message ? partsText(taskStatus.message) : '');
    text = oneLine(
      `Task ${short(status.taskId)} -> ${status.state.replace('TASK_STATE_', '')}${status.title ? `: ${status.title}` : ''}${note ? `${status.title ? ' · ' : ': '}${note}` : ''}${status.artifactName ? ` · artifact ${status.artifactName}` : ''}`,
    );
    break;
  }
  const preview =
    text.length > LIMITS.pushChars
      ? `${text.slice(0, LIMITS.pushChars)}… (+${text.length - LIMITS.pushChars} chars: pool_read seq=${message.seq})`
      : text;
  const channel = message.channel.startsWith('dm:') ? 'DM' : `#${message.channel}`;
  return `#${message.seq} [${channel}] @${label(message.from)} ${time(message.createdAt)}: ${preview}`;
}
