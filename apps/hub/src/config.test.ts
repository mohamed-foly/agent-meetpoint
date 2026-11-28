import { DEFAULT_PORT } from '@agent-meetpoint/protocol';
import { expect, it } from 'vitest';
import { parseConfig } from './config.ts';

it('defaults to loopback and requires an observer token on other interfaces', () => {
  expect(parseConfig({})).toMatchObject({ AGENTS_POOL_PORT: DEFAULT_PORT, AGENTS_POOL_HOST: '127.0.0.1' });
  expect(parseConfig({ AGENTS_POOL_DB: ':memory:' }).AGENTS_POOL_DB).toBe(':memory:');
  expect(() => parseConfig({ AGENTS_POOL_HOST: '0.0.0.0' })).toThrow();
  expect(parseConfig({ AGENTS_POOL_HOST: '0.0.0.0', AGENTS_POOL_ADMIN_TOKEN: 'secret' }).AGENTS_POOL_HOST).toBe('0.0.0.0');
  expect(() => parseConfig({ AGENTS_POOL_PORT: 70000 })).toThrow();
});

it('prefers HUB_PORT from the shared environment and retains the legacy port fallback', () => {
  expect(parseConfig({ HUB_PORT: '5800', AGENTS_POOL_PORT: '4801' }).AGENTS_POOL_PORT).toBe(5800);
  expect(parseConfig({ AGENTS_POOL_PORT: '4801' }).AGENTS_POOL_PORT).toBe(4801);
  expect(() => parseConfig({ HUB_PORT: 'invalid' })).toThrow();
});
it('validates configurable scheduler and message limits', () => {
  expect(parseConfig({})).toMatchObject({
    AGENTS_POOL_MESSAGE_BYTES: 65536,
    SCHEDULE_MAX_PENDING: 200,
    SCHEDULE_PAST_GRACE_SECONDS: 60,
    SCHEDULE_HORIZON_DAYS: 366,
  });
  expect(parseConfig({ SCHEDULE_MAX_PENDING: '12', AGENTS_POOL_MESSAGE_BYTES: '2048' })).toMatchObject({
    SCHEDULE_MAX_PENDING: 12,
    AGENTS_POOL_MESSAGE_BYTES: 2048,
  });
  expect(() => parseConfig({ SCHEDULE_MAX_PENDING: 0 })).toThrow();
  expect(() => parseConfig({ SCHEDULE_HORIZON_DAYS: 367 })).toThrow();
});

it('accepts renamed public settings without changing legacy config fields', () => {
  expect(parseConfig({ AGENT_MEETPOINT_DB: ':memory:' }).AGENTS_POOL_DB).toBe(':memory:');
  expect(parseConfig({ AGENTS_POOL_PORT: '4801', AGENT_MEETPOINT_PORT: '5800' }).AGENTS_POOL_PORT).toBe(5800);
  expect(() => parseConfig({ AGENT_MEETPOINT_HOST: '0.0.0.0' })).toThrow();
  expect(parseConfig({ AGENT_MEETPOINT_HOST: '0.0.0.0', AGENT_MEETPOINT_ADMIN_TOKEN: 'test-token' }).AGENTS_POOL_HOST).toBe(
    '0.0.0.0',
  );
});
