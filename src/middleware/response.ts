import type { RequestHandler } from 'express';

/*
 * Every JSON response has one of two shapes:
 *   { "success": true,  "data": ... }                          sent with response.success()
 *   { "success": false, "error": { code, message, fields? } }  sent by the error handler
 * File contents are streamed as they are, and 204 responses have no body.
 */
export interface ApiErrorDetails {
  code: string;
  message: string;
  fields?: { field: string; message: string }[];
}

export const successBody = <T>(data: T) => ({ success: true as const, data });
export const errorBody = (error: ApiErrorDetails) => ({ success: false as const, error });

/** Adds response.success() for controllers. To send an error, throw an HttpError instead. */
export const responseFormatter: RequestHandler = (_request, response, next) => {
  response.success = (data, status = 200) => { response.status(status).json(successBody(data)); };
  next();
};
