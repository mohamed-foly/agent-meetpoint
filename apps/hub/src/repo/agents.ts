import { type Agent, agentSchema } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { rekeyAgents } from '../db/rekey.ts';
import { readBody } from './json.ts';

export function agentsRepository(db: Database.Database) {
  const get = db.prepare('SELECT body FROM agents WHERE name = ?');
  const alias = db.prepare('SELECT agent FROM aliases WHERE alias=?');
  const aliases = db.prepare('SELECT alias FROM aliases WHERE agent=? ORDER BY alias');
  const addAlias = db.prepare('INSERT INTO aliases(alias,agent) VALUES (?,?)');
  const removeAlias = db.prepare('DELETE FROM aliases WHERE alias=? AND agent=?');
  const all = db.prepare('SELECT body FROM agents ORDER BY name');
  const hash = db.prepare('SELECT token_hash FROM agents WHERE name = ?');
  const hashes = db.prepare('SELECT name, token_hash FROM agents');
  const insert = db.prepare('INSERT INTO agents(name,token_hash,body) VALUES (?,?,?)');
  const claim = db.prepare('UPDATE agents SET token_hash=?,body=? WHERE name=?');
  const update = db.prepare('UPDATE agents SET body=? WHERE name=?');
  return {
    get(name: string): Agent | undefined {
      const resolved = z.object({ agent: z.string() }).optional().parse(alias.get(name));
      const row = get.get(name) ?? (resolved ? get.get(resolved.agent) : undefined);
      return row ? readBody(agentSchema, row) : undefined;
    },
    aliases: (name: string) =>
      z
        .array(z.object({ alias: z.string() }))
        .parse(aliases.all(name))
        .map((a) => a.alias),
    addAlias: (name: string, value: string) => addAlias.run(value, name),
    removeAlias: (name: string, value: string) => removeAlias.run(value, name),
    removeEmpty(name: string): boolean {
      const used = db
        .prepare(`SELECT 1 FROM members WHERE agent=?
        UNION ALL SELECT 1 FROM messages WHERE sender=?
        UNION ALL SELECT 1 FROM aliases WHERE agent=?
        UNION ALL SELECT 1 FROM channels WHERE json_extract(body,'$.createdBy')=?
        UNION ALL SELECT 1 FROM tasks WHERE json_extract(body,'$.requester')=? OR json_extract(body,'$.assignee')=?
        UNION ALL SELECT 1 FROM schedules WHERE owner=? LIMIT 1`)
        .get(name, name, name, name, name, name, name);
      if (used) return false;
      db.prepare('DELETE FROM agents WHERE name=?').run(name);
      return true;
    },
    rekey: (old: string, next: string) => rekeyAgents(db, new Map([[old, next]])),
    all: () => all.all().map((row) => readBody(agentSchema, row)),
    hash: (name: string) => z.object({ token_hash: z.string() }).parse(hash.get(name)).token_hash,
    hashes: () => z.array(z.object({ name: z.string(), token_hash: z.string() })).parse(hashes.all()),
    insert: (agent: Agent, tokenHash: string) => insert.run(agent.name, tokenHash, JSON.stringify(agent)),
    claim: (agent: Agent, tokenHash: string) => claim.run(tokenHash, JSON.stringify(agent), agent.name),
    update: (agent: Agent) => update.run(JSON.stringify(agent), agent.name),
  };
}
