// The Agent Meetpoint contract. Names follow A2A v1.0 (a2a-protocol.org) where a concept exists there;
// pool-only fields are marked. Hub, MCP and web import ONLY from here: change the contract here first.
import { z } from 'zod';

export const PROTOCOL_VERSION = '0.1.0';
export const DEFAULT_PORT = 4800;
export const LIMITS = {
  messageBytes: 64 * 1024,
  pageSize: 200,
  inboxMax: 100,
  waitMaxSeconds: 50,
  activityChars: 200,
  sendsPerWindow: 60,
  windowSeconds: 10,
  previewChars: 1500,
  pushChars: 12000,
} as const;

// ---------- identity ----------
export const aliasSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,39}$/, 'lowercase alias, 2-40 chars');
export const sessionIdSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/, 'session id, 1-200 chars');
export const agentNameSchema = sessionIdSchema; // canonical session address; legacy export
export const displayNameSchema = z.string().trim().min(1).max(200);
export const aliasRequestSchema = z.strictObject({ action: z.enum(['add', 'remove', 'list']), alias: aliasSchema.optional() });
export const claimAliasRequestSchema = z.strictObject({ alias: aliasSchema, legacyToken: z.string().min(32) });
export const poolAliasRequestSchema = aliasRequestSchema.extend({
  action: z.enum(['add', 'remove', 'list', 'claim']),
  legacyToken: z.string().min(32).optional(),
});
export const bindingDiscoveryRequestSchema = z.strictObject({});
export const bindingDiscoveryResponseSchema = z.strictObject({ requested: z.literal(true) });
export const bindRequestSchema = z.strictObject({ sessionId: sessionIdSchema });
export const profileRequestSchema = z.strictObject({ displayName: displayNameSchema });
export const connectionRequestSchema = z.strictObject({ connected: z.boolean() });
export const portsSchema = z.object({
  HUB_PORT: z.coerce.number().int().min(1).max(65535).default(4800),
  WEB_PORT: z.coerce.number().int().min(1).max(65535).default(5180),
  CODEX_PORT: z.coerce.number().int().min(1).max(65535).default(4810),
});
export const channelNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{1,39}$/, 'lowercase name, 2-40 chars');
export const agentKindSchema = z.enum(['claude', 'codex', 'human', 'script', 'other']);
export type AgentKind = z.infer<typeof agentKindSchema>;

/** A2A AgentSkill (subset). */
export const agentSkillSchema = z.strictObject({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  tags: z.array(z.string().max(40)).max(20).optional(),
});
/** A2A AgentCard (subset that a pool agent provides; the hub fills interfaces/capabilities when serving it). */
export const agentCardSchema = z.strictObject({
  description: z.string().max(1000).default(''),
  version: z.string().max(40).default('0.0.0'),
  skills: z.array(agentSkillSchema).max(50).default([]),
});
export type AgentCard = z.infer<typeof agentCardSchema>;

export const presenceSchema = z.enum(['online', 'offline']);
export const quotaSchema = z.strictObject({
  primaryPct: z.number().min(0).max(100).nullable(),
  secondaryPct: z.number().min(0).max(100).nullable(),
  resetsAt: z.number().int().nonnegative().nullable(),
  accountId: z.string().min(1).max(200).optional(),
  secondaryResetsAt: z.number().int().nonnegative().nullable().optional(),
  readAt: z.number().int().nonnegative().optional(),
  stale: z.boolean().optional(),
});
export type Quota = z.infer<typeof quotaSchema>;
const codexQuotaWindowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  resetsAt: z.number().int().nonnegative().nullish(),
});
export const codexRateLimitsSchema = z.object({
  accountId: z.string().min(1).max(200).optional(),
  rateLimits: z.object({
    primary: codexQuotaWindowSchema.nullish(),
    secondary: codexQuotaWindowSchema.nullish(),
  }),
});
export const sessionIdentitySchema = z.strictObject({
  client: z.string().min(1).max(100),
  pid: z.number().int().positive(),
  startedAt: z.number().int().nonnegative(),
  threadId: z.string().min(1).max(200).optional(),
  host: z.string().min(1).max(255).optional(),
  sessionId: sessionIdSchema.optional(),
});
export type SessionIdentity = z.infer<typeof sessionIdentitySchema>;
export const mcpClientWatchdogConfigSchema = z.object({
  MCP_CLIENT_HEARTBEAT_MS: z.coerce.number().int().min(100).default(30_000),
  MCP_CLIENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
});
export const codexAppServerUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return (
    url.protocol === 'ws:' &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash
  );
}, 'Codex must use a plain loopback WebSocket URL');
export const wakeTargetSchema = z.discriminatedUnion('client', [
  z.strictObject({ client: z.literal('codex'), threadId: z.string().min(1).max(200), url: codexAppServerUrlSchema }),
  z.strictObject({ client: z.literal('claude'), sessionId: z.string().regex(/^[a-zA-Z0-9_-]{1,200}$/) }),
]);
export type WakeTarget = z.infer<typeof wakeTargetSchema>;
export const wakeRequestSchema = z.strictObject({ enabled: z.boolean(), target: wakeTargetSchema.nullable() });
export const messageSeqParamsSchema = z.strictObject({ seq: z.coerce.number().int().positive() });
export const agentSchema = z.strictObject({
  id: z.string(),
  name: agentNameSchema,
  displayName: displayNameSchema.optional(),
  displayNameSource: z.enum(['auto', 'manual', 'thread']).optional(),
  aliases: z.array(aliasSchema).optional(),
  kind: agentKindSchema,
  card: agentCardSchema,
  presence: presenceSchema, // pool, in-memory
  activity: z.string().max(LIMITS.activityChars).nullable(), // pool, in-memory
  activityAt: z.number().int().nullable(),
  activitySource: z.enum(['manual', 'message', 'task', 'heartbeat']).optional(),
  createdAt: z.number().int(),
  lastSeenAt: z.number().int().nullable(),
  archivedAt: z.number().int().nonnegative().nullable().optional(),
  restoredAt: z.number().int().nonnegative().optional(),
  reserved: z.boolean().optional(),
  quota: quotaSchema.nullable().optional(),
  connections: z.array(sessionIdentitySchema).optional(),
  wake: wakeRequestSchema.optional(),
});
export type Agent = z.infer<typeof agentSchema>;
export const agentRetentionConfigSchema = z.object({ AGENTS_POOL_RETENTION_DAYS: z.coerce.number().int().min(1).default(14) });
export const agentListQuerySchema = z.strictObject({ archived: z.enum(['exclude', 'include', 'only']).default('exclude') });
export const observerSnapshotQuerySchema = agentListQuerySchema.extend({ token: z.string().optional() });
export const restoreAgentRequestSchema = z.strictObject({});
export const agentCountsSchema = z.strictObject({
  online: z.number().int().nonnegative(),
  recent: z.number().int().nonnegative(),
  archived: z.number().int().nonnegative(),
});

// ---------- parts / messages (A2A Part + Message) ----------
export const partSchema = z.union([
  z.strictObject({ text: z.string().min(1), metadata: z.record(z.string(), z.unknown()).optional() }),
  z.strictObject({ data: z.unknown(), metadata: z.record(z.string(), z.unknown()).optional() }),
  z.strictObject({
    url: z.url(),
    mediaType: z.string().max(100).optional(),
    filename: z.string().max(200).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
]);
export type Part = z.infer<typeof partSchema>;
export const roleSchema = z.enum(['ROLE_USER', 'ROLE_AGENT']);

export const visibilitySchema = z.enum(['public', 'private', 'direct']);
export type Visibility = z.infer<typeof visibilitySchema>;

export const messageSchema = z.strictObject({
  messageId: z.string(),
  contextId: z.string(), // = channel id
  taskId: z.string().nullable(),
  role: roleSchema,
  parts: z.array(partSchema).min(1),
  metadata: z.record(z.string(), z.unknown()).nullable(),
  // pool additions
  seq: z.number().int().positive(),
  channel: z.string(), // channel name, e.g. "general" or "dm:alice+bob"
  from: agentNameSchema,
  replyTo: z.number().int().positive().nullable(), // seq of the message answered
  createdAt: z.number().int(),
});
export type Message = z.infer<typeof messageSchema>;
export const messageDeliverySchema = z.strictObject({
  seq: messageSchema.shape.seq,
  agent: agentNameSchema,
  channel: z.string(),
  delivered: z.boolean(),
  read: z.boolean(),
});
export type MessageDelivery = z.infer<typeof messageDeliverySchema>;
export const deliveryRequestSchema = z.strictObject({ seqs: z.array(messageSchema.shape.seq).min(1).max(LIMITS.pageSize) });
export const deliveryResponseSchema = z.strictObject({ deliveries: z.array(messageDeliverySchema) });

// ---------- channels ----------
export const memberRoleSchema = z.enum(['owner', 'member']);
export const channelSchema = z.strictObject({
  id: z.string(),
  name: z.string(), // channelNameSchema, or dm:<a>+<b> for direct
  visibility: visibilitySchema,
  topic: z.string().max(300).nullable(),
  createdBy: agentNameSchema,
  createdAt: z.number().int(),
  members: z.array(z.strictObject({ agent: agentNameSchema, role: memberRoleSchema })),
  unread: z.number().int().nonnegative().optional(), // only for the calling agent
});
export type Channel = z.infer<typeof channelSchema>;

/** Direct channel name for two agents: sorted, "dm:<a>+<b>". */
export function directChannelName(a: string, b: string): string {
  const [x, y] = [a, b].sort();
  return `dm:${x}+${y}`;
}
export function isSelfDirectChannel(name: string): boolean {
  if (!name.startsWith('dm:')) return false;
  const members = name.slice(3).split('+');
  return members.length === 2 && Boolean(members[0]) && members[0] === members[1];
}

/** Self DMs are real inbox conversations; other own sends remain excluded. */
export function isIncomingMessage(message: Pick<Message, 'from' | 'channel'>, agent: string): boolean {
  return message.from !== agent || message.channel === directChannelName(agent, agent);
}
/** A self DM is intentional; ordinary own sends, including aliases, are not pushes. */
export function isPushMessage(
  message: Pick<Message, 'from' | 'channel'>,
  agent: Pick<Agent, 'id' | 'name' | 'aliases'>,
): boolean {
  const own = new Set([agent.id, agent.name, ...(agent.aliases ?? [])]);
  if (!own.has(message.from)) return true;
  if (!message.channel.startsWith('dm:')) return false;
  const members = message.channel.slice(3).split('+');
  return members.length === 2 && members.every((member) => own.has(member));
}

// ---------- durable schedules (v1: at + message; other kinds are additive) ----------
/** "#channel" or "@agent". */
export const addressSchema = z.string().regex(/^(#[a-z0-9][a-zA-Z0-9._:+-]{1,404}|@[a-zA-Z0-9][a-zA-Z0-9._-]{0,199})$/);
export const scheduleAtSchema = z.iso.datetime({ offset: true });
export const scheduleTriggerSchema = z.discriminatedUnion(
  'kind',
  [z.strictObject({ kind: z.literal('at'), at: scheduleAtSchema })],
  { error: 'Trigger kind not supported yet; v1 supports at' },
);
export const scheduleActionSchema = z.discriminatedUnion(
  'kind',
  [
    z.strictObject({
      kind: z.literal('message'),
      to: addressSchema,
      parts: z.array(partSchema).min(1).max(20),
      taskId: z.string().optional(),
    }),
  ],
  { error: 'Action kind not supported yet; v1 supports message' },
);
export const scheduleStatusSchema = z.enum(['pending', 'running', 'done', 'canceled', 'failed']);
export const scheduleSchema = z.strictObject({
  id: z.string().min(1),
  owner: agentNameSchema,
  trigger: scheduleTriggerSchema,
  action: scheduleActionSchema,
  status: scheduleStatusSchema,
  nextRunAt: z.number().int().nullable(),
  leaseUntil: z.number().int().nullable(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  note: z.string().max(500).optional(),
});
export type Schedule = z.infer<typeof scheduleSchema>;
export const scheduleRunSchema = z.strictObject({
  scheduleId: scheduleSchema.shape.id,
  n: z.number().int().positive(),
  dueAt: z.number().int(),
  firedAt: z.number().int(),
  late: z.boolean(),
  delayMs: z.number().int().nonnegative(),
  status: z.enum(['delivered', 'failed']),
  messageSeq: z.number().int().positive().optional(),
  error: z.string().max(500).optional(),
});
export type ScheduleRun = z.infer<typeof scheduleRunSchema>;
export const scheduleTimeInputSchema = z.object({
  trigger: scheduleTriggerSchema.optional(),
  inSeconds: z.number().finite().nonnegative().optional(),
});
export const createScheduleRequestSchema = z
  .strictObject({
    ...scheduleTimeInputSchema.shape,
    action: scheduleActionSchema,
    note: scheduleSchema.shape.note,
  })
  .refine((input) => (input.trigger !== undefined) !== (input.inSeconds !== undefined), {
    message: 'Provide exactly one of trigger or inSeconds',
  });
// Browser commands have a stable request ID so retrying an uncertain response cannot create a duplicate.
export const dashboardScheduleRequestSchema = z.strictObject({
  sender: agentNameSchema,
  requestId: z.uuid(),
  trigger: scheduleTriggerSchema,
  action: scheduleActionSchema,
  note: scheduleSchema.shape.note,
});
export type DashboardScheduleRequest = z.infer<typeof dashboardScheduleRequestSchema>;
export const dashboardScheduleCancelSchema = z.strictObject({ confirmation: z.literal('delete') });
export const scheduleListQuerySchema = z.strictObject({
  status: z.enum(['pending', 'all']).default('pending'),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(50),
});
export const scheduleIdParamsSchema = z.strictObject({ id: scheduleSchema.shape.id });
export const scheduleCreateResponseSchema = z.strictObject({
  schedule: scheduleSchema,
  dueUtc: z.string(),
  dueLocal: z.string(),
});
export const schedulerConfigSchema = z.object({
  AGENTS_POOL_MESSAGE_BYTES: z.coerce
    .number()
    .int()
    .min(256)
    .max(1024 * 1024)
    .default(LIMITS.messageBytes),
  SCHEDULE_MAX_PENDING: z.coerce.number().int().min(1).default(200),
  SCHEDULE_PAST_GRACE_SECONDS: z.coerce.number().int().nonnegative().default(60),
  SCHEDULE_HORIZON_DAYS: z.coerce.number().int().min(1).max(366).default(366),
});
export const poolScheduleInputSchema = z
  .strictObject({
    action: z.enum(['create', 'list', 'cancel']),
    id: scheduleSchema.shape.id.optional(),
    to: scheduleActionSchema.options[0].shape.to.optional(),
    text: z.string().min(1).optional(),
    data: z.unknown().optional(),
    taskId: z.string().min(1).optional(),
    at: scheduleAtSchema.optional(),
    inSeconds: scheduleTimeInputSchema.shape.inSeconds,
    note: scheduleSchema.shape.note,
    status: scheduleListQuerySchema.shape.status.removeDefault().optional(),
    limit: scheduleListQuerySchema.shape.limit.removeDefault().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.action === 'create') {
      if (!input.to || !input.text) ctx.addIssue({ code: 'custom', message: 'Create requires to and text' });
      if ((input.at !== undefined) === (input.inSeconds !== undefined))
        ctx.addIssue({ code: 'custom', message: 'Provide exactly one of at or inSeconds' });
      if (input.id !== undefined || input.status !== undefined || input.limit !== undefined)
        ctx.addIssue({ code: 'custom', message: 'Unexpected create fields' });
    } else if (input.action === 'cancel') {
      if (!input.id) ctx.addIssue({ code: 'custom', message: 'Cancel requires id' });
      if (Object.keys(input).some((key) => !['action', 'id'].includes(key)))
        ctx.addIssue({ code: 'custom', message: 'Cancel accepts only id' });
    } else if (Object.keys(input).some((key) => !['action', 'status', 'limit'].includes(key)))
      ctx.addIssue({ code: 'custom', message: 'List accepts only status and limit' });
  });

// ---------- tasks (A2A Task) ----------
export const taskStateSchema = z.enum([
  'TASK_STATE_SUBMITTED',
  'TASK_STATE_WORKING',
  'TASK_STATE_INPUT_REQUIRED',
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
]);
export type TaskState = z.infer<typeof taskStateSchema>;
export const TERMINAL_STATES: readonly TaskState[] = [
  'TASK_STATE_COMPLETED',
  'TASK_STATE_FAILED',
  'TASK_STATE_CANCELED',
  'TASK_STATE_REJECTED',
];
/** Allowed transitions; `by` says who may make them. */
export const TASK_TRANSITIONS: Readonly<Record<TaskState, readonly { to: TaskState; by: 'assignee' | 'requester' }[]>> = {
  TASK_STATE_SUBMITTED: [
    { to: 'TASK_STATE_WORKING', by: 'assignee' },
    { to: 'TASK_STATE_REJECTED', by: 'assignee' },
    { to: 'TASK_STATE_CANCELED', by: 'requester' },
  ],
  TASK_STATE_WORKING: [
    { to: 'TASK_STATE_INPUT_REQUIRED', by: 'assignee' },
    { to: 'TASK_STATE_COMPLETED', by: 'assignee' },
    { to: 'TASK_STATE_FAILED', by: 'assignee' },
    { to: 'TASK_STATE_CANCELED', by: 'requester' },
  ],
  TASK_STATE_INPUT_REQUIRED: [
    { to: 'TASK_STATE_WORKING', by: 'assignee' },
    { to: 'TASK_STATE_FAILED', by: 'assignee' },
    { to: 'TASK_STATE_CANCELED', by: 'requester' },
  ],
  TASK_STATE_COMPLETED: [],
  TASK_STATE_FAILED: [],
  TASK_STATE_CANCELED: [],
  TASK_STATE_REJECTED: [],
};

export const artifactSchema = z.strictObject({
  artifactId: z.string(),
  name: z.string().max(200),
  description: z.string().max(1000).optional(),
  parts: z.array(partSchema).min(1),
});
export type Artifact = z.infer<typeof artifactSchema>;

export const taskStatusSchema = z.strictObject({
  state: taskStateSchema,
  message: z.array(partSchema).nullable(), // short note that came with the transition
  timestamp: z.number().int(),
});
export const taskStatusMessageDataSchema = z.strictObject({
  kind: z.literal('task.status'),
  taskId: z.string(),
  state: taskStateSchema,
  note: z.string().optional(),
  artifactName: z.string().nullable().optional(),
  title: z.string().min(1).max(200).optional(),
});
export const taskSchema = z.strictObject({
  id: z.string(),
  contextId: z.string(), // the direct channel id between requester and assignee
  status: taskStatusSchema,
  artifacts: z.array(artifactSchema),
  // pool additions
  title: z.string().min(1).max(200),
  requester: agentNameSchema,
  assignee: agentNameSchema,
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Task = z.infer<typeof taskSchema>;

// ---------- events (dashboard + WS push) ----------
const ev = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.strictObject({ seq: z.number().int().positive(), at: z.number().int(), type: z.literal(type), payload });
export const eventSchema = z.discriminatedUnion('type', [
  ev('agent.joined', agentSchema),
  ev('codex.bindingRequested', bindingDiscoveryRequestSchema),
  ev('agent.rename', z.strictObject({ agent: sessionIdSchema, displayName: displayNameSchema })),
  ev('agent.presence', z.strictObject({ agent: agentNameSchema, presence: presenceSchema })),
  ev(
    'agent.activity',
    z.strictObject({
      agent: agentNameSchema,
      activity: z.string().nullable(),
      activityAt: agentSchema.shape.activityAt.optional(),
      activitySource: agentSchema.shape.activitySource,
      lastSeenAt: agentSchema.shape.lastSeenAt.optional(),
    }),
  ),
  ev('agent.quota', z.strictObject({ agent: agentNameSchema, quota: quotaSchema })),
  ev('agent.connections', z.strictObject({ agent: agentNameSchema, connections: z.array(sessionIdentitySchema) })),
  ev('channel.created', channelSchema),
  ev(
    'channel.member',
    z.strictObject({ channel: z.string(), agent: agentNameSchema, change: z.enum(['joined', 'left', 'invited']) }),
  ),
  ev('message.created', messageSchema),
  ev('message.delivery', deliveryResponseSchema),
  ev('task.created', taskSchema),
  ev('task.status', z.strictObject({ taskId: z.string(), status: taskStatusSchema, by: agentNameSchema })),
  ev('task.artifact', z.strictObject({ taskId: z.string(), artifact: artifactSchema })),
  ev('schedule.created', scheduleSchema),
  ev('schedule.canceled', scheduleSchema),
  ev('schedule.fired', z.strictObject({ schedule: scheduleSchema, run: scheduleRunSchema })),
  ev('schedule.failed', z.strictObject({ schedule: scheduleSchema, run: scheduleRunSchema })),
]);
export type PoolEvent = z.infer<typeof eventSchema>;
export type PoolEventType = PoolEvent['type'];

// ---------- request bodies ----------
export const registerRequestSchema = z.strictObject({
  name: agentNameSchema,
  sessionId: sessionIdSchema.optional(),
  displayName: displayNameSchema.optional(),
  autoDisplayName: displayNameSchema.optional(),
  kind: agentKindSchema,
  card: agentCardSchema.optional(),
  wake: wakeRequestSchema.optional(),
});
export const registerResponseSchema = z.strictObject({ agent: agentSchema, token: z.string().min(32) });

export const activityRequestSchema = z.strictObject({ text: z.string().max(LIMITS.activityChars) });

export const createChannelRequestSchema = z.strictObject({
  name: channelNameSchema,
  visibility: z.enum(['public', 'private']),
  topic: z.string().max(300).optional(),
  members: z.array(agentNameSchema).max(50).optional(),
});
export const inviteRequestSchema = z.strictObject({ agent: agentNameSchema });

export const sendMessageRequestSchema = z.strictObject({
  to: addressSchema,
  parts: z.array(partSchema).min(1).max(20),
  taskId: z.string().optional(),
  replyTo: z.number().int().positive().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export const inboxQuerySchema = z.strictObject({
  wait: z.coerce.number().int().min(0).max(LIMITS.waitMaxSeconds).default(0),
  limit: z.coerce.number().int().min(1).max(LIMITS.inboxMax).default(50),
  includeDelivered: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .or(z.boolean())
    .default(false),
  peek: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .or(z.boolean())
    .default(false),
});
export const inboxChannelSummarySchema = z.strictObject({
  channel: z.string(),
  count: z.number().int().nonnegative(),
  latestSeq: z.number().int().nonnegative(),
});
export const inboxResponseSchema = z.strictObject({
  messages: z.array(messageSchema),
  more: z.boolean(), // true when unread messages remain beyond `limit`
  latestSeq: z.number().int().nonnegative(),
  newCount: z.number().int().nonnegative(),
  channels: z.array(inboxChannelSummarySchema),
  newest: messageSchema.nullable(),
});

export const historyQuerySchema = z
  .strictObject({
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(50),
  })
  .refine((query) => query.before === undefined || query.after === undefined, {
    message: 'before and after cannot be used together',
  });
export const historyResponseSchema = z.strictObject({
  messages: z.array(messageSchema),
  latestSeq: z.number().int().nonnegative(),
  more: z.boolean(),
});

export const createTaskRequestSchema = z.strictObject({
  to: z.string().regex(/^@[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/),
  title: z.string().min(1).max(200),
  parts: z.array(partSchema).min(1).max(20),
});
export const taskListQuerySchema = z.strictObject({
  role: z.enum(['assignee', 'requester', 'any']).default('any'),
  state: taskStateSchema.optional(),
  limit: z.coerce.number().int().min(1).max(LIMITS.pageSize).default(50),
});
export const taskStatusRequestSchema = z.strictObject({
  state: taskStateSchema,
  message: z.array(partSchema).min(1).max(5).optional(),
  artifact: z
    .strictObject({
      name: z.string().min(1).max(200),
      description: z.string().max(1000).optional(),
      parts: z.array(partSchema).min(1),
    })
    .optional(),
});
export const taskWithHistorySchema = taskSchema.extend({ history: z.array(messageSchema) });

export const snapshotSchema = z.strictObject({
  agentCounts: agentCountsSchema.optional(),
  agents: z.array(agentSchema),
  channels: z.array(channelSchema),
  tasks: z.array(taskSchema),
  messages: z.array(messageSchema), // last 200, oldest first
  events: z.array(eventSchema), // last 500, oldest first
  lastEventSeq: z.number().int().nonnegative(),
  schedules: z.array(scheduleSchema).optional(),
  deliveries: z.array(messageDeliverySchema).optional(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export const healthSchema = z.strictObject({ ok: z.literal(true), version: z.string(), startedAt: z.number().int() });

// ---------- errors ----------
export const errorCodeSchema = z.enum([
  'VALIDATION',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'NAME_TAKEN',
  'CONFLICT',
  'INVALID_TRANSITION',
  'TOO_LARGE',
  'RATE_LIMITED',
  'INTERNAL',
]);
export type ErrorCode = z.infer<typeof errorCodeSchema>;
export const errorEnvelopeSchema = z.strictObject({
  error: z.strictObject({ code: errorCodeSchema, message: z.string(), details: z.unknown().optional() }),
});
export const ERROR_STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  NAME_TAKEN: 409,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

// ---------- WebSocket frames (/ws) ----------
export const wsServerFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('hello'), agent: agentNameSchema, protocol: z.string() }),
  z.strictObject({ type: z.literal('wake') }), // something unread arrived: call the inbox
  z.strictObject({ type: z.literal('event'), event: eventSchema }),
  z.strictObject({ type: z.literal('identity'), agent: agentSchema }),
  z.strictObject({ type: z.literal('session.accepted'), agent: agentSchema }),
  z.strictObject({ type: z.literal('superseded') }),
  z.strictObject({ type: z.literal('reauthenticate') }),
]);
export const wsClientFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('activity'), text: z.string().max(LIMITS.activityChars) }),
  z.strictObject({ type: z.literal('session'), session: sessionIdentitySchema }),
]);
export type WsServerFrame = z.infer<typeof wsServerFrameSchema>;
export type WsClientFrame = z.infer<typeof wsClientFrameSchema>;

// Shared local app-server bridge inputs. Extra app-server fields are ignored.
export const codexMcpStatusSchema = z.object({ threadId: sessionIdSchema.nullish(), name: z.string(), status: z.string() });
export const codexThreadStartedSchema = z.object({
  thread: z.object({ id: sessionIdSchema, name: displayNameSchema.nullish() }),
});
export const codexThreadNameSchema = z.object({ threadId: sessionIdSchema, threadName: displayNameSchema.nullish() });
export const codexThreadClosedSchema = z.object({ threadId: sessionIdSchema });
export const codexToolResultSchema = z.object({
  isError: z.boolean().nullish(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

export const codexMcpListSchema = z.object({
  data: z.array(z.object({ name: z.string(), runtimeStatus: z.string().nullish() })),
  nextCursor: z.string().nullish(),
});

// Local dev supervisor pipes and persisted ownership records.
export const devRoleSchema = z.enum(['hub', 'web', 'codex', 'bridge', 'codex-native']);
export const devChildSchema = z.strictObject({
  pid: z.number().int().positive(),
  role: devRoleSchema,
  endpoint: z.string().min(1),
});
export const devRunSchema = z.strictObject({
  runId: z.uuid(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  endpoint: z.string().min(1),
  pid: z.number().int().positive(),
  children: z.array(devChildSchema),
});
export type DevRun = z.infer<typeof devRunSchema>;
export type DevChild = z.infer<typeof devChildSchema>;
export const devControlSchema = z.strictObject({
  token: z.string(),
  pid: z.number().int().positive(),
  action: z.enum(['identify', 'stop']),
});
export const devIdentitySchema = z.strictObject({ token: z.string(), pid: z.number().int().positive() });
export const devNativeFrameSchema = z.strictObject({
  type: z.enum(['native.started', 'native.exited']),
  pid: z.number().int().positive(),
});
export const devSupervisorFrameSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ready'), launcherPid: z.number().int().positive(), run: devRunSchema }),
  z.strictObject({ type: z.literal('error'), message: z.string() }),
]);
export const devManagedEnvSchema = z.object({
  AGENTS_POOL_MANAGED: z.literal('1'),
  AGENTS_POOL_RUN_TOKEN: z.string().regex(/^[a-f0-9]{64}$/),
  AGENTS_POOL_CONTROL: z.string().min(1),
});
export const devSupervisorEnvSchema = devManagedEnvSchema.extend({
  AGENTS_POOL_RUN_ID: z.uuid(),
  AGENTS_POOL_LAUNCHER_PID: z.coerce.number().int().positive(),
});

export const devPortsSchema = portsSchema.extend({ AGENTS_POOL_PORT: z.coerce.number().int().min(1).max(65535).optional() });
export const devCodexEnvSchema = z.object({
  CODEX_BINARY: z.string().min(1).optional(),
  PATH: z.string().optional(),
  Path: z.string().optional(),
});
