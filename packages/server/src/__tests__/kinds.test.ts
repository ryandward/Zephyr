/**
 * What a clicked file is, and what that lets a person save. GitHub Linguist decides the first from the
 * file's name and text; the tests below hold the service to passing that answer on and to deciding the
 * second from it alone. `main.nf` is nf-canary's own, as GitHub sent it. The other files are text these
 * tests wrote, since nf-canary has no script, notebook or other workflow language to record.
 */
import { DatabaseSync } from 'node:sqlite';
import {
  ErrorBody,
  FileView,
  PipelineVersionList,
  SavedVersion,
  TextFile,
  type FileKind,
} from '@zephyr/shared';
import { describe, expect, it } from 'vitest';
import { openPipelineVersions } from '../store/pipeline_versions.js';
import {
  appOver,
  github,
  NF_CANARY,
  PUBLIC,
  replay,
  SHA_A,
  withApi,
  written,
  type Api,
  type Recorded,
} from './support.js';

const AT_A = `/api/connections/${PUBLIC}/repos/${NF_CANARY.owner}/${NF_CANARY.name}/commits/${SHA_A}`;
const VERSIONS = '/api/pipeline-versions';

const files: ReadonlyArray<Recorded> = [
  written('bin/qc.py', 'import sys\n\nprint(sys.argv[1])\n'),
  // No extension: only the shebang line says what runs it.
  written('bin/align', '#!/usr/bin/env bash\nset -euo pipefail\nbwa mem "$1" "$2"\n'),
  written('analysis/plot.R', 'library(ggplot2)\nargs <- commandArgs(trailingOnly = TRUE)\n'),
  written('workflows/align.wdl', 'version 1.0\n\nworkflow align {\n}\n'),
  written('tools/cat.cwl', 'cwlVersion: v1.2\nclass: CommandLineTool\nbaseCommand: cat\n'),
  written('notebooks/explore.ipynb', '{"cells": [], "metadata": {}, "nbformat": 4, "nbformat_minor": 5}\n'),
  written('Snakefile', 'rule all:\n    input:\n        "results/done.txt"\n'),
  written('docs/usage.md', '# Usage\n\nRun it.\n'),
  written('environment.yml', 'name: qc\ndependencies:\n  - python=3.12\n'),
  written('notes.zzz', 'nothing Linguist has a name for\n'),
];

const recorded = <T>(run: (api: Api) => Promise<T>): Promise<T> =>
  withApi(
    appOver(
      replay(github(SHA_A).concat(files)),
      openPipelineVersions(new DatabaseSync(':memory:')),
    ),
    run,
  );

const kindOf = async (api: Api, path: string): Promise<FileKind> =>
  TextFile.parse(await api.get(`${AT_A}/file?path=${path}`, 200, FileView)).kind;

const save = (entry: string): unknown => ({
  connectionId: PUBLIC,
  repo: NF_CANARY,
  ref: { type: 'tag', name: 'v0.3.0' },
  sha: SHA_A,
  entry,
});

describe('what a clicked file is', () => {
  it('is a workflow when it is written in a language a registry files workflows under', () =>
    recorded(async (api) => {
      expect(await kindOf(api, 'main.nf')).toEqual({
        use: 'import',
        language: { name: 'Nextflow', highlight: 'groovy' },
        importable: { as: 'workflow', descriptorType: 'NFL' },
      });
      expect(await kindOf(api, 'workflows/align.wdl')).toMatchObject({
        language: { name: 'WDL' },
        importable: { as: 'workflow', descriptorType: 'WDL' },
      });
      expect(await kindOf(api, 'tools/cat.cwl')).toMatchObject({
        language: { name: 'Common Workflow Language' },
        importable: { as: 'workflow', descriptorType: 'CWL' },
      });
      // A Snakefile is Python to look at. Linguist tells the two apart, and the registry has a type for it.
      expect(await kindOf(api, 'Snakefile')).toMatchObject({
        language: { name: 'Snakemake' },
        importable: { as: 'workflow', descriptorType: 'SMK' },
      });
    }));

  it('is a script when Linguist lists an interpreter for its language, whatever it is named', () =>
    recorded(async (api) => {
      expect(await kindOf(api, 'bin/qc.py')).toEqual({
        use: 'import',
        language: { name: 'Python', highlight: 'python' },
        importable: { as: 'script' },
      });
      expect(await kindOf(api, 'analysis/plot.R')).toMatchObject({
        language: { name: 'R' },
        importable: { as: 'script' },
      });
      // The name says nothing here. Linguist reads `#!/usr/bin/env bash` and calls the file Shell.
      expect(await kindOf(api, 'bin/align')).toEqual({
        use: 'import',
        language: { name: 'Shell', highlight: 'sh' },
        importable: { as: 'script' },
      });
      expect(await kindOf(api, 'notebooks/explore.ipynb')).toMatchObject({
        language: { name: 'Jupyter Notebook' },
        importable: { as: 'notebook' },
      });
    }));

  it('is only for reading when nothing runs it, and is unrecognized when Linguist has no name for it', () =>
    recorded(async (api) => {
      expect(await kindOf(api, 'docs/usage.md')).toEqual({
        use: 'read',
        language: { name: 'Markdown', highlight: 'markdown' },
      });
      expect(await kindOf(api, 'environment.yml')).toMatchObject({
        use: 'read',
        language: { name: 'YAML' },
      });
      expect(await kindOf(api, 'notes.zzz')).toEqual({ use: 'unrecognized' });
    }));
});

describe('saving a file', () => {
  it('records what the service read the file to be, as many files of one commit as a person picks', () =>
    recorded(async (api) => {
      const workflow = await api.post(VERSIONS, save('main.nf'), 201, SavedVersion);
      expect(workflow.version).toMatchObject({
        entry: 'main.nf',
        language: 'Nextflow',
        importedAs: { as: 'workflow', descriptorType: 'NFL' },
      });
      const script = await api.post(VERSIONS, save('bin/qc.py'), 201, SavedVersion);
      expect(script.version).toMatchObject({
        entry: 'bin/qc.py',
        language: 'Python',
        importedAs: { as: 'script' },
      });
      expect(script.version.id).not.toBe(workflow.version.id);

      // The same file of the same commit a second time is the record it already has.
      expect(await api.post(VERSIONS, save('bin/qc.py'), 200, SavedVersion)).toEqual({
        status: 'existing',
        version: script.version,
      });
      const saved = (await api.get(VERSIONS, 200, PipelineVersionList)).versions;
      expect(saved.map((version) => version.entry).toSorted()).toEqual(['bin/qc.py', 'main.nf']);
    }));

  it('refuses a file nothing runs, even when the request claims it is a workflow', () =>
    recorded(async (api) => {
      // The control: the same request for a file that is a workflow is accepted.
      await api.post(VERSIONS, save('main.nf'), 201, SavedVersion);

      const claimed = {
        connectionId: PUBLIC,
        repo: NF_CANARY,
        ref: { type: 'tag', name: 'v0.3.0' },
        sha: SHA_A,
        entry: 'docs/usage.md',
        language: 'Nextflow',
        importedAs: { as: 'workflow', descriptorType: 'NFL' },
      };
      const refused = await api.post(VERSIONS, claimed, 422, ErrorBody);
      expect(refused.error).toEqual({ reason: 'not_importable', path: 'docs/usage.md' });
      expect((await api.post(VERSIONS, save('notes.zzz'), 422, ErrorBody)).error).toEqual({
        reason: 'not_importable',
        path: 'notes.zzz',
      });
      expect((await api.post(VERSIONS, save('bin'), 422, ErrorBody)).error).toEqual({
        reason: 'not_a_file',
        entry: 'directory',
      });
      const saved = (await api.get(VERSIONS, 200, PipelineVersionList)).versions;
      expect(saved.map((version) => version.entry)).toEqual(['main.nf']);
    }));
});
