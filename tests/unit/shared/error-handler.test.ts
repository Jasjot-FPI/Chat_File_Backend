import { afterEach, describe, expect, test } from '@jest/globals';
import type { Request, Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { errorHandler, toSafeError } from '../../../src/middleware/error-handler.js';
import { HttpError } from '../../../src/utils/http-error.js';
import { prismaError } from '../helpers/fixtures.js';

afterEach(() => { jest.restoreAllMocks(); });

describe('toSafeError', () => {
  test('keeps the details of an HttpError', () => {
    expect(toSafeError(new HttpError(404, 'MISSING', 'Gone.'))).toEqual({ status: 404, code: 'MISSING', message: 'Gone.' });
  });

  test('turns a unique constraint violation into 409 CONFLICT', () => {
    expect(toSafeError(prismaError('P2002'))).toEqual({
      status: 409, code: 'CONFLICT', message: 'A record with those details already exists.',
    });
  });

  test.each(['P2003', 'P2025', 'P2034'])('does not report database error %s as a conflict', (code) => {
    expect(toSafeError(prismaError(code))).toBeNull();
  });

  test('does not trust a P2002 code on an unrelated error', () => {
    expect(toSafeError(Object.assign(new Error('fake'), { code: 'P2002' }))).toBeNull();
  });

  test('lists the invalid fields of a validation error', () => {
    const { error } = z.object({ user: z.object({ age: z.number() }) }).safeParse({ user: { age: 'x' } });
    expect(toSafeError(error)).toMatchObject({ status: 400, code: 'VALIDATION_ERROR', fields: [{ field: 'user.age' }] });
  });

  test('maps upload and body parser errors', () => {
    expect(toSafeError(new multer.MulterError('LIMIT_FILE_SIZE')))
      .toEqual({ status: 413, code: 'FILE_TOO_LARGE', message: 'Files can be at most 1 MB.' });
    expect(toSafeError(new multer.MulterError('LIMIT_UNEXPECTED_FILE'))).toMatchObject({ status: 400, code: 'INVALID_UPLOAD' });
    expect(toSafeError({ type: 'entity.parse.failed' })).toMatchObject({ status: 400, code: 'INVALID_JSON' });
    expect(toSafeError({ type: 'entity.too.large' })).toMatchObject({ status: 413, code: 'PAYLOAD_TOO_LARGE' });
  });

  test.each([new Error('boom'), null, undefined, 'text'])('returns null for the unexpected value %p', (value) => {
    expect(toSafeError(value)).toBeNull();
  });
});

describe('errorHandler', () => {
  function run(error: unknown, headersSent = false) {
    const json = jest.fn();
    const status = jest.fn((_code: number) => ({ json }));
    const next = jest.fn();
    errorHandler(error, { method: 'GET', path: '/x' } as Request, { headersSent, status } as unknown as Response, next);
    return { json, status, next };
  }

  test('sends a safe error without repeating the status in the body', () => {
    const { json, status } = run(prismaError('P2002'));
    expect(status).toHaveBeenCalledWith(409);
    expect(json).toHaveBeenCalledWith({ success: false, error: { code: 'CONFLICT', message: 'A record with those details already exists.' } });
  });

  test('hides the details of an unexpected error from the client and the log', () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { json, status } = run(new Error('password=hunter2'));
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ success: false, error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } });
    expect(JSON.stringify(log.mock.calls)).not.toContain('hunter2');
    run('not an error');
    expect(log).toHaveBeenLastCalledWith('Request failed', { method: 'GET', path: '/x', errorType: 'UnknownError' });
  });

  test('passes the error on when the response has already started', () => {
    const error = new Error('late');
    const { next, status } = run(error, true);
    expect(next).toHaveBeenCalledWith(error);
    expect(status).not.toHaveBeenCalled();
  });
});
