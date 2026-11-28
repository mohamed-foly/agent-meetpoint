import { createHash } from 'node:crypto';
import { codexAppServerUrlSchema, codexRateLimitsSchema, type Quota, quotaSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';

const frameSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const loadedSchema = z.object({ data: z.array(z.string()), nextCursor: z.string().nullish() });
const turnSchema = z.object({ id: z.string(), status: z.enum(['inProgress', 'completed', 'interrupted', 'failed']) });
const threadSchema = z.object({ thread: z.object({ id: z.string(), turns: z.array(turnSchema) }) });
const turnEventSchema = z.object({ threadId: z.string(), turn: turnSchema });
const remoteControlSchema = z.object({ status: z.string() });

export const codexUrlSchema = codexAppServerUrlSchema;

export function accountQuota(value: unknown, readAt = Date.now()): Quota {
  const parsed = codexRateLimitsSchema.parse(value);
  const { primary, secondary } = parsed.rateLimits;
  // Hash even opaque upstream IDs, so accidental personal data is never forwarded.
  const accountId =
    parsed.accountId === undefined
      ? undefined
      : `sha256:${createHash('sha256').update('agents-pool:codex-account\0').update(parsed.accountId).digest('hex')}`;
  return quotaSchema.parse({
    primaryPct: primary?.usedPercent ?? null,
    secondaryPct: secondary?.usedPercent ?? null,
    resetsAt: primary?.resetsAt == null ? null : primary.resetsAt * 1000,
    secondaryResetsAt: secondary?.resetsAt == null ? null : secondary.resetsAt * 1000,
    readAt,
    ...(accountId ? { accountId } : {}),
  });
}

export interface Wire {
  send(text: string): void;
  close(): void;
  listen(onLine: (line: string) => void, onClose: () => void): void;
}

export function webSocketWire(url: string): Wire {
  const socket = new WebSocket(codexUrlSchema.parse(url));
  const queued: string[] = [];
  return {
    send: (text) => {
      if (socket.readyState === WebSocket.CONNECTING) queued.push(text);
      else if (socket.readyState === WebSocket.OPEN) socket.send(text);
      else throw new Error('Codex WebSocket disconnected');
    },
    close: () => {
      queued.length = 0;
      socket.close();
    },
    listen(onLine, onClose) {
      socket.addEventListener('open', () => {
        for (const text of queued.splice(0)) socket.send(text);
      });
      socket.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') {
          onClose();
          return;
        }
        onLine(event.data);
      });
      socket.addEventListener('error', onClose);
      socket.addEventListener('close', onClose);
    },
  };
}

export class Rpc {
  private nextId = 0;
  private pending = new Map<
    number | string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  private closed = false;
  private privacy: 'unknown' | 'disabled' | 'blocked' = 'unknown';
  private closeError = new Error('Codex disconnected or request timed out');
  private privacyWaiter:
    | { resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
    | undefined;
  private wire: Wire;
  onNotification: (method: string, params: unknown) => void = () => {};
  onClose: () => void = () => {};
  onPrivacyViolation: (error: Error) => void = () => {};

  constructor(wire: Wire) {
    this.wire = wire;
    wire.listen(
      (line) => {
        try {
          this.receive(JSON.parse(line));
        } catch {
          this.close();
        }
      },
      () => this.close(),
    );
  }

  private receive(value: unknown) {
    const frame = frameSchema.parse(value);
    if (frame.id !== undefined && frame.method) {
      // The bridge never answers approval/tool requests for the interactive owner.
      this.wire.send(
        JSON.stringify({
          jsonrpc: '2.0',
          id: frame.id,
          error: { code: -32601, message: 'Bridge does not handle server requests' },
        }),
      );
    } else if (frame.id !== undefined) {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(frame.id);
      if (frame.error) pending.reject(new Error(`Codex RPC ${frame.error.code}: ${frame.error.message}`));
      else pending.resolve(frame.result);
    } else if (frame.method === 'remoteControl/status/changed') {
      const status = remoteControlSchema.safeParse(frame.params);
      if (!status.success || status.data.status !== 'disabled') {
        const reported = status.success ? status.data.status.slice(0, 100) : 'invalid or missing status';
        this.refuseRemoteControl(`reported ${reported}`);
      } else if (this.privacy !== 'blocked') {
        this.privacy = 'disabled';
        if (this.privacyWaiter) {
          clearTimeout(this.privacyWaiter.timer);
          this.privacyWaiter.resolve();
          this.privacyWaiter = undefined;
        }
      }
    } else if (frame.method) this.onNotification(frame.method, frame.params);
  }

  private refuseRemoteControl(reason: string) {
    if (this.privacy === 'blocked') return;
    this.privacy = 'blocked';
    this.closeError = new Error(
      `Refusing Codex bridge: remote control must be disabled (${reason}); owner privacy rule forbids a remote-control relay`,
    );
    this.close();
    this.onPrivacyViolation(this.closeError);
  }

  request(method: string, params: unknown, timeoutMs = 15_000): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closeError);
    if (method.startsWith('turn/') && this.privacy !== 'disabled') {
      return Promise.reject(new Error('Waiting for Codex remoteControl/status/changed: disabled before injecting'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.wire.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
      } catch {
        this.close();
      }
    });
  }

  async initialize() {
    await this.request('initialize', {
      clientInfo: { name: 'agent-meetpoint-codex-bridge', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    if (this.closed) throw this.closeError;
    this.wire.send(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }));
    if (this.closed) throw this.closeError;
    if (this.privacy === 'disabled') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => this.refuseRemoteControl('disabled status was not confirmed within 15s'), 15_000);
      this.privacyWaiter = { resolve, reject, timer };
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.wire.close();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(this.closeError);
    }
    this.pending.clear();
    if (this.privacyWaiter) {
      clearTimeout(this.privacyWaiter.timer);
      this.privacyWaiter.reject(this.closeError);
      this.privacyWaiter = undefined;
    }
    this.onClose();
  }
}

export class Codex {
  private rpc: Rpc;
  private active = new Map<string, string>();
  private revisions = new Map<string, number>();
  onQuota: (quota: Quota) => void = () => {};
  onThreadNotification: (method: string, params: unknown) => void = () => {};
  private quotaRevision = 0;
  private quotaAccountId: string | undefined;
  private now: () => number;

  constructor(rpc: Rpc, now: () => number = Date.now) {
    this.rpc = rpc;
    this.now = now;
    rpc.onNotification = (method, params) => {
      if (method === 'account/rateLimits/updated') {
        const parsed = codexRateLimitsSchema.safeParse(params);
        if (parsed.success) {
          this.quotaRevision++;
          this.publishQuota(parsed.data);
        }
        return;
      }
      if (method === 'account/updated') {
        this.quotaAccountId = undefined;
        this.quotaRevision++;
      }
      this.onThreadNotification(method, params);
      if (method !== 'turn/started' && method !== 'turn/completed') return;
      const parsed = turnEventSchema.safeParse(params);
      if (!parsed.success) return;
      const { threadId, turn } = parsed.data;
      this.revisions.set(threadId, (this.revisions.get(threadId) ?? 0) + 1);
      if (method === 'turn/started') this.active.set(threadId, turn.id);
      else if (this.active.get(threadId) === turn.id) this.active.delete(threadId);
    };
  }

  private publishQuota(value: unknown): void {
    const quota = accountQuota(value, this.now());
    this.quotaAccountId = quota.accountId ?? this.quotaAccountId;
    this.onQuota(this.quotaAccountId ? { ...quota, accountId: this.quotaAccountId } : quota);
  }

  async readQuota() {
    const revision = this.quotaRevision;
    const response = codexRateLimitsSchema.parse(await this.rpc.request('account/rateLimits/read', {}));
    if (revision === this.quotaRevision) this.publishQuota(response);
  }

  async loaded(): Promise<string[]> {
    const ids = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = loadedSchema.parse(
        await this.rpc.request('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      for (const id of page.data) ids.add(id);
      cursor = page.nextCursor ?? undefined;
      if (cursor && cursors.has(cursor)) throw new Error('Codex returned a repeated pagination cursor');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return [...ids];
  }

  async read(threadId: string): Promise<string | null> {
    const revision = this.revisions.get(threadId);
    const result = threadSchema
      .extend({ thread: threadSchema.shape.thread.extend({ name: z.string().nullish() }) })
      .parse(await this.rpc.request('thread/read', { threadId, includeTurns: true }));
    if (revision === this.revisions.get(threadId)) {
      const active = result.thread.turns.findLast((turn) => turn.status === 'inProgress');
      if (active) this.active.set(threadId, active.id);
      else this.active.delete(threadId);
    }
    return result.thread.name ?? null;
  }

  async select(binding: string): Promise<string | undefined> {
    if (binding !== 'auto') return binding;
    const ids = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = loadedSchema.parse(
        await this.rpc.request('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) }),
      );
      for (const id of page.data) ids.add(id);
      if (ids.size > 1) return undefined;
      if (page.nextCursor && page.nextCursor === cursor) throw new Error('Codex returned a repeated pagination cursor');
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return ids.size === 1 ? ids.values().next().value : undefined;
  }

  async bind(threadId: string) {
    const revision = this.revisions.get(threadId);
    const result = threadSchema.parse(await this.rpc.request('thread/resume', { threadId }));
    if (revision === this.revisions.get(threadId)) {
      const active = result.thread.turns.findLast((turn) => turn.status === 'inProgress');
      if (active) this.active.set(threadId, active.id);
      else this.active.delete(threadId);
    }
  }

  async deliver(threadId: string, text: string, dryRun: boolean, log: (text: string) => void) {
    const active = this.active.get(threadId);
    const method = active ? 'turn/steer' : 'turn/start';
    if (dryRun) {
      log(`dry-run ${method} ${threadId}: ${text}`);
      return;
    }
    const revision = this.revisions.get(threadId);
    let response: unknown;
    try {
      response = await this.rpc.request(method, {
        threadId,
        ...(active ? { expectedTurnId: active } : {}),
        input: [{ type: 'text', text }],
      });
    } catch (error) {
      // Reconcile a TUI turn finishing between notification and steer. Retry is
      // scheduled by the queue, rather than blindly starting a duplicate turn.
      const readRevision = this.revisions.get(threadId);
      const state = threadSchema.parse(await this.rpc.request('thread/read', { threadId, includeTurns: true }));
      if (readRevision === this.revisions.get(threadId)) {
        const current = state.thread.turns.findLast((turn) => turn.status === 'inProgress');
        if (current) this.active.set(threadId, current.id);
        else this.active.delete(threadId);
      }
      throw error;
    }
    if (method === 'turn/start') {
      const { turn } = z.object({ turn: turnSchema }).parse(response);
      if (revision === this.revisions.get(threadId) && turn.status === 'inProgress') this.active.set(threadId, turn.id);
    } else z.object({ turnId: z.string() }).parse(response);
  }
}
