import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, rename, stat, access, writeFile, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { assertValidStorageKey } from './keys.js';
import {
  ObjectNotFoundError,
  type ByteRange,
  type GetObjectResult,
  type ObjectStat,
  type PutObjectInput,
  type PutObjectResult,
  type StorageDriver,
} from './types.js';

/**
 * Local filesystem driver.
 *
 * Intended for development, self-hosted single-node deployments, and the test
 * suite. Writes stream straight to disk, so a 100 MB upload never materialises
 * in memory. Writes go to a temporary sibling and are renamed into place, so a
 * crashed or aborted upload cannot leave a half-written object that later reads
 * would happily serve.
 */
export class LocalStorageDriver implements StorageDriver {
  readonly name = 'local' as const;
  readonly supportsSignedUrls = false;

  private readonly root: string;

  constructor(rootDir: string) {
    this.root = path.resolve(rootDir);
  }

  private resolve(key: string): string {
    assertValidStorageKey(key);
    const full = path.resolve(this.root, key);
    // Belt and braces: even with a validated key, never escape the root.
    if (full !== this.root && !full.startsWith(this.root + path.sep)) {
      throw new Error('Resolved storage path escapes the storage root');
    }
    return full;
  }

  async put(input: PutObjectInput): Promise<PutObjectResult> {
    const target = this.resolve(input.key);
    const temp = `${target}.${process.pid}.part`;
    // Owner-only directories: OWASP's least-privilege guidance for the
    // upload directory, so another local account cannot enumerate or read it.
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });

    let written = 0;
    try {
      input.body.on('data', (chunk: Buffer) => {
        written += chunk.length;
      });
      await pipeline(input.body, createWriteStream(temp, { mode: 0o600 }), {
        signal: input.signal,
      });
      // Atomic within the same filesystem: readers see either nothing or a
      // complete object, never a partial one.
      await rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => undefined);
      throw error;
    }

    return { key: input.key, size: written };
  }

  async get(key: string, range?: ByteRange): Promise<GetObjectResult> {
    const target = this.resolve(key);
    const info = await stat(target).catch(() => null);
    if (!info || !info.isFile()) throw new ObjectNotFoundError(key);

    if (range) {
      const stream = createReadStream(target, { start: range.start, end: range.end });
      return {
        stream,
        contentLength: range.end - range.start + 1,
        contentRange: `bytes ${range.start}-${range.end}/${info.size}`,
        totalSize: info.size,
      };
    }

    return {
      stream: createReadStream(target),
      contentLength: info.size,
      totalSize: info.size,
    };
  }

  async stat(key: string): Promise<ObjectStat | null> {
    const info = await stat(this.resolve(key)).catch(() => null);
    if (!info || !info.isFile()) return null;
    return { size: info.size, lastModified: info.mtime };
  }

  async delete(key: string): Promise<void> {
    // `force` makes deletion idempotent: deleting an already-gone object is a
    // success, which is what the GC sweeper needs.
    await rm(this.resolve(key), { force: true });
  }

  async healthCheck(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await access(this.root);
    // Prove the volume is writable, not merely present — a full or read-only
    // disk is exactly the failure a readiness probe must catch.
    const probe = path.join(this.root, '.healthcheck');
    await writeFile(probe, String(Date.now()), { mode: 0o600 });
    await unlink(probe).catch(() => undefined);
  }
}
