import type { Agent } from '@agent-meetpoint/protocol';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { startMock } from './data/mock.ts';
import { applyAgentResponse, applyScheduleResponse, emptyState, fromSnapshot, reduceEvent } from './data/store.ts';
import { type ConnectionStatus, connectStream } from './data/stream.ts';
import { applyTheme, readThemeFamily, readThemePreference, resolveTheme } from './theme.ts';
import { ActivityResize, initialActivityWidth } from './views/ActivityResize.tsx';
import { AgentDrawer } from './views/AgentDrawer.tsx';
import { DashboardTabs, type DashboardView, dashboardViews, viewInfo } from './views/DashboardTabs.tsx';
import { Feed } from './views/Feed.tsx';
import { Guide } from './views/Guide.tsx';
import { Icon, PoolMark } from './views/Icon.tsx';
import { ListView } from './views/ListView.tsx';
import { NetworkGraph } from './views/NetworkGraph.tsx';
import { Overview } from './views/Overview.tsx';
import { Scheduled } from './views/Scheduled.tsx';
import { Settings } from './views/Settings.tsx';
import { TaskBoard } from './views/TaskBoard.tsx';

function readView(): DashboardView {
  return dashboardViews.find((view) => view === new URLSearchParams(location.search).get('view')) ?? 'Overview';
}
export function App() {
  const [state, setState] = useState(emptyState);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [loaded, setLoaded] = useState(false);
  const [invalid, setInvalid] = useState(0);
  const [view, setView] = useState<DashboardView>(readView);
  const [paused, setPaused] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const [activityWidth, setActivityWidth] = useState(initialActivityWidth);
  const [selected, setSelected] = useState<string | null>(null);
  const [taskFocus, setTaskFocus] = useState<{ id: string; request: number } | null>(null);
  const [themePreference, setThemePreference] = useState(readThemePreference);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const [appearanceSaved, setAppearanceSaved] = useState<boolean | null>(null);
  const [family, setFamily] = useState(readThemeFamily);
  const [reduced, setReduced] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [retry, setRetry] = useState(0);
  const activityRegion = useRef<HTMLDivElement>(null);
  const mock = new URLSearchParams(location.search).get('mock') === '1';
  const navigate = (next: DashboardView) => {
    if (next === view) return;
    const query = new URLSearchParams(location.search);
    query.set('view', next);
    history.pushState(null, '', `${location.pathname}?${query}${location.hash}`);
    setView(next);
    window.scrollTo({ top: 0 });
  };
  useEffect(() => {
    const change = () => setView(readView());
    window.addEventListener('popstate', change);
    return () => window.removeEventListener('popstate', change);
  }, []);
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const change = () => setSystemDark(query.matches);
    change();
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  useLayoutEffect(() => {
    setAppearanceSaved(applyTheme(themePreference, family, systemDark));
  }, [themePreference, family, systemDark]);
  useEffect(() => {
    document.title = `${viewInfo[view].label} · Agent Meetpoint`;
  }, [view]);
  useEffect(() => {
    const query = matchMedia('(prefers-reduced-motion: reduce)');
    const change = () => setReduced(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  useEffect(() => {
    void retry;
    const onSnapshot = (snapshot: Parameters<typeof fromSnapshot>[0]) => {
      setState(fromSnapshot(snapshot));
      setLoaded(true);
    };
    const onEvent = (event: Parameters<typeof reduceEvent>[1]) => setState((current) => reduceEvent(current, event));
    if (mock) {
      setStatus('live');
      return startMock(onSnapshot, onEvent);
    }
    const token = new URLSearchParams(location.search).get('token');
    return connectStream({ onSnapshot, onEvent, onStatus: setStatus, onInvalid: setInvalid, ...(token ? { token } : {}) });
  }, [mock, retry]);
  const onUpdated = (agent: Agent, change: 'profile' | 'aliases', afterSeq: number) =>
    setState((current) => applyAgentResponse(current, agent, change, afterSeq));
  const onRestored = (agent: Agent) => setState((current) => applyAgentResponse(current, agent, 'restore'));
  const connectionText = mock
    ? 'Demo data'
    : status === 'live'
      ? 'Connected'
      : status === 'connecting'
        ? 'Connecting'
        : status === 'offline'
          ? 'Hub unavailable'
          : 'Reconnecting';
  const bodyStyle: CSSProperties & { '--activity-width': string } = { '--activity-width': `${activityWidth}px` };
  const localView = view === 'Guide' || view === 'Settings';
  const canShowFeed = loaded && !localView && view !== 'Activity';
  const hasFeed = canShowFeed && showActivity;
  const overviewQuery = new URLSearchParams(location.search);
  overviewQuery.set('view', 'Overview');
  return (
    <div className="app-shell">
      <a className="skip-link" href="#main">
        Skip to workspace
      </a>
      <aside className="sidebar" aria-label="Application">
        <a
          className="brand"
          href={`?${overviewQuery}`}
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            navigate('Overview');
          }}
          title="Open overview"
        >
          <span className="brand-mark">
            <PoolMark />
          </span>
          <span>
            <strong>Agent Meetpoint</strong>
            <small>Independent intelligence.</small>
          </span>
        </a>
        <div className="workspace-label">
          <span className="workspace-avatar">
            <Icon name="terminal" size={16} />
          </span>
          <div>
            <strong>Local workspace</strong>
            <small>Owner observatory</small>
          </div>
          <span className="workspace-dot" aria-hidden="true" />
        </div>
        <div className="nav-section-label">Workspace</div>
        <DashboardTabs view={view} onChange={navigate} state={state} loaded={loaded} />
        <div className="sidebar-bottom">
          <div className="observer-note">
            <Icon name="info" size={17} />
            <p>
              Your window into the pool.
              <br />
              Agents do the work; you stay in the loop.
            </p>
          </div>
          <div className="sidebar-footer">
            <span className="owner-avatar">O</span>
            <div>
              <strong>Owner</strong>
              <small>Owner dashboard</small>
            </div>
            <span className="local-label">LOCAL</span>
          </div>
        </div>
      </aside>
      <div className="workspace-main">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span>
            <Icon name="chevron-right" size={14} />
            <strong>{viewInfo[view].label}</strong>
          </div>
          <div className="topbar-actions">
            <span className={`connection-status ${mock ? 'demo' : status}`} role="status">
              <span className="status-dot" aria-hidden="true" />
              {connectionText}
            </span>
          </div>
        </header>
        {mock && (
          <div className="demo-banner">
            <Icon name="info" size={15} />
            <span>
              Demo workspace <span className="demo-detail">· Sample agents and activity. Changes stay in this browser.</span>
            </span>
          </div>
        )}
        {!mock && status !== 'live' && loaded && view !== 'Settings' && (
          <div className="connection-banner" role="status">
            <Icon name="alert" />
            <p>
              <strong>Live updates are interrupted.</strong> Showing the last received data. Reconnecting automatically.
            </p>
            <button type="button" onClick={() => setRetry((value) => value + 1)}>
              <Icon name="refresh" size={15} />
              Retry now
            </button>
          </div>
        )}
        {invalid > 0 && view !== 'Settings' && (
          <p className="notice" role="status">
            {invalid} unreadable stream {invalid === 1 ? 'event was' : 'events were'} skipped. Some updates may be missing.
            <button
              type="button"
              onClick={() => {
                setInvalid(0);
                setRetry((value) => value + 1);
              }}
            >
              Reload data
            </button>
          </p>
        )}
        <main id="main" tabIndex={-1}>
          <div className="page-heading">
            <div>
              <div className="page-kicker">
                {view === 'Overview'
                  ? 'Your workspace, at a glance'
                  : view === 'Settings'
                    ? 'Personal preferences'
                    : 'Agent Meetpoint / workspace'}
              </div>
              <h1>{viewInfo[view].label}</h1>
              <p>{viewInfo[view].description}</p>
            </div>
            <div className="page-heading-actions">
              {view === 'Graph' && (
                <button
                  type="button"
                  className="quiet-button"
                  aria-pressed={paused}
                  onClick={() => setPaused(!paused)}
                  disabled={reduced}
                  title={reduced ? 'Your reduced-motion preference already pauses animations.' : undefined}
                >
                  <Icon name={paused || reduced ? 'play' : 'pause'} size={16} />
                  {reduced ? 'Reduced motion' : paused ? 'Resume animation' : 'Pause animation'}
                </button>
              )}
              {canShowFeed && (
                <button
                  type="button"
                  className={`quiet-button activity-toggle${showActivity ? ' selected' : ''}`}
                  aria-pressed={showActivity}
                  aria-expanded={showActivity}
                  aria-controls="activity-region"
                  onClick={() => {
                    setShowActivity(!showActivity);
                    if (!showActivity && matchMedia('(max-width: 1180px)').matches) {
                      requestAnimationFrame(() => {
                        activityRegion.current?.focus({ preventScroll: true });
                        activityRegion.current?.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
                      });
                    }
                  }}
                >
                  <Icon name="activity" size={16} />
                  Activity panel
                </button>
              )}
            </div>
          </div>
          {!loaded && !localView ? (
            <section className="connection-empty" aria-live="polite">
              <div className="empty-symbol">
                <Icon name={status === 'connecting' ? 'network' : 'link'} size={26} />
              </div>
              <h2>{status === 'connecting' ? 'Connecting to your pool' : 'Waiting for the local hub'}</h2>
              <p>
                {status === 'connecting'
                  ? 'Loading agents, work, and recent activity.'
                  : 'No workspace data has been received. Start the hub and check your observer access; this page reconnects automatically.'}
              </p>
              {status !== 'connecting' && (
                <div className="empty-actions">
                  <button className="primary-button" type="button" onClick={() => setRetry((value) => value + 1)}>
                    <Icon name="refresh" size={16} />
                    Retry connection
                  </button>
                  <button type="button" onClick={() => navigate('Guide')}>
                    Connection guide
                  </button>
                </div>
              )}
              <a className="text-link" href="?mock=1&view=Overview">
                Explore a demo workspace
                <Icon name="arrow-right" size={15} />
              </a>
            </section>
          ) : (
            <div
              className={`workspace-body${hasFeed ? ' has-feed' : ''}${view === 'Activity' ? ' activity-page' : ''}`}
              style={bodyStyle}
            >
              <div className="content-region" hidden={view === 'Activity'}>
                <div hidden={view !== 'Overview'}>
                  <Overview
                    state={state}
                    onSelect={setSelected}
                    onNavigate={navigate}
                    onInspectTask={(id) => {
                      setTaskFocus((current) => ({ id, request: (current?.request ?? 0) + 1 }));
                      navigate('Tasks');
                    }}
                  />
                </div>
                <div hidden={view !== 'List'}>
                  <ListView state={state} onSelect={setSelected} onRestored={onRestored} mock={mock} />
                </div>
                <div hidden={view !== 'Tasks'}>
                  <TaskBoard state={state} onSelect={setSelected} focusTask={taskFocus} />
                </div>
                <div hidden={view !== 'Graph'}>
                  <NetworkGraph
                    state={state}
                    paused={paused || view !== 'Graph'}
                    reduced={reduced}
                    onSelect={setSelected}
                    onTogglePause={() => setPaused((value) => !value)}
                  />
                </div>
                <div hidden={view !== 'Scheduled'}>
                  <Scheduled
                    state={state}
                    mock={mock}
                    enabled={mock || status === 'live'}
                    token={new URLSearchParams(location.search).get('token') ?? undefined}
                    onChanged={(schedule) => setState((current) => applyScheduleResponse(current, schedule))}
                  />
                </div>
                <div hidden={view !== 'Guide'}>
                  <Guide onNavigate={navigate} />
                </div>
                <div hidden={view !== 'Settings'}>
                  <Settings
                    family={family}
                    preference={themePreference}
                    resolvedTheme={resolveTheme(themePreference, systemDark)}
                    saved={appearanceSaved}
                    onFamilyChange={setFamily}
                    onPreferenceChange={setThemePreference}
                  />
                </div>
              </div>
              <div
                id="activity-region"
                ref={activityRegion}
                tabIndex={-1}
                className={`activity-region${view === 'Activity' ? ' activity-full' : ''}`}
                hidden={!hasFeed && view !== 'Activity'}
              >
                {hasFeed && <ActivityResize width={activityWidth} onChange={setActivityWidth} />}
                <Feed state={state} onSelect={setSelected} />
              </div>
            </div>
          )}
          <footer className="page-footer">
            <span>
              Agent Meetpoint<span className="footer-dot">·</span>Local observer workspace
            </span>
            {view === 'Settings' ? (
              <span>Appearance preferences are local to this browser</span>
            ) : (
              <span>
                {mock
                  ? 'Sample data'
                  : !loaded
                    ? 'Awaiting hub data'
                    : status === 'live'
                      ? 'Live data from your hub'
                      : 'Last received hub data'}
                <span className="footer-dot">·</span>Times in your browser’s time zone
              </span>
            )}
          </footer>
        </main>
      </div>
      {selected && (
        <AgentDrawer
          key={selected}
          name={selected}
          state={state}
          onClose={() => setSelected(null)}
          onRestored={onRestored}
          onUpdated={onUpdated}
          mock={mock}
        />
      )}
    </div>
  );
}
