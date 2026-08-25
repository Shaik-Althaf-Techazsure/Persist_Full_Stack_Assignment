import { hash as argon2Hash, verify as argon2Verify, Algorithm } from '@node-rs/argon2';
import { isTest } from '../config/env.js';

/**
 * Password hashing with Argon2id — the OWASP-recommended default.
 *
 * Parameters follow the OWASP Password Storage Cheat Sheet's "m=19456 (19 MiB),
 * t=2, p=1" baseline. Tests use the minimum permitted cost so the suite is not
 * dominated by KDF time; production values are never reduced.
 */
const OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: isTest ? 8192 : 19_456,
  timeCost: isTest ? 1 : 2,
  parallelism: 1,
} as const;

/**
 * Argon2 has no practical input length limit, but an unbounded password is a
 * cheap denial-of-service vector: hashing a 10 MB "password" burns CPU.
 */
export const MAX_PASSWORD_BYTES = 1024;

export async function hashPassword(password: string): Promise<string> {
  return argon2Hash(password, OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2Verify(hash, password);
  } catch {
    // Malformed or truncated hash in the database — treat as a failed login
    // rather than a 500, but never as a success.
    return false;
  }
}

/**
 * A pre-computed hash of a random password, used to equalise the cost of a
 * login attempt for a non-existent account. Without this, response timing
 * reveals which email addresses are registered.
 */
let dummyHashPromise: Promise<string> | null = null;
export function dummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('sfs-timing-equalizer-' + Math.random().toString(36));
  return dummyHashPromise;
}
