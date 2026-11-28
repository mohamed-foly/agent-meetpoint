import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  type Agent,
  agentCardSchema,
  type aliasRequestSchema,
  aliasSchema,
  type claimAliasRequestSchema,
  type registerRequestSchema,
  type registerResponseSchema,
  TERMINAL_STATES,
  type wakeRequestSchema,
} from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import { AppError } from '../http/errors.ts';
import type { Presence } from '../realtime/presence.ts';
import type { Context } from './context.ts';

function hash(token: string) {
  return createHash('sha256').update(token).digest();
}
export function matchesToken(token: string, digest: string): boolean {
  const stored = Buffer.from(digest, 'hex');
  return stored.length === 32 && timingSafeEqual(hash(token), stored);
}
export function createAgents(ctx: Context, presence: Presence, retentionDays = 14) {
  function get(name: string): Agent {
    const agent = ctx.agents.get(name);
    if (!agent) throw new AppError('NOT_FOUND', 'Agent not found');
    return presence.decorate(agent);
  }
  function archiveExpired(): void {
    const pinned = new Set([
      ...ctx.tasks
        .all()
        .filter((task) => !TERMINAL_STATES.includes(task.status.state))
        .flatMap((task) => [task.requester, task.assignee]),
      ...ctx.schedules.allPending().map((schedule) => schedule.owner),
    ]);
    ctx.change(() => {
      for (const stored of ctx.agents.all()) {
        const agent = presence.decorate(stored);
        const since = Math.max(agent.lastSeenAt ?? agent.createdAt, agent.restoredAt ?? 0);
        if (
          !agent.archivedAt &&
          agent.presence === 'offline' &&
          !pinned.has(agent.name) &&
          ctx.now() - since >= retentionDays * 86400000
        ) {
          const archived = { ...stored, archivedAt: ctx.now() };
          ctx.agents.update(archived);
          ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: presence.decorate(archived) });
        }
      }
    });
  }
  return {
    get,
    alias(name: string, input: z.infer<typeof aliasRequestSchema>) {
      return ctx.change(() => {
        const current = get(name);
        if (input.action !== 'list') {
          if (!input.alias) throw new AppError('VALIDATION', 'alias is required');
          if (input.action === 'add') {
            const owner = ctx.agents.get(input.alias);
            if (owner && owner.name !== current.name) throw new AppError('NAME_TAKEN', 'Alias or session id is taken');
            if (!ctx.agents.aliases(current.name).includes(input.alias)) ctx.agents.addAlias(current.name, input.alias);
          } else ctx.agents.removeAlias(current.name, input.alias);
        }
        const agent = { ...current, aliases: ctx.agents.aliases(current.name) };
        ctx.agents.update(agent);
        if (input.action !== 'list') ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: agent });
        return agent;
      });
    },
    claimAlias(name: string, input: z.infer<typeof claimAliasRequestSchema>) {
      return ctx.change(() => {
        const current = get(name);
        const legacy = get(input.alias);
        if (!matchesToken(input.legacyToken, ctx.agents.hash(legacy.name)))
          throw new AppError('UNAUTHORIZED', 'A valid legacy mailbox token is required');
        if (legacy.name === current.name) return current;
        const currentHash = ctx.agents.hash(current.name);
        if (!ctx.agents.removeEmpty(current.name))
          throw new AppError(
            'CONFLICT',
            'Claim requires a session without messages, tasks, channels or aliases; existing data was preserved',
          );
        ctx.agents.rekey(legacy.name, current.name);
        const moved = ctx.agents.get(current.name);
        if (!moved) throw new Error('Claimed mailbox missing');
        const agent: Agent = {
          ...moved,
          kind: current.kind,
          displayName: current.displayName ?? moved.displayName ?? current.name,
          aliases: ctx.agents.aliases(current.name),
        };
        ctx.agents.claim(agent, currentHash);
        const decorated = presence.decorate(agent);
        ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: decorated });
        return decorated;
      });
    },
    profile(name: string, displayName: string, requestRename = false) {
      return ctx.change(() => {
        const agent: Agent = { ...get(name), displayName, displayNameSource: 'manual' };
        if (requestRename && agent.kind === 'codex') {
          ctx.emit({ type: 'agent.rename', at: ctx.now(), payload: { agent: agent.name, displayName } });
        } else {
          ctx.agents.update(agent);
          ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: agent });
        }
        return agent;
      });
    },
    all: (archived: 'exclude' | 'include' | 'only' = 'exclude') => {
      archiveExpired();
      return ctx.agents
        .all()
        .map(presence.decorate)
        .filter((agent) => archived === 'include' || (archived === 'only' ? Boolean(agent.archivedAt) : !agent.archivedAt));
    },
    counts() {
      archiveExpired();
      const all = ctx.agents.all().map(presence.decorate);
      return {
        online: all.filter((agent) => !agent.archivedAt && agent.presence === 'online').length,
        recent: all.filter((agent) => !agent.archivedAt && agent.presence === 'offline').length,
        archived: all.filter((agent) => Boolean(agent.archivedAt)).length,
      };
    },
    restore(name: string) {
      return ctx.change(() => {
        const stored = ctx.agents.get(get(name).name);
        if (!stored) throw new AppError('NOT_FOUND', 'Agent not found');
        const agent = { ...stored, archivedAt: null, restoredAt: ctx.now() };
        ctx.agents.update(agent);
        const decorated = presence.decorate(agent);
        ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: decorated });
        return decorated;
      });
    },
    wake(name: string, wake: z.infer<typeof wakeRequestSchema>) {
      return ctx.change(() => {
        const agent = { ...get(name), wake };
        ctx.agents.update(agent);
        ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: agent });
        return agent;
      });
    },
    authenticate(token: string | undefined): Agent {
      if (token) {
        for (const row of ctx.agents.hashes()) if (matchesToken(token, row.token_hash)) return get(row.name);
      }
      throw new AppError('UNAUTHORIZED', 'A valid agent token is required');
    },
    register(input: z.infer<typeof registerRequestSchema>, currentToken?: string): z.infer<typeof registerResponseSchema> {
      return ctx.change(() => {
        const canonical = input.sessionId ?? input.name;
        function saveAliases(agent: Agent): Agent {
          if (input.name !== canonical && aliasSchema.safeParse(input.name).success) {
            const owner = ctx.agents.get(input.name);
            if (owner && owner.name !== canonical) throw new AppError('NAME_TAKEN', 'Alias is taken');
            if (!ctx.agents.aliases(canonical).includes(input.name)) ctx.agents.addAlias(canonical, input.name);
          }
          const result = { ...agent, aliases: ctx.agents.aliases(canonical) };
          ctx.agents.update(result);
          return result;
        }
        const existing = ctx.agents.get(canonical);
        if (existing && existing.name !== canonical) throw new AppError('NAME_TAKEN', 'Session id conflicts with an alias');
        if (existing && !existing.reserved) {
          if (!currentToken || !matchesToken(currentToken, ctx.agents.hash(existing.name)))
            throw new AppError('NAME_TAKEN', 'Agent name is taken');
          const agent: Agent = {
            ...existing,
            archivedAt: null,
            lastSeenAt: ctx.now(),
            kind: input.kind,
            ...(input.displayName
              ? { displayName: input.displayName, displayNameSource: 'manual' }
              : input.autoDisplayName &&
                  (!existing.displayName || existing.displayName === existing.name || existing.displayName === existing.id) &&
                  existing.displayNameSource !== 'manual' &&
                  existing.displayNameSource !== 'thread'
                ? { displayName: input.autoDisplayName, displayNameSource: 'auto' }
                : {}),
            card: input.card ?? existing.card,
            ...(input.wake ? { wake: input.wake } : {}),
          };
          ctx.agents.update(agent);
          const decorated = presence.decorate(saveAliases(agent));
          ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: decorated });
          return { agent: decorated, token: currentToken };
        }
        const token = randomBytes(32).toString('base64url');
        const agent: Agent = {
          id: canonical,
          name: canonical,
          displayName: input.displayName ?? input.autoDisplayName ?? input.name,
          ...(input.displayName ? { displayNameSource: 'manual' } : input.autoDisplayName ? { displayNameSource: 'auto' } : {}),
          aliases: existing?.aliases ?? [],
          kind: input.kind,
          card: input.card ?? agentCardSchema.parse({}),
          presence: 'offline',
          activity: null,
          activityAt: null,
          createdAt: existing?.createdAt ?? ctx.now(),
          lastSeenAt: null,
          ...(input.wake ? { wake: input.wake } : {}),
        };
        if (existing?.reserved) ctx.agents.claim(agent, hash(token).toString('hex'));
        else ctx.agents.insert(agent, hash(token).toString('hex'));
        const joined = saveAliases(agent);
        ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: joined });
        return { agent: joined, token };
      });
    },
  };
}
export type Agents = ReturnType<typeof createAgents>;
