import {
  createScheduleRequestSchema,
  dashboardScheduleCancelSchema,
  dashboardScheduleRequestSchema,
  scheduleIdParamsSchema,
  scheduleListQuerySchema,
} from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import type { Agents } from '../services/agents.ts';
import type { Schedules } from '../services/schedules.ts';
import type { Auth } from './auth.ts';
import { AppError } from './errors.ts';

export function scheduleRoutes(app: FastifyInstance, auth: Auth, schedules: Schedules, agents: Agents) {
  app.post('/api/observe/schedules', (request) => {
    auth.dashboard(request);
    const { sender, requestId, ...input } = dashboardScheduleRequestSchema.parse(request.body);
    const agent = agents.get(sender);
    // Only canonical addresses from the directory are accepted, not a potentially reassigned alias.
    if (agent.name !== sender || agent.archivedAt != null) throw new AppError('VALIDATION', 'Choose an active sender');
    if (input.action.to.startsWith('@') && agents.get(input.action.to.slice(1)).name !== input.action.to.slice(1))
      throw new AppError('VALIDATION', 'Choose a canonical recipient');
    return schedules.create(sender, input, requestId);
  });
  app.delete('/api/observe/schedules/:id', (request) => {
    auth.dashboard(request);
    dashboardScheduleCancelSchema.parse(request.body);
    return schedules.cancelDashboard(scheduleIdParamsSchema.parse(request.params).id);
  });
  app.post('/api/schedules', (request) =>
    schedules.create(auth.agent(request).name, createScheduleRequestSchema.parse(request.body)),
  );
  app.get('/api/schedules', (request) => schedules.list(auth.agent(request).name, scheduleListQuerySchema.parse(request.query)));
  app.delete('/api/schedules/:id', (request) =>
    schedules.cancel(auth.agent(request).name, scheduleIdParamsSchema.parse(request.params).id),
  );
}
