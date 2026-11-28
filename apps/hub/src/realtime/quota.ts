import type { Quota } from '@agent-meetpoint/protocol';

export function quotaAt(quota: Quota, now: number): Quota {
  const resets = [quota.resetsAt, quota.secondaryResetsAt].filter((at) => at !== undefined && at !== null);
  return { ...quota, stale: resets.some((at) => at <= now) };
}
