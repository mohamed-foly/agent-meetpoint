import {
  type Agent,
  agentNameSchema,
  agentSchema,
  aliasRequestSchema,
  errorEnvelopeSchema,
  type PoolEvent,
  profileRequestSchema,
} from '@agent-meetpoint/protocol';

export interface PendingRenameRequest {
  displayName: string;
  afterSeq: number;
}

export function pendingAgentRename(
  agent: Agent,
  events: readonly PoolEvent[],
  acceptedRequest: PendingRenameRequest | null = null,
): PendingRenameRequest | null {
  if (agent.kind !== 'codex') return null;
  let latest = acceptedRequest;
  for (const event of events) {
    if (event.type === 'agent.rename' && event.payload.agent === agent.name && (!latest || event.seq > latest.afterSeq)) {
      latest = { displayName: event.payload.displayName, afterSeq: event.seq };
    }
  }
  if (!latest || (agent.displayName ?? agent.name) === latest.displayName) return null;
  const request = latest;
  const confirmed = events.some(
    (event) =>
      event.type === 'agent.joined' &&
      event.payload.name === agent.name &&
      event.seq > request.afterSeq &&
      event.payload.displayName === request.displayName,
  );
  // Other joined events may be alias updates or reconnects, so they do not settle a rename.
  return confirmed ? null : request;
}

interface EditOptions {
  mock?: boolean;
  token?: string;
  agents?: readonly Agent[];
  request?: typeof fetch;
}

async function postAgent(agent: Agent, path: 'rename' | 'aliases', body: unknown, options: EditOptions): Promise<Agent> {
  const name = agentNameSchema.parse(agent.name);
  const response = await (options.request ?? fetch)(`/api/agents/${encodeURIComponent(name)}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    throw new Error('The hub response could not be read. Check the current value before retrying; your input is still here.');
  }
  if (!response.ok) {
    const parsed = errorEnvelopeSchema.safeParse(result);
    throw new Error(parsed.success ? parsed.data.error.message : `The hub could not complete this update (${response.status}).`);
  }
  const parsed = agentSchema.safeParse(result);
  if (!parsed.success || parsed.data.name !== name) {
    throw new Error('The update could not be confirmed. Check the current value before retrying; your input is still here.');
  }
  return parsed.data;
}

export async function renameAgent(
  agent: Agent,
  displayName: string,
  options: EditOptions = {},
): Promise<{ agent: Agent; confirmation: 'confirmed' | 'requested' }> {
  const body = profileRequestSchema.parse({ displayName });
  if (options.mock) {
    return { agent: { ...agent, displayName: body.displayName, displayNameSource: 'manual' }, confirmation: 'confirmed' };
  }
  const updated = await postAgent(agent, 'rename', body, options);
  // Codex POST acknowledges the request; agent.joined confirms the bridge's later profile update.
  return { agent: updated, confirmation: agent.kind === 'codex' ? 'requested' : 'confirmed' };
}

export async function changeAgentAlias(
  agent: Agent,
  action: 'add' | 'remove',
  alias: string,
  options: EditOptions = {},
): Promise<Agent> {
  const body = aliasRequestSchema.parse({ action, alias });
  if (options.mock) {
    if (
      action === 'add' &&
      options.agents?.some((other) => other.name !== agent.name && (other.name === alias || other.aliases?.includes(alias)))
    ) {
      throw new Error('That alias already belongs to another agent. Choose a different address.');
    }
    return {
      ...agent,
      aliases:
        action === 'add'
          ? [...new Set([...(agent.aliases ?? []), alias])]
          : (agent.aliases ?? []).filter((existing) => existing !== alias),
    };
  }
  return postAgent(agent, 'aliases', body, options);
}
