import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentSchema, registerResponseSchema } from '@agent-meetpoint/protocol';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { PingRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, expect, it } from 'vitest';
import { parseConfig } from '../../hub/src/config.ts';
import { buildServer } from '../../hub/src/server.ts';

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  watchdog = false,
  attempt = 0,
): Promise<{
  spawn: () => Promise<{ client: Client; transport: StdioClientTransport; readonly closed: boolean; readonly stderr: string }>;
  read: () => Promise<ReturnType<typeof agentSchema.parse>>;
}> {
  const home = mkdtempSync(join(tmpdir(), 'pool-mcp-lifecycle-'));
  cleanup.push(() => rmSync(home, { recursive: true, force: true }));
  const app = await buildServer({ config: parseConfig({ AGENTS_POOL_DB: ':memory:', AGENTS_POOL_WEB_DIST: 'missing-web' }) });
  cleanup.push(() => app.close());
  const observer = registerResponseSchema.parse(
    (await app.inject({ method: 'POST', url: '/api/agents/register', payload: { name: 'observer', kind: 'script' } })).json(),
  );
  const url = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    await fetch(new URL('/api/health', url));
  } catch (error) {
    await app.close();
    if (attempt < 20 && error instanceof Error && error.cause instanceof Error && error.cause.message === 'bad port')
      return fixture(watchdog, attempt + 1);
    throw error;
  }
  const spawn = async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('./main.ts', import.meta.url))],
      stderr: 'pipe',
      env: {
        AGENTS_POOL_URL: url,
        AGENTS_POOL_KIND: 'claude',
        AGENTS_POOL_HOME: home,
        CLAUDE_CODE_SESSION_ID: 'process-session',
        CLAUDE_CODE_MESSAGING_SOCKET: '',
        CLAUDE_CODE_MESSAGING_TOKEN: '',
        MCP_CLIENT_HEARTBEAT_MS: watchdog ? '100' : '30000',
        MCP_CLIENT_TIMEOUT_MS: watchdog ? '300' : '10000',
      },
    });
    const client = new Client({ name: 'claude-code', version: '2.1.325' });
    cleanup.push(() => client.close());
    let closed = false;
    let stderr = '';
    client.onclose = () => {
      closed = true;
    };
    transport.stderr?.on('data', (data: Buffer) => {
      stderr += data.toString();
    });
    await client.connect(transport);
    await client.callTool({ name: 'pool_join', arguments: {} });
    return {
      client,
      transport,
      get closed() {
        return closed;
      },
      get stderr() {
        return stderr;
      },
    };
  };
  const read = async () =>
    agentSchema.parse(
      (await app.inject({ url: '/api/agents/process-session', headers: { authorization: `Bearer ${observer.token}` } })).json(),
    );
  return { spawn, read };
}

it('a superseded MCP child exits itself cleanly while the replacement keeps serving tools', async () => {
  const { spawn, read } = await fixture();
  const first = await spawn();
  await expect.poll(async () => (await read()).connections?.length).toBe(1);
  const firstPid = first.transport.pid;
  const second = await spawn();
  expect(second.transport.pid).not.toBe(firstPid);
  await expect.poll(() => first.closed, { timeout: 5000 }).toBe(true);
  expect(first.transport.pid).toBeNull(); // Child's own close event, before cleanup touches it.
  expect(first.stderr).toContain('superseded');
  expect(second.closed).toBe(false);
  await expect.poll(async () => (await read()).connections?.length).toBe(1);
  expect((await read()).connections?.[0]?.pid).toBe(second.transport.pid);
  expect((await second.client.callTool({ name: 'pool_who', arguments: {} })).isError).not.toBe(true);
});

it('an MCP child exits when its client stops answering pings even though stdin stays open', async () => {
  const { spawn, read } = await fixture(true);
  const child = await spawn();
  await expect.poll(async () => (await read()).connections?.length).toBe(1);
  child.client.setRequestHandler(PingRequestSchema, () => new Promise<never>(() => {}));
  await expect.poll(() => child.closed, { timeout: 5000 }).toBe(true);
  expect(child.transport.pid).toBeNull();
  await expect.poll(async () => (await read()).presence).toBe('offline');
});
