import { type healthSchema, PROTOCOL_VERSION } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';

export function healthRoutes(app: FastifyInstance, startedAt: number) {
  app.get('/api/health', () => {
    const health: z.infer<typeof healthSchema> = { ok: true, version: PROTOCOL_VERSION, startedAt };
    return health;
  });
}
