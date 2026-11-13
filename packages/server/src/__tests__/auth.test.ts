/**
 * Signing in, and what a session is worth. GitHub's half of the login is hand-written from its
 * documented replies, since recording a real one would mean committing a real person's tokens; the
 * repo reads behind it are the nf-canary recordings.
 */
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  Account,
  ErrorBody,
  must,
  PipelineVersionList,
  RefListing,
  RepoList,
  ResolvedRef,
  SavedVersion,
  Tree,
} from '@zephyr/shared';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import type { Fetch } from '../github/client.js';
import { Tokens } from '../github/tokens.js';
import type { Accounts } from '../store/accounts.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  accountsOver,
  appFor,
  appOver,
  authorizationOf,
  CLIENT_ID,
  CLIENT_SECRET,
  CLOCK,
  github,
  GRANTED,
  loginOver,
  NF_CANARY,
  OWNER,
  PUBLIC,
  PUBLIC_URL,
  REDIRECT_URI,
  replay,
  serviceOver,
  sessionCookie,
  SHA_A,
  signedOut,
  spying,
  TOKENS,
  untouchable,
  withApi,
  withServer,
  type Call,
  type Recorded,
  type Served,
} from './support.js';

const TOKEN_ENDPOINT = 'https://github.com/login/oauth/access_token';
const VIEWER = 'https://api.github.com/user';
const REPO = `/api/connections/${PUBLIC}/repos/${NF_CANARY.owner}/${NF_CANARY.name}`;
const VERSIONS = '/api/pipeline-versions';
const UNAUTHENTICATED = { reason: 'unauthenticated' };

/** The pair GitHub issues at the token endpoint, with the lifetimes its docs give: 8 hours and 6 months. */
const ISSUED = {
  access_token: 'ghu_issued',
  expires_in: 28800,
  refresh_token: 'ghr_issued',
  refresh_token_expires_in: 15897600,
  token_type: 'bearer',
  scope: '',
};

/**
 * GitHub with a login in front of it: the token endpoint answers whatever the test says it does,
 * `GET /user` says the token is octocat's, and every other URL is the nf-canary recording.
 */
const githubWith = (tokenEndpoint: () => Response): Fetch => {
  const repo = replay(github(SHA_A));
  return async (url, init) => {
    switch (url) {
      case TOKEN_ENDPOINT:
        return tokenEndpoint();
      case VIEWER:
        return Response.json({ id: 583231, login: 'octocat' });
      default:
        return repo(url, init);
    }
  };
};

const issuing = githubWith(() => Response.json(ISSUED));

const formOf = (call: Call): URLSearchParams => {
  switch (call.init.method) {
    case 'POST':
      return new URLSearchParams(call.init.body);
    case 'GET':
      throw new Error(`${call.url} was a GET, which sends no form`);
  }
};

const service = (
  fetch: Fetch,
  db: DatabaseSync,
): { readonly app: Express; readonly accounts: Accounts } => {
  const login = loginOver(fetch);
  const accounts = accountsOver(db, login);
  return {
    accounts,
    app: serviceOver({
      repos: [NF_CANARY],
      fetch,
      login,
      accounts,
      versions: openPipelineVersions(db),
      startedAt: CLOCK,
    }),
  };
};

/** The `Set-Cookie` line a reply sets for one cookie, attributes and all. */
const setCookie = (reply: Response, name: string): string =>
  must(
    reply.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)),
    `the reply sets no ${name} cookie`,
  );

/** What a browser sends back for the `Set-Cookie` lines it was given: each one's `name=value`. */
const carrying = (lines: ReadonlyArray<string>): Headers => {
  const headers = new Headers();
  lines.forEach((line) => headers.set('cookie', line.slice(0, line.indexOf(';'))));
  return headers;
};

/** Follows the sign-in link the way a browser does, and returns where GitHub is asked and the cookie that was set. */
const startLogin = async (
  base: string,
): Promise<{ readonly github: URL; readonly loginCookie: string }> => {
  const reply = await fetch(`${base}/auth/github`, { redirect: 'manual' });
  expect(reply.status).toBe(302);
  return {
    github: new URL(must(reply.headers.get('location'), 'the sign-in link redirects')),
    loginCookie: setCookie(reply, 'zephyr_login'),
  };
};

const comeBack = (base: string, query: string, cookies: ReadonlyArray<string>): Promise<Response> =>
  fetch(`${base}/auth/github/callback?${query}`, { redirect: 'manual', headers: carrying(cookies) });

const param = (url: URL, name: string): string =>
  must(url.searchParams.get(name), `the address has no ${name}`);

describe('signing in through GitHub', () => {
  it('takes a person from the sign-in link to a session, and never shows the browser a token', async () => {
    const spy = spying(issuing);
    const { app } = service(spy.fetch, new DatabaseSync(':memory:'));
    await withServer(app, async (base) => {
      const { github: asked, loginCookie } = await startLogin(base);
      expect(`${asked.origin}${asked.pathname}`).toBe('https://github.com/login/oauth/authorize');
      expect(param(asked, 'client_id')).toBe(CLIENT_ID);
      expect(param(asked, 'redirect_uri')).toBe(REDIRECT_URI);
      expect(param(asked, 'code_challenge_method')).toBe('S256');
      expect(loginCookie).toContain('HttpOnly');
      expect(loginCookie).toContain('SameSite=Lax');

      // GitHub sends the person back with a code and the state it was given.
      const back = await comeBack(base, `code=the-code&state=${param(asked, 'state')}`, [loginCookie]);
      expect(back.status).toBe(303);
      expect(back.headers.get('location')).toBe('/');
      const session = setCookie(back, 'zephyr_session');
      expect(session).toContain('HttpOnly');
      expect(session).toContain('SameSite=Lax');

      // The service redeemed the code itself, with its secret and with the verifier whose SHA-256 is
      // the challenge GitHub was shown: only the browser that started this login could finish it.
      const exchange = must(spy.calls()[0], 'the service asked GitHub for tokens');
      expect(exchange.url).toBe(TOKEN_ENDPOINT);
      const form = formOf(exchange);
      expect(form.get('code')).toBe('the-code');
      expect(form.get('client_id')).toBe(CLIENT_ID);
      expect(form.get('client_secret')).toBe(CLIENT_SECRET);
      expect(form.get('redirect_uri')).toBe(REDIRECT_URI);
      const verifier = must(form.get('code_verifier'), 'the exchange sends a verifier');
      expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
        param(asked, 'code_challenge'),
      );

      // It asked GitHub whose token that is, with the token, and the session is that person's.
      const whose = must(spy.calls()[1], 'the service asked GitHub who signed in');
      expect(whose.url).toBe(VIEWER);
      expect(authorizationOf(whose)).toBe('Bearer ghu_issued');
      const me = await fetch(`${base}/api/session`, { headers: carrying([session]) });
      expect(Account.parse(await me.json())).toEqual({ login: 'octocat' });

      // Nothing the browser was sent holds either token: the cookie is an id the service made up.
      expect(session).not.toContain('ghu_issued');
      expect(session).not.toContain('ghr_issued');
    });
  });

  it('refuses a callback whose state is not the one this browser was given', async () => {
    const spy = spying(issuing);
    const { app } = service(spy.fetch, new DatabaseSync(':memory:'));
    await withServer(app, async (base) => {
      // The victim's browser started a login. An attacker's link then lands in it, carrying a code
      // the attacker got for their own account and a state the browser never saw.
      const { loginCookie } = await startLogin(base);
      const forged = await comeBack(base, `code=attackers-code&state=${'a'.repeat(43)}`, [
        loginCookie,
      ]);
      expect(forged.status).toBe(400);
      expect(forged.headers.getSetCookie().filter((line) => line.startsWith('zephyr_session='))).toEqual([]);
      // The code never reached GitHub, so nobody's account was attached to this browser.
      expect(spy.calls()).toEqual([]);
    });
  });

  it('refuses a callback in a browser that started no login, and one that comes back twice', async () => {
    const spy = spying(issuing);
    const { app } = service(spy.fetch, new DatabaseSync(':memory:'));
    await withServer(app, async (base) => {
      const { github: asked, loginCookie } = await startLogin(base);
      const query = `code=the-code&state=${param(asked, 'state')}`;

      // The same address opened in a browser that holds no login cookie.
      expect((await comeBack(base, query, [])).status).toBe(400);
      expect(spy.calls()).toEqual([]);

      // The first callback spends the login: its reply expires the login cookie it was sent.
      const back = await comeBack(base, query, [loginCookie]);
      expect(back.status).toBe(303);
      expect(setCookie(back, 'zephyr_login')).toContain('Expires=Thu, 01 Jan 1970');
    });
  });

  it('sends a person who said no at GitHub back to the start, signed out', async () => {
    const { app } = service(untouchable, new DatabaseSync(':memory:'));
    await withServer(app, async (base) => {
      const { github: asked, loginCookie } = await startLogin(base);
      const back = await comeBack(
        base,
        `error=access_denied&state=${param(asked, 'state')}`,
        [loginCookie],
      );
      expect(back.status).toBe(303);
      expect(back.headers.getSetCookie().filter((line) => line.startsWith('zephyr_session='))).toEqual([]);
    });
  });

  it('tells a code GitHub no longer honours apart from a secret GitHub never accepted', async () => {
    const answering = async (error: string): Promise<number> => {
      const { app } = service(
        githubWith(() => Response.json({ error, error_description: 'refused' })),
        new DatabaseSync(':memory:'),
      );
      return withServer(app, async (base) => {
        const { github: asked, loginCookie } = await startLogin(base);
        const back = await comeBack(base, `code=the-code&state=${param(asked, 'state')}`, [
          loginCookie,
        ]);
        return back.status;
      });
    };
    // A stale code is the person's to fix, by signing in again.
    expect(await answering('bad_verification_code')).toBe(400);
    // A wrong client secret is the service's own configuration, so it is a failure and not a case.
    expect(await answering('incorrect_client_credentials')).toBe(500);
  });
});

describe('a request with no session', () => {
  const stranger = (headers: Served['headers']): Promise<Served> =>
    signedOut(appOver(untouchable, openPipelineVersions(new DatabaseSync(':memory:')))).then(
      (served) => ({ app: served.app, headers }),
    );

  const gets = [
    '/api/session',
    '/api/connections',
    `/api/connections/${PUBLIC}/repos`,
    `${REPO}/refs`,
    `${REPO}/resolve?type=tag&name=v0.3.0`,
    `${REPO}/commits/${SHA_A}/tree`,
    `${REPO}/commits/${SHA_A}/file?path=main.nf`,
    VERSIONS,
    `${VERSIONS}/7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01`,
  ];
  const save = {
    connectionId: PUBLIC,
    repo: NF_CANARY,
    ref: { type: 'tag', name: 'v0.3.0' },
    sha: SHA_A,
    entry: 'main.nf',
  };

  it('is refused on every route, before GitHub or the store is asked anything', () =>
    withApi(stranger([]), async (api) => {
      const refusals = await Promise.all(gets.map((path) => api.get(path, 401, ErrorBody)));
      expect(refusals.map((refusal) => refusal.error)).toEqual(gets.map(() => UNAUTHENTICATED));
      expect((await api.post(VERSIONS, save, 401, ErrorBody)).error).toEqual(UNAUTHENTICATED);
    }));

  it('is refused the same way when its cookie names a session nobody was given', () =>
    withApi(stranger([sessionCookie('x'.repeat(43))]), async (api) => {
      expect((await api.get('/api/session', 401, ErrorBody)).error).toEqual(UNAUTHENTICATED);
      expect((await api.get(VERSIONS, 401, ErrorBody)).error).toEqual(UNAUTHENTICATED);
    }));
});

describe('a session', () => {
  it('ends when its person signs out, and the tokens behind it are forgotten', async () => {
    const db = new DatabaseSync(':memory:');
    const { app, accounts } = service(replay(github(SHA_A)), db);
    const cookie = sessionCookie(await accounts.signIn(OWNER, TOKENS));
    await withApi(Promise.resolve({ app, headers: [cookie] }), async (api) => {
      expect(await api.get('/api/session', 200, Account)).toEqual({ login: OWNER.login });
      expect(await accounts.accessToken(OWNER.ownerId)).toMatchObject({ ok: true });
    });

    await withServer(app, async (base) => {
      const headers = new Headers();
      headers.set(cookie[0], cookie[1]);
      const out = await fetch(`${base}/auth/logout`, { method: 'POST', redirect: 'manual', headers });
      expect(out.status).toBe(303);
      expect(setCookie(out, 'zephyr_session')).toContain('Expires=Thu, 01 Jan 1970');
    });

    // The browser may still hold the cookie; the service no longer honours it.
    await withApi(Promise.resolve({ app, headers: [cookie] }), async (api) => {
      expect((await api.get('/api/session', 401, ErrorBody)).error).toEqual(UNAUTHENTICATED);
    });
    expect(await accounts.accessToken(OWNER.ownerId)).toEqual({ ok: false, error: UNAUTHENTICATED });
  });

  it('cannot be ridden by a page on another origin', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const served = await appOver(replay(github(SHA_A)), versions);
    const save = JSON.stringify({
      connectionId: PUBLIC,
      repo: NF_CANARY,
      ref: { type: 'tag', name: 'v0.3.0' },
      sha: SHA_A,
      entry: 'main.nf',
    });
    const posting = (base: string, path: string, origin: string): Promise<Response> => {
      const headers = new Headers();
      served.headers.forEach(([name, value]) => headers.set(name, value));
      headers.set('content-type', 'application/json');
      headers.set('origin', origin);
      return fetch(`${base}${path}`, { method: 'POST', redirect: 'manual', headers, body: save });
    };

    await withServer(served.app, async (base) => {
      // A page elsewhere posts with the person's cookie attached: nothing is saved, nobody is signed out.
      expect((await posting(base, VERSIONS, 'https://elsewhere.example')).status).toBe(400);
      expect((await posting(base, '/auth/logout', 'https://elsewhere.example')).status).toBe(400);
    });
    await withApi(Promise.resolve(served), async (api) => {
      expect((await api.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([]);
      expect(await api.get('/api/session', 200, Account)).toEqual({ login: OWNER.login });
    });

    // The control: the same write from the service's own origin goes through.
    await withServer(served.app, async (base) => {
      expect((await posting(base, VERSIONS, PUBLIC_URL.origin)).status).toBe(201);
    });
  });
});

describe('reading GitHub as the signed-in person', () => {
  it("sends every request with that person's own token", async () => {
    const spy = spying(replay(github(SHA_A)));
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    await withApi(appOver(spy.fetch, versions), async (api) => {
      await api.get(`/api/connections/${PUBLIC}/repos`, 200, RepoList);
      await api.get(`${REPO}/refs`, 200, RefListing);
      const tag = await api.get(`${REPO}/resolve?type=tag&name=v0.3.0`, 200, ResolvedRef);
      await api.get(`${REPO}/commits/${tag.sha}/tree`, 200, Tree);
      await api.post(
        VERSIONS,
        { connectionId: PUBLIC, repo: NF_CANARY, ref: tag.ref, sha: tag.sha, entry: 'main.nf' },
        201,
        SavedVersion,
      );
    });
    // One repo lookup, three for the refs, one resolve, one tree, then the resolve a save repeats
    // and the entry file it reads to see what it is saving.
    expect(spy.calls()).toHaveLength(8);
    expect(spy.calls().map(authorizationOf)).toEqual(
      spy.calls().map(() => `Bearer ${TOKENS.accessToken}`),
    );
  });

  it('answers a grant the person revoked at GitHub as signed out', async () => {
    const revoked: Fetch = async () =>
      new Response('{"message":"Bad credentials"}', { status: 401 });
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    await withApi(appOver(revoked, versions), async (api) => {
      expect((await api.get(`${REPO}/refs`, 401, ErrorBody)).error).toEqual(UNAUTHENTICATED);
      expect((await api.get(`${REPO}/commits/${SHA_A}/tree`, 401, ErrorBody)).error).toEqual(
        UNAUTHENTICATED,
      );
    });
  });

  it('trades an expired token for a new one before the request reaches the API', async () => {
    const spy = spying(issuing);
    const db = new DatabaseSync(':memory:');
    const { app, accounts } = service(spy.fetch, db);
    const sessionId = await accounts.signIn(
      OWNER,
      Tokens.parse({
        accessToken: 'ghu_expired',
        accessExpiresAt: CLOCK.getTime() - 1,
        refreshToken: 'ghr_still_good',
        refreshExpiresAt: CLOCK.getTime() + 60_000,
      }),
    );
    await withApi(Promise.resolve({ app, headers: [sessionCookie(sessionId)] }), async (api) => {
      await api.get(`${REPO}/refs`, 200, RefListing);
    });

    const exchange = must(spy.calls()[0], 'the service asked GitHub for tokens first');
    expect(exchange.url).toBe(TOKEN_ENDPOINT);
    expect(formOf(exchange).get('grant_type')).toBe('refresh_token');
    expect(formOf(exchange).get('refresh_token')).toBe('ghr_still_good');
    expect(formOf(exchange).get('client_secret')).toBe(CLIENT_SECRET);

    // The repo, its branches and its tags were then read with the token that exchange issued.
    const reads = spy.calls().slice(1);
    expect(reads).toHaveLength(3);
    expect(reads.map(authorizationOf)).toEqual(reads.map(() => 'Bearer ghu_issued'));
  });
});

describe('the repos a person granted the GitHub App', () => {
  const page = (path: string, body: unknown): Recorded => ({
    url: `https://api.github.com${path}?per_page=100&page=1`,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: JSON.stringify(body),
  });

  /**
   * Hand-written from GitHub's documented shapes for `GET /user/installations` and
   * `GET /user/installations/{id}/repositories`. No App existed to record them from.
   */
  const granted: ReadonlyArray<Recorded> = [
    page('/user/installations', {
      total_count: 2,
      installations: [
        { id: 11, account: { login: 'octocat' } },
        { id: 22, account: { login: 'nurture' } },
      ],
    }),
    page('/user/installations/11/repositories', {
      total_count: 1,
      repositories: [
        { name: 'pipeline', owner: { login: 'octocat' }, default_branch: 'main', visibility: 'private' },
      ],
    }),
    page('/user/installations/22/repositories', {
      total_count: 1,
      repositories: [
        { name: 'shared', owner: { login: 'nurture' }, default_branch: 'trunk', visibility: 'internal' },
      ],
    }),
  ];

  it('are listed from what GitHub says the token can reach, across every installation', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    await withApi(appOver(replay(granted), versions), async (api) => {
      expect(await api.get(`/api/connections/${GRANTED}/repos`, 200, RepoList)).toEqual({
        repos: [
          { owner: 'octocat', name: 'pipeline', defaultBranch: 'main', visibility: 'private' },
          { owner: 'nurture', name: 'shared', defaultBranch: 'trunk', visibility: 'internal' },
        ],
        coverage: 'complete',
      });
    });
  });

  it('are read with GitHub as the only gate, where the public list refuses what it does not name', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const elsewhere = { owner: 'epi2me-labs', name: 'wf-clone-validation' };
    // The public list here names another repo, so nf-canary is reachable only through the grant.
    await withApi(appFor([elsewhere], replay(github(SHA_A)), versions), async (api) => {
      const path = `repos/${NF_CANARY.owner}/${NF_CANARY.name}/refs`;
      const refs = await api.get(`/api/connections/${GRANTED}/${path}`, 200, RefListing);
      expect(refs.defaultBranch).toBe('main');
      const hidden = await api.get(`/api/connections/${PUBLIC}/${path}`, 404, ErrorBody);
      expect(hidden.error).toEqual({ reason: 'not_found', resource: 'repo' });
    });
  });
});
