import type { Agent, Quota } from '@agent-meetpoint/protocol';
import { useEffect, useState } from 'react';
import { relativeTime } from './AgentMeta.tsx';
import { agentBaseLabel } from './labels.ts';

export function quotaLevel(value: number | null, warning = 50, critical = 80): string {
  return value === null ? 'unknown' : value >= critical ? 'critical' : value >= warning ? 'warning' : 'normal';
}
const quotaKey = (quota: Quota): string =>
  `${quota.primaryPct}/${quota.secondaryPct}/${quota.resetsAt}/${quota.secondaryResetsAt}`;
export const quotaGroupKey = (agent: Agent): string =>
  agent.quota?.accountId ? `account:${agent.quota.accountId}` : `unknown:${agent.name}`;
export function quotaIsStale(quota: Quota, now: number): boolean {
  return quota.stale === true || [quota.resetsAt, quota.secondaryResetsAt].some((at) => at != null && at <= now);
}
export function sharedQuotas(agents: Agent[]): Map<string, Quota> {
  const groups = new Map<string, Quota>();
  for (const agent of agents) {
    if (!agent.quota) continue;
    const key = quotaGroupKey(agent);
    const previous = groups.get(key);
    if (!previous || (agent.quota.readAt ?? -1) > (previous.readAt ?? -1)) groups.set(key, agent.quota);
  }
  return groups;
}
export function quotaDiffers(agent: Agent, common: Map<string, Quota>): boolean {
  const quota = common.get(quotaGroupKey(agent));
  return Boolean(agent.quota && quota && quotaKey(agent.quota) !== quotaKey(quota));
}
export function QuotaWindows({ quota, warning = 50, critical = 80 }: { quota: Quota; warning?: number; critical?: number }) {
  return (
    <div className="quota-windows">
      {[
        { label: 'Primary window usage', value: quota.primaryPct, reset: quota.resetsAt },
        { label: 'Secondary window usage', value: quota.secondaryPct, reset: quota.secondaryResetsAt },
      ].map(({ label, value, reset }) => (
        <div key={label} className={`quota-window quota-${quotaLevel(value, warning, critical)}`}>
          <span>
            {label}: <strong>{value === null ? 'Not reported' : `${value}% used`}</strong>
          </span>
          {value !== null && <meter aria-label={label} min={0} max={100} value={value} />}
          {value !== null && value >= warning && <span>{value >= critical ? 'High usage' : 'Usage warning'}</span>}
          <small>{reset != null ? `Resets ${new Date(reset).toLocaleString()}` : 'Reset time not reported'}</small>
        </div>
      ))}
    </div>
  );
}
export function QuotaFreshness({ quota }: { quota: Quota }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  // Hub flags are authoritative; known elapsed resets also become stale between stream updates.
  const stale = quotaIsStale(quota, now);
  return (
    <p className={`quota-freshness${stale ? ' quota-warning' : ''}`}>
      {stale ? 'Stale, last read ' : 'Last read '}
      {quota.readAt == null ? (
        'not reported'
      ) : (
        <time dateTime={new Date(quota.readAt).toISOString()} title={new Date(quota.readAt).toLocaleString()}>
          {relativeTime(quota.readAt, now)}
        </time>
      )}
    </p>
  );
}
export function QuotaMeters({ agents }: { agents: Agent[] }) {
  const [warning, setWarning] = useState(50);
  const [critical, setCritical] = useState(80);
  const common = sharedQuotas(agents);
  const reportLabels = new Map(agents.map((agent) => [quotaGroupKey(agent), agentBaseLabel(agent)]));
  if (!common.size) return null;
  return (
    <details className="account-quotas">
      <summary>
        <strong>Account usage</strong>
        <span className="quota-summary">
          {[...common.values()].filter((quota) => quota.accountId).length} accounts ·{' '}
          {[...common.values()].filter((quota) => !quota.accountId).length} reports without account ID
          {[...common.values()].some((quota) => quotaIsStale(quota, Date.now())) && ' · stale readings'}
        </span>
      </summary>
      <h3 className="sr-only">Shared account quota details</h3>
      <p className="muted">
        Known accounts are shown once using their latest reading. Reports without an account ID remain separate.
      </p>
      {[...common].map(([key, quota]) => (
        <section key={key} className="quota-account" data-account={quota.accountId ?? undefined}>
          <h4>
            {quota.accountId
              ? `Account ${quota.accountId}`
              : `Account not reported · ${reportLabels.get(key) ?? 'Unidentified report'}`}
          </h4>
          <QuotaFreshness quota={quota} />
          <QuotaWindows quota={quota} warning={warning} critical={critical} />
        </section>
      ))}
      <details>
        <summary>Usage warning thresholds</summary>
        <div className="directory-controls">
          <label>
            Warning at %
            <input
              type="number"
              min={1}
              max={critical - 1}
              value={warning}
              onChange={(event) => {
                const value = event.currentTarget.valueAsNumber;
                if (Number.isFinite(value) && value > 0 && value < critical) setWarning(value);
              }}
            />
          </label>
          <label>
            High usage at %
            <input
              type="number"
              min={warning + 1}
              max={100}
              value={critical}
              onChange={(event) => {
                const value = event.currentTarget.valueAsNumber;
                if (Number.isFinite(value) && value > warning && value <= 100) setCritical(value);
              }}
            />
          </label>
        </div>
      </details>
    </details>
  );
}
export function QuotaDifference({ agent }: { agent: Agent }) {
  return agent.quota ? (
    <details className="quota-difference">
      <summary>Different quota report for {agentBaseLabel(agent)}</summary>
      <QuotaFreshness quota={agent.quota} />
      <QuotaWindows quota={agent.quota} />
    </details>
  ) : null;
}
