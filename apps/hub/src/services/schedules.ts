import { isDeepStrictEqual } from 'node:util';
import {
  type createScheduleRequestSchema,
  type Schedule,
  type ScheduleRun,
  scheduleCreateResponseSchema,
  type scheduleListQuerySchema,
} from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import type { Config } from '../config.ts';
import { AppError } from '../http/errors.ts';
import type { Channels } from './channels.ts';
import type { Context } from './context.ts';
import type { Messages } from './messages.ts';

export function createSchedules(ctx: Context, channels: Channels, messages: Messages, config: Config) {
  function findSchedule(id: string): Schedule {
    const schedule = ctx.schedules.get(id);
    if (!schedule) throw new AppError('NOT_FOUND', 'Schedule not found');
    return schedule;
  }
  function cancelSchedule(id: string, owner?: string) {
    return ctx.change(() => {
      const schedule = findSchedule(id);
      if (owner !== undefined && schedule.owner !== owner) throw new AppError('NOT_FOUND', 'Schedule not found');
      if (owner === undefined && schedule.status === 'canceled') return schedule;
      if (schedule.status !== 'pending') throw new AppError('CONFLICT', 'Only pending schedules can be canceled');
      const next: Schedule = { ...schedule, status: 'canceled', nextRunAt: null, leaseUntil: null, updatedAt: ctx.now() };
      ctx.schedules.update(next);
      ctx.emit({ type: 'schedule.canceled', at: ctx.now(), payload: next });
      return next;
    });
  }
  function finish(id: string) {
    return ctx.change(() => {
      const schedule = ctx.schedules.get(id);
      const run = ctx.schedules.run(id);
      if (schedule?.status !== 'running' || !run) return;
      const next: Schedule = {
        ...schedule,
        status: run.status === 'delivered' ? 'done' : 'failed',
        nextRunAt: null,
        leaseUntil: null,
        updatedAt: ctx.now(),
      };
      ctx.schedules.update(next);
      ctx.emit({
        type: run.status === 'delivered' ? 'schedule.fired' : 'schedule.failed',
        at: ctx.now(),
        payload: { schedule: next, run },
      });
      return next;
    });
  }
  function deliver(id: string) {
    const schedule = ctx.schedules.get(id);
    if (schedule?.status !== 'running') throw new AppError('CONFLICT', 'Schedule is not claimed');
    const recorded = ctx.schedules.run(id);
    if (recorded?.messageSeq !== undefined || recorded?.status === 'failed') return recorded;
    const dueAt = Date.parse(schedule.trigger.at);
    const firedAt = ctx.now();
    const base = { scheduleId: id, n: 1, dueAt, firedAt, late: firedAt > dueAt, delayMs: Math.max(0, firedAt - dueAt) };
    try {
      // The message and its idempotency marker commit together, before final status.
      return ctx.change(() => {
        const { kind: _kind, ...action } = schedule.action;
        const message = messages.send(schedule.owner, {
          ...action,
          metadata: {
            schedule: { id, dueAt, firedAt, late: base.late, ...(id.startsWith('web-') ? { createdBy: 'owner-dashboard' } : {}) },
          },
        });
        const run: ScheduleRun = { ...base, status: 'delivered', messageSeq: message.seq };
        ctx.schedules.saveRun(run);
        return run;
      });
    } catch (error) {
      const committed = ctx.schedules.run(id);
      if (committed?.messageSeq !== undefined) return committed;
      return ctx.change(() => {
        const run: ScheduleRun = {
          ...base,
          status: 'failed',
          error: error instanceof AppError ? error.message.slice(0, 500) : 'Message delivery failed',
        };
        ctx.schedules.saveRun(run);
        messages.post(schedule.owner, channels.direct(schedule.owner, schedule.owner), {
          parts: [{ text: `Schedule ${id} failed: ${run.error}` }],
          metadata: { schedule: { id, dueAt, firedAt, late: base.late }, scheduleFailure: true },
        });
        return run;
      });
    }
  }
  return {
    create(owner: string, input: z.infer<typeof createScheduleRequestSchema>, requestId?: string) {
      return ctx.change(() => {
        const now = ctx.now();
        const dueAt = input.trigger ? Date.parse(input.trigger.at) : now + (input.inSeconds ?? 0) * 1000;
        const result = (schedule: Schedule) =>
          scheduleCreateResponseSchema.parse({
            schedule,
            dueUtc: schedule.trigger.at,
            dueLocal: `${new Date(schedule.trigger.at).toString()} [${Intl.DateTimeFormat().resolvedOptions().timeZone}]`,
          });
        const id = requestId ? `web-${requestId}` : ctx.newId();
        const existing = requestId ? ctx.schedules.get(id) : undefined;
        if (existing) {
          if (
            existing.owner !== owner ||
            Date.parse(existing.trigger.at) !== dueAt ||
            existing.note !== input.note ||
            !isDeepStrictEqual(existing.action, input.action)
          )
            throw new AppError('CONFLICT', 'This request ID is already in use');
          return result(existing);
        }
        if (!Number.isSafeInteger(dueAt) || dueAt < now - config.SCHEDULE_PAST_GRACE_SECONDS * 1000)
          throw new AppError('VALIDATION', 'Schedule time is outside the past-time grace');
        if (dueAt > now + config.SCHEDULE_HORIZON_DAYS * 86_400_000)
          throw new AppError('VALIDATION', 'Schedule exceeds the horizon limit');
        if (ctx.schedules.pendingCount(owner) >= config.SCHEDULE_MAX_PENDING)
          throw new AppError('RATE_LIMITED', 'Pending schedule limit reached');
        const { kind: _kind, ...action } = input.action;
        const to = messages.validate(owner, action);
        // Account for the metadata envelope in the same payload limit as a live send.
        messages.validate(owner, {
          ...action,
          to,
          metadata: {
            schedule: {
              id,
              dueAt,
              firedAt: Math.max(now, dueAt),
              late: now > dueAt,
              ...(requestId ? { createdBy: 'owner-dashboard' } : {}),
            },
          },
        });
        const schedule: Schedule = {
          id,
          owner,
          trigger: { kind: 'at', at: new Date(dueAt).toISOString() },
          action: { ...input.action, to },
          status: 'pending',
          nextRunAt: dueAt,
          leaseUntil: null,
          createdAt: now,
          updatedAt: now,
          ...(input.note === undefined ? {} : { note: input.note }),
        };
        ctx.schedules.insert(schedule);
        ctx.emit({ type: 'schedule.created', at: now, payload: schedule });
        return result(schedule);
      });
    },
    list(owner: string, query: z.infer<typeof scheduleListQuerySchema>) {
      return ctx.schedules.list(owner, query.status, query.limit);
    },
    cancel(owner: string, id: string) {
      return cancelSchedule(id, owner);
    },
    cancelDashboard(id: string) {
      return cancelSchedule(id);
    },
    claimDue() {
      return ctx.change(() => {
        const schedule = ctx.schedules.due(ctx.now());
        if (!schedule) return;
        const claimed: Schedule = { ...schedule, status: 'running', leaseUntil: ctx.now() + 30_000, updatedAt: ctx.now() };
        ctx.schedules.update(claimed);
        return claimed;
      });
    },
    deliver,
    finish,
    nextWakeAt: () => ctx.schedules.nextWakeAt(),
  };
}
export type Schedules = ReturnType<typeof createSchedules>;
