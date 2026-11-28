import { useRef, useState } from 'react';

export function initialActivityWidth(): number {
  try {
    const value = Number(localStorage.getItem('agents-pool-activity-width'));
    return value >= 280 && value <= 480 ? value : 330;
  } catch {
    return 330;
  }
}
export function ActivityResize({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const update = (next: number) => {
    const safe = Math.max(280, Math.min(480, Math.round(next)));
    onChange(safe);
    try {
      localStorage.setItem('agents-pool-activity-width', String(safe));
    } catch {
      /* Resizing remains available. */
    }
  };
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: A WAI-ARIA window splitter is an interactive separator, not a document thematic break. */}
      <div
        role="separator"
        tabIndex={0}
        aria-label="Resize activity panel"
        aria-orientation="vertical"
        aria-valuemin={280}
        aria-valuemax={480}
        aria-valuenow={width}
        aria-valuetext={`${width} pixels`}
        className={`activity-resizer${dragging ? ' is-dragging' : ''}`}
        title="Drag to resize; use arrow keys or the width control"
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          start.current = { x: event.clientX, width };
          setDragging(true);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (start.current) update(start.current.width + start.current.x - event.clientX);
        }}
        onPointerUp={(event) => {
          start.current = null;
          setDragging(false);
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onPointerCancel={() => {
          start.current = null;
          setDragging(false);
        }}
        onKeyDown={(event) => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          update(event.key === 'Home' ? 280 : event.key === 'End' ? 480 : width + (event.key === 'ArrowLeft' ? 20 : -20));
        }}
      >
        <span className="activity-resizer-handle" />
      </div>
      <label className="activity-size-control">
        Panel width
        <select
          aria-label="Activity panel width"
          value={width <= 315 ? 'compact' : width >= 410 ? 'wide' : 'standard'}
          onChange={(event) => update(event.target.value === 'compact' ? 300 : event.target.value === 'wide' ? 440 : 360)}
        >
          <option value="compact">Compact</option>
          <option value="standard">Standard</option>
          <option value="wide">Wide</option>
        </select>
      </label>
    </>
  );
}
