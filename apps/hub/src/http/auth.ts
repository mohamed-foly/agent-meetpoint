import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from '../config.ts';
import type { Agents } from '../services/agents.ts';
import { AppError } from './errors.ts';

export function bearer(request: FastifyRequest): string | undefined {
  return request.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
}

function requireSameOrigin(request: FastifyRequest) {
  const { host, origin } = request.headers;
  const site = request.headers['sec-fetch-site'];
  if (host && origin && (site === undefined || site === 'same-origin')) {
    try {
      const parsed = new URL(origin);
      if (
        ['http:', 'https:'].includes(parsed.protocol) &&
        parsed.origin === origin &&
        parsed.host === new URL(`${parsed.protocol}//${host}`).host
      )
        return;
    } catch {
      // Malformed origins fall through to the same denial.
    }
  }
  throw new AppError('FORBIDDEN', 'Same-origin dashboard request required');
}

export function createAuth(agents: Agents, config: Config) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const adminDigest = config.AGENTS_POOL_ADMIN_TOKEN ? digest(config.AGENTS_POOL_ADMIN_TOKEN) : undefined;
  const local = ['127.0.0.1', '::1', 'localhost'].includes(config.AGENTS_POOL_HOST);

  function verifyAdmin(token: string | undefined) {
    if (adminDigest && (!token || !timingSafeEqual(digest(token), adminDigest)))
      throw new AppError('UNAUTHORIZED', 'Owner access required');
  }
  function requireLocalHost(request: FastifyRequest) {
    if (!local) return;
    const host = request.headers.host;
    try {
      if (host && /^(localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) {
        const hostname = new URL(`http://${host}`).hostname;
        if (['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return;
      }
    } catch {
      // URL parsing also rejects ports outside the valid range.
    }
    throw new AppError('FORBIDDEN', 'Invalid local host');
  }
  return {
    localBoundary: requireLocalHost,
    agent: (request: FastifyRequest) => agents.authenticate(bearer(request)),
    observer(request: FastifyRequest) {
      const query = z.object({ token: z.string().optional() }).parse(request.query);
      verifyAdmin(bearer(request) ?? query.token);
      if (request.headers.origin !== undefined && !['GET', 'HEAD', 'OPTIONS'].includes(request.method))
        requireSameOrigin(request);
    },
    dashboard(request: FastifyRequest) {
      verifyAdmin(bearer(request));
      requireSameOrigin(request);
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
