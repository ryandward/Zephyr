/**
 * The only module that reads or writes the `github_credentials` and `sessions` tables. It keeps one
 * pair of GitHub tokens per signed-in owner and one row per browser they signed in from, and it is
 * the only code in the service that ever holds a token in the clear.
 *
 * Nothing here is a system of record. A token is something GitHub hands out again when the person
 * signs in again, and a saved pipeline version is a commit SHA that needs no token, so both tables can
 * be emptied at any time and all it costs is one more sign-in.
 *
 * @module
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { fail, ok, orFail, OwnerId, type ApiError, type Result } from '@zephyr/shared';
import { z } from 'zod';
import type { UnexpectedReply } from '../failure.js';
import type { NoGrant } from '../github/login.js';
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

/** Nobody is signed in: no session, a session that ended, or a grant GitHub no longer honours. */
export type Unauthenticated = Extract<ApiError, { reason: 'unauthenticated' }>;
const UNAUTHENTICATED: Unauthenticated = { reason: 'unauthenticated' };

/**
 * Why an owner has no token to read GitHub with. They are signed in nowhere, or GitHub gave no
 * verdict on the refresh token they hold, which leaves them signed in and this one request unanswered.
 */
export type NoToken = Unauthenticated | UnexpectedReply;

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
  readonly refresh: (refreshToken: RefreshToken) => Promise<Result<Tokens, NoGrant>>;
  readonly now: () => Date;
};

export type Accounts = {
  /** Records a completed login: the owner's tokens, sealed, and a session for this browser. */
  readonly signIn: (principal: Principal, tokens: Tokens) => Promise<SessionId>;
  /** Who a session id belongs to, unless it has expired or was signed out. */
  readonly principal: (sessionId: SessionId) => Promise<Result<Principal, Unauthenticated>>;
  /**
   * An access token for the owner that stays good for the length of a request. A token close to its
   * expiry is refreshed first, once in this process however many requests ask while that refresh is
   * under way.
   */
  readonly accessToken: (ownerId: OwnerId) => Promise<Result<AccessToken, NoToken>>;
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
  const credentialsByOwner = db.prepare(`SELECT * FROM github_credentials WHERE owner_id = ?`);
  // The two writes that follow a read name the row that was read, by the sealed refresh token it
  // held. Every sign-in seals its tokens afresh, so a row a sign-in has since replaced holds other
  // bytes, and neither statement touches it.
  const rotateCredentials = db.prepare(`
    UPDATE github_credentials
    SET access_token = ?, access_expires_at = ?, refresh_token = ?, refresh_expires_at = ?
    WHERE owner_id = ? AND refresh_token = ?
  `);
  const forgetCredentials = db.prepare(`
    DELETE FROM github_credentials WHERE owner_id = ? AND refresh_token = ?
  `);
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
   * The token lookups under way in this process, one per owner at most. GitHub retires a refresh
   * token the moment it is used, so a second exchange of the same token would be refused: a request
   * that finds a lookup running waits for it instead of starting its own.
   */
  const refreshing = new Map<OwnerId, Promise<Result<AccessToken, NoToken>>>();

  /**
   * A token for the owner's credentials as the table holds them right now: the stored one while it is
   * fresh, and otherwise whatever refreshing that row comes to.
   */
  const current = (ownerId: OwnerId): Promise<Result<AccessToken, NoToken>> => {
    const held = CredentialsByOwner.parse(credentialsByOwner.all(ownerId));
    if (!held.ok) return Promise.resolve(held);
    const now = deps.now().getTime();
    if (held.value.accessExpiresAt - now > FRESH_MS) {
      return Promise.resolve(
        ok(AccessToken.parse(deps.sealer.open(accessContext(ownerId), held.value.sealedAccessToken))),
      );
    }
    if (held.value.refreshExpiresAt <= now) {
      forgetCredentials.run(ownerId, held.value.sealedRefreshToken);
      return Promise.resolve(fail(UNAUTHENTICATED));
    }
    return refresh(held.value);
  };

  /**
   * Trades the refresh token of the row it was given for the next pair. GitHub takes its time, and the
   * owner can sign in again or sign out meanwhile, so what comes back is applied only to that same
   * row. A refusal means the grant behind that row is gone (revoked, or spent by an exchange whose
   * reply never arrived): the row goes, and every session of the owner goes with it. A row that is no
   * longer the one that was read is left exactly as it is. Either way the answer is then read from
   * the table as it stands, so the caller gets the owner's present credentials or learns there are none.
   *
   * An answer GitHub was not expected to give is no verdict on the grant, so nothing is forgotten on
   * the strength of it: the row stays, and the caller learns that this request has no token.
   */
  const refresh = async (held: Credentials): Promise<Result<AccessToken, NoToken>> => {
    const next = await deps.refresh(
      RefreshToken.parse(
        deps.sealer.open(refreshContext(held.ownerId), held.sealedRefreshToken),
      ),
    );
    if (!next.ok) {
      switch (next.error.grant) {
        case 'refused':
          forgetCredentials.run(held.ownerId, held.sealedRefreshToken);
          return current(held.ownerId);
        case 'unexpected':
          return fail({ reason: 'unexpected_reply', detail: next.error.detail });
      }
    }
    const stored = rotateCredentials.run(
      deps.sealer.seal(accessContext(held.ownerId), next.value.accessToken),
      next.value.accessExpiresAt,
      deps.sealer.seal(refreshContext(held.ownerId), next.value.refreshToken),
      next.value.refreshExpiresAt,
      held.ownerId,
      held.sealedRefreshToken,
    );
    return Number(stored.changes) === 1 ? ok(next.value.accessToken) : current(held.ownerId);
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

    // Nothing is awaited between finding no lookup running and registering this one, so two requests
    // for one owner in this process can never both start a refresh.
    accessToken: async (ownerId) => {
      const running = orFail(refreshing.get(ownerId), NOT_RUNNING);
      if (running.ok) return running.value;
      const started = current(ownerId).finally(() => refreshing.delete(ownerId));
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
