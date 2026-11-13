import { DatabaseSync } from 'node:sqlite';
import { PipelineVersion } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { openPipelineVersions } from './pipeline_versions.js';

const candidate = (id: string, owner: string, name: string): PipelineVersion =>
  PipelineVersion.parse({
    id,
    ownerId: 'owner-under-test',
    connectionId: 'public',
    repo: { owner, name },
    sha: '2d567ea66333df4e6b884ee4fafa0408b5061ae7',
    savedFrom: { type: 'tag', name: 'v0.3.0' },
    savedAt: '2026-11-13T20:00:00.000Z',
  });

describe('the pipeline_versions table', () => {
  it('refuses an UPDATE, so no code path, present or future, can move a saved version', async () => {
    const db = new DatabaseSync(':memory:');
    const versions = openPipelineVersions(db);
    const first = candidate('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'seqeralabs', 'nf-canary');
    await versions.save(first);

    expect(() =>
      db.exec("UPDATE pipeline_versions SET sha = 'cd458e9f13f3f38858ac54e880450392a6fab838'"),
    ).toThrow('a saved pipeline version never changes');
    expect(await versions.list(first.ownerId)).toEqual([first]);
  });

  it('treats two spellings of one GitHub repo as the same pin', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const first = candidate('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'seqeralabs', 'nf-canary');
    const respelled = candidate('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a02', 'SeqeraLabs', 'NF-Canary');

    expect(await versions.save(first)).toEqual({ status: 'created', version: first });
    expect(await versions.save(respelled)).toEqual({ status: 'existing', version: first });
    expect(await versions.list(first.ownerId)).toEqual([first]);
  });
});
