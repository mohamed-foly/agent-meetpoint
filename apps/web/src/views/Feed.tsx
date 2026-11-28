import type { Part, TaskState } from '@agent-meetpoint/protocol';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { BrandArt } from './BrandArt.tsx';
import { DeliveryStatus } from './DeliveryStatus.tsx';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel, connectionText, shortId } from './labels.ts';
import { MessageParts, taskStatusData } from './MessageParts.tsx';
import { SearchPicker } from './SearchPicker.tsx';
import { partsText, stateLabel, timeLabel } from './shared.ts';
import './workflows.css';

interface FeedRow {
  key: string;
  seq: number;
  at: number;
  agent: string;
  channel: string;
  contextId: string | null;
  task: string | null;
  parts: Part[];
  messageSeq: number | null;
  status: TaskState | null;
  text: string;
  event: boolean;
}

/** Coalesce a status event only with its closest matching, unused system message. */
export function activityRows(state: PoolState): FeedRow[] {
  const messageRows: FeedRow[] = state.messages.map((message) => {
    const status = message.parts.flatMap((part) => ('data' in part ? (taskStatusData(part.data) ?? []) : []))[0];
    const readable = message.parts
      .map((part) => {
        if ('text' in part) return part.text;
        if ('url' in part) return part.filename ?? part.url;
        const update = taskStatusData(part.data);
        return update
          ? `${state.tasks[update.taskId]?.title ?? `Task ${shortId(update.taskId)}`} · ${stateLabel(update.state)}${update.note ? ` — ${update.note}` : ''}`
          : 'Structured data';
      })
      .join('\n');
    return {
      key: `m-${message.messageId}`,
      seq: message.seq,
      at: message.createdAt,
      agent: message.from,
      channel: message.channel,
      contextId: message.contextId,
      task: message.taskId ?? status?.taskId ?? null,
      parts: message.parts,
      messageSeq: message.seq,
      status: status?.state ?? null,
      text: readable,
      event: false,
    };
  });
  const channelsById = new Map(Object.values(state.channels).map((channel) => [channel.id, channel.name]));
  const usedMessages = new Set<string>();
  const eventRows: FeedRow[] = state.events.flatMap((event): FeedRow[] => {
    if (event.type !== 'task.created' && event.type !== 'task.status' && event.type !== 'task.artifact') return [];
    const id = event.type === 'task.created' ? event.payload.id : event.payload.taskId;
    const task = event.type === 'task.created' ? event.payload : state.tasks[id];
    const status = event.type === 'task.artifact' ? null : event.payload.status.state;
    const author = event.type === 'task.status' ? event.payload.by : (task?.requester ?? '');
    if (status && task) {
      let duplicate: FeedRow | undefined;
      let closest = Infinity;
      for (const row of messageRows) {
        if (
          row.task !== id ||
          row.status !== status ||
          row.agent !== author ||
          row.contextId !== task.contextId ||
          usedMessages.has(row.key)
        )
          continue;
        const distance = Math.abs(row.at - event.at);
        if (distance <= 2000 && distance < closest) {
          duplicate = row;
          closest = distance;
        }
      }
      if (duplicate) {
        usedMessages.add(duplicate.key);
        return [];
      }
    }
    const text =
      event.type === 'task.status'
        ? partsText(event.payload.status.message)
        : event.type === 'task.artifact'
          ? `Artifact added: ${event.payload.artifact.name}`
          : 'Task submitted';
    return [
      {
        key: `e-${event.seq}`,
        seq: event.seq,
        at: event.at,
        agent: event.type === 'task.artifact' ? (task?.assignee ?? '') : author,
        channel: task ? (channelsById.get(task.contextId) ?? '') : '',
        contextId: task?.contextId ?? null,
        task: id,
        parts: event.type === 'task.status' ? (event.payload.status.message ?? []) : [],
        messageSeq: null,
        status,
        text: `${task?.title ?? `Task ${shortId(id)}`}${text ? ` — ${text}` : ''}`,
        event: true,
      },
    ];
  });
  return [...messageRows, ...eventRows].sort((a, b) => a.at - b.at || a.seq - b.seq);
}

export function Feed({ state, onSelect }: { state: PoolState; onSelect?: (name: string) => void }) {
  const [agent, setAgent] = useState('');
  const [channel, setChannel] = useState('');
  const [tasksOnly, setTasksOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  const pane = useRef<HTMLElement>(null);
  const pendingAnnouncement = useRef(0);
  const previousKeys = useRef<Set<string> | null>(null);
  const [announcement, setAnnouncement] = useState({ text: '', id: 0 });
  const allRows = useMemo(() => activityRows(state), [state]);
  const { tasks } = state;
  const rows = useMemo(
    () =>
      allRows.filter(
        (row) =>
          (!agent ||
            row.agent === agent ||
            (row.task && (tasks[row.task]?.requester === agent || tasks[row.task]?.assignee === agent))) &&
          (!channel || row.channel === channel) &&
          (!tasksOnly || row.task),
      ),
    [allRows, agent, channel, tasks, tasksOnly],
  );
  const filterKey = `${agent}:${channel}:${tasksOnly}`;
  const priorFilter = useRef(filterKey);
  const filterCount = Number(Boolean(agent)) + Number(Boolean(channel)) + Number(tasksOnly);
  const setFollow = (value: boolean) => {
    followingRef.current = value;
    setFollowing(value);
    if (value) {
      setUnseen(0);
      pane.current?.scrollTo({ top: pane.current.scrollHeight });
    }
  };
  useEffect(() => {
    const previous = previousKeys.current;
    const changedFilter = filterKey !== priorFilter.current;
    const added = previous?.size && !changedFilter ? rows.filter((row) => !previous.has(row.key)).length : 0;
    previousKeys.current = new Set(allRows.map((row) => row.key));
    priorFilter.current = filterKey;
    pendingAnnouncement.current += added;
    if (changedFilter) setUnseen(0);
    if (followingRef.current) pane.current?.scrollTo({ top: pane.current.scrollHeight });
    else if (added) setUnseen((count) => count + added);
  }, [allRows, rows, filterKey]);
  useEffect(() => {
    const timer = setInterval(() => {
      const count = pendingAnnouncement.current;
      if (!count) return;
      pendingAnnouncement.current = 0;
      setAnnouncement((previous) => ({ text: `${count} new activity ${count === 1 ? 'item' : 'items'}.`, id: previous.id + 1 }));
    }, 2000);
    return () => clearInterval(timer);
  }, []);
  const clear = () => {
    setAgent('');
    setChannel('');
    setTasksOnly(false);
  };
  return (
    <aside className="feed wf-feed" aria-label="Live feed">
      <div className="wf-feed-heading">
        <div>
          <h2>Activity</h2>
          <p>Recent messages & task updates</p>
        </div>
        <button
          type="button"
          className="wf-icon-button"
          aria-label="Filter activity"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <Icon name="filter" />
          {filterCount > 0 && <span className="wf-filter-count">{filterCount}</span>}
        </button>
      </div>
      <div className="wf-feed-controls">
        <button
          type="button"
          className={`wf-follow ${following ? 'is-following' : ''}`}
          aria-pressed={following}
          onClick={() => setFollow(!following)}
        >
          <Icon name={following ? 'pause' : 'play'} />
          {following ? 'Following latest' : 'Follow latest'}
        </button>
        <span className="wf-caption">{rows.length} in view</span>
      </div>
      <div className="wf-feed-filters" hidden={!filtersOpen}>
        <SearchPicker
          label="Agent"
          value={agent}
          onChange={setAgent}
          options={Object.values(state.agents)
            .filter((item) => item.archivedAt == null || item.name === agent)
            .map((item) => ({
              value: item.name,
              label: agentLabel(item.name, state),
              search: `${item.name} ${item.kind} ${connectionText(item)}`,
            }))}
        />
        <SearchPicker
          label="Channel"
          value={channel}
          onChange={setChannel}
          options={Object.values(state.channels).map((item) => ({
            value: item.name,
            label: channelLabel(item, state),
            search: item.name,
          }))}
        />
        <div className="wf-filter-footer">
          <label className="check">
            <input type="checkbox" checked={tasksOnly} onChange={(event) => setTasksOnly(event.target.checked)} />
            Only tasks
          </label>
          {filterCount > 0 && (
            <button type="button" className="wf-text-button" onClick={clear}>
              Clear filters
            </button>
          )}
        </div>
      </div>
      {!filtersOpen && filterCount > 0 && (
        <div className="wf-applied-filters">
          <span>
            {filterCount} active {filterCount === 1 ? 'filter' : 'filters'}
          </span>
          <button type="button" className="wf-text-button" onClick={clear}>
            Clear
          </button>
        </div>
      )}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        <span key={announcement.id}>{announcement.text}</span>
      </div>
      <section
        className="feed-scroll wf-feed-scroll"
        ref={pane}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The scrollable activity region needs keyboard scrolling when no entry is expanded.
        tabIndex={0}
        aria-label="Recent activity entries"
        onScroll={() => {
          const el = pane.current;
          if (!el) return;
          const nearEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 45;
          if (!nearEnd && followingRef.current) {
            followingRef.current = false;
            setFollowing(false);
          }
          if (nearEnd && followingRef.current) setUnseen(0);
        }}
      >
        {!rows.length && (
          <div className="wf-empty wf-feed-empty">
            {filterCount ? (
              <Icon name="search" />
            ) : (
              <BrandArt kind="empty-states" name="empty-messages" className="brand-empty" />
            )}
            <h3>{filterCount ? 'No matching activity' : 'No recent activity'}</h3>
            <p>
              {filterCount
                ? 'Adjust the agent or channel filter to see more.'
                : 'New messages and task updates will appear here as the pool works.'}
            </p>
            {filterCount > 0 && (
              <button type="button" onClick={clear}>
                Clear filters
              </button>
            )}
          </div>
        )}
        {rows.map((row) => (
          <article
            className={`wf-feed-row ${row.task ? 'is-task' : ''}`}
            key={row.key}
            data-message-seq={row.messageSeq ?? undefined}
          >
            <div className="wf-feed-sender">
              <span className={`wf-feed-avatar kind-${state.agents[row.agent]?.kind ?? 'other'}`} aria-hidden="true">
                <Icon name={row.task ? 'tasks' : 'terminal'} />
              </span>
              {onSelect && state.agents[row.agent] ? (
                <button type="button" className="wf-person" title={row.agent} onClick={() => onSelect(row.agent)}>
                  {agentLabel(row.agent, state)}
                </button>
              ) : (
                <strong title={row.agent}>{row.agent ? agentLabel(row.agent, state) : 'Task update'}</strong>
              )}
              <time dateTime={new Date(row.at).toISOString()} title={new Date(row.at).toLocaleString()}>
                {timeLabel(row.at)}
              </time>
            </div>
            <div className="wf-feed-route">
              {row.channel ? channelLabel(row.channel, state) : 'Task activity'}
              {row.task && <span title={row.task}> · {shortId(row.task)}</span>}
            </div>
            <details className="wf-message">
              <summary>
                <span className="wf-feed-preview">{row.text.length > 190 ? `${row.text.slice(0, 190)}…` : row.text}</span>
                <span className="wf-message-trigger">
                  {row.messageSeq === null ? 'View update' : 'Message & delivery'}
                  <Icon name="chevron-down" />
                </span>
              </summary>
              <div className="wf-message-body">
                {row.event && (
                  <strong>{row.task ? (state.tasks[row.task]?.title ?? `Task ${shortId(row.task)}`) : 'Task update'}</strong>
                )}
                {row.event && row.status && <span className={`state-chip state-${row.status}`}>{stateLabel(row.status)}</span>}
                {row.parts.length ? <MessageParts parts={row.parts} state={state} /> : <p className="message-text">{row.text}</p>}
                {row.messageSeq !== null && (
                  <>
                    <p className="wf-caption">Message #{row.messageSeq}</p>
                    <DeliveryStatus seq={row.messageSeq} state={state} />
                  </>
                )}
              </div>
            </details>
          </article>
        ))}
      </section>
      {unseen > 0 && (
        <button type="button" className="wf-new-activity" onClick={() => setFollow(true)}>
          {unseen} new {unseen === 1 ? 'update' : 'updates'}
          <Icon name="chevron-down" />
        </button>
      )}
      <p className="wf-feed-footnote">Recent observer history · older activity may be outside this view.</p>
    </aside>
  );
}
