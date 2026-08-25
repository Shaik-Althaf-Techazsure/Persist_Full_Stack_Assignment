/**
 * Application error taxonomy.
 *
 * Every error surfaced to a client is an `AppError` with a stable machine
 * readable `code`. Unknown/unexpected errors are mapped to a generic 500 by the
 * error middleware so internals never leak.
 */

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'INVALID_CREDENTIALS'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'EMAIL_TAKEN'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'FILE_TYPE_REJECTED'
  | 'QUOTA_EXCEEDED'
  | 'RANGE_NOT_SATISFIABLE'
  | 'PRECONDITION_FAILED'
  | 'NOT_ACCEPTABLE'
  | 'RATE_LIMITED'
  | 'CSRF_REJECTED'
  | 'BAD_REQUEST'
  | 'STORAGE_ERROR'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details?: unknown;
  readonly expose: boolean;

  constructor(
    status: number,
    code: ErrorCode,
    message: string,
    options: { details?: unknown; cause?: unknown; expose?: boolean } = {},
  ) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.expose = options.expose ?? status < 500;
    Error.captureStackTrace?.(this, AppError);
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'BAD_REQUEST', message, { details });

export const validationError = (details: unknown) =>
  new AppError(422, 'VALIDATION_ERROR', 'The request payload failed validation.', { details });

export const unauthenticated = (message = 'Authentication is required.') =>
  new AppError(401, 'UNAUTHENTICATED', message);

export const invalidCredentials = () =>
  new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');

export const forbidden = (message = 'You do not have access to this resource.') =>
  new AppError(403, 'FORBIDDEN', message);

export const notFound = (message = 'Resource not found.') =>
  new AppError(404, 'NOT_FOUND', message);

export const conflict = (message: string, code: ErrorCode = 'CONFLICT') =>
  new AppError(409, code, message);

export const payloadTooLarge = (message: string, details?: unknown) =>
  new AppError(413, 'PAYLOAD_TOO_LARGE', message, { details });

export const unsupportedMediaType = (message: string) =>
  new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', message);

export const internalError = (message = 'An unexpected error occurred.', cause?: unknown) =>
  new AppError(500, 'INTERNAL_ERROR', message, { cause, expose: false });

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}

export const preconditionFailed = (message: string) =>
  new AppError(412, 'PRECONDITION_FAILED', message);

export const notAcceptable = (message: string) =>
  new AppError(406, 'NOT_ACCEPTABLE', message);
