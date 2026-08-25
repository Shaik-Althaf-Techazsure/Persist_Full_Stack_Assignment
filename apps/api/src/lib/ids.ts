import { randomBytes, randomUUID } from 'node:crypto';

/** Crockford-ish base62 alphabet: URL safe, no separators, case sensitive. */
const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Cryptographically secure random base62 string.
 *
 * Uses rejection sampling so every character is uniformly distributed — a plain
 * `byte % 62` would bias the first four characters of the alphabet.
 */
export function randomBase62(length: number): string {
  if (length <= 0) throw new RangeError('length must be positive');
  const max = 256 - (256 % BASE62.length); // largest multiple of 62 below 256
  let out = '';
  while (out.length < length) {
    const buf = randomBytes((length - out.length) * 2);
    for (const byte of buf) {
      if (byte >= max) continue; // reject to keep the distribution uniform
      out += BASE62[byte % BASE62.length];
      if (out.length === length) break;
    }
  }
  return out;
}

/**
 * Public share slug. 22 base62 chars ≈ 131 bits of entropy, so share URLs are
 * unguessable even under sustained enumeration.
 */
export const newPublicSlug = (): string => randomBase62(22);

export const newUuid = (): string => randomUUID();

/** Opaque refresh token: 32 random bytes, base64url encoded. */
export const newOpaqueToken = (): string => randomBytes(32).toString('base64url');
