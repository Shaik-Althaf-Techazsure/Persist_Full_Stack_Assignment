import { describe, it, expect } from 'vitest';

/**
 * Environment handling.
 *
 * These exist because a configuration bug does not fail a request — it stops
 * the process from booting at all, which is the worst moment to discover one.
 */
describe('Environment configuration', () => {
  it('treats an empty variable as unset', async () => {
    // `docker compose` renders an unset optional as `FOO=`, and so do most
    // templated .env files. Before this was handled, an empty S3_ENDPOINT
    // reached `z.string().url()` and crash-looped the container on a variable
    // the operator never actually set.
    const { withoutEmptyValues } = await import('../src/config/env.js');

    const cleaned = withoutEmptyValues({
      S3_ENDPOINT: '',
      S3_BUCKET: '   ',
      PORT: '4400',
      EMPTY_UNDEFINED: undefined,
    });

    expect(cleaned.S3_ENDPOINT).toBeUndefined();
    expect(cleaned.S3_BUCKET).toBeUndefined();
    expect(cleaned.EMPTY_UNDEFINED).toBeUndefined();
    expect(cleaned.PORT).toBe('4400');
  });

  it('normalises PUBLIC_BASE_PATH for a subdirectory deployment', async () => {
    // The base path ends up in cookie `Path` attributes, so its shape has to
    // be exact: a missing leading slash or a stray trailing one produces
    // cookies the browser silently declines to send back, and the session dies
    // at the first token refresh with no visible error.
    const { normalizeBasePath } = await import('../src/config/env.js');

    expect(normalizeBasePath('/liveprojects/app')).toBe('/liveprojects/app');
    expect(normalizeBasePath('liveprojects/app')).toBe('/liveprojects/app');
    expect(normalizeBasePath('/liveprojects/app/')).toBe('/liveprojects/app');
    expect(normalizeBasePath('/liveprojects/app///')).toBe('/liveprojects/app');
    // Root deployments must yield an empty string, not '/', so that
    // `${base}/api/v1/auth` never becomes '//api/v1/auth'.
    expect(normalizeBasePath('')).toBe('');
    expect(normalizeBasePath('/')).toBe('');
    expect(normalizeBasePath('   ')).toBe('');
  });

  it('preserves values that are meaningfully falsy', async () => {
    // "0" and "false" are real values, not absences.
    const { withoutEmptyValues } = await import('../src/config/env.js');
    const cleaned = withoutEmptyValues({ TRUST_PROXY_HOPS: '0', COOKIE_SECURE: 'false' });

    expect(cleaned.TRUST_PROXY_HOPS).toBe('0');
    expect(cleaned.COOKIE_SECURE).toBe('false');
  });
});

describe('Production cookie policy', () => {
  it('demands secure cookies for a public origin', async () => {
    const { productionCookiePolicyError } = await import('../src/config/env.js');
    expect(productionCookiePolicyError('https://files.example.com', false)).not.toBeNull();
    expect(productionCookiePolicyError('https://files.example.com', true)).toBeNull();
  });

  it('permits insecure cookies only for a local evaluation run', async () => {
    // A browser will not return a Secure cookie over plaintext, so requiring
    // one on http://localhost would break sign-in instead of protecting it.
    const { productionCookiePolicyError } = await import('../src/config/env.js');
    expect(productionCookiePolicyError('http://localhost:3000', false)).toBeNull();
    expect(productionCookiePolicyError('http://127.0.0.1:3000', false)).toBeNull();
    // Not a free pass for anything that merely mentions localhost.
    expect(productionCookiePolicyError('http://localhost.evil.com', false)).not.toBeNull();
  });
});
