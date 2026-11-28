import { agentSchema } from '@agent-meetpoint/protocol';
import { expect, it } from 'vitest';
import { HubClient, HubError } from './hub-client.ts';

it('maps protocol error envelopes and hides invalid response details', async () => {
  const forbidden = new HubClient('http://localhost', async () =>
    Response.json({ error: { code: 'FORBIDDEN', message: 'members only' } }, { status: 403 }),
  );
  await expect(forbidden.request('/api/agents', agentSchema)).rejects.toMatchObject({
    code: 'FORBIDDEN',
    message: 'members only',
  });
  const invalid = new HubClient('http://localhost', async () => Response.json({ stack: 'secret internals' }));
  await expect(invalid.request('/api/agents', agentSchema)).rejects.toEqual(new HubError('INTERNAL', 'invalid hub response'));
});
