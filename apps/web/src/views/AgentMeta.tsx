import type { Agent } from '@agent-meetpoint/protocol';
import { useEffect, useState } from 'react';
import { restoreAgent } from '../data/directory.ts';
import { isDerivedLabel } from './labels.ts';

export function relativeTime(at: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}
export function LastSeen({ agent }: { agent: Agent }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  if (agent.presence !== 'offline') return null;
  return (
    <small className="last-seen">
      Last seen{' '}
      {agent.lastSeenAt === null ? (
        'not reported'
      ) : (
        <time dateTime={new Date(agent.lastSeenAt).toISOString()} title={new Date(agent.lastSeenAt).toLocaleString()}>
          {relativeTime(agent.lastSeenAt, now)}
        </time>
      )}
    </small>
  );
}
export function LabelOrigin({ agent }: { agent: Agent }) {
  return isDerivedLabel(agent) ? (
    <span className="label-origin" title="Automatically derived label">
      derived
    </span>
  ) : null;
}
export function RestoreButton({
  agent,
  onRestored,
  mock = false,
}: {
  agent: Agent;
  onRestored?: (agent: Agent) => void;
  mock?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (agent.archivedAt == null) return null;
  return (
    <div className="restore-agent">
      <span className="badge">Archived</span>{' '}
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const restored: Agent = mock
              ? { ...agent, archivedAt: null, restoredAt: Date.now() }
              : await restoreAgent(agent.name, new URLSearchParams(location.search).get('token') ?? undefined);
            onRestored?.(restored);
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Unable to restore agent');
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? 'Restoring…' : 'Restore'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
