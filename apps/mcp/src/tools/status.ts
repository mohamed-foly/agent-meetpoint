import { activityRequestSchema } from '@agent-meetpoint/protocol';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PoolSession } from '../session.ts';
import { answer } from './shared.ts';
export function registerStatus(server: McpServer, session: PoolSession): void {
  const inputSchema = z.strictObject({ activity: activityRequestSchema.shape.text });
  server.registerTool('pool_status', { description: 'Set your activity line; empty clears it.', inputSchema }, (args) =>
    answer(async () => {
      const input = inputSchema.parse(args);
      await session.ensureJoined();
      await session.activity(input.activity);
      return 'ok';
    }, session),
  );
}
