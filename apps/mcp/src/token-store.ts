import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const tokensSchema = z.record(z.string(), z.record(z.string(), z.string().min(32)));
export class TokenStore {
  private readonly path: string;
  private readonly warn: (text: string) => void;
  private queue: Promise<void> = Promise.resolve();
  constructor(
    home: string,
    warn: (text: string) => void = (text) => {
      process.stderr.write(`${text}\n`);
    },
  ) {
    this.path = join(home, 'tokens.json');
    this.warn = warn;
  }
  private async load() {
    let raw: string;
    try {
      raw = await readFile(this.path, 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
      throw error;
    }
    try {
      return tokensSchema.parse(JSON.parse(raw));
    } catch {
      try {
        await rename(this.path, `${this.path}.bak`);
        this.warn('agent-meetpoint: corrupt tokens.json backed up to tokens.json.bak');
      } catch {
        this.warn('agent-meetpoint: corrupt tokens.json; backup failed');
      }
      return {};
    }
  }
  async get(url: string, name: string) {
    await this.queue;
    try {
      return z
        .string()
        .min(32)
        .parse(JSON.parse(await readFile(this.sessionPath(url, name), 'utf8')));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    return (await this.load())[url]?.[name];
  }
  private sessionPath(url: string, name: string): string {
    const key = createHash('sha256')
      .update(JSON.stringify([url, name]))
      .digest('hex');
    return join(this.path, '..', `session-${key}.json`);
  }
  set(url: string, name: string, token: string): Promise<void> {
    const operation = this.queue.then(async () => {
      await mkdir(join(this.path, '..'), { recursive: true });
      const sessionPath = this.sessionPath(url, name);
      const sessionTemporary = `${sessionPath}.${randomUUID()}.tmp`;
      try {
        await writeFile(sessionTemporary, JSON.stringify(z.string().min(32).parse(token)), { mode: 0o600, flag: 'wx' });
        await rename(sessionTemporary, sessionPath);
      } finally {
        await rm(sessionTemporary, { force: true });
      }
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}
