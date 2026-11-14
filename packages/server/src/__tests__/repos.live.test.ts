/**
 * The browsing slice against the real GitHub API, for the three public repos the service is
 * configured with by default. `npm run test:live` runs it. The session is the harness's own, and the
 * GitHub calls behind it carry no credential, since a test has no person to sign in as: one run spends
 * about 27 of the 60 requests an hour GitHub gives an anonymous address, so it is kept out of
 * `npm test`.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  FileView,
  fold,
  ok,
  PipelineVersion,
  RefEntry,
  RefListing,
  RepoList,
  ResolvedRef,
  SavedVersion,
  slugText,
  TextFile,
  Tree,
  type RepoSlug,
} from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../app.js';
import { readConfig, type Config, type UnusableEnvironment } from '../config.js';
import { connectionsOf } from '../connections.js';
import { anonymous } from '../github/authorize.js';
import { createGitHub } from '../github/client.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  accountsOver,
  ENVIRONMENT,
  loginOver,
  OWNER,
  PUBLIC,
  PUBLIC_URL,
  sessionCookie,
  TOKENS,
  withApi,
  type Served,
} from './support.js';

/** Only the secrets are set, so these are the three repos the service ships configured with. */
const config = readConfig(ENVIRONMENT);
const publicRepos = fold<Config, UnusableEnvironment, ReadonlyArray<RepoSlug>>(
  config,
  () => [],
  (usable) => usable.publicRepos,
);
const now = (): Date => new Date();

/**
 * The tags of a repo that has at least one, with the one GitHub lists first named apart from the
 * rest. A repo with no tag does not fit, and each of the three has many.
 */
const Tagged = z
  .tuple([RefEntry])
  .rest(RefEntry)
  .transform(([listedFirst, ...others]) => ({ listedFirst, others }));

const liveApp = async (): Promise<Served> => {
  const login = loginOver(fetch);
  const accounts = accountsOver(new DatabaseSync(':memory:'), login);
  const github = createGitHub({ fetch, now, authorize: anonymous });
  const sessionId = await accounts.signIn(OWNER, TOKENS);
  return {
    app: createApp({
      auth: { login, accounts, viewer: () => github.viewer(), publicUrl: PUBLIC_URL },
      connections: async () => ok(connectionsOf(github, publicRepos)),
      versions: openPipelineVersions(new DatabaseSync(':memory:')),
      now,
      clientDir: '/nonexistent',
    }),
    headers: [sessionCookie(sessionId)],
  };
};

describe('the configured public repos, read from the real GitHub API', () => {
  it('starts on the three secrets alone, with three repos to read', () => {
    // Every test below runs once for each of these repos, so none of them may pass by there being none.
    expect(config).toMatchObject({ ok: true });
    expect(publicRepos).toHaveLength(3);
  });

  it('lists exactly the repos the connection is configured with', () =>
    withApi(liveApp(), async (api) => {
      const listed = await api.get(`/api/connections/${PUBLIC}/repos`, 200, RepoList);
      expect(listed.repos.map((repo) => slugText(repo).toLowerCase())).toEqual(
        publicRepos.map((repo) => slugText(repo).toLowerCase()),
      );
    }));

  it.each(publicRepos)(
    '$owner/$name: resolves its newest tag, reads the tree, opens main.nf and pins the commit',
    (repo) =>
      withApi(liveApp(), async (api) => {
        const base = `/api/connections/${PUBLIC}/repos/${repo.owner}/${repo.name}`;

        const refs = await api.get(`${base}/refs`, 200, RefListing);
        expect(refs.branches.entries.map((branch) => branch.name)).toContain(refs.defaultBranch);
        const tag = Tagged.parse(refs.tags.entries).listedFirst;

        const branchQuery = `type=branch&name=${encodeURIComponent(refs.defaultBranch)}`;
        const branch = await api.get(`${base}/resolve?${branchQuery}`, 200, ResolvedRef);
        expect(branch.ref).toEqual({ type: 'branch', name: refs.defaultBranch });
        const tagQuery = `type=tag&name=${encodeURIComponent(tag.name)}`;
        const resolved = await api.get(`${base}/resolve?${tagQuery}`, 200, ResolvedRef);
        // The tag list and the lookup are two different GitHub endpoints and must agree on the commit.
        expect(resolved.sha).toBe(tag.sha);

        const tree = await api.get(`${base}/commits/${resolved.sha}/tree`, 200, Tree);
        expect(tree.coverage).toBe('complete');
        expect(tree.entries.map((entry) => entry.path)).toContain('main.nf');

        const mainNf = TextFile.parse(
          await api.get(`${base}/commits/${resolved.sha}/file?path=main.nf`, 200, FileView),
        );
        expect(mainNf.text).toContain('workflow');
        expect(mainNf.kind).toMatchObject({
          use: 'import',
          importable: { as: 'workflow', descriptorType: 'NFL' },
        });

        const saved = await api.post(
          '/api/pipeline-versions',
          {
            connectionId: PUBLIC,
            repo,
            ref: { type: 'tag', name: tag.name },
            sha: resolved.sha,
            entry: 'main.nf',
          },
          201,
          SavedVersion,
        );
        expect(saved.version.sha).toBe(tag.sha);
        expect(saved.version.entry).toBe('main.nf');
        expect(
          await api.get(`/api/pipeline-versions/${saved.version.id}`, 200, PipelineVersion),
        ).toEqual(saved.version);
      }),
  );
});
