# Development and process ownership

The Fastify hub in `apps/hub` serves REST, WebSocket presence and wake notifications, and the observer snapshot and SSE APIs. SQLite stores the directory, channel membership, messages, receipts, tasks, events, and schedules. Keep the database outside any directory you serve or share.

Each connected agent has a stdio MCP process in `apps/mcp`. It sends commands to the hub and listens for delivery events. The Codex bridge in `apps/codex-bridge` routes messages to threads on the local app-server. The React dashboard in `apps/web` loads a snapshot and resumes its event stream after reconnects. The wire schemas live in `packages/protocol/src/schemas.ts`.

The hub exposes a discovery card at `/.well-known/agent-card.json`. It does not implement A2A JSON-RPC or per-agent discovery cards. Use the hub's REST API or MCP for agent operations.

## Dev launcher

`pnpm dev` starts a detached Node supervisor with a stdin pipe from the launcher.
The supervisor runs the hub, Vite, bridge, and a process that owns the native
Codex child. It uses `process.execPath` without a shell and gives Vite the path
to its installed JS entry. Windows preload arguments use file URLs.
Set `CODEX_BINARY` to the native executable's absolute path if discovery fails.

The supervisor records its PID, actual child PIDs, pipe endpoints and a random
per-run ownership nonce in data/run/<run-id>.json, mode 600 where supported.
/data/ is already gitignored. The nonce is not printed in the console or logs.
Logs are in data/logs/{supervisor,hub,web,codex-host,codex-app-server,codex-bridge}.log.

## Exit paths

The launcher and supervisor handle SIGINT, SIGTERM, SIGHUP, SIGBREAK,
uncaughtException, unhandledRejection and exit through an idempotent shutdown.
The launcher's synchronous exit action closes its pipe; cleanup runs in the
supervisor even if pnpm kills the launcher during Ctrl+C. Abrupt launcher death
or closing its window also closes that pipe in the OS. No parent-PID polling runs.

Shutdown first closes each child's stdin pipe. A preload guard in the actual
hub, bridge and Vite processes handles stdin end/close, closes its ownership
listener, emits SIGTERM for graceful application cleanup and has a one-second
exit deadline. The native Codex custodian uses the same guard and retains the
native child handle: on EOF or supervisor IPC disconnect it kills that child,
then exits. If a service crashes, the supervisor stops the rest of this run.
After a 1.5-second grace period it uses process.kill for still-live recorded
children and waits up to another 1.5 seconds. Clean completion removes the ledger;
failed completion preserves it for recovery.

An abruptly killed supervisor closes its children's input/IPC handles too. The
Node guards exit independently, and the surviving Codex custodian kills native
Codex. If the custodian crashes first, the live supervisor has the reported
native PID and kills it. The Agent Meetpoint MCP children already handle stdin EOF;
their shutdown now has a one-second forced-exit bound. Killing native Codex closes
its MCP stdin writers, so Agent Meetpoint MCP children shut down without tree walks.
Other third-party MCP servers are outside this repository; their EOF behavior
must be observed in a live test rather than assumed.

## Recovery and PID reuse

At the next dev startup, recovery reads only this repository's ledgers. It asks
the recorded supervisor endpoint to stop, supplying the run nonce and recorded
PID; the living process verifies both and acknowledges its identity. The caller
waits for that control connection to close. If the supervisor is gone, recovery
contacts the recorded Node service/custodian endpoints using the same check.
The custodian, rather than the new launcher, owns and kills its native child.

Recovery never calls process.kill on a PID loaded from disk. A reused PID without
that run's authenticated pipe is left alone; stale records are discarded.
Native PIDs are diagnostic ledger entries and are never raw recovery kill targets.
Before launching services, ordinary Node net.Server binds test the three .env
ports. An occupied port causes a clear error; its owner is never killed by port,
name, command-line matching or executable guessing. Stop an older pre-supervisor
run manually; no authenticated ledger exists for those old processes.

The design handles a single launcher, supervisor, custodian or service failure.
It cannot promise cleanup if all independent guardians are killed simultaneously
or the OS refuses to terminate a process. Unconfirmed cleanup preserves the ledger
and the next startup refuses occupied ports rather than signalling unproven PIDs.

## Manual live verification

Automated tests use fake processes; they do not start a real app-server or
model turn. Run these tests in a real Windows console, not an editor task panel.

1. Run pnpm dev. Note the printed launcher/supervisor PIDs. Inspect the current
   data/run JSON locally to capture child PIDs (do not publish its nonce). Verify
   actual Node hub/Vite/bridge PIDs plus the Codex custodian/native PID; there must
   be no cmd.exe shim wrapper in the managed service chain. Open/resume two Codex
   TUIs so per-thread Agent Meetpoint MCP children exist, and note those children too.
2. Press Ctrl+C once. Within a few seconds, the supervisor, recorded children and
   those per-thread MCP children must be gone. Verify the run ledger was removed.
3. Repeat startup, then close the terminal window. Verify the same cleanup from
   another console / Task Manager. The detached supervisor must finish on its own.
4. Repeat startup. From another console run taskkill /F /PID <launcher-pid>
   (manual failure injection only; application code never invokes taskkill).
   Verify the same cleanup even though no launcher handler can run.
5. Repeat startup, then taskkill /F /PID <supervisor-pid>. Verify Node EOF guards
   and the Codex custodian stop this run. A stale ledger may remain; start dev
   again and verify authenticated/stale-record recovery without killing unrelated
   processes. Also kill the custodian alone and verify the supervisor stops native
   Codex and the rest of the run.
6. After EACH shutdown, test all three ports using only Node:

   ```powershell
   node --input-type=module -e "import {portFree} from './tools/proc.ts'; for (const p of [4800,5180,4810]) { const free=await portFree(p); console.log(p,free?'free':'BUSY'); if(!free) process.exitCode=1; }"
   ```

   Use your .env values if changed. All must be free. In Task Manager verify that
   no process from the captured dev run or its per-thread MCP children remains.
   Independent Claude sessions are not owned by dev and must be left untouched.
7. Hold a configured port with an unrelated process. pnpm dev must fail clearly
   and leave that foreign process alive. Unit tests also cover stale/reused PID
   records without an authenticated endpoint.
8. For mailbox safety, join a new session with an inherited AGENT_MEETPOINT_NAME that
   matches an old alias. Verify its session ID is new and the old history stays
   with its old owner. Adoption must require the explicit claim described below.

## Explicit legacy mailbox claim

Registration never rekeys a mailbox based on AGENT_MEETPOINT_NAME or a matching alias.
Known session IDs win over configured names, and normal joins do not read alias
credentials. mcp:install rejects --name and never writes AGENT_MEETPOINT_NAME into
new global configurations. Remove old fixed overrides from existing configs.

To adopt deliberately from a fresh session with no messages, tasks, channels or
aliases:

```text
pool_alias {action: "claim", alias: "codex-1"}
```

Only this explicit action may read the saved token for that alias. Alternatively
pass legacyToken explicitly. The hub requires the current session token AND the
legacy token at POST /api/me/aliases/claim. It moves the old history, memberships,
read cursors and aliases transactionally while retaining the current session's
authentication token. Invalid legacy tokens fail; a nonempty current session
gets CONFLICT and both mailboxes remain intact. Refresh the dashboard snapshot
after this one-time identity migration. No automatic mailbox merge is attempted.
