import {
  eventSchema,
  observerSnapshotQuerySchema,
  type PoolEvent,
  type Snapshot,
  snapshotSchema,
} from '@agent-meetpoint/protocol';

export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export interface StreamSource {
  close: () => void;
  onopen: ((event: Event) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<string>) => void) | null;
  addEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void;
}
// Keep message.delivery and every other named SSE subscription aligned with the shared contract.
export const eventTypes: PoolEvent['type'][] = eventSchema.options.map((schema) => schema.shape.type.value);

export interface StreamOptions {
  onSnapshot: (snapshot: Snapshot) => void;
  onEvent: (event: PoolEvent) => void;
  onStatus: (status: ConnectionStatus) => void;
  onInvalid: (count: number) => void;
  token?: string;
  fetchSnapshot?: (url: string, signal: AbortSignal) => Promise<unknown>;
  createSource?: (url: string) => StreamSource;
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}

export function connectStream(options: StreamOptions): () => void {
  let source: StreamSource | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let loaded = false;
  let seq = 0;
  let invalid = 0;
  let attempts = 0;
  const abort = new AbortController();
  const schedule = options.schedule ?? setTimeout;
  const cancel = options.cancel ?? clearTimeout;
  const url = (path: string, since?: number) => {
    const query = new URLSearchParams();
    if (path === '/api/observe/snapshot')
      query.set('archived', observerSnapshotQuerySchema.parse({ archived: 'include' }).archived);
    if (options.token) query.set('token', options.token);
    if (since !== undefined) query.set('since', String(since));
    return `${path}?${query}`;
  };
  const fetchSnapshot =
    options.fetchSnapshot ??
    (async (path, signal) => {
      const response = await fetch(path, { signal });
      if (!response.ok) throw new Error('Snapshot unavailable');
      return response.json();
    });
  const retry = () => {
    if (stopped || timer !== undefined) return;
    source?.close();
    options.onStatus(loaded || attempts < 3 ? 'reconnecting' : 'offline');
    timer = schedule(
      () => {
        timer = undefined;
        void connect();
      },
      Math.min(1000 * 2 ** attempts++, 30000),
    );
  };
  const receive = (message: MessageEvent<string>) => {
    if (stopped) return;
    try {
      const parsed = eventSchema.safeParse(JSON.parse(message.data));
      if (!parsed.success) {
        options.onInvalid(++invalid);
        return;
      }
      if (parsed.data.seq <= seq) return;
      seq = parsed.data.seq;
      options.onEvent(parsed.data);
    } catch {
      options.onInvalid(++invalid);
    }
  };
  const connect = async () => {
    try {
      if (!loaded) {
        const snapshot = snapshotSchema.parse(await fetchSnapshot(url('/api/observe/snapshot'), abort.signal));
        if (stopped) return;
        seq = snapshot.lastEventSeq;
        options.onSnapshot(snapshot);
        loaded = true;
      }
      if (stopped) return;
      source = (options.createSource ?? ((path) => new EventSource(path)))(url('/api/observe/stream', seq));
      source.onopen = () => {
        attempts = 0;
        options.onStatus('live');
      };
      source.onerror = retry;
      for (const type of eventTypes) source.addEventListener(type, receive);
      source.onmessage = receive;
    } catch {
      if (!stopped) retry();
    }
  };
  options.onStatus('connecting');
  void connect();
  return () => {
    stopped = true;
    abort.abort();
    source?.close();
    if (timer !== undefined) cancel(timer);
  };
}
