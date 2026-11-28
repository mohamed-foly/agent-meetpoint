import type { Agent } from '@agent-meetpoint/protocol';
import { IdentityGlyph, useAgentAppearance } from './visualIdentity.tsx';

export function AgentAvatar({ agent, small = false }: { agent: Agent; small?: boolean }) {
  const appearance = useAgentAppearance(agent.name, agent.kind);
  return (
    <span className={`agent-avatar identity-${appearance.color}${small ? ' avatar-small' : ''}`} aria-hidden="true">
      <IdentityGlyph name={appearance.icon} size={small ? 20 : 24} />
      <span className={`avatar-presence ${agent.presence}`} />
    </span>
  );
}
