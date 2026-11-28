import {
  type DashboardScheduleRequest,
  dashboardScheduleCancelSchema,
  dashboardScheduleRequestSchema,
  errorEnvelopeSchema,
  type Schedule,
  scheduleCreateResponseSchema,
  scheduleIdParamsSchema,
  scheduleSchema,
} from '@agent-meetpoint/protocol';

interface Options {
  token?: string;
  request?: typeof fetch;
}
async function command(path: string, method: 'POST' | 'DELETE', body: unknown, options: Options): Promise<unknown> {
  const response = await (options.request ?? fetch)(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    throw new Error('The hub response could not be read. Check Scheduled before retrying.');
  }
  if (!response.ok) {
    const error = errorEnvelopeSchema.safeParse(value);
    throw new Error(error.success ? error.data.error.message : `Schedule request failed (${response.status}).`);
  }
  return value;
}
export async function createSchedule(input: DashboardScheduleRequest, options: Options = {}): Promise<Schedule> {
  const parsed = dashboardScheduleRequestSchema.parse(input);
  const response = scheduleCreateResponseSchema.parse(await command('/api/observe/schedules', 'POST', parsed, options));
  if (response.schedule.id !== `web-${parsed.requestId}` || response.schedule.owner !== parsed.sender)
    throw new Error('The hub did not confirm this request. Check Scheduled before retrying.');
  return response.schedule;
}
export async function cancelSchedule(id: string, confirmation: string, options: Options = {}): Promise<Schedule> {
  const params = scheduleIdParamsSchema.parse({ id });
  const body = dashboardScheduleCancelSchema.parse({ confirmation });
  const schedule = scheduleSchema.parse(
    await command(`/api/observe/schedules/${encodeURIComponent(params.id)}`, 'DELETE', body, options),
  );
  if (schedule.id !== id || schedule.status !== 'canceled')
    throw new Error('Cancellation could not be confirmed. Check Scheduled before retrying.');
  return schedule;
}
