import { ERROR_STATUS, type ErrorCode, type errorEnvelopeSchema } from '@agent-meetpoint/protocol';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
export function installErrors(app: FastifyInstance): void {
  app.setErrorHandler((error, request, reply) => {
    const transport = z.object({ code: z.string().optional(), statusCode: z.number().optional() }).safeParse(error);
    let failure: AppError;
    if (error instanceof AppError) failure = error;
    else if (error instanceof z.ZodError) failure = new AppError('VALIDATION', 'Invalid request', error.issues);
    else if (transport.success && transport.data.code === 'FST_ERR_CTP_BODY_TOO_LARGE')
      failure = new AppError('TOO_LARGE', 'Request exceeds size limit');
    else if (transport.success && transport.data.statusCode === 400) failure = new AppError('VALIDATION', 'Invalid request');
    else {
      request.log.error(error);
      failure = new AppError('INTERNAL', 'Internal server error');
    }
    const body: z.infer<typeof errorEnvelopeSchema> = {
      error: {
        code: failure.code,
        message: failure.message,
        ...(failure.details === undefined ? {} : { details: failure.details }),
      },
    };
    void reply.code(ERROR_STATUS[failure.code]).send(body);
  });
}
