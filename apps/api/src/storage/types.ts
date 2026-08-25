import type { Readable } from 'node:stream';

/**
 * Storage abstraction.
 *
 * The rest of the application never learns whether bytes live on a local disk
 * or in an S3 bucket. Swapping drivers is a config change (`STORAGE_DRIVER`),
 * not a code change, and new drivers (GCS, Azure Blob, ...) only need to
 * implement this interface.
 */

export interface ByteRange {
  /** Inclusive first byte. */
  start: number;
  /** Inclusive last byte. */
  end: number;
}

export interface PutObjectInput {
  key: string;
  body: Readable;
  contentType: string;
  /** Known length when available; lets drivers pick a cheaper upload path. */
  contentLength?: number;
  /** Original filename, stored as object metadata where the driver supports it. */
  filename?: string;
  signal?: AbortSignal;
}

export interface PutObjectResult {
  key: string;
  /** Bytes actually written, as counted by the driver. */
  size: number;
  etag?: string;
}

export interface ObjectStat {
  size: number;
  contentType?: string;
  lastModified?: Date;
}

export interface GetObjectResult {
  stream: Readable;
  /** Length of the returned body (the range length for partial responses). */
  contentLength: number;
  /** Present only for a satisfied range request. */
  contentRange?: string;
  /** Total object size, regardless of range. */
  totalSize: number;
}

export interface SignedUrlOptions {
  filename: string;
  contentType: string;
  expiresInSeconds: number;
  disposition?: 'attachment' | 'inline';
}

export interface StorageDriver {
  readonly name: 'local' | 's3';
  /** True when downloads can be offloaded via `getSignedDownloadUrl`. */
  readonly supportsSignedUrls: boolean;

  put(input: PutObjectInput): Promise<PutObjectResult>;
  get(key: string, range?: ByteRange): Promise<GetObjectResult>;
  stat(key: string): Promise<ObjectStat | null>;
  delete(key: string): Promise<void>;
  getSignedDownloadUrl?(key: string, options: SignedUrlOptions): Promise<string>;
  /** Cheap connectivity probe for the readiness endpoint. */
  healthCheck(): Promise<void>;
}

export class ObjectNotFoundError extends Error {
  constructor(key: string) {
    super(`Storage object not found: ${key}`);
    this.name = 'ObjectNotFoundError';
  }
}
