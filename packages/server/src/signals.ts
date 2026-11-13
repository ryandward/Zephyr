/**
 * What a commit's tree says about running the repo, read from the listing alone. No file is opened
 * and nothing is executed.
 */
import type { PipelineSignals, Sha, Tree, TreeEntry } from '@zephyr/shared';

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/**
 * Nextflow reads `main.nf`, `nextflow.config` and `nextflow_schema.json` from the repo root, so a copy
 * deeper in the tree (every nf-core module carries its own `main.nf`) does not make the repo a
 * pipeline. A Dockerfile can sit anywhere, so every path named exactly `Dockerfile` is reported.
 */
export const detectSignals = (entries: ReadonlyArray<TreeEntry>): PipelineSignals => {
  const files = entries.filter((entry) => entry.type === 'file');
  return {
    mainNf: files.some((file) => file.path === 'main.nf'),
    nextflowConfig: files.some((file) => file.path === 'nextflow.config'),
    nextflowSchema: files.some((file) => file.path === 'nextflow_schema.json'),
    dockerfiles: files
      .filter((file) => baseName(file.path) === 'Dockerfile')
      .map((file) => file.path),
  };
};

/** A truncated listing cannot say a file is absent, so it gets no signals instead of signals that may be wrong. */
export const toTree = (sha: Sha, entries: ReadonlyArray<TreeEntry>, truncated: boolean): Tree =>
  truncated
    ? { coverage: 'truncated', sha, entries }
    : { coverage: 'complete', sha, entries, signals: detectSignals(entries) };
