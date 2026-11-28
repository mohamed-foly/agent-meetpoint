import { setTimeout as delay } from 'node:timers/promises';
import {
  codexMcpListSchema,
  codexThreadClosedSchema,
  codexThreadNameSchema,
  codexThreadStartedSchema,
  codexToolResultSchema,
  type PoolEvent,
  type Snapshot,
} from '@agent-meetpoint/protocol';
import { Bridge } from './bridge.ts';
import type { Codex, Rpc } from './codex.ts';

export interface SharedHub {
  profile(sessionId: string, displayName: string): Promise<void>;
  connected(sessionId: string, connected: boolean): Promise<void>;
  delivered?(sessionId: string, seqs: number[]): Promise<void>;
}

// One queue per session, one RPC connection and one observer for the whole listener.
export class SharedBridge {
  private routes = new Map<string, Bridge>();
  private registered = new Set<string>();
  private discoveryAgain = false;
  private now: () => number;
  private bound = new Set<string>();
  private discovering: Promise<number> | undefined;
  private connection = new AbortController();
  private binding = new Map<string, Promise<void>>();
  private names = new Map<string, string>();
  private closed = new Set<string>();
  private state: Snapshot = { agents: [], channels: [], tasks: [], messages: [], events: [], lastEventSeq: 0 };
  private rpc: Rpc | undefined;
  private codex: Codex | undefined;
  private hub: SharedHub;
  private log: (text: string) => void;
  private dryRun: boolean;
  private epoch = 0;

  constructor(hub: SharedHub, log: (text: string) => void, dryRun = false, now: () => number = () => Date.now()) {
    this.hub = hub;
    this.log = log;
    this.dryRun = dryRun;
    this.now = now;
  }

  snapshot(snapshot: Snapshot): void {
    this.state = snapshot;
    for (const route of this.routes.values()) route.snapshot(snapshot);
    if (snapshot.events.some((event) => event.type === 'codex.bindingRequested')) this.requestDiscovery();
  }

  event(event: PoolEvent): void {
    if (event.seq <= this.state.lastEventSeq) return;
    if (event.type === 'agent.joined') {
      this.state.agents = [...this.state.agents.filter((a) => a.name !== event.payload.name), event.payload];
    } else if (event.type === 'agent.presence') {
      this.state.agents = this.state.agents.map((a) =>
        a.name === event.payload.agent ? { ...a, presence: event.payload.presence } : a,
      );
    } else if (event.type === 'channel.created') {
      this.state.channels = [...this.state.channels.filter((c) => c.name !== event.payload.name), event.payload];
    } else if (event.type === 'channel.member') {
      const { channel, agent, change } = event.payload;
      this.state.channels = this.state.channels.map((c) =>
        c.name !== channel
          ? c
          : {
              ...c,
              members:
                change === 'left'
                  ? c.members.filter((m) => m.agent !== agent)
                  : c.members.some((m) => m.agent === agent)
                    ? c.members
                    : [...c.members, { agent, role: 'member' }],
            },
      );
    }
    if (event.type === 'codex.bindingRequested') {
      this.requestDiscovery();
    }
    if (event.type === 'agent.rename' && this.routes.has(event.payload.agent)) {
      const rpc = this.rpc;
      const { agent, displayName } = event.payload;
      if (rpc)
        void rpc
          .request('thread/name/set', { threadId: agent, name: displayName })
          .then(() => this.hub.profile(agent, displayName))
          .catch((error: unknown) => this.error(error));
    }
    for (const route of this.routes.values()) route.event(event);
    this.state.lastEventSeq = event.seq;
  }

  attach(rpc: Rpc, codex: Codex): void {
    this.connection.abort();
    this.connection = new AbortController();
    this.rpc = rpc;
    this.codex = codex;
    const epoch = ++this.epoch;
    codex.onThreadNotification = (method, params) => {
      if (this.epoch !== epoch) return;
      void this.notification(method, params).catch((error: unknown) => this.error(error));
    };
  }

  private requestDiscovery(): void {
    if (this.discovering) {
      this.discoveryAgain = true;
      return;
    }
    void this.discover().catch((error: unknown) => this.error(error));
  }

  // Event-triggered discovery only: concurrent fallback requests share one scan.
  async discover(): Promise<number> {
    if (this.discovering) return this.discovering;
    const rpc = this.rpc;
    const codex = this.codex;
    const epoch = this.epoch;
    if (!rpc || !codex) return 0;
    const work = (async () => {
      const ids = await codex.loaded();
      if (this.epoch !== epoch) return ids.length;
      await Promise.allSettled(
        ids
          .filter((id) => !this.bound.has(id))
          .map((threadId) => {
            this.closed.delete(threadId);
            return this.bind(threadId);
          }),
      );
      // Each failed bind logs its thread and reason; other threads still bind.
      return ids.length;
    })().finally(() => {
      if (this.discovering === work) {
        this.discovering = undefined;
        if (this.discoveryAgain && this.epoch === epoch) {
          this.discoveryAgain = false;
          this.requestDiscovery();
        }
      }
    });
    this.discovering = work;
    return work;
  }

  private async waitForMcp(threadId: string, rpc: Rpc, signal: AbortSignal): Promise<boolean> {
    const deadline = this.now() + 30_000;
    let backoff = 250;
    let lastError = 'agents-pool MCP is not connected';
    while (!signal.aborted && !this.closed.has(threadId) && this.now() < deadline) {
      try {
        let cursor: string | undefined;
        const cursors = new Set<string>();
        do {
          const remaining = deadline - this.now();
          if (signal.aborted || remaining <= 0) break;
          const page = codexMcpListSchema.parse(
            await rpc.request(
              'mcpServerStatus/list',
              {
                threadId,
                serverName: 'agents-pool',
                limit: 100,
                ...(cursor ? { cursor } : {}),
              },
              Math.min(15_000, remaining),
            ),
          );
          if (page.data.some((s) => s.name === 'agents-pool' && s.runtimeStatus === 'connected')) return !signal.aborted;
          cursor = page.nextCursor ?? undefined;
          if (cursor && cursors.has(cursor)) throw new Error('Repeated MCP pagination cursor');
          if (cursor) cursors.add(cursor);
        } while (cursor);
      } catch (error) {
        lastError = error instanceof Error ? error.message : 'MCP status request failed';
      }
      const remaining = deadline - this.now();
      if (signal.aborted || remaining <= 0) break;
      await delay(Math.min(backoff, remaining), undefined, { signal }).catch(() => {});
      backoff = Math.min(backoff * 2, 4000);
    }
    if (signal.aborted || this.closed.has(threadId)) return false;
    throw new Error(`agents-pool MCP was not ready within 30s (${lastError})`);
  }

  async notification(method: string, params: unknown): Promise<void> {
    if (method === 'thread/started') {
      const { thread } = codexThreadStartedSchema.parse(params);
      this.closed.delete(thread.id);
      if (thread.name) this.names.set(thread.id, thread.name);
      await this.bind(thread.id);
    } else if (method === 'thread/name/updated') {
      const { threadId, threadName } = codexThreadNameSchema.parse(params);
      this.closed.delete(threadId);
      if (!this.bound.has(threadId)) {
        this.names.set(threadId, threadName ?? threadId);
        await this.bind(threadId);
      } else await this.rename(threadId, threadName ?? threadId);
    } else if (method === 'thread/closed') {
      const { threadId } = codexThreadClosedSchema.parse(params);
      this.closed.add(threadId);
      this.bound.delete(threadId);
      this.routes.get(threadId)?.stop();
      this.routes.delete(threadId);
      if (this.registered.delete(threadId)) await this.hub.connected(threadId, false);
    }
  }

  private async rename(threadId: string, displayName: string): Promise<void> {
    this.names.set(threadId, displayName);
    if (this.routes.has(threadId)) {
      await this.binding.get(threadId);
      if (!this.closed.has(threadId) && this.rpc) await this.hub.profile(threadId, this.names.get(threadId) ?? displayName);
    }
  }

  private bind(threadId: string): Promise<void> {
    const pending = this.binding.get(threadId);
    if (pending) return pending;
    const work = this.bindThread(threadId).finally(() => {
      if (this.binding.get(threadId) === work) this.binding.delete(threadId);
    });
    this.binding.set(threadId, work);
    return work;
  }

  private async bindThread(threadId: string): Promise<void> {
    const rpc = this.rpc;
    const codex = this.codex;
    const epoch = this.epoch;
    const signal = this.connection.signal;
    if (!rpc || !codex) return;
    let route = this.routes.get(threadId);
    if (!route) {
      route = new Bridge(threadId, this.log);
      route.snapshot(this.state);
      this.routes.set(threadId, route);
    }
    route.setDelivery(undefined);
    try {
      if (!(await this.waitForMcp(threadId, rpc, signal)) || this.epoch !== epoch || this.closed.has(threadId)) return;
      const result = codexToolResultSchema.parse(
        await rpc.request('mcpServer/tool/call', {
          threadId,
          server: 'agents-pool',
          tool: 'pool_bind',
          arguments: { sessionId: threadId },
        }),
      );
      if (result.isError)
        throw new Error(`pool_bind failed for ${threadId}: ${result.content.map((c) => c.text ?? '').join(' ')}`);
      this.registered.add(threadId);
      if (this.epoch !== epoch || this.closed.has(threadId)) {
        await this.hub.connected(threadId, false);
        return;
      }
      const name = this.names.get(threadId) ?? (await codex.read(threadId)) ?? threadId;
      if (this.epoch !== epoch || this.closed.has(threadId)) return;
      await this.hub.profile(threadId, name);
      if (this.epoch !== epoch || this.closed.has(threadId)) return;
      await this.hub.connected(threadId, true);
      if (this.epoch !== epoch || this.closed.has(threadId)) {
        await this.hub.connected(threadId, false);
        return;
      }
      this.bound.add(threadId);
      const delivered = this.hub.delivered;
      route.setDelivery(
        (text, _seqs) => codex.deliver(threadId, text, this.dryRun, this.log),
        !this.dryRun && delivered ? (seqs) => delivered(threadId, seqs) : undefined,
      );
      this.log(`Bound Codex session ${threadId}`);
    } catch (error) {
      route.setDelivery(undefined);
      this.bound.delete(threadId);
      this.log(`Bind failed for ${threadId}: ${error instanceof Error ? error.message : 'unknown error'}`);
      throw error;
    }
  }

  async disconnect(): Promise<void> {
    this.connection.abort();
    this.discovering = undefined;
    this.discoveryAgain = false;
    this.bound.clear();
    this.names.clear();
    ++this.epoch;
    this.rpc = undefined;
    this.codex = undefined;
    this.binding.clear();
    for (const route of this.routes.values()) route.setDelivery(undefined);
    await Promise.all(
      [...this.registered].map((id) => this.hub.connected(id, false).catch((error: unknown) => this.error(error))),
    );
    this.registered.clear();
  }

  stop(): void {
    this.connection.abort();
    for (const route of this.routes.values()) route.stop();
    this.routes.clear();
  }

  private error(error: unknown): void {
    this.log(error instanceof Error ? error.message : 'Shared bridge failed');
  }
}
