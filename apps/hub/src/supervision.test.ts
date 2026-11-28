import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { DevRun } from '../../../packages/protocol/src/schemas.ts';
import { codexBinary } from '../../../tools/codex-agent.ts';
import { installShutdown } from '../../../tools/lifecycle.ts';
import { recoverRun } from '../../../tools/ownership.ts';
import { managedArgs } from '../../../tools/proc.ts';
import { createSupervision, type OwnedProcess } from '../../../tools/supervision.ts';

function fixture(graceful = false) {
  const events = new EventEmitter();
  const pipe = new EventEmitter();
  const finish = vi.fn();
  const log = vi.fn();
  const ends: number[] = [];
  const states = [101, 202].map((pid) => ({ pid, alive: true, ended: Promise.withResolvers<void>() }));
  const children: OwnedProcess[] = states.map((state) => ({
    identity: { pid: state.pid, role: 'hub', endpoint: `pipe-${state.pid}` },
    alive: () => state.alive,
    exited: state.ended.promise,
    endInput: () => {
      ends.push(state.pid);
      if (graceful) {
        state.alive = false;
        state.ended.resolve();
      }
    },
  }));
  const kill = vi.fn((pid: number) => {
    const state = states.find((s) => s.pid === pid);
    if (state) {
      state.alive = false;
      state.ended.resolve();
    }
  });
  const watchdog = createSupervision({ events, pipe, children: () => children, kill, finish, log, grace: async () => {} });
  return { events, pipe, finish, log, ends, kill, ...watchdog };
}

it('kills the owned fake children when the launcher pipe closes', async () => {
  const test = fixture();
  test.pipe.emit('end');
  await test.shutdown(0);
  expect(test.ends).toEqual([101, 202]);
  expect(test.kill.mock.calls).toEqual([[202], [101]]);
  expect(test.finish).toHaveBeenCalledExactlyOnceWith(0);
});

it('routes an uncaught exception to the same shutdown', async () => {
  const test = fixture();
  test.events.emit('uncaughtException', new Error('fake crash'));
  await test.shutdown(0);
  expect(test.log).toHaveBeenCalledWith('fake crash');
  expect(test.kill).toHaveBeenCalledTimes(2);
  expect(test.finish).toHaveBeenCalledExactlyOnceWith(1);
});

it('makes double shutdown, EOF/close and exit idempotent', async () => {
  const test = fixture();
  test.pipe.emit('close');
  test.events.emit('SIGINT');
  test.events.emit('unhandledRejection', new Error('late rejection'));
  const first = test.shutdown(0);
  expect(test.shutdown(1)).toBe(first);
  await first;
  test.events.emit('exit');
  expect(test.ends).toEqual([101, 202]);
  expect(test.kill).toHaveBeenCalledTimes(2);
  expect(test.finish).toHaveBeenCalledTimes(1);
});

it('lets EOF-aware children exit without signalling any PID', async () => {
  const test = fixture(true);
  await test.shutdown(0);
  expect(test.kill).not.toHaveBeenCalled();
  expect(test.finish).toHaveBeenCalledWith(0);
});

it('handles every requested launcher exit event exactly once', () => {
  for (const event of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK', 'uncaughtException', 'unhandledRejection', 'exit']) {
    const events = new EventEmitter();
    const stop = vi.fn();
    installShutdown(events, stop, () => {});
    events.emit(event, new Error('test'));
    events.emit('exit');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(event.startsWith('uncaught') || event === 'unhandledRejection' ? 1 : 0);
  }
});

it('recovery uses only authenticated recorded endpoints, never native/stale raw PIDs', async () => {
  const run: DevRun = {
    runId: '11111111-1111-4111-8111-111111111111',
    token: 'a'.repeat(64),
    endpoint: 'supervisor-pipe',
    pid: 50,
    children: [
      { role: 'codex', pid: 60, endpoint: 'custodian-pipe' },
      { role: 'codex-native', pid: 70, endpoint: 'custodian-pipe' },
    ],
  };
  const contact = vi.fn(
    async (endpoint: string, token: string, pid: number) => endpoint === 'custodian-pipe' && token === run.token && pid === 60,
  );
  expect(await recoverRun(run, contact)).toBe(true);
  expect(contact.mock.calls).toEqual([
    ['supervisor-pipe', run.token, 50],
    ['custodian-pipe', run.token, 60],
  ]);
  contact.mockImplementation(async () => false);
  expect(await recoverRun(run, contact)).toBe(false);
});

it('uses an ESM file URL for --import and leaves script paths as single shell-free arguments', () => {
  const args = managedArgs('D:/a path/vite.js', ['--port', '5180']);
  expect(args[0]).toBe('--import');
  expect(new URL(args[1] ?? '').protocol).toBe('file:');
  expect(args.slice(2)).toEqual(['D:/a path/vite.js', '--port', '5180']);
  expect(() => codexBinary({ CODEX_BINARY: 'codex.cmd' })).toThrow('absolute');
});
