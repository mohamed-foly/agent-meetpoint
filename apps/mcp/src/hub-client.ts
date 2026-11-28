import { type ErrorCode, errorEnvelopeSchema } from '@agent-meetpoint/protocol';
import type { z } from 'zod';

export class HubError extends Error {
  readonly code: ErrorCode | 'UNAVAILABLE';
  constructor(code: ErrorCode | 'UNAVAILABLE', message: string) {
    super(message);
    this.name = 'HubError';
    this.code = code;
  }
}
export class HubClient {
  readonly url: string;
  private readonly fetcher: typeof fetch;
  private readonly timeout: (ms: number) => AbortSignal;
  token: string | undefined;
  constructor(url: string, fetcher: typeof fetch = fetch, timeout = AbortSignal.timeout) {
    this.url = url;
    this.fetcher = fetcher;
    this.timeout = timeout;
  }
  async request<T>(
    path: string,
    schema: z.ZodType<T>,
    options: { method?: string; body?: unknown; wait?: number; token?: string } = {},
  ): Promise<T> {
    const token = options.token ?? this.token;
    let response: Response;
    let payload: unknown;
    try {
      response = await this.fetcher(new URL(path, this.url), {
        method: options.method ?? 'GET',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        signal: this.timeout((options.wait ?? 0) * 1000 + 10000),
      });
      payload = await response.json();
    } catch (error) {
      if (error instanceof SyntaxError) throw new HubError('INTERNAL', 'invalid hub response');
      throw new HubError('UNAVAILABLE', `agent-meetpoint hub not reachable at ${this.url}; start it with: pnpm hub`);
    }
    if (!response.ok) {
      const parsed = errorEnvelopeSchema.safeParse(payload);
      if (!parsed.success) throw new HubError('INTERNAL', 'invalid hub error response');
      throw new HubError(parsed.data.error.code, parsed.data.error.message);
    }
    const parsed = schema.safeParse(payload);
    if (!parsed.success) throw new HubError('INTERNAL', 'invalid hub response');
    return parsed.data;
  }
}
