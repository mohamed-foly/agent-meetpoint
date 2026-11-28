import type { SessionIdentity } from '@agent-meetpoint/protocol';

/** Scope ownership to the authenticated canonical agent and actual host/client session. */
export function clientSessionKey(agent: string, identity: SessionIdentity): string | undefined {
  const id = identity.sessionId ?? identity.threadId;
  return identity.host && id ? JSON.stringify([agent, identity.host.toLowerCase(), identity.client, id]) : undefined;
}

export function createSessionRegistry() {
  const owners = new Map<string, { identity: SessionIdentity; connectionId: string; retire?: () => void }>();
  return {
    claim(agent: string, identity: SessionIdentity, connectionId: string, retire: () => void): boolean {
      const key = clientSessionKey(agent, identity);
      if (!key) return true; // Legacy clients without an actual session key cannot safely be merged.
      const previous = owners.get(key);
      if (previous?.connectionId === connectionId) {
        owners.set(key, { identity, connectionId, retire });
        return true;
      }
      if (
        previous &&
        (previous.identity.startedAt > identity.startedAt ||
          (previous.identity.startedAt === identity.startedAt && previous.identity.pid > identity.pid))
      ) {
        retire();
        return false;
      }
      owners.set(key, { identity, connectionId, retire });
      previous?.retire?.();
      return true;
    },
    release(agent: string, identity: SessionIdentity, connectionId: string) {
      const key = clientSessionKey(agent, identity);
      const owner = key ? owners.get(key) : undefined;
      // Retain the newest process generation so a stale reconnect cannot take over.
      if (owner?.connectionId === connectionId) delete owner.retire;
    },
  };
}
