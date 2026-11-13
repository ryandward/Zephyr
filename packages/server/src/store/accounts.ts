/**
 * The only module that reads or writes the `github_credentials` and `sessions` tables. It keeps one
 * pair of GitHub tokens per signed-in owner and one row per browser they signed in from, and it is
 * the only code in the service that ever holds a token in the clear.
 *
 * Nothing here is a system of record. A token is something GitHub hands out again when the person
 * signs in again, and a saved pipeline version is a commit SHA that needs no token, so both tables can
 * be emptied at any time and all it costs is one more sign-in.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { fail, ok, orFail, OwnerId, type ApiError, type Result } from '@zephyr/shared';
import { z } from 'zod';
import type { Refused } from '../github/login.js';
import { AccessToken, RefreshToken, type Tokens } from '../github/tokens.js';
import { Principal } from '../principal.js';
import type { Sealer } from '../seal.js';

/**
 * A session row belongs to a credentials row, so deleting an owner's credentials signs out every
 * browser of theirs in the same statement. Token columns hold sealed bytes; a session is stored as
 * the SHA-256 of its id, so nothing in the file is a value a browser or GitHub would accept.
 */
const SCHEMA = `
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS github_credentials (
    owner_id           TEXT PRIMARY KEY,
    access_token       BLOB NOT NULL,
    access_expires_at  INTEGER NOT NULL,
    refresh_token      BLOB NOT NULL,
    refresh_expires_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS sessions (
    id_hash    TEXT PRIMARY KEY,
    owner_id   TEXT NOT NULL REFERENCES github_credentials (owner_id) ON DELETE CASCADE,
    login      TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  ) STRICT;
`;

/** How long a browser stays signed in. */
export const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * An access token this close to its expiry is replaced before it is handed out, so the token a
 * request starts with outlives every GitHub call that request goes on to make.
 */
const FRESH_MS = 5 * 60 * 1000;

/** What the session cookie carries: 32 random bytes in base64url. */
export const SessionId = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/)
  .brand<'SessionId'>();
export type SessionId = z.infer<typeof SessionId>;

type Unauthenticated = Extract<ApiError, { reason: 'unauthenticated' }>;
const UNAUTHENTICATED: Unauthenticated = { reason: 'unauthenticated' };

const Credentials = z
  .object({
    owner_id: OwnerId,
    access_token: z.instanceof(Uint8Array),
    access_expires_at: z.number().int(),
    refresh_token: z.instanceof(Uint8Array),
    refresh_expires_at: z.number().int(),
  })
  .transform((row) => ({
    ownerId: row.owner_id,
    sealedAccessToken: row.access_token,
    accessExpiresAt: row.access_expires_at,
    sealedRefreshToken: row.refresh_token,
    refreshExpiresAt: row.refresh_expires_at,
  }));
type Credentials = z.infer<typeof Credentials>;

/** The primary key admits one row or none, and none means this owner is signed in nowhere. */
const CredentialsByOwner = z.union([
  z.tuple([Credentials]).transform(([row]): Result<Credentials, Unauthenticated> => ok(row)),
  z.tuple([]).transform((): Result<Credentials, Unauthenticated> => fail(UNAUTHENTICATED)),
]);

const Session = z
  .object({ owner_id: z.string(), login: z.string(), expires_at: z.number().int() })
  .transform((row) => ({
    principal: { ownerId: row.owner_id, login: row.login },
    expiresAt: row.expires_at,
  }))
  .pipe(z.object({ principal: Principal, expiresAt: z.number().int() }));
type Session = z.infer<typeof Session>;

/** One row or none, and none means the cookie names a session that was signed out or never existed. */
const SessionByHash = z.union([
  z.tuple([Session]).transform(([row]): Result<Session, Unauthenticated> => ok(row)),
  z.tuple([]).transform((): Result<Session, Unauthenticated> => fail(UNAUTHENTICATED)),
]);

export type AccountsDeps = {
  readonly sealer: Sealer;
  /** Trades a refresh token for the next pair at GitHub, which retires the old pair as it answers. */
  readonly refresh: (refreshToken: RefreshToken) => Promise<Result<Tokens, Refused>>;
  readonly now: () => Date;
};

export type Accounts = {
  /** Records a completed login: the owner's tokens, sealed, and a session for this browser. */
  readonly signIn: (principal: Principal, tokens: Tokens) => Promise<SessionId>;
  /** Who a session id belongs to, unless it has expired or was signed out. */
  readonly principal: (sessionId: SessionId) => Promise<Result<Principal, Unauthenticated>>;
  /**
   * An access token for the owner that stays good for the length of a request. A token close to its
   * expiry is refreshed first, once, however many requests ask while that refresh is under way.
   */
  readonly accessToken: (ownerId: OwnerId) => Promise<Result<AccessToken, Unauthenticated>>;
  /** Ends one browser's session, and forgets the owner's tokens when it was their last one. */
  readonly signOut: (sessionId: SessionId) => Promise<void>;
};

const NOT_RUNNING = { refresh: 'not_running' } as const;

const accessContext = (ownerId: OwnerId): string => `${ownerId}/access_token`;
const refreshContext = (ownerId: OwnerId): string => `${ownerId}/refresh_token`;

const hashOf = (sessionId: SessionId): string =>
  createHash('sha256').update(sessionId).digest('hex');

export const openAccounts = (db: DatabaseSync, deps: AccountsDeps): Accounts => {
  db.exec(SCHEMA);
  const upsertCredentials = db.prepare(`
    INSERT INTO github_credentials
      (owner_id, access_token, access_expires_at, refresh_token, refresh_expires_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (owner_id) DO UPDATE SET
      access_token = excluded.access_token,
      access_expires_at = excluded.access_expires_at,
      refresh_token = excluded.refresh_token,
      refresh_expires_at = excluded.refresh_expires_at
  `);
  const rotateCredentials = db.prepare(`
    UPDATE github_credentials
    SET access_token = ?, access_expires_at = ?, refresh_token = ?, refresh_expires_at = ?
    WHERE owner_id = ?
  `);
  const credentialsByOwner = db.prepare(`SELECT * FROM github_credentials WHERE owner_id = ?`);
  const forgetOwner = db.prepare(`DELETE FROM github_credentials WHERE owner_id = ?`);
  const forgetOwnersWithoutSessions = db.prepare(`
    DELETE FROM github_credentials WHERE owner_id NOT IN (SELECT owner_id FROM sessions)
  `);
  const insertSession = db.prepare(`
    INSERT INTO sessions (id_hash, owner_id, login, expires_at) VALUES (?, ?, ?, ?)
  `);
  const sessionByHash = db.prepare(`
    SELECT owner_id, login, expires_at FROM sessions WHERE id_hash = ?
  `);
  const deleteSession = db.prepare(`DELETE FROM sessions WHERE id_hash = ?`);
  const deleteExpiredSessions = db.prepare(`DELETE FROM sessions WHERE expires_at <= ?`);

  /** Runs every statement of `run` or none of them. */
  const atomically = <T>(run: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = run();
      db.exec('COMMIT');
      return value;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  };

  /**
   * The refreshes under way, one per owner at most. GitHub retires a refresh token the moment it is
   * used, so a second exchange of the same token would be refused and would sign the owner out:
   * every request that finds one running waits for it instead of starting its own.
   */
  const refreshing = new Map<OwnerId, Promise<Result<AccessToken, Unauthenticated>>>();

  /**
   * Trades the owner's refresh token for the next pair and stores it. When GitHub refuses, the grant
   * is gone (revoked, or spent by an exchange whose reply never arrived), so the owner's credentials
   * and every session of theirs go with it.
   */
  const refresh = async (
    ownerId: OwnerId,
    refreshToken: RefreshToken,
  ): Promise<Result<AccessToken, Unauthenticated>> => {
    const next = await deps.refresh(refreshToken);
    if (!next.ok) {
      forgetOwner.run(ownerId);
      return fail(UNAUTHENTICATED);
    }
    // An UPDATE and not an upsert: an owner who signed out while GitHub was answering stays signed out.
    rotateCredentials.run(
      deps.sealer.seal(accessContext(ownerId), next.value.accessToken),
      next.value.accessExpiresAt,
      deps.sealer.seal(refreshContext(ownerId), next.value.refreshToken),
      next.value.refreshExpiresAt,
      ownerId,
    );
    return ok(next.value.accessToken);
  };

  return {
    signIn: async (principal, tokens) => {
      const sessionId = SessionId.parse(randomBytes(32).toString('base64url'));
      const now = deps.now().getTime();
      atomically(() => {
        deleteExpiredSessions.run(now);
        upsertCredentials.run(
          principal.ownerId,
          deps.sealer.seal(accessContext(principal.ownerId), tokens.accessToken),
          tokens.accessExpiresAt,
          deps.sealer.seal(refreshContext(principal.ownerId), tokens.refreshToken),
          tokens.refreshExpiresAt,
        );
        insertSession.run(hashOf(sessionId), principal.ownerId, principal.login, now + SESSION_MS);
        forgetOwnersWithoutSessions.run();
      });
      return sessionId;
    },

    principal: async (sessionId) => {
      const session = SessionByHash.parse(sessionByHash.all(hashOf(sessionId)));
      if (!session.ok) return session;
      return session.value.expiresAt > deps.now().getTime()
        ? ok(session.value.principal)
        : fail(UNAUTHENTICATED);
    },

    // Nothing is awaited between reading the row and registering the refresh, so two requests for
    // one owner can never both find no refresh running.
    accessToken: async (ownerId) => {
      const held = CredentialsByOwner.parse(credentialsByOwner.all(ownerId));
      if (!held.ok) return held;
      const now = deps.now().getTime();
      if (held.value.accessExpiresAt - now > FRESH_MS) {
        return ok(
          AccessToken.parse(deps.sealer.open(accessContext(ownerId), held.value.sealedAccessToken)),
        );
      }
      if (held.value.refreshExpiresAt <= now) {
        forgetOwner.run(ownerId);
        return fail(UNAUTHENTICATED);
      }
      const running = orFail(refreshing.get(ownerId), NOT_RUNNING);
      if (running.ok) return running.value;
      const started = refresh(
        ownerId,
        RefreshToken.parse(deps.sealer.open(refreshContext(ownerId), held.value.sealedRefreshToken)),
      ).finally(() => refreshing.delete(ownerId));
      refreshing.set(ownerId, started);
      return started;
    },

    signOut: async (sessionId) =>
      atomically(() => {
        deleteSession.run(hashOf(sessionId));
        forgetOwnersWithoutSessions.run();
      }),
  };
};
