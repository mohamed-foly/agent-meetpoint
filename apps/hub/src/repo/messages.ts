import {
  directChannelName,
  inboxChannelSummarySchema,
  type Message,
  messageDeliverySchema,
  messageSchema,
} from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { readBody } from './json.ts';

export function messagesRepository(db: Database.Database) {
  const insert = db.prepare('INSERT INTO messages(channel_id,sender,task_id,body) VALUES (?,?,?,?)');
  const update = db.prepare('UPDATE messages SET body=? WHERE seq=?');
  const get = db.prepare('SELECT body FROM messages WHERE seq=?');
  const latestFrom = db.prepare('SELECT body FROM messages WHERE sender=? ORDER BY seq DESC LIMIT 1');
  const history = db.prepare('SELECT body FROM messages WHERE channel_id=? AND seq<? ORDER BY seq DESC LIMIT ?');
  const after = db.prepare('SELECT body FROM messages WHERE channel_id=? AND seq>? ORDER BY seq ASC LIMIT ?');
  const latest = db.prepare('SELECT coalesce(max(seq),0) AS seq FROM messages WHERE channel_id=?');
  const task = db.prepare('SELECT body FROM messages WHERE task_id=? ORDER BY seq');
  const recent = db.prepare('SELECT body FROM messages ORDER BY seq DESC LIMIT ?');
  const unread = db.prepare(`SELECT m.body FROM messages m JOIN members r ON r.channel_id=m.channel_id
    WHERE r.agent=? AND (m.sender<>? OR m.channel_id IN (SELECT id FROM channels WHERE name=?))
      AND m.seq>r.last_read_seq ORDER BY m.seq LIMIT ?`);
  const undelivered = db.prepare(`SELECT m.body FROM messages m JOIN members r ON r.channel_id=m.channel_id
    WHERE r.agent=? AND (m.sender<>? OR m.channel_id IN (SELECT id FROM channels WHERE name=?))
      AND m.seq>r.last_read_seq AND NOT EXISTS (SELECT 1 FROM message_deliveries d WHERE d.agent=r.agent AND d.seq=m.seq)
      ORDER BY m.seq LIMIT ?`);
  const advance = db.prepare(
    'UPDATE members SET last_read_seq=max(last_read_seq,?),delivered_seq=max(delivered_seq,?) WHERE channel_id=? AND agent=?',
  );
  const receipt = db.prepare('INSERT OR IGNORE INTO message_deliveries(agent,seq) VALUES (?,?)');
  const delivered = db.prepare('UPDATE members SET delivered_seq=max(delivered_seq,?) WHERE channel_id=? AND agent=?');
  const readAffected = db.prepare(`SELECT m.body FROM messages m JOIN members r ON r.channel_id=m.channel_id
    WHERE r.agent=? AND m.channel_id=? AND m.seq>r.last_read_seq AND m.seq<=?
    AND (m.sender<>? OR m.channel_id IN (SELECT id FROM channels WHERE name=?)) ORDER BY m.seq DESC LIMIT 200`);
  const delivery = db.prepare(`SELECT m.seq,r.agent,c.name AS channel,
    CASE WHEN m.seq<=r.last_read_seq OR d.seq IS NOT NULL THEN 1 ELSE 0 END AS delivered,
    CASE WHEN m.seq<=r.last_read_seq THEN 1 ELSE 0 END AS read
    FROM messages m JOIN members r ON r.channel_id=m.channel_id JOIN channels c ON c.id=m.channel_id
    LEFT JOIN message_deliveries d ON d.agent=r.agent AND d.seq=m.seq WHERE m.seq=?
    AND (m.sender<>r.agent OR c.name='dm:'||r.agent||'+'||r.agent)`);
  const decode = (row: unknown) => readBody(messageSchema, row);
  function summary(agent: string, includeDelivered: boolean) {
    const filter = `FROM messages m JOIN members r ON r.channel_id=m.channel_id
      WHERE r.agent=? AND (m.sender<>? OR m.channel_id IN (SELECT id FROM channels WHERE name=?))`;
    const args = [agent, agent, directChannelName(agent, agent)];
    const pending = `${filter} AND m.seq>r.last_read_seq ${includeDelivered ? '' : 'AND NOT EXISTS (SELECT 1 FROM message_deliveries d WHERE d.agent=r.agent AND d.seq=m.seq)'}`;
    const channels = z
      .array(inboxChannelSummarySchema)
      .parse(
        db
          .prepare(
            `SELECT json_extract(m.body,'$.channel') AS channel,count(*) AS count,max(m.seq) AS latestSeq ${pending} GROUP BY m.channel_id ORDER BY latestSeq`,
          )
          .all(...args),
      );
    const latestSeq = z
      .object({ seq: z.number() })
      .parse(db.prepare(`SELECT coalesce(max(m.seq),0) AS seq ${filter}`).get(...args)).seq;
    const newest = db.prepare(`SELECT m.body ${pending} ORDER BY m.seq DESC LIMIT 1`).get(...args);
    return {
      latestSeq,
      newCount: channels.reduce((sum, channel) => sum + channel.count, 0),
      channels,
      newest: newest ? decode(newest) : null,
    };
  }
  return {
    insert(message: Omit<Message, 'seq'>): Message {
      const result = insert.run(message.contextId, message.from, message.taskId, '{}');
      const value: Message = { ...message, seq: Number(result.lastInsertRowid) };
      update.run(JSON.stringify(value), value.seq);
      return value;
    },
    get(seq: number) {
      const row = get.get(seq);
      return row ? decode(row) : undefined;
    },
    summary,
    latestFrom: (agent: string) => {
      const row = latestFrom.get(agent);
      return row ? decode(row) : undefined;
    },
    history: (id: string, before: number, limit: number) => history.all(id, before, limit).map(decode).reverse(),
    since: (id: string, seq: number, limit: number) => after.all(id, seq, limit).map(decode),
    latestSeq: (id: string) => z.object({ seq: z.number() }).parse(latest.get(id)).seq,
    task: (id: string) => task.all(id).map(decode),
    recent: (limit: number) => recent.all(limit).map(decode).reverse(),
    unread: (agent: string, limit: number) => unread.all(agent, agent, directChannelName(agent, agent), limit).map(decode),
    undelivered: (agent: string, limit: number) =>
      undelivered.all(agent, agent, directChannelName(agent, agent), limit).map(decode),
    deliveries: (messages: Message[]) =>
      messages.flatMap((message) =>
        delivery.all(message.seq).map((row) => {
          const parsed = messageDeliverySchema.extend({ delivered: z.number(), read: z.number() }).parse(row);
          return { ...parsed, delivered: Boolean(parsed.delivered), read: Boolean(parsed.read) };
        }),
      ),
    deliver: (agent: string, messages: Message[]) => {
      for (const message of messages) {
        receipt.run(agent, message.seq);
        delivered.run(message.seq, message.contextId, agent);
      }
    },
    readAffected: (agent: string, messages: Message[]) => {
      const cursors = new Map<string, number>();
      for (const message of messages) cursors.set(message.contextId, Math.max(message.seq, cursors.get(message.contextId) ?? 0));
      return [...cursors]
        .flatMap(([id, seq]) => readAffected.all(agent, id, seq, agent, directChannelName(agent, agent)).map(decode))
        .sort((a, b) => b.seq - a.seq)
        .slice(0, 200);
    },
    advance: (agent: string, messages: Message[]) => {
      for (const message of messages) {
        receipt.run(agent, message.seq);
        advance.run(message.seq, message.seq, message.contextId, agent);
      }
    },
  };
}
