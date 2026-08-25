import { env } from '../config/env.js';
import { acceptedExtensions } from '../security/contentType.js';

/**
 * OpenAPI 3.1 description of the public API.
 *
 * Defined in TypeScript rather than a static file so limits that come from
 * configuration (max upload size, quota) are always accurate for the running
 * instance, and so the document ships with the compiled build automatically.
 */
export function buildOpenApiDocument() {
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
  });

  return {
    openapi: '3.1.0',
    info: {
      title: 'Secure File Storage API',
      version: '1.0.0',
      description:
        'Authenticated file storage with per-file public/private access control. ' +
        'Files are private by default; making one public mints an unguessable share slug.',
      license: { name: 'MIT' },
    },
    servers: [{ url: '/api/v1', description: 'Version 1' }],
    externalDocs: {
      description: 'Security model and engineering notes',
      url: 'https://github.com/',
    },
    tags: [
      { name: 'Auth', description: 'Registration, sessions and profile' },
      { name: 'Files', description: 'Owner-scoped file management' },
      { name: 'Public', description: 'Unauthenticated share-link access' },
      { name: 'Health', description: 'Liveness and readiness probes' },
    ],

    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'sfs_access_token',
          description:
            'httpOnly session cookie set by /auth/login and /auth/register. Used by the web client.',
        },
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description:
            'Access token returned in the login response body. Used by non-browser clients; exempt from the CSRF origin check.',
        },
      },

      parameters: {
        IfNoneMatch: {
          name: 'If-None-Match',
          in: 'header',
          schema: { type: 'string' },
          description:
            'Conditional read. When the supplied validator still matches, the server answers 304 with no body.',
        },
        IfMatch: {
          name: 'If-Match',
          in: 'header',
          schema: { type: 'string' },
          description:
            'Optimistic concurrency. When supplied and stale, the write is refused with 412 instead of ' +
            'overwriting a change made since the client last read the resource.',
        },
      },

      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message', 'requestId'],
              properties: {
                code: {
                  type: 'string',
                  description: 'Stable machine-readable identifier.',
                  enum: [
                    'VALIDATION_ERROR', 'UNAUTHENTICATED', 'INVALID_CREDENTIALS', 'FORBIDDEN',
                    'NOT_FOUND', 'CONFLICT', 'EMAIL_TAKEN', 'PAYLOAD_TOO_LARGE',
                    'UNSUPPORTED_MEDIA_TYPE', 'FILE_TYPE_REJECTED', 'QUOTA_EXCEEDED',
                    'RANGE_NOT_SATISFIABLE', 'PRECONDITION_FAILED', 'NOT_ACCEPTABLE',
                    'RATE_LIMITED', 'CSRF_REJECTED', 'BAD_REQUEST', 'STORAGE_ERROR',
                    'INTERNAL_ERROR',
                  ],
                },
                message: { type: 'string' },
                details: { description: 'Field-level issues for validation failures.' },
                requestId: { type: 'string', description: 'Correlates with server logs.' },
              },
            },
          },
        },

        User: {
          type: 'object',
          required: ['id', 'email', 'displayName', 'createdAt', 'storage'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            email: { type: 'string', format: 'email' },
            displayName: { type: 'string' },
            createdAt: { type: 'string', format: 'date-time' },
            storage: {
              type: 'object',
              required: ['usedBytes', 'quotaBytes'],
              properties: {
                usedBytes: { type: 'integer', format: 'int64' },
                quotaBytes: { type: 'integer', format: 'int64' },
              },
            },
          },
        },

        Session: {
          type: 'object',
          properties: {
            user: { $ref: '#/components/schemas/User' },
            accessToken: { type: 'string' },
            tokenType: { type: 'string', const: 'Bearer' },
            expiresIn: { type: 'integer', description: 'Access token lifetime in seconds.' },
          },
        },

        File: {
          type: 'object',
          required: ['id', 'name', 'mimeType', 'sizeBytes', 'visibility', 'createdAt'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            name: { type: 'string', description: 'Sanitised original filename.' },
            extension: { type: ['string', 'null'] },
            mimeType: {
              type: 'string',
              description:
                'Derived from the file signature, not from the client-declared type. ' +
                'Active content (HTML/SVG) is stored as application/octet-stream.',
            },
            sizeBytes: { type: 'integer', format: 'int64' },
            checksumSha256: { type: 'string', minLength: 64, maxLength: 64 },
            visibility: { type: 'string', enum: ['private', 'public'] },
            shareUrl: {
              type: ['string', 'null'],
              format: 'uri',
              description: 'Present only while the file is public.',
            },
            publicExpiresAt: { type: ['string', 'null'], format: 'date-time' },
            downloadCount: { type: 'integer', format: 'int64' },
            lastDownloadedAt: { type: ['string', 'null'], format: 'date-time' },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
            links: {
              type: 'object',
              description:
                'Hypermedia controls. The set varies with resource state: a private file offers ' +
                'no share controls, a public one gains `share` and `rotate-share`.',
              properties: {
                self: { $ref: '#/components/schemas/Link' },
                download: { $ref: '#/components/schemas/Link' },
                update: { $ref: '#/components/schemas/Link' },
                delete: { $ref: '#/components/schemas/Link' },
                share: { $ref: '#/components/schemas/Link' },
                'rotate-share': { $ref: '#/components/schemas/Link' },
              },
            },
          },
        },

        Link: {
          type: 'object',
          required: ['href', 'method'],
          properties: {
            href: { type: 'string' },
            method: { type: 'string', enum: ['GET', 'POST', 'PATCH', 'DELETE'] },
          },
        },

        UploadConstraints: {
          type: 'object',
          description: 'What this deployment accepts. Fetch rather than hard-code.',
          properties: {
            maxFileSizeBytes: { type: 'integer', format: 'int64' },
            userQuotaBytes: { type: 'integer', format: 'int64' },
            allowedExtensions: { type: 'array', items: { type: 'string' } },
            multipartFieldName: { type: 'string', const: 'file' },
          },
        },

        PublicFile: {
          type: 'object',
          description: 'Anonymous view of a shared file. Carries no owner or internal identifiers.',
          properties: {
            name: { type: 'string' },
            mimeType: { type: 'string' },
            sizeBytes: { type: 'integer', format: 'int64' },
            createdAt: { type: 'string', format: 'date-time' },
            expiresAt: { type: ['string', 'null'], format: 'date-time' },
            links: { type: 'object', properties: { download: { type: 'string' } } },
          },
        },

        Pagination: {
          type: 'object',
          properties: {
            page: { type: 'integer', minimum: 1 },
            limit: { type: 'integer', minimum: 1, maximum: 100 },
            offset: { type: 'integer', minimum: 0 },
            total: { type: 'integer' },
            totalPages: { type: 'integer' },
            hasMore: { type: 'boolean' },
          },
        },
      },
    },

    security: [{ cookieAuth: [] }, { bearerAuth: [] }],

    paths: {
      '/auth/register': {
        post: {
          tags: ['Auth'],
          summary: 'Create an account and start a session',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'password', 'displayName'],
                  properties: {
                    email: { type: 'string', format: 'email', maxLength: 254 },
                    password: {
                      type: 'string',
                      minLength: 12,
                      description: 'Length-led policy per NIST SP 800-63B; no composition rules.',
                    },
                    displayName: { type: 'string', minLength: 1, maxLength: 80 },
                  },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'Account created. Session cookies are set.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Session' } },
                  },
                },
              },
            },
            409: errorResponse('An account with that email already exists.'),
            422: errorResponse('Validation failed.'),
            429: errorResponse('Too many attempts.'),
          },
        },
      },

      '/auth/login': {
        post: {
          tags: ['Auth'],
          summary: 'Exchange credentials for a session',
          security: [],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['email', 'password'],
                  properties: {
                    email: { type: 'string', format: 'email' },
                    password: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Signed in.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Session' } },
                  },
                },
              },
            },
            401: errorResponse(
              'Invalid credentials. Identical for an unknown account and a wrong password.',
            ),
            429: errorResponse('Too many attempts.'),
          },
        },
      },

      '/auth/refresh': {
        post: {
          tags: ['Auth'],
          summary: 'Rotate the session',
          description:
            'Consumes the refresh cookie and issues a new pair. Refresh tokens are single-use: ' +
            'replaying one revokes every token in the session family.',
          security: [],
          responses: {
            200: {
              description: 'New token pair issued.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Session' } },
                  },
                },
              },
            },
            401: errorResponse('Missing, expired, or already-used refresh token.'),
          },
        },
      },

      '/auth/logout': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke the current session',
          security: [],
          responses: { 204: { description: 'Signed out; cookies cleared.' } },
        },
      },

      '/auth/logout-all': {
        post: {
          tags: ['Auth'],
          summary: 'Revoke every session for this account',
          responses: { 204: { description: 'All sessions revoked.' }, 401: errorResponse('Not signed in.') },
        },
      },

      '/auth/me': {
        get: {
          tags: ['Auth'],
          summary: 'Current profile and storage usage',
          responses: {
            200: {
              description: 'Profile.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/User' } },
                  },
                },
              },
            },
            401: errorResponse('Not signed in.'),
          },
        },
        patch: {
          tags: ['Auth'],
          summary: 'Update the display name',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['displayName'],
                  properties: { displayName: { type: 'string', minLength: 1, maxLength: 80 } },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Updated profile.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/User' } },
                  },
                },
              },
            },
            401: errorResponse('Not signed in.'),
            422: errorResponse('Validation failed.'),
          },
        },
      },

      '/auth/change-password': {
        post: {
          tags: ['Auth'],
          summary: 'Change the password',
          description: 'Revokes every other session and invalidates outstanding access tokens.',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['currentPassword', 'newPassword'],
                  properties: {
                    currentPassword: { type: 'string' },
                    newPassword: { type: 'string', minLength: 12 },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Password changed; a fresh session is issued.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/Session' } },
                  },
                },
              },
            },
            401: errorResponse('Current password is incorrect.'),
            422: errorResponse('New password does not meet the policy.'),
          },
        },
      },

      '/files': {
        get: {
          tags: ['Files'],
          summary: 'List the caller files',
          parameters: [
            {
              name: 'page',
              in: 'query',
              schema: { type: 'integer', minimum: 1, default: 1 },
              description: 'Page-based pagination. Ignored when `offset` is supplied.',
            },
            {
              name: 'offset',
              in: 'query',
              schema: { type: 'integer', minimum: 0 },
              description: 'Offset-based pagination. Takes precedence over `page`.',
            },
            {
              name: 'limit',
              in: 'query',
              schema: { type: 'integer', minimum: 1, maximum: 100, default: 25 },
              description: 'Capped at 100 so a client cannot request the entire table at once.',
            },
            {
              name: 'fields',
              in: 'query',
              schema: { type: 'string' },
              example: 'id,name,sizeBytes',
              description:
                'Comma-separated projection. Validated against an allowlist, so internal columns ' +
                'such as the storage key can never be selected.',
            },
            { name: 'search', in: 'query', schema: { type: 'string', maxLength: 200 } },
            { name: 'visibility', in: 'query', schema: { type: 'string', enum: ['private', 'public'] } },
            {
              name: 'sort',
              in: 'query',
              schema: { type: 'string', enum: ['createdAt', 'name', 'size'], default: 'createdAt' },
            },
            {
              name: 'order',
              in: 'query',
              schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
            },
          ],
          responses: {
            200: {
              description: 'A page of files.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      data: { type: 'array', items: { $ref: '#/components/schemas/File' } },
                      pagination: { $ref: '#/components/schemas/Pagination' },
                      links: {
                        type: 'object',
                        description: 'Collection navigation; next/prev appear only when they exist.',
                        properties: {
                          self: { $ref: '#/components/schemas/Link' },
                          next: { $ref: '#/components/schemas/Link' },
                          prev: { $ref: '#/components/schemas/Link' },
                        },
                      },
                    },
                  },
                },
              },
            },
            401: errorResponse('Not signed in.'),
            422: errorResponse('Invalid query parameters.'),
          },
        },

        post: {
          tags: ['Files'],
          summary: 'Upload a file',
          description:
            `Streams the body straight to storage; nothing is buffered in memory. ` +
            `Maximum ${env.MAX_FILE_SIZE_BYTES} bytes per file.\n\n` +
            `Validation follows the OWASP File Upload Cheat Sheet: an extension **allowlist** is ` +
            `the primary control, an always-blocked executable set is the backstop, and the stored ` +
            `MIME type is derived from the file signature — which must also agree with the claimed ` +
            `extension. See GET /uploads/constraints for the accepted list.`,
          requestBody: {
            required: true,
            content: {
              'multipart/form-data': {
                schema: {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' },
                    visibility: {
                      type: 'string',
                      enum: ['private', 'public'],
                      default: 'private',
                      description: 'Must appear before the file part in the multipart body.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            201: {
              description: 'Stored.',
              headers: {
                Location: {
                  description: 'URI of the newly created file resource.',
                  schema: { type: 'string' },
                },
                ETag: {
                  description: 'Validator for use with If-Match on a later update.',
                  schema: { type: 'string' },
                },
              },
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/File' } },
                  },
                },
              },
            },
            400: errorResponse('Empty file, missing part, or malformed multipart body.'),
            401: errorResponse('Not signed in.'),
            413: errorResponse('File exceeds the size limit, or the storage quota is exhausted.'),
            415: errorResponse('Not multipart, or the file type is not allowed.'),
            429: errorResponse('Upload rate limit reached.'),
          },
        },
      },

      '/files/{id}': {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        get: {
          tags: ['Files'],
          summary: 'Fetch one file',
          parameters: [{ $ref: '#/components/parameters/IfNoneMatch' }],
          responses: {
            304: { description: 'The client already holds the current representation.' },
            200: {
              description: 'File metadata.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/File' } },
                  },
                },
              },
            },
            401: errorResponse('Not signed in.'),
            404: errorResponse(
              'No such file for this owner. Another user file also returns 404, never 403, ' +
                'so ids cannot be enumerated.',
            ),
          },
        },
        patch: {
          tags: ['Files'],
          summary: 'Rename a file or change its share state',
          description:
            'Switching to private clears the share slug; switching back to public mints a new one, ' +
            'so a revoked link can never be resurrected.',
          parameters: [{ $ref: '#/components/parameters/IfMatch' }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  minProperties: 1,
                  properties: {
                    name: { type: 'string', minLength: 1, maxLength: 255 },
                    visibility: { type: 'string', enum: ['private', 'public'] },
                    expiresAt: {
                      type: ['string', 'null'],
                      format: 'date-time',
                      description: 'Must be in the future. Null clears the expiry.',
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: 'Updated file.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/File' } },
                  },
                },
              },
            },
            401: errorResponse('Not signed in.'),
            404: errorResponse('No such file for this owner.'),
            412: errorResponse('If-Match validator is stale; re-read the resource and retry.'),
            422: errorResponse('Validation failed.'),
          },
        },
        delete: {
          tags: ['Files'],
          summary: 'Delete a file',
          description: 'Removes the metadata and the stored object, and releases the quota.',
          parameters: [{ $ref: '#/components/parameters/IfMatch' }],
          responses: {
            204: { description: 'Deleted.' },
            412: errorResponse('If-Match validator is stale; re-read the resource and retry.'),
            401: errorResponse('Not signed in.'),
            404: errorResponse('No such file for this owner.'),
          },
        },
      },

      '/files/{id}/share/rotate': {
        post: {
          tags: ['Files'],
          summary: 'Issue a new share link',
          description: 'Immediately revokes the previous link.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
          ],
          responses: {
            200: {
              description: 'New share link.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/File' } },
                  },
                },
              },
            },
            409: errorResponse('The file is private and has no link to rotate.'),
            404: errorResponse('No such file for this owner.'),
          },
        },
      },

      '/files/{id}/download': {
        get: {
          tags: ['Files'],
          summary: 'Download a file',
          description:
            'Supports HTTP Range for resumable and seekable transfers. With the S3 driver the ' +
            'response is a 302 to a short-lived presigned URL so bytes never transit the API.',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
            {
              name: 'Range',
              in: 'header',
              schema: { type: 'string' },
              example: 'bytes=0-1023',
            },
            { $ref: '#/components/parameters/IfNoneMatch' },
          ],
          responses: {
            200: {
              description: 'The full file, as an attachment.',
              content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
            },
            206: { description: 'The requested byte range.' },
            304: { description: 'The client already holds these bytes (content hash unchanged).' },
            302: { description: 'Redirect to a presigned object-store URL (S3 driver only).' },
            401: errorResponse('Not signed in.'),
            404: errorResponse('No such file for this owner.'),
            410: errorResponse('Metadata exists but the stored object is missing.'),
            416: errorResponse('The requested range cannot be satisfied.'),
          },
        },
      },

      '/public/files/{slug}': {
        get: {
          tags: ['Public'],
          summary: 'Read the metadata of a shared file',
          security: [],
          parameters: [
            {
              name: 'slug',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9]{22}$' },
              description: '22 base62 characters (~131 bits), so links are not enumerable.',
            },
          ],
          responses: {
            200: {
              description: 'Public metadata.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/PublicFile' } },
                  },
                },
              },
            },
            404: errorResponse(
              'Identical response for a revoked, expired, deleted, or never-valid link.',
            ),
            422: errorResponse('Malformed slug.'),
          },
        },
      },

      '/public/files/{slug}/download': {
        get: {
          tags: ['Public'],
          summary: 'Download a shared file',
          security: [],
          parameters: [
            {
              name: 'slug',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[A-Za-z0-9]{22}$' },
            },
          ],
          responses: {
            200: {
              description: 'The file, as an attachment with content-sniffing disabled.',
              content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } },
            },
            206: { description: 'The requested byte range.' },
            404: errorResponse('The link is no longer valid.'),
          },
        },
      },

      '/uploads/constraints': {
        get: {
          tags: ['Files'],
          summary: 'Discover what this deployment accepts',
          description:
            'Lets a client validate before uploading instead of duplicating the policy and ' +
            'drifting out of sync with the server.',
          security: [],
          responses: {
            200: {
              description: 'Current upload policy.',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: { data: { $ref: '#/components/schemas/UploadConstraints' } },
                  },
                },
              },
            },
          },
        },
      },

      '/health/live': {
        get: {
          tags: ['Health'],
          summary: 'Liveness probe',
          description: 'Dependency-free, so a database outage cannot trigger a pod restart loop.',
          security: [],
          responses: { 200: { description: 'The process is running.' } },
        },
      },

      '/health/ready': {
        get: {
          tags: ['Health'],
          summary: 'Readiness probe',
          description: 'Verifies the database and the storage backend.',
          security: [],
          responses: {
            200: { description: 'Ready to serve traffic.' },
            503: { description: 'A dependency is unavailable.' },
          },
        },
      },
    },
  } as const;
}
