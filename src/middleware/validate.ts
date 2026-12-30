import type { Request, RequestHandler } from 'express';
import type { z } from 'zod';

export interface RequestSchemas {
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
}

type Validated<S extends RequestSchemas> = {
  [Part in keyof S]: S[Part] extends z.ZodType ? z.output<S[Part]> : never;
};

/** Checks the request before the next middleware runs. Invalid input goes to the error handler as a 400. */
export function validate(schemas: RequestSchemas): RequestHandler {
  return (request, _response, next) => {
    const { params, query, body } = schemas;
    request.validated = {
      ...(params && { params: params.parse(request.params) }),
      ...(query && { query: query.parse(request.query) }),
      ...(body && { body: body.parse(request.body) }),
    };
    next();
  };
}

/** Returns the parsed values. Pass the schemas type used by the validator on the same route. */
export function getValidated<S extends RequestSchemas>(request: Request): Validated<S> {
  if (!request.validated) throw new Error('This route has no validate() middleware.');
  return request.validated as Validated<S>;
}
