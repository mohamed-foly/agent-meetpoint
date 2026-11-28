import { type Artifact, type Task, taskSchema } from '@agent-meetpoint/protocol';
import type Database from 'better-sqlite3';
import { readBody } from './json.ts';

export function tasksRepository(db: Database.Database) {
  const get = db.prepare('SELECT body FROM tasks WHERE id=?');
  const all = db.prepare('SELECT body FROM tasks ORDER BY rowid DESC');
  const insert = db.prepare('INSERT INTO tasks(id,channel_id,body) VALUES (?,?,?)');
  const update = db.prepare('UPDATE tasks SET body=? WHERE id=?');
  const artifact = db.prepare('INSERT INTO artifacts(id,task_id,body) VALUES (?,?,?)');
  return {
    get(id: string) {
      const row = get.get(id);
      return row ? readBody(taskSchema, row) : undefined;
    },
    all: () => all.all().map((row) => readBody(taskSchema, row)),
    insert: (task: Task) => insert.run(task.id, task.contextId, JSON.stringify(task)),
    update: (task: Task) => update.run(JSON.stringify(task), task.id),
    artifact: (id: string, value: Artifact) => artifact.run(value.artifactId, id, JSON.stringify(value)),
  };
}
