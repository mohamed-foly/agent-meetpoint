import type { Agent, PoolEvent } from '@agent-meetpoint/protocol';
import { describe, expect, it, vi } from 'vitest';
import { changeAgentAlias, pendingAgentRename, renameAgent } from './agentEdits.ts';
import { mockSnapshot } from './mock.ts';

const agent = mockSnapshot().agents[1];
if (!agent) throw new Error('Missing agent fixture');

describe('agent identity edits', () => {
  it('keeps every demo edit local, including Codex rename', async () => {
    const request = vi.fn<typeof fetch>();
    const renamed = await renameAgent(agent, '  Build reviewer  ', { mock: true, request });
    expect(renamed.confirmation).toBe('confirmed');
    expect(renamed.agent.displayName).toBe('Build reviewer');
    const aliased = await changeAgentAlias(renamed.agent, 'add', 'reviewer', { mock: true, request });
    expect(aliased.aliases).toEqual(['reviewer']);
    expect((await changeAgentAlias(aliased, 'remove', 'reviewer', { mock: true, request })).aliases).toEqual([]);
    expect(request).not.toHaveBeenCalled();
    expect(agent.aliases).toBeUndefined();
  });

  it('validates demo inputs and rejects addresses already owned by another session', async () => {
    const request = vi.fn<typeof fetch>();
    const options = { mock: true, request, agents: [{ ...agent, name: 'other', aliases: ['reviewer'] }] };
    await expect(changeAgentAlias(agent, 'add', 'reviewer', options)).rejects.toThrow('already belongs');
    await expect(changeAgentAlias(agent, 'add', 'other', options)).rejects.toThrow('already belongs');
    await expect(changeAgentAlias(agent, 'add', 'Bad Alias', options)).rejects.toThrow();
    await expect(renameAgent(agent, '   ', options)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });

  it('keeps accepted Codex rename requests distinct from confirmed non-Codex names', async () => {
    const updated = { ...agent, displayName: 'Reviewer' };
    const request = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(updated)));
    expect((await renameAgent(agent, 'Reviewer', { request, token: 'observer-token' })).confirmation).toBe('requested');
    expect((await renameAgent({ ...agent, kind: 'claude' }, 'Reviewer', { request })).confirmation).toBe('confirmed');
    expect(request).toHaveBeenNthCalledWith(
      1,
      `/api/agents/${agent.name}/rename`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer observer-token' },
        body: JSON.stringify({ displayName: 'Reviewer' }),
      }),
    );
  });

  it('returns validated alias results immediately and surfaces the actual API failure', async () => {
    const updated = { ...agent, aliases: ['reviewer'] };
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(JSON.stringify(updated)));
    expect(await changeAgentAlias(agent, 'add', 'reviewer', { request })).toEqual(updated);
    request.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { code: 'NAME_TAKEN', message: 'Alias or session id is taken' } }), { status: 409 }),
    );
    await expect(changeAgentAlias(agent, 'add', 'reviewer', { request })).rejects.toThrow('Alias or session id is taken');
    expect(agent.aliases).toBeUndefined();
  });

  it('does not accept malformed or wrong-agent responses as a successful edit', async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('not json'));
    await expect(renameAgent(agent, 'Reviewer', { request })).rejects.toThrow('could not be read');
    request.mockResolvedValueOnce(new Response(JSON.stringify({ ...agent, name: 'somebody-else' })));
    await expect(renameAgent(agent, 'Reviewer', { request })).rejects.toThrow('could not be confirmed');
  });
});

describe('recorded Codex rename requests', () => {
  const request = (seq: number, displayName = 'Reviewer', name = agent.name): PoolEvent => ({
    seq,
    at: seq,
    type: 'agent.rename',
    payload: { agent: name, displayName },
  });
  const joined = (seq: number, updated: Agent): PoolEvent => ({ seq, at: seq, type: 'agent.joined', payload: updated });

  it('restores the latest request for this agent without changing the confirmed name', () => {
    expect(pendingAgentRename(agent, [request(2), request(4, 'Later reviewer'), request(5, 'Other', 'other')])).toEqual({
      displayName: 'Later reviewer',
      afterSeq: 4,
    });
    expect(agent.displayName).toBeUndefined();
    expect(pendingAgentRename(agent, [])).toBeNull();
    expect(pendingAgentRename({ ...agent, kind: 'claude' }, [request(2)])).toBeNull();
  });

  it('does not treat unrelated or earlier profile updates as confirmation', () => {
    const events = [joined(1, { ...agent, displayName: 'Reviewer' }), request(2), joined(3, { ...agent, aliases: ['helper'] })];
    expect(pendingAgentRename(agent, events)?.displayName).toBe('Reviewer');
  });

  it('settles only a matching later confirmation or the current confirmed name', () => {
    const events = [request(2), joined(3, { ...agent, displayName: 'Reviewer' })];
    expect(pendingAgentRename({ ...agent, displayName: 'Renamed again later' }, events)).toBeNull();
    expect(pendingAgentRename({ ...agent, displayName: 'Reviewer' }, [request(2)])).toBeNull();
    expect(pendingAgentRename(agent, [...events, request(4, 'New request')])?.displayName).toBe('New request');
  });

  it('retains an accepted request until stream evidence supersedes or confirms it', () => {
    const accepted = { displayName: 'Accepted name', afterSeq: 4 };
    expect(pendingAgentRename(agent, [request(2, 'Old request')], accepted)).toEqual(accepted);
    expect(pendingAgentRename(agent, [request(5, 'Latest request')], accepted)?.displayName).toBe('Latest request');
    expect(pendingAgentRename(agent, [joined(5, { ...agent, displayName: accepted.displayName })], accepted)).toBeNull();
  });
});
