import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createConnection, createServer, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { detectPushTarget, postToSession } from './session-push.ts';

vi.mock('node:net', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:net')>();
  return { ...original, connect: vi.fn(original.connect) };
});

const client = { name: 'claude-code', version: '2.1.325' };
const env = { CLAUDE_CODE_MESSAGING_SOCKET: String.raw`\\.\pipe\LOCAL\cc-msg-test`, CLAUDE_CODE_MESSAGING_TOKEN: 'test-token' };

it('detects only supported Claude clients with a well-formed local address and token', () => {
  expect(detectPushTarget(env, client)).toEqual({ socket: env.CLAUDE_CODE_MESSAGING_SOCKET, token: 'test-token' });
  for (const version of ['2.1.234', '2.1.316', '2.2.0', '3.0.0', '2.1.325-native']) {
    expect(detectPushTarget(env, { ...client, version })).toBeDefined();
  }
  for (const version of ['2.1.233', '2.0.999', '1.9.9999', 'invalid', '2.1']) {
    expect(detectPushTarget(env, { ...client, version })).toBeUndefined();
  }
  for (const name of ['codex', 'Claude Code', 'other']) expect(detectPushTarget(env, { ...client, name })).toBeUndefined();
  expect(detectPushTarget(env, undefined)).toBeUndefined();
  expect(detectPushTarget({}, client)).toBeUndefined();
  for (const socket of ['/tmp/claude.sock', '/a', String.raw`\\.\pipe\cc-msg_a-1.2`]) {
    expect(detectPushTarget({ ...env, CLAUDE_CODE_MESSAGING_SOCKET: socket }, client)).toBeDefined();
  }
  for (const socket of [
    'relative.sock',
    'C:\\tmp\\a.sock',
    'tcp://localhost:4000',
    String.raw`\\remote\pipe\inbox`,
    String.raw`\\.\pipe\bad name`,
    '\\\\.\\pipe\\',
    '/'.repeat(301),
    '/tmp/null\0socket',
  ]) {
    expect(detectPushTarget({ ...env, CLAUDE_CODE_MESSAGING_SOCKET: socket }, client)).toBeUndefined();
  }
  expect(detectPushTarget({ ...env, CLAUDE_CODE_MESSAGING_TOKEN: 'x'.repeat(512) }, client)).toBeDefined();
  expect(detectPushTarget({ ...env, CLAUDE_CODE_MESSAGING_TOKEN: 'x'.repeat(513) }, client)).toBeUndefined();
  expect(detectPushTarget({ ...env, CLAUDE_CODE_MESSAGING_TOKEN: ' ' }, client)).toBeUndefined();
});

it('posts exactly two newline-terminated JSON lines to a local inbox', async (context) => {
  const socket =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\agents-pool-test-${process.pid}-${randomUUID()}`
      : join(tmpdir(), `agents-pool-test-${randomUUID()}.sock`);
  let received = '';
  let finish: (() => void) | undefined;
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const server = createServer((connection) => {
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      received += chunk;
    });
    connection.on('end', () => {
      connection.end();
      if (received) finish?.();
    });
  });
  server.listen(socket);
  await once(server, 'listening');
  try {
    const probe = createConnection(socket);
    const failure = await new Promise<string | undefined>((resolve) => {
      probe.once('connect', () => {
        probe.destroy();
        resolve(undefined);
      });
      probe.once('error', (error: NodeJS.ErrnoException) => resolve(error.code));
    });
    if (failure === 'EPERM') context.skip('sandbox denies local named-pipe connections (EPERM)');
    expect(failure).toBeUndefined();
    const posted = postToSession({ socket, token: 'test-only-token' }, 'hello\nsecond line "quoted"', 1000);
    expect(await posted).toBe(true);
    await ended;
    const lines = received.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(JSON.parse(lines[0] ?? '')).toEqual({ type: 'auth', token: 'test-only-token' });
    expect(JSON.parse(lines[1] ?? '')).toEqual({
      type: 'user',
      message: { role: 'user', content: 'hello\nsecond line "quoted"' },
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

it('verifies framing over a localhost net server when named pipes are unavailable', async () => {
  let received = '';
  let finish: (() => void) | undefined;
  const ended = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const server = createServer((connection) => {
    connection.setEncoding('utf8');
    connection.on('data', (chunk: string) => {
      received += chunk;
    });
    connection.on('end', () => {
      connection.end();
      finish?.();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    vi.mocked(connect).mockImplementationOnce(() => createConnection({ port: address.port, host: '127.0.0.1' }));
    expect(await postToSession({ socket: '/test-only/inbox', token: 'test-only-token' }, 'hello\n"quoted"', 1000)).toBe(true);
    await ended;
    const lines = received.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]).toBe('');
    expect(JSON.parse(lines[0] ?? '')).toEqual({ type: 'auth', token: 'test-only-token' });
    expect(JSON.parse(lines[1] ?? '')).toEqual({ type: 'user', message: { role: 'user', content: 'hello\n"quoted"' } });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

it('resolves false when connecting throws synchronously or the deadline expires', async () => {
  vi.mocked(connect).mockImplementationOnce(() => {
    throw new Error('test failure');
  });
  await expect(postToSession({ socket: '/test-only/inbox', token: 'test' }, 'hello')).resolves.toBe(false);
  vi.useFakeTimers();
  try {
    const socket = new Socket();
    vi.mocked(connect).mockImplementationOnce(() => socket);
    const pending = postToSession({ socket: '/test-only/inbox', token: 'test' }, 'hello', 25);
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toBe(false);
    expect(socket.destroyed).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('cancels an in-flight local push when the MCP connection is superseded', async () => {
  const socket = new Socket();
  vi.mocked(connect).mockImplementationOnce(() => socket);
  const controller = new AbortController();
  const pending = postToSession({ socket: '/test-only/inbox', token: 'test' }, 'hello', 5000, controller.signal);
  controller.abort();
  expect(await pending).toBe(false);
  expect(socket.destroyed).toBe(true);
});

it('resolves false on connect failures, invalid paths, and invalid deadlines', async () => {
  const socket =
    process.platform === 'win32'
      ? String.raw`\\.\pipe\agents-pool-missing-${randomUUID()}`
      : join(tmpdir(), `missing-${randomUUID()}.sock`);
  await expect(postToSession({ socket, token: 'test' }, 'hi', 1000)).resolves.toBe(false);
  await expect(postToSession({ socket: '', token: 'test' }, 'hi')).resolves.toBe(false);
  await expect(postToSession({ socket, token: 'test' }, 'hi', 0)).resolves.toBe(false);
});
