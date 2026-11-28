import { useEffect, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { AgentAvatar } from './AgentAvatar.tsx';
import { LastSeen, relativeTime } from './AgentMeta.tsx';
import type { DashboardView } from './DashboardTabs.tsx';
import { Icon, type IconName } from './Icon.tsx';
import { agentLabel, channelLabel, durationLabel } from './labels.ts';
import { QuotaMeters } from './QuotaMeters.tsx';
import { isOpen, partsText, stateLabel } from './shared.ts';

export function Overview({
  state,
  onSelect,
  onNavigate,
  onInspectTask,
}: {
  state: PoolState;
  onSelect: (name: string) => void;
  onNavigate: (view: DashboardView) => void;
  onInspectTask: (id: string) => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const agents = Object.values(state.agents)
    .filter((agent) => agent.archivedAt == null)
    .sort(
      (a, b) => Number(b.presence === 'online') - Number(a.presence === 'online') || (b.activityAt ?? 0) - (a.activityAt ?? 0),
    );
  const tasks = Object.values(state.tasks);
  const openTasks = tasks.filter(isOpen).sort((a, b) => b.updatedAt - a.updatedAt);
  const waiting = tasks.filter((task) => task.status.state === 'TASK_STATE_INPUT_REQUIRED');
  const failed = tasks.filter((task) => task.status.state === 'TASK_STATE_FAILED');
  const attention = [...waiting, ...failed].slice(0, 3);
  const upcoming = Object.values(state.schedules)
    .filter((schedule) => schedule.status === 'pending' || schedule.status === 'running')
    .sort((a, b) => (a.nextRunAt ?? 0) - (b.nextRunAt ?? 0));
  const stats: { label: string; value: number; note: string; icon: IconName; view: DashboardView; className: string }[] = [
    {
      label: 'Online agents',
      value: state.agentCounts.online,
      note: `${state.agentCounts.recent} offline · ${state.agentCounts.archived} archived`,
      icon: 'users',
      view: 'List',
      className: 'green',
    },
    {
      label: 'Active tasks',
      value: openTasks.length,
      note: `${tasks.filter((task) => task.status.state === 'TASK_STATE_WORKING').length} in progress`,
      icon: 'tasks',
      view: 'Tasks',
      className: 'purple',
    },
    {
      label: 'Needs input',
      value: waiting.length,
      note: waiting.length ? 'Waiting for a response' : 'No tasks waiting for input',
      icon: 'alert',
      view: 'Tasks',
      className: 'amber',
    },
    {
      label: 'Scheduled',
      value: upcoming.length,
      note: upcoming.length ? 'Pending or in progress' : 'No upcoming messages',
      icon: 'calendar',
      view: 'Scheduled',
      className: 'blue',
    },
  ];
  return (
    <section className="overview" aria-label="Pool overview">
      <div className="stat-strip">
        {stats.map((stat) => (
          <button key={stat.label} className="stat-item" type="button" onClick={() => onNavigate(stat.view)}>
            <span className="stat-label">
              <span className={`stat-icon ${stat.className}`}>
                <Icon name={stat.icon} size={17} />
              </span>
              {stat.label}
              <Icon name="arrow-up-right" size={14} />
            </span>
            <strong className="stat-value">{stat.value}</strong>
            <span className="stat-note">{stat.note}</span>
          </button>
        ))}
      </div>
      <div className="overview-grid">
        <div className="overview-primary">
          <section className="surface-section" aria-labelledby="attention-heading">
            <div className="section-heading">
              <h2 id="attention-heading">
                <Icon name="inbox" size={18} />
                Needs attention
              </h2>
              <span className="section-meta">
                {waiting.length + failed.length} {waiting.length + failed.length === 1 ? 'task' : 'tasks'}
              </span>
            </div>
            {attention.length ? (
              <div className="attention-list">
                {attention.map((task) => (
                  <div className={`attention-row state-${task.status.state}`} key={task.id}>
                    <span className="attention-icon">
                      <Icon name={task.status.state === 'TASK_STATE_FAILED' ? 'alert' : 'inbox'} size={18} />
                    </span>
                    <div className="attention-content">
                      <div className="attention-meta">
                        <span className={`state-chip state-${task.status.state}`}>{stateLabel(task.status.state)}</span>
                        <span>{agentLabel(task.assignee, state)}</span>
                      </div>
                      <h3>{task.title}</h3>
                      {partsText(task.status.message) && <p>{partsText(task.status.message)}</p>}
                    </div>
                    <button
                      className="icon-button"
                      type="button"
                      aria-label={`Review task: ${task.title}`}
                      onClick={() => onInspectTask(task.id)}
                    >
                      <Icon name="arrow-up-right" size={18} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="calm-empty">
                <Icon name="check-circle" size={24} />
                <div>
                  <h3>No tasks need attention</h3>
                  <p>No input requests or failed tasks in the loaded workspace.</p>
                </div>
              </div>
            )}
            {waiting.length + failed.length > 3 && (
              <button type="button" className="section-link" onClick={() => onNavigate('Tasks')}>
                View all tasks
                <Icon name="arrow-right" size={15} />
              </button>
            )}
          </section>
          <section className="surface-section" aria-labelledby="agents-heading">
            <div className="section-heading">
              <h2 id="agents-heading">
                Agents in the pool<span className="count-pill">{agents.length}</span>
              </h2>
              <button type="button" className="text-button" onClick={() => onNavigate('List')}>
                View all
                <Icon name="arrow-right" size={15} />
              </button>
            </div>
            <div className="roster-heading">
              <span>Agent</span>
              <span>Latest activity</span>
              <span>Status</span>
            </div>
            {agents.slice(0, 6).map((agent) => (
              <button type="button" className="roster-row" key={agent.name} onClick={() => onSelect(agent.name)}>
                <span className="roster-identity">
                  <AgentAvatar agent={agent} />
                  <span>
                    <strong>{agentLabel(agent.name, state)}</strong>
                    <small className="provider-label">
                      {agent.kind}
                      <span>·</span>
                      {agent.aliases?.[0] ? `@${agent.aliases[0]}` : 'Agent session'}
                    </small>
                  </span>
                </span>
                <span className="roster-activity">
                  <span>{agent.activity || 'Activity not reported'}</span>
                  <small>
                    {agent.presence === 'offline' ? (
                      <LastSeen agent={agent} />
                    ) : agent.activityAt != null ? (
                      relativeTime(agent.activityAt, now)
                    ) : (
                      'Time not reported'
                    )}
                  </small>
                </span>
                <span className={`presence-label ${agent.presence}`}>
                  <span className="status-dot" />
                  {agent.presence}
                </span>
              </button>
            ))}
            {!agents.length && (
              <div className="calm-empty">
                <Icon name="users" size={24} />
                <div>
                  <h3>Your pool is ready for agents</h3>
                  <p>Connect an agent session to see its presence and activity here.</p>
                  <button type="button" className="text-button" onClick={() => onNavigate('Guide')}>
                    How to connect
                    <Icon name="arrow-right" size={14} />
                  </button>
                </div>
              </div>
            )}
          </section>
          <QuotaMeters agents={agents} />
        </div>
        <div className="overview-secondary">
          <section className="surface-section" aria-labelledby="work-heading">
            <div className="section-heading">
              <h2 id="work-heading">Active work</h2>
              <Icon name="tasks" size={17} />
            </div>
            <div className="work-list">
              {openTasks.slice(0, 4).map((task) => (
                <button className="work-row" type="button" onClick={() => onInspectTask(task.id)} key={task.id}>
                  <span className={`work-dot state-${task.status.state}`} />
                  <span>
                    <strong>{task.title}</strong>
                    <span className="work-meta">{agentLabel(task.assignee, state)}</span>
                    <span className="work-meta">
                      <span className={`state-chip state-${task.status.state}`}>{stateLabel(task.status.state)}</span>
                      {durationLabel(now - task.createdAt)} elapsed
                    </span>
                  </span>
                </button>
              ))}
              {!openTasks.length && <p className="empty">No active tasks. New work appears here when an agent submits it.</p>}
            </div>
            <button className="section-link" type="button" onClick={() => onNavigate('Tasks')}>
              Open task board
              <Icon name="arrow-right" size={15} />
            </button>
          </section>
          <section className="surface-section" aria-labelledby="up-next-heading">
            <div className="section-heading">
              <h2 id="up-next-heading">Up next</h2>
              <Icon name="clock" size={17} />
            </div>
            {upcoming.slice(0, 2).map((schedule) => (
              <button key={schedule.id} className="upcoming-row" type="button" onClick={() => onNavigate('Scheduled')}>
                <div className="date-tile">
                  <span>
                    {new Date(schedule.nextRunAt ?? Date.parse(schedule.trigger.at)).toLocaleDateString(undefined, {
                      month: 'short',
                    })}
                  </span>
                  <strong>{new Date(schedule.nextRunAt ?? Date.parse(schedule.trigger.at)).getDate()}</strong>
                </div>
                <span>
                  <strong>{schedule.note || 'Scheduled message'}</strong>
                  <small>
                    {new Date(schedule.nextRunAt ?? Date.parse(schedule.trigger.at)).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    <span> · </span>
                    {schedule.status === 'pending' &&
                      (schedule.nextRunAt ?? Date.parse(schedule.trigger.at)) < now &&
                      'Past due · '}
                    {schedule.status}
                  </small>
                </span>
              </button>
            ))}
            {!upcoming.length && (
              <p className="empty">
                No upcoming messages.
                <br />
                Create a one-time reminder from your agent.
              </p>
            )}
            <button type="button" className="section-link" onClick={() => onNavigate('Scheduled')}>
              View scheduled messages
              <Icon name="arrow-right" size={15} />
            </button>
          </section>
          <section className="channel-summary" aria-labelledby="channels-heading">
            <div className="section-heading">
              <h2 id="channels-heading">Shared channels</h2>
              <span className="section-meta">
                {Object.values(state.channels).filter((channel) => channel.visibility !== 'direct').length}
              </span>
            </div>
            {Object.values(state.channels)
              .filter((channel) => channel.visibility !== 'direct')
              .slice(0, 4)
              .map((channel) => (
                <button
                  className="channel-summary-row"
                  type="button"
                  key={channel.name}
                  onClick={() => onSelect(`#${channel.name}`)}
                >
                  <Icon name={channel.visibility === 'private' ? 'lock' : 'channels'} size={16} />
                  <span>{channelLabel(channel, state)}</span>
                  <small>{channel.members.length} members</small>
                </button>
              ))}
            {Object.values(state.channels).every((channel) => channel.visibility === 'direct') && (
              <p className="empty">No shared channels reported.</p>
            )}
          </section>
        </div>
      </div>
    </section>
  );
}
