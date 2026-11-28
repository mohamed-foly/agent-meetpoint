import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { usabilitySnapshot } from '../../tests/fixture.ts';
import { fromSnapshot } from '../data/store.ts';
import { matchingOptions, nextOption } from './comboboxModel.ts';
import { GraphNode } from './GraphNode.tsx';
import { SearchPicker } from './SearchPicker.tsx';

describe('graph labels and searchable filters', () => {
  it('starts every agent and channel accessible name with the exact visible text', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const names = [
      ...Object.keys(state.agents),
      ...Object.values(state.channels)
        .filter((channel) => channel.visibility !== 'direct')
        .map((channel) => channel.name),
    ];
    for (const name of names) {
      const html = renderToStaticMarkup(
        createElement(
          'svg',
          null,
          createElement(GraphNode, { id: name, name, state, onSelect: () => undefined, onFocus: () => undefined }),
        ),
      );
      const accessible = html.match(/aria-label="([^"]*)"/)?.[1];
      const visible = [...html.matchAll(/<text\b[^>]*>(.*?)<\/text>/gs)]
        .map((match) => match[1])
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      expect(visible.length).toBeGreaterThan(0);
      expect(accessible?.replace(/\s+/g, ' ').startsWith(visible)).toBe(true);
      expect(html).toContain('role="button"');
      expect(html).toContain('tabindex="0"');
      expect(html).not.toContain('node-initial');
    }
  });

  it('preserves the visible prefix when labels and activity lines are truncated', () => {
    const state = fromSnapshot(usabilitySnapshot());
    const agent = state.agents['claude-lead'];
    if (!agent) throw new Error('Missing fixture');
    agent.displayName = 'Long graph label '.repeat(7);
    agent.activity = 'Reviewing the next delivery '.repeat(5);
    const html = renderToStaticMarkup(
      createElement(
        'svg',
        null,
        createElement(GraphNode, {
          id: agent.name,
          name: agent.name,
          state,
          onSelect: () => undefined,
          onFocus: () => undefined,
        }),
      ),
    );
    const prefix = `${agent.displayName.slice(0, 32)} ${agent.activity.slice(0, 40)}`;
    expect(html).toContain(`aria-label="${prefix}. online claude agent`);
    expect(html).toContain(agent.displayName);
    expect(html).toContain(agent.activity);
  });

  it('renders one labelled combobox input with a placeholder and a controlled listbox', () => {
    const html = renderToStaticMarkup(
      createElement(SearchPicker, {
        label: 'Agent',
        value: '',
        onChange: () => undefined,
        options: [{ value: 'worker', label: 'Review worker', search: 'Codex build-host' }],
      }),
    );
    expect([...html.matchAll(/<input\b/g)]).toHaveLength(1);
    expect(html).not.toContain('<select');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('placeholder="Search agents…"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('role="listbox"');
    const selected = renderToStaticMarkup(
      createElement(SearchPicker, {
        label: 'Channel',
        value: 'general',
        onChange: () => undefined,
        options: [{ value: 'general', label: '#general', search: 'general' }],
      }),
    );
    expect(selected).toContain('value="#general"');
    expect(selected).toContain('aria-label="Clear channel filter"');
  });

  it('searches friendly labels and connection text, with a real empty result', () => {
    const options = [
      { value: 'worker', label: 'Review worker', search: 'Codex build-host' },
      { value: 'lead', label: 'Project lead', search: 'Claude' },
    ];
    expect(matchingOptions(options, '  BUILD-host ', 'All agents').map((option) => option.value)).toEqual(['worker']);
    expect(matchingOptions(options, 'project', 'All agents').map((option) => option.value)).toEqual(['lead']);
    expect(matchingOptions(options, '', 'All agents')).toHaveLength(3);
    expect(matchingOptions(options, 'missing', 'All agents')).toEqual([]);
  });

  it('navigates up, down and around the filtered list including the clear-all entry', () => {
    const options = matchingOptions([{ value: 'worker', label: 'Worker', search: '' }], '', 'All agents');
    expect(nextOption(options, null, 1)).toBe('');
    expect(nextOption(options, null, -1)).toBe('worker');
    expect(nextOption(options, '', 1)).toBe('worker');
    expect(nextOption(options, 'worker', 1)).toBe('');
    expect(nextOption(options, '', -1)).toBe('worker');
    expect(nextOption([], null, 1)).toBeNull();
  });
});
