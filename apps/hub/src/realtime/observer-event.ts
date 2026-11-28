import { isSelfDirectChannel, type PoolEvent } from '@agent-meetpoint/protocol';

// Keep message events for transport consumers (including self-note reminders).
// Only channel-list events are hidden from the observer directory projection.
export function observerEvent(event: PoolEvent): boolean {
  if (event.type === 'channel.created') return !isSelfDirectChannel(event.payload.name);
  if (event.type === 'channel.member') return !isSelfDirectChannel(event.payload.channel);
  return true;
}
