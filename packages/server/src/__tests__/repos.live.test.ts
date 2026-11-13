/**
 * The whole slice against the real GitHub API with no credential, for the three public repos the
 * service is configured with by default. `npm run test:live` runs it. One run spends about 27 of the
 * 60 requests an hour GitHub gives an anonymous address, so it is kept out of `npm test`.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  FileView,
  must,
  PipelineVersion,
  RefListing,
  RepoList,
  ResolvedRef,
  SavedVersion,
  slugText,
  Tree,
} from '@zephyr/shared';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { readConfig } from '../config.js';
import { publicConnection } from '../connections.js';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import { OWNER, PUBLIC, withApi } from './support.js';

/** An empty environment, so these are the three repos the service ships configured with. */
const config = readConfig({});
const now = (): Date => new Date();

const liveApp = (): Express =>
  createApp({
    connections: [
      publicConnection(
        { summary: { id: PUBLIC, label: 'live GitHub' }, repos: config.publicRepos },
        { fetch, now },
      ),
    ],
    versions: openPipelineVersions(new DatabaseSync(':memory:')),
    now,
    clientDir: '/nonexistent',
  });

describe('the configured public repos, read from the real GitHub API', () => {
  it('lists exactly the repos the connection is configured with', () =>
    withApi(liveApp(), async (api) => {
      const listed = await api.get(`/api/connections/${PUBLIC}/repos`, 200, RepoList);
      expect(listed.repos.map((repo) => slugText(repo).toLowerCase())).toEqual(
        config.publicRepos.map((repo) => slugText(repo).toLowerCase()),
      );
    }));

  it.each(config.publicRepos)(
    '$owner/$name: resolves its newest tag, reads the tree, opens main.nf and pins the commit',
    (repo) =>
      withApi(liveApp(), async (api) => {
        const base = `/api/connections/${PUBLIC}/repos/${repo.owner}/${repo.name}`;

        const refs = await api.get(`${base}/refs`, 200, RefListing);
        expect(refs.branches.entries.map((branch) => branch.name)).toContain(refs.defaultBranch);
        const tag = must(refs.tags.entries[0], `${slugText(repo)} has at least one tag`);

        const branchQuery = `type=branch&name=${encodeURIComponent(refs.defaultBranch)}`;
        const branch = await api.get(`${base}/resolve?${branchQuery}`, 200, ResolvedRef);
        expect(branch.ref).toEqual({ type: 'branch', name: refs.defaultBranch });
        const tagQuery = `type=tag&name=${encodeURIComponent(tag.name)}`;
        const resolved = await api.get(`${base}/resolve?${tagQuery}`, 200, ResolvedRef);
        // The tag list and the lookup are two different GitHub endpoints and must agree on the commit.
        expect(resolved.sha).toBe(tag.sha);

        // Reading the reply as the complete case fails the test if GitHub truncated any of these trees.
        const tree = await api.get(`${base}/commits/${resolved.sha}/tree`, 200, Tree.options[0]);
        expect(tree.signals).toMatchObject({ mainNf: true, nextflowConfig: true });

        const mainNf = await api.get(
          `${base}/commits/${resolved.sha}/file?path=main.nf`,
          200,
          FileView,
        );
        expect(mainNf.body).toBe('text');
        expect(FileView.options[0].parse(mainNf).text).toContain('workflow');

        const saved = await api.post(
          `/api/owners/${OWNER}/pipeline-versions`,
          {
            connectionId: PUBLIC,
            repo,
            ref: { type: 'tag', name: tag.name },
            sha: resolved.sha,
          },
          201,
          SavedVersion,
        );
        expect(saved.version.sha).toBe(tag.sha);
        expect(
          await api.get(
            `/api/owners/${OWNER}/pipeline-versions/${saved.version.id}`,
            200,
            PipelineVersion,
          ),
        ).toEqual(saved.version);
      }),
  );
});
