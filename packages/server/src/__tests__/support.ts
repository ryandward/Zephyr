/**
 * The test harness: a `fetch` that replays GitHub replies recorded from seqeralabs/nf-canary, and a
 * way to call the real Express app over a real socket. Every file under `fixtures/nf-canary` is a
 * reply GitHub actually sent, saved byte for byte.
 */
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { ConnectionId, must, OwnerId, RepoSlug, Sha } from '@zephyr/shared';
import type { Express } from 'express';
import { z } from 'zod';
import { createApp } from '../app.js';
import { publicConnection } from '../connections.js';
import type { Fetch } from '../github/client.js';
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
export const OWNER = OwnerId.parse('owner-under-test');
export const NF_CANARY = RepoSlug.parse({ owner: 'seqeralabs', name: 'nf-canary' });
export const CLOCK = new Date('2026-11-13T20:00:00.000Z');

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
  json(`/contents/bin?ref=${SHA_A}`, 200, recording('contents.bin.json')),
  json(`/contents/no/such/file.nf?ref=${SHA_A}`, 404, recording('contents.missing.json')),
];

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

/**
 * Replays the recordings. A URL with no recording is a request the test did not expect the service to
 * make, so it throws, and the API turns that into a 500 no assertion in these tests accepts.
 */
export const replay =
  (recordings: ReadonlyArray<Recorded>): Fetch =>
  async (url) => {
    const hit = must(
      recordings.find((candidate) => candidate.url === url),
      `the service asked GitHub for ${url}, which no fixture records`,
    );
    const headers = new Headers();
    headers.set('content-type', hit.contentType);
    return new Response(hit.body, { status: hit.status, headers });
  };

export const appFor = (
  repos: ReadonlyArray<RepoSlug>,
  fetch: Fetch,
  versions: PipelineVersions,
): Express =>
  createApp({
    connections: [
      publicConnection(
        { summary: { id: PUBLIC, label: 'recorded GitHub' }, repos },
        { fetch, now: () => CLOCK },
      ),
    ],
    versions,
    now: () => CLOCK,
    clientDir: '/nonexistent',
  });

export const appOver = (fetch: Fetch, versions: PipelineVersions): Express =>
  appFor([NF_CANARY], fetch, versions);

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

const read = async <S extends z.ZodType>(
  response: Response,
  status: number,
  body: S,
): Promise<z.infer<S>> => {
  const text = await response.text();
  if (response.status !== status) {
    throw new Error(`expected ${status} from ${response.url}, got ${response.status}: ${text}`);
  }
  return body.parse(JSON.parse(text));
};

/** Serves the app on a free loopback port for as long as `run` takes, then closes the socket. */
export const withApi = async <T>(app: Express, run: (api: Api) => Promise<T>): Promise<T> => {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = Listening.parse(must(server.address(), 'a listening server has an address'));
  const base = `http://127.0.0.1:${port}`;
  try {
    return await run({
      get: async (path, status, body) => read(await fetch(`${base}${path}`), status, body),
      post: async (path, send, status, body) =>
        read(
          await fetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(send),
          }),
          status,
          body,
        ),
    });
  } finally {
    server.close();
    server.closeAllConnections();
  }
};
