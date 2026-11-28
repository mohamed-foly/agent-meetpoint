import { hostname } from 'node:os';
import {
  type Agent,
  agentSchema,
  bindingDiscoveryRequestSchema,
  bindingDiscoveryResponseSchema,
  claimAliasRequestSchema,
  deliveryRequestSchema,
  deliveryResponseSchema,
  inboxResponseSchema,
  isPushMessage,
  LIMITS,
  type Message,
  registerRequestSchema,
  registerResponseSchema,
  type SessionIdentity,
  sessionIdentitySchema,
  sessionIdSchema,
  type taskStatusSchema,
  wsClientFrameSchema,
  wsServerFrameSchema,
} from '@agent-meetpoint/protocol';
import { z } from 'zod';
import type { Config } from './config.ts';
import { channelMessageLine } from './format.ts';
import { HubClient, HubError } from './hub-client.ts';
import { clientKind, projectLabel } from './identity-label.ts';
import { isOpenCodeClient, OpenCodePusher } from './opencode-push.ts';
import { detectPushTarget, type PushTarget, postToSession } from './session-push.ts';
import { TokenStore } from './token-store.ts';

export type PoolSocket = Pick<WebSocket, 'readyState' | 'send' | 'close' | 'addEventListener'>;
export interface SessionDeps {
  config: Config;
  client?: HubClient;
  tokens?: Pick<TokenStore, 'get' | 'set'>;
  socketFactory?: (url: string) => PoolSocket;
  random?: () => number;
  warn?: (text: string) => void;
  notifyChannel?: (params: { content: string; meta: Record<string, string> }) => Promise<void>;
  pushEnv?: NodeJS.ProcessEnv;
  postToSession?: typeof postToSession;
  opencodePusher?: OpenCodePusher;
  now?: () => number;
  host?: string;
  cwd?: string;
  onInactive?: (reason: 'superseded' | 'reauthenticate' | 'client-lost') => void;
}
export class PoolSession {
  readonly config: Config;
  readonly client: HubClient;
  private readonly tokens: Pick<TokenStore, 'get' | 'set'>;
  private readonly socketFactory: (url: string) => PoolSocket;
  private readonly random: () => number;
  private readonly warn: (text: string) => void;
  private socket: PoolSocket | undefined;
  private reconnect: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private stopped = false;
  private joining: Promise<void> | undefined;
  private joinedAgent: Agent | undefined;
  private accepted = false;
  private readonly onInactive: SessionDeps['onInactive'];
  private readonly pushAbort = new AbortController();
  private readonly notifyChannel: SessionDeps['notifyChannel'];
  private readonly pushedSeqs = new Set<number>();
  private pendingMessages: Message[] = [];
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  private pushTarget: PushTarget | undefined;
  private claudeClient = false;
  private opencode: OpenCodePusher | undefined;
  private readonly injectedOpenCode: OpenCodePusher | undefined;
  private readonly postSession: typeof postToSession;
  private readonly taskStatuses = new Map<string, z.infer<typeof taskStatusSchema>>();
  private readonly knownAgents = new Map<string, Agent>();
  private identity: SessionIdentity;
  private sessionId: string | undefined;
  private codexClient = false;
  private bindingRequest: Promise<void> | undefined;
  private autoJoinTimer: ReturnType<typeof setTimeout> | undefined;
  private autoJoinAttempt = 0;
  private readonly cwd: string;
  private inferredKind: Agent['kind'] = 'other';
  private autoDisplayName: string | undefined;
  get kind(): Agent['kind'] {
    return this.config.kindExplicit ? this.config.kind : this.inferredKind;
  }
  get codex(): boolean {
    return this.codexClient;
  }
  get address(): string | undefined {
    return this.joinedAgent?.name ?? this.sessionId ?? this.config.name;
  }
  async inboxFooter(): Promise<string> {
    if (!this.joinedAgent || this.stopped) return '';
    try {
      const inbox = await this.client.request('/api/me/inbox?peek=true&limit=1', inboxResponseSchema);
      return inbox.newCount ? `inbox: ${inbox.newCount} new (latest #${inbox.newest?.seq ?? inbox.latestSeq})` : '';
    } catch {
      return '';
    }
  }
  constructor(deps: SessionDeps) {
    this.identity = sessionIdentitySchema.parse({
      client: 'mcp',
      pid: process.pid,
      startedAt: (deps.now ?? Date.now)(),
      host: deps.host ?? hostname(),
    });
    this.cwd = deps.cwd ?? process.cwd();
    this.onInactive = deps.onInactive;
    this.config = deps.config;
    this.codexClient = deps.config.kind === 'codex';
    this.client = deps.client ?? new HubClient(deps.config.url);
    this.warn =
      deps.warn ??
      ((text) => {
        process.stderr.write(`${text}\n`);
      });
    this.tokens = deps.tokens ?? new TokenStore(deps.config.home, this.warn);
    this.socketFactory = deps.socketFactory ?? ((url) => new WebSocket(url));
    this.random = deps.random ?? Math.random;
    this.notifyChannel = deps.notifyChannel;
    this.postSession = deps.postToSession ?? postToSession;
    this.injectedOpenCode = deps.opencodePusher;
  }
  setPushClient(env: NodeJS.ProcessEnv, clientInfo: { name: string; version: string } | undefined): void {
    this.inferredKind = clientKind(clientInfo?.name ?? '');
    this.autoDisplayName = this.config.autoLabel ? projectLabel(this.cwd, clientInfo?.name ?? '') : undefined;
    this.identity = sessionIdentitySchema.parse({
      ...this.identity,
      client: clientInfo?.name ?? 'mcp',
      ...(env.CODEX_THREAD_ID ? { threadId: env.CODEX_THREAD_ID } : {}),
    });
    this.claudeClient = clientInfo?.name === 'claude-code';
    this.codexClient ||= Boolean(clientInfo?.name.toLowerCase().includes('codex'));
    if (this.claudeClient || this.config.kind === 'claude') {
      // Claude exports the actual session id to its own MCP children. Socket suffixes
      // can be hashed on Windows, so they are deliberately not treated as session ids.
      const parsed = sessionIdSchema.safeParse(env.CLAUDE_CODE_SESSION_ID);
      if (parsed.success) {
        this.sessionId = parsed.data;
        this.identity = { ...this.identity, sessionId: parsed.data };
      } else this.warn('agent-meetpoint: Claude session id unavailable; falling back to AGENTS_POOL_NAME');
    }
    this.pushTarget = this.config.push ? detectPushTarget(env, clientInfo) : undefined;
    this.opencode =
      this.config.push && isOpenCodeClient(clientInfo)
        ? (this.injectedOpenCode ?? new OpenCodePusher({ config: this.config.opencode, env, cwd: process.cwd() }))
        : undefined;
    if (this.opencode?.session) this.identity = { ...this.identity, sessionId: this.opencode.session };
  }
  /** True when this client is OpenCode and push is enabled: call discoverOpenCode() before startAutoJoin(). */
  get opencodePush(): boolean {
    return Boolean(this.opencode);
  }
  /**
   * Learn the OpenCode session id so reconnects of the same session supersede each other. It goes only into
   * the connection identity, never into the agent address (OpenCode agents keep their configured name).
   */
  async discoverOpenCode(): Promise<void> {
    const id = await this.opencode?.discover(this.pushAbort.signal);
    if (id && !this.stopped) this.identity = { ...this.identity, sessionId: id };
  }
  /**
   * Join in the background as soon as an identity is known, so the session is reachable
   * (presence, pushes, wake) without the agent having to call a pool tool first.
   * Retries with backoff while the hub is unreachable; gives up quietly on non-retryable errors,
   * leaving the lazy join on the next tool call as the fallback.
   */
  startAutoJoin(): void {
    if (!this.config.autoJoin || this.stopped || this.joinedAgent || this.autoJoinTimer) return;
    if (this.codexClient ? !this.sessionId : !this.sessionId && !this.config.name) return;
    this.ensureJoined().then(
      () => {
        this.autoJoinAttempt = 0;
      },
      (error: unknown) => {
        if (this.stopped || this.joinedAgent) return;
        if (!(error instanceof HubError && error.code === 'UNAVAILABLE')) {
          this.warn(`agent-meetpoint: auto-join skipped (${error instanceof Error ? error.message : 'unknown error'})`);
          return;
        }
        const delay = Math.min(30_000, 1_000 * 2 ** this.autoJoinAttempt++);
        this.autoJoinTimer = setTimeout(() => {
          this.autoJoinTimer = undefined;
          this.startAutoJoin();
        }, delay);
        this.autoJoinTimer.unref?.();
      },
    );
  }
  async ensureJoined(): Promise<void> {
    await this.assertBound();
    if (this.joinedAgent) return;
    if (this.joining) return this.joining;
    if (!this.config.name && !this.sessionId) throw new HubError('VALIDATION', 'join first with pool_join name=<handle>');
    return this.join({
      name: this.sessionId ?? this.config.name ?? '',
      kind: this.kind,
      card: { description: this.config.description, version: '0.0.0', skills: [] },
    });
  }
  async assertBound(): Promise<void> {
    if (this.stopped) throw new HubError('CONFLICT', 'This MCP connection is closed; reconnect the client');
    if (this.codexClient && !this.sessionId) {
      if (!this.bindingRequest) {
        const work = this.client
          .request('/api/codex/binding-request', bindingDiscoveryResponseSchema, {
            method: 'POST',
            body: bindingDiscoveryRequestSchema.parse({}),
          })
          .then(() => {})
          .finally(() => {
            if (this.bindingRequest === work) this.bindingRequest = undefined;
          });
        this.bindingRequest = work;
      }
      await this.bindingRequest;
      if (!this.sessionId)
        throw new HubError('CONFLICT', 'Codex session not bound yet; binding requested, retry in a few seconds');
    }
  }
  async bind(sessionId: string): Promise<void> {
    const parsed = sessionIdSchema.parse(sessionId);
    if (this.sessionId && this.sessionId !== parsed)
      throw new HubError('CONFLICT', 'This MCP child is already bound to another session');
    this.sessionId = parsed;
    this.identity = { ...this.identity, threadId: parsed, sessionId: parsed };
    await this.ensureJoined();
  }
  async join(input: z.input<typeof registerRequestSchema>): Promise<void> {
    await this.assertBound();
    if (this.joining) return this.joining;
    const body = registerRequestSchema.parse({
      ...input,
      ...(this.autoDisplayName ? { autoDisplayName: this.autoDisplayName } : {}),
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
    });
    this.joining = this.register(body);
    try {
      await this.joining;
    } finally {
      this.joining = undefined;
    }
  }
  async claimAlias(alias: string, legacyToken?: string) {
    await this.ensureJoined();
    const token = legacyToken ?? (await this.tokens.get(this.config.url, alias));
    if (!token) throw new HubError('UNAUTHORIZED', 'Explicit claim requires legacyToken or a saved token for that alias');
    const agent = await this.client.request('/api/me/aliases/claim', agentSchema, {
      method: 'POST',
      body: claimAliasRequestSchema.parse({ alias, legacyToken: token }),
    });
    this.updateAgent(agent);
    return agent;
  }
  private async register(body: z.output<typeof registerRequestSchema>): Promise<void> {
    const key = body.sessionId ?? body.name;
    const stored = await this.tokens.get(this.config.url, key);
    let result: z.output<typeof registerResponseSchema>;
    try {
      result = await this.client.request('/api/agents/register', registerResponseSchema, {
        method: 'POST',
        body,
        ...(stored ? { token: stored } : {}),
      });
    } catch (error) {
      if (error instanceof HubError && error.code === 'NAME_TAKEN') {
        throw new HubError('NAME_TAKEN', `@${body.name} is taken; pick another name`);
      }
      throw error;
    }
    await this.tokens.set(this.config.url, key, result.token);
    this.client.token = result.token;
    this.updateAgent(result.agent);
    if (this.stopped) return;
    try {
      for (const agent of await this.client.request('/api/agents', z.array(agentSchema))) this.knownAgents.set(agent.name, agent);
    } catch {
      /* Labels are optional; short session IDs remain usable. */
    }
    this.closeSocket();
    this.attempt = 0;
    this.connectSocket();
  }
  private connectSocket(): void {
    if (this.stopped || !this.client.token) return;
    const url = new URL('/ws', this.config.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', this.client.token);
    try {
      const socket = this.socketFactory(url.href);
      this.socket = socket;
      this.accepted = false;
      let identified = false;
      const opened = () => {
        if (this.socket === socket) {
          if (identified || this.stopped) return;
          identified = true;
          this.attempt = 0;
          socket.send(JSON.stringify(wsClientFrameSchema.parse({ type: 'session', session: this.identity })));
        }
      };
      socket.addEventListener('open', opened);
      socket.addEventListener('message', (event) => {
        if (this.stopped || this.socket !== socket || !('data' in event) || typeof event.data !== 'string') return;
        try {
          const frame = wsServerFrameSchema.safeParse(JSON.parse(event.data));
          if (!frame.success) {
            this.warn('agent-meetpoint: invalid WebSocket frame');
            return;
          }
          if (frame.data.type === 'superseded' || frame.data.type === 'reauthenticate') {
            this.deactivate(frame.data.type);
            return;
          }
          if (frame.data.type === 'identity' || frame.data.type === 'session.accepted') {
            this.updateAgent(frame.data.agent);
            if (frame.data.type === 'session.accepted') this.accepted = true;
            return;
          }
          if (
            frame.data.type === 'event' &&
            frame.data.event.type === 'agent.connections' &&
            frame.data.event.payload.agent === this.joinedAgent?.name &&
            frame.data.event.payload.connections.length > 1
          )
            this.warn(`agent-meetpoint: multiple live sessions share @${this.joinedAgent?.name} and its inbox`);
          if (
            frame.data.type === 'event' &&
            frame.data.event.type === 'agent.joined' &&
            frame.data.event.payload.id === this.joinedAgent?.id
          )
            this.updateAgent(frame.data.event.payload);
          if (frame.data.type === 'event' && frame.data.event.type === 'message.created')
            this.queuePush(frame.data.event.payload);
          if (frame.data.type === 'event' && frame.data.event.type === 'agent.joined')
            this.knownAgents.set(frame.data.event.payload.name, frame.data.event.payload);
          if (
            this.config.push &&
            (this.claudeClient || this.opencode) &&
            frame.data.type === 'event' &&
            frame.data.event.type === 'task.status'
          ) {
            this.taskStatuses.set(frame.data.event.payload.taskId, frame.data.event.payload.status);
          }
        } catch {
          this.warn('agent-meetpoint: invalid WebSocket frame');
        }
      });
      const disconnected = (event: Event) => {
        if (this.socket !== socket) return;
        if ('code' in event && event.code === 4001) {
          this.deactivate('superseded');
          return;
        }
        if ('code' in event && event.code === 4003) {
          this.deactivate('reauthenticate');
          return;
        }
        this.socket = undefined;
        this.accepted = false;
        try {
          socket.close();
        } catch {
          /* Already disconnected. */
        }
        this.scheduleReconnect();
      };
      socket.addEventListener('close', disconnected);
      socket.addEventListener('error', disconnected);
      if (socket.readyState === 1) opened();
    } catch {
      this.scheduleReconnect();
    }
  }
  private queuePush(message: Message): void {
    // Delivery receipts leave read cursors untouched; failed pushes remain available.
    if (
      !this.config.push ||
      !this.accepted ||
      !(this.claudeClient || this.opencode) ||
      (!this.opencode && !this.pushTarget && !this.notifyChannel) ||
      !this.joinedAgent ||
      !isPushMessage(message, this.joinedAgent) ||
      this.pushedSeqs.has(message.seq)
    )
      return;
    this.pushedSeqs.add(message.seq);
    this.pendingMessages.push(message);
    if (this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = undefined;
      const messages = this.pendingMessages.filter((message) => this.joinedAgent && isPushMessage(message, this.joinedAgent));
      this.pendingMessages = [];
      if (this.stopped || !messages.length) return;
      const values = (select: (message: Message) => string | null) =>
        [...new Set(messages.map(select).filter((value) => value !== null))].join(',');
      const meta: Record<string, string> = {
        from: values((m) => m.from),
        channel: values((m) => (m.channel.startsWith('dm:') ? 'DM' : m.channel)),
        seq: values((m) => String(m.seq)),
      };
      const taskIds = values((m) => m.taskId);
      if (taskIds) meta.task_id = taskIds;
      const content = messages
        .map((message) =>
          channelMessageLine(message, message.taskId ? this.taskStatuses.get(message.taskId) : undefined, [
            ...this.knownAgents.values(),
          ]),
        )
        .join('\n');
      this.taskStatuses.clear();
      void this.pushMessages({ content, meta }, messages);
    }, 300);
    this.pushTimer.unref();
  }
  private async pushMessages(params: { content: string; meta: Record<string, string> }, messages: Message[]): Promise<void> {
    if (this.stopped || this.pushAbort.signal.aborted) return;
    try {
      if (this.opencode) {
        const text = `[agents-pool] ${params.content}
Reply with pool_send or pool_task.`;
        if (!(await this.opencode.push(text, this.pushAbort.signal))) {
          if (!this.stopped) this.warn('agent-meetpoint: OpenCode push failed; messages remain in pool_inbox');
          return;
        }
      } else if (this.pushTarget) {
        const text = `[agents-pool] ${params.content}\nReply with pool_send or pool_task.`;
        if (!(await this.postSession(this.pushTarget, text, undefined, this.pushAbort.signal))) {
          if (!this.stopped) this.warn('agent-meetpoint: session push failed; messages remain in pool_inbox');
          return;
        }
      } else {
        await this.notifyChannel?.(params);
      }
      for (let offset = 0; offset < messages.length; offset += LIMITS.pageSize)
        await this.client.request('/api/me/delivered', deliveryResponseSchema, {
          method: 'POST',
          body: deliveryRequestSchema.parse({
            seqs: messages.slice(offset, offset + LIMITS.pageSize).map((message) => message.seq),
          }),
        });
    } catch {
      this.warn('agent-meetpoint: push failed; messages remain in pool_inbox');
    }
  }
  private scheduleReconnect(): void {
    if (this.stopped || this.reconnect) return;
    const delay = Math.min(30000, 1000 * 2 ** Math.min(this.attempt++, 5) + this.random() * 250);
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      this.connectSocket();
    }, delay);
    this.reconnect.unref();
  }
  private updateAgent(agent: Agent): void {
    const changed = this.joinedAgent && this.joinedAgent.name !== agent.name;
    this.joinedAgent = agent;
    if (changed && this.client.token)
      void this.tokens
        .set(this.config.url, agent.name, this.client.token)
        .catch(() => this.warn('agent-meetpoint: could not save refreshed canonical token'));
  }
  private deactivate(reason: 'superseded' | 'reauthenticate'): void {
    if (this.stopped) return;
    this.warn(`agent-meetpoint: ${reason}; this MCP connection is stopping`);
    this.shutdown();
    this.onInactive?.(reason);
  }
  async activity(text: string): Promise<void> {
    const frame = wsClientFrameSchema.parse({ type: 'activity', text });
    if (this.socket?.readyState === 1) {
      try {
        this.socket.send(JSON.stringify(frame));
        return;
      } catch {
        /* Use REST if the connection just closed. */
      }
    }
    await this.client.request('/api/me/activity', agentSchema, { method: 'PUT', body: { text } });
  }
  private closeSocket(): void {
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = undefined;
    const socket = this.socket;
    this.socket = undefined;
    try {
      socket?.close();
    } catch {
      /* Shutdown remains idempotent. */
    }
  }
  shutdown(): void {
    this.stopped = true;
    this.accepted = false;
    this.pushAbort.abort();
    if (this.pushTimer) clearTimeout(this.pushTimer);
    this.pushTimer = undefined;
    if (this.autoJoinTimer) clearTimeout(this.autoJoinTimer);
    this.autoJoinTimer = undefined;
    this.pendingMessages = [];
    this.taskStatuses.clear();
    this.pushTarget = undefined;
    this.opencode = undefined;
    this.closeSocket();
  }
}
