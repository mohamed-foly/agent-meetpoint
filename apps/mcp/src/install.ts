import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { loadPoolEnv } from '../../../packages/protocol/src/env.ts';

loadPoolEnv();

export function installCommands(
  args: string[],
  node = process.execPath,
  mainPath = fileURLToPath(new URL('./main.ts', import.meta.url)),
) {
  let claude = false;
  let codex = false;
  let apply = false;
  let scope = 'user';
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--claude':
        claude = true;
        break;
      case '--codex':
        codex = true;
        break;
      case '--apply':
        apply = true;
        break;
      case '--name':
        throw new Error('--name is no longer installed globally; use pool_alias after joining');
      case '--scope':
        scope = z.enum(['user', 'project', 'local']).parse(args[++i]);
        break;
      default:
        throw new Error(`unknown flag: ${args[i]}`);
    }
  }
  if (!claude && !codex) throw new Error('select --claude and/or --codex');
  const commands: { executable: string; args: string[] }[] = [];
  if (claude)
    commands.push({
      executable: 'claude',
      args: ['mcp', 'add', 'agents-pool', '-s', scope, '-e', 'AGENT_MEETPOINT_KIND=claude', '--', node, resolve(mainPath)],
    });
  if (codex)
    commands.push({
      executable: 'codex',
      args: ['mcp', 'add', 'agents-pool', '--env', 'AGENT_MEETPOINT_KIND=codex', '--', node, resolve(mainPath)],
    });
  return { commands, apply };
}
export function displayCommand(command: { executable: string; args: string[] }): string {
  return [command.executable, ...command.args]
    .map((part) => (/^[\w=:/\\.-]+$/.test(part) ? part : `'${part.replace(/'/g, "'\"'\"'")}'`))
    .join(' ');
}
export function installInvocation(command: { executable: string; args: string[] }, platform = process.platform) {
  if (platform !== 'win32') return command;
  const quote = (part: string) => {
    // Reject expansion and quoting characters; paths and validated CLI flags need none of them.
    if (/["%\r\n!]/.test(part)) throw new Error('Unsupported character in Windows install argument');
    return `"${part}"`;
  };
  return {
    executable: 'cmd.exe',
    args: ['/d', '/s', '/c', `"${[command.executable, ...command.args].map(quote).join(' ')}"`],
  };
}
export function runInstall(args: string[]): number {
  const { commands, apply } = installCommands(args);
  let exit = 0;
  for (const command of commands) {
    process.stdout.write(`${displayCommand(command)}\n`);
    if (apply) {
      const invocation = installInvocation(command);
      const result = spawnSync(invocation.executable, invocation.args, {
        shell: false,
        encoding: 'utf8',
        ...(process.platform === 'win32' ? { windowsVerbatimArguments: true } : {}),
      });
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error) process.stderr.write(`${result.error.message}\n`);
      process.stdout.write(`exit: ${result.status ?? 1}\n`);
      if (result.status !== 0) exit = result.status ?? 1;
    }
  }
  return exit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = runInstall(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'invalid install arguments'}\n`);
    process.exitCode = 1;
  }
}
