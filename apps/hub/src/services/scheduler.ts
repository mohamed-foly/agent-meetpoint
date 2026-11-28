import type { Context } from './context.ts';
import type { Schedules } from './schedules.ts';

export function createScheduler(ctx: Context, schedules: Schedules, warn: (text: string) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = true;
  let firing = false;
  function arm() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (stopped || firing) return;
    const at = schedules.nextWakeAt();
    if (at === null) return;
    timer = setTimeout(fire, Math.min(60_000, Math.max(0, at - ctx.now())));
    timer.unref();
  }
  function fire() {
    timer = undefined;
    if (stopped) return;
    firing = true;
    try {
      let schedule = schedules.claimDue();
      while (schedule && !stopped) {
        schedules.deliver(schedule.id);
        schedules.finish(schedule.id);
        schedule = schedules.claimDue();
      }
    } catch {
      warn('Scheduler dispatch failed; durable running schedules will be recovered after their lease expires');
    } finally {
      firing = false;
      arm();
    }
  }
  const unsubscribe = ctx.bus.subscribe((event) => {
    if (event.type.startsWith('schedule.')) arm();
  });
  return {
    start() {
      stopped = false;
      arm();
    },
    close() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      unsubscribe();
    },
  };
}
