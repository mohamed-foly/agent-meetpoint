import { createTaskRequestSchema, taskListQuerySchema, taskStatusRequestSchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { createTasks } from '../services/tasks.ts';
import type { Auth } from './auth.ts';

export function taskRoutes(app: FastifyInstance, auth: Auth, tasks: ReturnType<typeof createTasks>) {
  const id = (request: FastifyRequest) => z.strictObject({ id: z.string().min(1) }).parse(request.params).id;
  app.post('/api/tasks', (request) => tasks.create(auth.agent(request).name, createTaskRequestSchema.parse(request.body)));
  app.get('/api/tasks', (request) => tasks.list(auth.agent(request).name, taskListQuerySchema.parse(request.query)));
  app.get('/api/tasks/:id', (request) => tasks.get(auth.agent(request).name, id(request)));
  app.post('/api/tasks/:id/status', (request) =>
    tasks.status(auth.agent(request).name, id(request), taskStatusRequestSchema.parse(request.body)),
  );
}
