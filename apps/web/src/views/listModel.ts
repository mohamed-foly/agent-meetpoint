import { type Agent, agentKindSchema, agentListQuerySchema, presenceSchema } from '@agent-meetpoint/protocol';
import type { PoolState } from '../data/store.ts';
import { agentLabel, connectionText } from './labels.ts';

export type SortColumn = 'name' | 'kind' | 'presence' | 'activity' | 'connections';
export interface ListOptions {
  search: string;
  kind: string;
  presence: string;
  hideOffline: boolean;
  sort: SortColumn | 'recent';
  descending: boolean;
  archived: ReturnType<typeof agentListQuerySchema.parse>['archived'];
}
export const columns: { key: SortColumn; label: string }[] = [
  { key: 'name', label: 'Name' },
  { key: 'kind', label: 'Kind' },
  { key: 'presence', label: 'Presence' },
  { key: 'activity', label: 'Activity' },
  { key: 'connections', label: 'Connections' },
];
export function readListOptions(search: string): ListOptions {
  const query = new URLSearchParams(search);
  const kind = agentKindSchema.safeParse(query.get('kind'));
  const presence = presenceSchema.safeParse(query.get('presence'));
  return {
    search: query.get('search') ?? '',
    kind: kind.success ? kind.data : '',
    presence: presence.success ? presence.data : '',
    hideOffline: query.get('hideOffline') === '1',
    sort: columns.find((column) => column.key === query.get('sort'))?.key ?? 'recent',
    descending: query.get('direction') === 'desc',
    archived: agentListQuerySchema.safeParse({ archived: query.get('archived') ?? 'exclude' }).data?.archived ?? 'exclude',
  };
}
export function writeListOptions(search: string, options: ListOptions): string {
  const query = new URLSearchParams(search);
  for (const [key, value] of Object.entries({
    search: options.search,
    kind: options.kind,
    presence: options.presence,
    hideOffline: options.hideOffline ? '1' : '',
    sort: options.sort === 'recent' ? '' : options.sort,
    direction: options.descending ? 'desc' : '',
    archived: options.archived === 'exclude' ? '' : options.archived,
  })) {
    if (value) query.set(key, value);
    else query.delete(key);
  }
  return query.toString();
}
export function selectAgents(state: PoolState, options: ListOptions): Agent[] {
  const text = options.search.trim().toLocaleLowerCase();
  const value = (agent: Agent): string => {
    switch (options.sort) {
      case 'name':
        return agentLabel(agent.name, state);
      case 'connections':
        return connectionText(agent);
      case 'kind':
        return agent.kind;
      case 'presence':
        return agent.presence;
      case 'activity':
        return agent.activity ?? '';
      default:
        return '';
    }
  };
  return Object.values(state.agents)
    .filter(
      (agent) =>
        (options.archived === 'include' || (options.archived === 'only' ? agent.archivedAt != null : agent.archivedAt == null)) &&
        (!options.kind || agent.kind === options.kind) &&
        (!options.presence || agent.presence === options.presence) &&
        (!options.hideOffline || agent.presence === 'online') &&
        (!text ||
          [agentLabel(agent.name, state), agent.name, agent.kind, ...(agent.aliases ?? []), connectionText(agent)]
            .join(' ')
            .toLocaleLowerCase()
            .includes(text)),
    )
    .sort((a, b) =>
      options.sort === 'recent'
        ? Number(b.presence === 'online') - Number(a.presence === 'online') ||
          (b.activityAt ?? b.lastSeenAt ?? b.createdAt) - (a.activityAt ?? a.lastSeenAt ?? a.createdAt) ||
          a.name.localeCompare(b.name)
        : (value(a).localeCompare(value(b), undefined, { numeric: true }) || a.name.localeCompare(b.name)) *
          (options.descending ? -1 : 1),
    );
}
