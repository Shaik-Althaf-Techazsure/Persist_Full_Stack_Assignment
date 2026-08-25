import type { Readable } from 'node:stream';
import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { assertValidStorageKey } from './keys.js';
import { contentDisposition } from '../lib/http.js';
import {
  ObjectNotFoundError,
  type ByteRange,
  type GetObjectResult,
  type ObjectStat,
  type PutObjectInput,
  type PutObjectResult,
  type SignedUrlOptions,
  type StorageDriver,
} from './types.js';

export interface S3DriverConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
  forcePathStyle: boolean;
}

/** 8 MiB parts: 10 000-part ceiling still allows objects up to ~78 GiB. */
const PART_SIZE_BYTES = 8 * 1024 * 1024;
/** Parts uploaded concurrently per request — bounded so N uploads cannot swamp the box. */
const UPLOAD_CONCURRENCY = 4;

/**
 * S3 (and any S3-compatible service: MinIO, R2, Spaces) driver.
 *
 * Uploads go through `@aws-sdk/lib-storage`, which transparently switches to
 * multipart above the part size and streams from a Readable — so a 100 MB+ file
 * is never buffered whole. Downloads are handed off to a short-lived presigned
 * URL so bytes flow client-to-S3 and never occupy an API process.
 */
export class S3StorageDriver implements StorageDriver {
  readonly name = 's3' as const;
  readonly supportsSignedUrls = true;

  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3DriverConfig) {
    this.bucket = config.bucket;
    const clientConfig: S3ClientConfig = {
      region: config.region,
      forcePathStyle: config.forcePathStyle,
    };
    if (config.endpoint) clientConfig.endpoint = config.endpoint;
    if (config.accessKeyId && config.secretAccessKey) {
      clientConfig.credentials = {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      };
    }
    // Without explicit credentials the SDK falls back to the default provider
    // chain (IAM role / instance profile), which is the preferred production setup.
    this.client = new S3Client(clientConfig);
  }

  async put(input: PutObjectInput): Promise<PutObjectResult> {
    assertValidStorageKey(input.key);

    let written = 0;
    input.body.on('data', (chunk: Buffer) => {
      written += chunk.length;
    });

    const upload = new Upload({
      client: this.client,
      params: {
        Bucket: this.bucket,
        Key: input.key,
        Body: input.body,
        ContentType: input.contentType,
        // Objects are private; every read goes through our authorization checks
        // or a presigned URL we mint.
        ACL: undefined,
        ServerSideEncryption: 'AES256',
        Metadata: input.filename ? { 'original-filename': encodeURIComponent(input.filename) } : undefined,
      },
      queueSize: UPLOAD_CONCURRENCY,
      partSize: PART_SIZE_BYTES,
      leavePartsOnError: false, // abort the multipart upload so parts are not billed forever
    });

    if (input.signal) {
      input.signal.addEventListener('abort', () => void upload.abort().catch(() => undefined), {
        once: true,
      });
    }

    const result = await upload.done();
    return { key: input.key, size: written, etag: result.ETag };
  }

  async get(key: string, range?: ByteRange): Promise<GetObjectResult> {
    assertValidStorageKey(key);
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Range: range ? `bytes=${range.start}-${range.end}` : undefined,
        }),
      );
      const contentLength = response.ContentLength ?? 0;
      const totalSize = parseTotalSize(response.ContentRange) ?? contentLength;
      return {
        stream: response.Body as Readable,
        contentLength,
        contentRange: response.ContentRange,
        totalSize,
      };
    } catch (error) {
      if (isNotFound(error)) throw new ObjectNotFoundError(key);
      throw error;
    }
  }

  async stat(key: string): Promise<ObjectStat | null> {
    assertValidStorageKey(key);
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        size: response.ContentLength ?? 0,
        contentType: response.ContentType,
        lastModified: response.LastModified,
      };
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertValidStorageKey(key);
    // S3 DELETE is idempotent and succeeds for missing keys.
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async getSignedDownloadUrl(key: string, options: SignedUrlOptions): Promise<string> {
    assertValidStorageKey(key);
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      // Force the browser to download with the original name and never to
      // render the bytes inline in the bucket's origin.
      ResponseContentDisposition: contentDisposition(options.filename, options.disposition ?? 'attachment'),
      ResponseContentType: options.contentType,
    });
    return getSignedUrl(this.client, command, { expiresIn: options.expiresInSeconds });
  }

  async healthCheck(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }
}

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  const status = (error as { $metadata?: { httpStatusCode?: number } } | null)?.$metadata
    ?.httpStatusCode;
  return name === 'NoSuchKey' || name === 'NotFound' || status === 404;
}

/** `bytes 0-1023/4096` → 4096 */
function parseTotalSize(contentRange: string | undefined): number | null {
  if (!contentRange) return null;
  const total = contentRange.split('/')[1];
  const parsed = Number.parseInt(total ?? '', 10);
  return Number.isFinite(parsed) ? parsed : null;
}
