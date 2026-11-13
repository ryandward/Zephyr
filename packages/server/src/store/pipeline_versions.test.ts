import { DatabaseSync } from 'node:sqlite';
import { PipelineVersion } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { openPipelineVersions } from './pipeline_versions.js';

const workflow = (id: string, owner: string, name: string): PipelineVersion =>
  PipelineVersion.parse({
    id,
    ownerId: 'owner-under-test',
    connectionId: 'public',
    repo: { owner, name },
    sha: '2d567ea66333df4e6b884ee4fafa0408b5061ae7',
    entry: 'main.nf',
    language: 'Nextflow',
    importedAs: { as: 'workflow', descriptorType: 'NFL' },
    savedFrom: { type: 'tag', name: 'v0.3.0' },
    savedAt: '2026-11-13T20:00:00.000Z',
  });

const script = (id: string, entry: string): PipelineVersion =>
  PipelineVersion.parse({
    id,
    ownerId: 'owner-under-test',
    connectionId: 'public',
    repo: { owner: 'seqeralabs', name: 'nf-canary' },
    sha: '2d567ea66333df4e6b884ee4fafa0408b5061ae7',
    entry,
    language: 'Python',
    importedAs: { as: 'script' },
    savedFrom: { type: 'tag', name: 'v0.3.0' },
    savedAt: '2026-11-13T20:00:00.000Z',
  });

describe('the entry_versions table', () => {
  it('refuses an UPDATE, so no code path, present or future, can move a saved version', async () => {
    const db = new DatabaseSync(':memory:');
    const versions = openPipelineVersions(db);
    const first = workflow('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'seqeralabs', 'nf-canary');
    await versions.save(first);

    expect(() =>
      db.exec("UPDATE entry_versions SET sha = 'cd458e9f13f3f38858ac54e880450392a6fab838'"),
    ).toThrow('a saved pipeline version never changes');
    expect(() => db.exec("UPDATE entry_versions SET entry_path = 'bin/other.py'")).toThrow(
      'a saved pipeline version never changes',
    );
    expect(await versions.list(first.ownerId)).toEqual([first]);
  });

  it('treats two spellings of one GitHub repo as the same pin', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const first = workflow('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'seqeralabs', 'nf-canary');
    const respelled = workflow('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a02', 'SeqeraLabs', 'NF-Canary');

    expect(await versions.save(first)).toEqual({ status: 'created', version: first });
    expect(await versions.save(respelled)).toEqual({ status: 'existing', version: first });
    expect(await versions.list(first.ownerId)).toEqual([first]);
  });

  it('pins each file of a commit on its own, and tells two spellings of a path apart as git does', async () => {
    const versions = openPipelineVersions(new DatabaseSync(':memory:'));
    const pipeline = workflow('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'seqeralabs', 'nf-canary');
    const qc = script('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a02', 'bin/qc.py');
    const shouted = script('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a03', 'bin/QC.py');
    const again = script('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a04', 'bin/qc.py');

    expect((await versions.save(pipeline)).status).toBe('created');
    expect((await versions.save(qc)).status).toBe('created');
    expect((await versions.save(shouted)).status).toBe('created');
    expect(await versions.save(again)).toEqual({ status: 'existing', version: qc });

    // Read back, each row is field for field what was saved: a script comes back with no descriptor type.
    const saved = await versions.list(pipeline.ownerId);
    expect(saved).toHaveLength(3);
    expect(saved).toContainEqual(pipeline);
    expect(saved).toContainEqual(qc);
    expect(saved).toContainEqual(shouted);
  });

  it('cannot hold a script with a descriptor type, or a workflow without one', async () => {
    const db = new DatabaseSync(':memory:');
    openPipelineVersions(db);
    const row = (importedAs: string, descriptorType: string): string => `
      INSERT INTO entry_versions VALUES
        ('7b0c1f0e-5c1a-4f6e-9a39-0f6f4f1f2a01', 'o', 'public', 'seqeralabs', 'nf-canary',
         '2d567ea66333df4e6b884ee4fafa0408b5061ae7', 'main.nf', 'Nextflow',
         '${importedAs}', ${descriptorType}, 'tag', 'v0.3.0', '2026-11-13T20:00:00.000Z')
    `;
    expect(() => db.exec(row('script', "'NFL'"))).toThrow('CHECK constraint failed');
    expect(() => db.exec(row('workflow', 'NULL'))).toThrow('CHECK constraint failed');
    // The control: the same statement with a kind and a descriptor type that agree is accepted.
    expect(() => db.exec(row('workflow', "'NFL'"))).not.toThrow();
  });
});
