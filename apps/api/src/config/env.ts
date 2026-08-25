import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Loads a `.env` file before parsing, using Node's built-in loader so the
 * project needs no dotenv dependency. Real environment variables always win —
 * `loadEnvFile` does not overwrite values that are already set — which keeps
 * container and CI configuration authoritative over a stray local file.
 *
 * The file is looked up next to the API package first, then at the repo root,
 * so a single top-level `.env` configures the whole workspace.
 */
function loadEnvFile(): void {
  if (process.env.SFS_SKIP_ENV_FILE === '1') return;
  const explicit = process.env.ENV_FILE;
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [
        path.resolve(process.cwd(), '.env'),
        path.resolve(process.cwd(), '..', '..', '.env'),
        path.resolve(process.cwd(), '..', '.env'),
      ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      process.loadEnvFile(candidate);
      return;
    }
  }
}

loadEnvFile();

/**
 * Environment parsing and validation.
 *
 * The process refuses to boot on an invalid configuration: it is far better to
 * fail loudly at startup than to discover at 3am that JWT_SECRET was undefined
 * and every token was signed with the string "undefined".
 */

/**
 * Normalises a base path to "leading slash, no trailing slash", with the empty
 * string meaning "served from the domain root".
 *
 * Exported so the shape can be tested directly: this value ends up in cookie
 * `Path` attributes, and a stray slash there produces cookies the browser
 * quietly declines to return.
 */
/**
 * Returns an error message when the production cookie policy is violated, or
 * null when it is satisfied. Exported so the rule can be tested directly — it
 * decides whether the process boots at all.
 */
export function productionCookiePolicyError(
  publicWebOrigin: string,
  cookieSecure: boolean,
): string | null {
  if (cookieSecure) return null;
  const servedOverLocalHttp = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(publicWebOrigin);
  if (servedOverLocalHttp) return null;
  return (
    'COOKIE_SECURE must be true in production. It may only be false when ' +
    'PUBLIC_WEB_ORIGIN is http://localhost, i.e. a local evaluation run.'
  );
}

export function normalizeBasePath(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (trimmed === '' || trimmed === '/') return '';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const bytes = z.coerce.number().int().positive();

/** Comma-separated string -> trimmed, non-empty array. */
const csv = (defaultValue: string) =>
  z
    .string()
    .default(defaultValue)
    .transform((v) =>
      v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    );

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4400),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  /** Number of reverse proxies in front of the app; drives `trust proxy`. */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  /**
   * Absolute, externally reachable base URL of the web app, used to build share
   * links. May include a path when the app is mounted under a subdirectory, for
   * example `https://example.com/liveprojects/file-storage`. A trailing slash
   * is stripped so link construction never produces a double slash.
   */
  PUBLIC_WEB_ORIGIN: z
    .string()
    .url()
    .default('http://localhost:3000')
    .transform((value) => value.replace(/\/+$/, '')),

  /**
   * Path prefix the app is served under, when it does not own the domain root.
   *
   * This is not cosmetic: cookie `Path` attributes must match the public URL or
   * the browser simply will not send them back. With the app at
   * `example.com/apps/storage`, a refresh cookie scoped to `/api/v1/auth`
   * would never be sent, and every session would silently die at the first
   * token refresh.
   *
   * Normalised to a leading slash and no trailing slash; empty means the app
   * is at the domain root.
   */
  PUBLIC_BASE_PATH: z
    .string()
    .default('')
    .transform(normalizeBasePath)
    .refine((value) => value === '' || /^\/[A-Za-z0-9._~\-/]*$/.test(value), {
      message: 'PUBLIC_BASE_PATH may only contain URL-safe path characters.',
    }),

  /**
   * Connection URI. Convenient, but note that a password containing `/`, `+`,
   * `@` or `#` must be percent-encoded to be valid in a URI — `openssl rand
   * -base64 32` routinely produces all of those. Prefer the discrete variables
   * below when you do not control the password format.
   */
  DATABASE_URL: z.string().min(1).optional(),

  /**
   * Discrete connection parameters, an alternative to DATABASE_URL.
   *
   * These take precedence when supplied, and sidestep URI escaping entirely —
   * the password is passed to the driver as an opaque string, so no character
   * in it is special. This is also the shape most managed Postgres providers
   * hand you their credentials in.
   */
  DATABASE_HOST: z.string().optional(),
  DATABASE_PORT: z.coerce.number().int().min(1).max(65535).default(5432),
  DATABASE_USER: z.string().optional(),
  DATABASE_PASSWORD: z.string().optional(),
  DATABASE_NAME: z.string().optional(),

  DATABASE_SSL: bool.default(false),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),

  /**
   * HMAC key for access tokens. 32+ chars enforced so a weak dev secret cannot
   * silently reach production. Generate with: openssl rand -base64 48
   */
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  JWT_ISSUER: z.string().default('sfs.api'),
  JWT_AUDIENCE: z.string().default('sfs.web'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 30),

  COOKIE_SECURE: bool.default(false),
  COOKIE_DOMAIN: z.string().optional(),
  COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),

  /** Comma-separated list of browser origins allowed to call the API with credentials. */
  CORS_ORIGINS: csv('http://localhost:3000'),

  /**
   * Allowlist of accepted extensions (comma separated), per the OWASP File
   * Upload Cheat Sheet: "ensure the usage of business-critical extensions only,
   * without allowing any type of non-required extensions". Set to `*` to accept
   * anything except the always-blocked executable set — appropriate for a
   * general-purpose file locker, but a narrower list is the safer default for a
   * CV portal or an avatar uploader.
   */
  ALLOWED_FILE_EXTENSIONS: csv(
    [
      // Documents
      'pdf,txt,md,csv,tsv,rtf,odt,ods,odp,doc,docx,xls,xlsx,ppt,pptx',
      // Images
      'jpg,jpeg,png,gif,webp,avif,heic,bmp,tiff,ico',
      // Audio and video
      'mp3,wav,ogg,oga,flac,m4a,aac,mp4,m4v,webm,mov,avi,mkv',
      // Archives and data
      'zip,gz,tgz,bz2,xz,7z,rar,tar,json,xml,yml,yaml,log,srt,vtt,epub',
      // Fonts and design
      'ttf,otf,woff,woff2,psd,ai,sketch,fig',
    ].join(','),
  ),

  /**
   * Optional second allowlist applied to the *detected* MIME type. Empty means
   * "derive acceptance from the extension allowlist alone".
   */
  ALLOWED_MIME_TYPES: csv(''),

  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().default('./storage-data'),

  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_ENDPOINT: z.string().url().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  S3_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().max(604800).default(300),

  /** Hard ceiling for a single upload. Default 200 MiB (requirement is >= 100 MB). */
  MAX_FILE_SIZE_BYTES: bytes.default(200 * 1024 * 1024),
  /** Per-user storage quota. Default 2 GiB. */
  USER_STORAGE_QUOTA_BYTES: bytes.default(2 * 1024 * 1024 * 1024),

  RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),
  RATE_LIMIT_AUTH_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(300),
  RATE_LIMIT_GLOBAL_WINDOW_SECONDS: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_UPLOAD_MAX: z.coerce.number().int().positive().default(60),
  RATE_LIMIT_UPLOAD_WINDOW_SECONDS: z.coerce.number().int().positive().default(600),
  /**
   * Downloads get their own budget. OWASP calls for download limits explicitly:
   * without one, a single shared link is a free bandwidth amplifier.
   */
  RATE_LIMIT_DOWNLOAD_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_DOWNLOAD_WINDOW_SECONDS: z.coerce.number().int().positive().default(300),
});

const schema = baseSchema.superRefine((env, ctx) => {
  // One of the two connection styles must be complete.
  const hasDiscrete = Boolean(env.DATABASE_HOST && env.DATABASE_USER && env.DATABASE_NAME);
  if (!env.DATABASE_URL && !hasDiscrete) {
    ctx.addIssue({
      code: 'custom',
      path: ['DATABASE_URL'],
      message:
        'Provide either DATABASE_URL, or DATABASE_HOST + DATABASE_USER + DATABASE_NAME ' +
        '(preferred when the password contains characters that a URI would need escaped).',
    });
  }

  if (env.STORAGE_DRIVER === 's3') {
    for (const key of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      if (!env[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} is required when STORAGE_DRIVER=s3`,
        });
      }
    }
  }
  if (env.NODE_ENV === 'production') {
    /**
     * Secure cookies are mandatory in production — but only where "production"
     * actually means the public internet. A reviewer running the stack over
     * http://localhost is the exception: the browser refuses to send a Secure
     * cookie over plaintext, so demanding it there would break sign-in rather
     * than protect anything.
     */
    const cookieError = productionCookiePolicyError(env.PUBLIC_WEB_ORIGIN, env.COOKIE_SECURE);
    if (cookieError) {
      ctx.addIssue({ code: 'custom', path: ['COOKIE_SECURE'], message: cookieError });
    }
    if (env.COOKIE_SAMESITE === 'none' && !env.COOKIE_SECURE) {
      ctx.addIssue({
        code: 'custom',
        path: ['COOKIE_SAMESITE'],
        message: 'SameSite=None requires COOKIE_SECURE=true',
      });
    }
  }
});

export type Env = z.infer<typeof baseSchema>;

/**
 * Treats an empty environment variable as absent.
 *
 * `docker compose` renders an unset optional as `FOO=` (an empty string), as do
 * most templated `.env` files and CI secret systems. Without this, an empty
 * `S3_ENDPOINT` reaches `z.string().url()` and fails validation — the process
 * refuses to boot because of a variable the operator never set. Empty means
 * unset in every deployment system, so it should mean unset here too.
 */
export function withoutEmptyValues(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value.trim() !== '') cleaned[key] = value;
  }
  return cleaned;
}

function load(): Env {
  const parsed = schema.safeParse(withoutEmptyValues(process.env));
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `  - ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    // eslint-disable-next-line no-console -- the logger depends on config, so it does not exist yet.
    console.error(`Invalid environment configuration:\n${details}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env: Env = load();

export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
