import {
  type Agent,
  type Artifact,
  type createTaskRequestSchema,
  TASK_TRANSITIONS,
  type Task,
  type taskListQuerySchema,
  type taskStatusRequestSchema,
  type taskWithHistorySchema,
} from '@agent-meetpoint/protocol';
import type { z } from 'zod';
import { AppError } from '../http/errors.ts';
import type { Channels } from './channels.ts';
import type { Context } from './context.ts';
import type { Messages } from './messages.ts';

export function createTasks(ctx: Context, channels: Channels, messages: Messages) {
  function get(agent: string, id: string): Task {
    const task = ctx.tasks.get(id);
    if (!task) throw new AppError('NOT_FOUND', 'Task not found');
    if (task.assignee !== agent && task.requester !== agent) throw new AppError('FORBIDDEN', 'Task is private');
    return task;
  }
  function system(task: Task, sender: string, artifactName?: string) {
    const channel = ctx.channels.byId(task.contextId);
    if (!channel) throw new Error('Task channel missing');
    messages.post(sender, channel, {
      taskId: task.id,
      parts: [
        {
          data: {
            kind: 'task.status',
            taskId: task.id,
            title: task.title,
            state: task.status.state,
            artifactName: artifactName ?? null,
          },
        },
        ...(task.status.message ?? []),
        ...(artifactName ? [{ text: `Artifact: ${artifactName}` }] : []),
      ],
    });
  }
  return {
    get(agent: string, id: string): z.infer<typeof taskWithHistorySchema> {
      return { ...get(agent, id), history: ctx.messages.task(id) };
    },
    list(agent: string, query: z.infer<typeof taskListQuerySchema>) {
      return ctx.tasks
        .all()
        .filter(
          (task) =>
            (query.role === 'assignee'
              ? task.assignee === agent
              : query.role === 'requester'
                ? task.requester === agent
                : task.assignee === agent || task.requester === agent) &&
            (!query.state || task.status.state === query.state),
        )
        .slice(0, query.limit);
    },
    create(agent: string, input: z.infer<typeof createTaskRequestSchema>): Task {
      messages.checkSize(input);
      return ctx.change(() => {
        const assignee = ctx.agents.get(input.to.slice(1))?.name ?? input.to.slice(1);
        if (!ctx.agents.get(assignee)) {
          const reserved: Agent = {
            id: assignee,
            name: assignee,
            kind: 'other',
            card: { description: '', version: '0.0.0', skills: [] },
            presence: 'offline',
            activity: null,
            activityAt: null,
            createdAt: ctx.now(),
            lastSeenAt: null,
            reserved: true,
          };
          ctx.agents.insert(reserved, '');
          ctx.emit({ type: 'agent.joined', at: ctx.now(), payload: reserved });
        }
        const channel = channels.direct(agent, assignee);
        messages.rate(agent);
        const task: Task = {
          id: ctx.newId(),
          contextId: channel.id,
          title: input.title,
          requester: agent,
          assignee,
          status: { state: 'TASK_STATE_SUBMITTED', timestamp: ctx.now(), message: null },
          artifacts: [],
          createdAt: ctx.now(),
          updatedAt: ctx.now(),
        };
        ctx.tasks.insert(task);
        ctx.emit({ type: 'task.created', at: ctx.now(), payload: task });
        messages.post(agent, channel, { parts: input.parts, taskId: task.id });
        system(task, agent);
        return task;
      });
    },
    status(agent: string, id: string, input: z.infer<typeof taskStatusRequestSchema>): Task {
      messages.checkSize(input);
      return ctx.change(() => {
        const task = get(agent, id);
        const transition = TASK_TRANSITIONS[task.status.state].find((t) => t.to === input.state);
        if (!transition) throw new AppError('INVALID_TRANSITION', 'Task transition is not allowed');
        if (task[transition.by] !== agent) throw new AppError('FORBIDDEN', 'This actor cannot perform the transition');
        if (input.artifact && task.assignee !== agent) throw new AppError('FORBIDDEN', 'Only the assignee can add artifacts');
        task.status = { state: input.state, timestamp: ctx.now(), message: input.message ?? null };
        task.updatedAt = ctx.now();
        if (input.artifact) {
          const artifact: Artifact = { ...input.artifact, artifactId: ctx.newId() };
          task.artifacts.push(artifact);
          ctx.tasks.artifact(task.id, artifact);
          ctx.emit({ type: 'task.artifact', at: ctx.now(), payload: { taskId: task.id, artifact } });
        }
        ctx.tasks.update(task);
        ctx.emit({ type: 'task.status', at: ctx.now(), payload: { taskId: task.id, status: task.status, by: agent } });
        system(task, agent, input.artifact?.name);
        return task;
      });
    },
  };
}
