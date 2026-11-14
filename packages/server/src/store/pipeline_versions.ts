/**
 * The only module that reads or writes the `entry_versions` table. A row pins one file of one owner's
 * repo to one commit SHA, and this module can insert a row and read rows and nothing else: it has no
 * operation that changes a saved row, and the table refuses an UPDATE from anywhere.
 *
 * The first slice kept repo-level pins in a `pipeline_versions` table that named no file. A pin with
 * no entry cannot be read as one of these rows, so that table is left as it was and nothing reads it.
 *
 * @module
 */
import type { DatabaseSync } from 'node:sqlite';
import {
  fail,
  ok,
  PipelineVersion,
  type ApiError,
  type OwnerId,
  type Result,
  type SavedVersion,
  type VersionId,
} from '@zephyr/shared';
import { z } from 'zod';

/**
 * GitHub compares owner and repository names without case, so the uniqueness of the pin does too; a
 * path inside a repo is compared exactly, as git compares it. `saved_from_*` is the branch or tag the
 * person picked; it is a label and no query ever resolves it. A descriptor type belongs to a workflow
 * and to nothing else, and the CHECK holds the table to that.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS entry_versions (
    id              TEXT PRIMARY KEY,
    owner_id        TEXT NOT NULL,
    connection_id   TEXT NOT NULL,
    repo_owner      TEXT NOT NULL COLLATE NOCASE,
    repo_name       TEXT NOT NULL COLLATE NOCASE,
    sha             TEXT NOT NULL,
    entry_path      TEXT NOT NULL,
    language        TEXT NOT NULL,
    imported_as     TEXT NOT NULL,
    descriptor_type TEXT,
    saved_from_type TEXT NOT NULL,
    saved_from_name TEXT NOT NULL,
    saved_at        TEXT NOT NULL,
    UNIQUE (owner_id, repo_owner, repo_name, sha, entry_path),
    CHECK ((imported_as = 'workflow') = (descriptor_type IS NOT NULL))
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS entry_versions_are_immutable
  BEFORE UPDATE ON entry_versions
  BEGIN
    SELECT RAISE(ABORT, 'a saved pipeline version never changes');
  END;
`;

const Columns = z.object({
  id: z.string(),
  owner_id: z.string(),
  connection_id: z.string(),
  repo_owner: z.string(),
  repo_name: z.string(),
  sha: z.string(),
  entry_path: z.string(),
  language: z.string(),
  saved_from_type: z.string(),
  saved_from_name: z.string(),
  saved_at: z.string(),
});

const version = (
  row: z.infer<typeof Columns>,
  importedAs:
    | { readonly as: 'workflow'; readonly descriptorType: string }
    | { readonly as: 'script' }
    | { readonly as: 'notebook' },
) => ({
  id: row.id,
  ownerId: row.owner_id,
  connectionId: row.connection_id,
  repo: { owner: row.repo_owner, name: row.repo_name },
  sha: row.sha,
  entry: row.entry_path,
  language: row.language,
  importedAs,
  savedFrom: { type: row.saved_from_type, name: row.saved_from_name },
  savedAt: row.saved_at,
});

/**
 * A row as the table holds it. The NULL in `descriptor_type` is read here and nowhere else: it means
 * the row is a script or a notebook, which have no descriptor type to record.
 */
const Row = z
  .union([
    Columns.extend({ imported_as: z.literal('workflow'), descriptor_type: z.string() }).transform(
      (row) => version(row, { as: 'workflow', descriptorType: row.descriptor_type }),
    ),
    Columns.extend({ imported_as: z.literal('script'), descriptor_type: z.null() }).transform(
      (row) => version(row, { as: 'script' }),
    ),
    Columns.extend({ imported_as: z.literal('notebook'), descriptor_type: z.null() }).transform(
      (row) => version(row, { as: 'notebook' }),
    ),
  ])
  .pipe(PipelineVersion);

const Rows = z.array(Row).readonly();

/** The unique pin guarantees exactly one row once the insert has run, whether it inserted or met the earlier row. */
const PinnedRow = z.tuple([Row]);

/** The primary key admits one row or none, and none means the version does not exist for this owner. */
const RowById = z.union([
  z.tuple([Row]).transform(([found]): Result<PipelineVersion, ApiError> => ok(found)),
  z
    .tuple([])
    .transform(
      (): Result<PipelineVersion, ApiError> =>
        fail({ reason: 'not_found', resource: 'pipeline_version' }),
    ),
]);

export type PipelineVersions = {
  /** Saves the candidate unless this owner already pinned this file of this repo at this SHA, and says which happened. */
  readonly save: (candidate: PipelineVersion) => Promise<SavedVersion>;
  readonly list: (ownerId: OwnerId) => Promise<ReadonlyArray<PipelineVersion>>;
  readonly find: (ownerId: OwnerId, id: VersionId) => Promise<Result<PipelineVersion, ApiError>>;
};

export const openPipelineVersions = (db: DatabaseSync): PipelineVersions => {
  db.exec(SCHEMA);
  // Two statements, so the one for a script or a notebook writes its NULL in SQL and no caller passes one.
  const insertWorkflow = db.prepare(`
    INSERT INTO entry_versions
      (id, owner_id, connection_id, repo_owner, repo_name, sha, entry_path, language,
       imported_as, descriptor_type, saved_from_type, saved_from_name, saved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'workflow', ?, ?, ?, ?)
    ON CONFLICT (owner_id, repo_owner, repo_name, sha, entry_path) DO NOTHING
  `);
  const insertOther = db.prepare(`
    INSERT INTO entry_versions
      (id, owner_id, connection_id, repo_owner, repo_name, sha, entry_path, language,
       imported_as, descriptor_type, saved_from_type, saved_from_name, saved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    ON CONFLICT (owner_id, repo_owner, repo_name, sha, entry_path) DO NOTHING
  `);
  const byPin = db.prepare(`
    SELECT * FROM entry_versions
    WHERE owner_id = ? AND repo_owner = ? AND repo_name = ? AND sha = ? AND entry_path = ?
  `);
  const byOwner = db.prepare(`
    SELECT * FROM entry_versions WHERE owner_id = ? ORDER BY saved_at DESC, id
  `);
  const byId = db.prepare(`
    SELECT * FROM entry_versions WHERE owner_id = ? AND id = ?
  `);

  const insert = (candidate: PipelineVersion): void => {
    switch (candidate.importedAs.as) {
      case 'workflow':
        insertWorkflow.run(
          candidate.id,
          candidate.ownerId,
          candidate.connectionId,
          candidate.repo.owner,
          candidate.repo.name,
          candidate.sha,
          candidate.entry,
          candidate.language,
          candidate.importedAs.descriptorType,
          candidate.savedFrom.type,
          candidate.savedFrom.name,
          candidate.savedAt,
        );
        return;
      case 'script':
      case 'notebook':
        insertOther.run(
          candidate.id,
          candidate.ownerId,
          candidate.connectionId,
          candidate.repo.owner,
          candidate.repo.name,
          candidate.sha,
          candidate.entry,
          candidate.language,
          candidate.importedAs.as,
          candidate.savedFrom.type,
          candidate.savedFrom.name,
          candidate.savedAt,
        );
        return;
    }
  };

  return {
    save: async (candidate) => {
      insert(candidate);
      const [pinned] = PinnedRow.parse(
        byPin.all(
          candidate.ownerId,
          candidate.repo.owner,
          candidate.repo.name,
          candidate.sha,
          candidate.entry,
        ),
      );
      return { status: pinned.id === candidate.id ? 'created' : 'existing', version: pinned };
    },
    list: async (ownerId) => Rows.parse(byOwner.all(ownerId)),
    find: async (ownerId, id) => RowById.parse(byId.all(ownerId, id)),
  };
};
