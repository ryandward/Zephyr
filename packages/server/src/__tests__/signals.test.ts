import { Sha, TreeEntry } from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { detectSignals, toTree } from '../signals.js';

const Entries = z.array(TreeEntry).readonly();

describe('the pipeline signals read from a tree', () => {
  it('counts the Nextflow files only at the repo root', () => {
    // An nf-core repo: every module and subworkflow carries its own main.nf and nextflow.config.
    const nested = Entries.parse([
      { type: 'directory', path: 'modules' },
      { type: 'file', path: 'modules/fastqc/main.nf', size: 10 },
      { type: 'file', path: 'tests/nextflow.config', size: 10 },
      { type: 'file', path: 'assets/nextflow_schema.json', size: 10 },
    ]);
    expect(detectSignals(nested)).toEqual({
      mainNf: false,
      nextflowConfig: false,
      nextflowSchema: false,
      dockerfiles: [],
    });

    const atRoot = Entries.parse([
      { type: 'file', path: 'main.nf', size: 10 },
      { type: 'file', path: 'nextflow.config', size: 10 },
      { type: 'file', path: 'nextflow_schema.json', size: 10 },
    ]);
    expect(detectSignals(atRoot)).toEqual({
      mainNf: true,
      nextflowConfig: true,
      nextflowSchema: true,
      dockerfiles: [],
    });
  });

  it('counts a Dockerfile at any depth, by its exact name and only when it is a file', () => {
    const entries = Entries.parse([
      { type: 'file', path: 'Dockerfile', size: 10 },
      { type: 'file', path: 'docker/gpu/Dockerfile', size: 10 },
      { type: 'file', path: 'Dockerfile.md', size: 10 },
      { type: 'file', path: 'docs/my-Dockerfile', size: 10 },
      { type: 'directory', path: 'images/Dockerfile' },
      { type: 'symlink', path: 'legacy/Dockerfile' },
    ]);
    expect(detectSignals(entries).dockerfiles).toEqual(['Dockerfile', 'docker/gpu/Dockerfile']);
  });

  it('gives a truncated tree no signals, because a cut-off listing cannot say a file is absent', () => {
    const sha = Sha.parse('2d567ea66333df4e6b884ee4fafa0408b5061ae7');
    const entries = Entries.parse([{ type: 'file', path: 'README.md', size: 10 }]);
    expect(toTree(sha, entries, true)).toStrictEqual({ coverage: 'truncated', sha, entries });
    expect(toTree(sha, entries, false)).toStrictEqual({
      coverage: 'complete',
      sha,
      entries,
      signals: { mainNf: false, nextflowConfig: false, nextflowSchema: false, dockerfiles: [] },
    });
  });
});
