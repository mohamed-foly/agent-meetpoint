import { type Part, type Task, TERMINAL_STATES } from '@agent-meetpoint/protocol';

export const partsText = (parts: Part[] | null): string =>
  parts
    ?.map((part) => ('text' in part ? part.text : 'url' in part ? (part.filename ?? part.url) : JSON.stringify(part.data)))
    .join('\n') ?? '';
export const stateLabel = (state: string): string => state.replace('TASK_STATE_', '').replaceAll('_', ' ').toLowerCase();
export const isOpen = (task: Task): boolean => !TERMINAL_STATES.includes(task.status.state);
export const timeLabel = (time: number): string => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
