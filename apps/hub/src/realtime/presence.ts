import { type Agent, type Quota, type SessionIdentity, taskStatusMessageDataSchema } from '@agent-meetpoint/protocol';
import type { Context } from '../services/context.ts';
import { quotaAt } from './quota.ts';

export function createPresence(ctx: Context) {
  const disconnected = new Set<string>();
  let accountQuota: Quota | undefined;
  const sockets = new Map<string, number>();
  const activities = new Map<string, { text: string | null; at: number }>();
  const sessions = new Map<string, Map<string, SessionIdentity>>();
  const quotas = new Map<string, Quota>();
  const pendingActivity = new Set<string>();
  let closed = false;
  let scheduled = false;
  function decorate(agent: Agent): Agent {
    const manual = activities.get(agent.name);
    const message = ctx.messages.latestFrom(agent.name);
    const lastSeenAt = agent.lastSeenAt === null && !message ? null : Math.max(agent.lastSeenAt ?? 0, message?.createdAt ?? 0);
    const status = message?.parts.flatMap((part) => {
      if (!('data' in part)) return [];
      const parsed = taskStatusMessageDataSchema.safeParse(part.data);
      return parsed.success ? [parsed.data] : [];
    })[0];
    const task = status ? ctx.tasks.get(status.taskId) : undefined;
    const derived = message
      ? {
          text: status
            ? `Task ${status.state.replace('TASK_STATE_', '')}: ${status.title ?? task?.title ?? status.taskId}`
            : 'Sent a message',
          at: message.createdAt,
        }
      : lastSeenAt !== null
        ? { text: 'Connected', at: lastSeenAt }
        : undefined;
    const quota = (agent.kind === 'codex' ? accountQuota : undefined) ?? quotas.get(agent.name);
    return {
      ...agent,
      lastSeenAt,
      presence: sockets.has(agent.name) && !disconnected.has(agent.name) ? 'online' : 'offline',
      activity: manual?.text || derived?.text.slice(0, 200) || null,
      activityAt: manual?.text ? manual.at : (derived?.at ?? null),
      ...(manual?.text
        ? { activitySource: 'manual' }
        : derived
          ? { activitySource: status ? 'task' : message ? 'message' : 'heartbeat' }
          : {}),
      connections: [...(sessions.get(agent.name)?.values() ?? [])],
      quota: quota ? quotaAt(quota, ctx.now()) : null,
    };
  }
  function queueActivity(name: string): void {
    pendingActivity.add(name);
    if (scheduled) return;
    scheduled = true;
    // Emit after the original committed batch, preserving event sequence order.
    queueMicrotask(() => {
      scheduled = false;
      if (closed) return;
      const names = [...pendingActivity];
      pendingActivity.clear();
      ctx.change(() => {
        for (const name of names) {
          const stored = ctx.agents.get(name);
          if (!stored || stored.name !== name) continue;
          const agent = decorate(stored);
          ctx.emit({
            type: 'agent.activity',
            at: ctx.now(),
            payload: {
              agent: name,
              activity: agent.activity,
              activityAt: agent.activityAt,
              ...(agent.activitySource ? { activitySource: agent.activitySource } : {}),
              lastSeenAt: agent.lastSeenAt,
            },
          });
        }
      });
    });
  }
  function touch(name: string, at = ctx.now()): void {
    ctx.change(() => {
      const agent = ctx.agents.get(name);
      if (!agent || agent.name !== name) return;
      ctx.agents.update({ ...agent, lastSeenAt: Math.max(agent.lastSeenAt ?? 0, at), archivedAt: null });
    });
    queueActivity(name);
  }
  const unsubscribe = ctx.bus.subscribe((event) => {
    if (event.type === 'message.created') touch(event.payload.from, event.at);
    if (event.type === 'task.status') touch(event.payload.by, event.at);
    if (event.type === 'task.created') touch(event.payload.requester, event.at);
  });
  function connections(name: string) {
    if (ctx.agents.get(name)?.name !== name) return;
    ctx.change(() =>
      ctx.emit({
        type: 'agent.connections',
        at: ctx.now(),
        payload: { agent: name, connections: [...(sessions.get(name)?.values() ?? [])] },
      }),
    );
  }
  function transition(name: string, online: boolean) {
    touch(name);
    ctx.change(() => {
      if (ctx.agents.get(name)?.name !== name) return;
      ctx.emit({ type: 'agent.presence', at: ctx.now(), payload: { agent: name, presence: online ? 'online' : 'offline' } });
    });
  }
  return {
    decorate,
    heartbeat: touch,
    shutdown() {
      closed = true;
      pendingActivity.clear();
      unsubscribe();
    },
    connected(name: string, connected: boolean) {
      if (connected) disconnected.delete(name);
      else disconnected.add(name);
      transition(name, connected && sockets.has(name));
    },
    accountQuota(quota: Quota) {
      accountQuota = quotaAt({ ...quota, readAt: quota.readAt ?? ctx.now() }, ctx.now());
      for (const a of ctx.agents.all())
        if (a.kind === 'codex') {
          const current = accountQuota;
          ctx.change(() => ctx.emit({ type: 'agent.quota', at: ctx.now(), payload: { agent: a.name, quota: current } }));
        }
      return accountQuota;
    },
    open(name: string) {
      const count = sockets.get(name) ?? 0;
      sockets.set(name, count + 1);
      if (count === 0) transition(name, !disconnected.has(name));
    },
    session(name: string, connectionId: string, session: SessionIdentity) {
      const current = sessions.get(name) ?? new Map<string, SessionIdentity>();
      current.set(connectionId, session);
      sessions.set(name, current);
      touch(name);
      connections(name);
      return current.size;
    },
    move(old: string, next: string, connectionId: string, identity?: SessionIdentity) {
      if (disconnected.has(old)) disconnected.add(next);
      const activity = activities.get(old);
      if (activity && (!activities.has(next) || (activities.get(next)?.at ?? 0) < activity.at)) activities.set(next, activity);
      const quota = quotas.get(old);
      if (quota && !quotas.has(next)) quotas.set(next, quota);
      this.close(old, connectionId);
      this.open(next);
      if (identity) this.session(next, connectionId, identity);
      if (!sockets.has(old)) {
        activities.delete(old);
        quotas.delete(old);
        disconnected.delete(old);
      }
    },
    quota(name: string, quota: Quota) {
      const current = quotaAt({ ...quota, readAt: quota.readAt ?? ctx.now() }, ctx.now());
      quotas.set(name, current);
      ctx.change(() => ctx.emit({ type: 'agent.quota', at: ctx.now(), payload: { agent: name, quota: current } }));
    },
    close(name: string, connectionId?: string) {
      if (connectionId && sessions.get(name)?.delete(connectionId)) {
        if (!sessions.get(name)?.size) sessions.delete(name);
        connections(name);
      }
      const count = sockets.get(name) ?? 0;
      if (count > 1) sockets.set(name, count - 1);
      else if (count === 1) {
        sockets.delete(name);
        transition(name, false);
      }
    },
    activity(name: string, text: string) {
      activities.set(name, { text: text || null, at: ctx.now() });
      touch(name);
    },
  };
}
export type Presence = ReturnType<typeof createPresence>;
