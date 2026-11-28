import { type Task, type TaskState, taskStateSchema } from '@agent-meetpoint/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { BrandArt } from './BrandArt.tsx';
import { Icon } from './Icon.tsx';
import { agentLabel, durationLabel } from './labels.ts';
import { MessageParts } from './MessageParts.tsx';
import { isOpen, partsText, stateLabel } from './shared.ts';
import './workflows.css';

const activeColumns: { state: TaskState; title: string; description: string }[] = [
  { state: 'TASK_STATE_SUBMITTED', title: 'Queued', description: 'Waiting for the assignee to start' },
  { state: 'TASK_STATE_WORKING', title: 'In progress', description: 'Work is underway' },
  { state: 'TASK_STATE_INPUT_REQUIRED', title: 'Needs input', description: 'Waiting for a response or decision' },
];

function Person({ name, state, onSelect }: { name: string; state: PoolState; onSelect?: (name: string) => void }) {
  return onSelect ? (
    <button type="button" className="wf-person" title={name} onClick={() => onSelect(name)}>
      {agentLabel(name, state)}
    </button>
  ) : (
    <span title={name}>{agentLabel(name, state)}</span>
  );
}

function TaskItem({
  task,
  state,
  now,
  onSelect,
  initiallyExpanded = false,
}: {
  task: Task;
  state: PoolState;
  now: number;
  onSelect?: (name: string) => void;
  initiallyExpanded?: boolean;
}) {
  const detailsElement = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (initiallyExpanded && detailsElement.current) detailsElement.current.open = true;
  }, [initiallyExpanded]);
  const open = isOpen(task);
  const elapsed = Math.max(0, (open ? now : task.updatedAt) - task.createdAt);
  const notes =
    task.status.message
      ?.map((part) => ('text' in part ? part.text : 'url' in part ? (part.filename ?? part.url) : 'Structured data attached'))
      .join('\n') ?? '';
  const history = state.messages.filter((message) => message.taskId === task.id);
  return (
    <details ref={detailsElement} className={`wf-task-card state-${task.status.state}`}>
      <summary>
        <span className="wf-task-topline">
          <span className={`state-chip state-${task.status.state}`}>{stateLabel(task.status.state)}</span>
          <span className="wf-detail-chevron">
            <Icon name="chevron-down" />
          </span>
        </span>
        <span className="wf-task-title">{task.title}</span>
        {notes && <span className="wf-task-note">{notes}</span>}
        <span className="wf-task-meta">
          <span title={task.assignee}>{agentLabel(task.assignee, state)}</span>
          <span title={`${elapsed.toLocaleString()} ms elapsed`}>
            <Icon name="clock" />
            {durationLabel(elapsed)}
          </span>
        </span>
        {task.artifacts.length > 0 && (
          <span className="wf-artifact-count">
            <Icon name="link" />
            {task.artifacts.length} {task.artifacts.length === 1 ? 'artifact' : 'artifacts'}
          </span>
        )}
      </summary>
      <div className="wf-task-detail">
        <dl className="wf-detail-grid">
          <dt>Requested by</dt>
          <dd>
            <Person name={task.requester} state={state} {...(onSelect ? { onSelect } : {})} />
          </dd>
          <dt>Assigned to</dt>
          <dd>
            <Person name={task.assignee} state={state} {...(onSelect ? { onSelect } : {})} />
          </dd>
          <dt>Created</dt>
          <dd>
            <time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleString()}</time>
          </dd>
          <dt>Last update</dt>
          <dd>
            <time dateTime={new Date(task.updatedAt).toISOString()}>{new Date(task.updatedAt).toLocaleString()}</time>
          </dd>
          <dt>Task ID</dt>
          <dd>
            <code>{task.id}</code>
          </dd>
        </dl>
        {task.status.message?.length ? (
          <section className="wf-detail-section">
            <h4>Latest status note</h4>
            <MessageParts parts={task.status.message} state={state} />
          </section>
        ) : null}
        <section className="wf-detail-section">
          <h4>
            Artifacts <span className="wf-count">{task.artifacts.length}</span>
          </h4>
          {task.artifacts.length ? (
            task.artifacts.map((artifact) => (
              <div className="wf-artifact" key={artifact.artifactId}>
                <strong>{artifact.name}</strong>
                {artifact.description && <p>{artifact.description}</p>}
                <MessageParts parts={artifact.parts} state={state} />
              </div>
            ))
          ) : (
            <p className="muted">No artifacts attached to this task.</p>
          )}
        </section>
        {history.length > 0 && (
          <details className="wf-task-history">
            <summary>
              Recent task messages <span className="wf-count">{history.length}</span>
            </summary>
            <p className="wf-caption">Messages available in the current observer history.</p>
            {history.map((message) => (
              <article key={message.messageId}>
                <div className="wf-history-meta">
                  <Person name={message.from} state={state} {...(onSelect ? { onSelect } : {})} />
                  <time dateTime={new Date(message.createdAt).toISOString()}>{new Date(message.createdAt).toLocaleString()}</time>
                </div>
                <MessageParts parts={message.parts} state={state} />
              </article>
            ))}
          </details>
        )}
        <p className="wf-caption">Task updates are made by the participating agents.</p>
      </div>
    </details>
  );
}

export function TaskBoard({
  state,
  onSelect,
  focusTask,
}: {
  state: PoolState;
  onSelect?: (name: string) => void;
  focusTask?: { id: string; request: number } | null;
}) {
  const id = useId();
  const [now, setNow] = useState(Date.now);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [layout, setLayout] = useState<'board' | 'list'>('board');
  const [dismissedInspection, setDismissedInspection] = useState<string | null>(null);
  const inspectionElement = useRef<HTMLElement>(null);
  const searchElement = useRef<HTMLInputElement>(null);
  const inspectionKey = focusTask ? `${focusTask.id}:${focusTask.request}` : null;
  const inspecting = inspectionKey !== null && inspectionKey !== dismissedInspection;
  const inspectedTask = focusTask ? state.tasks[focusTask.id] : undefined;
  useEffect(() => {
    if (!inspecting || !inspectionKey) return;
    const frame = requestAnimationFrame(() => {
      const section = inspectionElement.current;
      // Prefer the task summary when available; the heading is the missing-task fallback.
      const target =
        section?.querySelector<HTMLElement>('.wf-task-card > summary') ??
        section?.querySelector<HTMLElement>('[data-inspection-heading]');
      target?.focus({ preventScroll: true });
      section?.scrollIntoView({
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
        block: 'start',
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [inspectionKey, inspecting]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const tasks = Object.values(state.tasks).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const query = search.trim().toLocaleLowerCase();
  const filtered = tasks.filter(
    (task) =>
      (status === 'all' || task.status.state === status) &&
      (!query ||
        [task.title, task.id, agentLabel(task.assignee, state), agentLabel(task.requester, state), partsText(task.status.message)]
          .join(' ')
          .toLocaleLowerCase()
          .includes(query)),
  );
  const finished = filtered.filter((task) => !isOpen(task));
  const renderTask = (task: Task) => (
    <TaskItem key={task.id} task={task} state={state} now={now} {...(onSelect ? { onSelect } : {})} />
  );
  return (
    <section className="wf-tasks" aria-label="Task board">
      <div className="wf-task-summary">
        <h2 className="sr-only">Task workspace</h2>
        <span className="wf-caption">Open a task to inspect its brief, people, and artifacts.</span>
        <span className="wf-total">
          <strong>{tasks.filter(isOpen).length}</strong> open · {tasks.length} recorded
        </span>
      </div>
      {inspecting && focusTask && (
        <section
          ref={inspectionElement}
          aria-labelledby={`${id}-inspection`}
          className="wf-focus-inspection"
          style={{ marginBottom: 24, scrollMarginBlockStart: 96 }}
        >
          <div className="wf-subheading">
            <h3 id={`${id}-inspection`} data-inspection-heading tabIndex={-1}>
              Task inspection
            </h3>
            <button
              type="button"
              className="wf-text-button"
              onClick={() => {
                setDismissedInspection(inspectionKey);
                requestAnimationFrame(() => searchElement.current?.focus());
              }}
            >
              <Icon name="close" />
              Close inspection
            </button>
          </div>
          <p className="wf-caption">This task is shown independently of the filters below.</p>
          {inspectedTask ? (
            <div className="wf-task-list">
              <TaskItem
                key={inspectionKey}
                task={inspectedTask}
                state={state}
                now={now}
                initiallyExpanded
                {...(onSelect ? { onSelect } : {})}
              />
            </div>
          ) : (
            <div className="wf-empty" role="status">
              <Icon name="info" />
              <h4>Task unavailable</h4>
              <p>
                Task <code>{focusTask.id}</code> is not in the current observer data. Close this inspection to return to your task
                list.
              </p>
            </div>
          )}
        </section>
      )}
      <div className="wf-toolbar">
        <label className="wf-search" htmlFor={`${id}-search`}>
          <Icon name="search" />
          <span className="sr-only">Search tasks</span>
          <input
            ref={searchElement}
            id={`${id}-search`}
            type="search"
            placeholder="Search tasks or people…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label className="wf-filter" htmlFor={`${id}-status`}>
          <span className="sr-only">Task state</span>
          <select id={`${id}-status`} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="all">All states</option>
            {taskStateSchema.options.map((value) => (
              <option key={value} value={value}>
                {stateLabel(value)}
              </option>
            ))}
          </select>
        </label>
        <fieldset className="wf-segment">
          <legend className="sr-only">Task layout</legend>
          <button type="button" aria-pressed={layout === 'board'} onClick={() => setLayout('board')}>
            <Icon name="tasks" />
            Board
          </button>
          <button type="button" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}>
            <Icon name="menu" />
            List
          </button>
        </fieldset>
      </div>
      {(query || status !== 'all') && (
        <div className="wf-filter-result" role="status">
          <span>
            {filtered.length} of {tasks.length} tasks
          </span>
          <button
            type="button"
            className="wf-text-button"
            onClick={() => {
              setSearch('');
              setStatus('all');
            }}
          >
            Clear filters
          </button>
        </div>
      )}
      {!tasks.length ? (
        <div className="wf-empty">
          <BrandArt kind="empty-states" name="empty-tasks" className="brand-empty" />
          <h3>No tasks in the pool yet</h3>
          <p>
            Tasks will appear when an agent submits a brief with <code>pool_task</code>. You can inspect their status and
            artifacts here.
          </p>
        </div>
      ) : !filtered.length ? (
        <div className="wf-empty">
          <Icon name="search" />
          <h3>No matching tasks</h3>
          <p>Try another search or clear the state filter.</p>
          <button
            type="button"
            onClick={() => {
              setSearch('');
              setStatus('all');
            }}
          >
            Clear filters
          </button>
        </div>
      ) : layout === 'list' ? (
        <div className="wf-task-list">{filtered.map(renderTask)}</div>
      ) : (
        <>
          <div className="wf-board">
            {activeColumns
              .filter((column) => status === 'all' || status === column.state)
              .map((column) => {
                const items = filtered.filter((task) => task.status.state === column.state);
                return (
                  <section className={`wf-task-column state-${column.state}`} key={column.state}>
                    <header>
                      <h3>
                        <span className="wf-state-dot" />
                        {column.title}
                        <span className="wf-count">{items.length}</span>
                      </h3>
                      <p>{column.description}</p>
                    </header>
                    <div className="wf-column-items">
                      {items.map(renderTask)}
                      {!items.length && <p className="wf-column-empty">No {column.title.toLocaleLowerCase()} tasks</p>}
                    </div>
                  </section>
                );
              })}
          </div>
          {(status === 'all' || finished.length > 0) && (
            <section className="wf-finished">
              <div className="wf-subheading">
                <h3>
                  Finished tasks <span className="wf-count">{finished.length}</span>
                </h3>
                <span>Most recently updated first</span>
              </div>
              {finished.length ? (
                <div className="wf-task-list">{finished.map(renderTask)}</div>
              ) : (
                <p className="wf-column-empty">Completed, failed, canceled and rejected tasks appear here.</p>
              )}
            </section>
          )}
        </>
      )}
      <p className="wf-workspace-note">
        <Icon name="info" />
        Read-only task observation. Open a task for its full note, participants, identifiers, and artifacts.
      </p>
    </section>
  );
}
