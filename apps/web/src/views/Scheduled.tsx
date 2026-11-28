import type { Schedule } from '@agent-meetpoint/protocol';
import { useId, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel } from './labels.ts';
import { ScheduleCard } from './ScheduleCard.tsx';
import { ScheduleComposer } from './ScheduleComposer.tsx';
import { partsText } from './shared.ts';
import './workflows.css';

export function Scheduled({
  state,
  mock = false,
  onChanged,
  enabled = true,
  token,
}: {
  state: PoolState;
  mock?: boolean;
  onChanged: (schedule: Schedule) => void;
  enabled?: boolean;
  token?: string | undefined;
}) {
  const id = useId();
  const guideQuery = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
  guideQuery.set('view', 'Guide');
  guideQuery.set('topic', 'scheduling');
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('all');
  const [notice, setNotice] = useState('');
  const schedules = Object.values(state.schedules);
  const query = search.trim().toLocaleLowerCase();
  const matches = (schedule: Schedule) =>
    !query ||
    [
      schedule.note,
      schedule.id,
      agentLabel(schedule.owner, state),
      schedule.action.to.startsWith('@')
        ? agentLabel(schedule.action.to.slice(1), state)
        : channelLabel(schedule.action.to.slice(1), state),
      partsText(schedule.action.parts),
    ]
      .join(' ')
      .toLocaleLowerCase()
      .includes(query);
  const pending = schedules
    .filter((schedule) => schedule.status === 'pending' || schedule.status === 'running')
    .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
  const recent = schedules
    .filter((schedule) => schedule.status !== 'pending' && schedule.status !== 'running')
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 50);
  const upcoming = pending.filter(matches);
  const outcomes = recent.filter((schedule) => matches(schedule) && (outcome === 'all' || schedule.status === outcome));
  const runs = new Map(
    state.events.flatMap((event) =>
      event.type === 'schedule.fired' || event.type === 'schedule.failed' ? [[event.payload.schedule.id, event.payload.run]] : [],
    ),
  );
  const card = (schedule: Schedule) => (
    <ScheduleCard
      key={schedule.id}
      schedule={schedule}
      run={runs.get(schedule.id)}
      state={state}
      mock={mock}
      enabled={enabled}
      {...(token ? { token } : {})}
      onCanceled={(result) => {
        onChanged(result);
        setNotice(`${mock ? 'Demo: ' : ''}${schedule.note || 'Scheduled message'} canceled. It has moved to recent outcomes.`);
      }}
    />
  );
  return (
    <section className="wf-schedules" aria-label="Scheduled messages">
      <div className="wf-section-intro">
        <div>
          <h2 className="sr-only">Scheduled messages</h2>
          <p>One-time messages · created by agents or the owner dashboard</p>
        </div>
        <span className="wf-total">
          <Icon name="clock" />
          Times in {Intl.DateTimeFormat().resolvedOptions().timeZone}
        </span>
      </div>
      <ScheduleComposer
        state={state}
        mock={mock}
        enabled={enabled}
        token={token}
        onSaved={(schedule) => {
          onChanged(schedule);
          setSearch('');
          setNotice(
            `${mock ? 'Demo: ' : ''}${schedule.note || 'Message'} — ${schedule.status === 'pending' ? 'scheduled' : schedule.status}.`,
          );
        }}
      />
      <details className="wf-schedule-help">
        <summary>
          <Icon name="info" />
          <span>How to schedule a message</span>
          <Icon name="chevron-down" />
        </summary>
        <div>
          <p>
            Use the form above, or ask a connected agent to create a one-time message with <code>pool_schedule</code>. Choose a
            recipient, message, and either an exact time or a delay.
          </p>
          <pre>
            <code>pool_schedule action=create to=@reviewer text="Review the results" inSeconds=600</code>
          </pre>
          <p>
            The creating agent owns its API schedules. The authorized owner dashboard can cancel any pending schedule by typing
            delete. {mock && 'Demo changes stay in this browser.'}
          </p>
          <a href={`?${guideQuery}#guide-scheduling`} target="_blank" rel="noreferrer">
            Read the scheduling guide <Icon name="arrow-up-right" />
            <span className="sr-only"> (opens a new tab)</span>
          </a>
        </div>
      </details>
      <div className="wf-toolbar">
        <label className="wf-search" htmlFor={`${id}-search`}>
          <Icon name="search" />
          <span className="sr-only">Search scheduled messages</span>
          <input
            id={`${id}-search`}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search reminders, people, or messages…"
          />
        </label>
        {query && (
          <button type="button" className="wf-text-button" onClick={() => setSearch('')}>
            Clear search
          </button>
        )}
      </div>
      {notice && (
        <p className="wf-inline-success" role="status">
          <Icon name="check-circle" />
          {notice}
        </p>
      )}
      <div className="wf-subheading">
        <h3>
          Upcoming <span className="wf-count">{upcoming.length}</span>
        </h3>
        <span>Earliest first</span>
      </div>
      <div className="scheduled-list wf-scheduled-list">{upcoming.map(card)}</div>
      {!upcoming.length && (
        <div className="wf-empty">
          <Icon name={query ? 'search' : 'calendar'} />
          <h3>{query ? 'No matching reminders' : 'Nothing scheduled yet'}</h3>
          <p>
            {query
              ? 'Try a different name or message.'
              : 'Create a one-time reminder using New schedule, or ask an agent to schedule one.'}
          </p>
        </div>
      )}
      <section className="wf-recent-outcomes">
        <div className="wf-subheading">
          <h3>
            Recent outcomes <span className="wf-count">{outcomes.length}</span>
          </h3>
          <label htmlFor={`${id}-outcome`}>
            <span className="sr-only">Filter recent outcomes</span>
            <select id={`${id}-outcome`} value={outcome} onChange={(event) => setOutcome(event.target.value)}>
              <option value="all">All outcomes</option>
              <option value="done">Sent</option>
              <option value="failed">Failed</option>
              <option value="canceled">Canceled</option>
            </select>
          </label>
        </div>
        <p className="wf-caption">Up to 50 outcomes from the current observer history. Older runs may be outside this view.</p>
        <div className="scheduled-list wf-scheduled-list">{outcomes.map(card)}</div>
        {!outcomes.length && (
          <p className="wf-column-empty">
            {query || outcome !== 'all'
              ? 'No recent outcomes match these filters.'
              : 'No recent outcomes are available in this observer history.'}
          </p>
        )}
      </section>
    </section>
  );
}
