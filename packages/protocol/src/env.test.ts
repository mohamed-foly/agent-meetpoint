import { describe, expect, it } from 'vitest';
import { meetpointEnv } from './env.ts';

describe('Agent Meetpoint configuration aliases', () => {
  it('accepts the legacy configuration and prefers explicitly supplied new names', () => {
    expect(meetpointEnv({ AGENTS_POOL_URL: 'http://localhost:4800' }).AGENTS_POOL_URL).toBe('http://localhost:4800');
    const env = { AGENTS_POOL_PUSH: '1', AGENT_MEETPOINT_PUSH: '0' };
    expect(meetpointEnv(env).AGENTS_POOL_PUSH).toBe('0');
    expect(env.AGENTS_POOL_PUSH).toBe('1');
  });
  it('does not alias internal supervisor credentials', () => {
    const env = { AGENTS_POOL_RUN_TOKEN: 'existing', AGENT_MEETPOINT_RUN_TOKEN: 'ignored' };
    expect(meetpointEnv(env).AGENTS_POOL_RUN_TOKEN).toBe('existing');
  });
});
