import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fixtureNow, usabilitySnapshot } from '../../tests/fixture.ts';
import { fromSnapshot, reduceEvent } from '../data/store.ts';
import { fitNodes } from './graphLayout.ts';
import { agentLabel, channelLabel, durationLabel } from './labels.ts';
import { columns, readListOptions, selectAgents, writeListOptions } from './listModel.ts';
import { MessageParts } from './MessageParts.tsx';
import { quotaDiffers, quotaLevel, sharedQuotas } from './QuotaMeters.tsx';
import { Scheduled } from './Scheduled.tsx';
import { TaskBoard } from './TaskBoard.tsx';

describe('dashboard usability', () => {
  it('orders online agents first and by recent activity by default', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const agents = selectAgents(state, readListOptions(''));
    expect(agents.at(-1)?.presence).toBe('offline');
    const online = agents.filter((agent) => agent.presence === 'online');
    expect(online.map((agent) => agent.activityAt)).toEqual(
      [...online].sort((a, b) => (b.activityAt ?? 0) - (a.activityAt ?? 0)).map((agent) => agent.activityAt),
    );
  });
  it('filters name, kind and connection data and round-trips URL state', () => {
    const state = fromSnapshot(usabilitySnapshot());
    for (const search of ['Shared workspace', 'codex', 'PID 105', 'workstation'])
      expect(selectAgents(state, { ...readListOptions(''), search }).length).toBeGreaterThan(0);
    const options = readListOptions(
      '?search=shared+workspace&kind=codex&presence=online&hideOffline=1&sort=connections&direction=desc',
    );
    const query = writeListOptions('?mock=1&view=List', options);
    expect(readListOptions(query)).toEqual(options);
    expect(query).toContain('mock=1');
    expect(selectAgents(state, options)).toHaveLength(2);
    expect(readListOptions('?kind=invalid&sort=unknown&presence=wrong').sort).toBe('recent');
  });
  it('sorts every column in both directions', () => {
    const state = fromSnapshot(usabilitySnapshot());
    for (const column of columns) {
      const ascending = selectAgents(state, { ...readListOptions(''), sort: column.key });
      const descending = selectAgents(state, { ...readListOptions(''), sort: column.key, descending: true });
      expect(descending.map((agent) => agent.id)).toEqual(ascending.map((agent) => agent.id).reverse());
    }
  });
  it('distinguishes duplicate labels, derives UUID-only labels and names DMs', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const first = '0a000000-0000-4000-8000-000000000001';
    const second = '0b000000-0000-4000-8000-000000000002';
    expect(agentLabel(first, state)).not.toBe(agentLabel(second, state));
    expect(agentLabel('0c000000-0000-4000-8000-000000000003', state)).toContain('Codex · build-host session');
    expect(channelLabel(`dm:${first}+claude-lead`, state)).toContain(' and claude-lead');
    expect(channelLabel(`dm:${first}+claude-lead`, state)).not.toContain('dm:');
  });
  it('collapses shared quota and flags only differing reports with configurable warning levels', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const reports = sharedQuotas(Object.values(state.agents));
    expect(reports.size).toBe(1);
    expect(reports.get('account:account-main')?.primaryPct).toBe(26);
    const worker = state.agents['codex-1'];
    const offline = state.agents['codex-2'];
    if (!worker || !offline) throw new Error('Missing fixtures');
    expect(quotaDiffers(worker, reports)).toBe(false);
    expect(quotaDiffers(offline, reports)).toBe(true);
    expect([49, 50, 79, 80].map((value) => quotaLevel(value))).toEqual(['normal', 'warning', 'warning', 'critical']);
    expect(quotaLevel(35, 30, 60)).toBe('warning');
  });
  it('renders a task.status component as a title and state, while safely collapsing unknown JSON', () => {
    const snapshot = usabilitySnapshot();
    const state = fromSnapshot(snapshot);
    const status = snapshot.messages[1];
    const unknown = snapshot.messages[2];
    if (!status || !unknown) throw new Error('Missing message fixtures');
    const html = renderToStaticMarkup(createElement(MessageParts, { parts: status.parts, state }));
    expect(html).toContain('Build live observer stream');
    expect(html).toContain('state-chip');
    expect(html).toContain('working');
    expect(html).not.toContain('artifactName');
    const data = renderToStaticMarkup(createElement(MessageParts, { parts: unknown.parts, state }));
    expect(data).toContain('<details>');
    expect(data).not.toContain('<details open');
    expect(data).toContain('&lt;img');
    expect(data).not.toContain('<img');
  });
  it('formats durations and keeps terminal columns without empty note placeholders', () => {
    expect(durationLabel((12 * 24 + 5) * 3600000)).toBe('12d 5h');
    expect(durationLabel(65000)).toBe('1m 5s');
    expect(durationLabel(-1)).toBe('0s');
    const html = renderToStaticMarkup(createElement(TaskBoard, { state: fromSnapshot(usabilitySnapshot()) }));
    expect(html).toContain('completed');
    expect(html).toContain('failed');
    expect(html).toContain('canceled');
    expect(html).not.toContain('No status note yet');
    expect(html).toContain('Shared workspace');
  });
  it('fits label bounds inside the graph viewport', () => {
    const points = [
      { x: -1000, y: -500 },
      { x: 1900, y: 1300 },
    ];
    const fit = fitNodes(points);
    for (const point of points) {
      expect((point.x - 135) * fit.scale + fit.x).toBeGreaterThanOrEqual(29);
      expect((point.x + 135) * fit.scale + fit.x).toBeLessThanOrEqual(871);
      expect((point.y - 45) * fit.scale + fit.y).toBeGreaterThanOrEqual(29);
      expect((point.y + 90) * fit.scale + fit.y).toBeLessThanOrEqual(571);
    }
    const wide = fitNodes([{ x: 450, y: 300, halfWidth: 350 }]);
    expect((450 - 350) * wide.scale + wide.x).toBeGreaterThanOrEqual(29);
    expect((450 + 350) * wide.scale + wide.x).toBeLessThanOrEqual(871);
  });
  it('restores recent schedule outcomes from snapshot events and updates cancellation and renamed labels live', () => {
    let state = fromSnapshot(usabilitySnapshot());
    expect(Object.keys(state.schedules)).toHaveLength(3);
    const pending = state.schedules['schedule-pending'];
    if (!pending) throw new Error('Missing schedule');
    state = reduceEvent(state, {
      seq: 6,
      at: fixtureNow,
      type: 'schedule.canceled',
      payload: { ...pending, status: 'canceled', nextRunAt: null },
    });
    expect(state.schedules[pending.id]?.status).toBe('canceled');
    state = reduceEvent(state, {
      seq: 7,
      at: fixtureNow,
      type: 'agent.rename',
      payload: { agent: 'codex-1', displayName: 'Renamed worker' },
    });
    expect(agentLabel('codex-1', state)).not.toBe('Renamed worker');
    const worker = state.agents['codex-1'];
    if (!worker) throw new Error('Missing worker');
    state = reduceEvent(state, {
      seq: 8,
      at: fixtureNow,
      type: 'agent.joined',
      payload: { ...worker, displayName: 'Renamed worker', displayNameSource: 'manual' },
    });
    expect(agentLabel('codex-1', state)).toBe('Renamed worker');
    const html = renderToStaticMarkup(createElement(Scheduled, { state, onChanged: () => undefined }));
    expect(html).toContain('delivered');
    expect(html).toContain('Recipient unavailable');
    expect(html).toContain('?view=Guide&amp;topic=scheduling#guide-scheduling');
  });
});
