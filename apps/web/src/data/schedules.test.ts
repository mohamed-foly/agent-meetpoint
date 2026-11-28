import { describe, expect, it, vi } from 'vitest';
import { usabilitySnapshot } from '../../tests/fixture.ts';
import { cancelSchedule, createSchedule } from './schedules.ts';
import { applyScheduleResponse, fromSnapshot, reduceEvent } from './store.ts';

const sample = () => {
  const schedule = usabilitySnapshot().schedules?.[0];
  if (!schedule) throw new Error('Missing schedule fixture');
  return schedule;
};

describe('owner dashboard scheduling', () => {
  it('sends delete confirmation and uses only the dashboard credential when configured', async () => {
    const schedule = sample();
    const canceled = { ...schedule, status: 'canceled', nextRunAt: null };
    const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(canceled)));
    expect(await cancelSchedule(schedule.id, 'delete', { token: 'test-owner', request })).toEqual(canceled);
    expect(request).toHaveBeenCalledWith(
      '/api/observe/schedules/schedule-pending',
      expect.objectContaining({
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-owner' },
        body: '{"confirmation":"delete"}',
      }),
    );
  });
  it('rejects the wrong phrase locally and preserves authorization errors', async () => {
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Owner access required' } }), { status: 401 }),
      );
    await expect(cancelSchedule('schedule-pending', 'delete', { request })).rejects.toThrow('Owner access required');
    await expect(cancelSchedule('schedule-pending', 'DELETE', { request })).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
  });
  it('validates that a create response belongs to this request', async () => {
    const schedule = sample();
    const requestId = 'b01e97fb-12bc-43ec-9d19-121212121212';
    const input = { requestId, sender: schedule.owner, action: schedule.action, trigger: schedule.trigger };
    const saved = { ...schedule, id: `web-${requestId}` };
    const reply = (value: unknown) =>
      new Response(JSON.stringify({ schedule: value, dueUtc: schedule.trigger.at, dueLocal: schedule.trigger.at }));
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(saved)).mockResolvedValueOnce(reply(schedule));
    expect(await createSchedule(input, { request })).toEqual(saved);
    await expect(createSchedule(input, { request })).rejects.toThrow('did not confirm');
    expect(request).toHaveBeenCalledWith('/api/observe/schedules', expect.objectContaining({ method: 'POST' }));
    expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual(input);
  });
  it('does not regress a terminal response when an earlier event arrives late', () => {
    const snapshot = usabilitySnapshot();
    const schedule = sample();
    const canceled = { ...schedule, status: 'canceled' as const, nextRunAt: null, updatedAt: schedule.updatedAt + 1 };
    const state = applyScheduleResponse(fromSnapshot(snapshot), canceled);
    const next = reduceEvent(state, {
      type: 'schedule.created',
      seq: state.lastEventSeq + 1,
      at: schedule.updatedAt,
      payload: schedule,
    });
    expect(next.schedules[schedule.id]?.status).toBe('canceled');
    expect(next.lastEventSeq).toBe(state.lastEventSeq + 1);
  });
});
