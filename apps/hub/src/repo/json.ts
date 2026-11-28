import { z } from 'zod';

export function readBody<T>(schema: z.ZodType<T>, row: unknown): T {
  const { body } = z.object({ body: z.string() }).parse(row);
  return schema.parse(JSON.parse(body));
}
