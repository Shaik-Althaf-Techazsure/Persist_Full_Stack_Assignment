import { pino, type LoggerOptions } from 'pino';
import { env, isProduction, isTest } from '../config/env.js';

const redact: LoggerOptions['redact'] = {
  paths: [
    'req.headers.authorization',
    'req.headers.cookie',
    'res.headers["set-cookie"]',
    'password',
    '*.password',
    'refreshToken',
    '*.refreshToken',
    'accessToken',
    '*.accessToken',
  ],
  censor: '[redacted]',
};

export const logger = pino({
  level: isTest ? 'silent' : env.LOG_LEVEL,
  redact,
  base: { service: 'sfs-api' },
  formatters: { level: (label) => ({ level: label }) },
  ...(isProduction
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: { colorize: true, translateTime: 'HH:MM:ss.l', ignore: 'pid,hostname,service' },
        },
      }),
});

export type Logger = typeof logger;
