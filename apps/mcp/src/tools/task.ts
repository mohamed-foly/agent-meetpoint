import {
  createTaskRequestSchema,
  taskListQuerySchema,
  taskSchema,
  taskStatusRequestSchema,
  taskWithHistorySchema,
} from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { taskDetail, taskLine } from '../format.ts';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';

export function registerTask(server: McpServer, session: PoolSession): void {
  const actionSchema = z.discriminatedUnion('action', [
    createTaskRequestSchema.omit({ parts: true }).extend({ action: z.literal('create'), text: z.string().min(1) }),
    taskStatusRequestSchema.extend({ action: z.literal('update'), id: z.string().min(1) }),
    z.strictObject({ action: z.literal('get'), id: z.string().min(1) }),
    taskListQuerySchema.extend({ action: z.literal('list') }),
  ]);
  // The SDK advertises root unions as empty objects. Keep the public schema an
  // object and validate required fields for each action with the union below.
  const inputSchema = z.strictObject({
    action: z.enum(['create', 'update', 'get', 'list']),
    to: createTaskRequestSchema.shape.to.optional(),
    title: createTaskRequestSchema.shape.title.optional(),
    text: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    state: taskStatusRequestSchema.shape.state.optional(),
    message: taskStatusRequestSchema.shape.message,
    artifact: taskStatusRequestSchema.shape.artifact,
    role: taskListQuerySchema.shape.role.removeDefault().optional(),
    limit: taskListQuerySchema.shape.limit.removeDefault().optional(),
  });
  server.registerTool(
    'pool_task',
    { description: 'Create, update, get, or list tasks. Updates use A2A TASK_STATE_* states.', inputSchema },
    (args) =>
      answer(async () => {
        await session.assertBound();
        const input = actionSchema.parse(inputSchema.parse(args));
        await session.ensureJoined();
        switch (input.action) {
          case 'create': {
            const body = createTaskRequestSchema.parse({ to: input.to, title: input.title, parts: [{ text: input.text }] });
            const task = await session.client.request('/api/tasks', taskSchema, { method: 'POST', body });
            return `task ${task.id} SUBMITTED to @${task.assignee}`;
          }
          case 'update': {
            const { action: _action, id, ...rest } = input;
            const body = taskStatusRequestSchema.parse(rest);
            return taskLine(
              await session.client.request(`/api/tasks/${encodeURIComponent(id)}/status`, taskSchema, { method: 'POST', body }),
            );
          }
          case 'get':
            return taskDetail(await session.client.request(`/api/tasks/${encodeURIComponent(input.id)}`, taskWithHistorySchema));
          case 'list': {
            const { action: _action, ...rest } = input;
            const query = taskListQuerySchema.parse(rest);
            const params = new URLSearchParams({ role: query.role, limit: String(query.limit) });
            if (query.state) params.set('state', query.state);
            return lines((await session.client.request(`/api/tasks?${params}`, z.array(taskSchema))).map(taskLine), 'no tasks');
          }
        }
      }, session),
  );
}
