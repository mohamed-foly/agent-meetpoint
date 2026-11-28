import { type Quota, quotaSchema } from '@agent-meetpoint/protocol';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { accountQuota, Codex, Rpc, type Wire } from './codex.ts';
import { sharedHub } from './hub.ts';
import { publishQuota } from './quota.ts';

it('publishes validated account quota to the named agent with the observer token', async () => {
  const quota = { primaryPct: 95, secondaryPct: 20, resetsAt: 1000 };
  const signal = new AbortController().signal;
  const fetcher = vi.fn<typeof fetch>(async () =>
    Response.json({
      id: 'id',
      name: 'codex-1',
      kind: 'codex',
      card: {},
      presence: 'offline',
      activity: null,
      activityAt: null,
      createdAt: 0,
      lastSeenAt: null,
      quota,
    }),
  );
  const options = { url: 'http://127.0.0.1:4800', agent: 'codex-1', token: 'observer-secret', quota, signal, fetcher };
  await publishQuota(options);
  expect(fetcher).toHaveBeenCalledWith(new URL('http://127.0.0.1:4800/api/agents/codex-1/quota'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer observer-secret' },
    body: JSON.stringify(quota),
    signal,
  });
  fetcher.mockImplementationOnce(async () => new Response('', { status: 401 }));
  await expect(publishQuota(options)).rejects.toThrow('401');
  fetcher.mockImplementationOnce(async () => Response.json({}));
  await expect(publishQuota(options)).rejects.toThrow();
});

const quotaInput = {
  accountId: 'opaque-account-1',
  rateLimits: { primary: { usedPercent: 26, resetsAt: 1800000000 }, secondary: { usedPercent: 73, resetsAt: 1800500000 } },
};

it('maps account identity, both reset windows in milliseconds and local reading time to the protocol', () => {
  const quota = accountQuota(quotaInput, 1790000000123);
  expect(quota).toEqual({
    primaryPct: 26,
    secondaryPct: 73,
    resetsAt: 1800000000000,
    secondaryResetsAt: 1800500000000,
    readAt: 1790000000123,
    accountId: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
  });
  expect(quotaSchema.parse(quota)).toEqual(quota);
  expect(accountQuota(quotaInput, 1790000000999).accountId).toBe(quota.accountId);
  expect(accountQuota({ ...quotaInput, accountId: 'opaque-account-2' }, 1).accountId).not.toBe(quota.accountId);
});

it('never forwards an upstream identifier containing an email address', () => {
  const fixtureAccount = ['fixture-account', 'example.test'].join('@');
  const quota = accountQuota({ ...quotaInput, accountId: fixtureAccount }, 1);
  expect(quota.accountId).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(JSON.stringify(quota)).not.toContain('fixture-account');
  expect(JSON.stringify(quota)).not.toContain('@');
});

it.each([{ rateLimits: {} }, { rateLimits: { primary: null, secondary: null } }])(
  'keeps absent legacy identity/windows usable: %j',
  (value) => {
    expect(accountQuota(value, 1000)).toEqual({
      primaryPct: null,
      secondaryPct: null,
      resetsAt: null,
      secondaryResetsAt: null,
      readAt: 1000,
    });
  },
);

it('keeps old percentages and primary reset when optional identity and secondary reset are absent', () => {
  expect(
    accountQuota({ rateLimits: { primary: { usedPercent: 95, resetsAt: 1700000000 }, secondary: { usedPercent: 20 } } }, 500),
  ).toEqual({ primaryPct: 95, secondaryPct: 20, resetsAt: 1700000000000, secondaryResetsAt: null, readAt: 500 });
  expect(accountQuota({ rateLimits: { secondary: { usedPercent: 20, resetsAt: 0 } } }, 0).secondaryResetsAt).toBe(0);
});

class QuotaDaemon implements Wire {
  result: unknown = quotaInput;
  pending: number | undefined;
  defer = false;
  private line: (text: string) => void = () => {};
  listen(line: (text: string) => void) {
    this.line = line;
  }
  close() {}
  notify(method: string, params: unknown) {
    this.line(JSON.stringify({ method, params }));
  }
  reply(id: number, result: unknown) {
    this.line(JSON.stringify({ id, result }));
  }
  send(text: string) {
    const request = z.object({ id: z.number().optional(), method: z.string() }).parse(JSON.parse(text));
    if (request.id === undefined) return;
    if (request.method === 'initialize') {
      this.notify('remoteControl/status/changed', { status: 'disabled' });
      this.reply(request.id, {});
    } else if (request.method === 'account/rateLimits/read') {
      if (this.defer) this.pending = request.id;
      else this.reply(request.id, this.result);
    }
  }
}

it('stamps reads and notifications with the injected clock and preserves identity only until account change', async () => {
  const daemon = new QuotaDaemon();
  const rpc = new Rpc(daemon);
  let now = 1790000000000;
  const codex = new Codex(rpc, () => now);
  const quotas: Quota[] = [];
  codex.onQuota = (quota) => {
    quotas.push(quota);
  };
  try {
    await rpc.initialize();
    await codex.readQuota();
    expect(quotas[0]).toEqual(accountQuota(quotaInput, now));
    now += 100;
    daemon.notify('account/rateLimits/updated', { rateLimits: { secondary: { usedPercent: 80, resetsAt: 1800600000 } } });
    expect(quotas.at(-1)).toEqual({
      primaryPct: null,
      secondaryPct: 80,
      resetsAt: null,
      secondaryResetsAt: 1800600000000,
      readAt: now,
      accountId: quotas[0]?.accountId,
    });
    daemon.notify('account/updated', { account: null });
    now += 100;
    daemon.result = { rateLimits: { primary: { usedPercent: 5 } } };
    await codex.readQuota();
    expect(quotas.at(-1)).toEqual({ primaryPct: 5, secondaryPct: null, resetsAt: null, secondaryResetsAt: null, readAt: now });
    daemon.notify('account/rateLimits/updated', { ...quotaInput, accountId: 'opaque-account-2' });
    expect(quotas.at(-1)?.accountId).not.toBe(quotas[0]?.accountId);
  } finally {
    rpc.close();
  }
});

it.each(['account/rateLimits/updated', 'account/updated'])('does not publish a stale read overtaken by %s', async (method) => {
  const daemon = new QuotaDaemon();
  const rpc = new Rpc(daemon);
  const codex = new Codex(rpc, () => 1000);
  const quota = vi.fn();
  codex.onQuota = quota;
  try {
    await rpc.initialize();
    daemon.defer = true;
    const reading = codex.readQuota();
    daemon.notify(method, method === 'account/updated' ? { account: null } : { ...quotaInput, accountId: 'new-account' });
    if (daemon.pending === undefined) throw new Error('Missing quota request');
    daemon.reply(daemon.pending, quotaInput);
    await reading;
    expect(quota).toHaveBeenCalledTimes(method === 'account/updated' ? 0 : 1);
    if (method !== 'account/updated')
      expect(quota).toHaveBeenLastCalledWith(accountQuota({ ...quotaInput, accountId: 'new-account' }, 1000));
  } finally {
    rpc.close();
  }
});

it('forwards enriched reads unchanged through the production shared-account publisher', async () => {
  const quota = accountQuota(quotaInput, 1790000000000);
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...quota, stale: false }));
  const signal = new AbortController().signal;
  const hub = sharedHub('http://127.0.0.1:4800', 'observer-secret', signal, fetcher);
  await hub.quota(quota);
  expect(fetcher).toHaveBeenCalledWith(new URL('http://127.0.0.1:4800/api/observe/codex/quota'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer observer-secret' },
    body: JSON.stringify(quota),
    signal: expect.any(AbortSignal),
  });
});
