import { expect, it } from 'vitest';
import { observerEvent } from './observer-event.ts';

it('filters self-note membership events while preserving transport message events', () => {
  expect(
    observerEvent({ type: 'channel.member', seq: 1, at: 0, payload: { channel: 'dm:one+one', agent: 'one', change: 'joined' } }),
  ).toBe(false);
  expect(
    observerEvent({ type: 'channel.member', seq: 2, at: 0, payload: { channel: 'dm:one+two', agent: 'one', change: 'joined' } }),
  ).toBe(true);
  expect(
    observerEvent({
      type: 'message.created',
      seq: 3,
      at: 0,
      payload: {
        messageId: 'message-1',
        contextId: 'channel-1',
        taskId: null,
        role: 'ROLE_AGENT',
        parts: [{ text: 'reminder' }],
        metadata: null,
        seq: 1,
        channel: 'dm:one+one',
        from: 'one',
        replyTo: null,
        createdAt: 0,
      },
    }),
  ).toBe(true);
});
