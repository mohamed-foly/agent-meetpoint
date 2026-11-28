import {
  type Agent,
  agentSchema,
  aliasSchema,
  type Channel,
  channelSchema,
  directChannelName,
  eventSchema,
  type Message,
  messageSchema,
  type PoolEvent,
  type Schedule,
  scheduleSchema,
  type Task,
  taskSchema,
} from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';

// Rename durable addresses, preserving message bodies, IDs, sequences, read cursors and tokens.
// Caller owns the transaction; deferred FKs allow updating every reference atomically.
export function rekeyAgents(db: Database.Database, names: ReadonlyMap<string, string>): void {
  db.pragma('defer_foreign_keys = ON');
  const address = (name: string) => names.get(name) ?? name;
  const channelName = (name: string) => {
    if (!name.startsWith('dm:')) return name;
    const [a, b] = name.slice(3).split('+');
    return a && b ? directChannelName(address(a), address(b)) : name;
  };
  const agent = (a: Agent): Agent => ({
    ...a,
    id: address(a.name),
    name: address(a.name),
    displayName: a.displayName ?? a.name,
    aliases: [
      ...new Set([...(a.aliases ?? []), ...(names.has(a.name) && aliasSchema.safeParse(a.name).success ? [a.name] : [])]),
    ],
  });
  const channel = (c: Channel): Channel => ({
    ...c,
    name: channelName(c.name),
    createdBy: address(c.createdBy),
    members: c.members.map((m) => ({ ...m, agent: address(m.agent) })),
  });
  const message = (m: Message): Message => ({ ...m, from: address(m.from), channel: channelName(m.channel) });
  const task = (t: Task): Task => ({ ...t, requester: address(t.requester), assignee: address(t.assignee) });
  const schedule = (s: Schedule): Schedule => ({
    ...s,
    owner: address(s.owner),
    action: {
      ...s.action,
      to: s.action.to.startsWith('@') ? `@${address(s.action.to.slice(1))}` : `#${channelName(s.action.to.slice(1))}`,
    },
  });
  const event = (e: PoolEvent): PoolEvent => {
    switch (e.type) {
      case 'schedule.created':
      case 'schedule.canceled':
        return { ...e, payload: schedule(e.payload) };
      case 'schedule.fired':
      case 'schedule.failed':
        return { ...e, payload: { ...e.payload, schedule: schedule(e.payload.schedule) } };
      case 'agent.joined':
        return { ...e, payload: agent(e.payload) };
      case 'agent.presence':
      case 'agent.activity':
      case 'agent.quota':
      case 'agent.connections':
      case 'agent.rename':
        return eventSchema.parse({ ...e, payload: { ...e.payload, agent: address(e.payload.agent) } });
      case 'channel.created':
        return { ...e, payload: channel(e.payload) };
      case 'channel.member':
        return { ...e, payload: { ...e.payload, agent: address(e.payload.agent), channel: channelName(e.payload.channel) } };
      case 'message.created':
        return { ...e, payload: message(e.payload) };
      case 'message.delivery':
        return {
          ...e,
          payload: {
            deliveries: e.payload.deliveries.map((d) => ({ ...d, agent: address(d.agent), channel: channelName(d.channel) })),
          },
        };
      case 'task.created':
        return { ...e, payload: task(e.payload) };
      case 'task.status':
        return { ...e, payload: { ...e.payload, by: address(e.payload.by) } };
      case 'codex.bindingRequested':
      case 'task.artifact':
        return e;
    }
  };
  const rows = (table: string) => z.array(z.object({ body: z.string() })).parse(db.prepare(`SELECT body FROM ${table}`).all());
  for (const row of rows('agents')) {
    const old = agentSchema.parse(JSON.parse(row.body));
    const next = agent(old);
    db.prepare('UPDATE agents SET name=?,body=? WHERE name=?').run(next.name, JSON.stringify(next), old.name);
  }
  for (const [old, next] of names) {
    db.prepare('UPDATE members SET agent=? WHERE agent=?').run(next, old);
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE name='message_deliveries'").get())
      db.prepare('UPDATE message_deliveries SET agent=? WHERE agent=?').run(next, old);
    db.prepare('UPDATE messages SET sender=? WHERE sender=?').run(next, old);
    db.prepare('UPDATE aliases SET agent=? WHERE agent=?').run(next, old);
    if (aliasSchema.safeParse(old).success) db.prepare('INSERT OR IGNORE INTO aliases(alias,agent) VALUES (?,?)').run(old, next);
  }
  for (const row of rows('channels')) {
    const next = channel(channelSchema.parse(JSON.parse(row.body)));
    db.prepare('UPDATE channels SET name=?,body=? WHERE id=?').run(next.name, JSON.stringify(next), next.id);
  }
  for (const row of rows('messages')) {
    const next = message(messageSchema.parse(JSON.parse(row.body)));
    db.prepare('UPDATE messages SET body=? WHERE seq=?').run(JSON.stringify(next), next.seq);
  }
  for (const row of rows('tasks')) {
    const next = task(taskSchema.parse(JSON.parse(row.body)));
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(next), next.id);
  }
  for (const row of rows('schedules')) {
    const next = schedule(scheduleSchema.parse(JSON.parse(row.body)));
    db.prepare('UPDATE schedules SET owner=?,body=? WHERE id=?').run(next.owner, JSON.stringify(next), next.id);
  }
  for (const row of rows('events')) {
    const next = event(eventSchema.parse(JSON.parse(row.body)));
    db.prepare('UPDATE events SET body=? WHERE seq=?').run(JSON.stringify(next), next.seq);
  }
}
