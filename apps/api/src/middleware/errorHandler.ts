import type { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { AppError, isAppError, notFound } from '../lib/errors.js';
import { isProduction } from '../config/env.js';
import { logger } from '../lib/logger.js';

/**
 * Terminal error handler.
 *
 * Guarantees a single response shape for every failure:
 *   { error: { code, message, details?, requestId } }
 *
 * 5xx messages are replaced with a generic string in production so stack traces
 * and driver errors never reach a client, while the full error is logged.
 */
export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(notFound(`No route matches ${req.method} ${req.path}`));
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const appError = toAppError(err);
  const log = req.log ?? logger;

  if (appError.status >= 500) {
    log.error({ err, code: appError.code, requestId: req.id }, 'Request failed');
  } else {
    log.warn(
      { code: appError.code, status: appError.status, msg: appError.message, requestId: req.id },
      'Request rejected',
    );
  }

  // The client may already be receiving a streamed download body; there is no
  // way to convert that into a JSON error, so just tear the connection down.
  if (res.headersSent) {
    res.destroy();
    return;
  }

  const exposeMessage = appError.expose || !isProduction;

  res.status(appError.status).json({
    error: {
      code: appError.code,
      message: exposeMessage ? appError.message : 'An unexpected error occurred.',
      ...(appError.details !== undefined ? { details: appError.details } : {}),
      requestId: req.id,
    },
  });
};

function toAppError(err: unknown): AppError {
  if (isAppError(err)) return err;

  if (err instanceof ZodError) {
    return new AppError(422, 'VALIDATION_ERROR', 'The request payload failed validation.', {
      details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    });
  }

  // Express/body-parser surfaces malformed JSON as a SyntaxError with `body`.
  if (err instanceof SyntaxError && 'body' in err) {
    return new AppError(400, 'BAD_REQUEST', 'Request body is not valid JSON.');
  }

  /**
   * `http-errors`-style failures raised by body-parser and friends already
   * carry the right status; without this they collapse into an opaque 500.
   * The most common one is a body above the `express.json` limit, which must
   * be a 413 the client can act on.
   */
  const httpStatus = readHttpStatus(err);
  if (httpStatus !== null && httpStatus >= 400 && httpStatus < 500) {
    const type = (err as { type?: string }).type;
    if (type === 'entity.too.large' || httpStatus === 413) {
      return new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
    }
    return new AppError(httpStatus, 'BAD_REQUEST', 'The request could not be processed.');
  }

  if (isPostgresError(err)) {
    switch (err.code) {
      case '23505': // unique_violation
        return new AppError(409, 'CONFLICT', 'That resource already exists.');
      case '23503': // foreign_key_violation
        return new AppError(409, 'CONFLICT', 'Referenced resource no longer exists.');
      case '23514': // check_violation — e.g. the storage quota guard
        return new AppError(409, 'CONFLICT', 'The operation violates a data constraint.');
      case '22P02': // invalid_text_representation, e.g. a malformed uuid
        return new AppError(400, 'BAD_REQUEST', 'A supplied identifier is malformed.');
      default:
        break;
    }
  }

  return new AppError(500, 'INTERNAL_ERROR', (err as Error)?.message ?? 'Unknown error', {
    cause: err,
    expose: false,
  });
}

function isPostgresError(err: unknown): err is { code: string } {
  const code = (err as { code?: unknown } | null)?.code;
  // Postgres SQLSTATE codes are exactly five alphanumeric characters.
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);
}

function readHttpStatus(err: unknown): number | null {
  const candidate = err as { status?: unknown; statusCode?: unknown } | null;
  for (const value of [candidate?.status, candidate?.statusCode]) {
    if (typeof value === 'number' && Number.isInteger(value)) return value;
  }
  return null;
}
