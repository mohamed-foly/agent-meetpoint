import { expect, test } from 'vitest';
import { readConfig } from './config.ts';

test('uses the configured hub port unless a URL overrides it', () => {
  expect(readConfig({}).url).toBe('http://127.0.0.1:4800');
  expect(readConfig({ AGENTS_POOL_PORT: '4900' }).url).toBe('http://127.0.0.1:4900');
  const env = { AGENTS_POOL_PORT: '4900', AGENT_MEETPOINT_PORT: '4901' };
  expect(readConfig(env).url).toBe('http://127.0.0.1:4901');
  expect(readConfig({ ...env, HUB_PORT: '4902' }).url).toBe('http://127.0.0.1:4902');
  expect(readConfig({ ...env, AGENT_MEETPOINT_URL: 'http://localhost:4903/' }).url).toBe('http://localhost:4903');
});
