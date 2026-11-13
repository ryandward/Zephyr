/**
 * The invariant this service exists for: a saved pipeline version is a commit SHA, and nothing that
 * happens to the tag or branch it was saved from can change it.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  ErrorBody,
  PipelineVersion,
  PipelineVersionList,
  RefListing,
  ResolvedRef,
  SavedVersion,
  Tree,
  type Ref,
  type Sha,
} from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  appAs,
  appOver,
  github,
  NF_CANARY,
  PUBLIC,
  replay,
  SHA_A,
  SHA_B,
  SOMEONE_ELSE,
  withApi,
} from './support.js';

const TAG: Ref = { type: 'tag', name: 'v0.3.0' };
const REPO = `/api/connections/${PUBLIC}/repos/${NF_CANARY.owner}/${NF_CANARY.name}`;
const RESOLVE_TAG = `${REPO}/resolve?type=tag&name=v0.3.0`;
const VERSIONS = '/api/pipeline-versions';

const treeAt = (sha: Sha): string => `${REPO}/commits/${sha}/tree`;
const saveAt = (sha: Sha): unknown => ({
  connectionId: PUBLIC,
  repo: NF_CANARY,
  ref: TAG,
  sha,
  entry: 'main.nf',
});

describe('a saved pipeline version', () => {
  it('stays on its SHA after the tag it was saved from is pointed at another commit', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));

    // GitHub as recorded: the tag v0.3.0 points at commit A, and the version is saved from that tag.
    const saved = await withApi(appOver(replay(github(SHA_A)), versions), async (api) => {
      const resolved = await api.get(RESOLVE_TAG, 200, ResolvedRef);
      expect(resolved.sha).toBe(SHA_A);
      return api.post(VERSIONS, saveAt(resolved.sha), 201, SavedVersion);
    });
    expect(saved.status).toBe('created');
    expect(saved.version.sha).toBe(SHA_A);
    expect(saved.version.savedFrom).toEqual(TAG);

    // The same store behind a GitHub where the name v0.3.0 now points at commit B.
    await withApi(appOver(replay(github(SHA_B)), versions), async (api) => {
      // The control: the fixture really moved the tag, in the lookup and in the tag list. Without
      // these two assertions everything below would also pass against a tag that never moved.
      expect((await api.get(RESOLVE_TAG, 200, ResolvedRef)).sha).toBe(SHA_B);
      const refs = await api.get(`${REPO}/refs`, 200, RefListing);
      expect(refs.tags.entries.filter((tag) => tag.name === TAG.name)).toEqual([
        { name: TAG.name, sha: SHA_B },
      ]);

      // The saved version did not follow the tag: read back alone and in the owner's list, it is
      // field for field the record the save returned.
      const reread = await api.get(`${VERSIONS}/${saved.version.id}`, 200, PipelineVersion);
      expect(reread).toEqual(saved.version);
      expect(reread.sha).toBe(SHA_A);
      expect((await api.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([saved.version]);

      // Opening the saved version reads commit A's tree, which is not the tree the tag shows now.
      const pinned = await api.get(treeAt(reread.sha), 200, Tree);
      const moved = await api.get(treeAt(SHA_B), 200, Tree);
      expect(pinned.entries).toHaveLength(67);
      expect(moved.entries).toHaveLength(51);
    });
  });

  it('is joined by a second version, and not replaced, when the moved tag is saved again', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const first = await withApi(appOver(replay(github(SHA_A)), versions), (api) =>
      api.post(VERSIONS, saveAt(SHA_A), 201, SavedVersion),
    );

    await withApi(appOver(replay(github(SHA_B)), versions), async (api) => {
      const second = await api.post(VERSIONS, saveAt(SHA_B), 201, SavedVersion);
      expect(second.version.id).not.toBe(first.version.id);
      expect(second.version.sha).toBe(SHA_B);

      const list = await api.get(VERSIONS, 200, PipelineVersionList);
      expect(list.versions.map((version) => version.sha).toSorted()).toEqual(
        [SHA_A, SHA_B].toSorted(),
      );
      expect(await api.get(`${VERSIONS}/${first.version.id}`, 200, PipelineVersion)).toEqual(
        first.version,
      );
    });
  });

  it('is refused when the caller holds a SHA the tag no longer points at', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));

    // The caller opened the tag while it pointed at A; by the time it saves, the tag points at B.
    await withApi(appOver(replay(github(SHA_B)), versions), async (api) => {
      const refused = await api.post(VERSIONS, saveAt(SHA_A), 409, ErrorBody);
      expect(refused.error).toEqual({
        reason: 'ref_moved',
        ref: TAG,
        expected: SHA_A,
        actual: SHA_B,
      });
      expect((await api.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([]);
    });
  });

  it('is saved once per owner, repo and SHA, however many times it is asked for', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));

    await withApi(appOver(replay(github(SHA_A)), versions), async (api) => {
      const first = await api.post(VERSIONS, saveAt(SHA_A), 201, SavedVersion);
      const again = await api.post(VERSIONS, saveAt(SHA_A), 200, SavedVersion);
      expect(again).toEqual({ status: 'existing', version: first.version });
      expect((await api.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([first.version]);

      // Someone else signed in over the same store pins the same commit. They get a record of their
      // own and see only that one: no request names an owner, so there is no id of the first owner's
      // for them to put in a URL.
      const elsewhere = appAs(SOMEONE_ELSE, [NF_CANARY], replay(github(SHA_A)), versions);
      await withApi(elsewhere, async (other) => {
        const theirs = await other.post(VERSIONS, saveAt(SHA_A), 201, SavedVersion);
        expect(theirs.version.id).not.toBe(first.version.id);
        expect(theirs.version.ownerId).toBe(SOMEONE_ELSE.ownerId);
        expect((await other.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([
          theirs.version,
        ]);
        await other.get(`${VERSIONS}/${first.version.id}`, 404, ErrorBody);
      });
      expect((await api.get(VERSIONS, 200, PipelineVersionList)).versions).toEqual([first.version]);
    });
  });
});
