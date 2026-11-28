import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { portsSchema } from '@agent-meetpoint/protocol';
import { z } from 'zod';
import { loadPoolEnv } from '../../../packages/protocol/src/env.ts';
import { Codex, codexUrlSchema, Rpc, webSocketWire } from './codex.ts';
import { sharedHub } from './hub.ts';
import { observe } from './observer.ts';
import { SharedBridge } from './shared.ts';

const log = (text: string) => {
  process.stderr.write(`${text}\n`);
};
async function main() {
  loadPoolEnv();
  const ports = portsSchema.parse(process.env);
  const { values } = parseArgs({
    options: {
      codex: { type: 'string', default: `ws://127.0.0.1:${ports.CODEX_PORT}` },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  const codexUrl = codexUrlSchema.parse(values.codex);
  const url = z
    .url()
    .refine((s) => {
      const u = new URL(s);
      return (
        ['http:', 'https:'].includes(u.protocol) &&
        ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) &&
        !u.username &&
        !u.password
      );
    })
    .parse(
      process.env.AGENTS_POOL_URL ?? `http://127.0.0.1:${process.env.HUB_PORT ?? process.env.AGENTS_POOL_PORT ?? ports.HUB_PORT}`,
    );
  const token = z.string().min(1).optional().parse(process.env.AGENTS_POOL_ADMIN_TOKEN);
  const controller = new AbortController();
  const { signal } = controller;
  const hub = sharedHub(url, token, signal);
  const bridge = new SharedBridge(hub, log, values['dry-run']);
  let current: Rpc | undefined;
  const stop = () => {
    controller.abort();
    current?.close();
    bridge.stop();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  async function appServer() {
    let backoff = 1000;
    while (!signal.aborted) {
      try {
        log(`Connecting to Codex ${codexUrl}`);
        const rpc = new Rpc(webSocketWire(codexUrl));
        current = rpc;
        const codex = new Codex(rpc);
        rpc.onPrivacyViolation = (error) => {
          log(error.message);
          process.exitCode = 1;
          stop();
        };
        const closed = new Promise<void>((resolve) => {
          rpc.onClose = resolve;
        });
        let quotaWrites = Promise.resolve();
        codex.onQuota = (quota) => {
          quotaWrites = quotaWrites
            .then(() => hub.quota(quota))
            .catch((error: unknown) => log(error instanceof Error ? error.message : 'Quota update failed'));
        };
        await rpc.initialize();
        bridge.attach(rpc, codex);
        await codex.readQuota().catch((error: unknown) => log(error instanceof Error ? error.message : 'Quota read failed'));
        const loadedCount = await bridge.discover();
        log(`Connected to Codex ${codexUrl}; loaded threads: ${loadedCount}`);
        backoff = 1000;
        await closed;
      } catch (error) {
        if (!signal.aborted) log(error instanceof Error ? error.message : 'Codex connection failed');
      } finally {
        current?.close();
        current = undefined;
        await bridge.disconnect();
      }
      if (!signal.aborted) await delay(backoff, undefined, { signal }).catch(() => {});
      backoff = Math.min(backoff * 2, 30000);
    }
  }
  try {
    await Promise.all([
      appServer(),
      observe({
        url,
        token,
        signal,
        snapshot: (snapshot) => bridge.snapshot(snapshot),
        event: (event) => bridge.event(event),
        log,
      }),
    ]);
  } finally {
    stop();
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
main().catch((error: unknown) => {
  log(error instanceof Error ? error.message : 'Bridge failed');
  process.exitCode = 1;
});
