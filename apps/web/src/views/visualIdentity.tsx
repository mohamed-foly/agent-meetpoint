import type { Agent } from '@agent-meetpoint/protocol';
import { useState, useSyncExternalStore } from 'react';
import { Icon, type IconName } from './Icon.tsx';

const icons = [
  { name: 'terminal', label: 'Code' },
  { name: 'search', label: 'Research' },
  { name: 'tasks', label: 'Review' },
  { name: 'network', label: 'Coordinator' },
  { name: 'overview', label: 'Design' },
  { name: 'activity', label: 'Monitor' },
  { name: 'calendar', label: 'Planning' },
  { name: 'users', label: 'People' },
] satisfies { name: IconName; label: string }[];
export const identityAsset: Partial<Record<IconName, string>> = Object.fromEntries(
  icons.map(({ name, label }) => [name, `/brand/avatars/${label.toLowerCase()}-light.svg`]),
);
export function IdentityGlyph({ name, size = 20 }: { name: IconName; size?: number }) {
  const asset = identityAsset[name];
  return asset ? (
    <span aria-hidden="true" className="identity-glyph" style={{ width: size, height: size, maskImage: `url(${asset})` }} />
  ) : (
    <Icon name={name} size={size} />
  );
}
const colors = ['violet', 'teal', 'blue', 'amber', 'rose', 'slate'] as const;
export type IdentityColor = (typeof colors)[number];
export interface AgentAppearance {
  icon: IconName;
  color: IdentityColor;
}
const prefix = 'agents-pool-identity:';
const memory = new Map<string, string | null>();
const defaultAppearance: Record<Agent['kind'], AgentAppearance> = {
  claude: { icon: 'network', color: 'amber' },
  codex: { icon: 'terminal', color: 'teal' },
  human: { icon: 'users', color: 'violet' },
  script: { icon: 'activity', color: 'blue' },
  other: { icon: 'overview', color: 'slate' },
};
export function readAppearance(name: string): string | null {
  if (memory.has(name)) return memory.get(name) ?? null;
  try {
    return localStorage.getItem(prefix + name);
  } catch {
    return null;
  }
}
export function subscribeAppearance(callback: () => void) {
  const onStorage = (event: StorageEvent) => {
    try {
      if (event.storageArea && event.storageArea !== localStorage) return;
    } catch {
      return;
    }
    if (event.key === null) memory.clear();
    else if (event.key.startsWith(prefix)) memory.delete(event.key.slice(prefix.length));
    else return;
    callback();
  };
  window.addEventListener('agents-pool-appearance', callback);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('agents-pool-appearance', callback);
    window.removeEventListener('storage', onStorage);
  };
}
export function parseAppearance(value: string | null, kind: Agent['kind']): AgentAppearance {
  if (value) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (typeof parsed === 'object' && parsed !== null && 'icon' in parsed && 'color' in parsed) {
        const icon = icons.find((item) => item.name === parsed.icon)?.name;
        const color = colors.find((item) => item === parsed.color);
        if (icon && color) return { icon, color };
      }
    } catch {
      /* Ignore invalid local preferences without affecting the agent. */
    }
  }
  return defaultAppearance[kind];
}
export function useAgentAppearance(name: string, kind: Agent['kind']): AgentAppearance {
  const raw = useSyncExternalStore(
    subscribeAppearance,
    () => readAppearance(name),
    () => null,
  );
  return parseAppearance(raw, kind);
}
export function saveAppearance(name: string, appearance: AgentAppearance | null): boolean {
  let durable = true;
  const value = appearance ? JSON.stringify(appearance) : null;
  try {
    if (value) localStorage.setItem(prefix + name, value);
    else localStorage.removeItem(prefix + name);
    memory.delete(name);
  } catch {
    durable = false;
    memory.set(name, value);
  }
  window.dispatchEvent(new Event('agents-pool-appearance'));
  return durable;
}
export function AppearancePicker({ agent }: { agent: Agent }) {
  const appearance = useAgentAppearance(agent.name, agent.kind);
  const [notice, setNotice] = useState('');
  const update = (value: AgentAppearance | null) =>
    setNotice(
      saveAppearance(agent.name, value)
        ? value
          ? 'Visual identity saved in this browser.'
          : 'Default identity restored.'
        : 'Applied for this session. Browser storage is unavailable.',
    );
  return (
    <div className="appearance-picker">
      <p>
        A familiar symbol helps you find this session quickly. Your choice follows this agent across the directory and network.
      </p>
      <fieldset>
        <legend>Icon</legend>
        <div className="identity-icon-grid">
          {icons.map((icon) => (
            <button
              key={icon.name}
              type="button"
              className={`identity-choice identity-${appearance.color}`}
              aria-label={`${icon.label} icon`}
              aria-pressed={appearance.icon === icon.name}
              title={icon.label}
              onClick={() => update({ ...appearance, icon: icon.name })}
            >
              <IdentityGlyph name={icon.name} size={24} />
              <span>{icon.label}</span>
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Color</legend>
        <div className="identity-color-grid">
          {colors.map((color) => (
            <button
              key={color}
              type="button"
              className={`identity-color-choice identity-${color}`}
              aria-pressed={appearance.color === color}
              aria-label={`${color} color`}
              title={color}
              onClick={() => update({ ...appearance, color })}
            >
              <span>{appearance.color === color && <Icon name="check" size={15} />}</span>
              <small>{color}</small>
            </button>
          ))}
        </div>
      </fieldset>
      <div className="appearance-footer">
        <small>Saved on this browser only.</small>
        <button type="button" className="text-button" onClick={() => update(null)}>
          Reset appearance
        </button>
      </div>
      <p className="appearance-feedback" role="status">
        {notice}
      </p>
    </div>
  );
}
