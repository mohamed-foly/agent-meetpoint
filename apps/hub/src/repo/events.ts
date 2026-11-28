import { eventSchema, type PoolEvent } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { readBody } from './json.ts';

export type EventInput = PoolEvent extends infer E ? (E extends PoolEvent ? Omit<E, 'seq'> : never) : never;
export function eventsRepository(db: Database.Database) {
  const insert = db.prepare('INSERT INTO events(body) VALUES (?)');
  const update = db.prepare('UPDATE events SET body=? WHERE seq=?');
  const since = db.prepare('SELECT body FROM events WHERE seq>? ORDER BY seq');
  const recent = db.prepare('SELECT body FROM events ORDER BY seq DESC LIMIT ?');
  return {
    insert(input: EventInput): PoolEvent {
      const result = insert.run('{}');
      const event = eventSchema.parse({ ...input, seq: Number(result.lastInsertRowid) });
      update.run(JSON.stringify(event), event.seq);
      return event;
    },
    since: (seq: number) => since.all(seq).map((row) => readBody(eventSchema, row)),
    recent: (limit: number) =>
      recent
        .all(limit)
        .map((row) => readBody(eventSchema, row))
        .reverse(),
  };
}
