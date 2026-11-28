import type { Agent, Channel, Message, PoolEvent, Schedule, Snapshot, Task } from '@agent-meetpoint/protocol';
import { type DeliveryIndex, mergeDeliveries } from './deliveries.ts';
import { type AgentCounts, adjustCounts, countAgents } from './directory.ts';

export interface PoolState {
  agents: Record<string, Agent>;
  agentCounts: AgentCounts;
  channels: Record<string, Channel>;
  tasks: Record<string, Task>;
  schedules: Record<string, Schedule>;
  messages: Message[];
  deliveries: DeliveryIndex;
  events: PoolEvent[];
  lastEventSeq: number;
}

export function fromSnapshot(snapshot: Snapshot): PoolState {
  const schedules: Record<string, Schedule> = {};
  let deliveries: DeliveryIndex = {};
  for (const event of snapshot.events) {
    if (event.type === 'message.delivery') deliveries = mergeDeliveries(deliveries, event.payload.deliveries);
    if (event.type === 'schedule.created' || event.type === 'schedule.canceled') schedules[event.payload.id] = event.payload;
    if (event.type === 'schedule.fired' || event.type === 'schedule.failed')
      schedules[event.payload.schedule.id] = event.payload.schedule;
  }
  for (const schedule of snapshot.schedules ?? []) schedules[schedule.id] = schedule;
  return {
    agents: Object.fromEntries(snapshot.agents.map((agent) => [agent.name, agent])),
    agentCounts: snapshot.agentCounts ?? countAgents(snapshot.agents),
    channels: Object.fromEntries(snapshot.channels.map((channel) => [channel.name, channel])),
    tasks: Object.fromEntries(snapshot.tasks.map((task) => [task.id, task])),
    schedules,
    messages: snapshot.messages.slice(-500),
    deliveries: mergeDeliveries(deliveries, snapshot.deliveries ?? []),
    events: snapshot.events.slice(-500),
    lastEventSeq: snapshot.lastEventSeq,
  };
}

export const emptyState = (): PoolState =>
  fromSnapshot({ agents: [], channels: [], tasks: [], messages: [], events: [], lastEventSeq: 0 });

export function applyAgentResponse(
  state: PoolState,
  response: Agent,
  change: 'profile' | 'aliases' | 'restore',
  afterSeq = state.lastEventSeq,
): PoolState {
  const current = state.agents[response.name];
  if (!current) return state;
  const matchesResponse = (agent: Agent) =>
    change === 'profile'
      ? agent.displayName === response.displayName && agent.displayNameSource === response.displayNameSource
      : change === 'aliases'
        ? (agent.aliases?.length ?? 0) === (response.aliases?.length ?? 0) &&
          (agent.aliases ?? []).every((alias) => response.aliases?.includes(alias))
        : agent.archivedAt === response.archivedAt && agent.restoredAt === response.restoredAt;
  if (matchesResponse(current)) return state;
  let confirmationSeq: number | undefined;
  for (const event of state.events) {
    if (
      event.seq > afterSeq &&
      event.type === 'agent.joined' &&
      event.payload.name === response.name &&
      matchesResponse(event.payload)
    )
      confirmationSeq = Math.max(confirmationSeq ?? 0, event.seq);
  }
  const confirmedAt = confirmationSeq;
  if (
    confirmedAt !== undefined &&
    state.events.some(
      (event) =>
        event.seq > confirmedAt &&
        event.type === 'agent.joined' &&
        event.payload.name === response.name &&
        !matchesResponse(event.payload),
    )
  )
    return state;
  // HTTP responses contain full agents; only apply the fields this operation changed.
  // Newer presence, quota, activity and other live updates must survive delayed responses.
  const agent: Agent = {
    ...current,
    ...(change === 'profile'
      ? { displayName: response.displayName, displayNameSource: response.displayNameSource }
      : change === 'aliases'
        ? { aliases: response.aliases }
        : { archivedAt: response.archivedAt, restoredAt: response.restoredAt }),
  };
  return {
    ...state,
    agents: { ...state.agents, [agent.name]: agent },
    agentCounts: adjustCounts(state.agentCounts, current, agent),
  };
}

export function applyScheduleResponse(state: PoolState, response: Schedule): PoolState {
  const current = state.schedules[response.id];
  if (current && (current.updatedAt > response.updatedAt || (current.status !== 'pending' && response.status === 'pending')))
    return state;
  return { ...state, schedules: { ...state.schedules, [response.id]: response } };
}

export function reduceEvent(state: PoolState, event: PoolEvent): PoolState {
  if (event.seq <= state.lastEventSeq) return state;
  const next = { ...state, lastEventSeq: event.seq, events: [...state.events, event].slice(-500) };
  switch (event.type) {
    case 'message.delivery':
      next.deliveries = mergeDeliveries(state.deliveries, event.payload.deliveries);
      break;
    case 'schedule.created':
    case 'schedule.canceled':
      return applyScheduleResponse(next, event.payload);
    case 'schedule.fired':
    case 'schedule.failed':
      return applyScheduleResponse(next, event.payload.schedule);
    case 'agent.joined':
      next.agents = { ...state.agents, [event.payload.name]: event.payload };
      next.agentCounts = adjustCounts(state.agentCounts, state.agents[event.payload.name], event.payload);
      break;
    case 'agent.rename': {
      // This is a Codex bridge request. Only agent.joined carries a confirmed profile.
      // Keep the request in events for the pending UI without changing the canonical label.
      break;
    }
    case 'agent.quota': {
      const agent = state.agents[event.payload.agent];
      if (agent) next.agents = { ...state.agents, [agent.name]: { ...agent, quota: event.payload.quota } };
      break;
    }
    case 'agent.connections': {
      const agent = state.agents[event.payload.agent];
      if (agent) next.agents = { ...state.agents, [agent.name]: { ...agent, connections: event.payload.connections } };
      break;
    }
    case 'agent.presence': {
      const agent = state.agents[event.payload.agent];
      if (agent)
        next.agents = { ...state.agents, [agent.name]: { ...agent, presence: event.payload.presence, lastSeenAt: event.at } };
      const updated = next.agents[event.payload.agent];
      if (agent && updated) next.agentCounts = adjustCounts(state.agentCounts, agent, updated);
      break;
    }
    case 'agent.activity': {
      const agent = state.agents[event.payload.agent];
      if (agent)
        next.agents = {
          ...state.agents,
          [agent.name]: {
            ...agent,
            activity: event.payload.activity,
            activityAt: event.payload.activityAt === undefined ? event.at : event.payload.activityAt,
            ...(event.payload.activitySource === undefined ? {} : { activitySource: event.payload.activitySource }),
            ...(event.payload.lastSeenAt === undefined ? {} : { lastSeenAt: event.payload.lastSeenAt }),
          },
        };
      break;
    }
    case 'channel.created':
      next.channels = { ...state.channels, [event.payload.name]: event.payload };
      break;
    case 'channel.member': {
      const { channel: name, agent, change } = event.payload;
      const channel = state.channels[name];
      if (channel) {
        const members: Channel['members'] =
          change === 'left'
            ? channel.members.filter((member) => member.agent !== agent)
            : channel.members.some((member) => member.agent === agent)
              ? channel.members
              : [...channel.members, { agent, role: 'member' }];
        next.channels = { ...state.channels, [name]: { ...channel, members } };
      }
      break;
    }
    case 'message.created':
      if (!state.messages.some((message) => message.messageId === event.payload.messageId)) {
        next.messages = [...state.messages, event.payload].slice(-500);
        const evicted = state.messages.length === 500 ? state.messages[0] : undefined;
        if (evicted && state.deliveries[evicted.seq]) {
          next.deliveries = { ...state.deliveries };
          delete next.deliveries[evicted.seq];
        }
      }
      break;
    case 'task.created':
      next.tasks = { ...state.tasks, [event.payload.id]: event.payload };
      break;
    case 'task.status': {
      const task = state.tasks[event.payload.taskId];
      if (task) next.tasks = { ...state.tasks, [task.id]: { ...task, status: event.payload.status, updatedAt: event.at } };
      break;
    }
    case 'task.artifact': {
      const task = state.tasks[event.payload.taskId];
      if (task && !task.artifacts.some((artifact) => artifact.artifactId === event.payload.artifact.artifactId)) {
        next.tasks = {
          ...state.tasks,
          [task.id]: { ...task, artifacts: [...task.artifacts, event.payload.artifact], updatedAt: event.at },
        };
      }
      break;
    }
  }
  return next;
}
