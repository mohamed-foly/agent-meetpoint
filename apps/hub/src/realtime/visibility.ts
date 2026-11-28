import type { PoolEvent } from '@agent-meetpoint/protocol';
import type { Context } from '../services/context.ts';

export function visible(ctx: Context, agent: string, event: PoolEvent): boolean {
  switch (event.type) {
    case 'message.delivery':
      return event.payload.deliveries.some((delivery) => delivery.agent === agent);
    case 'schedule.created':
    case 'schedule.canceled':
      return event.payload.owner === agent;
    case 'schedule.fired':
    case 'schedule.failed':
      return event.payload.schedule.owner === agent;
    case 'codex.bindingRequested':
    case 'agent.rename':
      return false;
    case 'agent.joined':
    case 'agent.activity':
    case 'agent.presence':
    case 'agent.quota':
    case 'agent.connections':
      return true;
    case 'channel.created':
    case 'channel.member':
    case 'message.created': {
      const name = event.type === 'channel.created' ? event.payload.name : event.payload.channel;
      const channel = ctx.channels.get(name);
      return Boolean(channel && (channel.visibility === 'public' || ctx.channels.has(channel.id, agent)));
    }
    case 'task.created':
      return event.payload.requester === agent || event.payload.assignee === agent;
    case 'task.status':
    case 'task.artifact': {
      const task = ctx.tasks.get(event.payload.taskId);
      return Boolean(task && (task.requester === agent || task.assignee === agent));
    }
  }
}
