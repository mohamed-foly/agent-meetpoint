import { deliveryLabel } from '../data/deliveries.ts';
import type { PoolState } from '../data/store.ts';
import { Icon } from './Icon.tsx';
import { agentLabel } from './labels.ts';

export function DeliveryStatus({ seq, state }: { seq: number; state: PoolState }) {
  const recipients = Object.values(state.deliveries[seq] ?? {}).sort((a, b) =>
    agentLabel(a.agent, state).localeCompare(agentLabel(b.agent, state)),
  );
  if (!recipients.length)
    return (
      <p className="delivery-unknown">
        <Icon name="info" />
        Recipient delivery not reported yet.
      </p>
    );
  return (
    <ul className="delivery-status" aria-label="Recipient delivery status">
      {recipients.map((receipt) => {
        const label = deliveryLabel(receipt);
        const description = receipt.read
          ? 'Read acknowledgement received'
          : receipt.delivered
            ? 'Delivered; no read acknowledgement yet'
            : 'Delivery has not been acknowledged';
        return (
          <li key={receipt.agent}>
            <span title={receipt.agent}>{agentLabel(receipt.agent, state)}</span>
            <span className={`delivery-label delivery-${label}`} title={description}>
              <Icon name={receipt.read ? 'check-circle' : receipt.delivered ? 'check' : 'clock'} />
              {receipt.read ? 'Read acknowledged' : receipt.delivered ? 'Delivered, unread' : 'Unacknowledged'}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
