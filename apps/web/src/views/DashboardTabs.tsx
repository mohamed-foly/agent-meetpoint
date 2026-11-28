import type { PoolState } from '../data/store.ts';
import { Icon, type IconName } from './Icon.tsx';
import { isOpen } from './shared.ts';

export const dashboardViews = ['Overview', 'List', 'Tasks', 'Graph', 'Scheduled', 'Activity', 'Guide', 'Settings'] as const;
export type DashboardView = (typeof dashboardViews)[number];
export const viewInfo: Record<DashboardView, { label: string; description: string; icon: IconName }> = {
  Overview: { label: 'Overview', description: 'A clear view of the pool, and what needs your attention.', icon: 'overview' },
  List: { label: 'Agents', description: 'Find a session, inspect its activity, and manage its identity.', icon: 'users' },
  Tasks: { label: 'Tasks', description: 'Follow work from the first request to its final result.', icon: 'tasks' },
  Graph: { label: 'Network', description: 'Explore the relationships between agents, channels, and work.', icon: 'network' },
  Scheduled: { label: 'Scheduled', description: 'See what is coming up and review recent execution outcomes.', icon: 'calendar' },
  Activity: { label: 'Activity', description: 'Read recent conversations and task updates as they arrive.', icon: 'activity' },
  Guide: { label: 'Guide', description: 'Get oriented, understand the signals, and find your next step.', icon: 'help' },
  Settings: { label: 'Settings', description: 'Personalize your workspace and manage your preferences.', icon: 'settings' },
};

export function DashboardTabs({
  view,
  onChange,
  state,
  loaded,
}: {
  view: DashboardView;
  onChange: (view: DashboardView) => void;
  state: PoolState;
  loaded: boolean;
}) {
  const counts: Partial<Record<DashboardView, number>> = {
    List: state.agentCounts.online,
    Tasks: Object.values(state.tasks).filter(isOpen).length,
    Scheduled: Object.values(state.schedules).filter((schedule) => schedule.status === 'pending' || schedule.status === 'running')
      .length,
  };
  return (
    <nav className="workspace-navigation" aria-label="Workspace">
      {dashboardViews.map((item) => {
        const info = viewInfo[item];
        const query = new URLSearchParams(location.search);
        query.set('view', item);
        return (
          <a
            key={item}
            href={`?${query}`}
            className={`nav-item${view === item ? ' active' : ''}${item === 'Guide' ? ' nav-guide' : ''}`}
            aria-current={view === item ? 'page' : undefined}
            onClick={(event) => {
              if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onChange(item);
            }}
          >
            <Icon name={info.icon} size={18} />
            <span>{info.label}</span>
            {loaded && counts[item] !== undefined && (
              <span className="nav-count">
                {counts[item]}
                <span className="sr-only">{item === 'List' ? ' online' : ' active'}</span>
              </span>
            )}
          </a>
        );
      })}
    </nav>
  );
}
