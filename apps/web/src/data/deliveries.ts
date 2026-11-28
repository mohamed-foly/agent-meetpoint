import type { MessageDelivery } from '@agent-meetpoint/protocol';

export type DeliveryIndex = Record<number, Record<string, MessageDelivery>>;

/** Upsert each recipient's complete receipt; message seq and event seq are different cursors. */
export function mergeDeliveries(current: DeliveryIndex, incoming: readonly MessageDelivery[]): DeliveryIndex {
  let next = current;
  for (const receipt of incoming) {
    const previous = next[receipt.seq]?.[receipt.agent];
    if (previous?.delivered === receipt.delivered && previous.read === receipt.read && previous.channel === receipt.channel)
      continue;
    next = { ...next, [receipt.seq]: { ...next[receipt.seq], [receipt.agent]: receipt } };
  }
  return next;
}

export function deliveryLabel(receipt: MessageDelivery): 'read' | 'delivered' | 'unacknowledged' {
  return receipt.read ? 'read' : receipt.delivered ? 'delivered' : 'unacknowledged';
}
