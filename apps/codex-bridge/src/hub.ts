import {
  agentSchema,
  connectionRequestSchema,
  profileRequestSchema,
  type Quota,
  quotaSchema,
  sessionIdSchema,
} from '@agent-meetpoint/protocol';
import type { TokenStore } from '../../mcp/src/token-store.ts';
import { deliveryReporter } from './delivery.ts';
import type { SharedHub } from './shared.ts';

export function sharedHub(
  url: string,
  token: string | undefined,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  tokens?: Pick<TokenStore, 'get'>,
): SharedHub & { quota(quota: Quota): Promise<void> } {
  async function put(path: string, body: unknown) {
    const response = await fetcher(new URL(path, url), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    });
    if (!response.ok) throw new Error(`Hub bridge update ${path}: HTTP ${response.status}`);
    return response.json();
  }
  return {
    delivered: deliveryReporter(url, signal, fetcher, tokens),
    async profile(id, displayName) {
      agentSchema.parse(
        await put(`/api/agents/${sessionIdSchema.parse(id)}/profile`, profileRequestSchema.parse({ displayName })),
      );
    },
    async connected(id, connected) {
      agentSchema.parse(
        await put(`/api/agents/${sessionIdSchema.parse(id)}/connection`, connectionRequestSchema.parse({ connected })),
      );
    },
    async quota(quota) {
      quotaSchema.parse(await put('/api/observe/codex/quota', quotaSchema.parse(quota)));
    },
  };
}
