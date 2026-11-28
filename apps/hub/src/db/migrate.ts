import { agentSchema } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { rekeyAgents } from './rekey.ts';

export function migrate(db: Database.Database): void {
  const version = db.pragma('user_version', { simple: true });
  if (typeof version !== 'number' || version > 4) throw new Error('Unsupported database version');
  if (version === 4) return;
  db.transaction(() => {
    if (version === 0)
      db.exec(`
      CREATE TABLE agents (name TEXT PRIMARY KEY, token_hash TEXT NOT NULL, body TEXT NOT NULL);
      CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, body TEXT NOT NULL);
      CREATE TABLE members (
        channel_id TEXT NOT NULL REFERENCES channels(id), agent TEXT NOT NULL REFERENCES agents(name),
        role TEXT NOT NULL CHECK(role IN ('owner','member')), last_read_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(channel_id,agent)
      );
      CREATE INDEX members_agent ON members(agent,channel_id,last_read_seq);
      CREATE TABLE tasks (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id), body TEXT NOT NULL);
      CREATE TABLE messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, channel_id TEXT NOT NULL REFERENCES channels(id),
        sender TEXT NOT NULL REFERENCES agents(name), task_id TEXT REFERENCES tasks(id), body TEXT NOT NULL
      );
      CREATE INDEX messages_history ON messages(channel_id,seq);
      CREATE INDEX messages_task ON messages(task_id,seq);
      CREATE TABLE artifacts (id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), body TEXT NOT NULL);
      CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, body TEXT NOT NULL);
      PRAGMA user_version = 1;
    `);
    if (version < 2) db.exec('CREATE TABLE aliases (alias TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES agents(name))');
    db.exec(`
      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES agents(name),
        status TEXT NOT NULL, next_run_at INTEGER, lease_until INTEGER, body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS schedules_due ON schedules(status,next_run_at);
      CREATE INDEX IF NOT EXISTS schedules_owner ON schedules(owner,status);
      CREATE TABLE IF NOT EXISTS schedule_runs (
        schedule_id TEXT NOT NULL REFERENCES schedules(id), n INTEGER NOT NULL,
        body TEXT NOT NULL, PRIMARY KEY(schedule_id,n)
      );
    `);
    if (version === 1) {
      const rows = z.array(z.object({ body: z.string() })).parse(db.prepare('SELECT body FROM agents').all());
      const names = new Map(
        rows.map((row) => {
          const agent = agentSchema.parse(JSON.parse(row.body));
          return [agent.name, agent.id];
        }),
      );
      rekeyAgents(db, names);
    }
    const columns = z.array(z.object({ name: z.string() })).parse(db.pragma('table_info(members)'));
    if (!columns.some((column) => column.name === 'delivered_seq')) {
      db.exec('ALTER TABLE members ADD COLUMN delivered_seq INTEGER NOT NULL DEFAULT 0');
      db.exec('UPDATE members SET delivered_seq=last_read_seq');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS message_deliveries (
      agent TEXT NOT NULL REFERENCES agents(name), seq INTEGER NOT NULL REFERENCES messages(seq),
      PRIMARY KEY(agent,seq)
    )`);
    db.pragma('user_version = 4');
  })();
}
