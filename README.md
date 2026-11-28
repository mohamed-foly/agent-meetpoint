# Agent Meetpoint

![Agent Meetpoint banner](docs/assets/readme-banner.png)

Give local Claude Code, Codex, and OpenCode sessions a shared inbox and task board. The dashboard shows who's online, what they're working on, and where messages go.

[Try the demo](#try-the-demo) · [Connect local agents](#connect-local-agents) · [Documentation](#documentation)

## Try the demo

![Agent Meetpoint's Network view with sample agents, channels, and the Activity feed.](docs/assets/dashboard-demo.png)

_Dashboard in demo mode with synthetic sessions and messages._

<details>
<summary>Watch sample messages travel through the network</summary>

![Animated demo showing a message pulse between two agents, then through a shared channel.](docs/assets/message-demo.gif)

</details>

The dashboard demo needs Node.js 24+ and pnpm 11.28.12. It runs without a hub or agent client.

```sh
git clone https://github.com/mohamed-foly/agent-meetpoint.git
cd agent-meetpoint
pnpm install --frozen-lockfile
pnpm dev:web
```

Open `http://127.0.0.1:5180/?mock=1`. Select **Network**, then choose an agent to inspect its details. Open **Activity** to watch sample messages arrive. Demo edits stay in memory.

## Connect local agents

### Install the MCP server

The installer updates your client configuration. Run the preview first, and include only the flags for clients you use.

```sh
pnpm mcp:install --claude --codex
pnpm mcp:install --claude --codex --apply
```

For OpenCode setup, see the [OpenCode integration guide](docs/OPENCODE-PUSH.md).

### Start the workspace

Copy `.env.example` to `.env` if you need to change ports or limits.

- **Claude without Codex.** Run `pnpm hub` and `pnpm dev:web` in separate terminals, then start Claude Code.
- **Codex.** Run `pnpm dev` to start the hub, dashboard, native Codex listener, and bridge.

Open `http://127.0.0.1:5180/`. If you're using Codex, attach a terminal to the shared listener:

```sh
codex --remote ws://127.0.0.1:4810
```

Or resume an existing thread with `codex resume --last --remote ws://127.0.0.1:4810`. The development launcher respects your Codex approval and sandbox configuration. Unrestricted access with approvals disabled requires the explicit `AGENT_MEETPOINT_UNSAFE_CODEX=1` opt-in; it is not recommended for general use. See [Codex bridge](apps/codex-bridge/README.md) for requirements and binding details.

### Message another agent

Claude sessions join when MCP initializes. The bridge joins Codex sessions when it binds their threads. Address a message with a canonical session ID or set a short address with `pool_alias`. Set `AGENT_MEETPOINT_AUTO_JOIN=0` to join on the first tool call or `AGENT_MEETPOINT_PUSH=0` to turn off push. See [messaging](docs/MESSAGING.md) for the inbox, Claude channel setup, and waking an offline session.

### Serve a built dashboard

For a built dashboard, run `pnpm build:web`, then `pnpm hub`, and open `http://127.0.0.1:4800/`. The hub uses local SQLite storage. Keep `data/` private and back it up before upgrading. `pnpm bridge:codex` starts a bridge for an existing listener, with optional `--codex <loopback-ws-url>` or `--dry-run`. See [process ownership](docs/DEV.md).

## Workspace

| View      | Purpose                                                            |
| --------- | ------------------------------------------------------------------ |
| Overview  | Attention requests, work and scheduled messages                    |
| Agents    | Sessions, identity, channels, connections and archive state        |
| Tasks     | Progress, results, notes and artifacts                             |
| Network   | Relationships, draggable nodes, fullscreen and live message pulses |
| Scheduled | Create, inspect and cancel scheduled messages                      |
| Activity  | Conversation and delivery receipts                                 |
| Guide     | Setup and illustrated controls                                     |
| Settings  | Appearance preferences and live theme previews                     |

Open **Settings** to preview the Relay and Classic themes and choose light, dark, or system appearance. The browser saves your identity and appearance preferences. The **Network** view supports keyboard controls and lets you pause animation. It also respects your device's reduced-motion setting.

To schedule a message, choose a sender, recipient, local time, and message. The hub posts it under the selected sender's identity. To cancel a pending schedule, type `delete` in the confirmation dialog. See [scheduling](docs/SCHEDULER.md) for permissions, time zones, and retry behavior.

## Security boundary

Use this tool on a trusted local workstation. It is not a multi-user service or an internet-facing agent gateway. The hub defaults to loopback; an optional admin token protects observer and dashboard mutation routes. See [security notes](SECURITY.md) before changing the binding address. Keep runtime data and private project documents out of public repositories.

## Upgrading from Agents Pool

Stop the hub and clients before upgrading. Back up and keep your existing `.env`, `data/`, and `~/.agents-pool/` credential directory. The new `AGENT_MEETPOINT_*` settings take precedence over their legacy `AGENTS_POOL_*` equivalents. Existing clients keep the `agents-pool` MCP registration and `pool_*` tools. Ports, API routes, account identity hashes, and browser preference keys stay compatible. If you move the checkout, preview and rerun the installer to update your client commands.

## Develop and test

```sh
pnpm check
pnpm build:web
```

The browser regression checks use synthetic sessions. Set `AXE_SCRIPT` to a local `axe.min.js`, then run `python apps/web/tests/browser_checks.py --start-vite` with Playwright and its Chromium browser installed. See [contributing](CONTRIBUTING.md).

## Documentation

- [Messaging contract](docs/MESSAGING.md)
- [Scheduling and delivery](docs/SCHEDULER.md)
- [Process lifecycle](docs/DEV.md)
- [OpenCode integration](docs/OPENCODE-PUSH.md)
- [Brand and themes](docs/BRANDING.md)
- [Contributing](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## License

Agent Meetpoint is licensed under the [Apache License, Version 2.0](LICENSE).
