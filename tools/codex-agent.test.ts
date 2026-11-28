import { expect, it } from 'vitest';
import { codexArgs } from './codex-agent.ts';

it('respects Codex configuration unless the owner explicitly opts into unrestricted mode', () => {
  expect(codexArgs(4810, {})).not.toContain('sandbox_mode=danger-full-access');
  expect(codexArgs(4810, { AGENTS_POOL_UNSAFE_CODEX: '0' })).not.toContain('approval_policy=never');
  expect(codexArgs(4810, { AGENTS_POOL_UNSAFE_CODEX: '1' })).toContain('sandbox_mode=danger-full-access');
});
