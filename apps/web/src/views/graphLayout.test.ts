import { describe, expect, it } from 'vitest';
import { fitNodes, gridLayout } from './graphLayout.ts';

describe('readable network layout', () => {
  it('keeps node targets separated and within the canvas for mobile and large inventories', () => {
    for (const width of [280, 390, 768, 1000, 1440]) {
      for (const count of [0, 1, 8, 20, 40, 80]) {
        const grid = gridLayout(count, width, 500);
        expect(grid.points).toHaveLength(count);
        for (let i = 0; i < grid.points.length; i++) {
          const point = grid.points[i];
          if (!point) throw new Error('Missing point');
          expect(point.x - 114).toBeGreaterThanOrEqual(0);
          expect(point.x + 114).toBeLessThanOrEqual(grid.width);
          expect(point.y - 40).toBeGreaterThanOrEqual(0);
          expect(point.y + 40).toBeLessThanOrEqual(grid.height);
          for (const other of grid.points.slice(i + 1)) {
            expect(Math.abs(point.x - other.x) >= 228 || Math.abs(point.y - other.y) >= 80).toBe(true);
          }
        }
      }
    }
  });
  it('grows the canvas instead of shrinking an eighty-agent network', () => {
    const mobile = gridLayout(80, 320, 500);
    const desktop = gridLayout(80, 1000, 500);
    expect(mobile.columns).toBe(1);
    expect(mobile.height).toBeGreaterThan(12000);
    expect(desktop.columns).toBe(3);
    expect(desktop.height).toBeGreaterThan(4000);
    for (const grid of [mobile, desktop]) {
      const fit = fitNodes(
        grid.points.map((point) => ({ ...point, halfWidth: 114, top: 40, bottom: 40 })),
        grid.width,
        grid.height,
      );
      expect(fit.scale).toBeGreaterThanOrEqual(0.9);
    }
  });
});
