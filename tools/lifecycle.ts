import type { EventEmitter } from 'node:events';

/** Every catchable exit path uses one shutdown; abrupt death is handled by pipe EOF. */
export function installShutdown(events: EventEmitter, stop: (code: number) => void, log: (text: string) => void) {
  let closing = false;
  const shutdown = (code = 0) => {
    if (closing) return;
    closing = true;
    stop(code);
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) events.on(signal, () => shutdown(0));
  for (const event of ['uncaughtException', 'unhandledRejection'])
    events.on(event, (error: unknown) => {
      log(error instanceof Error ? error.message : String(error));
      shutdown(1);
    });
  events.on('exit', () => shutdown(0));
  return shutdown;
}
