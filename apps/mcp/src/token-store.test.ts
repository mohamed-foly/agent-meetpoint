import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { TokenStore } from './token-store.ts';

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function home() {
  const value = await mkdtemp(join(tmpdir(), 'pool-tokens-'));
  homes.push(value);
  return value;
}
it('persists tokens atomically across instances, names and URLs', async () => {
  const dir = await home();
  const store = new TokenStore(dir);
  await Promise.all([store.set('http://hub', 'codex-1', 'a'.repeat(32)), store.set('http://hub', 'claude-1', 'b'.repeat(32))]);
  await store.set('http://other', 'codex-1', 'c'.repeat(32));
  expect(await new TokenStore(dir).get('http://hub', 'codex-1')).toBe('a'.repeat(32));
  expect(await store.get('http://hub', 'claude-1')).toBe('b'.repeat(32));
  if (process.platform !== 'win32') {
    const files = await readdir(dir);
    for (const file of files) expect((await stat(join(dir, file))).mode & 0o777).toBe(0o600);
  }
});
it('backs up corrupt content, warns, and recovers', async () => {
  const dir = await home();
  await writeFile(join(dir, 'tokens.json'), '{broken');
  const warnings: string[] = [];
  const store = new TokenStore(dir, (text) => {
    warnings.push(text);
  });
  expect(await store.get('http://hub', 'codex-1')).toBeUndefined();
  expect(await readFile(join(dir, 'tokens.json.bak'), 'utf8')).toBe('{broken');
  expect(warnings).toEqual(['agent-meetpoint: corrupt tokens.json backed up to tokens.json.bak']);
  await store.set('http://hub', 'codex-1', 'a'.repeat(32));
  expect(await store.get('http://hub', 'codex-1')).toBe('a'.repeat(32));
});

it('keeps session tokens when independent MCP children write concurrently', async () => {
  const dir = await home();
  await Promise.all(
    Array.from({ length: 8 }, (_, i) => new TokenStore(dir).set('http://hub', `session-${i}`, String(i).repeat(32))),
  );
  const reader = new TokenStore(dir);
  for (let i = 0; i < 8; i++) expect(await reader.get('http://hub', `session-${i}`)).toBe(String(i).repeat(32));
});
