import type { Logger } from 'pino';

declare global {
  namespace Express {
    interface Request {
      /** Correlation id echoed in responses and attached to every log line. */
      id: string;
      /** Populated by the `authenticate` middleware. */
      user?: { id: string; email: string; tokenVersion: number };
      /** W3C Trace Context header, when the caller supplied a valid one. */
      traceparent?: string;
      /** Output of a `query` schema — Express 5 makes `req.query` read-only. */
      validatedQuery?: unknown;
      log: Logger;
    }
  }
}

export {};
