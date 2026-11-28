import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { loadPoolEnv } from '../packages/protocol/src/env.ts';
import { devPortsSchema, devSupervisorFrameSchema } from '../packages/protocol/src/schemas.ts';
import { installShutdown } from './lifecycle.ts';
import { endpointFor, recoverRuns } from './ownership.ts';
import { ROOT, script } from './proc.ts';

loadPoolEnv();
const ports = devPortsSchema.parse(process.env);
let supervisor: ReturnType<typeof spawn> | undefined;
const shutdown = installShutdown(
  process,
  (code) => {
    // Synchronous pipe close also works in the exit hook. The detached owner does the killing.
    supervisor?.stdin?.destroy();
    process.exitCode = code;
  },
  (text) => process.stderr.write(`${text}\n`),
);
try {
  await recoverRuns((text) => process.stdout.write(`${text}\n`));
  const runId = randomUUID();
  mkdirSync(script('data/logs'), { recursive: true });
  const fd = openSync(script('data/logs/supervisor.log'), 'a');
  try {
    supervisor = spawn(process.execPath, [script('tools/supervisor.ts')], {
      cwd: ROOT,
      detached: true,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', fd],
      env: {
        ...process.env,
        AGENTS_POOL_MANAGED: '1',
        AGENTS_POOL_RUN_ID: runId,
        AGENTS_POOL_RUN_TOKEN: randomBytes(32).toString('hex'),
        AGENTS_POOL_CONTROL: endpointFor(runId, 'supervisor'),
        AGENTS_POOL_LAUNCHER_PID: String(process.pid),
      },
    });
  } finally {
    closeSync(fd);
  }
  supervisor.once('error', (error) => {
    process.stderr.write(`${error.message}\n`);
    shutdown(1);
  });
  supervisor.once('exit', (code) => shutdown(code ?? 1));
  supervisor.stdin?.on('error', () => shutdown(1));
  let buffer = '';
  supervisor.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    if (buffer.length > 64 * 1024) {
      shutdown(1);
      return;
    }
    let end = buffer.indexOf('\n');
    while (end >= 0) {
      const frame = devSupervisorFrameSchema.parse(JSON.parse(buffer.slice(0, end)));
      buffer = buffer.slice(end + 1);
      if (frame.type === 'error') {
        process.stderr.write(`${frame.message}\n`);
        shutdown(1);
      } else
        process.stdout.write(
          `Launcher PID ${process.pid}; supervisor PID ${frame.run.pid}\nHub http://127.0.0.1:${process.env.HUB_PORT ?? process.env.AGENTS_POOL_PORT ?? ports.HUB_PORT} | dashboard http://127.0.0.1:${ports.WEB_PORT}\nAttach: codex --remote ws://127.0.0.1:${ports.CODEX_PORT}\nLogs: data/logs/ (Ctrl+C stops this run)\n`,
        );
      end = buffer.indexOf('\n');
    }
  });
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : 'Dev startup failed'}\n`);
  shutdown(1);
}
