import type { Schedule, ScheduleRun } from '@agent-meetpoint/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import { cancelSchedule } from '../data/schedules.ts';
import type { PoolState } from '../data/store.ts';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel, durationLabel } from './labels.ts';
import { MessageParts } from './MessageParts.tsx';

export function ScheduleCard({
  schedule,
  run,
  state,
  mock,
  onCanceled,
  token,
  enabled = true,
}: {
  schedule: Schedule;
  run: ScheduleRun | undefined;
  state: PoolState;
  mock: boolean;
  onCanceled: (schedule: Schedule) => void;
  token?: string;
  enabled?: boolean;
}) {
  const id = useId();
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (schedule.status !== 'pending') return;
    const timer = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(timer);
  }, [schedule.status]);
  const target = schedule.action.to.startsWith('@')
    ? agentLabel(schedule.action.to.slice(1), state)
    : channelLabel(schedule.action.to.slice(1), state);
  const due = schedule.nextRunAt ?? Date.parse(schedule.trigger.at);
  const date = new Date(due);
  const preview = schedule.action.parts
    .map((part) => ('text' in part ? part.text : 'url' in part ? (part.filename ?? part.url) : 'Structured data attached'))
    .join('\n');
  const label =
    schedule.status === 'done'
      ? 'Sent'
      : schedule.status === 'pending'
        ? 'Scheduled'
        : schedule.status === 'running'
          ? 'Executing'
          : schedule.status;
  return (
    <article className={`schedule-card wf-schedule-card schedule-${schedule.status}`}>
      <div className="wf-schedule-date" title={`Scheduled for ${date.toLocaleString()}`}>
        <span>{date.toLocaleDateString([], { month: 'short', day: 'numeric' })}</span>
        <strong>{date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</strong>
        {schedule.status === 'pending' && (
          <small>{due > now ? `in ${durationLabel(due - now)}` : 'Due · awaiting execution'}</small>
        )}
        {schedule.status === 'running' && <small>In progress</small>}
      </div>
      <div className="wf-schedule-content">
        <header>
          <h4 title={schedule.id}>{schedule.note || `Message to ${target}`}</h4>
          <span className={`wf-schedule-status schedule-${schedule.status}`}>{label}</span>
        </header>
        <p className="wf-schedule-people">
          <span title={schedule.owner}>{agentLabel(schedule.owner, state)}</span>
          <Icon name="arrow-right" />
          <span title={schedule.action.to}>{target}</span>
        </p>
        <p className="wf-schedule-preview">{preview.length > 180 ? `${preview.slice(0, 180)}…` : preview}</p>
        {run?.error && (
          <p className="wf-inline-error">
            <Icon name="alert" />
            {run.error}
          </p>
        )}
        <div className="wf-schedule-actions">
          <details className="wf-schedule-detail">
            <summary>
              Message details <Icon name="chevron-down" className="wf-schedule-detail-arrow" />
            </summary>
            <div>
              <MessageParts parts={schedule.action.parts} state={state} />
              <dl className="wf-detail-grid">
                <dt>Scheduled for</dt>
                <dd>
                  <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
                </dd>
                <dt>Schedule ID</dt>
                <dd>
                  <code>{schedule.id}</code>
                </dd>
                {schedule.id.startsWith('web-') && (
                  <>
                    <dt>Created via</dt>
                    <dd>Owner dashboard</dd>
                  </>
                )}
                <dt>Recipient</dt>
                <dd>
                  <code>{schedule.action.to}</code>
                </dd>
                {run && (
                  <>
                    <dt>Last execution</dt>
                    <dd>
                      <time dateTime={new Date(run.firedAt).toISOString()}>{new Date(run.firedAt).toLocaleString()}</time> ·{' '}
                      {run.status}
                      {run.status === 'delivered' ? ' to pool' : ''}
                      {run.late ? ' · late' : ''}
                    </dd>
                  </>
                )}
              </dl>
              {schedule.status !== 'pending' && schedule.status !== 'running' && !run && (
                <p className="wf-caption">Execution details are not present in the recent observer history.</p>
              )}
              {run?.status === 'delivered' && (
                <p className="wf-caption">
                  The message was posted to the pool. Recipient delivery and reading are tracked separately in Activity.
                </p>
              )}
            </div>
          </details>
          {schedule.status === 'pending' && (
            <details className="wf-cancel">
              <summary>Cancel schedule</summary>
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (busyRef.current) return;
                  const form = event.currentTarget;
                  const confirmation = new FormData(form).get('confirmation');
                  if (confirmation !== 'delete' || !enabled) return;
                  busyRef.current = true;
                  setBusy(true);
                  setError('');
                  try {
                    const result: Schedule = mock
                      ? { ...schedule, status: 'canceled', nextRunAt: null, updatedAt: Date.now() }
                      : await cancelSchedule(schedule.id, confirmation, token ? { token } : {});
                    if (result.status !== 'canceled')
                      throw new Error('The hub has not confirmed cancellation. Refresh the schedule status before trying again.');
                    onCanceled(result);
                    setConfirmation('');
                    form.reset();
                  } catch (caught) {
                    setError(caught instanceof Error ? caught.message : 'Unable to cancel schedule. Your input has been kept.');
                  } finally {
                    busyRef.current = false;
                    setBusy(false);
                  }
                }}
              >
                <strong>Cancel this scheduled message?</strong>
                <p>
                  {mock ? 'This changes the demo only.' : 'This cancels the pending message using your dashboard access.'} The
                  schedule will not send its message.
                </p>
                <label htmlFor={`${id}-confirmation`}>
                  Type <code>delete</code> to confirm
                  <input
                    id={`${id}-confirmation`}
                    name="confirmation"
                    required
                    value={confirmation}
                    onChange={(event) => setConfirmation(event.target.value)}
                    autoComplete="off"
                    disabled={busy || !enabled}
                  />
                </label>
                {!enabled && <p className="wf-caption">Reconnect to the hub before canceling.</p>}
                <div className="wf-cancel-buttons">
                  <button type="submit" className="wf-danger-button" disabled={busy || !enabled || confirmation !== 'delete'}>
                    {busy ? 'Canceling…' : mock ? 'Confirm demo cancellation' : 'Confirm cancel'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={(event) => {
                      const details = event.currentTarget.closest('details');
                      if (details) details.open = false;
                    }}
                  >
                    Keep schedule
                  </button>
                </div>
                {error && (
                  <p role="alert" className="wf-inline-error">
                    <Icon name="alert" />
                    {error}
                  </p>
                )}
              </form>
            </details>
          )}
        </div>
      </div>
    </article>
  );
}
