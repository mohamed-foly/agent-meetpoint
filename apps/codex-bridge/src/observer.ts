import { setTimeout as delay } from 'node:timers/promises';
import { eventSchema, type PoolEvent, snapshotSchema } from '@agent-meetpoint/protocol';

// Streaming decoder handles split UTF-8, CRLF, multiline data and heartbeat comments.
export async function readSse(body: ReadableStream<Uint8Array>, onEvent: (event: PoolEvent) => void, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data: string[] = [];
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    while (!signal.aborted) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      let end = buffer.indexOf('\n');
      while (end >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, '');
        buffer = buffer.slice(end + 1);
        if (line === '') {
          if (data.length) onEvent(eventSchema.parse(JSON.parse(data.join('\n'))));
          data = [];
        } else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
        end = buffer.indexOf('\n');
      }
      if (buffer.length + data.join('').length > 2 * 1024 * 1024) throw new Error('SSE event exceeds buffer limit');
      if (chunk.done) break;
    }
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function observe(options: {
  url: string;
  token: string | undefined;
  signal: AbortSignal;
  snapshot: (snapshot: ReturnType<typeof snapshotSchema.parse>) => void;
  event: (event: PoolEvent) => void;
  log: (text: string) => void;
  fetcher?: typeof fetch;
}) {
  const fetcher = options.fetcher ?? fetch;
  let cursor: number | undefined;
  let backoff = 1000;
  const headers: Record<string, string> = options.token ? { Authorization: `Bearer ${options.token}` } : {};
  while (!options.signal.aborted) {
    try {
      if (cursor === undefined) {
        const response = await fetcher(new URL('/api/observe/snapshot', options.url), {
          headers,
          signal: AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]),
        });
        if (!response.ok) throw new Error(`Observer snapshot HTTP ${response.status}`);
        const snapshot = snapshotSchema.parse(await response.json());
        options.snapshot(snapshot);
        cursor = snapshot.lastEventSeq;
      }
      const response = await fetcher(new URL('/api/observe/stream', options.url), {
        headers: { ...headers, 'Last-Event-ID': String(cursor), Accept: 'text/event-stream' },
        signal: options.signal,
      });
      if (!response.ok || !response.body) throw new Error(`Observer stream HTTP ${response.status}`);
      await readSse(
        response.body,
        (event) => {
          if (event.seq <= (cursor ?? 0)) return;
          options.event(event);
          cursor = event.seq;
          backoff = 1000;
        },
        options.signal,
      );
      if (!options.signal.aborted) throw new Error('Observer stream disconnected');
    } catch (error) {
      if (options.signal.aborted) return;
      options.log(error instanceof Error ? error.message : 'Observer failure');
      await delay(backoff, undefined, { signal: options.signal }).catch(() => {});
      backoff = Math.min(backoff * 2, 30_000);
    }
  }
}
