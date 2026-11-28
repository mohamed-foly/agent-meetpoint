import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { relativeTime } from './AgentMeta.tsx';
import { iconPath } from './Icon.tsx';
import { agentLabel, channelLabel, isDerivedLabel } from './labels.ts';
import { identityAsset, useAgentAppearance } from './visualIdentity.tsx';

export function GraphNode({
  id,
  name,
  state,
  onSelect,
  onFocus,
  onHover,
  onMove,
  dragging = false,
  dimmed = false,
  highlighted = false,
  labelChars = 32,
  activityChars = 40,
}: {
  id: string;
  name: string;
  state: PoolState;
  onSelect: (name: string) => void;
  onFocus: () => void;
  onHover?: (id: string | null) => void;
  onMove?: (id: string, dx: number, dy: number) => void;
  dragging?: boolean;
  dimmed?: boolean;
  highlighted?: boolean;
  labelChars?: number;
  activityChars?: number;
  compact?: boolean;
}) {
  const isChannel = id.startsWith('#') || (!state.agents[name] && Boolean(state.channels[name]));
  const agent = isChannel ? undefined : state.agents[name];
  const channel = isChannel ? state.channels[name] : undefined;
  const maskId = useId();
  const appearance = useAgentAppearance(name, agent?.kind ?? 'other');
  const fullLabel = agent ? agentLabel(name, state) : channelLabel(name, state);
  const fullActivity =
    agent?.presence === 'offline'
      ? `Offline · last seen ${agent.lastSeenAt == null ? 'not reported' : relativeTime(agent.lastSeenAt, Date.now())}`
      : agent
        ? agent.activity?.trim()
          ? agent.activity
          : 'Activity not reported'
        : channel
          ? `${channel.members.length} members · ${channel.visibility}`
          : 'Activity not reported';
  const labelElement = useRef<SVGTextElement>(null);
  const activityElement = useRef<SVGTextElement>(null);
  const [{ label, activity }, setLines] = useState(() => ({
    label: fullLabel.slice(0, labelChars),
    activity: fullActivity.slice(0, activityChars),
  }));
  useLayoutEffect(() => {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const shorten = (element: SVGTextElement | null, value: string, max: number) => {
      if (!context || !element) return value.slice(0, max);
      context.font = getComputedStyle(element).font;
      let line = value.slice(0, max);
      let clipped = line.length < value.length;
      while (line.length && context.measureText(line + (clipped ? '…' : '')).width > 146) {
        line = line.slice(0, -1);
        clipped = true;
      }
      return line + (clipped ? '…' : '');
    };
    const label = shorten(labelElement.current, fullLabel, labelChars);
    const activity = shorten(activityElement.current, fullActivity, activityChars);
    setLines((current) => (current.label === label && current.activity === activity ? current : { label, activity }));
  }, [fullLabel, fullActivity, labelChars, activityChars]);
  // The full visible name precedes extra context, including when a label is shortened.
  const accessibleName = `${label} ${activity}. ${agent ? `${agent.presence} ${agent.kind} agent${isDerivedLabel(agent) ? '. Derived label' : ''}` : `${channel?.visibility ?? ''} channel`}${label !== fullLabel ? `. ${fullLabel}` : ''}${activity !== fullActivity ? `. ${fullActivity}` : ''}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: An SVG group keeps this spatial graph node keyboard-operable.
    <g
      data-node={id}
      role="button"
      tabIndex={0}
      aria-label={accessibleName}
      className={`graph-node ${agent ? `kind-${agent.kind} ${agent.presence} identity-${appearance.color}` : 'channel-node'}${dimmed ? ' is-dimmed' : ''}${highlighted ? ' is-highlighted' : ''}${dragging ? ' is-dragging' : ''}`}
      onKeyDown={(event) => {
        const directions: Record<string, [number, number]> = {
          ArrowLeft: [-20, 0],
          ArrowRight: [20, 0],
          ArrowUp: [0, -20],
          ArrowDown: [0, 20],
        };
        const direction = directions[event.key];
        if (event.shiftKey && direction && onMove) {
          event.preventDefault();
          onMove(id, direction[0], direction[1]);
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(agent ? name : `#${name}`);
        }
      }}
      onFocus={(event) => {
        event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        onFocus();
        onHover?.(id);
      }}
      onBlur={() => onHover?.(null)}
      onMouseEnter={() => onHover?.(id)}
      onMouseLeave={() => onHover?.(null)}
    >
      <title>{`${fullLabel}${agent ? ` · ${agent.kind} · ${agent.presence} · ${agent.name}` : ` · ${channel?.visibility} channel`}${fullActivity ? ` · ${fullActivity}` : ''}`}</title>
      <rect className="node-focus-ring" x="-114" y="-40" width="228" height="80" rx="14" />
      <rect className="node-surface" x="-110" y="-36" width="220" height="72" rx="10" />
      <rect className="node-icon-bg" x="-96" y="-18" width="36" height="36" rx="9" />
      <g className="node-glyph" transform="translate(-78 0)">
        {agent ? (
          identityAsset[appearance.icon] ? (
            <>
              <mask id={maskId} maskUnits="userSpaceOnUse" x="-16" y="-16" width="32" height="32" style={{ maskType: 'alpha' }}>
                <image href={identityAsset[appearance.icon]} x="-16" y="-16" width="32" height="32" />
              </mask>
              <rect x="-16" y="-16" width="32" height="32" fill="currentColor" stroke="none" mask={`url(#${maskId})`} />
            </>
          ) : (
            <path d={iconPath(appearance.icon)} transform="translate(-11 -11) scale(0.9167)" />
          )
        ) : channel?.visibility === 'private' ? (
          <>
            <rect x="-7" y="-1" width="14" height="11" rx="2" />
            <path d="M-4-1v-5a4 4 0 0 1 8 0v5" />
          </>
        ) : (
          <path d="M-3-10l-4 20M7-10L3 10M-10-4h21M-11 5h21" />
        )}
      </g>
      {agent && (
        <circle className={`node-presence ${agent.presence}`} cx="101" cy="-27" r="4">
          <title>{agent.presence}</title>
        </circle>
      )}
      <text ref={labelElement} className="node-name" x="-48" y="-4">
        {label}{' '}
      </text>
      <text ref={activityElement} className="node-activity" x="-48" y="15">
        {activity}
      </text>
    </g>
  );
}
