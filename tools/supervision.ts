import type { EventEmitter } from 'node:events';
import type { DevChild } from '../packages/protocol/src/schemas.ts';
import { installShutdown } from './lifecycle.ts';

export interface OwnedProcess {
  identity: DevChild;
  endInput(): void;
  exited: Promise<void>;
  alive(): boolean;
}

/** Injected process handles and signal function make the watchdog testable without launching services. */
export function createSupervision(deps: {
  events: EventEmitter;
  pipe: EventEmitter;
  children: () => OwnedProcess[];
  kill: (pid: number) => void;
  finish: (code: number) => void;
  grace: () => Promise<void>;
  log: (text: string) => void;
}) {
  let result: Promise<void> | undefined;
  const shutdown = (code: number) => {
    if (result) return result;
    result = Promise.resolve().then(async () => {
      const children = deps.children();
      for (const child of children) child.endInput();
      await Promise.race([Promise.all(children.map((child) => child.exited)), deps.grace()]);
      for (const child of [...children].reverse())
        if (child.alive()) {
          try {
            deps.kill(child.identity.pid);
          } catch {
            /* Child exited while shutting down. */
          }
        }
      await Promise.race([Promise.all(children.map((child) => child.exited)), deps.grace()]);
      deps.finish(children.some((child) => child.alive()) ? 1 : code);
    });
    return result;
  };
  const stop = installShutdown(
    deps.events,
    (code) => {
      void shutdown(code);
    },
    deps.log,
  );
  deps.pipe.once('end', () => stop(0));
  deps.pipe.once('close', () => stop(0));
  return { shutdown, stop };
}
