import type { MessageDelivery, PoolEvent } from '@agent-meetpoint/protocol';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { usabilitySnapshot } from '../../tests/fixture.ts';
import { AgentDrawer } from '../views/AgentDrawer.tsx';
import { DeliveryStatus } from '../views/DeliveryStatus.tsx';
import { deliveryLabel, mergeDeliveries } from './deliveries.ts';
import { emptyState, fromSnapshot, reduceEvent } from './store.ts';

const receipt: MessageDelivery = { seq: 1, agent: 'codex-1', channel: 'general', delivered: false, read: false };
const event = (seq: number, deliveries: MessageDelivery[]): PoolEvent => ({
  seq,
  at: seq,
  type: 'message.delivery',
  payload: { deliveries },
});

describe('per-recipient message delivery', () => {
  it('merges by message seq AND agent without mutating earlier receipts', () => {
    const initial = mergeDeliveries({}, [
      receipt,
      { ...receipt, agent: 'owner', read: true, delivered: true },
      { ...receipt, seq: 2 },
    ]);
    const before = structuredClone(initial);
    const next = mergeDeliveries(initial, [{ ...receipt, delivered: true }]);
    expect(initial).toEqual(before);
    expect(next[1]?.['codex-1']).toMatchObject({ delivered: true, read: false });
    expect(next[1]?.owner).toBe(initial[1]?.owner);
    expect(next[2]).toBe(initial[2]);
    expect(mergeDeliveries(next, [{ ...receipt, delivered: true }])).toBe(next);
  });

  it('restores receipts from snapshot events, with current snapshot values taking priority', () => {
    const snapshot = usabilitySnapshot();
    snapshot.events.push(
      event(6, [
        { ...receipt, delivered: true },
        { ...receipt, seq: 3, agent: 'owner' },
      ]),
    );
    snapshot.lastEventSeq = 6;
    const state = fromSnapshot(snapshot);
    expect(state.deliveries[1]?.['codex-1']).toEqual(receipt);
    expect(state.deliveries[3]?.owner?.delivered).toBe(false);
    expect(state.deliveries[1]?.owner?.read).toBe(true);
    expect(fromSnapshot({ ...snapshot, deliveries: undefined }).deliveries[1]?.['codex-1']?.delivered).toBe(true);
    expect(emptyState().deliveries).toEqual({});
  });

  it('applies delivery and read updates live, ignoring duplicate or stale event sequences', () => {
    const initial = fromSnapshot(usabilitySnapshot());
    const delivered = reduceEvent(initial, event(6, [{ ...receipt, delivered: true }]));
    const readEvent = event(7, [{ ...receipt, delivered: true, read: true }]);
    const read = reduceEvent(delivered, readEvent);
    expect(initial.deliveries[1]?.['codex-1']?.delivered).toBe(false);
    expect(delivered.deliveries[1]?.['codex-1']?.read).toBe(false);
    expect(read.deliveries[1]?.['codex-1']?.read).toBe(true);
    expect(read.deliveries[1]?.owner).toBe(initial.deliveries[1]?.owner);
    expect(reduceEvent(read, readEvent)).toBe(read);
    expect(reduceEvent(read, event(6, [receipt]))).toBe(read);
  });

  it('preserves receipts arriving before their message and removes them when that message is evicted', () => {
    let state = reduceEvent(emptyState(), event(1, [receipt]));
    const message = usabilitySnapshot().messages[0];
    if (!message) throw new Error('Missing fixture message');
    for (let index = 1; index <= 501; index++) {
      state = reduceEvent(state, {
        seq: index + 1,
        at: index,
        type: 'message.created',
        payload: { ...message, seq: index, messageId: `message-${index}` },
      });
      if (index === 1) expect(state.deliveries[1]?.['codex-1']).toEqual(receipt);
    }
    expect(state.messages).toHaveLength(500);
    expect(state.deliveries[1]).toBeUndefined();
  });

  it('renders each recipient and its state as text, with read taking precedence', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const html = renderToStaticMarkup(createElement(DeliveryStatus, { seq: 1, state }));
    expect(html).toContain('codex-1');
    expect(html).toContain('unacknowledged');
    expect(html).toContain('codex-2');
    expect(html).toContain('delivered');
    expect(html).toContain('owner');
    expect(html).toContain('read');
    expect(deliveryLabel({ ...receipt, read: true })).toBe('read');
    const unknown = renderToStaticMarkup(createElement(DeliveryStatus, { seq: 999, state }));
    expect(unknown).toContain('not reported');
    expect(unknown).not.toContain('unacknowledged');
    const drawer = renderToStaticMarkup(createElement(AgentDrawer, { name: 'claude-lead', state, onClose: () => undefined }));
    expect(drawer).toContain('data-message-seq="2"');
    expect(drawer).toContain('Recipient delivery status');
    expect(drawer).toContain('unacknowledged');
  });
});
