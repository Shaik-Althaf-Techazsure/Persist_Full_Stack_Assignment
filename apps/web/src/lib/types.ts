export interface StoredFile {
  id: string;
  name: string;
  extension: string | null;
  mimeType: string;
  sizeBytes: number;
  checksumSha256: string;
  visibility: 'private' | 'public';
  shareUrl: string | null;
  publicExpiresAt: string | null;
  downloadCount: number;
  lastDownloadedAt: string | null;
  createdAt: string;
  updatedAt: string;
  links: HypermediaLinks;
}

/** A hypermedia control returned by the API: where to go, and how. */
export interface Link {
  href: string;
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
}

export interface HypermediaLinks {
  self: Link;
  download: Link;
  update: Link;
  delete: Link;
  share?: Link;
  'rotate-share'?: Link;
}

/** Server-published upload policy, so the client never duplicates it. */
export interface UploadConstraints {
  maxFileSizeBytes: number;
  userQuotaBytes: number;
  allowedExtensions: string[];
  multipartFieldName: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  storage: { usedBytes: number; quotaBytes: number };
}

export interface Pagination {
  page: number;
  limit: number;
  offset: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export interface PublicFile {
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  expiresAt: string | null;
  links: { download: Link };
}

export interface ListFilesParams {
  page?: number;
  offset?: number;
  limit?: number;
  search?: string;
  visibility?: 'private' | 'public';
  sort?: 'createdAt' | 'name' | 'size';
  order?: 'asc' | 'desc';
  /** Comma-separated projection, e.g. "id,name". */
  fields?: string;
}
