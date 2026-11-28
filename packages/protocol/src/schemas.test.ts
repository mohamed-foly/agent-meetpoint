import { describe, expect, it } from 'vitest';
import {
  addressSchema,
  agentListQuerySchema,
  agentRetentionConfigSchema,
  createScheduleRequestSchema,
  deliveryRequestSchema,
  deliveryResponseSchema,
  directChannelName,
  historyQuerySchema,
  historyResponseSchema,
  inboxQuerySchema,
  inboxResponseSchema,
  isIncomingMessage,
  isPushMessage,
  isSelfDirectChannel,
  poolScheduleInputSchema,
  quotaSchema,
  sendMessageRequestSchema,
  sessionIdentitySchema,
  TASK_TRANSITIONS,
  TERMINAL_STATES,
  wakeRequestSchema,
} from './schemas.ts';

describe('protocol', () => {
  it('keeps quota extensions optional and validates account identity, reset times, archive filters and retention', () => {
    const legacy = { primaryPct: 26, secondaryPct: 73, resetsAt: 1000 };
    expect(quotaSchema.parse(legacy)).toEqual(legacy);
    expect(
      quotaSchema.parse({ ...legacy, accountId: 'account-1', secondaryResetsAt: 2000, readAt: 500, stale: true }),
    ).toMatchObject({ accountId: 'account-1', secondaryResetsAt: 2000 });
    expect(quotaSchema.safeParse({ ...legacy, accountId: '' }).success).toBe(false);
    expect(quotaSchema.safeParse({ ...legacy, secondaryResetsAt: -1 }).success).toBe(false);
    expect(agentRetentionConfigSchema.parse({}).AGENTS_POOL_RETENTION_DAYS).toBe(14);
    expect(agentRetentionConfigSchema.safeParse({ AGENTS_POOL_RETENTION_DAYS: 0 }).success).toBe(false);
    expect(agentListQuerySchema.parse({ archived: 'include' }).archived).toBe('include');
    expect(agentListQuerySchema.safeParse({ archived: 'yes' }).success).toBe(false);
    expect(isSelfDirectChannel('dm:one+one')).toBe(true);
    expect(isSelfDirectChannel('dm:one+two')).toBe(false);
    expect(isSelfDirectChannel('general')).toBe(false);
  });
  it('validates delivery receipts, explicit inbox booleans and watermarks', () => {
    expect(deliveryRequestSchema.parse({ seqs: [1, 3] })).toEqual({ seqs: [1, 3] });
    expect(deliveryRequestSchema.safeParse({ seqs: [] }).success).toBe(false);
    expect(deliveryRequestSchema.safeParse({ seqs: [0] }).success).toBe(false);
    expect(
      deliveryResponseSchema.parse({ deliveries: [{ seq: 3, agent: 'bob', channel: 'general', delivered: true, read: false }] })
        .deliveries,
    ).toHaveLength(1);
    expect(inboxQuerySchema.parse({ peek: 'false', includeDelivered: 'false' })).toMatchObject({
      peek: false,
      includeDelivered: false,
    });
    expect(inboxQuerySchema.parse({ peek: 'true', includeDelivered: true, wait: '3', limit: '1' })).toEqual({
      peek: true,
      includeDelivered: true,
      wait: 3,
      limit: 1,
    });
    expect(inboxQuerySchema.safeParse({ peek: '1' }).success).toBe(false);
    const empty = { messages: [], more: false, latestSeq: 0, newCount: 0, channels: [], newest: null };
    expect(inboxResponseSchema.parse(empty)).toEqual(empty);
    expect(inboxResponseSchema.safeParse({ ...empty, latestSeq: -1 }).success).toBe(false);
    expect(historyQuerySchema.parse({ after: '0', limit: '2' })).toEqual({ after: 0, limit: 2 });
    expect(() => historyQuerySchema.parse({ before: 3, after: 1 })).toThrow('before and after');
    expect(historyResponseSchema.parse({ messages: [], more: false, latestSeq: 3 }).latestSeq).toBe(3);
  });
  it('validates one scheduler trigger, supported action kinds and explicit time offsets', () => {
    const action = { kind: 'message', to: '@codex-1', parts: [{ text: 'reminder' }] };
    expect(createScheduleRequestSchema.safeParse({ inSeconds: 1, action }).success).toBe(true);
    expect(
      createScheduleRequestSchema.safeParse({ trigger: { kind: 'at', at: '2026-11-16T12:00:00+02:00' }, action }).success,
    ).toBe(true);
    expect(createScheduleRequestSchema.safeParse({ trigger: { kind: 'at', at: '2026-11-16T12:00:00' }, action }).success).toBe(
      false,
    );
    expect(
      createScheduleRequestSchema.safeParse({ trigger: { kind: 'at', at: '2026-11-16T12:00:00Z' }, inSeconds: 1, action })
        .success,
    ).toBe(false);
    expect(createScheduleRequestSchema.safeParse({ inSeconds: -1, action }).success).toBe(false);
    expect(poolScheduleInputSchema.safeParse({ action: 'create', to: '@codex-1', text: 'self', inSeconds: 1 }).success).toBe(
      true,
    );
    expect(poolScheduleInputSchema.safeParse({ action: 'cancel' }).success).toBe(false);
    expect(isIncomingMessage({ from: 'alice', channel: 'dm:alice+alice' }, 'alice')).toBe(true);
    expect(isIncomingMessage({ from: 'alice', channel: 'general' }, 'alice')).toBe(false);
  });
  it('recognizes canonical and alias own sends while retaining intentional self DMs', () => {
    const owner = { id: 'session-id', name: 'session-id', aliases: ['lead'] };
    for (const from of ['session-id', 'lead']) {
      expect(isPushMessage({ from, channel: 'general' }, owner)).toBe(false);
      expect(isPushMessage({ from, channel: 'dm:lead+session-id' }, owner)).toBe(true);
      expect(isPushMessage({ from, channel: 'dm:peer+session-id' }, owner)).toBe(false);
    }
    expect(isPushMessage({ from: 'peer', channel: 'general' }, owner)).toBe(true);
  });
  it('validates quota, connection identities and opt-in wake targets', () => {
    expect(quotaSchema.safeParse({ primaryPct: 101, secondaryPct: null, resetsAt: null }).success).toBe(false);
    expect(quotaSchema.safeParse({ primaryPct: 91, secondaryPct: null, resetsAt: 1000 }).success).toBe(true);
    expect(sessionIdentitySchema.safeParse({ client: 'codex', pid: 1, startedAt: 0, threadId: 'thread' }).success).toBe(true);
    expect(sessionIdentitySchema.safeParse({ client: 'codex', pid: -1, startedAt: 0 }).success).toBe(false);
    expect(
      wakeRequestSchema.safeParse({ enabled: true, target: { client: 'codex', threadId: 'thread', url: 'ws://127.0.0.1:4810' } })
        .success,
    ).toBe(true);
    expect(
      wakeRequestSchema.safeParse({ enabled: true, target: { client: 'codex', threadId: 'thread', url: 'ws://example.com' } })
        .success,
    ).toBe(false);
    expect(
      wakeRequestSchema.safeParse({ enabled: true, target: { client: 'claude', sessionId: 'session & command' } }).success,
    ).toBe(false);
  });
  it('builds sorted direct channel names', () => {
    expect(directChannelName('codex-1', 'claude-lead')).toBe('dm:claude-lead+codex-1');
  });
  it('accepts channel and agent addresses only', () => {
    expect(addressSchema.safeParse('#general').success).toBe(true);
    expect(addressSchema.safeParse('#dm:a1+b2').success).toBe(true);
    expect(addressSchema.safeParse('@codex-1').success).toBe(true);
    expect(addressSchema.safeParse('general').success).toBe(false);
  });
  it('rejects unknown fields in requests', () => {
    expect(sendMessageRequestSchema.safeParse({ to: '#x1', parts: [{ text: 'hi' }], extra: 1 }).success).toBe(false);
  });
  it('has no transitions out of terminal states', () => {
    for (const s of TERMINAL_STATES) expect(TASK_TRANSITIONS[s]).toHaveLength(0);
  });
});
