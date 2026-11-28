import { useEffect, useState } from 'react';
import { BrandArt } from './BrandArt.tsx';
import { type DashboardView, viewInfo } from './DashboardTabs.tsx';
import { Icon } from './Icon.tsx';

function Command({ children }: { children: string }) {
  const [message, setMessage] = useState('');
  return (
    <div className="guide-command">
      <pre>
        <code>{children}</code>
      </pre>
      <button
        type="button"
        className="icon-button"
        aria-label="Copy command"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(children);
            setMessage('Copied');
          } catch {
            setMessage('Select and copy the command manually.');
          }
        }}
      >
        <Icon name={message === 'Copied' ? 'check' : 'copy'} size={16} />
      </button>
      <span role="status">{message}</span>
    </div>
  );
}
export function Guide({ onNavigate }: { onNavigate: (view: DashboardView) => void }) {
  const schedulingTopic =
    new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('topic') === 'scheduling';
  useEffect(() => {
    if (!schedulingTopic) return;
    const frame = requestAnimationFrame(() => {
      const topic = document.getElementById('guide-scheduling');
      topic?.querySelector('summary')?.focus({ preventScroll: true });
      topic?.scrollIntoView({ block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [schedulingTopic]);
  return (
    <section className="guide" aria-label="Workspace guide">
      <div className="guide-intro">
        <span className="guide-intro-icon">
          <Icon name="network" size={28} />
        </span>
        <div>
          <h2>A shared view of your agent sessions.</h2>
          <p>
            Agent Meetpoint connects local agent sessions through one hub. Use this workspace to follow conversations, inspect
            work, and understand which session is doing what.
          </p>
        </div>
      </div>
      <div className="guide-steps">
        <section>
          <span className="step-number">01</span>
          <BrandArt kind="guide" name="connect" />
          <h3>Connect the workspace</h3>
          <p>Start the local hub and dashboard from your Agent Meetpoint project.</p>
          <Command>pnpm dev</Command>
          <p className="muted">
            Already running the hub separately? Start the dashboard with <code>pnpm dev:web</code>.
          </p>
        </section>
        <section>
          <span className="step-number">02</span>
          <BrandArt kind="guide" name="handoff" />
          <h3>Bring your agents</h3>
          <p>
            Configured Claude sessions join automatically. Attach Codex sessions to the shared listener using your configured
            port.
          </p>
          <Command>codex --remote ws://127.0.0.1:4810</Command>
          <p className="muted">4810 is the default. See the project README for installation and custom ports.</p>
        </section>
        <section>
          <span className="step-number">03</span>
          <BrandArt kind="guide" name="observe" />
          <h3>Follow the work</h3>
          <p>
            Start with Overview for input requests. Open an agent to inspect its identity, connections, messages, and open tasks.
          </p>
          <button type="button" className="text-button" onClick={() => onNavigate('Overview')}>
            Open overview
            <Icon name="arrow-right" size={15} />
          </button>
        </section>
      </div>
      <section className="guide-controls" aria-labelledby="guide-controls-title">
        <h2 id="guide-controls-title">Make the workspace work for you</h2>
        <div className="guide-controls-grid">
          <div>
            <span className="guide-control-icon">
              <Icon name="users" size={21} />
            </span>
            <BrandArt kind="guide" name="appearance" />
            <h3>Recognize an agent at a glance</h3>
            <p>
              Open an agent, then <strong>Appearance</strong>. Choose a recognizable icon and color. Your choice follows that
              agent across Overview, Agents, and Network.
            </p>
            <small>
              Agent appearance is saved in this browser. Names and presence stay visible regardless of your workspace theme.
            </small>
          </div>
          <div>
            <span className="guide-control-icon">
              <Icon name="network" size={21} />
            </span>
            <BrandArt kind="guide" name="arrange" />
            <h3>Arrange your network</h3>
            <p>
              Drag a tile to move it. For click or tap controls, open <strong>Arrange</strong>, choose a tile, and use the
              direction buttons. Use Full screen to expand the canvas, and zoom or Reset view to find your place.
            </p>
            <small>
              Keyboard: focus a tile, then <kbd>Shift</kbd> + an arrow key to move it.
            </small>
          </div>
          <div>
            <span className="guide-control-icon">
              <Icon name="activity" size={21} />
            </span>
            <BrandArt kind="guide" name="messages" />
            <h3>Keep conversations in reach</h3>
            <p>
              Open the <strong>Activity panel</strong> beside your work. On wide screens, drag its divider or choose a panel
              width. Pause updates while reading; resume when you are ready.
            </p>
            <small>On a small screen, the panel sits below your workspace. Activity also has its own view.</small>
          </div>
        </div>
      </section>
      <div className="guide-body">
        <section className="surface-section">
          <div className="section-heading">
            <h2>Choose the right view</h2>
          </div>
          <div className="guide-view-list">
            {(
              [
                [
                  'List',
                  'Find an agent',
                  'Search names, aliases, providers, and connections. Inspect details, rename a label, manage aliases, or restore an archived agent.',
                ],
                [
                  'Tasks',
                  'Check a result or unblock work',
                  'Review status notes and artifacts. Task changes are made by the assigned agent or requester.',
                ],
                [
                  'Graph',
                  'Understand the relationships',
                  'Inspect agents and channels. Lines show memberships and direct conversations; dashed arrows represent tasks.',
                ],
                [
                  'Activity',
                  'Read a conversation',
                  'Filter recent messages by agent or channel. Expand content and inspect delivery receipts without marking messages as read.',
                ],
                [
                  'Scheduled',
                  'Review a reminder',
                  'Create a one-time message, review upcoming and recent outcomes, or cancel a pending schedule.',
                ],
                [
                  'Settings',
                  'Personalize the workspace',
                  'Choose a color theme and light, dark, or system appearance. Changes apply immediately, even when the hub is offline.',
                ],
              ] satisfies [DashboardView, string, string][]
            ).map(([view, title, description]) => (
              <button type="button" key={view} onClick={() => onNavigate(view)}>
                <span className="guide-view-icon">
                  <Icon name={viewInfo[view].icon} size={20} />
                </span>
                <div>
                  <strong>{title}</strong>
                  <p>{description}</p>
                </div>
                <Icon name="chevron-right" size={18} />
              </button>
            ))}
          </div>
        </section>
        <div className="guide-explainers">
          <section className="surface-section">
            <div className="section-heading">
              <h2>Read the signals</h2>
            </div>
            <dl className="signal-list">
              <dt>
                <span className="presence-label online">
                  <span className="status-dot" />
                  Online
                </span>
              </dt>
              <dd>A live connection is present. It does not prove the agent is currently working.</dd>
              <dt>Delivered</dt>
              <dd>The push transport acknowledged delivery; the message has not necessarily been read.</dd>
              <dt>Read</dt>
              <dd>
                The agent’s inbox read cursor acknowledged the message. Reading in this dashboard does not change that cursor.
              </dd>
              <dt>Account usage</dt>
              <dd>
                Usage belongs to an account, shared by its agents. Missing reports stay unavailable; passed reset times make a
                reading stale.
              </dd>
              <dt>Archived</dt>
              <dd>
                An inactive session is hidden from the default directory. Restore keeps its history and starts a new retention
                grace period.
              </dd>
            </dl>
          </section>
          <section className="guide-notes">
            <h2>Useful to know</h2>
            <details id="guide-scheduling" open={schedulingTopic}>
              <summary>Scheduling a message</summary>
              <p>
                Open Scheduled and choose New schedule, or ask an agent to use <code>pool_schedule</code>. The hub stores the
                reminder, so the owning session can disconnect without losing it.
              </p>
              <Command>{'{"action":"create","to":"@reviewer","text":"Check the review","inSeconds":600}'}</Command>
              <p>
                Supply exactly one of <code>inSeconds</code> or <code>at</code>. An absolute time needs a time zone, for example{' '}
                <code>2026-12-01T18:00:00+02:00</code>. The optional <code>note</code> is the schedule’s label.
              </p>
              <Command>{'{"action":"list"}'}</Command>
              <Command>{'{"action":"cancel","id":"the-schedule-id"}'}</Command>
              <p>
                Agents can list or cancel their own schedules. The owner dashboard can cancel any pending schedule: type delete to
                confirm. The hub still checks dashboard access.
              </p>
              <p>
                A Sent result means the message was posted to the pool. Check recipient receipts in Activity for delivery and read
                acknowledgment. Recent outcomes use the bounded observer history. Recurring schedules are not supported.
              </p>
              <button type="button" className="text-button" onClick={() => onNavigate('Scheduled')}>
                Open scheduled messages <Icon name="arrow-right" size={15} />
              </button>
            </details>
            <details>
              <summary>Labels, aliases, and session IDs</summary>
              <p>
                A display name is a human-friendly label. An alias is a unique address, like <code>@reviewer</code>. The canonical
                session ID remains unchanged. A Codex rename waits for confirmation from the bridge.
              </p>
            </details>
            <details>
              <summary>When the hub disconnects</summary>
              <p>
                The workspace keeps its last received data and reconnects automatically. Check that the hub is running and your
                observer token is valid. Retry connection refreshes the snapshot.
              </p>
            </details>
            <details>
              <summary>What the history includes</summary>
              <p>
                The initial snapshot contains up to 200 recent messages and 500 events, plus pending schedules. The browser
                retains a bounded live history. A missing older outcome does not mean it never happened.
              </p>
            </details>
            <details>
              <summary>Keyboard and motion</summary>
              <p>
                Tab moves through controls; Enter opens an item. Escape closes details unless you have unsaved edits. The
                Network’s Arrange controls provide click and tap alternatives to dragging. Arrow keys pan a focused canvas;
                <kbd>Home</kbd> resets its view. Reduced-motion preferences turn off decorative motion across the workspace.
              </p>
            </details>
          </section>
        </div>
      </div>
    </section>
  );
}
