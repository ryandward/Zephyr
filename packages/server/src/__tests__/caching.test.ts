/**
 * What the browser may keep, and when the service stands behind it. A file at a commit never changes,
 * so the browser keeps the reply; but the reply is the service's reading of that file, so the browser
 * asks before using its copy, and only the build that made the copy confirms it.
 */
import { DatabaseSync } from 'node:sqlite';
import { ErrorBody, FileView, must } from '@zephyr/shared';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import type { Fetch } from '../github/client.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  accountsOver,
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

/** One build of the service, started at one moment, with its owner signed in. */
const build = async (
  fetch: Fetch,
  startedAt: Date,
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
      startedAt,
    }),
    cookie: sessionCookie(sessionId),
  };
};

const ask = (base: string, path: string, sent: ReadonlyArray<Header>): Promise<Response> => {
  const headers = new Headers();
  sent.forEach(([name, value]) => headers.set(name, value));
  return fetch(`${base}${path}`, { headers });
};

const validatorOf = (reply: Response): string =>
  must(reply.headers.get('etag'), 'the reply carries no validator');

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

describe("the browser's copy of a file at a commit", () => {
  it('is kept but never used unasked, and is confirmed without asking GitHub again', async () => {
    const spy = spying(replay(github(SHA_A)));
    const { app, cookie } = await build(spy.fetch, CLOCK);
    await withServer(app, async (base) => {
      const first = await ask(base, FILE, [cookie]);
      expect(first.status).toBe(200);
      expect(first.headers.get('cache-control')).toBe('private, no-cache');
      expect(FileView.parse(await first.json())).toMatchObject({ body: 'text', path: 'main.nf' });
      expect(spy.calls()).toHaveLength(1);

      const again = await ask(base, FILE, [cookie].concat(checking(validatorOf(first))));
      expect(again.status).toBe(304);
      expect(await again.text()).toBe('');
      // The service answered from the validator. GitHub heard nothing of the second request.
      expect(spy.calls()).toHaveLength(1);

      // The tree at the same commit is a different reply, so one validator does not confirm the other.
      const tree = await ask(base, `${AT_A}/tree`, [cookie].concat(checking(validatorOf(first))));
      expect(tree.status).toBe(200);

      // A person who forces a reload asks for a fresh reply, and gets one.
      const forced = await ask(base, FILE, [
        cookie,
        ['if-none-match', validatorOf(first)],
        ['cache-control', 'no-cache'],
      ]);
      expect(forced.status).toBe(200);
    });
  });

  it('is not honoured when an earlier build of the service handed it out', async () => {
    // Yesterday's build answered the browser, and the browser kept the reply with its validator.
    const earlier = await build(replay(github(SHA_A)), CLOCK);
    const kept = await withServer(earlier.app, async (base) =>
      validatorOf(await ask(base, FILE, [earlier.cookie])),
    );

    // The control: the build that made the copy confirms it, asked exactly this way.
    await withServer(earlier.app, async (base) => {
      const confirmed = await ask(base, FILE, [earlier.cookie].concat(checking(kept)));
      expect(confirmed.status).toBe(304);
    });

    // The service restarts on new code, which may read the same file differently. The browser sends
    // back what it kept.
    const spy = spying(replay(github(SHA_A)));
    const restarted = await build(spy.fetch, new Date(CLOCK.getTime() + 60_000));
    await withServer(restarted.app, async (base) => {
      const reply = await ask(base, FILE, [restarted.cookie].concat(checking(kept)));
      expect(reply.status).toBe(200);
      expect(FileView.options[0].parse(await reply.json()).kind).toMatchObject({ use: 'import' });
      expect(spy.calls()).toHaveLength(1);

      // The validator Express made from a reply's bytes, which is what a browser holds from the
      // builds before this one, is refused the same way.
      const older = await ask(
        base,
        FILE,
        [restarted.cookie].concat(checking('W/"4b03-wWxZk1J0nAq3cXHh0k0b2oQmC1E"')),
      );
      expect(older.status).toBe(200);
    });
  });

  it('is never confirmed to a caller with no session, whatever validator they send', async () => {
    const { app, cookie } = await build(replay(github(SHA_A)), CLOCK);
    await withServer(app, async (base) => {
      const validator = validatorOf(await ask(base, FILE, [cookie]));
      // The control: with the session, this same check is confirmed.
      expect((await ask(base, FILE, [cookie].concat(checking(validator)))).status).toBe(304);
      const stranger = await ask(base, FILE, checking(validator));
      expect(stranger.status).toBe(401);
      expect(ErrorBody.parse(await stranger.json()).error).toEqual({ reason: 'unauthenticated' });
    });
  });
});
