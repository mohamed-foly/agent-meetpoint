import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Public settings accept the new prefix. Internal supervisor credentials are not aliased.
const publicSettings = [
  'ADMIN_TOKEN',
  'AUTO_JOIN',
  'AUTO_LABEL',
  'CHANNEL',
  'DB',
  'DESCRIPTION',
  'HOME',
  'HOST',
  'KIND',
  'MESSAGE_BYTES',
  'NAME',
  'OPENCODE_SERVICE_FILE',
  'OPENCODE_URL',
  'PORT',
  'PUSH',
  'RETENTION_DAYS',
  'UNSAFE_CODEX',
  'URL',
  'WEB_DIST',
] as const;

export function meetpointEnv<T extends Record<string, unknown>>(env: T): T {
  const aliases: Record<string, unknown> = {};
  for (const key of publicSettings) {
    const value = env[`AGENT_MEETPOINT_${key}`];
    if (value !== undefined) aliases[`AGENTS_POOL_${key}`] = value;
  }
  return { ...env, ...aliases };
}

export function loadPoolEnv(): void {
  // An MCP client may launch its child outside this checkout.
  const path = fileURLToPath(new URL('../../../.env', import.meta.url));
  if (existsSync(path)) process.loadEnvFile(path);
  const effective = meetpointEnv(process.env);
  for (const key of publicSettings) {
    const legacy = `AGENTS_POOL_${key}`;
    const value = effective[legacy];
    if (value !== undefined) process.env[legacy] = value;
  }
}
