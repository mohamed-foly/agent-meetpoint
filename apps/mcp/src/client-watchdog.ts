/** A protocol ping tests the actual MCP client, even when its old stdin stayed open. */
export function createClientWatchdog(options: {
  intervalMs: number;
  ping: (signal: AbortSignal) => Promise<unknown>;
  onLost: () => void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  function arm() {
    if (controller.signal.aborted) return;
    timer = setTimeout(() => {
      timer = undefined;
      void probe();
    }, options.intervalMs);
    timer.unref();
  }
  async function probe() {
    try {
      await options.ping(controller.signal);
      arm();
    } catch {
      if (!controller.signal.aborted) {
        controller.abort();
        options.onLost();
      }
    }
  }
  return {
    start() {
      if (!timer && !controller.signal.aborted) arm();
    },
    close() {
      controller.abort();
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}
