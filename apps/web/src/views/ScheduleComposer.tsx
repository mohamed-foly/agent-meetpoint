import type { DashboardScheduleRequest, Schedule } from '@agent-meetpoint/protocol';
import { useId, useRef, useState } from 'react';
import { createSchedule } from '../data/schedules.ts';
import type { PoolState } from '../data/store.ts';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel } from './labels.ts';

export function localDateTime(date: Date): string {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function ScheduleComposer({
  state,
  mock,
  enabled,
  token,
  onSaved,
}: {
  state: PoolState;
  mock: boolean;
  enabled: boolean;
  token?: string | undefined;
  onSaved: (schedule: Schedule) => void;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [sender, setSender] = useState('');
  const [to, setTo] = useState('');
  const [at, setAt] = useState(() => localDateTime(new Date(Date.now() + 10 * 60_000)));
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const previous = useRef<{ fingerprint: string; requestId: string } | null>(null);
  const agents = Object.values(state.agents).filter((agent) => agent.archivedAt == null);
  const recipients = [
    ...agents.map((agent) => ({ value: `@${agent.name}`, label: `${agentLabel(agent.name, state)} (@${agent.name})` })),
    ...Object.values(state.channels)
      .filter(
        (channel) =>
          channel.visibility === 'public' ||
          (channel.visibility === 'private' && channel.members.some((member) => member.agent === sender)),
      )
      .map((channel) => ({ value: `#${channel.name}`, label: channelLabel(channel, state) })),
  ];
  const validSender = agents.some((agent) => agent.name === sender);
  const validRecipient = recipients.some((recipient) => recipient.value === to);
  const canSubmit = enabled && validSender && validRecipient && text.trim().length > 0 && Boolean(at) && !busy;
  return (
    <section className="schedule-composer" aria-label="Create a scheduled message">
      <div className="composer-heading">
        <div>
          <h3>Schedule a message</h3>
          <p>Choose a sender, recipient and delivery time. The hub stores the message until it is due.</p>
        </div>
        <button
          type="button"
          className="primary-button"
          aria-expanded={open}
          aria-controls={`${id}-form`}
          onClick={() => {
            if (!open && !text && !note && !previous.current && new Date(at).getTime() <= Date.now())
              setAt(localDateTime(new Date(Date.now() + 10 * 60_000)));
            setOpen(!open);
          }}
        >
          <Icon name={open ? 'minus' : 'plus'} size={16} /> {open ? 'Hide form' : 'New schedule'}
        </button>
      </div>
      {!enabled && <p className="wf-caption">Reconnect to the hub before creating or canceling schedules.</p>}
      {!agents.length && <p className="wf-caption">Register an agent before scheduling a message.</p>}
      <form
        id={`${id}-form`}
        hidden={!open}
        onSubmit={async (event) => {
          event.preventDefault();
          if (!canSubmit || submitting.current) return;
          setError('');
          const date = new Date(at);
          if (!Number.isFinite(date.getTime()) || localDateTime(date) !== at) {
            setError('Choose a valid local date and time. This time may not exist in your time zone.');
            return;
          }
          const payload = {
            sender,
            trigger: { kind: 'at' as const, at: date.toISOString() },
            action: { kind: 'message' as const, to, parts: [{ text }] },
            ...(note.trim() ? { note: note.trim() } : {}),
          };
          const fingerprint = JSON.stringify(payload);
          const retry = previous.current?.fingerprint === fingerprint;
          if (!retry && date.getTime() <= Date.now()) {
            setError('Choose a future delivery time.');
            return;
          }
          submitting.current = true;
          setBusy(true);
          try {
            if (!retry) previous.current = { fingerprint, requestId: crypto.randomUUID() };
            const requestId = previous.current?.requestId;
            if (!requestId) throw new Error('Unable to create a request ID. Use localhost or HTTPS.');
            const request: DashboardScheduleRequest = { ...payload, requestId };
            const schedule: Schedule = mock
              ? {
                  id: `web-${requestId}`,
                  owner: sender,
                  trigger: request.trigger,
                  action: request.action,
                  status: 'pending',
                  nextRunAt: date.getTime(),
                  leaseUntil: null,
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  ...(request.note ? { note: request.note } : {}),
                }
              : await createSchedule(request, token ? { token } : {});
            onSaved(schedule);
            previous.current = null;
            setText('');
            setNote('');
            setAt(localDateTime(new Date(Date.now() + 10 * 60_000)));
            setOpen(false);
          } catch (caught) {
            setError(
              `${caught instanceof Error ? caught.message : 'Unable to schedule message.'} Your draft is preserved. Retry without editing to reuse the same request, or check the schedule list before changing it.`,
            );
          } finally {
            submitting.current = false;
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy || !enabled}>
          <legend className="sr-only">Message details</legend>
          <div className="composer-fields">
            <div className="composer-field">
              <label htmlFor={`${id}-sender`}>Schedule on behalf of</label>
              <select
                id={`${id}-sender`}
                value={sender}
                required
                aria-describedby={`${id}-sender-help`}
                onChange={(event) => {
                  setSender(event.target.value);
                  setTo('');
                }}
              >
                <option value="">Select sending agent</option>
                {agents.map((agent) => (
                  <option key={agent.name} value={agent.name}>
                    {agentLabel(agent.name, state)} ({agent.name})
                  </option>
                ))}
              </select>
              <small id={`${id}-sender-help`}>The message will be sent as this agent, using your owner dashboard access.</small>
            </div>
            <div className="composer-field">
              <label htmlFor={`${id}-to`}>Recipient</label>
              <select id={`${id}-to`} value={to} required disabled={!validSender} onChange={(event) => setTo(event.target.value)}>
                <option value="">Select agent or channel</option>
                {recipients.map((recipient) => (
                  <option key={recipient.value} value={recipient.value}>
                    {recipient.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="composer-field">
              <label htmlFor={`${id}-at`}>Delivery time (local)</label>
              <input
                id={`${id}-at`}
                type="datetime-local"
                required
                value={at}
                aria-describedby={`${id}-at-help`}
                onChange={(event) => setAt(event.target.value)}
              />
              <small id={`${id}-at-help`}>
                {Intl.DateTimeFormat().resolvedOptions().timeZone}
                {at && Number.isFinite(new Date(at).getTime()) ? ` · ${new Date(at).toISOString()}` : ''}
              </small>
            </div>
            <div className="composer-field">
              <label htmlFor={`${id}-note`}>Label (optional)</label>
              <input
                id={`${id}-note`}
                value={note}
                maxLength={500}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Follow-up, reminder…"
              />
            </div>
            <div className="composer-field composer-message">
              <label htmlFor={`${id}-message`}>Message</label>
              <textarea
                id={`${id}-message`}
                rows={4}
                required
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Write the message the recipient should receive"
              />
            </div>
          </div>
        </fieldset>
        <p className="wf-caption">
          {mock
            ? 'Demo only. The message will not be delivered.'
            : 'One-time delivery. An offline recipient can read the message later. Hub time, message-size and access limits still apply.'}
        </p>
        {error && (
          <p className="wf-inline-error" role="alert">
            {error}
          </p>
        )}
        <div className="composer-actions">
          <button type="submit" className="primary-button" disabled={!canSubmit}>
            <Icon name="calendar" />
            {busy ? 'Scheduling…' : 'Schedule message'}
          </button>
          <button type="button" disabled={busy} onClick={() => setOpen(false)}>
            Close (keep draft)
          </button>
        </div>
      </form>
    </section>
  );
}
