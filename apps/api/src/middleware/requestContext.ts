import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

/**
 * Assigns a correlation id to every request.
 *
 * An inbound `X-Request-Id` is honoured only when it is short and alphanumeric,
 * so a client cannot inject newlines into logs or unbounded strings into memory.
 */
const SAFE_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * W3C Trace Context: `version-traceid-spanid-flags`, all lower-case hex.
 * Validated strictly, because an echoed header is an injection surface and a
 * malformed value would corrupt a downstream tracing backend.
 */
const TRACEPARENT = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;

export const requestContext: RequestHandler = (req, res, next) => {
  const inbound = req.get('x-request-id');
  req.id = inbound && SAFE_REQUEST_ID.test(inbound) ? inbound : randomUUID();
  res.setHeader('X-Request-Id', req.id);

  // Propagate distributed-tracing context so a request can be correlated
  // across the web tier, this API, and anything downstream.
  const traceparent = req.get('traceparent');
  if (traceparent && TRACEPARENT.test(traceparent)) {
    req.traceparent = traceparent;
    res.setHeader('traceparent', traceparent);
  }

  next();
};
