# OpenCode push

Native delivery of pool messages into running OpenCode sessions. Code: `apps/mcp/src/opencode-push.ts`, wired in `session.ts` and `server.ts`.

## Mechanism

OpenCode v2.3.2 runs a local background service (default `http://127.0.0.1:28894`, basic auth `opencode:<password>`, password in `~/.config/opencode/service.json`). Its API (`/openapi.json`) has `POST /api/session/{id}/synthetic` with body `{text, delivery: "steer"|"queue", resume}`. The MCP posts each batch of peer messages there with `delivery:"queue"` (never interrupts a running turn) and `resume:true` (wakes an idle session). The text is the same one-line-per-message form Claude gets.

The integration targets the session API described above. Validate real delivery and session discovery against your installed version using the manual check below.

## Detection and discovery

- Client: `clientInfo.name === "opencode"` (what the hub shows as the client). Only then is push wired; Claude and Codex paths are untouched.
- Session id, in order: `OPENCODE_SESSION_ID` env; else among sessions whose directory equals the MCP's cwd, the single active one; else (none active) the most recently updated; two or more active in one directory is ambiguous, so no push. Discovery is cached and retried lazily at push time, because a session may not exist yet at MCP start.
- Config: `AGENT_MEETPOINT_OPENCODE_URL` (default above) and `AGENT_MEETPOINT_OPENCODE_SERVICE_FILE` (default `~/.config/opencode/service.json`). Opt-out: `AGENT_MEETPOINT_PUSH=0` (or `AGENT_MEETPOINT_CHANNEL=0`), as for Claude.

## Security

- The URL must be http(s) on `127.0.0.1`, `::1` or `localhost` with no credentials, checked in config (startup fails otherwise) and again before every request, because basic auth is sent.
- The password is read from the service file per request, held only in the request header, and never logged. Failures are swallowed to a fixed warning (`OpenCode push failed; messages remain in pool_inbox`); error text is not forwarded. A test asserts the password and its base64 never reach warnings.
- Requests time out after 3 s and abort on shutdown/supersession.

## Fallback

Any failure (service down, no credentials, no or ambiguous session, non-2xx) only warns. Messages stay unread in the inbox and `pool_inbox` works as before.

## Reconnect and supersession

The hub already supersedes by `(agent, host, client, sessionId)`. When an OpenCode session id is known it is set only on the connection identity (`identity.sessionId`), so a reconnect of the same OpenCode session retires the older MCP process, which fixes the `@opencode` double-connection "shared inbox" case when the sessions are distinguishable. It is deliberately not used as the agent name (OpenCode agents keep `AGENT_MEETPOINT_NAME`). Limit: the identity is sent when the socket opens; a session id discovered later (lazily at first push) does not retroactively apply until the next reconnect. Pushes de-duplicate by message seq and never echo the session's own messages (shared `isPushMessage`).

## Manual live check

1. Start an OpenCode session in a project with the Agent Meetpoint MCP configured; `pool_who` should list it (client `opencode`).
2. From another agent, `pool_send` to its address. The message should appear in that session as a queued synthetic message after its current turn (or immediately if idle), without it calling `pool_inbox`.
3. Stop the OpenCode service or set `AGENT_MEETPOINT_PUSH=0`: nothing is pushed and `pool_inbox` still shows the message.
4. Check the MCP stderr for `OpenCode push failed` warnings if step 2 does nothing; confirm the session directory equals the MCP's working directory.
