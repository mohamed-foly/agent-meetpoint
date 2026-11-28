import { rmSync } from 'node:fs';
import { type DevRun, devNativeFrameSchema, devPortsSchema, devSupervisorEnvSchema } from '../packages/protocol/src/schemas.ts';
import { endpointFor, recordPath, saveRun, serveOwnership } from './ownership.ts';
import { managedArgs, ROOT, requireFreePort, script, start, waitForPort } from './proc.ts';
import { createSupervision, type OwnedProcess } from './supervision.ts';

const config = devSupervisorEnvSchema.parse(process.env);
const ports = devPortsSchema.parse(process.env);
const hubPort = Number(process.env.HUB_PORT ?? process.env.AGENTS_POOL_PORT ?? ports.HUB_PORT);
const run: DevRun = {
  runId: config.AGENTS_POOL_RUN_ID,
  token: config.AGENTS_POOL_RUN_TOKEN,
  endpoint: config.AGENTS_POOL_CONTROL,
  pid: process.pid,
  children: [],
};
const children = new Set<OwnedProcess>();
let closeControl = () => {};
const persist = () => {
  run.children = [...children].filter((child) => child.alive()).map((child) => child.identity);
  saveRun(run);
};
const watchdog = createSupervision({
  events: process,
  pipe: process.stdin,
  children: () => [...children],
  kill: (pid) => {
    process.kill(pid, 'SIGKILL');
  },
  grace: () =>
    new Promise((resolve) => {
      setTimeout(resolve, 1500).unref();
    }),
  log: (text) => process.stderr.write(`${text}\n`),
  finish: (code) => {
    closeControl();
    if (![...children].some((child) => child.alive())) rmSync(recordPath(run.runId), { force: true });
    process.exit(code);
  },
});
process.stdin.resume();
process.stdout.on('error', () => watchdog.stop(1));

function launch(role: 'hub' | 'web' | 'codex' | 'bridge', entry: string, args: string[] = []) {
  const endpoint = endpointFor(run.runId, role);
  const child = start(process.execPath, managedArgs(entry, args), {
    cwd: role === 'web' ? script('apps/web') : ROOT,
    env: { ...process.env, AGENTS_POOL_CONTROL: endpoint },
    logFile: role === 'codex' ? 'codex-host.log' : role === 'bridge' ? 'codex-bridge.log' : `${role}.log`,
    ipc: role === 'codex',
  });
  child.stdin?.on('error', () => {});
  const ended = Promise.withResolvers<void>();
  if (child.pid) {
    children.add({
      identity: { pid: child.pid, role, endpoint },
      endInput: () => child.stdin?.end(),
      exited: ended.promise,
      alive: () => child.exitCode === null && child.signalCode === null,
    });
    persist();
  }
  let native: { pid: number; alive: boolean; ended: ReturnType<typeof Promise.withResolvers<void>> } | undefined;
  child.on('message', (value: unknown) => {
    const frame = devNativeFrameSchema.parse(value);
    if (frame.type === 'native.started') {
      native = { pid: frame.pid, alive: true, ended: Promise.withResolvers<void>() };
      const owned = native;
      children.add({
        identity: { pid: owned.pid, role: 'codex-native', endpoint },
        endInput: () => {},
        alive: () => owned.alive,
        exited: owned.ended.promise,
      });
    } else if (native?.pid === frame.pid) {
      native.alive = false;
      native.ended.resolve();
    }
    persist();
  });
  child.once('error', (error) => {
    ended.resolve();
    process.stderr.write(`${role}: ${error.message}\n`);
    watchdog.stop(1);
  });
  child.once('exit', (code) => {
    ended.resolve();
    if (native?.alive) {
      try {
        process.kill(native.pid, 'SIGKILL');
      } catch {
        /* Already exited. */
      }
      native.alive = false;
      native.ended.resolve();
    }
    persist();
    watchdog.stop(code ?? 1);
  });
  return child;
}

try {
  saveRun(run);
  closeControl = await serveOwnership(run.endpoint, run.token, () => watchdog.stop(0));
  for (const [name, port] of [
    ['Hub', hubPort],
    ['Dashboard', ports.WEB_PORT],
    ['Codex', ports.CODEX_PORT],
  ] as const)
    await requireFreePort(port, name);
  launch('hub', script('apps/hub/src/main.ts'));
  launch('web', script('apps/web/node_modules/vite/bin/vite.js'));
  if (!(await waitForPort(hubPort, 15000))) throw new Error('Hub did not start');
  if (!(await waitForPort(ports.WEB_PORT, 15000))) throw new Error('Dashboard did not start; see data/logs/web.log');
  launch('codex', script('tools/codex-host.ts'));
  if (!(await waitForPort(ports.CODEX_PORT, 20000)))
    throw new Error('Codex listener did not start; see data/logs/codex-app-server.log');
  launch('bridge', script('apps/codex-bridge/src/main.ts'));
  process.stdout.write(`${JSON.stringify({ type: 'ready', launcherPid: config.AGENTS_POOL_LAUNCHER_PID, run })}\n`);
} catch (error) {
  const message = error instanceof Error ? error.message : 'Dev startup failed';
  process.stdout.write(`${JSON.stringify({ type: 'error', message })}\n`);
  process.stderr.write(`${message}\n`);
  watchdog.stop(1);
}
