/**
 * The browsing half of the API, run against replies GitHub actually sent for seqeralabs/nf-canary.
 * Each test reads a response through the schema the client uses, so a body the client could not
 * parse fails here first.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  ConnectionList,
  ErrorBody,
  FileView,
  RefListing,
  RepoList,
  ResolvedRef,
  TextFile,
  Tree,
} from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import type { Fetch } from '../github/client.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  appFor,
  appOver,
  CLOCK,
  github,
  githubAnnotatedTag,
  githubRnaseqFiles,
  GRANTED,
  NF_CANARY,
  NF_CORE_RNASEQ,
  PUBLIC,
  replay,
  RNASEQ_OVER_1MB,
  RNASEQ_PNG,
  SHA_A,
  SHA_ANNOTATED,
  SHA_NOWHERE,
  SHA_RNASEQ,
  SHA_SLASH_BRANCH,
  untouchable,
  WF_CLONE_VALIDATION,
  withApi,
  written,
  type Api,
} from './support.js';

const REPO = `/api/connections/${PUBLIC}/repos/${NF_CANARY.owner}/${NF_CANARY.name}`;
const AT_A = `${REPO}/commits/${SHA_A}`;

const recorded = <T>(run: (api: Api) => Promise<T>): Promise<T> =>
  withApi(appOver(replay(github(SHA_A)), openPipelineVersions(new DatabaseSync(':memory:'))), run);

const unreached = <T>(run: (api: Api) => Promise<T>): Promise<T> =>
  withApi(appOver(untouchable, openPipelineVersions(new DatabaseSync(':memory:'))), run);

describe('browsing a repo through the public connection', () => {
  it('lists the two connections, and the repos the public one was configured with', () =>
    recorded(async (api) => {
      const { connections } = await api.get('/api/connections', 200, ConnectionList);
      expect(connections.map((connection) => [connection.id, connection.label])).toEqual([
        [PUBLIC, 'Public repos'],
        [GRANTED, 'Repos you granted Zephyr on GitHub'],
      ]);
      expect(await api.get(`/api/connections/${PUBLIC}/repos`, 200, RepoList)).toEqual({
        repos: [
          { owner: 'seqeralabs', name: 'nf-canary', defaultBranch: 'main', visibility: 'public' },
        ],
        coverage: 'complete',
      });
    }));

  it('lists every branch and tag beside the commit it points at', () =>
    recorded(async (api) => {
      const refs = await api.get(`${REPO}/refs`, 200, RefListing);
      expect(refs.defaultBranch).toBe('main');
      expect(refs.branches.coverage).toBe('complete');
      expect(refs.branches.entries).toHaveLength(11);
      expect(refs.branches.entries).toContainEqual({
        name: 'COMP-POC/fusion-doctor-parameter-sweep',
        sha: SHA_SLASH_BRANCH,
      });
      expect(refs.tags).toEqual({
        coverage: 'complete',
        entries: [
          { name: 'v0.3.0', sha: SHA_A },
          { name: '0.2.0', sha: 'cd458e9f13f3f38858ac54e880450392a6fab838' },
          { name: '0.1.0', sha: 'f4821c53b9f3c3a961e944954a7b44954c11cd97' },
        ],
      });
    }));

  it('resolves a branch whose name holds a slash', () =>
    recorded(async (api) => {
      const name = encodeURIComponent('COMP-POC/fusion-doctor-parameter-sweep');
      const resolved = await api.get(`${REPO}/resolve?type=branch&name=${name}`, 200, ResolvedRef);
      expect(resolved.sha).toBe(SHA_SLASH_BRANCH);
    }));

  it('answers a tag that does not exist as a missing ref, which GitHub reports as 422', () =>
    recorded(async (api) => {
      const missing = await api.get(`${REPO}/resolve?type=tag&name=no-such-tag`, 404, ErrorBody);
      expect(missing.error).toEqual({ reason: 'not_found', resource: 'ref' });
    }));

  it('resolves an annotated tag to its commit', async () => {
    // GitHub answers the short name `tags/v1.8.4` with 422 for this tag, and the fixture holds that
    // reply too: a lookup that goes back to the short name gets "ref not found" here, as it did live.
    const app = appFor(
      [WF_CLONE_VALIDATION],
      replay(githubAnnotatedTag),
      openPipelineVersions(new DatabaseSync(':memory:')),
    );
    await withApi(app, async (api) => {
      const resolved = await api.get(
        `/api/connections/${PUBLIC}/repos/epi2me-labs/wf-clone-validation/resolve?type=tag&name=v1.8.4`,
        200,
        ResolvedRef,
      );
      expect(resolved).toEqual({ ref: { type: 'tag', name: 'v1.8.4' }, sha: SHA_ANNOTATED });
    });
  });

  it('reads the whole tree at a commit', () =>
    recorded(async (api) => {
      const tree = await api.get(`${AT_A}/tree`, 200, Tree);
      expect(tree.sha).toBe(SHA_A);
      expect(tree.entries).toHaveLength(67);
      expect(tree.entries).toContainEqual({ type: 'file', path: 'main.nf', size: 18713 });
      expect(tree.entries).toContainEqual({ type: 'directory', path: 'bin' });
      expect(tree.entries).toContainEqual({ type: 'file', path: 'tests/nextflow.config', size: 227 });
      expect(tree.coverage).toBe('complete');
    }));

  it('opens a file as text, with exactly the bytes the tree promised', () =>
    recorded(async (api) => {
      const file = await api.get(`${AT_A}/file?path=main.nf`, 200, FileView);
      expect(file).toMatchObject({ body: 'text', path: 'main.nf', size: 18713 });
      const text = TextFile.parse(file).text;
      expect(new TextEncoder().encode(text)).toHaveLength(18713);
      expect(text.startsWith('// This process should automatically succeed\n')).toBe(true);
    }));

  it('says a directory is not a file, and a path that is not there is not found', () =>
    recorded(async (api) => {
      const directory = await api.get(`${AT_A}/file?path=bin`, 422, ErrorBody);
      expect(directory.error).toEqual({ reason: 'not_a_file', entry: 'directory' });
      const missing = await api.get(`${AT_A}/file?path=no/such/file.nf`, 404, ErrorBody);
      expect(missing.error).toEqual({ reason: 'not_found', resource: 'file' });
    }));

  it('answers a commit that does not exist as a missing commit, which GitHub reports as 422', () =>
    recorded(async (api) => {
      const missing = await api.get(`${REPO}/commits/${SHA_NOWHERE}/tree`, 404, ErrorBody);
      expect(missing.error).toEqual({ reason: 'not_found', resource: 'commit' });
    }));

  it('says why a file has no text to show: it is over 1 MB, or it is binary', async () => {
    const app = appFor(
      [NF_CORE_RNASEQ],
      replay(githubRnaseqFiles),
      openPipelineVersions(new DatabaseSync(':memory:')),
    );
    await withApi(app, async (api) => {
      const at = `/api/connections/${PUBLIC}/repos/nf-core/rnaseq/commits/${SHA_RNASEQ}/file`;
      // GitHub sends no bytes at all for a file this size, so the size is all there is to report.
      expect(await api.get(`${at}?path=${RNASEQ_OVER_1MB}`, 200, FileView)).toEqual({
        body: 'too_large',
        path: RNASEQ_OVER_1MB,
        size: 1639789,
      });
      expect(await api.get(`${at}?path=${RNASEQ_PNG}`, 200, FileView)).toEqual({
        body: 'binary',
        path: RNASEQ_PNG,
        size: 14091,
      });
    });
  });

  it('calls a file binary for a NUL anywhere in it, however far in', async () => {
    // The NUL sits after 9000 bytes of text, which is past the first 8000 that git looks at.
    const run = 'a'.repeat(9000);
    const app = appOver(
      replay(
        github(SHA_A).concat([
          written('data/late.dat', `${run}\u0000${run}`),
          written('data/plain.dat', `${run}${run}`),
        ]),
      ),
      openPipelineVersions(new DatabaseSync(':memory:')),
    );
    await withApi(app, async (api) => {
      expect(await api.get(`${AT_A}/file?path=data/late.dat`, 200, FileView)).toEqual({
        body: 'binary',
        path: 'data/late.dat',
        size: 18001,
      });
      // The control: the same bytes without the NUL are text.
      expect(await api.get(`${AT_A}/file?path=data/plain.dat`, 200, FileView)).toMatchObject({
        body: 'text',
        path: 'data/plain.dat',
        size: 18000,
      });
    });
  });
});

describe('a request the API refuses before GitHub is asked anything', () => {
  it('refuses a repo the connection was not configured with', () =>
    unreached(async (api) => {
      const hidden = await api.get(
        `/api/connections/${PUBLIC}/repos/torvalds/linux/refs`,
        404,
        ErrorBody,
      );
      expect(hidden.error).toEqual({ reason: 'not_found', resource: 'repo' });
    }));

  it('refuses a connection that does not exist', () =>
    unreached(async (api) => {
      const unknown = await api.get('/api/connections/nobody/repos', 404, ErrorBody);
      expect(unknown.error).toEqual({ reason: 'not_found', resource: 'connection' });
    }));

  it('refuses a file path or ref name that would climb out of the repo URL', () =>
    unreached(async (api) => {
      const climbingPath = encodeURIComponent('../../../../user');
      await api.get(`${AT_A}/file?path=${climbingPath}`, 400, ErrorBody);
      const climbingRef = encodeURIComponent('../../../../../user');
      await api.get(`${REPO}/resolve?type=branch&name=${climbingRef}`, 400, ErrorBody);
      await api.get(`${REPO}/commits/main/tree`, 400, ErrorBody);
    }));

  it('refuses a save whose body is not the request shape', () =>
    unreached(async (api) => {
      const refused = await api.post(
        '/api/pipeline-versions',
        {
          connectionId: PUBLIC,
          repo: NF_CANARY,
          ref: { type: 'tag', name: 'v0.3.0' },
          sha: 'v0.3.0',
          entry: 'main.nf',
        },
        400,
        ErrorBody,
      );
      expect(refused.error.reason).toBe('invalid_request');
    }));
});

describe('GitHub refusing the service', () => {
  /** Hand-written from GitHub's documented rate-limit reply; the anonymous limit was not worth spending to record one. */
  const exhausted: Fetch = async () => {
    const headers = new Headers();
    headers.set('content-type', 'application/json; charset=utf-8');
    headers.set('x-ratelimit-remaining', '0');
    headers.set('x-ratelimit-reset', '1794601116');
    return new Response('{"message":"API rate limit exceeded"}', { status: 403, headers });
  };

  it('reports a spent rate limit as its own failure, with the time the window reopens', async () => {
    const app = appOver(exhausted, openPipelineVersions(new DatabaseSync(':memory:')));
    await withApi(app, async (api) => {
      const limited = await api.get(`${REPO}/refs`, 503, ErrorBody);
      expect(limited.error).toEqual({
        reason: 'rate_limited',
        resetAt: new Date(1794601116 * 1000).toISOString(),
      });
    });
  });

  it('reports a secondary limit by adding the wait GitHub asked for to the clock', async () => {
    const throttled: Fetch = async () => {
      const headers = new Headers();
      headers.set('retry-after', '60');
      return new Response('{"message":"You have exceeded a secondary rate limit"}', {
        status: 429,
        headers,
      });
    };
    const app = appOver(throttled, openPipelineVersions(new DatabaseSync(':memory:')));
    await withApi(app, async (api) => {
      const limited = await api.get(`${AT_A}/tree`, 503, ErrorBody);
      expect(limited.error).toEqual({
        reason: 'rate_limited',
        resetAt: new Date(CLOCK.getTime() + 60_000).toISOString(),
      });
    });
  });

  it('does not dress up any other refusal as a rate limit', async () => {
    const forbidden: Fetch = async () =>
      new Response('{"message":"Resource not accessible"}', { status: 403 });
    const app = appOver(forbidden, openPipelineVersions(new DatabaseSync(':memory:')));
    await withApi(app, async (api) => {
      const failed = await api.get(`${REPO}/refs`, 500, ErrorBody);
      expect(failed.error).toEqual({ reason: 'internal' });
    });
  });
});
