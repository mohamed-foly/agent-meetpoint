import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadPoolEnv } from '../../../packages/protocol/src/env.ts';
import { readConfig } from './config.ts';
import { createPoolMcpServer } from './server.ts';

loadPoolEnv();

process.on('unhandledRejection', () => {
  process.stderr.write('agent-meetpoint: unhandled rejection\n');
});
async function main(): Promise<void> {
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    setTimeout(() => process.exit(0), 1000).unref();
    void server.close().finally(() => process.exit(0));
  };
  const server = createPoolMcpServer({ config: readConfig(), onInactive: shutdown });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.stdin.on('error', shutdown);
  process.stdout.on('error', shutdown);
  if (process.stdin.readableEnded || process.stdin.destroyed) {
    shutdown();
    return;
  }
  await server.connect(new StdioServerTransport());
}
main().catch(() => {
  process.stderr.write('agent-meetpoint: startup failed; check environment configuration\n');
  process.exitCode = 1;
});
