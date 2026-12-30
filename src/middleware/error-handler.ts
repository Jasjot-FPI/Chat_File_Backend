import type { ErrorRequestHandler } from 'express';
import multer from 'multer';
import { Prisma } from '@prisma/client';
import { ZodError } from 'zod';
import { env } from '../config/env.js';
import { HttpError } from '../utils/http-error.js';
import { errorBody, type ApiErrorDetails } from './response.js';

export interface SafeError extends ApiErrorDetails {
  status: number;
}

/** Maps any thrown value to a client-safe error. Returns null when the error is unexpected. */
export function toSafeError(error: unknown): SafeError | null {
  if (error instanceof HttpError) {
    return { status: error.status, code: error.code, message: error.message };
  }
  if (error instanceof ZodError) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Please check the supplied values.',
      fields: error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    return { status: 409, code: 'CONFLICT', message: 'A record with those details already exists.' };
  }
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE'
      ? { status: 413, code: 'FILE_TOO_LARGE', message: `Files can be at most ${env.MAX_UPLOAD_MB} MB.` }
      : { status: 400, code: 'INVALID_UPLOAD', message: 'The upload request is not valid.' };
  }
  const type = (error as { type?: unknown } | null)?.type;
  if (type === 'entity.parse.failed') {
    return { status: 400, code: 'INVALID_JSON', message: 'The request body is not valid JSON.' };
  }
  if (type === 'entity.too.large') {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'The request body is too large.' };
  }
  return null;
}

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  const safe = toSafeError(error);
  if (safe) {
    const { status, ...details } = safe;
    response.status(status).json(errorBody(details));
    return;
  }

  console.error('Request failed', {
    method: request.method,
    path: request.path,
    errorType: error instanceof Error ? error.name : 'UnknownError',
  });
  response.status(500).json(errorBody({ code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' }));
};
