import { env } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { LocalStorageDriver } from './local.js';
import { S3StorageDriver } from './s3.js';
import type { StorageDriver } from './types.js';

let instance: StorageDriver | null = null;

/** Lazily constructs the configured driver; one instance per process. */
export function getStorage(): StorageDriver {
  if (instance) return instance;

  if (env.STORAGE_DRIVER === 's3') {
    instance = new S3StorageDriver({
      bucket: env.S3_BUCKET!,
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
    logger.info({ driver: 's3', bucket: env.S3_BUCKET }, 'Storage driver initialised');
  } else {
    instance = new LocalStorageDriver(env.STORAGE_LOCAL_DIR);
    logger.info({ driver: 'local', dir: env.STORAGE_LOCAL_DIR }, 'Storage driver initialised');
  }

  return instance;
}

export * from './types.js';
export { buildStorageKey } from './keys.js';
