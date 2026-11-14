/**
 * The test harness: a `fetch` that replays GitHub replies recorded from seqeralabs/nf-canary, and a
 * way to call the real Express app over a real socket as a signed-in person. Every file under
 * `fixtures/nf-canary` is a reply GitHub actually sent, saved byte for byte.
 */
import { createSecretKey } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { ConnectionId, must, RepoSlug, Sha } from '@zephyr/shared';
import type { Express } from 'express';
import { z } from 'zod';
import { createApp } from '../app.js';
import type { PublicUrl } from '../config.js';
import { connectionsFor } from '../connections.js';
import { githubFor, type Fetch } from '../github/client.js';
import { githubLogin, type GitHubLogin } from '../github/login.js';
import { Tokens } from '../github/tokens.js';
import { Principal } from '../principal.js';
import { sealerOf } from '../seal.js';
import { openAccounts, type Accounts } from '../store/accounts.js';
import type { PipelineVersions } from '../store/pipeline_versions.js';

/** The commit tag v0.3.0 pointed at when the replies were recorded. Its tree has 67 entries. */
export const SHA_A = Sha.parse('2d567ea66333df4e6b884ee4fafa0408b5061ae7');
/** The commit tag 0.2.0 pointed at. Its tree has 51 entries, so the two commits cannot be mistaken for each other. */
export const SHA_B = Sha.parse('cd458e9f13f3f38858ac54e880450392a6fab838');
/** The head of the branch whose name holds a slash. */
export const SHA_SLASH_BRANCH = Sha.parse('996f57656435c133679dc5d0a70928f74c051a23');
/** A well-formed SHA that names no object in the repository. */
export const SHA_NOWHERE = Sha.parse('0000000000000000000000000000000000000000');

export const PUBLIC = ConnectionId.parse('public');
export const GRANTED = ConnectionId.parse('github');
export const OWNER = Principal.parse({ ownerId: 'github:1001', login: 'owner-under-test' });
export const SOMEONE_ELSE = Principal.parse({ ownerId: 'github:2002', login: 'someone-else' });
export const NF_CANARY = RepoSlug.parse({ owner: 'seqeralabs', name: 'nf-canary' });
export const CLOCK = new Date('2026-11-13T20:00:00.000Z');

const HOUR_MS = 60 * 60 * 1000;

/** The pair GitHub issues at sign-in: an access token good for 8 hours beside a refresh token good for 6 months. */
export const TOKENS = Tokens.parse({
  accessToken: 'ghu_access_token_under_test',
  accessExpiresAt: CLOCK.getTime() + 8 * HOUR_MS,
  refreshToken: 'ghr_refresh_token_under_test',
  refreshExpiresAt: CLOCK.getTime() + 183 * 24 * HOUR_MS,
});

const KEY = Buffer.alloc(32, 7);

export const SEALER = sealerOf(createSecretKey(KEY));
export const PUBLIC_URL: PublicUrl = { origin: 'http://127.0.0.1:8787', secure: false };
export const CLIENT_ID = 'client-id-under-test';
export const CLIENT_SECRET = 'client-secret-under-test';

/** The least a process environment has to hold for the service to start: the three secrets with no default. */
export const ENVIRONMENT = {
  ZEPHYR_TOKEN_KEY: KEY.toString('base64'),
  GITHUB_APP_CLIENT_ID: CLIENT_ID,
  GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET,
} as const;
export const REDIRECT_URI = `${PUBLIC_URL.origin}/auth/github/callback`;
export const now = (): Date => CLOCK;

const GITHUB_REPO = 'https://api.github.com/repos/seqeralabs/nf-canary';

export type Recorded = {
  readonly url: string;
  readonly status: number;
  readonly contentType: string;
  readonly body: string;
};

const recording = (name: string): string =>
  readFileSync(new URL(`./fixtures/nf-canary/${name}`, import.meta.url), 'utf8');

const json = (path: string, status: number, body: string): Recorded => ({
  url: `${GITHUB_REPO}${path}`,
  status,
  contentType: 'application/json; charset=utf-8',
  body,
});

const sha = (path: string, body: Sha): Recorded => ({
  url: `${GITHUB_REPO}${path}`,
  status: 200,
  contentType: 'application/vnd.github.sha; charset=utf-8',
  body,
});

export const WF_CLONE_VALIDATION = RepoSlug.parse({
  owner: 'epi2me-labs',
  name: 'wf-clone-validation',
});
/** The commit the annotated tag v1.8.4 peels to. The tag object itself has a different SHA. */
export const SHA_ANNOTATED = Sha.parse('b3bf4ee47f730bba2239fa7f1d5e8e9bac328b42');

const GITHUB_ANNOTATED = 'https://api.github.com/repos/epi2me-labs/wf-clone-validation';

/**
 * What GitHub answered for the annotated tag v1.8.4 under each spelling of its name: the full
 * `refs/tags/v1.8.4` resolves to the commit, and the short `tags/v1.8.4` gets a 422.
 */
export const githubAnnotatedTag: ReadonlyArray<Recorded> = [
  {
    url: `${GITHUB_ANNOTATED}/commits/refs/tags/v1.8.4`,
    status: 200,
    contentType: 'application/vnd.github.sha; charset=utf-8',
    body: SHA_ANNOTATED,
  },
  {
    url: `${GITHUB_ANNOTATED}/commits/tags/v1.8.4`,
    status: 422,
    contentType: 'application/json; charset=utf-8',
    body: readFileSync(
      new URL('./fixtures/wf-clone-validation/commit.short-tag-name.json', import.meta.url),
      'utf8',
    ),
  },
];

/**
 * GitHub as it was recorded, except for one thing the caller chooses: the commit the tag name
 * `v0.3.0` points at. `github(SHA_A)` is the recording untouched. `github(SHA_B)` is the same
 * repository after someone moved that tag, in the tag list and in the lookup alike.
 */
export const github = (v030: Sha): ReadonlyArray<Recorded> => [
  json('', 200, recording('repo.json')),
  json('/branches?per_page=100&page=1', 200, recording('branches.json')),
  json('/tags?per_page=100&page=1', 200, recording('tags.json').replaceAll(SHA_A, v030)),
  sha('/commits/refs/tags/v0.3.0', v030),
  sha('/commits/refs/tags/0.2.0', SHA_B),
  sha('/commits/refs/heads/COMP-POC/fusion-doctor-parameter-sweep', SHA_SLASH_BRANCH),
  json('/commits/refs/tags/no-such-tag', 422, recording('commit.missing.json')),
  json(`/git/trees/${SHA_A}?recursive=1`, 200, recording('tree.2d567ea.json')),
  json(`/git/trees/${SHA_B}?recursive=1`, 200, recording('tree.cd458e9.json')),
  json(`/git/trees/${SHA_NOWHERE}?recursive=1`, 422, recording('tree.unknown.json')),
  json(`/contents/main.nf?ref=${SHA_A}`, 200, recording('contents.main.nf.json')),
  json(`/contents/main.nf?ref=${SHA_B}`, 200, recording('contents.main.nf.cd458e9.json')),
  json(`/contents/bin?ref=${SHA_A}`, 200, recording('contents.bin.json')),
  json(`/contents/no/such/file.nf?ref=${SHA_A}`, 404, recording('contents.missing.json')),
];

/**
 * A file of nf-canary at commit A that the repo does not have: GitHub's reply for a text file, in the
 * shape `contents.main.nf.json` recorded, around text a test wrote itself.
 */
export const written = (path: string, text: string): Recorded =>
  json(
    `/contents/${path}?ref=${SHA_A}`,
    200,
    JSON.stringify({
      type: 'file',
      size: Buffer.byteLength(text),
      encoding: 'base64',
      content: Buffer.from(text).toString('base64'),
    }),
  );

export const NF_CORE_RNASEQ = RepoSlug.parse({ owner: 'nf-core', name: 'rnaseq' });
/** The commit tag 3.28.0 pointed at when these two files were recorded. */
export const SHA_RNASEQ = Sha.parse('f24c6c0e9469d04975d87c3a8bf9020800978782');
export const RNASEQ_OVER_1MB = 'docs/images/nfcore-rnaseq_logo.ai';
export const RNASEQ_PNG = 'docs/usage/differential_expression_analysis/img/MA_plot.png';

const GITHUB_RNASEQ = 'https://api.github.com/repos/nf-core/rnaseq';

/** Two files nf-canary has no example of: one of 1,639,789 bytes, and a 14,091-byte PNG. */
export const githubRnaseqFiles: ReadonlyArray<Recorded> = [
  {
    url: `${GITHUB_RNASEQ}/contents/${RNASEQ_OVER_1MB}?ref=${SHA_RNASEQ}`,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: readFileSync(
      new URL('./fixtures/rnaseq/contents.over-1mb.json', import.meta.url),
      'utf8',
    ),
  },
  {
    url: `${GITHUB_RNASEQ}/contents/${RNASEQ_PNG}?ref=${SHA_RNASEQ}`,
    status: 200,
    contentType: 'application/json; charset=utf-8',
    body: readFileSync(new URL('./fixtures/rnaseq/contents.png.json', import.meta.url), 'utf8'),
  },
];

const replayed = (recorded: Recorded): Response => {
  const headers = new Headers();
  headers.set('content-type', recorded.contentType);
  return new Response(recorded.body, { status: recorded.status, headers });
};

/** What this GitHub says to an address it has no recording of: a status the service has no meaning for. */
const unrecorded = (url: string): Response =>
  new Response(`no fixture records ${url}`, { status: 501 });

/**
 * Replays the recordings. This GitHub answers every address: with the recording of it when there is
 * one, the first when there are several, and with a 501 that names the address when there is none.
 * An address with no recording is a request the test did not expect the service to make. The service
 * has no answer for a 501, so it puts the address in its log and the API answers a 500 no assertion
 * in these tests accepts.
 */
export const replay =
  (recordings: ReadonlyArray<Recorded>): Fetch =>
  async (url) =>
    recordings.reduceRight(
      (reply, recorded) => (recorded.url === url ? replayed(recorded) : reply),
      unrecorded(url),
    );

/** A GitHub that is never supposed to be asked. Any call fails the request with a 500. */
export const untouchable: Fetch = (url) => Promise.reject(new Error(`GitHub was asked for ${url}`));

export type Call = { readonly url: string; readonly init: Parameters<Fetch>[1] };

/** Wraps a `fetch` so a test can read back, in order, every request the service made to GitHub. */
export const spying = (
  reply: Fetch,
): { readonly fetch: Fetch; readonly calls: () => ReadonlyArray<Call> } => {
  const calls: Call[] = [];
  return {
    fetch: (url, init) => {
      calls.push({ url, init });
      return reply(url, init);
    },
    calls: (): ReadonlyArray<Call> => calls,
  };
};

/** The headers of a request that carries a credential. A request with none does not fit. */
const Credentialed = z.object({ authorization: z.string() });

/** The credential a request to GitHub carried. A request with none fails the test that asks. */
export const authorizationOf = (call: Call): string =>
  Credentialed.parse(Object.fromEntries(call.init.headers)).authorization;

export const loginOver = (fetch: Fetch): GitHubLogin =>
  githubLogin({
    fetch,
    now,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
  });

export const accountsOver = (db: DatabaseSync, login: GitHubLogin): Accounts =>
  openAccounts(db, { sealer: SEALER, refresh: login.refresh, now });

/**
 * The service wired the way `server.ts` wires it, over the `fetch` and the stores a test supplies.
 * `startedAt` is the service's clock, and so the moment it takes its build from: two services started
 * at different moments are two builds.
 */
export const serviceOver = (parts: {
  readonly repos: ReadonlyArray<RepoSlug>;
  readonly fetch: Fetch;
  readonly login: GitHubLogin;
  readonly accounts: Accounts;
  readonly versions: PipelineVersions;
  readonly startedAt: Date;
}): Express => {
  const now = (): Date => parts.startedAt;
  const githubAs = githubFor({ fetch: parts.fetch, now });
  return createApp({
    auth: {
      login: parts.login,
      accounts: parts.accounts,
      viewer: (accessToken) => githubAs(accessToken).viewer(),
      publicUrl: PUBLIC_URL,
    },
    connections: connectionsFor({
      accessToken: parts.accounts.accessToken,
      githubAs,
      publicRepos: parts.repos,
    }),
    versions: parts.versions,
    now,
    clientDir: '/nonexistent',
  });
};

type Header = readonly [name: string, value: string];

/** An app beside the headers a test sends it: a session cookie for a signed-in caller, nothing for a stranger. */
export type Served = { readonly app: Express; readonly headers: ReadonlyArray<Header> };

export const sessionCookie = (sessionId: string): Header => ['cookie', `zephyr_session=${sessionId}`];

/**
 * Serves the app to one signed-in person. The session is made by the real store, with the tokens
 * GitHub would have issued, so every request in a test goes through the same middleware a browser's does.
 */
export const appAs = async (
  who: Principal,
  repos: ReadonlyArray<RepoSlug>,
  fetch: Fetch,
  versions: PipelineVersions,
): Promise<Served> => {
  const login = loginOver(fetch);
  const accounts = accountsOver(new DatabaseSync(':memory:'), login);
  const sessionId = await accounts.signIn(who, TOKENS);
  return {
    app: serviceOver({ repos, fetch, login, accounts, versions, startedAt: CLOCK }),
    headers: [sessionCookie(sessionId)],
  };
};

export const appFor = (
  repos: ReadonlyArray<RepoSlug>,
  fetch: Fetch,
  versions: PipelineVersions,
): Promise<Served> => appAs(OWNER, repos, fetch, versions);

export const appOver = (fetch: Fetch, versions: PipelineVersions): Promise<Served> =>
  appFor([NF_CANARY], fetch, versions);

/** The same app, called by someone who sends no session at all. */
export const signedOut = async (served: Promise<Served>): Promise<Served> => ({
  app: (await served).app,
  headers: [],
});

const Listening = z.object({ port: z.number() });

export type Api = {
  /** Calls the API, requires the status the test names, and parses the body with the schema the client uses. */
  readonly get: <S extends z.ZodType>(path: string, status: number, body: S) => Promise<z.infer<S>>;
  readonly post: <S extends z.ZodType>(
    path: string,
    send: unknown,
    status: number,
    body: S,
  ) => Promise<z.infer<S>>;
};

const headersOf = (pairs: ReadonlyArray<Header>): Headers => {
  const headers = new Headers();
  pairs.forEach(([name, value]) => headers.set(name, value));
  return headers;
};

/**
 * Reads a reply as the one the test named: its status first, so a reply with another status is
 * refused with what the service actually said, and then its body, by the schema the client uses.
 */
const read = async <S extends z.ZodType>(
  response: Response,
  status: number,
  body: S,
): Promise<z.infer<S>> => {
  const text = await response.text();
  const Named = z.object({
    status: z.literal(
      status,
      `expected ${status} from ${response.url}, got ${response.status}: ${text}`,
    ),
    text: z.string(),
  });
  return body.parse(JSON.parse(Named.parse({ status: response.status, text }).text));
};

/** Serves the app on a free loopback port for as long as `run` takes, then closes the socket. */
export const withServer = async <T>(app: Express, run: (base: string) => Promise<T>): Promise<T> => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = Listening.parse(must(server.address(), 'a listening server has an address'));
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
    server.closeAllConnections();
  }
};

/** Calls the served app with the headers it was served with, so a signed-in app is called by its person. */
export const withApi = async <T>(
  serving: Promise<Served>,
  run: (api: Api) => Promise<T>,
): Promise<T> => {
  const served = await serving;
  return withServer(served.app, (base) =>
    run({
      get: async (path, status, body) =>
        read(await fetch(`${base}${path}`, { headers: headersOf(served.headers) }), status, body),
      post: async (path, send, status, body) =>
        read(
          await fetch(`${base}${path}`, {
            method: 'POST',
            headers: headersOf(served.headers.concat([['content-type', 'application/json']])),
            body: JSON.stringify(send),
          }),
          status,
          body,
        ),
    }),
  );
};
