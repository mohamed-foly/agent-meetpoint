import { registerRequestSchema } from '@agent-meetpoint/protocol';
import { expect, it } from 'vitest';
import { readConfig } from './config.ts';
import { HubClient } from './hub-client.ts';
import { clientKind, projectLabel } from './identity-label.ts';
import { PoolSession } from './session.ts';
import { agent } from './test-fixtures.ts';

async function registration(clientName: string, env: NodeJS.ProcessEnv = {}) {
  const bodies: ReturnType<typeof registerRequestSchema.parse>[] = [];
  const session = new PoolSession({
    config: readConfig({ AGENTS_POOL_NAME: 'fallback-session', AGENTS_POOL_PUSH: '0', ...env }),
    cwd: 'C:/fixtures/robotics',
    warn: () => {},
    tokens: { get: async () => undefined, set: async () => {} },
    socketFactory: () => {
      throw new Error('no socket');
    },
    client: new HubClient('http://test', async (url, options) => {
      if (new URL(String(url)).pathname === '/api/agents') return Response.json([]);
      const body = registerRequestSchema.parse(JSON.parse(String(options?.body)));
      bodies.push(body);
      return Response.json({
        agent: { ...agent, id: body.sessionId ?? body.name, name: body.sessionId ?? body.name, kind: body.kind },
        token: 't'.repeat(32),
      });
    }),
  });
  session.setPushClient({}, { name: clientName, version: '2.1.325' });
  try {
    if (session.codex) await session.bind('codex-thread');
    else await session.ensureJoined();
    return bodies[0];
  } finally {
    session.shutdown();
  }
}

it.each([
  ['claude-code', 'claude', 'robotics (claude)'],
  ['codex', 'codex', 'robotics (codex)'],
  ['opencode', 'other', 'robotics (opencode)'],
])('derives a folder label and kind at join for %s', async (client, kind, label) => {
  expect(await registration(client)).toMatchObject({ kind, autoDisplayName: label });
});
it('keeps explicit kinds, supports the privacy off switch, and has safe unknown-client defaults', async () => {
  for (const kind of ['human', 'script', 'other'])
    expect((await registration('claude-code', { AGENTS_POOL_KIND: kind }))?.kind).toBe(kind);
  expect((await registration('codex', { AGENTS_POOL_KIND: 'script' }))?.kind).toBe('script');
  expect((await registration('claude-code', { AGENTS_POOL_AUTO_LABEL: '0' }))?.autoDisplayName).toBeUndefined();
  expect(await registration('unknown-client')).toMatchObject({ kind: 'other' });
  expect((await registration('unknown-client'))?.autoDisplayName).toBeUndefined();
});
it('uses only the basename, bounds labels, and leaves collisions to distinct canonical IDs', () => {
  expect(projectLabel('C:\\fixtures\\robotics', 'claude-code')).toBe('robotics (claude)');
  expect(projectLabel('/tmp/fixtures/robotics', 'codex')).toBe('robotics (codex)');
  expect(projectLabel('D:/', 'opencode')).toBe('project (opencode)');
  expect(projectLabel(`/projects/${'x'.repeat(300)}`, 'claude-code')?.length).toBe(200);
  expect(clientKind('codex-cli')).toBe('codex');
  expect(projectLabel('/work/robotics', 'unknown')).toBeUndefined();
});
