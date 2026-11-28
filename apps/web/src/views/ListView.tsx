import { type Agent, agentKindSchema } from '@agent-meetpoint/protocol';
import { useEffect, useId, useState } from 'react';
import type { PoolState } from '../data/store.ts';
import { AgentAvatar } from './AgentAvatar.tsx';
import { LabelOrigin, LastSeen, RestoreButton } from './AgentMeta.tsx';
import { BrandArt } from './BrandArt.tsx';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel, connectionText, shortId } from './labels.ts';
import { columns, readListOptions, type SortColumn, selectAgents, writeListOptions } from './listModel.ts';
import { QuotaDifference, QuotaMeters, quotaDiffers, sharedQuotas } from './QuotaMeters.tsx';

function AgentIdentity({ agent, state, onSelect }: { agent: Agent; state: PoolState; onSelect: (name: string) => void }) {
  return (
    <div className="directory-identity">
      <AgentAvatar agent={agent} />
      <div>
        <button className="agent-name" type="button" title={agent.name} onClick={() => onSelect(agent.name)}>
          {agentLabel(agent.name, state)}
        </button>
        <div className="identity-caption">
          <span title={agent.name}>{agent.aliases?.[0] ? `@${agent.aliases[0]}` : shortId(agent.id)}</span>
          <LabelOrigin agent={agent} />
        </div>
        <LastSeen agent={agent} />
        {(agent.connections?.length ?? 0) > 1 && (
          <p className="shared-warning">Shared inbox · {agent.connections?.length} live sessions</p>
        )}
      </div>
    </div>
  );
}
function Connections({ agent }: { agent: Agent }) {
  const connections = agent.connections ?? [];
  return (
    <div className="connection-summary" title={connectionText(agent)}>
      <span>
        <Icon name="terminal" size={13} />
        {agent.connections === undefined
          ? 'Connection details not reported'
          : connections.length
            ? `${connections.length} ${connections.length === 1 ? 'connection' : 'connections'}`
            : 'No reported connections'}
      </span>
      {connections[0]?.host && <small>{connections[0].host}</small>}
    </div>
  );
}
export function ListView({
  state,
  onSelect,
  onRestored,
  mock = false,
}: {
  state: PoolState;
  onSelect: (name: string) => void;
  onRestored?: (agent: Agent) => void;
  mock?: boolean;
}) {
  const controlsId = useId();
  const [options, setOptions] = useState(() => readListOptions(location.search));
  const [section, setSection] = useState('agents');
  const [channelQuery, setChannelQuery] = useState('');
  const [channelType, setChannelType] = useState('');
  useEffect(() => {
    const change = () => setOptions(readListOptions(location.search));
    window.addEventListener('popstate', change);
    return () => window.removeEventListener('popstate', change);
  }, []);
  useEffect(() => {
    const query = writeListOptions(location.search, options);
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
  }, [options]);
  const agents = selectAgents(state, options);
  const all = Object.values(state.agents);
  const quotaAgents = all.filter(
    (agent) =>
      options.archived === 'include' || (options.archived === 'only' ? agent.archivedAt != null : agent.archivedAt == null),
  );
  const common = sharedQuotas(quotaAgents);
  const sort = (key: SortColumn) =>
    setOptions((current) => ({ ...current, sort: key, descending: current.sort === key && !current.descending }));
  const activeFilters = Boolean(
    options.search || options.kind || options.presence || options.hideOffline || options.archived !== 'exclude',
  );
  const channels = Object.values(state.channels).filter(
    (channel) =>
      (!channelType || channel.visibility === channelType) &&
      (!channelQuery.trim() ||
        `${channelLabel(channel, state)} ${channel.name} ${channel.topic ?? ''} ${channel.members.map((member) => agentLabel(member.agent, state)).join(' ')}`
          .toLowerCase()
          .includes(channelQuery.trim().toLowerCase())),
  );
  return (
    <section className="list-view" aria-label="Pool directory">
      <div className="directory-topline">
        <fieldset className="directory-sections">
          <legend className="sr-only">Directory section</legend>
          <button type="button" aria-pressed={section === 'agents'} onClick={() => setSection('agents')}>
            <Icon name="users" size={16} />
            Agents<span>{all.length}</span>
          </button>
          <button type="button" aria-pressed={section === 'channels'} onClick={() => setSection('channels')}>
            <Icon name="channels" size={16} />
            Channels<span>{Object.keys(state.channels).length}</span>
          </button>
        </fieldset>
        <span className="directory-subtitle">Open any item to inspect it</span>
      </div>
      <div hidden={section !== 'agents'}>
        <div className="directory-controls">
          <div className="directory-field directory-search">
            <label htmlFor={`${controlsId}-search`}>Search agents</label>
            <div className="search-field">
              <Icon name="search" size={17} />
              <input
                id={`${controlsId}-search`}
                type="search"
                value={options.search}
                placeholder="Name, alias, provider or connection…"
                onChange={(event) => setOptions({ ...options, search: event.target.value })}
              />
            </div>
          </div>
          <div className="directory-field">
            <label htmlFor={`${controlsId}-kind`}>Provider</label>
            <select
              id={`${controlsId}-kind`}
              value={options.kind}
              onChange={(event) => setOptions({ ...options, kind: event.target.value })}
            >
              <option value="">All providers</option>
              {agentKindSchema.options.map((kind) => (
                <option key={kind} value={kind}>
                  {kind.charAt(0).toUpperCase() + kind.slice(1)}
                </option>
              ))}
            </select>
          </div>
          <div className="directory-field">
            <label htmlFor={`${controlsId}-presence`}>Presence</label>
            <select
              id={`${controlsId}-presence`}
              value={options.hideOffline ? 'online' : options.presence}
              onChange={(event) => setOptions({ ...options, presence: event.target.value, hideOffline: false })}
            >
              <option value="">All presence</option>
              <option value="online">Online</option>
              <option value="offline">Offline</option>
            </select>
          </div>
          <div className="directory-field">
            <label htmlFor={`${controlsId}-archived`}>Archive</label>
            <select
              id={`${controlsId}-archived`}
              value={options.archived}
              onChange={(event) =>
                setOptions({ ...options, archived: readListOptions(`?archived=${event.target.value}`).archived })
              }
            >
              <option value="exclude">Hide archived</option>
              <option value="include">Include archived</option>
              <option value="only">Archived only</option>
            </select>
          </div>
        </div>
        <div className="directory-results-bar">
          <p className="directory-count" role="status">
            <strong>{agents.length}</strong> of {all.length} agents
            {activeFilters && (
              <button type="button" className="text-button" onClick={() => setOptions(readListOptions(''))}>
                Clear filters
              </button>
            )}
          </p>
          <div className="directory-sort">
            <label htmlFor={`${controlsId}-sort`}>Sort</label>
            <select
              id={`${controlsId}-sort`}
              value={options.sort}
              onChange={(event) =>
                setOptions({ ...options, sort: columns.find((column) => column.key === event.target.value)?.key ?? 'recent' })
              }
            >
              <option value="recent">Online first · recent activity</option>
              {columns.map((column) => (
                <option key={column.key} value={column.key}>
                  {column.label}
                </option>
              ))}
            </select>
            {options.sort !== 'recent' && (
              <button
                className="sort-direction"
                type="button"
                aria-label={options.descending ? 'Sort ascending' : 'Sort descending'}
                onClick={() => setOptions({ ...options, descending: !options.descending })}
              >
                {options.descending ? '↓' : '↑'}
              </button>
            )}
          </div>
        </div>
        <div className="desktop-directory surface-section table-wrap">
          <table className="agent-table">
            <caption className="sr-only">Agent identities, provider, presence, latest activity and connections</caption>
            <colgroup>
              <col className="col-name" />
              <col className="col-kind" />
              <col className="col-presence" />
              <col className="col-activity" />
              <col className="col-connections" />
            </colgroup>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th
                    key={column.key}
                    scope="col"
                    aria-sort={options.sort === column.key ? (options.descending ? 'descending' : 'ascending') : 'none'}
                  >
                    <button type="button" onClick={() => sort(column.key)}>
                      {column.key === 'kind' ? 'Provider' : column.label}
                      {options.sort === column.key && <span>{options.descending ? '↓' : '↑'}</span>}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {agents.map((agent) => (
                <tr key={agent.name} data-agent={agent.name}>
                  <th scope="row">
                    <AgentIdentity agent={agent} state={state} onSelect={onSelect} />
                    <RestoreButton agent={agent} mock={mock} {...(onRestored ? { onRestored } : {})} />
                  </th>
                  <td>
                    <span className={`provider-name kind-${agent.kind}`}>{agent.kind}</span>
                  </td>
                  <td>
                    <span className={`presence-label ${agent.presence}`}>
                      <span className="status-dot" />
                      {agent.presence}
                    </span>
                  </td>
                  <td>
                    <p className="cell-text">{agent.activity || 'Activity not reported'}</p>
                    {agent.activitySource && (
                      <small className="activity-source">
                        {agent.activitySource === 'manual'
                          ? 'Agent status'
                          : agent.activitySource === 'heartbeat'
                            ? 'Connection signal'
                            : `From ${agent.activitySource}`}
                      </small>
                    )}
                  </td>
                  <td>
                    <Connections agent={agent} />
                    {quotaDiffers(agent, common) && <QuotaDifference agent={agent} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mobile-directory">
          {agents.map((agent) => (
            <article key={agent.name} className="directory-card" data-agent={agent.name}>
              <div className="mobile-agent-top">
                <AgentIdentity agent={agent} state={state} onSelect={onSelect} />
                <span className={`presence-label ${agent.presence}`}>
                  <span className="status-dot" />
                  {agent.presence}
                </span>
              </div>
              <div className="mobile-agent-details">
                <span className={`provider-name kind-${agent.kind}`}>{agent.kind}</span>
                <Connections agent={agent} />
              </div>
              <p className="mobile-agent-activity">{agent.activity || 'Activity not reported'}</p>
              <RestoreButton agent={agent} mock={mock} {...(onRestored ? { onRestored } : {})} />
              {quotaDiffers(agent, common) && <QuotaDifference agent={agent} />}
            </article>
          ))}
        </div>
        {!agents.length && (
          <div className="directory-empty surface-section">
            {all.length ? (
              <Icon name="search" size={28} />
            ) : (
              <BrandArt kind="empty-states" name="empty-agents" className="brand-empty" />
            )}
            <h3>{all.length ? 'No agents match these filters' : 'No agent sessions yet'}</h3>
            <p>
              {all.length
                ? 'Try another name, include archived sessions, or clear your filters.'
                : 'Connect an agent to your local hub. Its identity and activity will appear here.'}
            </p>
            {activeFilters && (
              <button type="button" onClick={() => setOptions(readListOptions(''))}>
                Clear filters
              </button>
            )}
          </div>
        )}
        <QuotaMeters agents={quotaAgents} />
        <p className="directory-footnote">
          <Icon name="info" size={14} />
          Online means connected. Latest activity can be an earlier message, task update, or agent status.
        </p>
      </div>
      <div hidden={section !== 'channels'}>
        <div className="directory-controls">
          <div className="directory-field directory-search">
            <label htmlFor={`${controlsId}-channels`}>Search channels</label>
            <div className="search-field">
              <Icon name="search" size={17} />
              <input
                id={`${controlsId}-channels`}
                type="search"
                value={channelQuery}
                placeholder="Channel, member or topic…"
                onChange={(event) => setChannelQuery(event.target.value)}
              />
            </div>
          </div>
          <div className="directory-field">
            <label htmlFor={`${controlsId}-visibility`}>Visibility</label>
            <select id={`${controlsId}-visibility`} value={channelType} onChange={(event) => setChannelType(event.target.value)}>
              <option value="">All channels</option>
              <option value="public">Public</option>
              <option value="private">Private</option>
              <option value="direct">Direct messages</option>
            </select>
          </div>
        </div>
        <p className="directory-count" role="status">
          {channels.length} channels
        </p>
        <div className="channel-directory surface-section">
          {channels.map((channel) => (
            <article className="channel-directory-row" key={channel.name}>
              <span className={`channel-avatar ${channel.visibility}`}>
                <Icon
                  name={channel.visibility === 'private' ? 'lock' : channel.visibility === 'direct' ? 'users' : 'channels'}
                  size={20}
                />
              </span>
              <div>
                <button type="button" className="agent-name" title={channel.name} onClick={() => onSelect(`#${channel.name}`)}>
                  {channelLabel(channel, state)}
                </button>
                <p>{channel.topic || (channel.visibility === 'direct' ? 'Direct conversation' : 'No topic set')}</p>
                <small>{channel.members.map((member) => agentLabel(member.agent, state)).join(' · ') || 'No members'}</small>
              </div>
              <div className="channel-info">
                <span>{channel.visibility}</span>
                <small>{channel.members.length} members</small>
              </div>
              <button
                className="icon-button"
                type="button"
                aria-label={`Inspect ${channelLabel(channel, state)}`}
                onClick={() => onSelect(`#${channel.name}`)}
              >
                <Icon name="chevron-right" size={17} />
              </button>
            </article>
          ))}
        </div>
        {!channels.length && (
          <div className="directory-empty surface-section">
            <Icon name="channels" size={25} />
            <h3>No channels to show</h3>
            <p>
              {channelQuery || channelType
                ? 'Try another search or visibility filter.'
                : 'Shared channels and direct conversations appear when agents create them.'}
            </p>
            {(channelQuery || channelType) && (
              <button
                type="button"
                onClick={() => {
                  setChannelQuery('');
                  setChannelType('');
                }}
              >
                Clear channel filters
              </button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
