export interface GraphPoint {
  x?: number | undefined;
  y?: number | undefined;
  halfWidth?: number | undefined;
  top?: number | undefined;
  bottom?: number | undefined;
}
export function fitNodes(points: GraphPoint[], width = 900, height = 600): { x: number; y: number; scale: number } {
  if (!points.length) return { x: 0, y: 0, scale: 1 };
  const xs = points.map((point) => point.x ?? width / 2);
  const ys = points.map((point) => point.y ?? height / 2);
  const left = Math.min(...xs);
  const right = Math.max(...xs);
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const halfWidth = Math.max(...points.map((point) => point.halfWidth ?? 135));
  const above = Math.max(...points.map((point) => point.top ?? 45));
  const below = Math.max(...points.map((point) => point.bottom ?? 90));
  const padding = Math.min(30, width * 0.05, height * 0.05);
  const availableW = width - padding * 2;
  const availableH = height - padding * 2;
  const scale = Math.min(
    1.25,
    availableW / Math.max(1, right - left + halfWidth * 2),
    availableH / Math.max(1, bottom - top + above + below),
  );
  return {
    x: width / 2 - ((left + right) / 2) * scale,
    y: height / 2 - ((top + bottom) / 2) * scale - ((below - above) / 2) * scale,
    scale,
  };
}

/** A readable canvas grows vertically instead of making large inventories microscopic. */
export function gridLayout(count: number, width: number, height: number) {
  const safeWidth = Math.max(260, width);
  const columns = Math.max(1, Math.min(count || 1, Math.ceil(Math.sqrt(count || 1)), Math.floor((safeWidth - 32) / 260)));
  const rows = Math.max(1, Math.ceil(count / columns));
  const canvasHeight = Math.max(height, rows * 152 + 40);
  const cellWidth = safeWidth / columns;
  const cellHeight = Math.min(184, (canvasHeight - 40) / rows);
  const top = (canvasHeight - rows * cellHeight) / 2;
  return {
    points: Array.from({ length: count }, (_, index) => ({
      x:
        ((index % columns) + 0.5) * cellWidth +
        ((columns - Math.min(columns, count - Math.floor(index / columns) * columns)) * cellWidth) / 2,
      y: top + (Math.floor(index / columns) + 0.5) * cellHeight,
    })),
    width: safeWidth,
    height: canvasHeight,
    columns,
    rows,
    compact: false,
    labelChars: 21,
    activityChars: 25,
  };
}
