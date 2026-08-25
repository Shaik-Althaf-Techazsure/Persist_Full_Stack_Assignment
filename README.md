# Secure File Storage

A full-stack file storage service. Users register, upload files of 100 MB and beyond, organise
them in a personal dashboard, and decide per file whether it stays private or becomes reachable
through an unguessable share link.

**Stack:** Node.js 22 · TypeScript · Express 5 · PostgreSQL 16 · Next.js 16 (App Router) · React 19 ·
Tailwind CSS 4 · Vitest

---

## Table of contents

- [Quick start](#quick-start)
- [What it does](#what-it-does)
- [Architecture](#architecture)
- [How large uploads are handled](#how-large-uploads-are-handled)
- [Authentication and authorization](#authentication-and-authorization)
- [File security](#file-security)
- [API](#api)
- [Interface and motion](#interface-and-motion)
- [Data model](#data-model)
- [Configuration](#configuration)
- [Testing](#testing)
- [Deployment](#deployment)
- [Engineering decisions](#engineering-decisions)
- [Deployment](#deployment)
- [What I would build next](#what-i-would-build-next)

---

## Quick start

**One command. Nothing to install but Docker, nothing to configure.**

```bash
docker compose up --build
```

Then open **<http://localhost:3000>**.

That builds both applications, starts PostgreSQL, applies the database migrations at boot, and
waits for each service to report healthy before starting the next. First build takes a few minutes;
after that it starts in seconds.

```bash
docker compose down      # stop
docker compose down -v   # stop and delete all data
```

### Try it in 60 seconds

1. Open <http://localhost:3000> and create an account (any email; the password needs 12+ characters)
2. Drag a few files onto the dashboard — including a large one, the limit is 200 MB
3. Click the globe icon on a file to make it public, then copy the share link
4. Open that link in a **private window** — it works with no account
5. Click the lock icon to make the file private again, then reload the private window: the link is
   dead, and re-sharing mints a completely new one
6. Try uploading a `.exe` — it is refused before a byte reaches storage

### Running it without Docker

Requires Node.js ≥ 20.11 and a PostgreSQL 16 server.

```bash
npm install
npm run setup      # writes .env with a generated JWT_SECRET
npm run db:up      # PostgreSQL in Docker on port 55432
npm run migrate
npm run dev        # API on :4400, web on :3000
```

### Verifying it works

```bash
npm test           # 244 tests: unit + integration against a real database
npm run typecheck  # strict TypeScript across both apps
```

The integration suite creates its own test database, so no setup is needed beyond a running
PostgreSQL.

---

## What it does

| Capability | Notes |
|---|---|
| Register / sign in / sign out | Argon2id passwords, session revocable everywhere |
| Upload | Drag-and-drop or file picker, multiple files, live progress, cancellable |
| Large files | 200 MB per file by default; memory use is flat regardless of size |
| Organise | Search by name, filter by visibility, sort by date/name/size, paginate |
| Rename / delete | Delete releases quota and removes the stored object |
| Share | Per-file public/private toggle, optional expiry, one-click link rotation |
| Public access | `/s/<slug>` page and direct download, no account needed |
| Quota | Per-user storage budget, enforced transactionally |
| Resumable downloads | HTTP `Range` support with correct `206`/`416` semantics |
| Conditional requests | `ETag` + `If-None-Match` for caching, `If-Match` for optimistic concurrency |
| Interface | Landing page, animated dashboard, drag-and-drop with per-file progress rings, dark mode |

---

## Architecture

```
apps/
├── api/                     Express 5 + PostgreSQL
│   ├── src/
│   │   ├── config/          Environment parsing (fails fast on bad config)
│   │   ├── db/              Connection pool, migration runner, SQL migrations
│   │   ├── lib/             Errors, logging, tokens, passwords, validation
│   │   ├── middleware/      Auth, CSRF, CORS, rate limiting, error handling
│   │   ├── modules/         auth | files | health — routes → controller → service → repository
│   │   ├── security/        Filename sanitising, magic-byte content inspection
│   │   ├── storage/         Pluggable drivers: local disk, S3
│   │   ├── jobs/            Orphan-object sweeper, refresh-token pruning
│   │   └── docs/            OpenAPI 3.1 document
│   └── tests/               Unit + integration (Vitest + Supertest)
└── web/                     Next.js App Router
    └── src/
        ├── app/             /login /register /dashboard /s/[slug]
        ├── components/      Uploader, FileBrowser, FileRow, UI primitives
        └── lib/             API client, formatters, shared types
```

### Layering

Each module is four thin layers, and the boundaries are enforced by what each layer imports:

```
routes        HTTP shape: paths, middleware, schema binding
  ↓
controller    Request/response translation. No business rules.
  ↓
service       Business rules and orchestration. No SQL, no HTTP.
  ↓
repository    Parameterised SQL. No business rules.
```

A service never sees a `Request`, so it is callable from a job or a CLI. A repository never
decides policy, so authorization cannot drift between callers — every owner-scoped query carries
`owner_id = $n` in its own `WHERE` clause, which turns a forgotten check into "zero rows" instead
of "someone else's file".

### The browser never talks to the API directly

Next.js rewrites `/api/v1/*` to the API server. That is a deliberate choice, not a convenience:

- Session cookies stay **first-party**, so `SameSite=Lax` actually protects something and there
  is no cross-origin CORS negotiation on every request.
- The API can live on a private network with only the web tier exposed (this is exactly how
  `docker-compose.full.yml` is wired — the API publishes no host port).
- No API origin has to be shipped to the client.

---

## How large uploads are handled

The core constraint: **a 100 MB upload must never occupy 100 MB of server memory.**

```
Browser              API                                       Storage
────────             ─────────────────────────────────────     ───────
XHR + FormData  ──▶  busboy (multipart, streaming)
   progress          └─▶ peekHead — buffer first 4100 bytes
   events                └─▶ inspectUpload — verify the real type
                            └─▶ MeasuredStream — SHA-256 + size limit
                                └─▶ StorageDriver.put(stream)  ──▶ disk / S3 multipart
                                                                       │
                            ┌──────────────────────────────────────────┘
                            ▼
                    Transaction: reserve quota + insert metadata row
```

Measured on this machine with the local driver:

| Scenario | API process RSS |
|---|---|
| Idle | 133 MB |
| After one 150 MB upload | 148 MB |
| After a second 150 MB upload | 149 MB |
| Four concurrent 150 MB uploads, mid-flight | 176 MB |

Memory does not track file size, which is the whole point. A 150 MB file round-trips with a
byte-identical SHA-256.

Details worth calling out:

- **Validation happens before storage.** `peekHead` buffers only the first 4100 bytes (the
  minimum that covers every signature `file-type` knows), inspects them, then replays them
  through a `PassThrough` followed by the rest of the stream. A rejected file never reaches disk.
- **The size limit is enforced on real bytes**, not on the `Content-Length` header a client
  controls. The header is still checked first, purely to fail fast — there is no point making
  someone push 5 GB across the wire before saying no.
- **The limit is inclusive.** A file of exactly the advertised maximum is accepted. Busboy's own
  `fileSize` limit is exclusive, so it is configured one byte higher and our own limiter decides.
  ([`files.test.ts`](apps/api/tests/files.test.ts) pins this boundary.)
- **Ordering avoids a database row pointing at bytes that were never stored.** Validate → store
  bytes → commit metadata. If the metadata transaction fails, the object is deleted; if *that*
  delete fails, the key is queued for the GC sweeper rather than leaking silently.
- **Server timeouts are raised to 30 minutes.** Node's ~5-minute default would kill a legitimate
  100 MB upload on a slow connection.
- **S3 uploads use `@aws-sdk/lib-storage`**, which switches to multipart automatically above the
  8 MiB part size and streams from a `Readable`. Downloads are handed off to a short-lived
  presigned URL so bytes never transit the API process at all.
- **The Next.js proxy limit is raised to match.** Next.js caps proxied request bodies at 10 MB by
  default and *silently truncates* anything larger, which shows up as a socket hang-up mid-upload
  rather than a useful error. `proxyClientMaxBodySize` is set from `MAX_FILE_SIZE_BYTES` with 5%
  headroom, so the API — not the proxy — is what rejects an oversized file, with a proper 413.

  In a production deployment the better shape is to let the edge (nginx, a CDN, or an ingress)
  route `/api/*` straight to the API and only serve page requests from Next.js, taking the web tier
  out of the upload path entirely. The rewrite is kept here because it makes a single-command local
  setup work and keeps cookies first-party.

---

## Authentication and authorization

### Two tokens, different jobs

| | Access token | Refresh token |
|---|---|---|
| Format | JWT, HS256 | Opaque, 32 random bytes |
| Lifetime | 15 minutes | 30 days |
| Storage | httpOnly cookie + response body | httpOnly cookie, path-scoped to `/api/v1/auth` |
| Server state | None | SHA-256 digest in `refresh_tokens` |
| Reuse | Many times until expiry | Exactly once, then rotated |

A stolen access token expires in minutes. A stolen refresh token is detected the moment either
copy is replayed.

### Refresh-token rotation with reuse detection

Every refresh consumes the presented token and issues a new one in the same *family*. Presenting
an already-rotated token means either a rare race or a stolen token being replayed — and those are
indistinguishable — so the safe branch is taken: the entire family is revoked and a fresh
interactive login is required.

Two subtleties the tests pin down:

- The consuming `UPDATE` carries `revoked_at IS NULL` in its own `WHERE` clause, so two concurrent
  refreshes race on one row and exactly one wins. The loser is treated as a replay.
- The revocation is performed **after** the transaction unwinds. Revoking inside it would be undone
  by the rollback that the rejection triggers — leaving the attacker's tokens live. This was a real
  bug caught by [`auth.test.ts`](apps/api/tests/auth.test.ts).

### Passwords

Argon2id at the OWASP baseline (m=19 MiB, t=2, p=1). Policy follows NIST SP 800-63B: a 12-character
minimum with **no composition rules**, because "must contain a symbol" pushes people toward
`Password1!`. A small breach-corpus blocklist is applied. Inputs are capped at 1 KB so a 10 MB
"password" cannot burn CPU.

A login for an unknown address still runs a full Argon2 verification against a dummy hash, so
response timing does not disclose which addresses are registered — and the error message is
byte-identical for a wrong password and an unknown account.

### Authorization

- Every owner-scoped query filters on `owner_id`. There is no "fetch then check" step to forget.
- Another user's file returns **404, not 403**. A 403 confirms the id exists and lets an attacker
  enumerate the id space.
- Access tokens carry a `tv` (token version) claim, re-checked against the database on each
  request. A password change or "sign out everywhere" therefore takes effect immediately rather
  than after the token TTL. That costs one indexed primary-key lookup per request — a deliberate
  trade of a little throughput for prompt revocation.

### CSRF

Cookie-authenticated state-changing requests are checked two ways: `Sec-Fetch-Site` (sent by all
current browsers, not settable from script) and, as a fallback, `Origin` against the CORS
allowlist. Bearer-token clients are exempt, because a bearer token is not attached ambiently by
the browser — there is nothing to forge.

---

## File security

Built against the [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html), point by point.

### The four validation layers

The cheat sheet is explicit that no single check is sufficient, so an upload passes four:

1. **Extension allowlist** — the primary control. OWASP: *"ensure the usage of business-critical
   extensions only, without allowing any type of non-required extensions"*, and *"blocking harmful
   extensions alone is insufficient"*. `ALLOWED_FILE_EXTENSIONS` drives this and should be narrowed
   per deployment — a CV portal wants `pdf,doc,docx`, not the general-purpose default list.
2. **Always-blocked set** — a backstop of ~70 executable and server-config extensions that *no*
   configuration can re-enable, so a careless allowlist edit cannot enable RCE on a misconfigured
   web server. Applied to every dot-separated segment, which is what catches `invoice.php.pdf`.
3. **File signature** — magic bytes decide the stored MIME type, and must *agree with the claimed
   extension*. A PDF renamed `photo.png` is refused outright rather than quietly re-typed.
4. **Active-content neutralisation** — anything that could execute in a browser (XML today; HTML
   and SVG if an operator allowlists them) is stored and served as `application/octet-stream`.

| Risk | Mitigation |
|---|---|
| Path traversal | Storage keys are **generated**, never derived from user input: `u<ownerId>/<yyyy>/<mm>/<uuid>`. This is OWASP's *"generate random filenames using UUID/GUID"*, applied to the on-disk name. Traversal is structurally impossible, not merely filtered. |
| Executable upload | Refused by the allowlist, then again by the always-blocked set — including hidden inner extensions. |
| Null-byte injection | `shell.php%00.jpg` decodes to a NUL byte. Control characters are stripped **before** the extension is read, so the real `.php` segment becomes visible to the check rather than hidden behind the truncation. |
| Content-type spoofing | The declared type is a *claim*, never evidence. The signature wins, and must match the extension. |
| Stored XSS | Active content is stored and served as `application/octet-stream`, with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, and `X-Frame-Options: DENY`. The payload is inert even if a browser ignores the disposition. |
| Hostile filenames | OWASP's conservative character set — letters, digits, hyphen, space, period (plus underscore and brackets). Leading periods (hidden files), leading hyphens and spaces (option-flag injection), and sequential periods are all removed. Metacharacters are *replaced*, not deleted, so two distinct names cannot collapse into one. International names survive intact via Unicode property escapes. |
| Zip/decompression bombs | Archives are never opened server-side, so there is nothing to decompress. |
| Denial of service | Per-file size limit enforced mid-stream, per-user quota enforced transactionally, and separate rate-limit budgets for auth, uploads, **downloads**, and the API as a whole. OWASP calls for download limits explicitly: without one a shared link is a free bandwidth amplifier. |
| Filesystem exposure | The upload directory sits outside the web root and is never statically served — every read goes through an authorization check or a presigned URL. Files are written `0600` into `0700` directories (least privilege), via a temp file and an atomic rename, so a crashed upload cannot leave a half-written object a later read would serve. |
| Unauthenticated upload | Upload requires a session, and OWASP's per-user limits are the storage quota. |
| Share-link enumeration | 22 base62 characters ≈ **131 bits**. Generated with rejection sampling so the distribution is uniform — a naive `byte % 62` would bias the first four symbols by ~25%, and there is a unit test asserting it does not. |
| Link revocation | Going private clears the slug; going public again mints a *new* one. A revoked link can never be resurrected. |
| SQL injection | Every statement is parameterised. Sort columns come from a fixed map, never interpolated. `LIKE` wildcards in search terms are escaped so `%` does not match everything. |
| Header injection | `Content-Disposition` uses an RFC 6266 ASCII fallback plus an RFC 5987 `filename*` parameter; control characters and quotes cannot escape the quoted string. |
| CSRF on upload | Covered by the `Sec-Fetch-Site` / `Origin` guard on every state-changing request. |
| Information disclosure | Responses never contain `storageKey`, `ownerId`, `passwordHash`, or `tokenVersion`. 5xx messages are generic in production; the detail goes to the logs with a request id. |

A revoked, expired, deleted, and never-valid share link all produce an identical 404, so a visitor
cannot probe which is which.

---

## API

Full OpenAPI 3.1 document at **`GET /api/v1/openapi.json`** (generated from the running config, so
the documented limits are always accurate).

Designed against the
[Azure REST API design best practices](https://learn.microsoft.com/en-us/azure/architecture/best-practices/api-design).

```
POST   /api/v1/auth/register            Create an account, start a session
POST   /api/v1/auth/login               Sign in
POST   /api/v1/auth/refresh             Rotate the session
POST   /api/v1/auth/logout              Revoke this session
POST   /api/v1/auth/logout-all          Revoke every session
GET    /api/v1/auth/me                  Profile + storage usage
PATCH  /api/v1/auth/me                  Update display name
POST   /api/v1/auth/change-password     Change password, revoke other sessions

POST   /api/v1/files                    Upload (multipart/form-data)
GET    /api/v1/files                    List — page, limit, search, visibility, sort, order
GET    /api/v1/files/:id                Fetch one
PATCH  /api/v1/files/:id                Rename, change visibility, set expiry
DELETE /api/v1/files/:id                Delete
POST   /api/v1/files/:id/share/rotate   New share link, revoking the old one
GET    /api/v1/files/:id/download       Download (Range supported)

GET    /api/v1/uploads/constraints      What this deployment accepts
GET    /api/v1/openapi.json             OpenAPI 3.1 description

GET    /api/v1/public/files/:slug           Share metadata (no auth)
GET    /api/v1/public/files/:slug/download  Share download (no auth)

GET    /api/v1/health/live              Liveness (dependency-free)
GET    /api/v1/health/ready             Readiness (database + storage)
```

### Response envelope

Success:

```json
{ "data": { "id": "…", "name": "report.pdf" },
  "pagination": { "page": 1, "limit": 20, "total": 42, "totalPages": 3 } }
```

Failure — one shape, always:

```json
{ "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Storage quota exceeded. You are using 1.9 GB of 2.0 GB.",
    "details": { "usedBytes": 2040109465, "quotaBytes": 2147483648 },
    "requestId": "9c8da614-f174-4ed8-b6de-e2e2af13b691" } }
```

`code` is stable and machine-readable so clients branch on it rather than on prose. `requestId`
appears in the response header, the body, and every log line for that request.

Status codes follow HTTP semantics: `422` for a well-formed request that fails validation, `413`
for both over-limit files and exhausted quota (distinguished by `code`), `416` with a
`Content-Range` header for an unsatisfiable range, `410` when metadata exists but the object does
not, `406` when the client cannot accept JSON, and `412` when a conditional write is stale.

### Pagination, filtering and projection

```http
GET /api/v1/files?offset=50&limit=25&search=invoice&visibility=public&sort=name&order=asc&fields=id,name
```

Both pagination styles are accepted — `page` reads naturally from a UI, `offset` is what most REST
tooling expects — and `offset` wins when both appear. `limit` is capped at 100 so a client cannot
request the whole table, and the response carries `next`/`prev` links so a caller never has to do
page arithmetic:

```json
{ "data": [ ... ],
  "pagination": { "page": 3, "limit": 25, "offset": 50, "total": 214, "totalPages": 9, "hasMore": true },
  "links": { "self": { "href": "...offset=50", "method": "GET" },
             "next": { "href": "...offset=75", "method": "GET" },
             "prev": { "href": "...offset=25", "method": "GET" } } }
```

`fields` is validated against an explicit allowlist. That is the whole point: a projection
parameter that echoes whatever the caller names is a disclosure bug waiting to happen, so
`?fields=storageKey` is a 422, not a leak.

### Hypermedia controls

Every file carries the operations available on it, and the set changes with its state — a private
file has nothing to share, a public one gains `share` and `rotate-share`:

```json
"links": {
  "self":         { "href": "/api/v1/files/{id}",              "method": "GET" },
  "download":     { "href": "/api/v1/files/{id}/download",     "method": "GET" },
  "update":       { "href": "/api/v1/files/{id}",              "method": "PATCH" },
  "delete":       { "href": "/api/v1/files/{id}",              "method": "DELETE" },
  "share":        { "href": "/api/v1/public/files/{slug}",     "method": "GET" },
  "rotate-share": { "href": "/api/v1/files/{id}/share/rotate", "method": "POST" }
}
```

### Conditional requests

`ETag` does two jobs, and the difference between them decided the implementation:

- **Caching.** `If-None-Match` on a read returns `304` with no body. For a 200 MB download that is
  the difference between one byte and 200 MB. Download ETags are the content SHA-256 — the hash
  *is* the validator, so no derivation is needed.
- **Optimistic concurrency.** `If-Match` on a `PATCH`/`DELETE` returns `412` when the client's copy
  is stale, so two people editing the same file cannot silently overwrite each other. Sending it is
  optional; omitting it means last-write-wins, which is the right default for a single-user
  dashboard.

The metadata ETag is deliberately **strong**, not weak: RFC 9110 requires the strong comparison
function for `If-Match`, so a weak validator could never satisfy a conditional write and optimistic
concurrency would be silently impossible. Strength is justified because an `updated_at` trigger
fires on every write to the row, so a given `(id, updatedAt)` pair always renders the same bytes.

### Other conventions

- **Versioning** is in the URI (`/api/v1`) — the most visible option, and the easiest to route on.
- **Content negotiation**: an `Accept` header that excludes JSON gets `406`; a request body in an
  unsupported media type gets `415`. Download routes are exempt, since browsers send narrow
  `Accept` headers on navigations and legitimately receive arbitrary binary types.
- **Distributed tracing**: a valid W3C `traceparent` is propagated and echoed. It is validated
  strictly, because an echoed header is an injection surface.
- **Capability discovery**: `GET /uploads/constraints` publishes the size limit, quota and accepted
  extensions, so the client validates against the server's actual policy instead of a copy that
  drifts.

---

## Interface and motion

The frontend is built around one idea: **motion should explain state, never decorate it.** Every
animation in the app answers a question the user would otherwise have to guess at.

### Pages

| Route | What it is |
|---|---|
| `/` | Landing page — hero, feature grid; redirects to the dashboard when signed in |
| `/login`, `/register` | Split layout: form on the left, product guarantees on the right |
| `/dashboard` | Stat tiles, drag-and-drop uploader, searchable file list |
| `/s/[slug]` | Public share page, rendered without a session |

### Design system

Everything lives in [`globals.css`](apps/web/src/app/globals.css): colours, shadows, easing curves
and keyframes are declared once as tokens and consumed through Tailwind v4's `@theme`. No component
hard-codes a hex value, which is what keeps light and dark in sync — dark mode is a token swap, not
a second stylesheet.

- **Two easing curves, used everywhere.** `--ease-out-quint` for entrances and `--ease-spring` for
  anything that should feel physical (the visibility toggle, the modal). Reusing two curves is what
  makes the motion read as one system rather than a pile of separate effects.
- **Three shadow depths** (`soft`, `lifted`, `float`), each a *layered* shadow so surfaces read as
  depth rather than as a drop shadow pasted underneath.
- **Custom `@utility` classes** — `lift`, `press`, `sheen`, `glass`, `skeleton`, `stagger-children`
  — so the animation vocabulary is named and reusable instead of re-derived inline per component.

### Motion, and what each piece is for

| Effect | Why it exists |
|---|---|
| Drifting aurora background | Two blur fields on 26 s and 32 s loops. The durations are not multiples of each other, so the pair never settles into a visible repeat. |
| `stagger-children` on lists | Rows arrive in sequence, so the eye can follow the list assembling. Capped at 12 steps — a 100-row page must not take four seconds. |
| Progress rings on uploads | A ring reads as "this one item is working" far better than yet another horizontal bar in a stack of bars. |
| Skeleton rows | Placeholders mirror the real row geometry, so nothing jumps when data lands. A wrong-shaped placeholder is worse than a spinner. |
| Count-up on stat tiles | A storage figure visibly *moves* after an upload instead of silently swapping. |
| Copy-link icon morph | The icon becomes a tick for 1.8 s — the confirmation *is* the affordance, so no toast is needed for an action that small. |
| Toast timer bar | Shows how long a toast has left, so its disappearance never feels like the message vanished unexpectedly. |
| Hover lift + accent rail | Row hover raises the card 2 px and slides in a gradient rail. `will-change: transform` keeps it on the compositor, so hovering a row costs no repaint. |
| Sheen sweep | A light sweep across primary buttons on hover. Pure decoration, and the only effect here that is. |
| Field shake | A validation error shakes the input once — the conventional signal, and faster to perceive than reading the message. |

### Accessibility is part of "done", not a pass at the end

- **`prefers-reduced-motion` collapses every animation to near-instant.** The whole system above is
  decoration; when someone has asked for less motion, the interface stays fully usable, just still.
- Icon-only controls carry required `aria-label`s; the type is written so a missing label is a
  compile error, not a review comment.
- The modal is built on native `<dialog>` — top layer, inert background and Escape handling come
  free — plus the parts it does not give you: focus restoration to the trigger, and backdrop-click
  dismissal.
- `aria-live` regions announce async results; `aria-busy` marks working buttons; `role="progressbar"`
  carries real `aria-valuenow` values.
- Skip link, visible focus rings on every interactive element, and colour never used as the sole
  carrier of meaning — the Private/Shared badge says the word as well as changing hue.
- Action buttons fade in on hover on desktop to keep the list calm, but stay permanently visible on
  touch, where there is no hover state to reveal them.

### Interaction details worth noting

- **Upload concurrency is capped at 3.** A browser keeps ~6 connections per origin; firing twenty
  uploads at once starves them all and makes every progress ring crawl.
- **Client-side pre-validation** checks extension, size and remaining quota before a byte leaves the
  browser — using the policy fetched from `/uploads/constraints`, so it cannot contradict the server.
- **Failed uploads can be retried in place** without re-selecting the file.
- **Search is debounced at 300 ms** and list responses are sequence-guarded, so a fast typist cannot
  have an older response overwrite a newer one.
- **Count-up falls back to the plain value in a hidden tab.** Browsers pause `requestAnimationFrame`
  indefinitely in a background tab, so animating regardless would leave a dashboard opened in the
  background showing stale zeroes. Correctness first, decoration second — this was a real bug found
  while testing.

---

## Data model

```
users                                    files
├─ id                 uuid PK            ├─ id                 uuid PK
├─ email              text               ├─ owner_id           uuid FK → users
│  unique on lower(email)                ├─ storage_driver     text
├─ password_hash      text               ├─ storage_key        text
├─ display_name       text               ├─ original_name      text
├─ token_version      int                ├─ mime_type          text
├─ storage_used_bytes bigint             ├─ size_bytes         bigint
└─ created/updated_at                    ├─ checksum_sha256    char(64)
                                         ├─ visibility         enum
refresh_tokens                           ├─ public_slug        text unique
├─ id            uuid PK                 ├─ public_expires_at  timestamptz
├─ user_id       uuid FK → users         ├─ status             enum
├─ family_id     uuid                    ├─ download_count     bigint
├─ token_hash    text unique             └─ created/updated_at
├─ expires_at    timestamptz
├─ revoked_at    timestamptz             storage_gc_queue
├─ replaced_by_id uuid FK (self)         ├─ storage_driver + storage_key (unique)
└─ user_agent, ip_address                ├─ attempts, last_error
                                         └─ next_attempt_at
```

Notable choices:

- **`storage_used_bytes` is a maintained counter, not a `SUM()`.** Quota checks happen on the
  upload hot path; a full aggregate scan over a user's files would get slower as they use the
  product more. It is updated in the same transaction as the file row, guarded by
  `SELECT … FOR UPDATE` so two concurrent uploads cannot both slip under the limit, with a
  `CHECK (storage_used_bytes >= 0)` as a backstop. A test asserts the counter matches
  `SUM(size_bytes)` after a mix of uploads, rejections, and deletes.
- **Case-insensitive email uniqueness via `UNIQUE INDEX ON (lower(email))`** rather than the
  `citext` extension, so the schema works on any managed Postgres without an extension request.
- **`storage_gc_queue` exists because a delete spans two systems that cannot share a transaction.**
  The row deletion commits first — the user was told the file is gone, so it must stay gone — and
  if the object delete then fails, the key lands here for the sweeper to retry with exponential
  backoff. `FOR UPDATE SKIP LOCKED` means several replicas can sweep concurrently.
- **Expiry is evaluated in SQL**, so an expired link behaves exactly like a non-existent one and no
  caller can forget the check.
- Indexes match the actual access patterns: `(owner_id, created_at DESC, id DESC)` for the
  dashboard, `(owner_id, lower(original_name))` for search.

Migrations are forward-only, each in its own transaction, checksummed so an already-applied file
cannot be edited unnoticed, and guarded by an advisory lock so concurrent replica boots are safe.

---

## Configuration

Every variable is validated by Zod at startup and **the process refuses to boot on invalid
config** — better a loud failure than discovering at 3am that `JWT_SECRET` was `undefined` and
every token was signed with the string `"undefined"`. Production additionally requires
`COOKIE_SECURE=true`.

See [`.env.example`](.env.example) for the annotated list. The ones that matter most:

| Variable | Default | Notes |
|---|---|---|
| `JWT_SECRET` | — | Required, ≥ 32 chars. `openssl rand -base64 48` |
| `DATABASE_URL` | `postgres://sfs:…@localhost:55432/sfs` | |
| `STORAGE_DRIVER` | `local` | `local` or `s3` |
| `MAX_FILE_SIZE_BYTES` | `209715200` (200 MiB) | |
| `USER_STORAGE_QUOTA_BYTES` | `2147483648` (2 GiB) | |
| `TRUST_PROXY_HOPS` | `0` | Never set above the real hop count — a wrong value lets clients spoof `X-Forwarded-For` and defeat IP rate limiting. |
| `COOKIE_SECURE` | `false` | Enforced `true` in production |

### Switching to S3

Works with AWS S3, MinIO, Cloudflare R2, DigitalOcean Spaces, or any S3-compatible endpoint. Set
`STORAGE_DRIVER=s3` plus the `S3_*` variables — no code changes. Omitting the access keys falls
back to the AWS default credential chain (IAM role / instance profile), which is the preferred
production setup. A MinIO service is included in `docker-compose.yml` under the `s3` profile:

```bash
docker compose --profile s3 up -d
```

---

## Testing

**241 tests**, all passing.

```
tests/unit.test.ts             88  Filename sanitising, allowlist policy, content sniffing,
                                   Range parsing, stream primitives, slug entropy
tests/auth.test.ts             21  Registration, login, rotation, reuse detection, revocation
tests/files.test.ts            38  Upload, quota, listing, authorization, download, Range
tests/sharing.test.ts          14  Link creation, rotation, revocation, expiry, isolation
tests/security.test.ts         47  Allowlist, spoofing, traversal, null bytes, injection, CSRF
tests/http-semantics.test.ts   31  Location, conditional requests, negotiation, pagination,
                                   projection, hypermedia, tracing
tests/config.test.ts            2  Environment parsing (empty vars, falsy values)
```

Integration tests run against a **real PostgreSQL database**, not mocks — the interesting bugs in
this codebase live in transaction boundaries and concurrent updates, and a mock would have
happily reported success for both of the rollback bugs found during development.

Tests that earn their keep by asserting something non-obvious:

- Reuse-detection revocation survives the rollback that the rejection triggers.
- The size limit is inclusive at exactly the advertised maximum.
- A file smaller than the 4100-byte detection window is still replayed intact after inspection.
- A rejected upload leaves no orphaned object and no quota drift.
- Slug generation shows no modulo bias across 62,000 samples.
- A wrong password and an unknown account produce byte-identical responses.
- A stale `If-Match` refuses the write *and* leaves the first writer's change intact.
- `?fields=storageKey` is a 422, not a leak.
- A range request still returns 206 when `If-None-Match` matches — answering 304 there would break
  resumable downloads entirely.
- Consecutive pages from the `next` link overlap by zero rows and skip none.
- A docx (a ZIP) is not flagged as a content-type mismatch, but a PDF named `.png` is refused.

Eight bugs were found and fixed this way during development:

1. `unshift()` after `end`, crashing the process on files smaller than the detection window.
2. Reuse-detection revocation rolled back by the transaction it lived in — the security control was
   silently a no-op.
3. Off-by-one on the size boundary (busboy's `fileSize` is exclusive).
4. `latin1` mangling of non-ASCII filenames.
5. Malformed multipart surfacing as a 500 rather than a 400.
6. An oversized JSON body surfacing as a 500 rather than a 413.
7. A weak metadata ETag, which made `If-Match` impossible to satisfy — optimistic concurrency would
   have looked implemented while never actually working.
8. Count-up numbers frozen at zero in a background tab, because `requestAnimationFrame` is paused
   there.

Numbers 2 and 7 are the ones worth dwelling on: both were security or correctness features that
*appeared* to work and would have passed a manual click-through.

---

## Deployment

**Deploying to a VPS? Follow [DEPLOYMENT.md](DEPLOYMENT.md)** — a start-to-finish runbook for
Ubuntu + nginx + TLS, including the two nginx settings that otherwise break large uploads.

```bash
npm run build                 # compiles the API, builds the web app
NODE_ENV=production npm start

# or, the whole stack in Docker:
cp .env.production.example .env && nano .env
docker compose -f docker-compose.prod.yml up -d --build
```

Both Dockerfiles are multi-stage, install production dependencies in a separate stage so build
tooling never ships, run as the non-root `node` user, use `dumb-init` for correct signal handling,
and declare a `HEALTHCHECK` against the readiness endpoint.

Operational behaviour:

- **Migrations run at boot**, guarded by an advisory lock, so rolling deploys are safe.
- **Graceful shutdown** on `SIGTERM`: stop accepting connections, let in-flight requests finish
  (an upload may be mid-stream), drain the pool, with a 30-second hard timer so the process always
  exits.
- **Structured JSON logs** (pino) with request correlation ids and redaction of cookies,
  authorization headers, and anything named like a password or token.
- **Liveness is dependency-free** so a database blip cannot trigger a pod restart loop; readiness
  checks the database and proves the storage volume is *writable*, not merely present.

### Scaling notes

The API is stateless and horizontally scalable as written. Three things to change first:

1. Rate limiting uses an in-memory store — swap in `rate-limit-redis` (a one-line `store` option).
2. Maintenance jobs run in-process on a timer; move them to a dedicated worker. The queries already
   use `SKIP LOCKED`, so running several copies concurrently is safe today.
3. Switch to the S3 driver so replicas share storage and downloads leave the API path entirely.

---

## Engineering decisions

**Raw SQL over an ORM.** The schema is small and the queries are the interesting part — concurrent
quota updates with `FOR UPDATE`, `SKIP LOCKED` batch claiming, atomic single-use token consumption.
Expressing those through an ORM would mean fighting it or dropping to raw SQL anyway, so the
repository layer owns hand-written, parameterised SQL and the types are explicit.

**Busboy directly rather than multer.** Multer's ergonomic paths buffer to memory or to a temp
file. Handing the raw stream to the service keeps the upload path genuinely streaming.

**A storage interface from the start.** The application never learns whether bytes live on disk or
in a bucket. That makes local development dependency-free while production uses S3, and it makes
the storage layer testable without a network.

**Argon2id via `@node-rs/argon2`.** Prebuilt binaries, so no compiler toolchain is needed at
install time.

**`jose` for JWTs**, with the algorithm pinned to `HS256` at verification. Never let a token pick
its own algorithm.

**Errors as a taxonomy, not strings.** A single `AppError` type with a stable `code` gives one
response shape, one place where statuses are decided, and no chance of a driver message leaking to
a client.

**Environment validated at startup, not at first use.** Misconfiguration should be a boot failure,
not a runtime surprise on an uncommon code path.

**An allowlist, not a blocklist, for uploads.** A blocklist is a bet that you have thought of every
dangerous extension; an allowlist is a statement about what the product actually needs. OWASP is
unambiguous that the second is the control and the first is at best a backstop, so this
implementation has both, in that order.

**The client fetches the upload policy rather than duplicating it.** Two copies of a security
policy drift, and the copy in the browser is the one nobody remembers to update.

**Accessibility treated as part of "done".** Skip link, labelled icon-only controls, `aria-live`
regions for async results, `aria-busy` on working buttons, visible focus rings, and
`prefers-reduced-motion` collapsing every animation.

---

## What I would build next

Deliberately out of scope, in the order I would tackle them:

1. **Email verification and password reset** — needs a mail provider; the token infrastructure is
   already in place.
2. **Folders and tags** — the schema has room; it is mostly UI work.
3. **Antivirus scanning** — ClamAV or a cloud scanner, with a `status = 'scanning'` state (the
   `file_status` enum already exists for exactly this). This is the main remaining OWASP
   recommendation not implemented here, alongside image rewriting and Content Disarm &
   Reconstruct for PDF/DOCX — all three need a service dependency this project does not assume.
4. **Presigned direct-to-S3 uploads** — for multi-GB files, take the API out of the upload path
   entirely and have the client PUT straight to S3, with the API issuing the presigned URL and
   confirming completion.
5. **Server-side encryption with per-user keys** — envelope encryption so a compromised bucket does
   not mean compromised files.
6. **Audit log** — who downloaded what, when, and from where.
7. **E2E tests** — Playwright over the browser flows, complementing the API integration suite.

---

## Demo video

A production pack for the submission walkthrough lives in [`docs/video/`](docs/video/) — a timed
narration script, matching SRT subtitles, a shot checklist, and an architecture slide deck to
screen-share while narrating.

---

## Licence

MIT
