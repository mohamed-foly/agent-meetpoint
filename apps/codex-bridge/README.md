# Shared Codex bridge

One bridge observes hub SSE and connects to one loopback app-server WebSocket.
Each loaded Codex thread has its own Agent Meetpoint MCP child and session address.
`pnpm dev` starts the listener and bridge. Attach terminals with
`codex --remote ws://127.0.0.1:4810` or
`codex resume --last --remote ws://127.0.0.1:4810`.

Standalone: `pnpm bridge:codex [--codex ws://127.0.0.1:4810] [--dry-run]`.
HUB_PORT, WEB_PORT and CODEX_PORT come from the root `.env`; AGENT_MEETPOINT_URL can
override the hub URL. AGENT_MEETPOINT_ADMIN_TOKEN is used if already configured.
The bridge logs its connection URL and loaded-thread count, successful session
bindings, and bind failures to stderr (captured in data/logs/codex-bridge.log
by pnpm dev).
Node 24+ and codex-cli 0.167 are required. No additional service or dependency.

## Binding and delivery

`thread/started` is broadcast to the bridge; it waits for the thread's agents-pool
MCP using `mcpServerStatus/list {threadId}` with bounded backoff (250ms up to 4s,
30s total deadline), then calls
`mcpServer/tool/call {threadId,server:"agents-pool",tool:"pool_bind",arguments:{sessionId:threadId}}`.
A name update for an unknown thread also starts binding. Startup-status notifications
are private to the owning TUI and are not used by the bridge.

For silent resumes, an unbound MCP pool call posts `{}` to
`POST /api/codex/binding-request`. The hub emits `codex.bindingRequested`; the
bridge runs discovery. Concurrent requests share a scan, with one follow-up if a
request arrives during scanning. The tool returns "binding requested, retry in a
few seconds". No periodic discovery timer runs. Discovery also runs on bridge
connection and handles a request that landed in the initial observer snapshot.
`pool_join` ignores its optional name argument for Codex; aliases use `pool_alias`.

Display labels follow thread start and name notifications; dashboard rename
requests call `thread/name/set`. Labels do not route messages.
`thread/closed` and WebSocket disconnect mark bound sessions offline.

Each session has its own delivery queue. Membership and DM events use canonical
session IDs; the hub resolves aliases before emitting them. Events after the
initial snapshot are queued, self-sent messages are ignored, and events are
deduplicated by sequence. Inbox cursors are never advanced by the bridge.
Messages coalesce for 300ms, with up to 50 previews per injection. Idle threads
receive `turn/start`; active threads receive `turn/steer` with expectedTurnId.
Failed deliveries reconcile turn state before retrying. Quota is read once per
connection and account notifications are forwarded once to the hub.

SSE and app-server reconnect with 1-30 second backoff. Pending batches survive
connection outages in memory. Restarting the bridge resets the queue to the
current snapshot; unread history remains in the pool. A lost acknowledgement can
cause a retry to duplicate an injection. Closed threads discard queued push;
the unread inbox remains durable. Rename failures are logged by the bridge;
the hub changes the label only after app-server success or a name notification.

## Connection requirements

Every connection must confirm `remoteControl/status/changed` with status disabled
within 15 seconds. Other or malformed statuses stop the bridge with exit 1.
This applies to dry-run too. Approval/tool requests addressed to the bridge
receive an unsupported-method error; it never answers approvals for the owner.
This is a trusted local integration, not a multi-tenant authorization boundary.

## Manual smoke test

1. Install the Agent Meetpoint MCP for Codex. Copy `.env.example` to `.env`, then run
   `pnpm dev`; verify exactly one listener and one bridge, plus hub and web.
2. After the bridge logs a connection with zero loaded threads, open two throwaway Codex terminals on the printed remote URL. Verify two
   distinct session IDs online in the dashboard, without calling pool_join.
   Resume an existing thread too; if its first pool_join returns binding requested,
   retry after a few seconds and verify the bridge logs the binding. A free-text
   pool_join name must not cause validation failure or change the session address.
3. In the second terminal add alias reviewer. From the first, send a DM and a task
   to @reviewer. Only the second thread should receive them. Repeat using its
   @session-id; check pool_inbox still holds the unread messages.
4. Send a message while the recipient has an active turn; verify same-turn steer.
   Confirm any interactive approval appears in the intended TUI.
5. Rename a thread from Codex, then from the dashboard. Verify both labels agree
   and sending to the alias still reaches the same session. Add/remove a second
   alias in the dashboard and verify duplicate aliases and other session IDs fail.
6. Close one thread: only it becomes offline. Disconnect/reconnect the bridge:
   sessions go offline, then loaded threads rebind. Confirm delivery after recovery.
7. Restart the listener, attach/resume terminals again and verify binding plus
   account quota updates. Use a copy of a v1 SQLite database to confirm aliases,
   old tokens, unread cursors, task history and messages survive migration.
8. Change all three ports in `.env`, restart dev, and use the new remote URL.
   Confirm dashboard proxy, MCP registration and push all use the new hub port.
9. Start Claude with the installed MCP, call pool_who and verify its ID matches
   its own CLAUDE_CODE_SESSION_ID. Add an alias and exchange a DM with Codex.

Automated tests use mock app-server requests; they do not start a model turn.

## Dev process lifetime

`pnpm dev` runs the bridge as a Node child of the detached supervisor. When the
supervisor closes its end of stdin, the bridge exits. Find bridge logs in
`data/logs/codex-bridge.log`. See the [process guide](../../docs/DEV.md) for
shutdown behavior and Windows verification.
