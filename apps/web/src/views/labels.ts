import type { Agent, Channel } from '@agent-meetpoint/protocol';
import type { PoolState } from '../data/store.ts';

const uuid = /^[a-f0-9]{8}-[a-f0-9-]{27,}$/i;
export function isDerivedLabel(agent: Agent): boolean {
  if (agent.displayNameSource) return agent.displayNameSource === 'auto';
  return !agent.aliases?.length && uuid.test(agent.displayName ?? agent.name);
}
export function shortId(id: string): string {
  return id.length > 14 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id;
}
export function agentBaseLabel(agent: Agent): string {
  if (agent.displayName?.trim() && !uuid.test(agent.displayName)) return agent.displayName;
  if (agent.aliases?.[0]) return agent.aliases[0];
  if (!uuid.test(agent.name)) return agent.name;
  const connection = agent.connections?.[0];
  return `${connection?.client ?? agent.kind}${connection?.host ? ` · ${connection.host}` : ''} session`;
}
export function agentLabel(name: string, state: Pick<PoolState, 'agents'>): string {
  const agent = state.agents[name];
  if (!agent) return uuid.test(name) ? `Session ${shortId(name)}` : name;
  const base = agentBaseLabel(agent);
  const duplicate = Object.values(state.agents).some((other) => other.name !== name && agentBaseLabel(other) === base);
  if (!duplicate && (agent.displayName || agent.aliases?.length || !uuid.test(agent.name))) return base;
  const abbreviated = shortId(agent.id);
  const collision = Object.values(state.agents).some((other) => other.name !== name && shortId(other.id) === abbreviated);
  return `${base} · ${collision ? agent.id : abbreviated}`;
}
export function channelLabel(channel: Channel | string, state: Pick<PoolState, 'agents' | 'channels'>): string {
  const item = typeof channel === 'string' ? state.channels[channel] : channel;
  const name = typeof channel === 'string' ? channel : channel.name;
  if (item?.visibility === 'direct' || name.startsWith('dm:')) {
    const members = item?.members.map((member) => member.agent) ?? name.slice(3).split('+');
    const names = [...new Set(members)].map((member) => agentLabel(member, state));
    return names.length === 1 ? `${names[0]} (self)` : names.join(' and ');
  }
  return `#${name}`;
}
export function connectionText(agent: Agent): string {
  return (agent.connections ?? [])
    .map((connection) =>
      [
        connection.client,
        connection.host,
        `PID ${connection.pid}`,
        connection.threadId,
        connection.sessionId,
        new Date(connection.startedAt).toLocaleString(),
      ]
        .filter(Boolean)
        .join(' · '),
    )
    .join('; ');
}
export function durationLabel(milliseconds: number): string {
  const units: [number, string][] = [
    [86400, 'd'],
    [3600, 'h'],
    [60, 'm'],
    [1, 's'],
  ];
  let remainder = Math.max(0, Math.floor(milliseconds / 1000));
  const result: string[] = [];
  for (const [size, label] of units) {
    const count = Math.floor(remainder / size);
    if (count || result.length) {
      result.push(`${count}${label}`);
      remainder %= size;
    }
    if (result.length === 2) break;
  }
  return result.join(' ') || '0s';
}
