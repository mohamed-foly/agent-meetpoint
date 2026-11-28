import { fileURLToPath } from 'node:url';
import { agentRetentionConfigSchema, DEFAULT_PORT, schedulerConfigSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';
import { meetpointEnv } from '../../../packages/protocol/src/env.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
export const configSchema = z
  .object({
    ...schedulerConfigSchema.shape,
    ...agentRetentionConfigSchema.shape,
    HUB_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    AGENTS_POOL_PORT: z.coerce.number().int().min(0).max(65535).default(DEFAULT_PORT),
    AGENTS_POOL_HOST: z.string().min(1).default('127.0.0.1'),
    AGENTS_POOL_DB: z.string().min(1).default(`${root}data/pool.sqlite`),
    AGENTS_POOL_ADMIN_TOKEN: z.string().min(1).optional(),
    AGENTS_POOL_WEB_DIST: z.string().min(1).default(`${root}apps/web/dist`),
  })
  .superRefine((config, ctx) => {
    if (!['127.0.0.1', '::1', 'localhost'].includes(config.AGENTS_POOL_HOST) && !config.AGENTS_POOL_ADMIN_TOKEN) {
      ctx.addIssue({ code: 'custom', message: 'A non-loopback host requires AGENT_MEETPOINT_ADMIN_TOKEN' });
    }
  });
export type Config = z.infer<typeof configSchema>;
export function parseConfig(env: unknown = process.env): Config {
  const input =
    typeof env === 'object' && env !== null && !Array.isArray(env) ? meetpointEnv(env as Record<string, unknown>) : env;
  const config = configSchema.parse(input);
  return { ...config, AGENTS_POOL_PORT: config.HUB_PORT ?? config.AGENTS_POOL_PORT };
}
