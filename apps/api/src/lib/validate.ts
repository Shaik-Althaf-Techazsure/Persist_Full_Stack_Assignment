import type { RequestHandler } from 'express';
import { z, type ZodType } from 'zod';
import { validationError } from './errors.js';

/**
 * Request validation middleware.
 *
 * Parsed output replaces the raw input, so downstream handlers work with typed,
 * coerced, whitelisted data — never with whatever the client happened to send.
 */
export interface ValidationSchemas {
  body?: ZodType;
  params?: ZodType;
  query?: ZodType;
}

function formatIssues(error: z.ZodError, source: string) {
  return error.issues.map((issue) => ({
    source,
    path: issue.path.join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

export function validate(schemas: ValidationSchemas): RequestHandler {
  return (req, _res, next) => {
    const issues: ReturnType<typeof formatIssues> = [];

    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (result.success) Object.assign(req.params, result.data);
      else issues.push(...formatIssues(result.error, 'params'));
    }

    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      // Express 5 exposes `req.query` as a lazy getter; store the parsed value
      // on a dedicated property instead of assigning to it.
      if (result.success) req.validatedQuery = result.data;
      else issues.push(...formatIssues(result.error, 'query'));
    }

    if (schemas.body) {
      const result = schemas.body.safeParse(req.body);
      if (result.success) req.body = result.data;
      else issues.push(...formatIssues(result.error, 'body'));
    }

    if (issues.length > 0) return next(validationError(issues));
    return next();
  };
}

/** Reads the value produced by a `query` schema with its inferred type. */
export function validatedQuery<T>(req: { validatedQuery?: unknown }): T {
  return req.validatedQuery as T;
}
