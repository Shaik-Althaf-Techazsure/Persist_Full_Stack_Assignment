import type { NextConfig } from 'next';

/**
 * The browser never talks to the API directly: every /api/v1 request is
 * rewritten to the API server by Next.js.
 *
 * That keeps the session cookies first-party (no cross-origin CORS dance, and
 * SameSite=Lax actually protects something), removes the need to ship an API
 * origin to the client, and means the API can be deployed on a private network
 * with only the web tier exposed.
 */
/**
 * Where /api/v1 requests are forwarded.
 *
 * Read at BUILD time, not at runtime: Next.js resolves `rewrites()` while
 * building and freezes the destinations into the routes manifest, so setting
 * API_ORIGIN as a container environment variable has no effect. It must be
 * supplied as a Docker build argument — see apps/web/Dockerfile.
 */
const API_ORIGIN = process.env.API_ORIGIN ?? 'http://localhost:4400';

/**
 * Path prefix when the app is not served from the domain root, e.g.
 * `/liveprojects/file-storage`. Baked in at build time, because Next.js
 * rewrites every route, asset URL and `next/link` href against it — it cannot
 * be changed at runtime.
 *
 * Must match PUBLIC_BASE_PATH on the API, which uses it to scope cookies.
 */
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

/**
 * Must be at least MAX_FILE_SIZE_BYTES: Next.js caps proxied request bodies at
 * 10 MB by default and silently truncates anything larger, which resets the
 * upstream connection mid-upload. Kept slightly above the API's own limit so
 * the API — not the proxy — is what rejects an oversized file, with a proper
 * 413 instead of an opaque socket hang-up.
 */
const MAX_UPLOAD_BYTES = Number(process.env.MAX_FILE_SIZE_BYTES ?? 200 * 1024 * 1024);
const PROXY_BODY_LIMIT = Math.ceil(MAX_UPLOAD_BYTES * 1.05);

const nextConfig: NextConfig = {
  reactStrictMode: true,

  // An empty basePath must be omitted entirely; Next.js rejects ''.
  ...(BASE_PATH ? { basePath: BASE_PATH } : {}),

  poweredByHeader: false,

  /**
   * Emits a self-contained server bundle in `.next/standalone`, with only the
   * dependencies actually reachable from the app. The runtime image then needs
   * no `node_modules` at all, which takes the deployed image from ~450 MB to
   * ~180 MB — worth having on a modest VPS.
   */
  output: 'standalone',

  experimental: {
    proxyClientMaxBodySize: PROXY_BODY_LIMIT,
  },

  /**
   * Development fallback only.
   *
   * In production nginx routes /api/* straight to the API (see
   * deploy/nginx/app.conf), which keeps Next.js out of the upload path
   * entirely — a 200 MB upload should not be proxied twice. Cookies stay
   * first-party either way, because both routes are served from one domain.
   *
   * The rewrite is kept so `npm run dev` works with a single command, and so a
   * deployment without nginx still functions.
   */
  async rewrites() {
    // `source` is matched *after* basePath is stripped, so it stays unprefixed.
    return [{ source: '/api/v1/:path*', destination: `${API_ORIGIN}/api/v1/:path*` }];
  },

  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
          },
        ],
      },
    ];
  },
};

export default nextConfig;
