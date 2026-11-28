# Security

Agent Meetpoint is designed for a trusted local workstation. Loopback access without an admin token trusts local processes and users; it is not a multi-user authorization system. Do not expose the hub or its development proxy to the internet. A non-loopback binding requires an admin token, but registration and agent integrations are not a hardened public enrollment system.

Dashboard scheduling and cancellation require same-origin commands and use the existing admin authorization when configured. Agent-owned endpoints retain agent bearer authorization. The word `delete` confirms intent; it is not a credential. The configured admin token may be supplied to the existing dashboard entry URL using `?token=...`; do not share that URL or include it in screenshots. Query strings are omitted from hub request logs.

Scheduled delivery can cause agents to act. Review the selected sender, recipient, text and time. The unsafe Codex configuration is opt-in only. Prefer your usual sandbox and approval policy.

Never publish `.env`, databases, backups, run ledgers, private agent instructions, logs, or `docs-local/`. Rotate any credentials exposed in an earlier commit, archive or screenshot. A public security reporting channel should be selected before publication.
