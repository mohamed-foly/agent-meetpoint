// Loaded with --import, in the actual hub/bridge/Vite process (no shell or child wrapper).
import { devManagedEnvSchema } from '../packages/protocol/src/schemas.ts';
import { serveOwnership } from './ownership.ts';

if (process.env.AGENTS_POOL_MANAGED === '1') {
  const env = devManagedEnvSchema.parse(process.env);
  let closing = false;
  let close = () => {};
  const stop = () => {
    if (closing) return;
    closing = true;
    close();
    process.exitCode = 0;
    // Application handlers get a chance to close SQLite/SSE; no model work is requested.
    process.emit('SIGTERM', 'SIGTERM');
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.stdin.once('end', stop);
  process.stdin.once('close', stop);
  process.stdin.resume();
  close = await serveOwnership(env.AGENTS_POOL_CONTROL, env.AGENTS_POOL_RUN_TOKEN, stop);
  if (closing) close();
}
