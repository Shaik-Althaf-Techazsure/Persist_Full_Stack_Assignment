import { z } from 'zod';
import { MAX_FILENAME_LENGTH } from '../../security/filename.js';

export const fileIdParamSchema = z.object({
  id: z.string().uuid('File id must be a UUID.'),
});

export const slugParamSchema = z.object({
  // Matches lib/ids.ts `newPublicSlug`: 22 base62 characters.
  slug: z.string().regex(/^[A-Za-z0-9]{22}$/, 'Malformed share link.'),
});

/**
 * Fields a client may request through `?fields=`.
 *
 * An explicit allowlist, because a projection parameter that echoes whatever
 * the caller names is a disclosure bug waiting to happen — `storageKey` and
 * `ownerId` exist on the row and must never be selectable.
 */
export const PROJECTABLE_FIELDS = [
  'id', 'name', 'extension', 'mimeType', 'sizeBytes', 'checksumSha256',
  'visibility', 'shareUrl', 'publicExpiresAt', 'downloadCount',
  'lastDownloadedAt', 'createdAt', 'updatedAt', 'links',
] as const;

export type ProjectableField = (typeof PROJECTABLE_FIELDS)[number];

const fieldsSchema = z
  .string()
  .transform((value) => value.split(',').map((f) => f.trim()).filter(Boolean))
  .pipe(
    z
      .array(z.enum(PROJECTABLE_FIELDS))
      .min(1)
      .max(PROJECTABLE_FIELDS.length),
  );

/** Upper bound on page size, so a client cannot ask for the whole table at once. */
export const MAX_PAGE_SIZE = 100;
export const DEFAULT_PAGE_SIZE = 25;

export const listFilesQuerySchema = z
  .object({
    // Both pagination styles are accepted: `page` reads naturally from a UI,
    // `offset` is what most REST tooling expects. `offset` wins when both are
    // supplied, since it is the more precise of the two.
    page: z.coerce.number().int().min(1).default(1),
    offset: z.coerce.number().int().min(0).optional(),
    limit: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
    search: z.string().trim().min(1).max(200).optional(),
    visibility: z.enum(['private', 'public']).optional(),
    sort: z.enum(['createdAt', 'name', 'size']).default('createdAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    fields: fieldsSchema.optional(),
  })
  .transform((query) => ({
    ...query,
    resolvedOffset: query.offset ?? (query.page - 1) * query.limit,
  }));

export type ListFilesQueryInput = z.infer<typeof listFilesQuerySchema>;

export const updateFileSchema = z
  .object({
    name: z.string().trim().min(1).max(MAX_FILENAME_LENGTH).optional(),
    visibility: z.enum(['private', 'public']).optional(),
    /** ISO-8601 timestamp, or null to clear. Only meaningful for public files. */
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: 'Provide at least one field to update.',
  })
  .refine(
    (value) => value.expiresAt == null || new Date(value.expiresAt).getTime() > Date.now(),
    { path: ['expiresAt'], message: 'Expiry must be in the future.' },
  );

/** Optional `visibility` field sent alongside the file in the multipart body. */
export const uploadFieldsSchema = z.object({
  visibility: z.enum(['private', 'public']).default('private'),
});
