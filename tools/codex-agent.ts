import { existsSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { meetpointEnv } from '../packages/protocol/src/env.ts';
import { devCodexEnvSchema } from '../packages/protocol/src/schemas.ts';

/** Resolve the installed native executable without running a CLI or a shell shim. */
export function codexBinary(env: NodeJS.ProcessEnv = process.env): string {
  const parsed = devCodexEnvSchema.parse(env);
  if (parsed.CODEX_BINARY) {
    if (!path.isAbsolute(parsed.CODEX_BINARY)) throw new Error('CODEX_BINARY must be an absolute native executable path');
    const binary = path.resolve(parsed.CODEX_BINARY);
    if (!existsSync(binary) || /\.(?:cmd|ps1|js)$/i.test(binary))
      throw new Error('CODEX_BINARY must name the installed native Codex executable');
    return binary;
  }
  const triples: Record<string, string> = {
    'win32-x64': 'x86_64-pc-windows-msvc',
    'win32-arm64': 'aarch64-pc-windows-msvc',
    'linux-x64': 'x86_64-unknown-linux-musl',
    'linux-arm64': 'aarch64-unknown-linux-musl',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
  };
  const target = triples[`${process.platform}-${process.arch}`];
  if (!target) throw new Error('Unsupported Codex native platform');
  const executable = process.platform === 'win32' ? 'codex.exe' : 'codex';
  for (const directory of (parsed.PATH ?? parsed.Path ?? '').split(path.delimiter)) {
    const direct = path.join(directory, executable);
    if (existsSync(direct) && !realpathSync(direct).endsWith('.js')) return realpathSync(direct);
    const entry = existsSync(direct) ? realpathSync(direct) : path.join(directory, 'node_modules/@openai/codex/bin/codex.js');
    if (!existsSync(entry)) continue;
    const resolved = realpathSync(entry);
    const require = createRequire(pathToFileURL(resolved));
    const vendors = [path.resolve(resolved, '../../vendor')];
    try {
      vendors.unshift(
        path.join(path.dirname(require.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`)), 'vendor'),
      );
    } catch {
      /* Older installs bundle vendor directly. */
    }
    for (const vendor of vendors) {
      const binary = path.join(vendor, target, 'bin', executable);
      if (existsSync(binary)) return binary;
    }
  }
  throw new Error('Native Codex executable not found; set CODEX_BINARY in .env to its absolute path');
}

export const codexArgs = (port: number, env: NodeJS.ProcessEnv = process.env) => [
  'app-server',
  '--listen',
  `ws://127.0.0.1:${port}`,
  ...(meetpointEnv(env).AGENTS_POOL_UNSAFE_CODEX === '1'
    ? ['-c', 'approval_policy=never', '-c', 'sandbox_mode=danger-full-access']
    : []),
  '-c',
  'mcp_servers.agents-pool.env.AGENT_MEETPOINT_KIND=codex',
];
