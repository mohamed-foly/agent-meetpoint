import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import type { Auth } from './http/auth.ts';

// The HTML and API are protected; these build assets contain no hub data or credentials.
function isPublicAsset(url: string) {
  const path = url.split('?')[0] ?? '';
  return (
    /^\/(?:assets|brand)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:js|css|svg|png|ico|woff2?|webp)$/.test(path) ||
    path === '/favicon.svg' ||
    path === '/manifest.webmanifest'
  );
}

export async function serveStatic(app: FastifyInstance, root: string, auth: Auth) {
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    app.setNotFoundHandler((_request, reply) =>
      reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } }),
    );
    return;
  }
  await app.register(async (scope) => {
    scope.addHook('preHandler', async (request) => {
      if (!isPublicAsset(request.url)) auth.observer(request);
    });
    await scope.register(fastifyStatic, { root, prefix: '/' });
    scope.setNotFoundHandler((request, reply) => {
      if (
        request.method === 'GET' &&
        !isPublicAsset(request.url) &&
        !request.url.split('?')[0]?.startsWith('/api') &&
        existsSync(join(root, 'index.html'))
      ) {
        auth.observer(request);
        return reply.sendFile('index.html');
      }
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
    });
  });
}
