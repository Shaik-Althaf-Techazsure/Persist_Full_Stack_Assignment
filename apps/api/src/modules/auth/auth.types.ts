export interface UserRecord {
  id: string;
  email: string;
  displayName: string;
  tokenVersion: number;
  storageUsedBytes: number;
  createdAt: Date;
}

export interface UserWithSecret extends UserRecord {
  passwordHash: string;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  expiresAt: Date;
  revokedAt: Date | null;
}

/** Shape returned to clients — never includes hashes or the token version. */
export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  storage: {
    usedBytes: number;
    quotaBytes: number;
  };
}
