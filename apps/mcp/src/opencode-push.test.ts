import type { Agent, WsServerFrame } from '@agent-meetpoint/protocol';
import { afterEach, expect, it, vi } from 'vitest';
import { readConfig } from './config.ts';
import { HubClient } from './hub-client.ts';
import { isLoopbackHttpUrl, isOpenCodeClient, OpenCodePusher, samePath } from './opencode-push.ts';
import { PoolSession } from './session.ts';
import { agent } from './test-fixtures.ts';

afterEach(() => vi.useRealTimers());

const config = { url: 'http://127.0.0.1:28894', serviceFile: 'service.json' };
const password = 'secret-pw';
const basic = Buffer.from(`opencode:${password}`).toString('base64');
const readFile = async () => JSON.stringify({ password });
const ses1 = 'ses_aaaaaaaaaaaaaaaaaaaaaaaaaa';
const ses2 = 'ses_bbbbbbbbbbbbbbbbbbbbbbbbbb';
const row = (id: string, directory: string, updated: number) => ({ id, time: { updated }, location: { directory } });

function fakeService(sessions: ReturnType<typeof row>[], active: string[], failPush = false) {
  const calls: { path: string; method: string; body: unknown; auth: string | null }[] = [];
  const fetchFn = vi.fn(async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(input.toString());
    const path = url.pathname + url.search;
    calls.push({
      path,
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get('authorization'),
    });
    if (path.startsWith('/api/session?')) return Response.json({ data: sessions });
    if (path === '/api/session/active') return Response.json({ data: Object.fromEntries(active.map((id) => [id, {}])) });
    if (path.endsWith('/synthetic')) return failPush ? new Response('no', { status: 500 }) : Response.json({ data: {} });
    return new Response('nf', { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}
const pusher = (fetchFn: typeof fetch, env: NodeJS.ProcessEnv = {}, cwd = 'D:\\proj\\a') =>
  new OpenCodePusher({ config, env, cwd, fetch: fetchFn, readFile, platform: 'win32' });

it('detects OpenCode clients and only loopback http(s) service urls, also in config', () => {
  expect(isOpenCodeClient({ name: 'opencode' })).toBe(true);
  expect(isOpenCodeClient({ name: 'claude-code' })).toBe(false);
  expect(isOpenCodeClient(undefined)).toBe(false);
  for (const ok of ['http://127.0.0.1:28894', 'http://localhost:1', 'https://127.0.0.1:2', 'http://[::1]:3'])
    expect(isLoopbackHttpUrl(ok)).toBe(true);
  const authenticated = new URL('http://127.0.0.1');
  authenticated.username = 'fixture-user';
  authenticated.password = 'fixture-password';
  for (const bad of ['ftp://127.0.0.1', 'http://example.com', authenticated.href, 'nonsense', 'http://127.0.0.1.evil.com'])
    expect(isLoopbackHttpUrl(bad)).toBe(false);
  expect(readConfig({}).opencode.url).toBe('http://127.0.0.1:28894');
  expect(readConfig({ AGENTS_POOL_OPENCODE_URL: 'http://localhost:9' }).opencode.url).toBe('http://localhost:9');
  expect(() => readConfig({ AGENTS_POOL_OPENCODE_URL: 'http://example.com:28894' })).toThrow();
  expect(samePath('D:\\Proj\\A\\', 'd:/proj/a', 'win32')).toBe(true);
  expect(samePath('/a/B', '/a/b', 'linux')).toBe(false);
});

it('pushes with queue delivery to the session in its directory using basic auth', async () => {
  const { fetchFn, calls } = fakeService([row(ses1, 'd:/proj/a', 5), row(ses2, 'D:\\other', 9)], []);
  expect(await pusher(fetchFn).push('hello')).toBe(true);
  const post = calls.find((c) => c.method === 'POST');
  expect(post?.path).toBe(`/api/session/${ses1}/synthetic`);
  expect(post?.body).toEqual({ text: 'hello', delivery: 'queue', resume: true });
  expect(post?.auth).toBe(`Basic ${basic}`);
});

it('prefers OPENCODE_SESSION_ID, then the single active session, and refuses ambiguity', async () => {
  const same = [row(ses1, 'D:\\proj\\a', 1), row(ses2, 'D:\\proj\\a', 9)];
  const byEnv = fakeService(same, []);
  expect(await pusher(byEnv.fetchFn, { OPENCODE_SESSION_ID: ses1 }).discover()).toBe(ses1);
  expect(byEnv.calls).toHaveLength(0);
  expect(await pusher(fakeService(same, [ses1]).fetchFn).discover()).toBe(ses1);
  expect(await pusher(fakeService(same, []).fetchFn).discover()).toBe(ses2); // most recent when none active
  const ambiguous = fakeService(same, [ses1, ses2]);
  expect(await pusher(ambiguous.fetchFn).push('x')).toBe(false);
  expect(ambiguous.calls.some((c) => c.method === 'POST')).toBe(false);
});

it('returns false when the service, credentials or url are unavailable', async () => {
  expect(await pusher(fakeService([row(ses1, 'D:\\proj\\a', 1)], [], true).fetchFn).push('x')).toBe(false);
  const down = vi.fn(async () => {
    throw new Error('ECONNREFUSED');
  }) as unknown as typeof fetch;
  expect(await pusher(down).push('x')).toBe(false);
  const noCreds = new OpenCodePusher({ config, env: {}, cwd: 'x', fetch: down, readFile: async () => '{}' });
  expect(await noCreds.push('x')).toBe(false);
  const remote = new OpenCodePusher({
    config: { ...config, url: 'http://example.com' },
    env: {},
    cwd: 'x',
    fetch: down,
    readFile,
  });
  expect(await remote.push('x')).toBe(false);
  expect(down).toHaveBeenCalledTimes(1); // only the loopback attempt with credentials ran
});

class FakeSocket extends EventTarget {
  readyState = 0;
  sent: string[] = [];
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  send(data: string) {
    this.sent.push(data);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  emit(frame: WsServerFrame) {
    const event = new Event('message');
    Object.defineProperty(event, 'data', { value: JSON.stringify(frame) });
    this.dispatchEvent(event);
  }
}

async function harness(
  env: Record<string, string>,
  clientName: string,
  service = fakeService([row(ses1, process.cwd(), 1)], []),
  warnings: string[] = [],
) {
  vi.useFakeTimers();
  const socket = new FakeSocket();
  const me: Agent = { ...agent, id: 'opencode', name: 'opencode', aliases: [] };
  const channel = vi.fn(async () => {});
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_NAME: 'opencode', ...env }),
    client: new HubClient('http://hub', async () => Response.json({ agent: me, token: 't'.repeat(32) })),
    tokens: { get: async () => undefined, set: async () => {} },
    socketFactory: () => socket,
    opencodePusher: new OpenCodePusher({ config, env: {}, cwd: process.cwd(), fetch: service.fetchFn, readFile }),
    notifyChannel: channel,
    warn: (text) => warnings.push(text),
  });
  session.setPushClient({}, { name: clientName, version: '2.3.2' });
  if (session.opencodePush) await session.discoverOpenCode();
  await session.ensureJoined();
  socket.open();
  socket.emit({ type: 'session.accepted', agent: me });
  let seq = 0;
  const emit = (from: string) =>
    socket.emit({
      type: 'event',
      event: {
        type: 'message.created',
        seq: ++seq,
        at: 0,
        payload: {
          messageId: String(seq),
          contextId: 'general',
          channel: 'general',
          from,
          taskId: null,
          role: 'ROLE_AGENT',
          parts: [{ text: `from ${from}` }],
          metadata: null,
          seq,
          replyTo: null,
          createdAt: 0,
        },
      },
    });
  return { session, socket, service, emit, channel };
}
const posts = (service: ReturnType<typeof fakeService>) => service.calls.filter((c) => c.method === 'POST');

it('an OpenCode client gets one push per peer message, none for its own, and identity carries the session id', async () => {
  const h = await harness({}, 'opencode');
  try {
    expect(JSON.parse(h.socket.sent[0] ?? '{}').session).toMatchObject({ client: 'opencode', sessionId: ses1 });
    h.emit('peer');
    h.emit('opencode');
    await vi.advanceTimersByTimeAsync(300);
    expect(posts(h.service)).toHaveLength(1);
    expect(JSON.stringify(posts(h.service)[0]?.body)).toContain('from peer');
    expect(h.channel).not.toHaveBeenCalled();
    expect(h.session.address).toBe('opencode'); // the OpenCode session id never replaces the agent name
  } finally {
    h.session.shutdown();
  }
});

it('AGENTS_POOL_PUSH=0 disables OpenCode push and other clients are untouched', async () => {
  const off = await harness({ AGENTS_POOL_PUSH: '0' }, 'opencode');
  try {
    expect(off.session.opencodePush).toBe(false);
    off.emit('peer');
    await vi.advanceTimersByTimeAsync(300);
    expect(off.service.calls).toHaveLength(0);
  } finally {
    off.session.shutdown();
  }
  const other = await harness({}, 'some-client');
  try {
    expect(other.session.opencodePush).toBe(false);
    other.emit('peer');
    await vi.advanceTimersByTimeAsync(300);
    expect(other.service.calls).toHaveLength(0);
  } finally {
    other.session.shutdown();
  }
});

it('a failing service only warns, and the password never appears in warnings', async () => {
  const warnings: string[] = [];
  const leaky = {
    calls: [],
    fetchFn: vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (String(_url).includes('/synthetic'))
        throw new Error(`boom ${password} ${new Headers(init?.headers).get('authorization')}`);
      return String(_url).includes('/active')
        ? Response.json({ data: {} })
        : Response.json({ data: [row(ses1, process.cwd(), 1)] });
    }) as unknown as typeof fetch,
  } as unknown as ReturnType<typeof fakeService>;
  const h = await harness({}, 'opencode', leaky, warnings);
  try {
    h.emit('peer');
    await vi.advanceTimersByTimeAsync(300);
    expect(warnings.some((w) => w.includes('OpenCode push failed'))).toBe(true);
    for (const w of warnings) {
      expect(w).not.toContain(password);
      expect(w).not.toContain(basic);
    }
  } finally {
    h.session.shutdown();
  }
});
