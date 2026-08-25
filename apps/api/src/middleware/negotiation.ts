import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';

/**
 * Content negotiation.
 *
 * Two checks the API design guidance calls for explicitly:
 *
 *  - If the client's `Accept` header lists nothing this API can produce, answer
 *    **406 Not Acceptable** rather than sending JSON it said it could not read.
 *  - If a request carries a body in a media type this API does not consume,
 *    answer **415 Unsupported Media Type**.
 *
 * Without these, a mis-configured client gets a confusing parse error on its
 * side instead of a precise status telling it what went wrong.
 */

const JSON_TYPES = ['application/json', 'application/*', '*/*'];

/** Strips q-values and parameters: `application/json;q=0.9` → `application/json`. */
function mediaTypes(header: string): string[] {
  return header
    .split(',')
    .map((entry) => entry.split(';')[0]?.trim().toLowerCase() ?? '')
    .filter(Boolean);
}

/**
 * Applied to JSON endpoints only. Download routes are excluded because they
 * legitimately produce arbitrary binary types, and browsers send narrow
 * `Accept` headers for navigations that would otherwise be refused.
 */
export const negotiateJson: RequestHandler = (req, _res, next) => {
  const accept = req.get('accept');
  if (accept) {
    const offered = mediaTypes(accept);
    if (offered.length > 0 && !offered.some((type) => JSON_TYPES.includes(type))) {
      return next(
        new AppError(
          406,
          'NOT_ACCEPTABLE',
          'This endpoint can only produce application/json.',
        ),
      );
    }
  }

  // A body-bearing method must declare a type this API understands. Uploads
  // are multipart and validate their own content type in the controller.
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const contentType = req.get('content-type');
    const declared = contentType?.split(';')[0]?.trim().toLowerCase();
    const hasBody = req.get('content-length') !== undefined || req.get('transfer-encoding') !== undefined;

    if (
      hasBody &&
      declared &&
      declared !== 'application/json' &&
      declared !== 'application/x-www-form-urlencoded' &&
      !declared.startsWith('multipart/form-data')
    ) {
      return next(
        new AppError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          `Content-Type "${declared}" is not supported. Use application/json.`,
        ),
      );
    }
  }

  return next();
};
