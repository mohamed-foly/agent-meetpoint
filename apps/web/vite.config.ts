import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { meetpointEnv } from '../../packages/protocol/src/env.ts';
import { portsSchema } from '../../packages/protocol/src/schemas.ts';

export default defineConfig(({ mode }) => {
  const env = meetpointEnv({ ...loadEnv(mode, fileURLToPath(new URL('../../', import.meta.url)), ''), ...process.env });
  const ports = portsSchema.parse(env);
  const target = env.AGENTS_POOL_URL || `http://127.0.0.1:${env.HUB_PORT ?? env.AGENTS_POOL_PORT ?? ports.HUB_PORT}`;
  const parsed = new URL(target);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('AGENT_MEETPOINT_URL must be an HTTP URL');
  return {
    plugins: [react(), tailwindcss()],
    server: { host: '127.0.0.1', port: ports.WEB_PORT, strictPort: true, proxy: { '/api': target, '/.well-known': target } },
  };
});
