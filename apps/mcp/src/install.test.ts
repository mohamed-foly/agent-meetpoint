import { expect, it } from 'vitest';
import { displayCommand, installCommands, installInvocation } from './install.ts';

it('installs both clients without a fixed global AGENTS_POOL_NAME', () => {
  const result = installCommands(['--claude', '--codex']);
  expect(result.apply).toBe(false);
  expect(result.commands).toHaveLength(2);
  for (const command of result.commands) {
    expect(command.args.at(-2)).toBe(process.execPath);
    expect(command.args.at(-1)).toMatch(/apps[/\\]mcp[/\\]src[/\\]main.ts$/);
    expect(displayCommand(command)).not.toContain('AGENTS_POOL_NAME');
    expect(displayCommand(command)).not.toContain('AGENT_MEETPOINT_NAME');
    expect(command.args).toContain('agents-pool');
    expect(displayCommand(command)).toContain('AGENT_MEETPOINT_KIND=');
  }
  expect(() => installCommands(['--codex', '--name', 'codex-1'])).toThrow('no longer installed globally');
});
it('validates flags and Claude scope', () => {
  expect(installCommands(['--claude', '--scope', 'project']).commands[0]?.args[4]).toBe('project');
  expect(() => installCommands(['--claude', '--scope', 'wrong'])).toThrow();
  expect(() => installCommands(['--codex', '--name', 'BAD'])).toThrow();
  expect(() => installCommands(['--wat'])).toThrow();
});
it('uses cmd.exe for Windows shims and quotes paths and shell metacharacters', () => {
  const command = { executable: 'codex', args: ['mcp', 'add', 'C:\\Program Files\\node.exe', 'D:\\work & projects\\main.ts'] };
  expect(installInvocation(command, 'linux')).toEqual(command);
  expect(installInvocation(command, 'win32')).toEqual({
    executable: 'cmd.exe',
    args: ['/d', '/s', '/c', '""codex" "mcp" "add" "C:\\Program Files\\node.exe" "D:\\work & projects\\main.ts""'],
  });
  for (const arg of ['%TEMP%', '!expand!', '"quoted"', 'line\nbreak']) {
    expect(() => installInvocation({ executable: 'codex', args: [arg] }, 'win32')).toThrow();
  }
});
