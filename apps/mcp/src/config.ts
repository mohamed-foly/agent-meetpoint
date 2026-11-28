import { homedir } from 'node:os';
import { join } from 'node:path';
import { agentKindSchema, agentNameSchema, devPortsSchema, mcpClientWatchdogConfigSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';
import { meetpointEnv } from '../../../packages/protocol/src/env.ts';
import { isLoopbackHttpUrl } from './opencode-push.ts';

const envSchema = z.object({
  ...mcpClientWatchdogConfigSchema.shape,
  AGENTS_POOL_URL: z
    .url()
    .refine((s) => ['http:', 'https:'].includes(new URL(s).protocol))
    .optional(),
  AGENTS_POOL_NAME: agentNameSchema.optional(),
  AGENTS_POOL_KIND: agentKindSchema.default('other'),
  AGENTS_POOL_DESCRIPTION: z.string().max(1000).default(''),
  AGENTS_POOL_CHANNEL: z.enum(['0', '1']).default('1'),
  AGENTS_POOL_PUSH: z.enum(['0', '1']).default('1'),
  /** Join the pool as soon as the MCP client initializes (Claude) or binds (Codex), instead of on the first tool call. */
  AGENTS_POOL_AUTO_JOIN: z.enum(['0', '1']).default('1'),
  AGENTS_POOL_AUTO_LABEL: z.enum(['0', '1']).default('1'),
  /** Local OpenCode background service used to push messages into OpenCode sessions (loopback http only). */
  AGENTS_POOL_OPENCODE_URL: z
    .string()
    .refine(isLoopbackHttpUrl, 'must be an http(s) URL on 127.0.0.1, ::1 or localhost without credentials')
    .default('http://127.0.0.1:28894'),
  AGENTS_POOL_OPENCODE_SERVICE_FILE: z
    .string()
    .min(1)
    .default(join(homedir(), '.config', 'opencode', 'service.json')),
  AGENTS_POOL_HOME: z.string().min(1).default(join(homedir(), '.agents-pool')),
});

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const effective = meetpointEnv(env);
  const parsed = envSchema.parse(effective);
  const ports = devPortsSchema.parse(effective);
  const hubPort = effective.HUB_PORT === undefined ? (ports.AGENTS_POOL_PORT ?? ports.HUB_PORT) : ports.HUB_PORT;
  const push = parsed.AGENTS_POOL_PUSH !== '0' && parsed.AGENTS_POOL_CHANNEL !== '0';
  return {
    url: (parsed.AGENTS_POOL_URL ?? `http://127.0.0.1:${hubPort}`).replace(/\/$/, ''),
    name: parsed.AGENTS_POOL_NAME,
    kind: parsed.AGENTS_POOL_KIND,
    kindExplicit: effective.AGENTS_POOL_KIND !== undefined,
    autoLabel: parsed.AGENTS_POOL_AUTO_LABEL !== '0',
    description: parsed.AGENTS_POOL_DESCRIPTION,
    channel: push,
    push,
    autoJoin: parsed.AGENTS_POOL_AUTO_JOIN !== '0',
    opencode: { url: parsed.AGENTS_POOL_OPENCODE_URL, serviceFile: parsed.AGENTS_POOL_OPENCODE_SERVICE_FILE },
    home: parsed.AGENTS_POOL_HOME,
    heartbeatMs: parsed.MCP_CLIENT_HEARTBEAT_MS,
    clientTimeoutMs: parsed.MCP_CLIENT_TIMEOUT_MS,
  };
}
export type Config = ReturnType<typeof readConfig>;
