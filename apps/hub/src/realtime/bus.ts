import type { PoolEvent } from '@agent-meetpoint/protocol';

export function createBus() {
  const listeners = new Set<(event: PoolEvent) => void>();
  return {
    subscribe(listener: (event: PoolEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish(event: PoolEvent) {
      for (const listener of listeners) listener(event);
    },
    clear() {
      listeners.clear();
    },
  };
}
export type Bus = ReturnType<typeof createBus>;
