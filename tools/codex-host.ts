// A custodian owns the native child handle; EOF from a dead supervisor kills it too.
import { devNativeFrameSchema, portsSchema } from '../packages/protocol/src/schemas.ts';
import { codexArgs, codexBinary } from './codex-agent.ts';
import { installShutdown } from './lifecycle.ts';
import { start, stop } from './proc.ts';

const child = start(codexBinary(), codexArgs(portsSchema.parse(process.env).CODEX_PORT), { logFile: 'codex-app-server.log' });
const shutdown = installShutdown(
  process,
  () => {
    child.stdin?.destroy();
    stop(child);
  },
  (text) => process.stderr.write(`${text}\n`),
);
child.once('spawn', () => {
  if (child.pid) process.send?.(devNativeFrameSchema.parse({ type: 'native.started', pid: child.pid }));
});
child.once('exit', (code) => {
  const finish = () => {
    shutdown(code ?? 1);
    process.exit(code ?? 0);
  };
  // Flush the exit report before the custodian exits, so no stale native PID remains.
  if (child.pid && process.connected && process.send) {
    try {
      process.send(devNativeFrameSchema.parse({ type: 'native.exited', pid: child.pid }), finish);
    } catch {
      finish();
    }
  } else finish();
});
child.once('error', (error) => {
  process.stderr.write(`${error.message}\n`);
  shutdown(1);
  process.exit(1);
});
process.once('disconnect', () => shutdown(0));
