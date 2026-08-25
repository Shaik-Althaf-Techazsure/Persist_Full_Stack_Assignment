import type {
  ListFilesParams,
  Pagination,
  PublicFile,
  StoredFile,
  UploadConstraints,
  User,
} from './types';

/**
 * API client.
 *
 * Requests go to the same origin and are rewritten to the API by Next.js (see
 * next.config.ts), so the session travels in httpOnly cookies that JavaScript
 * cannot read — and therefore cannot leak through an XSS bug.
 */

/**
 * Next.js `basePath` rewrites `next/link` hrefs and asset URLs, but it does not
 * touch `fetch()` calls or raw `<a href>` values — those are plain strings the
 * framework never sees. The prefix therefore has to be applied by hand here,
 * or every API call would 404 when the app is mounted under a subdirectory.
 */
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');

const BASE = `${BASE_PATH}/api/v1`;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Field-level messages from a validation failure, keyed by field path. */
  get fieldErrors(): Record<string, string> {
    if (!Array.isArray(this.details)) return {};
    const result: Record<string, string> = {};
    for (const issue of this.details as Array<{ path?: string; message?: string }>) {
      if (issue.path && issue.message && !result[issue.path]) result[issue.path] = issue.message;
    }
    return result;
  }
}

/**
 * Refreshes the session at most once for concurrent 401s.
 *
 * Without this, a dashboard that fires several requests on mount would send as
 * many refresh calls, and token rotation would treat the losers as replays and
 * revoke the whole session.
 */
let refreshInFlight: Promise<boolean> | null = null;

async function refreshSession(): Promise<boolean> {
  refreshInFlight ??= (async () => {
    try {
      const response = await fetch(`${BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'same-origin',
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      // Release the lock on the next tick so simultaneous callers share this result.
      setTimeout(() => {
        refreshInFlight = null;
      }, 0);
    }
  })();
  return refreshInFlight;
}

async function toError(response: Response): Promise<ApiError> {
  let code = 'UNKNOWN';
  let message = `Request failed with status ${response.status}`;
  let details: unknown;
  let requestId: string | undefined;

  try {
    const body = (await response.json()) as {
      error?: { code?: string; message?: string; details?: unknown; requestId?: string };
    };
    if (body.error) {
      code = body.error.code ?? code;
      message = body.error.message ?? message;
      details = body.error.details;
      requestId = body.error.requestId;
    }
  } catch {
    // Non-JSON error body (a proxy error page, for example) — keep the default.
  }

  return new ApiError(response.status, code, message, details, requestId);
}

interface RequestOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  /** Internal: prevents an infinite refresh loop. */
  retryOnUnauthorized?: boolean;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, retryOnUnauthorized = true, headers, ...rest } = options;

  const response = await fetch(`${BASE}${path}`, {
    ...rest,
    credentials: 'same-origin',
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  // A 401 usually just means the 15-minute access token expired; refresh once
  // and replay the request so the user never sees it.
  if (response.status === 401 && retryOnUnauthorized && !path.startsWith('/auth/')) {
    if (await refreshSession()) {
      return request<T>(path, { ...options, retryOnUnauthorized: false });
    }
  }

  if (!response.ok) throw await toError(response);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export const auth = {
  register: (input: { email: string; password: string; displayName: string }) =>
    request<{ data: { user: User } }>('/auth/register', { method: 'POST', body: input }).then(
      (r) => r.data.user,
    ),

  login: (input: { email: string; password: string }) =>
    request<{ data: { user: User } }>('/auth/login', { method: 'POST', body: input }).then(
      (r) => r.data.user,
    ),

  logout: () => request<void>('/auth/logout', { method: 'POST' }),

  me: () => request<{ data: User }>('/auth/me').then((r) => r.data),

  updateProfile: (input: { displayName: string }) =>
    request<{ data: User }>('/auth/me', { method: 'PATCH', body: input }).then((r) => r.data),

  changePassword: (input: { currentPassword: string; newPassword: string }) =>
    request<{ data: { user: User } }>('/auth/change-password', {
      method: 'POST',
      body: input,
    }).then((r) => r.data.user),
};

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export const files = {
  list: (params: ListFilesParams = {}) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== '') query.set(key, String(value));
    }
    const suffix = query.toString();
    return request<{ data: StoredFile[]; pagination: Pagination }>(
      `/files${suffix ? `?${suffix}` : ''}`,
    );
  },

  get: (id: string) => request<{ data: StoredFile }>(`/files/${id}`).then((r) => r.data),

  update: (id: string, input: { name?: string; visibility?: 'private' | 'public'; expiresAt?: string | null }) =>
    request<{ data: StoredFile }>(`/files/${id}`, { method: 'PATCH', body: input }).then(
      (r) => r.data,
    ),

  rotateShareLink: (id: string) =>
    request<{ data: StoredFile }>(`/files/${id}/share/rotate`, { method: 'POST' }).then(
      (r) => r.data,
    ),

  remove: (id: string) => request<void>(`/files/${id}`, { method: 'DELETE' }),

  downloadUrl: (id: string) => `${BASE}/files/${id}/download`,
};

/**
 * Upload policy published by the API. Fetched rather than hard-coded, so the
 * client's pre-checks can never contradict what the server will actually accept.
 */
export const constraints = {
  get: () =>
    request<{ data: UploadConstraints }>('/uploads/constraints').then((r) => r.data),
};

export const publicFiles = {
  get: (slug: string) =>
    request<{ data: PublicFile }>(`/public/files/${slug}`).then((r) => r.data),
  downloadUrl: (slug: string) => `${BASE}/public/files/${slug}/download`,
};

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

export interface UploadHandle {
  promise: Promise<StoredFile>;
  abort: () => void;
}

/**
 * Uploads a file with progress reporting.
 *
 * `XMLHttpRequest` rather than `fetch`, because upload progress events are the
 * one thing fetch still cannot do in browsers (request streaming is not yet
 * broadly supported). The body is a FormData stream, so a 100 MB file is not
 * copied into memory by the client either.
 */
export function uploadFile(
  file: File,
  options: {
    visibility?: 'private' | 'public';
    onProgress?: (loaded: number, total: number) => void;
  } = {},
): UploadHandle {
  const xhr = new XMLHttpRequest();

  const promise = new Promise<StoredFile>((resolve, reject) => {
    const form = new FormData();
    // Field order matters: the server reads `visibility` before the file part.
    form.append('visibility', options.visibility ?? 'private');
    form.append('file', file, file.name);

    xhr.open('POST', `${BASE}/files`);
    xhr.withCredentials = true;

    xhr.upload.addEventListener('progress', (event) => {
      if (event.lengthComputable) options.onProgress?.(event.loaded, event.total);
    });

    xhr.addEventListener('load', () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(xhr.responseText) as unknown;
      } catch {
        reject(new ApiError(xhr.status, 'UNKNOWN', 'The server returned an unreadable response.'));
        return;
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        resolve((parsed as { data: StoredFile }).data);
        return;
      }

      const error = (parsed as { error?: { code?: string; message?: string; details?: unknown } })
        .error;
      reject(
        new ApiError(
          xhr.status,
          error?.code ?? 'UNKNOWN',
          error?.message ?? 'The upload failed.',
          error?.details,
        ),
      );
    });

    xhr.addEventListener('error', () =>
      reject(new ApiError(0, 'NETWORK_ERROR', 'Network error — check your connection.')),
    );
    xhr.addEventListener('abort', () =>
      reject(new ApiError(0, 'ABORTED', 'Upload cancelled.')),
    );
    xhr.addEventListener('timeout', () =>
      reject(new ApiError(0, 'TIMEOUT', 'The upload timed out.')),
    );

    xhr.send(form);
  });

  return { promise, abort: () => xhr.abort() };
}
