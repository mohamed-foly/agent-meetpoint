import { type PointerEvent, useEffect, useId, useRef, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { GraphNode } from './GraphNode.tsx';
import { fitNodes, gridLayout } from './graphLayout.ts';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel } from './labels.ts';
import { isOpen, stateLabel } from './shared.ts';
import './network.css';

interface Node {
  x: number;
  y: number;
  anchorX: number;
  anchorY: number;
  id: string;
  name: string;
  channel: boolean;
  halfWidth: number;
  top: number;
  bottom: number;
}
interface Edge {
  id: string;
  source: string;
  target: string;
  task?: string;
  label: string;
  offset?: number;
}
interface Pulse {
  start: number;
  segments: { id: string; reverse: boolean }[];
  dot: SVGCircleElement;
}

export function NetworkGraph({
  state,
  paused,
  reduced,
  onSelect,
  onTogglePause,
}: {
  state: PoolState;
  paused: boolean;
  reduced: boolean;
  onSelect: (name: string) => void;
  onTogglePause?: () => void;
}) {
  const controlsId = useId();
  const section = useRef<HTMLElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const viewportElement = useRef<HTMLDivElement>(null);
  const world = useRef<SVGGElement>(null);
  const pulseLayer = useRef<SVGGElement>(null);
  const nodes = useRef(new Map<string, Node>());
  const pulses = useRef<Pulse[]>([]);
  const paths = useRef(new Map<string, { element: SVGPathElement; length?: number }>());
  const drawFrame = useRef(0);
  const seen = useRef(state.lastEventSeq);
  const transform = useRef({ x: 0, y: 0, scale: 1 });
  const previousLayoutKey = useRef('');
  const draw = useRef<() => void>(() => {});
  const animatePulses = useRef<() => void>(() => {});
  const drag = useRef<{ id: string | null; pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [fullscreenError, setFullscreenError] = useState('');
  const [viewport, setViewport] = useState({ width: 900, height: 530 });
  const [showOffline, setShowOffline] = useState(false);
  const [showClosedTasks, setShowClosedTasks] = useState(false);
  const [limit, setLimit] = useState(40);
  const [zoom, setZoom] = useState(100);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [arrangeId, setArrangeId] = useState('canvas');
  const [moveAnnouncement, setMoveAnnouncement] = useState({ text: '', id: 0 });

  // Stable name ordering prevents activity updates from shuffling spatial memory.
  const eligibleAgents = Object.values(state.agents)
    .filter((agent) => agent.archivedAt == null && (showOffline || agent.presence === 'online'))
    .sort((a, b) => Number(b.presence === 'online') - Number(a.presence === 'online') || a.name.localeCompare(b.name));
  const candidateIds = new Set(eligibleAgents.slice(0, limit).map((agent) => agent.name));
  const visibleChannels = Object.values(state.channels)
    .filter((channel) => channel.visibility !== 'direct' && channel.members.some((member) => candidateIds.has(member.agent)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, Math.min(8, Math.floor(limit / 4)));
  const agents = eligibleAgents.slice(0, limit - visibleChannels.length);
  const visibleAgents = new Set(agents.map((agent) => agent.name));
  const groupChannels = visibleChannels.filter((channel) => channel.members.some((member) => visibleAgents.has(member.agent)));
  const channels = Object.values(state.channels).filter((channel) =>
    channel.members.some((member) => visibleAgents.has(member.agent)),
  );
  const descriptors = [
    ...groupChannels.map((channel) => ({ id: `#${channel.name}`, name: channel.name, channel: true })),
    ...agents.map((agent) => ({ id: agent.name, name: agent.name, channel: false })),
  ];
  const visibleIds = new Set(descriptors.map((descriptor) => descriptor.id));
  const canArrange = arrangeId === 'canvas' || visibleIds.has(arrangeId);
  const edges: Edge[] = channels.flatMap((channel) => {
    if (channel.visibility === 'direct') {
      const [first, second] = channel.members;
      if (
        !first ||
        !second ||
        first.agent === second.agent ||
        !visibleAgents.has(first.agent) ||
        !visibleAgents.has(second.agent)
      )
        return [];
      return [
        {
          id: channel.name,
          source: first.agent,
          target: second.agent,
          label: `Direct conversation: ${channelLabel(channel, state)}`,
        },
      ];
    }
    const target = `#${channel.name}`;
    if (!visibleIds.has(target)) return [];
    const label = channelLabel(channel, state);
    return channel.members
      .filter((member) => visibleAgents.has(member.agent))
      .map((member) => ({
        id: `${channel.name}:${member.agent}`,
        source: member.agent,
        target,
        label: `${agentLabel(member.agent, state)} in ${label}`,
      }));
  });
  edges.push(
    ...Object.values(state.tasks)
      .filter(
        (task) => visibleAgents.has(task.requester) && visibleAgents.has(task.assignee) && (showClosedTasks || isOpen(task)),
      )
      .map((task) => ({
        id: `task:${task.id}`,
        source: task.requester,
        target: task.assignee,
        task: task.status.state,
        label: `${task.title} · ${stateLabel(task.status.state)}`,
      })),
  );
  const pairs = new Map<string, Edge[]>();
  for (const edge of edges) {
    const pair = [edge.source, edge.target].sort().join('\0');
    const group = pairs.get(pair) ?? [];
    group.push(edge);
    pairs.set(pair, group);
  }
  for (const group of pairs.values())
    group.forEach((edge, index) => {
      edge.offset = (index - (group.length - 1) / 2) * 7 * (edge.source.localeCompare(edge.target) > 0 ? -1 : 1);
    });
  const linkedIds = new Set<string>(activeId ? [activeId] : []);
  for (const edge of edges) {
    if (edge.source === activeId) linkedIds.add(edge.target);
    if (edge.target === activeId) linkedIds.add(edge.source);
  }
  const grid = gridLayout(descriptors.length, viewport.width, viewport.height);
  const layoutKey = JSON.stringify([descriptors.map((node) => node.id), grid.width, grid.height]);
  const topology = JSON.stringify([
    descriptors.map((node) => node.id),
    edges.map((edge) => [edge.id, edge.source, edge.target]),
    grid.width,
    grid.height,
  ]);
  const layout = useRef({ descriptors, grid, layoutKey });
  layout.current = { descriptors, grid, layoutKey };

  const applyTransform = () => {
    const view = transform.current;
    world.current?.setAttribute('transform', `translate(${view.x},${view.y}) scale(${view.scale})`);
    setZoom(Math.round(view.scale * 100));
  };
  const fit = (scrollToStart = false) => {
    const canvas = layout.current.grid;
    const next = fitNodes([...nodes.current.values()], canvas.width, canvas.height);
    // Canvas height grows with inventory: initial labels never become tiny to fit more nodes.
    transform.current = next.scale >= 1 ? { x: 0, y: 0, scale: 1 } : next;
    applyTransform();
    if (scrollToStart) viewportElement.current?.scrollTo({ top: 0, left: 0 });
    if (svg.current) svg.current.dataset.fitCount = String(Number(svg.current.dataset.fitCount ?? 0) + 1);
  };
  const reset = () => {
    const canvas = layout.current.grid;
    [...nodes.current.values()].forEach((node, index) => {
      const point = canvas.points[index];
      node.x = point?.x ?? canvas.width / 2;
      node.y = point?.y ?? canvas.height / 2;
      node.anchorX = node.x;
      node.anchorY = node.y;
    });
    draw.current();
    fit(true);
  };
  const changeZoom = (factor: number, x?: number, y?: number) => {
    const view = transform.current;
    const canvas = layout.current.grid;
    const px = x ?? canvas.width / 2;
    const py = y ?? (viewportElement.current?.scrollTop ?? 0) + viewport.height / 2;
    const scale = Math.min(1.75, Math.max(0.5, view.scale * factor));
    view.x = px - ((px - view.x) * scale) / view.scale;
    view.y = py - ((py - view.y) * scale) / view.scale;
    view.scale = scale;
    applyTransform();
  };
  const handlers = useRef({ fit, changeZoom });
  handlers.current = { fit, changeZoom };

  useEffect(() => {
    const element = viewportElement.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width && height)
        setViewport((current) => (current.width === width && current.height === height ? current : { width, height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    void topology;
    const { descriptors, grid, layoutKey } = layout.current;
    const changed = previousLayoutKey.current !== layoutKey;
    previousLayoutKey.current = layoutKey;
    const next = new Map<string, Node>();
    descriptors.forEach((descriptor, index) => {
      const point = grid.points[index] ?? { x: grid.width / 2, y: grid.height / 2 };
      const existing = nodes.current.get(descriptor.id);
      const dx = existing ? existing.x - existing.anchorX : 0;
      const dy = existing ? existing.y - existing.anchorY : 0;
      next.set(descriptor.id, {
        ...descriptor,
        anchorX: point.x,
        anchorY: point.y,
        x: Math.min(grid.width - 116, Math.max(116, point.x + dx)),
        y: Math.min(grid.height - 42, Math.max(42, point.y + dy)),
        halfWidth: 114,
        top: 40,
        bottom: 40,
      });
    });
    nodes.current = next;
    const nodeElements = [...(svg.current?.querySelectorAll<SVGGElement>('[data-node]') ?? [])];
    const edgeElements = [...(svg.current?.querySelectorAll<SVGPathElement>('[data-source]') ?? [])];
    paths.current.clear();
    const render = () => {
      nodeElements.forEach((element) => {
        const node = next.get(element.dataset.node ?? '');
        if (node) element.setAttribute('transform', `translate(${node.x ?? 0},${node.y ?? 0})`);
      });
      edgeElements.forEach((element) => {
        const source = next.get(element.dataset.source ?? '');
        const target = next.get(element.dataset.target ?? '');
        if (!source || !target) return;
        const sx = source.x ?? 0;
        const sy = source.y ?? 0;
        const tx = target.x ?? 0;
        const ty = target.y ?? 0;
        const dx = tx - sx;
        const dy = ty - sy;
        const offset = Number(element.dataset.offset ?? 0);
        if (source === target) {
          const sign = sy > 130 ? -1 : 1;
          element.setAttribute(
            'd',
            `M${sx + 80},${sy + sign * 36} C${sx + 170},${sy + sign * (120 + offset)} ${sx - 170},${sy + sign * (120 + offset)} ${sx - 80},${sy + sign * 36}`,
          );
        } else if (Math.abs(dy) < 64 && Math.abs(dx) > 440) {
          // Long row links curve around intermediate nodes, avoiding a false visual connection.
          const side = Math.min(sy, ty) > 130 ? -1 : 1;
          const bend = side * (108 + Math.abs(offset));
          element.setAttribute(
            'd',
            `M${sx},${sy + side * 36} C${sx + dx / 3},${sy + bend} ${tx - dx / 3},${ty + bend} ${tx},${ty + side * 36}`,
          );
        } else if (Math.abs(dx) < 100 && Math.abs(dy) > 240) {
          const side = Number(element.dataset.side ?? 1);
          const outer =
            side > 0
              ? Math.min(grid.width - 8, Math.max(sx, tx) + 140 + Math.abs(offset))
              : Math.max(8, Math.min(sx, tx) - 140 - Math.abs(offset));
          element.setAttribute(
            'd',
            `M${sx + side * 110},${sy} C${outer},${sy + dy / 3} ${outer},${ty - dy / 3} ${tx + side * 110},${ty}`,
          );
        } else {
          const boundary = Math.min(110 / Math.max(Math.abs(dx), 0.01), 36 / Math.max(Math.abs(dy), 0.01), 0.45);
          const distance = Math.max(1, Math.hypot(dx, dy));
          const nx = (-dy / distance) * offset;
          const ny = (dx / distance) * offset;
          element.setAttribute(
            'd',
            `M${sx + dx * boundary + nx},${sy + dy * boundary + ny} L${tx - dx * boundary + nx},${ty - dy * boundary + ny}`,
          );
        }
        if (element.dataset.edge) paths.current.set(element.dataset.edge, { element });
      });
    };
    draw.current = render;
    render();
    if (changed) handlers.current.fit();
    return () => {
      cancelAnimationFrame(drawFrame.current);
      drawFrame.current = 0;
    };
  }, [topology]);

  useEffect(() => {
    let frame = 0;
    const animate = (time: number) => {
      pulses.current = pulses.current.filter((pulse) => {
        if (time - pulse.start >= 1000) {
          pulse.dot.remove();
          return false;
        }
        const progress = Math.max(0, Math.min(0.999, (time - pulse.start) / 1000)) * pulse.segments.length;
        const segment = pulse.segments[Math.floor(progress)];
        const path = segment && paths.current.get(segment.id);
        if (!path || !segment) {
          pulse.dot.remove();
          return false;
        }
        const t = progress % 1;
        let point: DOMPoint;
        try {
          path.length ??= path.element.getTotalLength();
          point = path.element.getPointAtLength(path.length * (segment.reverse ? 1 - t : t));
        } catch {
          pulse.dot.remove();
          return false;
        }
        pulse.dot.setAttribute('cx', String(point.x));
        pulse.dot.setAttribute('cy', String(point.y));
        pulse.dot.setAttribute('visibility', 'visible');
        return true;
      });
      frame = pulses.current.length ? requestAnimationFrame(animate) : 0;
    };
    animatePulses.current = () => {
      if (!paused && !reduced && !frame && pulses.current.length) frame = requestAnimationFrame(animate);
    };
    if (paused || reduced) pulses.current = [];
    else animatePulses.current();
    return () => {
      cancelAnimationFrame(frame);
      pulses.current = [];
      pulseLayer.current?.replaceChildren();
    };
  }, [paused, reduced]);

  useEffect(() => {
    for (const event of state.events) {
      if (event.seq <= seen.current || event.type !== 'message.created' || paused || reduced) continue;
      const channel = state.channels[event.payload.channel];
      if (!channel) continue;
      for (const member of channel.members) {
        if (member.agent === event.payload.from || !nodes.current.has(member.agent) || !nodes.current.has(event.payload.from))
          continue;
        if (channel.visibility !== 'direct' && !nodes.current.has(`#${channel.name}`)) continue;
        const segments =
          channel.visibility === 'direct'
            ? [{ id: channel.name, reverse: channel.members[0]?.agent !== event.payload.from }]
            : [
                { id: `${channel.name}:${event.payload.from}`, reverse: false },
                { id: `${channel.name}:${member.agent}`, reverse: true },
              ];
        if (!segments.every((segment) => paths.current.has(segment.id)) || !pulseLayer.current) continue;
        if (pulses.current.length >= 80) pulses.current.shift()?.dot.remove();
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('r', '4');
        dot.setAttribute('class', 'message-pulse');
        dot.setAttribute('visibility', 'hidden');
        pulseLayer.current.append(dot);
        pulses.current.push({ start: performance.now(), segments, dot });
      }
    }
    seen.current = state.lastEventSeq;
    animatePulses.current();
  }, [state.events, state.channels, state.lastEventSeq, paused, reduced]);

  useEffect(() => {
    const element = svg.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      // Ordinary scrolling keeps the page and tall networks usable on a trackpad.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const bounds = element.getBoundingClientRect();
      handlers.current.changeZoom(Math.exp(-event.deltaY * 0.001), event.clientX - bounds.left, event.clientY - bounds.top);
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  const moveNode = (id: string, dx: number, dy: number) => {
    const node = nodes.current.get(id);
    if (!node) return false;
    const beforeX = node.x;
    const beforeY = node.y;
    node.x = Math.max(116, Math.min(layout.current.grid.width - 116, (node.x ?? 0) + dx));
    node.y = Math.max(42, Math.min(layout.current.grid.height - 42, (node.y ?? 0) + dy));
    if (!drawFrame.current)
      drawFrame.current = requestAnimationFrame(() => {
        drawFrame.current = 0;
        draw.current();
      });
    return node.x !== beforeX || node.y !== beforeY;
  };
  const announceMove = (text: string) => setMoveAnnouncement((current) => ({ text, id: current.id + 1 }));
  const arrange = (dx: number, dy: number) => {
    if (arrangeId === 'canvas') {
      transform.current.x += dx;
      transform.current.y += dy;
      applyTransform();
    } else if (!moveNode(arrangeId, dx, dy)) {
      announceMove(canArrange ? 'The node has reached the canvas edge.' : 'Choose a visible node to move.');
      return;
    }
    announceMove(
      `${arrangeId === 'canvas' ? 'Canvas' : 'Selected node'} moved ${dx ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up'}.`,
    );
  };
  const pointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved && Math.hypot(dx, dy) < 5) return;
    current.moved = true;
    if (current.id) {
      moveNode(current.id, dx / transform.current.scale, dy / transform.current.scale);
    } else {
      transform.current.x += dx;
      transform.current.y += dy;
      applyTransform();
    }
    current.x = event.clientX;
    current.y = event.clientY;
  };

  useEffect(() => {
    const update = () => setFullscreen(document.fullscreenElement === section.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [expanded]);
  const toggleFullscreen = async () => {
    setFullscreenError('');
    if (expanded) {
      setExpanded(false);
      return;
    }
    try {
      if (document.fullscreenElement === section.current) await document.exitFullscreen();
      else if (document.fullscreenEnabled && section.current?.requestFullscreen) await section.current.requestFullscreen();
      else setExpanded(true);
    } catch {
      setExpanded(true);
      setFullscreenError('Browser fullscreen is unavailable. Expanded canvas is in use.');
    }
  };
  const select = (name: string) => {
    setExpanded(false);
    if (document.fullscreenElement === section.current) {
      void document
        .exitFullscreen()
        .then(() => onSelect(name))
        .catch(() => {
          setFullscreenError('Exit fullscreen to inspect the agent.');
        });
    } else onSelect(name);
  };
  const releaseDrag = () => {
    drag.current = null;
    setDraggingId(null);
  };

  return (
    <section ref={section} className={`network${expanded ? ' network-expanded' : ''}`} aria-label="Agent network">
      <div className="graph-toolbar">
        <div className="graph-filter-group">
          <label className="check">
            <input type="checkbox" checked={showOffline} onChange={(event) => setShowOffline(event.target.checked)} />
            Include offline
          </label>
          <label className="check">
            <input type="checkbox" checked={showClosedTasks} onChange={(event) => setShowClosedTasks(event.target.checked)} />
            Closed tasks
          </label>
          <label className="graph-limit" htmlFor={`${controlsId}-limit`}>
            Node limit
            <select
              id={`${controlsId}-limit`}
              value={limit}
              onChange={(event) => {
                const value = Number(event.target.value);
                if ([20, 40, 80].includes(value)) setLimit(value);
              }}
            >
              <option>20</option>
              <option>40</option>
              <option>80</option>
            </select>
          </label>
        </div>
        <div className="graph-view-actions">
          {(fullscreen || expanded) && onTogglePause && (
            <button type="button" disabled={reduced} aria-pressed={paused} onClick={onTogglePause}>
              <Icon name={paused ? 'play' : 'pause'} />
              {paused ? 'Resume animation' : 'Pause animation'}
            </button>
          )}
          <button type="button" aria-pressed={fullscreen || expanded} onClick={() => void toggleFullscreen()}>
            <Icon name="expand" />
            {fullscreen || expanded ? 'Exit expanded view' : 'Full screen'}
          </button>
          <details className="graph-arrange">
            <summary>
              <Icon name="settings" /> Arrange
            </summary>
            <div className="graph-arrange-panel">
              <label htmlFor={`${controlsId}-arrange`}>Move canvas or node</label>
              <select id={`${controlsId}-arrange`} value={arrangeId} onChange={(event) => setArrangeId(event.target.value)}>
                <option value="canvas">Entire canvas</option>
                {!canArrange && (
                  <option value={arrangeId} disabled>
                    Selected node is no longer visible
                  </option>
                )}
                {descriptors.map((node) => (
                  <option key={node.id} value={node.id}>
                    {node.channel ? channelLabel(node.name, state) : agentLabel(node.name, state)}
                  </option>
                ))}
              </select>
              <div className="graph-direction-buttons">
                <button type="button" disabled={!canArrange} aria-label="Move left" onClick={() => arrange(-24, 0)}>
                  <Icon name="arrow-right" style={{ transform: 'rotate(180deg)' }} />
                </button>
                <button type="button" disabled={!canArrange} aria-label="Move up" onClick={() => arrange(0, -24)}>
                  <Icon name="arrow-right" style={{ transform: 'rotate(-90deg)' }} />
                </button>
                <button type="button" disabled={!canArrange} aria-label="Move down" onClick={() => arrange(0, 24)}>
                  <Icon name="arrow-right" style={{ transform: 'rotate(90deg)' }} />
                </button>
                <button type="button" disabled={!canArrange} aria-label="Move right" onClick={() => arrange(24, 0)}>
                  <Icon name="arrow-right" />
                </button>
              </div>
              <p>
                {canArrange
                  ? 'Reset restores the automatic layout.'
                  : 'This node is hidden. Choose another node or include offline agents.'}
              </p>
            </div>
          </details>
          <button type="button" onClick={() => fit(true)}>
            <Icon name="expand" />
            Fit to view
          </button>
          <button type="button" className="icon-button" onClick={reset} aria-label="Reset view" title="Reset view">
            <Icon name="refresh" />
          </button>
        </div>
      </div>
      {fullscreenError && (
        <p className="graph-summary" role="status">
          {fullscreenError}
        </p>
      )}
      <div className="graph-stage">
        <div className="graph-context">
          <span>
            <strong>{agents.length}</strong> agents{' '}
            <span className="graph-count-separator" aria-hidden="true">
              ·
            </span>{' '}
            <strong>{groupChannels.length}</strong> channels
          </span>
          <span className="graph-motion-state">
            {paused ? 'Animation paused' : reduced ? 'Reduced motion' : 'Message animation on'}
          </span>
        </div>
        <div className="graph-viewport" ref={viewportElement}>
          {/* biome-ignore lint/a11y/useSemanticElements: SVG groups preserve keyboard access to individual network nodes. */}
          <svg
            ref={svg}
            className="network-svg"
            style={{ width: grid.width, height: grid.height }}
            viewBox={`0 0 ${grid.width} ${grid.height}`}
            aria-label="Interactive agent and channel network"
            role="group"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: The canvas supports arrow-key panning and Home to reset the view.
            tabIndex={0}
            aria-describedby={`${controlsId}-instructions`}
            data-dragging={Boolean(draggingId)}
            onPointerDown={(event) => {
              if (!event.isPrimary || event.button !== 0 || drag.current) return;
              suppressClick.current = false;
              const target = event.target;
              const element = target instanceof Element ? target.closest('[data-node]') : null;
              if (event.pointerType === 'touch' && !element) return;
              drag.current = {
                id: element?.getAttribute('data-node') ?? null,
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                moved: false,
              };
              setDraggingId(drag.current.id ?? 'canvas');
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={pointerMove}
            onPointerUp={(event) => {
              const current = drag.current;
              if (!current || current.pointerId !== event.pointerId) return;
              pointerMove(event);
              // Pointer capture retargets the event to the canvas.
              const node = current.id ? nodes.current.get(current.id) : undefined;
              if (node && !current.moved) select(node.channel ? `#${node.name}` : node.name);
              suppressClick.current = Boolean(current);
              releaseDrag();
              if (event.currentTarget.hasPointerCapture(event.pointerId))
                event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={(event) => {
              if (drag.current?.pointerId === event.pointerId) {
                releaseDrag();
                suppressClick.current = true;
              }
            }}
            onLostPointerCapture={(event) => {
              if (drag.current?.pointerId === event.pointerId) {
                releaseDrag();
                suppressClick.current = true;
              }
            }}
            onClick={(event) => {
              if (suppressClick.current) return;
              const target = event.target;
              const id = target instanceof Element ? target.closest('[data-node]')?.getAttribute('data-node') : null;
              const node = id ? nodes.current.get(id) : undefined;
              if (node) select(node.channel ? `#${node.name}` : node.name);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setActiveId(null);
              if (event.target !== event.currentTarget) return;
              const directions: Record<string, [number, number]> = {
                ArrowLeft: [-24, 0],
                ArrowRight: [24, 0],
                ArrowUp: [0, -24],
                ArrowDown: [0, 24],
              };
              const direction = directions[event.key];
              if (direction) {
                event.preventDefault();
                transform.current.x += direction[0];
                transform.current.y += direction[1];
                applyTransform();
              } else if (event.key === 'Home') {
                event.preventDefault();
                fit(true);
              } else if (event.key === '+' || event.key === '=') {
                event.preventDefault();
                changeZoom(1.15);
              } else if (event.key === '-') {
                event.preventDefault();
                changeZoom(1 / 1.15);
              }
            }}
          >
            <title>
              Agent and channel relationships. Tab to a node and press Enter for details. Larger networks scroll vertically.
            </title>
            <defs>
              <marker
                id={`${controlsId}-task-arrow`}
                viewBox="0 0 10 10"
                refX="9"
                refY="5"
                markerWidth="5"
                markerHeight="5"
                orient="auto-start-reverse"
              >
                <path d="M0 0L10 5L0 10Z" fill="context-stroke" />
              </marker>
            </defs>
            <g ref={world} data-graph-world="true">
              {edges.map((edge) => (
                <path
                  key={edge.id}
                  data-edge={edge.id}
                  data-source={edge.source}
                  data-offset={edge.offset}
                  data-side={edge.id.length % 2 ? 1 : -1}
                  data-target={edge.target}
                  className={`${edge.task ? `task-edge state-${edge.task}` : 'membership-edge'}${activeId && edge.source !== activeId && edge.target !== activeId ? ' is-dimmed' : ''}${activeId && (edge.source === activeId || edge.target === activeId) ? ' is-highlighted' : ''}`}
                  markerEnd={edge.task ? `url(#${controlsId}-task-arrow)` : undefined}
                >
                  <title>{edge.label}</title>
                </path>
              ))}
              <g ref={pulseLayer} />
              {descriptors.map((descriptor) => (
                <GraphNode
                  key={descriptor.id}
                  id={descriptor.id}
                  name={descriptor.name}
                  state={state}
                  onSelect={select}
                  onFocus={() => setActiveId(descriptor.id)}
                  onHover={setActiveId}
                  onMove={(id, dx, dy) =>
                    announceMove(moveNode(id, dx, dy) ? 'Node position updated.' : 'The node has reached the canvas edge.')
                  }
                  dragging={draggingId === descriptor.id}
                  dimmed={Boolean(activeId && !linkedIds.has(descriptor.id))}
                  highlighted={activeId === descriptor.id}
                  labelChars={grid.labelChars}
                  activityChars={grid.activityChars}
                />
              ))}
            </g>
          </svg>
        </div>
        {!descriptors.length && (
          <div className="graph-empty-state">
            <Icon name="network" className="graph-empty-icon" />
            <h3>
              {eligibleAgents.length ? 'No visible connections' : showOffline ? 'No agents in this pool yet' : 'No online agents'}
            </h3>
            <p>
              {showOffline
                ? 'Agents appear here when they join the hub.'
                : 'Include offline agents to explore their recorded connections.'}
            </p>
            {!showOffline && (
              <button type="button" onClick={() => setShowOffline(true)}>
                Include offline agents
              </button>
            )}
          </div>
        )}
        <div className="graph-zoom">
          <button type="button" onClick={() => changeZoom(1 / 1.15)} aria-label="Zoom out" disabled={zoom <= 50}>
            <Icon name="minus" />
          </button>
          <output aria-live="off" aria-label="Zoom level">
            {zoom}%
          </output>
          <button type="button" onClick={() => changeZoom(1.15)} aria-label="Zoom in" disabled={zoom >= 175}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
      <div className="graph-footer">
        <div className="graph-legend">
          <span>
            <i className="legend-line" />
            Conversation
          </span>
          <span>
            <i className="legend-line task" />
            Task direction
          </span>
          <span>
            <i className="legend-presence" />
            Online
          </span>
          <span>
            <i className="legend-channel" />
            Channel
          </span>
        </div>
        <span className="graph-interaction-hint">
          Select a node to inspect <span aria-hidden="true">·</span> Drag to arrange
        </span>
      </div>
      <p className="graph-summary" id={`${controlsId}-instructions`}>
        {agents.length < eligibleAgents.length
          ? `${agents.length} of ${eligibleAgents.length} matching agents shown. Increase the node limit for more. `
          : ''}
        {grid.height > viewport.height + 1 ? 'Scroll the canvas to explore every node. ' : ''}
        Use the zoom buttons or Ctrl + scroll. Full screen keeps the canvas controls available. Focus the canvas and use arrow
        keys to pan; Shift + arrows move a focused node. The Agents view lists every agent and membership.
      </p>
      <span className="sr-only" role="status">
        <span key={moveAnnouncement.id}>{moveAnnouncement.text}</span>
      </span>
    </section>
  );
}
