/**
 * What the browser may keep, and what a copy is worth. The browser keeps a reply and asks before
 * using it. The service answers that question the way it answers a first request, by asking GitHub
 * as the caller, so a copy saves a download and never stands in for GitHub's answer.
 */
import { DatabaseSync } from 'node:sqlite';
import { ErrorBody, FileView, TextFile } from '@zephyr/shared';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Fetch } from '../github/client.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  accountsOver,
  authorizationOf,
  CLOCK,
  github,
  loginOver,
  NF_CANARY,
  OWNER,
  PUBLIC,
  replay,
  serviceOver,
  sessionCookie,
  SHA_A,
  spying,
  TOKENS,
  withServer,
} from './support.js';

type Header = readonly [name: string, value: string];

const AT_A = `/api/connections/${PUBLIC}/repos/${NF_CANARY.owner}/${NF_CANARY.name}/commits/${SHA_A}`;
const FILE = `${AT_A}/file?path=main.nf`;

/** The service over one GitHub, with its owner signed in. */
const serving = async (
  fetch: Fetch,
): Promise<{ readonly app: Express; readonly cookie: Header }> => {
  const login = loginOver(fetch);
  const accounts = accountsOver(new DatabaseSync(':memory:'), login);
  const sessionId = await accounts.signIn(OWNER, TOKENS);
  return {
    app: serviceOver({
      repos: [NF_CANARY],
      fetch,
      login,
      accounts,
      versions: openPipelineVersions(new DatabaseSync(':memory:')),
      startedAt: CLOCK,
    }),
    cookie: sessionCookie(sessionId),
  };
};

const ask = (base: string, path: string, sent: ReadonlyArray<Header>): Promise<Response> => {
  const headers = new Headers();
  sent.forEach(([name, value]) => headers.set(name, value));
  return fetch(`${base}${path}`, { headers });
};

/** The headers of a reply a browser may keep a copy of. A reply that carries no validator does not fit. */
const Validated = z.object({ etag: z.string() });

const validatorOf = (reply: Response): string =>
  Validated.parse(Object.fromEntries(reply.headers)).etag;

/**
 * What a browser sends when it checks a copy it holds, which is what the GUI's `cache: 'no-cache'`
 * makes it do: the copy's validator, beside `max-age=0`. The second header is spelled out because
 * Node's `fetch`, given a validator alone, adds `cache-control: no-cache`, which asks for a fresh
 * reply whatever the validator says and is not what a browser sends here.
 */
const checking = (validator: string): ReadonlyArray<Header> => [
  ['if-none-match', validator],
  ['cache-control', 'max-age=0'],
];

/** The validator a browser holds for main.nf after reading it once from a service over recorded GitHub. */
const kept = async (): Promise<string> => {
  const first = await serving(replay(github(SHA_A)));
  return withServer(first.app, async (base) =>
    validatorOf(await ask(base, FILE, [first.cookie])),
  );
};

describe("the browser's copy of a file at a commit", () => {
  it('is confirmed only after GitHub has answered for that file again, as the caller', async () => {
    const spy = spying(replay(github(SHA_A)));
    const { app, cookie } = await serving(spy.fetch);
    await withServer(app, async (base) => {
      const first = await ask(base, FILE, [cookie]);
      expect(first.status).toBe(200);
      expect(Object.fromEntries(first.headers)).toMatchObject({
        'cache-control': 'private, no-cache',
      });
      expect(FileView.parse(await first.json())).toMatchObject({ body: 'text', path: 'main.nf' });
      expect(spy.calls()).toHaveLength(1);

      const again = await ask(base, FILE, [cookie].concat(checking(validatorOf(first))));
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
      // The copy was confirmed, and not on the service's say-so: GitHub was asked for the file a
      // second time, with the caller's own token.
      expect(spy.calls()).toHaveLength(2);
      expect(spy.calls().map(authorizationOf)).toEqual([
        `Bearer ${TOKENS.accessToken}`,
        `Bearer ${TOKENS.accessToken}`,
      ]);

      // A person who forces a reload asks for a fresh reply, and gets one.
      const forced = await ask(base, FILE, [
        cookie,
        ['if-none-match', validatorOf(first)],
        ['cache-control', 'no-cache'],
      ]);
      expect(forced.status).toBe(200);
    });
  });

  it('is not confirmed to a person whose access GitHub has since withdrawn', async () => {
    const validator = await kept();

    // The control: while GitHub still serves the file to this person, the copy is confirmed.
    const stillGranted = await serving(replay(github(SHA_A)));
    await withServer(stillGranted.app, async (base) => {
      const confirmed = await ask(base, FILE, [stillGranted.cookie].concat(checking(validator)));
      expect(confirmed.status).toBe(304);
    });

    // GitHub now answers this person the way it answers anyone who cannot see the repo.
    const withdrawn: Fetch = async () =>
      new Response('{"message":"Not Found","status":"404"}', {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    const revoked = await serving(withdrawn);
    await withServer(revoked.app, async (base) => {
      const refused = await ask(base, FILE, [revoked.cookie].concat(checking(validator)));
      expect(refused.status).toBe(404);
      expect(ErrorBody.parse(await refused.json()).error).toEqual({
        reason: 'not_found',
        resource: 'file',
      });
      expect(Object.fromEntries(refused.headers)).toMatchObject({ 'cache-control': 'no-store' });
    });
  });

  it('is replaced when the reply the service would send now is not the one the browser holds', async () => {
    const { app, cookie } = await serving(replay(github(SHA_A)));
    await withServer(app, async (base) => {
      // A validator from a reply with other bytes: a build that read the file differently, or a
      // build before this one, sent it.
      const stale = await ask(
        base,
        FILE,
        [cookie].concat(checking('W/"4b03-wWxZk1J0nAq3cXHh0k0b2oQmC1E"')),
      );
      expect(stale.status).toBe(200);
      expect(TextFile.parse(await stale.json()).kind).toMatchObject({ use: 'import' });

      // The tree at the same commit is a different reply, so the file's validator does not confirm it.
      const file = validatorOf(await ask(base, FILE, [cookie]));
      const tree = await ask(base, `${AT_A}/tree`, [cookie].concat(checking(file)));
      expect(tree.status).toBe(200);
    });
  });

  it('is never confirmed to a caller with no session, whatever validator they send', async () => {
    const validator = await kept();
    const { app, cookie } = await serving(replay(github(SHA_A)));
    await withServer(app, async (base) => {
      // The control: with the session, this same check is confirmed.
      expect((await ask(base, FILE, [cookie].concat(checking(validator)))).status).toBe(304);
      const stranger = await ask(base, FILE, checking(validator));
      expect(stranger.status).toBe(401);
      expect(ErrorBody.parse(await stranger.json()).error).toEqual({ reason: 'unauthenticated' });
    });
  });
});
