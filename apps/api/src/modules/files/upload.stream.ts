import { PassThrough, Readable, Transform, type TransformCallback } from 'node:stream';
import { createHash, type Hash } from 'node:crypto';

/**
 * Streaming primitives for uploads.
 *
 * The design rule for this module: an upload is never buffered in memory. A
 * 100 MB (or 10 GB) file flows request -> hash -> storage in fixed-size chunks,
 * so memory use is O(chunk) rather than O(file). The only bytes we ever hold
 * are the first few kilobytes needed for signature detection.
 */

export class FileTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`File exceeds the maximum allowed size of ${limitBytes} bytes.`);
    this.name = 'FileTooLargeError';
  }
}

/**
 * Counts bytes, computes a SHA-256 digest, and enforces a hard size limit as
 * data passes through. Failing inside the stream means the limit is enforced on
 * the *actual* byte count, not on a `Content-Length` header a client controls.
 */
export class MeasuredStream extends Transform {
  private readonly hash: Hash = createHash('sha256');
  private bytes = 0;

  constructor(private readonly limitBytes: number) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limitBytes) {
      callback(new FileTooLargeError(this.limitBytes));
      return;
    }
    this.hash.update(chunk);
    callback(null, chunk);
  }

  get byteLength(): number {
    return this.bytes;
  }

  /** Only valid once the stream has ended. */
  digest(): string {
    return this.hash.digest('hex');
  }
}

/**
 * Reads up to `size` bytes from the head of a stream for format detection, then
 * returns a stream that replays those bytes followed by the remainder.
 *
 * This is what lets us validate a file's true type *before* a single byte
 * reaches storage, without giving up streaming.
 *
 * The buffered head is replayed through a PassThrough rather than pushed back
 * with `unshift`: a file smaller than the detection window has already emitted
 * `end` by the time inspection finishes, and unshifting onto an ended stream
 * throws. Piping also preserves backpressure, so a fast client still cannot
 * outrun a slow storage backend.
 */
export async function peekHead(
  source: Readable,
  size: number,
): Promise<{ head: Buffer; stream: Readable }> {
  const chunks: Buffer[] = [];
  let collected = 0;
  let sourceEnded = false;

  await new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      source.off('readable', onReadable);
      source.off('end', onEnd);
      source.off('error', onError);
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    function onReadable(): void {
      let chunk: Buffer | null;
      while (collected < size && (chunk = source.read() as Buffer | null) !== null) {
        chunks.push(chunk);
        collected += chunk.length;
      }
      if (collected >= size) settle();
    }
    function onEnd(): void {
      sourceEnded = true;
      settle();
    }
    function onError(error: Error): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    }

    source.on('readable', onReadable);
    source.on('end', onEnd);
    source.on('error', onError);
    onReadable();
  });

  const buffered = Buffer.concat(chunks);
  const replay = new PassThrough();

  // A failure on the source must surface on the replay, otherwise the consumer
  // waits forever on a stream that will never produce another byte.
  source.on('error', (error: Error) => replay.destroy(error));

  if (buffered.length > 0) replay.write(buffered);
  if (sourceEnded) {
    replay.end();
  } else {
    source.pipe(replay);
  }

  return { head: buffered.subarray(0, size), stream: replay };
}

/**
 * Drains a stream without buffering it.
 *
 * Called when an upload is rejected mid-flight. HTTP/1.1 keep-alive requires
 * the request body to be fully consumed (or the socket destroyed) before the
 * connection can be reused; silently ignoring the remaining bytes leaves the
 * client writing into a stalled socket and turns a clean 4xx into a timeout.
 */
export function drain(stream: Readable): void {
  stream.on('error', () => undefined);
  stream.resume();
}
