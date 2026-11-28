import { spawn } from 'node:child_process';
import { formatPushMessage, isIncomingMessage, type Message, type WakeTarget } from '@agent-meetpoint/protocol';
import { Codex, Rpc, webSocketWire } from '../../../codex-bridge/src/codex.ts';
import type { Presence } from '../realtime/presence.ts';
import type { Context } from './context.ts';

export async function resumeTarget(target: WakeTarget, text: string, signal: AbortSignal): Promise<void> {
  if (target.client === 'codex') {
    const rpc = new Rpc(webSocketWire(target.url));
    const close = () => rpc.close();
    signal.addEventListener('abort', close, { once: true });
    try {
      signal.throwIfAborted();
      await rpc.initialize();
      const codex = new Codex(rpc);
      await codex.bind(target.threadId);
      await codex.deliver(target.threadId, text, false, () => {});
    } finally {
      signal.removeEventListener('abort', close);
      rpc.close();
    }
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(
      windows ? 'cmd.exe' : 'claude',
      windows ? ['/d', '/s', '/c', `claude -p --resume ${target.sessionId}`] : ['-p', '--resume', target.sessionId],
      {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
        signal,
      },
    );
    child.once('error', reject);
    child.stdin.on('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`Claude resume exited ${code}`))));
    child.stdin.end(text);
  });
}

export function createWakeDispatcher(
  ctx: Context,
  presence: Presence,
  warn: (text: string) => void,
  resume: typeof resumeTarget = resumeTarget,
) {
  const pending = new Map<string, Message[]>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Set<string>();
  const controller = new AbortController();
  function schedule(name: string) {
    if (controller.signal.aborted || running.has(name) || timers.has(name)) return;
    timers.set(
      name,
      setTimeout(() => {
        timers.delete(name);
        void flush(name);
      }, 300),
    );
  }
  async function flush(name: string) {
    const messages = pending.get(name);
    pending.delete(name);
    const agent = ctx.agents.get(name);
    if (!messages?.length || !agent?.wake?.enabled || !agent.wake.target || presence.decorate(agent).presence === 'online')
      return;
    running.add(name);
    try {
      const text = `[agents-pool] ${messages.map((message) => formatPushMessage(message, undefined, ctx.agents.all())).join('\n')}\nReply with pool_send or pool_task.`;
      await resume(agent.wake.target, text, controller.signal);
      if (!controller.signal.aborted)
        ctx.change(() => {
          ctx.messages.deliver(name, messages);
          ctx.emit({
            type: 'message.delivery',
            at: ctx.now(),
            payload: { deliveries: ctx.messages.deliveries(messages).filter((delivery) => delivery.agent === name) },
          });
        });
    } catch {
      warn(`Wake failed for @${name}; messages remain in the inbox`);
    } finally {
      running.delete(name);
      if (pending.has(name)) schedule(name);
    }
  }
  const unsubscribe = ctx.bus.subscribe((event) => {
    if (event.type !== 'message.created') return;
    const message = event.payload;
    const channel = ctx.channels.byId(message.contextId);
    for (const member of channel?.members ?? []) {
      if (!isIncomingMessage(message, member.agent)) continue;
      const agent = ctx.agents.get(member.agent);
      if (!agent?.wake?.enabled || !agent.wake.target || presence.decorate(agent).presence === 'online') continue;
      const batch = pending.get(agent.name) ?? [];
      batch.push(message);
      pending.set(agent.name, batch);
      schedule(agent.name);
    }
  });
  return {
    close() {
      unsubscribe();
      controller.abort();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      pending.clear();
    },
  };
}
