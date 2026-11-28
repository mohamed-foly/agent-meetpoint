import {
  activityRequestSchema,
  agentListQuerySchema,
  agentNameSchema,
  aliasRequestSchema,
  bindingDiscoveryRequestSchema,
  bindingDiscoveryResponseSchema,
  claimAliasRequestSchema,
  connectionRequestSchema,
  profileRequestSchema,
  quotaSchema,
  registerRequestSchema,
  restoreAgentRequestSchema,
  wakeRequestSchema,
} from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Presence } from '../realtime/presence.ts';
import type { Agents } from '../services/agents.ts';
import type { Context } from '../services/context.ts';
import { type Auth, bearer } from './auth.ts';

export function agentRoutes(app: FastifyInstance, auth: Auth, agents: Agents, presence: Presence, ctx: Context) {
  app.post('/api/agents/:name/restore', (request) => {
    auth.observer(request);
    const { name } = z.strictObject({ name: agentNameSchema }).parse(request.params);
    restoreAgentRequestSchema.parse(request.body ?? {});
    return agents.restore(name);
  });
  // An unbound MCP has no agent token or thread ID yet; this only requests discovery.
  app.post('/api/codex/binding-request', (request) => {
    const payload = bindingDiscoveryRequestSchema.parse(request.body);
    ctx.change(() => ctx.emit({ type: 'codex.bindingRequested', at: ctx.now(), payload }));
    return bindingDiscoveryResponseSchema.parse({ requested: true });
  });
  app.post('/api/me/aliases/claim', (request) =>
    agents.claimAlias(auth.agent(request).name, claimAliasRequestSchema.parse(request.body)),
  );
  app.post('/api/me/aliases', (request) => agents.alias(auth.agent(request).name, aliasRequestSchema.parse(request.body)));
  app.post('/api/agents/:name/aliases', (request) => {
    auth.observer(request);
    const { name } = z.strictObject({ name: agentNameSchema }).parse(request.params);
    return agents.alias(name, aliasRequestSchema.parse(request.body));
  });
  app.put('/api/agents/:name/profile', (request) => {
    auth.observer(request);
    const { name } = z.strictObject({ name: agentNameSchema }).parse(request.params);
    return agents.profile(name, profileRequestSchema.parse(request.body).displayName);
  });
  app.post('/api/agents/:name/rename', (request) => {
    auth.observer(request);
    const { name } = z.strictObject({ name: agentNameSchema }).parse(request.params);
    return agents.profile(name, profileRequestSchema.parse(request.body).displayName, true);
  });
  app.put('/api/agents/:name/connection', (request) => {
    auth.observer(request);
    const { name } = z.strictObject({ name: agentNameSchema }).parse(request.params);
    const agent = agents.get(name);
    presence.connected(agent.name, connectionRequestSchema.parse(request.body).connected);
    return agents.get(agent.name);
  });
  app.put('/api/observe/codex/quota', (request) => {
    auth.observer(request);
    const quota = quotaSchema.parse(request.body);
    const reported = presence.accountQuota(quota);
    if (quota.primaryPct !== null && quota.primaryPct > 90) app.log.warn({ quota }, 'Codex account primary quota exceeds 90%');
    return reported;
  });
  app.put('/api/me/wake', (request) => agents.wake(auth.agent(request).name, wakeRequestSchema.parse(request.body)));
  app.post('/api/agents/register', (request) => agents.register(registerRequestSchema.parse(request.body), bearer(request)));
  app.get('/api/agents', (request) => {
    auth.agent(request);
    return agents.all(agentListQuerySchema.parse(request.query).archived);
  });
  app.get('/api/agents/:name', (request) => {
    auth.agent(request);
    return agents.get(z.strictObject({ name: agentNameSchema }).parse(request.params).name);
  });
  app.put('/api/me/activity', (request) => {
    const agent = auth.agent(request);
    presence.activity(agent.name, activityRequestSchema.parse(request.body).text);
    return agents.get(agent.name);
  });
  app.put('/api/agents/:name/quota', (request) => {
    auth.observer(request);
    const name = z.strictObject({ name: agentNameSchema }).parse(request.params).name;
    agents.get(name);
    const quota = quotaSchema.parse(request.body);
    presence.quota(name, quota);
    if (quota.primaryPct !== null && quota.primaryPct > 90)
      app.log.warn({ agent: name, quota }, 'Agent primary quota exceeds 90%');
    return agents.get(name);
  });
}
