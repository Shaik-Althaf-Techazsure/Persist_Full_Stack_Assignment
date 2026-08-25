import { randomUUID } from 'node:crypto';

/**
 * Storage keys are generated, never derived from user input.
 *
 * Layout: `u<ownerId>/<yyyy>/<mm>/<uuid>` — sharded by owner and month so that
 * a local-disk deployment never ends up with a single directory holding a
 * million entries, and so an operator can eyeball which tenant owns an object.
 * No part of the key comes from the uploaded filename, which is what makes path
 * traversal structurally impossible rather than merely filtered.
 */
export function buildStorageKey(ownerId: string, now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `u${ownerId}/${year}/${month}/${randomUUID()}`;
}

/** Defence in depth: reject anything that does not look like a key we minted. */
const KEY_PATTERN = /^u[0-9a-f-]{36}\/\d{4}\/\d{2}\/[0-9a-f-]{36}$/;

export function assertValidStorageKey(key: string): void {
  if (!KEY_PATTERN.test(key)) {
    throw new Error(`Refusing to use a malformed storage key: ${key}`);
  }
}
