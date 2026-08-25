-- Core schema: users, refresh token rotation, files, and blob GC bookkeeping.

-- ---------------------------------------------------------------------------
-- Shared helpers
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email               text        NOT NULL,
  password_hash       text        NOT NULL,
  display_name        text        NOT NULL,
  -- Bumped to invalidate every outstanding access token for this user
  -- (password change, "sign out everywhere", account compromise).
  token_version       integer     NOT NULL DEFAULT 0,
  -- Maintained transactionally alongside `files` so quota checks never need a
  -- full aggregate scan over a user's files.
  storage_used_bytes  bigint      NOT NULL DEFAULT 0 CHECK (storage_used_bytes >= 0),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- Case-insensitive uniqueness without depending on the citext extension.
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- refresh_tokens
--
-- Opaque refresh tokens, stored only as SHA-256 digests. Tokens are rotated on
-- every use; presenting an already-rotated token is treated as theft and
-- revokes the entire family.
-- ---------------------------------------------------------------------------
CREATE TABLE refresh_tokens (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  family_id       uuid        NOT NULL,
  token_hash      text        NOT NULL UNIQUE,
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  revoked_reason  text,
  replaced_by_id  uuid        REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  user_agent      text,
  ip_address      inet,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX refresh_tokens_user_idx    ON refresh_tokens (user_id);
CREATE INDEX refresh_tokens_family_idx  ON refresh_tokens (family_id) WHERE revoked_at IS NULL;
CREATE INDEX refresh_tokens_expires_idx ON refresh_tokens (expires_at);

-- ---------------------------------------------------------------------------
-- files
-- ---------------------------------------------------------------------------
CREATE TYPE file_visibility AS ENUM ('private', 'public');
CREATE TYPE file_status     AS ENUM ('uploading', 'ready', 'failed');

CREATE TABLE files (
  id                 uuid            PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           uuid            NOT NULL REFERENCES users (id) ON DELETE CASCADE,

  -- Where the bytes live. The key is server-generated and never derived from
  -- user input, which removes path traversal and key-collision concerns.
  storage_driver     text            NOT NULL,
  storage_key        text            NOT NULL,

  original_name      text            NOT NULL,
  extension          text,
  mime_type          text            NOT NULL,
  size_bytes         bigint          NOT NULL CHECK (size_bytes >= 0),
  checksum_sha256    char(64)        NOT NULL,

  visibility         file_visibility NOT NULL DEFAULT 'private',
  -- Unguessable slug for the public share URL. Rotated whenever the file is
  -- made private again, so old links cannot be resurrected.
  public_slug        text            UNIQUE,
  public_expires_at  timestamptz,

  status             file_status     NOT NULL DEFAULT 'ready',
  download_count     bigint          NOT NULL DEFAULT 0 CHECK (download_count >= 0),
  last_downloaded_at timestamptz,

  created_at         timestamptz     NOT NULL DEFAULT now(),
  updated_at         timestamptz     NOT NULL DEFAULT now(),

  CONSTRAINT files_public_requires_slug
    CHECK (visibility <> 'public' OR public_slug IS NOT NULL)
);

CREATE UNIQUE INDEX files_storage_object_key ON files (storage_driver, storage_key);
-- Keyset pagination over the owner's dashboard: ORDER BY created_at DESC, id DESC.
CREATE INDEX files_owner_created_idx ON files (owner_id, created_at DESC, id DESC);
-- Case-insensitive name search scoped to an owner.
CREATE INDEX files_owner_name_idx ON files (owner_id, lower(original_name));

CREATE TRIGGER files_set_updated_at
  BEFORE UPDATE ON files
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------------------
-- storage_gc_queue
--
-- Deleting a file touches two systems that cannot share a transaction: Postgres
-- and the blob store. We commit the row deletion first (so the user never sees
-- a file they cannot open), then delete the object. If the object delete fails,
-- the key lands here and is retried by the sweeper instead of leaking silently.
-- ---------------------------------------------------------------------------
CREATE TABLE storage_gc_queue (
  id               bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  storage_driver   text        NOT NULL,
  storage_key      text        NOT NULL,
  attempts         integer     NOT NULL DEFAULT 0,
  last_error       text,
  next_attempt_at  timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (storage_driver, storage_key)
);

CREATE INDEX storage_gc_queue_due_idx ON storage_gc_queue (next_attempt_at);
