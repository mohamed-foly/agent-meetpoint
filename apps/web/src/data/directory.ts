import {
  type Agent,
  agentNameSchema,
  agentSchema,
  errorEnvelopeSchema,
  observerSnapshotQuerySchema,
  restoreAgentRequestSchema,
  type Snapshot,
} from '@agent-meetpoint/protocol';

export type AgentCounts = NonNullable<Snapshot['agentCounts']>;
export function agentGroup(agent: Agent): keyof AgentCounts {
  return agent.archivedAt != null ? 'archived' : agent.presence === 'online' ? 'online' : 'recent';
}
export function countAgents(agents: readonly Agent[]): AgentCounts {
  const counts: AgentCounts = { online: 0, recent: 0, archived: 0 };
  for (const agent of agents) counts[agentGroup(agent)]++;
  return counts;
}
export function adjustCounts(counts: AgentCounts, previous: Agent | undefined, next: Agent): AgentCounts {
  const result = { ...counts };
  if (previous) result[agentGroup(previous)]--;
  result[agentGroup(next)]++;
  return result;
}
export async function restoreAgent(name: string, token?: string, request: typeof fetch = fetch): Promise<Agent> {
  const id = agentNameSchema.parse(name);
  const query = new URLSearchParams();
  const observer = observerSnapshotQuerySchema.parse({ token });
  if (observer.token) query.set('token', observer.token);
  const response = await request(`/api/agents/${encodeURIComponent(id)}/restore${query.size ? `?${query}` : ''}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(restoreAgentRequestSchema.parse({})),
  });
  const body: unknown = await response.json();
  if (!response.ok) {
    const error = errorEnvelopeSchema.safeParse(body);
    throw new Error(error.success ? error.data.error.message : 'Unable to restore agent');
  }
  return agentSchema.parse(body);
}
