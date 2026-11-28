import { agentNameSchema, agentSchema, type Quota, quotaSchema } from '@agent-meetpoint/protocol';

export async function publishQuota(options: {
  url: string;
  agent: string;
  quota: Quota;
  token: string | undefined;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}) {
  const response = await (options.fetcher ?? fetch)(
    new URL(`/api/agents/${agentNameSchema.parse(options.agent)}/quota`, options.url),
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
      body: JSON.stringify(quotaSchema.parse(options.quota)),
      signal: options.signal,
    },
  );
  if (!response.ok) throw new Error(`Hub quota update failed: ${response.status}`);
  agentSchema.parse(await response.json());
}
