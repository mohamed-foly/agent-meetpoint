import { type ChildProcess, spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const script = (relative: string) => path.join(ROOT, relative);

export const managedArgs = (entry: string, args: string[] = []) => [
  '--import',
  pathToFileURL(script('tools/managed.ts')).href,
  entry,
  ...args,
];

export function start(
  executable: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    logFile: string;
    ipc?: boolean;
  },
): ChildProcess {
  mkdirSync(script('data/logs'), { recursive: true });
  const fd = openSync(script(`data/logs/${options.logFile}`), 'a');
  try {
    return spawn(executable, args, {
      cwd: options.cwd ?? ROOT,
      env: options.env ?? process.env,
      shell: false,
      windowsHide: true,
      stdio: options.ipc ? ['pipe', fd, fd, 'ipc'] : ['pipe', fd, fd],
    });
  } finally {
    closeSync(fd);
  }
}

export function stop(child: ChildProcess | undefined): void {
  if (child?.pid && child.exitCode === null && child.signalCode === null) {
    try {
      child.kill('SIGKILL');
    } catch {
      /* Child already exited. */
    }
  }
}

export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export async function requireFreePort(port: number, name: string): Promise<void> {
  if (!(await portFree(port)))
    throw new Error(`${name} port ${port} is in use. No port owner was killed; stop it or change .env.`);
}

export async function waitForPort(port: number, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const ok = await new Promise<boolean>((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => {
        socket.destroy();
        resolve(true);
      });
      socket.once('error', () => {
        socket.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}
