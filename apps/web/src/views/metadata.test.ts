import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { fixtureNow, metadataSnapshot, usabilitySnapshot } from '../../tests/fixture.ts';
import { countAgents, restoreAgent } from '../data/directory.ts';
import { fromSnapshot, reduceEvent } from '../data/store.ts';
import { LabelOrigin, LastSeen, relativeTime } from './AgentMeta.tsx';
import { fitNodes, gridLayout } from './graphLayout.ts';
import { readListOptions, selectAgents } from './listModel.ts';
import { QuotaFreshness, QuotaMeters, QuotaWindows, quotaIsStale, sharedQuotas } from './QuotaMeters.tsx';

describe('readable graph and hub metadata', () => {
  it('fits readable node bounds to a scrollable canvas without shrinking phone inventories', () => {
    const sizes: [number, number][] = [
      [1000, 450],
      [800, 400],
      [340, 360],
    ];
    for (const [width, height] of sizes) {
      const grid = gridLayout(10, width, height);
      const points = grid.points.map((point) => ({ ...point, halfWidth: 114, top: 40, bottom: 40 }));
      const fit = fitNodes(points, grid.width, grid.height);
      expect(grid.width).toBe(width);
      expect(grid.height).toBeGreaterThanOrEqual(height);
      expect(fit.scale).toBeGreaterThanOrEqual(0.9);
      expect(fit.scale).toBeLessThanOrEqual(1.25);
      for (const point of points) {
        expect((point.x - point.halfWidth) * fit.scale + fit.x).toBeGreaterThanOrEqual(0);
        expect((point.x + point.halfWidth) * fit.scale + fit.x).toBeLessThanOrEqual(grid.width);
        expect((point.y - point.top) * fit.scale + fit.y).toBeGreaterThanOrEqual(0);
        expect((point.y + point.bottom) * fit.scale + fit.y).toBeLessThanOrEqual(grid.height);
        expect(point.halfWidth * 2 * fit.scale).toBeGreaterThanOrEqual(205);
      }
      if (width < 400) {
        expect(grid.columns).toBe(1);
        expect(grid.height).toBeGreaterThan(height * 3);
        expect(points.at(-1)?.y).toBeGreaterThan(height);
      } else expect(grid.columns).toBeGreaterThanOrEqual(2);
    }
    expect(fitNodes([{ x: 500, y: 200 }], 1000, 450).scale).toBeLessThanOrEqual(1.25);
  });
  it('hides archived agents by default, retains split counts and applies restore and archive events', () => {
    let state = fromSnapshot(metadataSnapshot());
    expect(state.agentCounts).toEqual({ online: 6, recent: 1, archived: 1 });
    expect(countAgents(Object.values(state.agents))).toEqual(state.agentCounts);
    expect(selectAgents(state, readListOptions(''))).toHaveLength(7);
    expect(selectAgents(state, readListOptions('?archived=only')).map((agent) => agent.name)).toEqual(['archived-worker']);
    expect(selectAgents(state, readListOptions('?archived=include'))).toHaveLength(8);
    const archived = state.agents['archived-worker'];
    if (!archived) throw new Error('Missing fixture');
    state = reduceEvent(state, {
      seq: 6,
      at: fixtureNow,
      type: 'agent.joined',
      payload: { ...archived, archivedAt: null, restoredAt: fixtureNow },
    });
    expect(state.agentCounts).toEqual({ online: 6, recent: 2, archived: 0 });
    expect(selectAgents(state, readListOptions(''))).toHaveLength(8);
    state = reduceEvent(state, { seq: 7, at: fixtureNow, type: 'agent.joined', payload: archived });
    expect(state.agentCounts.archived).toBe(1);
    expect(selectAgents(state, readListOptions(''))).toHaveLength(7);
  });
  it('uses the observer Restore API without changing last seen', async () => {
    const archived = metadataSnapshot().agents.at(-1);
    if (!archived) throw new Error('Missing fixture');
    const restored = { ...archived, archivedAt: null, restoredAt: fixtureNow };
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(restored)));
    expect(await restoreAgent(archived.name, 'observer token', request)).toEqual(restored);
    expect(request).toHaveBeenCalledWith('/api/agents/archived-worker/restore?token=observer+token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(restored.lastSeenAt).toBe(archived.lastSeenAt);
  });
  it('renders relative and absolute last seen and marks only derived labels', () => {
    const archived = metadataSnapshot().agents.at(-1);
    if (!archived) throw new Error('Missing fixture');
    expect(relativeTime(fixtureNow - 90000, fixtureNow)).toBe('1m ago');
    expect(relativeTime(fixtureNow - 7200000, fixtureNow)).toBe('2h ago');
    expect(relativeTime(fixtureNow - 86400000, fixtureNow)).toBe('1d ago');
    const html = renderToStaticMarkup(createElement(LastSeen, { agent: archived }));
    expect(html).toContain('Last seen');
    expect(html).toContain('<time');
    expect(html).toContain('title=');
    expect(renderToStaticMarkup(createElement(LabelOrigin, { agent: archived }))).toContain('derived');
    expect(renderToStaticMarkup(createElement(LabelOrigin, { agent: { ...archived, displayNameSource: 'manual' } }))).toBe('');
  });
  it('preserves substantive activity time and source across heartbeat updates', () => {
    const state = reduceEvent(fromSnapshot(usabilitySnapshot()), {
      seq: 6,
      at: fixtureNow + 1000,
      type: 'agent.activity',
      payload: {
        agent: 'codex-1',
        activity: 'Reviewing output',
        activityAt: fixtureNow - 5000,
        activitySource: 'task',
        lastSeenAt: fixtureNow + 1000,
      },
    });
    expect(state.agents['codex-1']).toMatchObject({
      activityAt: fixtureNow - 5000,
      activitySource: 'task',
      lastSeenAt: fixtureNow + 1000,
    });
  });
  it('groups only known accounts by their newest reading and keeps unknown identities separate', () => {
    const template = usabilitySnapshot().agents[1];
    if (!template) throw new Error('Missing fixture');
    const base = { primaryPct: 20, secondaryPct: 40, resetsAt: null };
    const agents = [
      { ...template, name: 'one', quota: { ...base, accountId: 'account-a', readAt: 100 } },
      { ...template, name: 'two', quota: { ...base, primaryPct: 30, accountId: 'account-a', readAt: 200 } },
      { ...template, name: 'three', quota: { ...base, accountId: 'account-b' } },
      { ...template, name: 'four', quota: base },
      { ...template, name: 'five', quota: base },
    ];
    const reports = sharedQuotas(agents);
    expect(reports.size).toBe(4);
    expect(reports.get('account:account-a')?.primaryPct).toBe(30);
    expect(reports.has('unknown:four')).toBe(true);
    expect(reports.has('unknown:five')).toBe(true);
    const html = renderToStaticMarkup(createElement(QuotaMeters, { agents }));
    expect(html).toContain('Account account-a');
    expect(html).toContain('Account account-b');
    expect(html).toContain('reports without account ID');
  });
  it('marks stale readings with a last-read time and both reset windows', () => {
    const quota = {
      primaryPct: 20,
      secondaryPct: 30,
      resetsAt: fixtureNow + 1000,
      secondaryResetsAt: fixtureNow - 1000,
      readAt: fixtureNow - 5000,
    };
    expect(quotaIsStale(quota, fixtureNow)).toBe(true);
    expect(quotaIsStale({ ...quota, secondaryResetsAt: null }, fixtureNow)).toBe(false);
    expect(quotaIsStale({ ...quota, resetsAt: null, secondaryResetsAt: null, stale: true }, fixtureNow)).toBe(true);
    const html = renderToStaticMarkup(createElement(QuotaFreshness, { quota: { ...quota, stale: true } }));
    expect(html).toContain('Stale, last read');
    expect(html).toContain('title=');
    const windows = renderToStaticMarkup(createElement(QuotaWindows, { quota }));
    expect(windows.match(/Resets /g)).toHaveLength(2);
    expect(windows).toContain('Primary window usage');
    expect(windows).toContain('Secondary window usage');
    expect(windows).not.toMatch(/5-hour|Weekly/);
  });
});
