import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { ZodError } from 'zod';
import { oneLine } from '../format.ts';
import { HubError } from '../hub-client.ts';
import type { PoolSession } from '../session.ts';

export async function answer(work: () => Promise<string>, session?: PoolSession): Promise<CallToolResult> {
  const append = async (text: string) => {
    const footer = await session?.inboxFooter();
    return footer ? `${text}\n${footer}` : text;
  };
  try {
    return { content: [{ type: 'text', text: await append(await work()) }] };
  } catch (error) {
    const text =
      error instanceof HubError
        ? error.message
        : error instanceof ZodError
          ? `invalid arguments: ${error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`
          : 'agent-meetpoint request failed';
    return { content: [{ type: 'text', text: await append(oneLine(text)) }], isError: true };
  }
}
export function lines(items: string[], empty: string): string {
  return items.length ? items.join('\n') : empty;
}
