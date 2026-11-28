import { type Agent, aliasSchema, profileRequestSchema } from '@agent-meetpoint/protocol';
import { useEffect, useId, useRef, useState } from 'react';
import { changeAgentAlias, type PendingRenameRequest, pendingAgentRename, renameAgent } from '../data/agentEdits.ts';
import type { PoolState } from '../data/store.ts';
import { AgentAvatar } from './AgentAvatar.tsx';
import { LabelOrigin, LastSeen, RestoreButton } from './AgentMeta.tsx';
import { DeliveryStatus } from './DeliveryStatus.tsx';
import { Icon } from './Icon.tsx';
import { agentLabel, channelLabel } from './labels.ts';
import { MessageParts } from './MessageParts.tsx';
import { QuotaFreshness, QuotaWindows } from './QuotaMeters.tsx';
import { isOpen, stateLabel, timeLabel } from './shared.ts';
import { AppearancePicker } from './visualIdentity.tsx';
import './drawer.css';

export function AgentDrawer({
  name,
  state,
  onClose,
  onRestored,
  onUpdated,
  mock = false,
}: {
  name: string;
  state: PoolState;
  onClose: () => void;
  onRestored?: (agent: Agent) => void;
  onUpdated?: (agent: Agent, change: 'profile' | 'aliases', afterSeq: number) => void;
  mock?: boolean;
}) {
  const selectedChannel = name.startsWith('#') ? name.slice(1) : name;
  const agent = name.startsWith('#') ? undefined : state.agents[name];
  const channel = agent ? undefined : state.channels[selectedChannel];
  const currentName = agent?.displayName ?? agent?.name ?? '';
  const [draftName, setDraftName] = useState(currentName);
  const [draftBase, setDraftBase] = useState(currentName);
  const [alias, setAlias] = useState('');
  const [nameError, setNameError] = useState('');
  const [aliasError, setAliasError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const inFlight = useRef(false);
  const [acceptedRename, setAcceptedRename] = useState<PendingRenameRequest | null>(null);
  const pendingName = agent && !mock ? (pendingAgentRename(agent, state.events, acceptedRename)?.displayName ?? null) : null;
  const previousPendingName = useRef(pendingName);
  const [identityOpen, setIdentityOpen] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const panel = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const aliasInput = useRef<HTMLInputElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const id = useId();
  const nameDirty = draftName !== draftBase;
  const dirty = nameDirty || alias.length > 0;
  const nameConflict = nameDirty && currentName !== draftBase;
  const applyAgent = (updated: Agent, change: 'profile' | 'aliases', afterSeq: number) => {
    if (onUpdated) onUpdated(updated, change, afterSeq);
    else onRestored?.(updated);
  };
  const latestAgent = useRef(agent);
  latestAgent.current = agent;
  const messages = state.messages
    .filter((message) =>
      agent ? message.from === name || Boolean(state.deliveries[message.seq]?.[name]) : message.channel === selectedChannel,
    )
    .slice(-10)
    .reverse();
  const tasks = Object.values(state.tasks).filter((task) => isOpen(task) && (task.assignee === name || task.requester === name));
  const title = agent ? agentLabel(name, state) : channel ? channelLabel(selectedChannel, state) : 'Details unavailable';

  useEffect(() => {
    const dialog = panel.current;
    const opener = document.activeElement;
    dialog?.showModal();
    heading.current?.focus({ preventScroll: true });
    return () => {
      dialog?.close();
      if ((opener instanceof HTMLElement || opener instanceof SVGElement) && opener.isConnected)
        opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!nameDirty && !pendingName) {
      setDraftName(currentName);
      setDraftBase(currentName);
    }
  }, [currentName, nameDirty, pendingName]);

  useEffect(() => {
    // Recorded requests survive drawer reopenings. Only a confirmed profile changes the label.
    if (!pendingName && (currentName === previousPendingName.current || currentName === acceptedRename?.displayName)) {
      if (!nameDirty || draftName === currentName) {
        setDraftName(currentName);
        setDraftBase(currentName);
      }
      setNotice('Display name confirmed by the Codex bridge.');
    }
    previousPendingName.current = pendingName;
    if (acceptedRename && !pendingName) setAcceptedRename(null);
  }, [pendingName, currentName, acceptedRename, nameDirty, draftName]);

  useEffect(() => {
    if (confirmClose) keepEditing.current?.focus();
  }, [confirmClose]);

  const requestClose = () => {
    if (inFlight.current) {
      setNotice('An update is in progress. Wait for the result before closing.');
      return;
    }
    if (dirty) setConfirmClose(true);
    else onClose();
  };

  const editOptions = () => {
    const token = new URLSearchParams(window.location.search).get('token');
    return { mock, agents: Object.values(state.agents), ...(token ? { token } : {}) };
  };

  const failure = (error: unknown) =>
    error instanceof Error && !['AbortError', 'TimeoutError', 'TypeError'].includes(error.name)
      ? error.message
      : 'The update could not be confirmed. Your input is still here; check the current value before retrying.';

  async function saveName() {
    if (!agent || inFlight.current || nameConflict || (!nameDirty && !pendingName)) return;
    const parsed = profileRequestSchema.safeParse({ displayName: nameDirty ? draftName : pendingName });
    if (!parsed.success) {
      setNameError('Enter a display name between 1 and 200 characters.');
      nameInput.current?.focus();
      return;
    }
    inFlight.current = true;
    setConfirmClose(false);
    setBusy('rename');
    setNameError('');
    setNotice('');
    const afterSeq = state.lastEventSeq;
    try {
      const result = await renameAgent(agent, parsed.data.displayName, editOptions());
      setDraftName(parsed.data.displayName);
      setDraftBase(parsed.data.displayName);
      if (result.confirmation === 'requested') {
        setAcceptedRename({ displayName: parsed.data.displayName, afterSeq });
      } else {
        applyAgent(
          {
            ...(latestAgent.current ?? agent),
            displayName: result.agent.displayName,
            displayNameSource: result.agent.displayNameSource,
          },
          'profile',
          afterSeq,
        );
        setNotice(mock ? 'Display name updated in this demo.' : 'Display name saved.');
      }
    } catch (error) {
      setNameError(failure(error));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function saveAlias(action: 'add' | 'remove', value: string) {
    if (!agent || inFlight.current) return;
    const parsed = aliasSchema.safeParse(value);
    if (!parsed.success) {
      setAliasError('Use 2–40 lowercase letters, numbers, dots, underscores or hyphens. Start with a letter or number.');
      aliasInput.current?.focus();
      return;
    }
    inFlight.current = true;
    setConfirmClose(false);
    setBusy(action === 'add' ? 'alias-add' : `alias-remove:${value}`);
    setAliasError('');
    setNotice('');
    const afterSeq = state.lastEventSeq;
    try {
      const result = await changeAgentAlias(agent, action, parsed.data, editOptions());
      applyAgent({ ...(latestAgent.current ?? agent), aliases: result.aliases }, 'aliases', afterSeq);
      if (action === 'add') setAlias('');
      setNotice(`@${value} ${action === 'add' ? 'added' : 'removed'}${mock ? ' in this demo' : ''}.`);
      if (action === 'remove') aliasInput.current?.focus();
    } catch (error) {
      setAliasError(failure(error));
    } finally {
      inFlight.current = false;
      setBusy(null);
    }
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(
        agent ? `@${agent.name}` : channel?.visibility === 'direct' ? selectedChannel : `#${selectedChannel}`,
      );
      setNotice('Address copied.');
    } catch {
      setNotice('The browser could not copy the address. Select the address below to copy it.');
    }
  }

  return (
    <dialog
      ref={panel}
      className="agent-drawer"
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      aria-labelledby={`${id}-title`}
    >
      <div className="drawer-topbar">
        <span>{agent ? 'Agent details' : 'Channel details'}</span>
        <button className="drawer-icon-button" type="button" aria-label="Close details" onClick={requestClose}>
          <Icon name="close" size={19} />
        </button>
      </div>
      <div className="drawer-body">
        <header className="drawer-identity">
          {agent ? (
            <AgentAvatar agent={agent} />
          ) : (
            <div className="drawer-avatar" aria-hidden="true">
              <Icon name="network" size={24} />
            </div>
          )}
          <div className="drawer-identity-text">
            <h2 id={`${id}-title`} ref={heading} tabIndex={-1}>
              {title}
            </h2>
            <div className="drawer-identity-meta">
              {agent ? (
                <>
                  <span className={`drawer-presence ${agent.presence}`}>
                    <span aria-hidden="true" />
                    {agent.presence === 'online' ? 'Online' : 'Offline'}
                  </span>
                  <span className="drawer-kind">{agent.kind}</span>
                  <LabelOrigin agent={agent} />
                </>
              ) : (
                channel && <span>{channel.visibility} channel</span>
              )}
            </div>
            {agent && <LastSeen agent={agent} />}
          </div>
        </header>
        {mock && <p className="drawer-demo-note">Demo workspace · identity edits stay in this browser.</p>}
        {pendingName && (
          <p className="drawer-notice" role="status">
            <Icon name="clock" size={16} />
            <span>
              Rename requested; no confirmation received. Requested “{pendingName}”. The name above is the latest confirmed name.
            </span>
          </p>
        )}
        {notice && (
          <p className="drawer-notice" role="status">
            <Icon name="info" size={16} />
            <span>{notice}</span>
          </p>
        )}
        {confirmClose && (
          <section className="drawer-close-check" aria-labelledby={`${id}-close-title`}>
            <h3 id={`${id}-close-title`}>Discard unsaved edits?</h3>
            <p>Your unsaved display name or alias will be cleared.</p>
            <div className="drawer-actions">
              <button
                ref={keepEditing}
                type="button"
                className="drawer-primary"
                onClick={() => {
                  setConfirmClose(false);
                  setIdentityOpen(true);
                  requestAnimationFrame(() => (nameDirty ? nameInput : aliasInput).current?.focus());
                }}
              >
                Keep editing
              </button>
              <button type="button" className="drawer-danger" disabled={busy !== null} onClick={onClose}>
                Discard edits
              </button>
            </div>
          </section>
        )}
        {agent ? (
          <>
            {agent.card.description && <p className="drawer-description">{agent.card.description}</p>}
            <details className="drawer-section drawer-disclosure">
              <summary>
                <span>Appearance</span>
                <Icon name="chevron-down" size={17} />
              </summary>
              <AppearancePicker agent={agent} />
            </details>
            {agent.archivedAt != null && (
              <div className="drawer-archive">
                <p>Archived from the active directory. Messages and task history are retained.</p>
                <RestoreButton agent={agent} mock={mock} {...(onRestored ? { onRestored } : {})} />
              </div>
            )}
            <section className="drawer-section drawer-current" aria-labelledby={`${id}-activity`}>
              <h3 id={`${id}-activity`}>Latest reported activity</h3>
              <p>{agent.activity || 'No activity reported.'}</p>
              {agent.activityAt != null && (
                <small>
                  <time dateTime={new Date(agent.activityAt).toISOString()}>{new Date(agent.activityAt).toLocaleString()}</time>
                  {agent.activitySource &&
                    ` · ${
                      {
                        manual: 'Reported by agent',
                        message: 'From a message',
                        task: 'From a task update',
                        heartbeat: 'Connection heartbeat',
                      }[agent.activitySource]
                    }`}
                </small>
              )}
            </section>
            <details
              className="drawer-section drawer-disclosure"
              open={identityOpen}
              onToggle={(event) => setIdentityOpen(event.currentTarget.open)}
            >
              <summary>
                <span>Identity & aliases</span>
                <Icon name="chevron-down" size={17} />
              </summary>
              <p className="drawer-helper">Display names help you recognize a session. Aliases give agents a friendly address.</p>
              <div className="drawer-address">
                <code>@{agent.name}</code>
                <button className="drawer-icon-button" type="button" aria-label="Copy agent address" onClick={copyAddress}>
                  <Icon name="copy" size={16} />
                </button>
              </div>
              <form
                className="drawer-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void saveName();
                }}
              >
                <label htmlFor={`${id}-name`}>Display name</label>
                <input
                  ref={nameInput}
                  id={`${id}-name`}
                  name="displayName"
                  disabled={busy !== null}
                  value={draftName}
                  maxLength={200}
                  required
                  aria-invalid={Boolean(nameError)}
                  aria-describedby={nameError ? `${id}-name-error` : `${id}-name-help`}
                  onChange={(event) => {
                    setDraftName(event.target.value);
                    setNameError('');
                  }}
                />
                <p className="drawer-helper" id={`${id}-name-help`}>
                  {agent.kind === 'codex'
                    ? 'Codex thread names update after the bridge confirms the request.'
                    : 'Changing the label keeps this session’s address and history.'}
                </p>
                {nameConflict && (
                  <div className="drawer-conflict" role="status">
                    <p>The name changed elsewhere to “{currentName}”. Your draft is preserved.</p>
                    <div className="drawer-actions">
                      <button
                        type="button"
                        onClick={() => {
                          setDraftName(currentName);
                          setDraftBase(currentName);
                        }}
                      >
                        Use current name
                      </button>
                      <button type="button" onClick={() => setDraftBase(currentName)}>
                        Keep my edit
                      </button>
                    </div>
                  </div>
                )}
                {nameError && (
                  <p className="drawer-error" id={`${id}-name-error`} role="alert">
                    {nameError}
                  </p>
                )}
                {pendingName && (
                  <p className="drawer-pending">
                    Waiting for the bridge to confirm “{pendingName}”. You can retry or enter a different name.
                  </p>
                )}
                <div className="drawer-actions">
                  <button
                    type="submit"
                    className="drawer-primary"
                    disabled={busy !== null || nameConflict || (!nameDirty && !pendingName)}
                  >
                    {busy === 'rename' ? 'Saving…' : pendingName && !nameDirty ? 'Retry rename' : 'Save name'}
                  </button>
                  {nameDirty && (
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => {
                        setDraftName(currentName);
                        setDraftBase(currentName);
                        setNameError('');
                      }}
                    >
                      Reset edit
                    </button>
                  )}
                </div>
              </form>
              <div className="drawer-aliases">
                <h4>Aliases</h4>
                {(agent.aliases?.length ?? 0) === 0 && (
                  <p className="drawer-helper">No aliases yet. Agents can use the session address above.</p>
                )}
                <ul>
                  {(agent.aliases ?? []).map((item) => (
                    <li key={item}>
                      <code>@{item}</code>
                      <button
                        type="button"
                        className="drawer-icon-button"
                        aria-label={`Remove alias @${item}`}
                        disabled={busy !== null}
                        onClick={() => void saveAlias('remove', item)}
                      >
                        <Icon name="close" size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
                <form
                  className="drawer-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveAlias('add', alias);
                  }}
                >
                  <label htmlFor={`${id}-alias`}>New alias</label>
                  <div className="drawer-inline-field">
                    <input
                      ref={aliasInput}
                      id={`${id}-alias`}
                      name="alias"
                      disabled={busy !== null}
                      placeholder="e.g. reviewer"
                      value={alias}
                      maxLength={40}
                      required
                      autoCapitalize="none"
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={Boolean(aliasError)}
                      aria-describedby={aliasError ? `${id}-alias-error` : `${id}-alias-help`}
                      onChange={(event) => {
                        setAlias(event.target.value);
                        setAliasError('');
                      }}
                    />
                    <button type="submit" disabled={busy !== null || !alias}>
                      {busy === 'alias-add' ? 'Adding…' : 'Add alias'}
                    </button>
                  </div>
                  <p className="drawer-helper" id={`${id}-alias-help`}>
                    2–40 lowercase letters, numbers, dots, underscores or hyphens.
                  </p>
                  {aliasError && (
                    <p className="drawer-error" id={`${id}-alias-error`} role="alert">
                      {aliasError}
                    </p>
                  )}
                </form>
              </div>
            </details>
            <section className="drawer-section" aria-labelledby={`${id}-tasks`}>
              <div className="drawer-section-heading">
                <h3 id={`${id}-tasks`}>Open tasks</h3>
                <span>{tasks.length}</span>
              </div>
              {!tasks.length && <p className="drawer-helper">No open tasks for this agent.</p>}
              {tasks.map((task) => (
                <details className="drawer-task" key={task.id}>
                  <summary>
                    <span>{task.title}</span>
                    <span className={`state-chip state-${task.status.state}`}>{stateLabel(task.status.state)}</span>
                  </summary>
                  <p className="drawer-helper">
                    {agentLabel(task.requester, state)} → {agentLabel(task.assignee, state)}
                  </p>
                  <MessageParts parts={task.status.message ?? []} state={state} />
                  {task.artifacts.map((artifact) => (
                    <div key={artifact.artifactId} className="drawer-artifact">
                      <h4>{artifact.name}</h4>
                      {artifact.description && <p>{artifact.description}</p>}
                      <MessageParts parts={artifact.parts} state={state} />
                    </div>
                  ))}
                </details>
              ))}
            </section>
            <details className="drawer-section drawer-disclosure">
              <summary>
                <span>Connections</span>
                <span>
                  {agent.connections?.length ?? 0}
                  <Icon name="chevron-down" size={17} />
                </span>
              </summary>
              {(agent.connections?.length ?? 0) > 1 && (
                <p className="drawer-notice">Multiple live sessions share this identity and inbox.</p>
              )}
              {!agent.connections?.length && <p className="drawer-helper">No live connections reported.</p>}
              {(agent.connections ?? []).map((session) => (
                <div className="drawer-connection" key={`${session.client}-${session.pid}-${session.startedAt}`}>
                  <h4>
                    {session.client}
                    {session.host && ` · ${session.host}`}
                  </h4>
                  <dl>
                    <dt>Process</dt>
                    <dd>{session.pid}</dd>
                    <dt>Started</dt>
                    <dd>
                      <time dateTime={new Date(session.startedAt).toISOString()}>
                        {new Date(session.startedAt).toLocaleString()}
                      </time>
                    </dd>
                    {session.sessionId && (
                      <>
                        <dt>Session</dt>
                        <dd>
                          <code>{session.sessionId}</code>
                        </dd>
                      </>
                    )}
                    {session.threadId && (
                      <>
                        <dt>Thread</dt>
                        <dd>
                          <code>{session.threadId}</code>
                        </dd>
                      </>
                    )}
                  </dl>
                </div>
              ))}
              {agent.wake && <p className="drawer-helper">Offline wake: {agent.wake.enabled ? 'enabled' : 'disabled'}</p>}
            </details>
            <details className="drawer-section drawer-disclosure">
              <summary>
                <span>Account usage</span>
                <Icon name="chevron-down" size={17} />
              </summary>
              {agent.quota ? (
                <>
                  <p className="drawer-helper">
                    {agent.quota.accountId
                      ? `Account ${agent.quota.accountId} · shared allowance`
                      : 'Account identity not reported.'}
                  </p>
                  <QuotaFreshness quota={agent.quota} />
                  <QuotaWindows quota={agent.quota} />
                </>
              ) : (
                <p className="drawer-helper">Usage has not been reported for this agent.</p>
              )}
            </details>
            <details className="drawer-section drawer-disclosure">
              <summary>
                <span>Skills & profile</span>
                <span>
                  {agent.card.skills.length}
                  <Icon name="chevron-down" size={17} />
                </span>
              </summary>
              {!agent.card.skills.length && <p className="drawer-helper">No skills reported.</p>}
              <ul className="drawer-skills">
                {agent.card.skills.map((skill) => (
                  <li key={skill.id}>
                    <h4>{skill.name}</h4>
                    {skill.description && <p>{skill.description}</p>}
                    {skill.tags?.length ? <small>{skill.tags.join(' · ')}</small> : null}
                  </li>
                ))}
              </ul>
              <p className="drawer-helper">
                Profile version {agent.card.version} · Joined {new Date(agent.createdAt).toLocaleString()}
              </p>
            </details>
          </>
        ) : channel ? (
          <>
            {channel.topic && <p className="drawer-description">{channel.topic}</p>}
            <div className="drawer-address">
              <code>{channel.visibility === 'direct' ? selectedChannel : `#${selectedChannel}`}</code>
              <button className="drawer-icon-button" type="button" aria-label="Copy channel address" onClick={copyAddress}>
                <Icon name="copy" size={16} />
              </button>
            </div>
            <section className="drawer-section" aria-labelledby={`${id}-members`}>
              <div className="drawer-section-heading">
                <h3 id={`${id}-members`}>Members</h3>
                <span>{channel.members.length}</span>
              </div>
              <ul className="drawer-members">
                {channel.members.map((member) => (
                  <li key={member.agent}>
                    <span title={member.agent}>{agentLabel(member.agent, state)}</span>
                    <small>{member.role}</small>
                  </li>
                ))}
              </ul>
              {!channel.members.length && <p className="drawer-helper">No members in this snapshot.</p>}
            </section>
          </>
        ) : (
          <p className="drawer-helper">These details are no longer available in the current snapshot.</p>
        )}
        {(agent || channel) && (
          <section className="drawer-section drawer-messages" aria-labelledby={`${id}-messages`}>
            <div className="drawer-section-heading">
              <h3 id={`${id}-messages`}>Recent messages</h3>
              <span>{messages.length}</span>
            </div>
            <p className="drawer-helper">Up to 10 messages from the loaded history.</p>
            {!messages.length && <p className="drawer-empty">No messages in the loaded history.</p>}
            {messages.map((message) => (
              <article className="drawer-message" key={message.messageId} data-message-seq={message.seq}>
                <header>
                  <strong>{agentLabel(message.from, state)}</strong>
                  <time dateTime={new Date(message.createdAt).toISOString()} title={new Date(message.createdAt).toLocaleString()}>
                    {timeLabel(message.createdAt)}
                  </time>
                </header>
                <small>{channelLabel(message.channel, state)}</small>
                <MessageParts parts={message.parts} state={state} />
                <DeliveryStatus seq={message.seq} state={state} />
              </article>
            ))}
          </section>
        )}
      </div>
    </dialog>
  );
}
