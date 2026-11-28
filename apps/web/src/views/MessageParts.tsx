import { type Part, type TaskState, taskStateSchema } from '@agent-meetpoint/protocol';
import type { PoolState } from '../data/store.ts';
import { shortId } from './labels.ts';
import { stateLabel } from './shared.ts';

export function taskStatusData(
  data: unknown,
): { taskId: string; state: TaskState; artifactName: string | null; note: string | null } | null {
  if (
    typeof data !== 'object' ||
    data === null ||
    !('kind' in data) ||
    data.kind !== 'task.status' ||
    !('taskId' in data) ||
    typeof data.taskId !== 'string' ||
    !('state' in data)
  )
    return null;
  const state = taskStateSchema.safeParse(data.state);
  if (!state.success) return null;
  return {
    taskId: data.taskId,
    state: state.data,
    artifactName: 'artifactName' in data && typeof data.artifactName === 'string' ? data.artifactName : null,
    note: 'note' in data && typeof data.note === 'string' ? data.note : null,
  };
}
export function MessageParts({ parts, state }: { parts: Part[]; state: PoolState }) {
  return (
    <>
      {parts.map((part, index) => {
        // Parts have no protocol identifier; their stable position is the key within this immutable message.
        const key = `${index}`;
        if ('data' in part) {
          const status = taskStatusData(part.data);
          if (status)
            return (
              <div key={key}>
                <p className="task-title" title={status.taskId}>
                  {state.tasks[status.taskId]?.title ?? `Task ${shortId(status.taskId)}`}
                </p>
                <span className={`state-chip state-${status.state}`}>{stateLabel(status.state)}</span>
                {status.note && <p className="message-text">{status.note}</p>}
                {status.artifactName && <p className="message-text">Artifact: {status.artifactName}</p>}
              </div>
            );
          return (
            <details key={key}>
              <summary>Structured data</summary>
              <pre>
                <code>{JSON.stringify(part.data, null, 2) ?? 'null'}</code>
              </pre>
            </details>
          );
        }
        if ('url' in part) {
          let safe = false;
          try {
            safe = ['http:', 'https:'].includes(new URL(part.url).protocol);
          } catch {
            /* Local paths remain readable text. */
          }
          return (
            <p className="message-file" key={key}>
              {safe ? (
                <a href={part.url} target="_blank" rel="noreferrer">
                  {part.filename ?? part.url}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
              ) : (
                <code>{part.filename ?? part.url}</code>
              )}
              {part.filename && <small>{part.url}</small>}
            </p>
          );
        }
        const text = part.text;
        return text.length > 300 ? (
          <details key={key}>
            <summary>{text.slice(0, 300)}… Expand</summary>
            <p className="message-text">{text}</p>
          </details>
        ) : (
          <p className="message-text" key={key}>
            {text}
          </p>
        );
      })}
    </>
  );
}
