/**
 * What the credential store promises: a copy of its tables is worth nothing, a sealed token cannot be
 * moved to another owner, a stale token is refreshed exactly once, and a grant GitHub no longer
 * honours takes every session of its owner with it.
 */
import { createSecretKey } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fail, ok, type Result } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { NoGrant, Refused } from '../github/login.js';
import { Tokens, type RefreshToken } from '../github/tokens.js';
import { Principal } from '../principal.js';
import { sealerOf } from '../seal.js';
import { openAccounts, SESSION_MS, type Accounts } from './accounts.js';

const HOUR_MS = 60 * 60 * 1000;
const SIGNED_IN_AT = new Date('2026-11-13T20:00:00.000Z');
/** Eight hours on, which is when the access token issued at sign-in runs out. */
const EXPIRED_AT = new Date(SIGNED_IN_AT.getTime() + 8 * HOUR_MS);

const ALICE = Principal.parse({ ownerId: 'github:1001', login: 'alice' });
const BOB = Principal.parse({ ownerId: 'github:2002', login: 'bob' });

const tokens = (name: string, issuedAt: Date): Tokens =>
  Tokens.parse({
    accessToken: `ghu_${name}`,
    accessExpiresAt: issuedAt.getTime() + 8 * HOUR_MS,
    refreshToken: `ghr_${name}`,
    refreshExpiresAt: issuedAt.getTime() + 183 * 24 * HOUR_MS,
  });

const ALICE_FIRST = tokens('alice_first', SIGNED_IN_AT);
const ALICE_SECOND = tokens('alice_second', EXPIRED_AT);
const BOB_FIRST = tokens('bob_first', SIGNED_IN_AT);

const SEALER = sealerOf(createSecretKey(Buffer.alloc(32, 7)));
const UNAUTHENTICATED = fail({ reason: 'unauthenticated' });

type Refresh = (refreshToken: RefreshToken) => Promise<Result<Tokens, NoGrant>>;

/** For a test in which no token is due: asking GitHub for a new pair fails the test. */
const neverAsked: Refresh = (refreshToken) =>
  Promise.reject(new Error(`the store asked GitHub to refresh ${refreshToken}`));

/** The store over one database, at one moment. A later moment is a second store over the same database. */
const accountsAt = (db: DatabaseSync, at: Date, refresh: Refresh): Accounts =>
  openAccounts(db, { sealer: SEALER, refresh, now: () => at });

/** The one credentials row a test with one owner leaves behind, as the file holds it. */
const OnlyCredentials = z.tuple([
  z.object({ access_token: z.instanceof(Uint8Array), refresh_token: z.instanceof(Uint8Array) }),
]);
const SessionHashes = z.array(z.object({ id_hash: z.string() })).readonly();
/** A count comes back as one row, and the number in it is all a test reads. */
const Count = z.tuple([z.object({ rows: z.number() })]).transform(([counted]) => counted.rows);

const credentialRows = (db: DatabaseSync): number =>
  Count.parse(db.prepare('SELECT count(*) AS rows FROM github_credentials').all());

const sessionHashes = (db: DatabaseSync): ReadonlyArray<string> =>
  SessionHashes.parse(db.prepare('SELECT id_hash FROM sessions').all()).map((row) => row.id_hash);

describe('the credential store', () => {
  it('holds nothing a copy of the database could be used with', async () => {
    const db = new DatabaseSync(':memory:');
    const accounts = accountsAt(db, SIGNED_IN_AT, neverAsked);
    const sessionId = await accounts.signIn(ALICE, ALICE_FIRST);

    const [sealed] = OnlyCredentials.parse(
      db.prepare('SELECT access_token, refresh_token FROM github_credentials').all(),
    );
    // The control: these columns really are the two tokens. Opened with the key, under the owner
    // and column they were sealed for, they read back exactly.
    expect(SEALER.open('github:1001/access_token', sealed.access_token)).toBe('ghu_alice_first');
    expect(SEALER.open('github:1001/refresh_token', sealed.refresh_token)).toBe('ghr_alice_first');

    // Without the key, neither column holds a byte sequence GitHub would accept. Read one character
    // to a byte, the two columns are text a token would show up in if its bytes were there.
    const stored = Buffer.concat([sealed.access_token, sealed.refresh_token]).toString('latin1');
    expect(stored).not.toContain('ghu_alice_first');
    expect(stored).not.toContain('ghr_alice_first');

    // The session row is a hash, so it is not a value the service would accept as a cookie either.
    expect(sessionHashes(db).map((hash) => hash.includes(sessionId))).toEqual([false]);
    expect(await accounts.principal(sessionId)).toEqual(ok(ALICE));
  });

  it('cannot read a sealed token once it is moved to another owner or another column', async () => {
    const db = new DatabaseSync(':memory:');
    const accounts = accountsAt(db, SIGNED_IN_AT, neverAsked);
    await accounts.signIn(ALICE, ALICE_FIRST);
    await accounts.signIn(BOB, BOB_FIRST);
    // The control: each owner reads their own token before anything is moved.
    expect(await accounts.accessToken(ALICE.ownerId)).toEqual(ok('ghu_alice_first'));
    expect(await accounts.accessToken(BOB.ownerId)).toEqual(ok('ghu_bob_first'));

    // Someone with write access to the file gives Bob the bytes of Alice's token.
    db.exec(`
      UPDATE github_credentials
      SET access_token = (SELECT access_token FROM github_credentials WHERE owner_id = 'github:1001')
      WHERE owner_id = 'github:2002'
    `);
    await expect(accounts.accessToken(BOB.ownerId)).rejects.toThrow();

    // And swaps Alice's own two columns, so the token that mints tokens would go out as a bearer.
    db.exec(`
      UPDATE github_credentials SET access_token = refresh_token WHERE owner_id = 'github:1001'
    `);
    await expect(accounts.accessToken(ALICE.ownerId)).rejects.toThrow();
  });

  it('refreshes a stale token once, however many requests find it stale', async () => {
    const db = new DatabaseSync(':memory:');
    await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);

    const asked: RefreshToken[] = [];
    const github = Promise.withResolvers<Result<Tokens, Refused>>();
    const later = accountsAt(db, EXPIRED_AT, (refreshToken) => {
      asked.push(refreshToken);
      return github.promise;
    });

    // Three requests arrive on three turns of the event loop while GitHub has not answered the first.
    const first = later.accessToken(ALICE.ownerId);
    await nextTurn();
    const second = later.accessToken(ALICE.ownerId);
    await nextTurn();
    const third = later.accessToken(ALICE.ownerId);
    github.resolve(ok(ALICE_SECOND));

    expect(await Promise.all([first, second, third])).toEqual([
      ok('ghu_alice_second'),
      ok('ghu_alice_second'),
      ok('ghu_alice_second'),
    ]);
    // GitHub retires a refresh token when it is used, so a second exchange of it would have been refused.
    expect(asked).toEqual(['ghr_alice_first']);

    // The new pair was stored: the next request reads it and has nothing to ask GitHub.
    expect(await accountsAt(db, EXPIRED_AT, neverAsked).accessToken(ALICE.ownerId)).toEqual(
      ok('ghu_alice_second'),
    );
  });

  it('does not let an old refresh that GitHub refuses take a newer sign-in with it', async () => {
    const db = new DatabaseSync(':memory:');
    await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);

    const github = Promise.withResolvers<Result<Tokens, Refused>>();
    const later = accountsAt(db, EXPIRED_AT, () => github.promise);

    // A request finds the token stale and starts a refresh. While GitHub has not answered, Alice
    // signs in again from another browser, which replaces her credentials.
    const waiting = later.accessToken(ALICE.ownerId);
    await nextTurn();
    const signedInAgain = await later.signIn(ALICE, ALICE_SECOND);

    // GitHub then refuses the token the refresh had read. That token's grant is gone; hers is not.
    github.resolve(fail({ grant: 'refused' } as const));

    // The waiting request ends with the credentials Alice holds now.
    expect(await waiting).toEqual(ok('ghu_alice_second'));
    expect(await later.principal(signedInAgain)).toEqual(ok(ALICE));
    expect(await accountsAt(db, EXPIRED_AT, neverAsked).accessToken(ALICE.ownerId)).toEqual(
      ok('ghu_alice_second'),
    );
    expect(credentialRows(db)).toBe(1);
  });

  it('does not let an old refresh that succeeds overwrite a newer sign-in', async () => {
    const db = new DatabaseSync(':memory:');
    await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);

    const github = Promise.withResolvers<Result<Tokens, Refused>>();
    const later = accountsAt(db, EXPIRED_AT, () => github.promise);
    const waiting = later.accessToken(ALICE.ownerId);
    await nextTurn();
    await later.signIn(ALICE, ALICE_SECOND);

    // GitHub answers the old exchange with a pair of its own. The sign-in's pair is the newer one.
    github.resolve(ok(tokens('alice_from_the_old_refresh', EXPIRED_AT)));

    expect(await waiting).toEqual(ok('ghu_alice_second'));
    expect(await accountsAt(db, EXPIRED_AT, neverAsked).accessToken(ALICE.ownerId)).toEqual(
      ok('ghu_alice_second'),
    );
  });

  it('leaves an owner signed out when they sign out while a refresh is under way', async () => {
    const db = new DatabaseSync(':memory:');
    const only = await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);

    const github = Promise.withResolvers<Result<Tokens, Refused>>();
    const later = accountsAt(db, EXPIRED_AT, () => github.promise);
    const waiting = later.accessToken(ALICE.ownerId);
    await nextTurn();
    await later.signOut(only);
    github.resolve(ok(ALICE_SECOND));

    // The pair GitHub issued has no row to go into, and nothing brings one back.
    expect(await waiting).toEqual(UNAUTHENTICATED);
    expect(credentialRows(db)).toBe(0);
  });

  it('signs the owner out of every browser when GitHub refuses the refresh token', async () => {
    const db = new DatabaseSync(':memory:');
    const accounts = accountsAt(db, SIGNED_IN_AT, neverAsked);
    const laptop = await accounts.signIn(ALICE, ALICE_FIRST);
    const desktop = await accounts.signIn(ALICE, ALICE_FIRST);
    const bob = await accounts.signIn(BOB, BOB_FIRST);
    expect(await accounts.principal(laptop)).toEqual(ok(ALICE));
    expect(await accounts.principal(desktop)).toEqual(ok(ALICE));

    // Alice revoked the grant at GitHub, so the refresh token is dead when her access token runs out.
    const later = accountsAt(db, EXPIRED_AT, async (refreshToken) =>
      refreshToken === ALICE_FIRST.refreshToken
        ? fail({ grant: 'refused' } as const)
        : ok(tokens('bob_second', EXPIRED_AT)),
    );
    expect(await later.accessToken(ALICE.ownerId)).toEqual(UNAUTHENTICATED);
    expect(await later.principal(laptop)).toEqual(UNAUTHENTICATED);
    expect(await later.principal(desktop)).toEqual(UNAUTHENTICATED);

    // Bob's grant is his own: his session and his tokens are untouched.
    expect(await later.principal(bob)).toEqual(ok(BOB));
    expect(await later.accessToken(BOB.ownerId)).toEqual(ok('ghu_bob_second'));
    expect(credentialRows(db)).toBe(1);
  });

  it('forgets nothing when GitHub gives no verdict on the refresh token', async () => {
    const db = new DatabaseSync(':memory:');
    const session = await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);

    // GitHub is failing when Alice's access token runs out. The exchange gets a 502, which says
    // nothing about her grant, where a refusal would have said it is gone.
    const failing = accountsAt(db, EXPIRED_AT, async () =>
      fail({ grant: 'unexpected', detail: 'GitHub answered 502 to the token exchange' } as const),
    );
    expect(await failing.accessToken(ALICE.ownerId)).toEqual(
      fail({ reason: 'unexpected_reply', detail: 'GitHub answered 502 to the token exchange' }),
    );

    // She is still signed in, and the refresh token she holds was not thrown away: once GitHub
    // answers again, that same token is the one exchanged.
    expect(await failing.principal(session)).toEqual(ok(ALICE));
    const asked: RefreshToken[] = [];
    const recovered = accountsAt(db, EXPIRED_AT, async (refreshToken) => {
      asked.push(refreshToken);
      return ok(ALICE_SECOND);
    });
    expect(await recovered.accessToken(ALICE.ownerId)).toEqual(ok('ghu_alice_second'));
    expect(asked).toEqual(['ghr_alice_first']);
  });

  it("keeps an owner's tokens until their last browser signs out, and no longer", async () => {
    const db = new DatabaseSync(':memory:');
    const accounts = accountsAt(db, SIGNED_IN_AT, neverAsked);
    const laptop = await accounts.signIn(ALICE, ALICE_FIRST);
    const desktop = await accounts.signIn(ALICE, ALICE_FIRST);

    await accounts.signOut(laptop);
    expect(await accounts.principal(laptop)).toEqual(UNAUTHENTICATED);
    expect(await accounts.principal(desktop)).toEqual(ok(ALICE));
    expect(await accounts.accessToken(ALICE.ownerId)).toEqual(ok('ghu_alice_first'));

    await accounts.signOut(desktop);
    expect(await accounts.principal(desktop)).toEqual(UNAUTHENTICATED);
    expect(await accounts.accessToken(ALICE.ownerId)).toEqual(UNAUTHENTICATED);
    expect(credentialRows(db)).toBe(0);
  });

  it('stops honouring a session at the end of its thirty days', async () => {
    const db = new DatabaseSync(':memory:');
    const sessionId = await accountsAt(db, SIGNED_IN_AT, neverAsked).signIn(ALICE, ALICE_FIRST);
    const lastMoment = new Date(SIGNED_IN_AT.getTime() + SESSION_MS - 1);
    const afterwards = new Date(SIGNED_IN_AT.getTime() + SESSION_MS);

    expect(await accountsAt(db, lastMoment, neverAsked).principal(sessionId)).toEqual(ok(ALICE));
    expect(await accountsAt(db, afterwards, neverAsked).principal(sessionId)).toEqual(
      UNAUTHENTICATED,
    );

    // The next sign-in by anyone sweeps the expired row out, and Alice's tokens with it.
    const before = sessionHashes(db);
    await accountsAt(db, afterwards, neverAsked).signIn(BOB, tokens('bob_later', afterwards));
    expect(sessionHashes(db)).toHaveLength(1);
    expect(sessionHashes(db)).not.toEqual(before);
    expect(credentialRows(db)).toBe(1);
    expect(await accountsAt(db, afterwards, neverAsked).accessToken(ALICE.ownerId)).toEqual(
      UNAUTHENTICATED,
    );
  });
});
