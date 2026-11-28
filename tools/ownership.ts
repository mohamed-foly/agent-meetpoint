import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type DevRun, devControlSchema, devIdentitySchema, devRunSchema } from '../packages/protocol/src/schemas.ts';
import { script } from './proc.ts';

export const endpointFor = (runId: string, role: string) =>
  process.platform === 'win32'
    ? `\\\\.\\pipe\\agents-pool-${runId}-${role}`
    : path.join(tmpdir(), `agents-pool-${runId}-${role}.sock`);
export const recordPath = (runId: string) => script(`data/run/${runId}.json`);
export function saveRun(run: DevRun): void {
  mkdirSync(script('data/run'), { recursive: true });
  const file = recordPath(run.runId);
  writeFileSync(`${file}.tmp`, JSON.stringify(devRunSchema.parse(run)), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

export async function serveOwnership(endpoint: string, token: string, onStop: () => void) {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    let data = '';
    socket.on('data', (chunk) => {
      data += chunk.toString();
      if (data.length > 4096) {
        socket.destroy();
        return;
      }
      if (!data.includes('\n')) return;
      try {
        const input = devControlSchema.parse(JSON.parse(data.split('\n')[0] ?? ''));
        if (input.token !== token || input.pid !== process.pid) {
          socket.destroy();
          return;
        }
        socket.removeAllListeners('data');
        const reply = `${JSON.stringify({ token, pid: process.pid })}\n`;
        if (input.action === 'stop') socket.write(reply, onStop);
        else socket.end(reply);
      } catch {
        socket.destroy();
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(endpoint, resolve);
  });
  return () => {
    server.close();
  };
}

/** Authenticated stop asks the living owner to stop itself, never signals a stale PID. */
export function stopOwned(endpoint: string, token: string, pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(endpoint);
    let data = '';
    let authenticated = false;
    const finish = (owned: boolean) => {
      socket.destroy();
      resolve(owned);
    };
    socket.setTimeout(5000, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => socket.write(`${JSON.stringify(devControlSchema.parse({ token, pid, action: 'stop' }))}\n`));
    socket.on('data', (chunk) => {
      data += chunk.toString();
      if (data.length > 4096) {
        finish(false);
        return;
      }
      if (!data.includes('\n')) return;
      try {
        const owner = devIdentitySchema.parse(JSON.parse(data.split('\n')[0] ?? ''));
        authenticated = owner.token === token && owner.pid === pid;
        if (!authenticated) finish(false);
      } catch {
        finish(false);
      }
    });
    socket.once('end', () => finish(authenticated));
    socket.once('close', () => finish(authenticated));
  });
}

export async function recoverRun(run: DevRun, contact = stopOwned): Promise<boolean> {
  const supervisor = await contact(run.endpoint, run.token, run.pid);
  if (supervisor) return true;
  const results = await Promise.all(
    run.children.filter((child) => child.role !== 'codex-native').map((child) => contact(child.endpoint, run.token, child.pid)),
  );
  return results.some(Boolean);
}

export async function recoverRuns(log: (text: string) => void): Promise<void> {
  mkdirSync(script('data/run'), { recursive: true });
  for (const file of readdirSync(script('data/run')).filter((name) => /^[a-f0-9-]+\.json$/.test(name))) {
    const full = path.join(script('data/run'), file);
    const run = devRunSchema.parse(JSON.parse(readFileSync(full, 'utf8')));
    if (file !== `${run.runId}.json`) throw new Error('Mismatched dev ownership record');
    const owned = await recoverRun(run);
    log(
      owned
        ? `Stopping authenticated earlier run ${run.runId}`
        : `Discarding stale run ${run.runId}; no unauthenticated PID was killed`,
    );
    rmSync(full, { force: true });
  }
}
