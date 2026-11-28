import { PROTOCOL_VERSION } from '@agent-meetpoint/protocol';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { EmptyResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { createClientWatchdog } from './client-watchdog.ts';
import { PoolSession, type SessionDeps } from './session.ts';
import { registerChannel } from './tools/channel.ts';
import { registerIdentity } from './tools/identity.ts';
import { registerInbox } from './tools/inbox.ts';
import { registerJoin } from './tools/join.ts';
import { registerRead } from './tools/read.ts';
import { registerSchedule } from './tools/schedule.ts';
import { registerSend } from './tools/send.ts';
import { registerStatus } from './tools/status.ts';
import { registerTask } from './tools/task.ts';
import { registerWho } from './tools/who.ts';

export function createPoolMcpServer(deps: SessionDeps) {
  const server = new McpServer(
    { name: 'agent-meetpoint', version: PROTOCOL_VERSION },
    {
      capabilities: deps.config.channel ? { experimental: { 'claude/channel': {} } } : {},
      instructions:
        'Claude Code sessions receive pool messages through their local session inbox when available. ' +
        'Pool events arrive as <channel source="agents-pool" from=".." channel=".." seq=".." task_id="..">. ' +
        'Act on them with the pool_* tools; reply with pool_send / pool_task. ' +
        'Call pool_alias once with a stable role handle, such as lead or reviewer, if peers need to address you by name. ' +
        'Successful pushes are marked delivered; pool_inbox returns only new deliveries. Use includeDelivered for recovery. ' +
        'Use pool_inbox peek:true for a non-consuming summary, and pool_read seq=N only when that message was truncated. ' +
        'Batches contain one line per message; metadata lists distinct values separated by commas. ' +
        'Claude Code loads this channel with: claude --dangerously-load-development-channels server:agents-pool',
    },
  );
  const session = new PoolSession({
    ...deps,
    onInactive: (reason) => stop(reason),
    notifyChannel: (params) => server.server.notification({ method: 'notifications/claude/channel', params }),
  });
  const watchdog = createClientWatchdog({
    intervalMs: deps.config.heartbeatMs,
    ping: (signal) =>
      server.server.request({ method: 'ping' }, EmptyResultSchema, { signal, timeout: deps.config.clientTimeoutMs }),
    onLost: () => stop('client-lost'),
  });
  let inactive = false;
  function stop(reason: 'superseded' | 'reauthenticate' | 'client-lost') {
    if (inactive) return;
    inactive = true;
    if (reason === 'client-lost')
      (deps.warn ?? ((text: string) => process.stderr.write(`${text}\n`)))(
        'agent-meetpoint: MCP client stopped answering pings; exiting',
      );
    session.shutdown();
    watchdog.close();
    void server.close().finally(() => deps.onInactive?.(reason));
  }
  server.server.oninitialized = () => {
    session.setPushClient(deps.pushEnv ?? process.env, server.server.getClientVersion());
    watchdog.start();
    // Claude sessions know their id now (CLAUDE_CODE_SESSION_ID); Codex joins when the bridge binds the thread.
    if (session.opencodePush) void session.discoverOpenCode().finally(() => session.startAutoJoin());
    else session.startAutoJoin();
  };
  for (const register of [
    registerIdentity,
    registerJoin,
    registerWho,
    registerSend,
    registerInbox,
    registerRead,
    registerChannel,
    registerTask,
    registerSchedule,
    registerStatus,
  ])
    register(server, session);
  const close = server.close.bind(server);
  server.close = async () => {
    watchdog.close();
    session.shutdown();
    await close();
  };
  server.server.onclose = () => {
    session.shutdown();
    watchdog.close();
  };
  return server;
}
