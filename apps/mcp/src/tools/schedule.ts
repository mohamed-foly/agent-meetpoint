import {
  createScheduleRequestSchema,
  type Part,
  poolScheduleInputSchema,
  type Schedule,
  scheduleCreateResponseSchema,
  scheduleListQuerySchema,
  scheduleSchema,
} from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PoolSession } from '../session.ts';
import { answer, lines } from './shared.ts';

const line = (schedule: Schedule) =>
  `schedule ${schedule.id} ${schedule.status} to ${schedule.action.to} at ${schedule.trigger.at}${schedule.note ? ` · ${schedule.note.replace(/\s+/g, ' ')}` : ''}`;
export function registerSchedule(server: McpServer, session: PoolSession): void {
  server.registerTool(
    'pool_schedule',
    {
      description: 'Schedule a message at an ISO time with offset or after inSeconds; list or cancel your schedules.',
      inputSchema: poolScheduleInputSchema,
    },
    (args) =>
      answer(async () => {
        await session.assertBound();
        const input = poolScheduleInputSchema.parse(args);
        await session.ensureJoined();
        if (input.action === 'create') {
          const parts: Part[] = [{ text: input.text ?? '' }];
          if (input.data !== undefined) parts.push({ data: input.data });
          const body = createScheduleRequestSchema.parse({
            ...(input.at === undefined ? { inSeconds: input.inSeconds } : { trigger: { kind: 'at', at: input.at } }),
            action: { kind: 'message', to: input.to, parts, ...(input.taskId === undefined ? {} : { taskId: input.taskId }) },
            ...(input.note === undefined ? {} : { note: input.note }),
          });
          const result = await session.client.request('/api/schedules', scheduleCreateResponseSchema, { method: 'POST', body });
          return `${line(result.schedule)}\nUTC: ${result.dueUtc}\nhub local: ${result.dueLocal}`;
        }
        if (input.action === 'cancel') {
          return line(
            await session.client.request(`/api/schedules/${encodeURIComponent(input.id ?? '')}`, scheduleSchema, {
              method: 'DELETE',
            }),
          );
        }
        const query = scheduleListQuerySchema.parse({ status: input.status, limit: input.limit });
        const params = new URLSearchParams({ status: query.status, limit: String(query.limit) });
        return lines(
          (await session.client.request(`/api/schedules?${params}`, z.array(scheduleSchema))).map(line),
          'no schedules',
        );
      }, session),
  );
}
