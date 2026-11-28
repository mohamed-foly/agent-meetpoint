import { readFile } from 'node:fs/promises';
import { sessionIdSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';

export interface OpenCodePushConfig {
  /** Base URL of the local OpenCode background service (loopback only). */
  url: string;
  /** JSON file holding `{ password }` for the service's basic auth. Read per request, never logged. */
  serviceFile: string;
}

export interface OpenCodePusherDeps {
  config: OpenCodePushConfig;
  env: NodeJS.ProcessEnv;
  cwd: string;
  fetch?: typeof fetch;
  readFile?: (path: string) => Promise<string>;
  timeoutMs?: number;
  platform?: NodeJS.Platform;
}

const BASIC_USER = 'opencode';
const opencodeSessionIdSchema = sessionIdSchema.refine((id) => id.startsWith('ses_'), 'OpenCode session ids start with ses_');
const serviceFileSchema = z.object({ password: z.string().min(1).max(512) });
const sessionListSchema = z.object({
  data: z.array(
    z.object({
      id: opencodeSessionIdSchema,
      time: z.object({ updated: z.number().optional() }).optional(),
      location: z.object({ directory: z.string().optional() }).optional(),
    }),
  ),
});
const activeSchema = z.object({ data: z.record(z.string(), z.unknown()) });

export function isOpenCodeClient(clientInfo: { name: string } | undefined): boolean {
  return clientInfo?.name.trim().toLowerCase() === 'opencode';
}

/** The service carries a password, so it may only ever be addressed on a loopback http(s) address. */
export function isLoopbackHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      ['http:', 'https:'].includes(url.protocol) &&
      ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

export function samePath(a: string, b: string, platform: NodeJS.Platform = process.platform): boolean {
  const norm = (p: string) => {
    const unified = p.replace(/[\\/]+/gu, '/').replace(/\/$/u, '');
    return platform === 'win32' ? unified.toLowerCase() : unified;
  };
  return norm(a) === norm(b);
}

export class OpenCodePusher {
  private sessionId: string | undefined;
  private readonly deps: Required<Pick<OpenCodePusherDeps, 'timeoutMs'>> & OpenCodePusherDeps;
  constructor(deps: OpenCodePusherDeps) {
    this.deps = { timeoutMs: 3000, ...deps };
    const fromEnv = opencodeSessionIdSchema.safeParse(deps.env.OPENCODE_SESSION_ID);
    if (fromEnv.success) this.sessionId = fromEnv.data;
  }
  get available(): boolean {
    return isLoopbackHttpUrl(this.deps.config.url);
  }
  get session(): string | undefined {
    return this.sessionId;
  }
  private async headers(): Promise<Record<string, string> | undefined> {
    try {
      const raw = await (this.deps.readFile ?? ((path) => readFile(path, 'utf8')))(this.deps.config.serviceFile);
      const { password } = serviceFileSchema.parse(JSON.parse(raw));
      return {
        authorization: `Basic ${Buffer.from(`${BASIC_USER}:${password}`).toString('base64')}`,
        'content-type': 'application/json',
      };
    } catch {
      return undefined;
    }
  }
  private async call(path: string, init: { method: string; body?: unknown }, signal?: AbortSignal): Promise<unknown> {
    if (!this.available) throw new Error('opencode url is not loopback http');
    const headers = await this.headers();
    if (!headers) throw new Error('opencode service credentials unavailable');
    const timeout = AbortSignal.timeout(this.deps.timeoutMs);
    const response = await (this.deps.fetch ?? fetch)(new URL(path, this.deps.config.url), {
      method: init.method,
      redirect: 'error',
      headers,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`opencode service answered ${response.status}`);
    return response.json();
  }
  /**
   * Find this MCP's OpenCode session: OPENCODE_SESSION_ID when the client exports it, otherwise the
   * session in our working directory (the only active one, else the most recently updated).
   * Two active sessions in one directory are ambiguous, so none is chosen.
   */
  async discover(signal?: AbortSignal): Promise<string | undefined> {
    if (this.sessionId) return this.sessionId;
    try {
      const listed = sessionListSchema.parse(await this.call('/api/session?limit=100', { method: 'GET' }, signal));
      const here = listed.data.filter(
        (s) => s.location?.directory && samePath(s.location.directory, this.deps.cwd, this.deps.platform),
      );
      if (!here.length) return undefined;
      const active = activeSchema.parse(await this.call('/api/session/active', { method: 'GET' }, signal)).data;
      const live = here.filter((s) => s.id in active);
      if (live.length > 1) return undefined;
      const chosen = live[0] ?? [...here].sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))[0];
      this.sessionId = chosen?.id;
    } catch {
      /* Discovery is best effort; pool_inbox remains the fallback. */
    }
    return this.sessionId;
  }
  /** Queue the text behind the session's current turn (never interrupts) and resume it if idle. */
  async push(text: string, signal?: AbortSignal): Promise<boolean> {
    try {
      const id = await this.discover(signal);
      if (!id) return false;
      await this.call(
        `/api/session/${encodeURIComponent(id)}/synthetic`,
        { method: 'POST', body: { text, delivery: 'queue', resume: true } },
        signal,
      );
      return true;
    } catch {
      return false;
    }
  }
}
