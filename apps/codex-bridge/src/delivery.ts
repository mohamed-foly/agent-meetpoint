import { homedir } from 'node:os';
import { join } from 'node:path';
import { deliveryRequestSchema, deliveryResponseSchema, sessionIdSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';
import { HubClient } from '../../mcp/src/hub-client.ts';
import { TokenStore } from '../../mcp/src/token-store.ts';

// pool_bind completes after this thread's MCP has persisted its existing credential.
// Reuse the store implementation; never substitute the observer/admin credential.
export function deliveryReporter(
  url: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch,
  tokens?: Pick<TokenStore, 'get'>,
) {
  const credentials =
    tokens ??
    new TokenStore(
      z
        .string()
        .min(1)
        .parse(process.env.AGENTS_POOL_HOME ?? join(homedir(), '.agents-pool')),
    );
  const client = new HubClient(url, (input, init) =>
    fetcher(input, { ...init, signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : [])]) }),
  );
  return async (threadId: string, seqs: number[]): Promise<void> => {
    const sessionId = sessionIdSchema.parse(threadId);
    const body = deliveryRequestSchema.parse({ seqs });
    const token = await credentials.get(url, sessionId);
    if (!token) throw new Error(`No saved MCP credential for Codex session ${sessionId}; delivery receipt pending`);
    await client.request('/api/me/delivered', deliveryResponseSchema, { method: 'POST', body, token });
  };
}
