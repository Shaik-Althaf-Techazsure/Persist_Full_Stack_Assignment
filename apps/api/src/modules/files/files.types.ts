export type FileVisibility = 'private' | 'public';
export type FileStatus = 'uploading' | 'ready' | 'failed';

export interface FileRecord {
  id: string;
  ownerId: string;
  storageDriver: string;
  storageKey: string;
  originalName: string;
  extension: string | null;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  visibility: FileVisibility;
  publicSlug: string | null;
  publicExpiresAt: Date | null;
  status: FileStatus;
  downloadCount: number;
  lastDownloadedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Owner-facing representation. */
export interface FileDto {
  id: string;
  name: string;
  extension: string | null;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  visibility: FileVisibility;
  shareUrl: string | null;
  publicExpiresAt: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  createdAt: string;
  updatedAt: string;
  links: HypermediaLinks;
}

/** A hypermedia control: where to go, and how. */
export interface Link {
  href: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
}

export interface HypermediaLinks {
  self: Link;
  download: Link;
  update: Link;
  delete: Link;
  /** Present only while the file is shared. */
  share?: Link;
  'rotate-share'?: Link;
}

/** Anonymous-visitor representation: no owner, no counters, no internals. */
export interface PublicFileDto {
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  links: { download: Link };
}

export interface ListFilesQuery {
  limit: number;
  cursor?: string;
  search?: string;
  visibility?: FileVisibility;
  sort: 'createdAt' | 'name' | 'size';
  order: 'asc' | 'desc';
}
