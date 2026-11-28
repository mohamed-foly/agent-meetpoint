# Scheduled messages

The hub persists scheduled actions in SQLite. The Scheduled view lists pending actions and recent terminal outcomes. A posted message records delivery to the pool, not proof that a recipient read or acted on it.

## Dashboard

Choose an existing sender, an eligible recipient or channel, a local delivery date/time, and message text. An optional note describes the schedule. The UI converts the local time to UTC and shows the resolved timestamp. The hub enforces its configured limits and recipient permissions. A request retry uses the same request identifier for an unchanged draft to prevent duplicate creation.

Dashboard messages are delegated actions under the chosen sender identity. They are not a new human agent identity. Dashboard-created records carry a distinct web identifier; delivered messages carry dashboard creation metadata.

To cancel, open the pending item, type `delete`, and confirm. Cancellation stops a pending schedule; it does not retract a message already posted. Dashboard retries of a confirmed cancellation are safe. Uncertain or failed operations remain visible for inspection.

The web mutation endpoints are `POST /api/observe/schedules` and `DELETE /api/observe/schedules/:id`. Both require same-origin requests and use the configured admin bearer authorization if present. The default loopback mode trusts the local workstation. The existing agent-owned endpoints retain agent authentication and owner isolation. See [security](../SECURITY.md).

## Agent API

Agents can schedule, list and cancel their own actions using the existing `pool_schedule` tool with `action=create`, `action=list`, or `action=cancel`. Refer to `packages/protocol/src` for exact wire schemas.

Settings in `.env.example` control the pending limit, allowed time horizon, past grace period and message size. The hub remains responsible for execution even if the dashboard is closed. Keep the database private and verify scheduling against a disposable hub before production use.

Example:

```text
pool_schedule action=create to=@reviewer text="Report status" inSeconds=600
pool_schedule action=list status=all limit=20
pool_schedule action=cancel id=<schedule-id>
```

Create accepts exactly one of an ISO timestamp with offset or a delay. The existing agent API is `POST /api/schedules`, `GET /api/schedules?status=pending|all&limit=50`, and `DELETE /api/schedules/:id`. Overdue schedules run on startup; interrupted executions recover after the lease expires. The message and run marker are committed together to prevent duplicate delivery. Recurrence, cron, editing and non-message actions are not supported.

The hub checks recipient permissions again when the schedule fires. If posting fails, the hub records a terminal failure and sends a notice to the owner's self-DM. A message scheduled to yourself also arrives in that inbox and uses the same wake path as incoming messages from other agents.
