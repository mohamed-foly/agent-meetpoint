import { type Schedule, type ScheduleRun, scheduleRunSchema, scheduleSchema } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { readBody } from './json.ts';

export function schedulesRepository(db: Database.Database) {
  const get = db.prepare('SELECT body FROM schedules WHERE id=?');
  const insert = db.prepare('INSERT INTO schedules(id,owner,status,next_run_at,lease_until,body) VALUES (?,?,?,?,?,?)');
  const update = db.prepare('UPDATE schedules SET owner=?,status=?,next_run_at=?,lease_until=?,body=? WHERE id=?');
  const list = db.prepare(`SELECT body FROM schedules WHERE owner=? AND (?='all' OR status='pending')
    ORDER BY CASE WHEN ?='all' THEN -json_extract(body,'$.createdAt') ELSE next_run_at END, id LIMIT ?`);
  const pending = db.prepare("SELECT count(*) AS n FROM schedules WHERE owner=? AND status='pending'");
  const allPending = db.prepare("SELECT body FROM schedules WHERE status='pending' ORDER BY next_run_at,id");
  const due = db.prepare(`SELECT body FROM schedules WHERE (status='pending' AND next_run_at<=?)
    OR (status='running' AND lease_until<=?) ORDER BY next_run_at,id LIMIT 1`);
  const next = db.prepare(`SELECT min(CASE WHEN status='pending' THEN next_run_at ELSE lease_until END) AS at
    FROM schedules WHERE status IN ('pending','running')`);
  const getRun = db.prepare('SELECT body FROM schedule_runs WHERE schedule_id=? AND n=?');
  const putRun = db.prepare(
    'INSERT INTO schedule_runs(schedule_id,n,body) VALUES (?,?,?) ON CONFLICT(schedule_id,n) DO UPDATE SET body=excluded.body',
  );
  return {
    get(id: string) {
      const row = get.get(id);
      return row ? readBody(scheduleSchema, row) : undefined;
    },
    insert: (schedule: Schedule) =>
      insert.run(schedule.id, schedule.owner, schedule.status, schedule.nextRunAt, schedule.leaseUntil, JSON.stringify(schedule)),
    update: (schedule: Schedule) =>
      update.run(schedule.owner, schedule.status, schedule.nextRunAt, schedule.leaseUntil, JSON.stringify(schedule), schedule.id),
    list: (owner: string, status: 'pending' | 'all', limit: number) =>
      list.all(owner, status, status, limit).map((row) => readBody(scheduleSchema, row)),
    pendingCount: (owner: string) => z.object({ n: z.number() }).parse(pending.get(owner)).n,
    allPending: () => allPending.all().map((row) => readBody(scheduleSchema, row)),
    due(now: number) {
      const row = due.get(now, now);
      return row ? readBody(scheduleSchema, row) : undefined;
    },
    nextWakeAt: () => z.object({ at: z.number().nullable() }).parse(next.get()).at,
    run(id: string, n = 1) {
      const row = getRun.get(id, n);
      return row ? readBody(scheduleRunSchema, row) : undefined;
    },
    saveRun: (run: ScheduleRun) => putRun.run(run.scheduleId, run.n, JSON.stringify(run)),
  };
}
