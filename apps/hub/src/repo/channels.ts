import { type Channel, channelSchema, directChannelName } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { readBody } from './json.ts';

export function channelsRepository(db: Database.Database) {
  const get = db.prepare('SELECT body FROM channels WHERE name=?');
  const byId = db.prepare('SELECT body FROM channels WHERE id=?');
  const all = db.prepare('SELECT body FROM channels ORDER BY name');
  const insert = db.prepare('INSERT INTO channels(id,name,body) VALUES (?,?,?)');
  const members = db.prepare('SELECT agent,role FROM members WHERE channel_id=? ORDER BY agent');
  const member = db.prepare('SELECT 1 FROM members WHERE channel_id=? AND agent=?');
  const add = db.prepare('INSERT OR IGNORE INTO members(channel_id,agent,role) VALUES (?,?,?)');
  const remove = db.prepare('DELETE FROM members WHERE channel_id=? AND agent=?');
  const unread = db.prepare(`SELECT count(*) AS n FROM messages m JOIN members r ON r.channel_id=m.channel_id
    WHERE r.agent=? AND m.channel_id=? AND m.seq>r.last_read_seq
      AND (m.sender<>? OR m.channel_id IN (SELECT id FROM channels WHERE name=?))`);
  function hydrate(row: unknown): Channel {
    const channel = readBody(channelSchema, row);
    channel.members = channelSchema.shape.members.parse(members.all(channel.id));
    return channel;
  }
  return {
    get(name: string) {
      const row = get.get(name);
      return row ? hydrate(row) : undefined;
    },
    byId(id: string) {
      const row = byId.get(id);
      return row ? hydrate(row) : undefined;
    },
    all: () => all.all().map(hydrate),
    insert: (channel: Channel) => insert.run(channel.id, channel.name, JSON.stringify(channel)),
    has: (id: string, agent: string) => Boolean(member.get(id, agent)),
    add: (id: string, agent: string, role: 'owner' | 'member') => add.run(id, agent, role),
    remove: (id: string, agent: string) => remove.run(id, agent),
    unread: (id: string, agent: string) =>
      z.object({ n: z.number() }).parse(unread.get(agent, id, agent, directChannelName(agent, agent))).n,
  };
}
