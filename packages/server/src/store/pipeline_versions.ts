/**
 * The only module that reads or writes the `pipeline_versions` table. A row pins one owner's repo to
 * one commit SHA, and this module can insert a row and read rows and nothing else: it has no
 * operation that changes a saved row, and the table refuses an UPDATE from anywhere.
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
 * GitHub compares owner and repository names without case, so the uniqueness of
 * (owner_id, repo, sha) does too. `saved_from_*` is the branch or tag the person picked; it is a
 * label and no query ever resolves it.
 */
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS pipeline_versions (
    id              TEXT PRIMARY KEY,
    owner_id        TEXT NOT NULL,
    connection_id   TEXT NOT NULL,
    repo_owner      TEXT NOT NULL COLLATE NOCASE,
    repo_name       TEXT NOT NULL COLLATE NOCASE,
    sha             TEXT NOT NULL,
    saved_from_type TEXT NOT NULL,
    saved_from_name TEXT NOT NULL,
    saved_at        TEXT NOT NULL,
    UNIQUE (owner_id, repo_owner, repo_name, sha)
  ) STRICT;

  CREATE TRIGGER IF NOT EXISTS pipeline_versions_are_immutable
  BEFORE UPDATE ON pipeline_versions
  BEGIN
    SELECT RAISE(ABORT, 'a saved pipeline version never changes');
  END;
`;

const Row = z
  .object({
    id: z.string(),
    owner_id: z.string(),
    connection_id: z.string(),
    repo_owner: z.string(),
    repo_name: z.string(),
    sha: z.string(),
    saved_from_type: z.string(),
    saved_from_name: z.string(),
    saved_at: z.string(),
  })
  .transform((row) => ({
    id: row.id,
    ownerId: row.owner_id,
    connectionId: row.connection_id,
    repo: { owner: row.repo_owner, name: row.repo_name },
    sha: row.sha,
    savedFrom: { type: row.saved_from_type, name: row.saved_from_name },
    savedAt: row.saved_at,
  }))
  .pipe(PipelineVersion);

const Rows = z.array(Row).readonly();

/** The unique pin guarantees exactly one row once the insert has run, whether it inserted or met the earlier row. */
const PinnedRow = z.tuple([Row]);

/** The primary key admits one row or none, and none means the version does not exist for this owner. */
const RowById = z.union([
  z.tuple([Row]).transform(([version]): Result<PipelineVersion, ApiError> => ok(version)),
  z
    .tuple([])
    .transform(
      (): Result<PipelineVersion, ApiError> =>
        fail({ reason: 'not_found', resource: 'pipeline_version' }),
    ),
]);

export type PipelineVersions = {
  /** Saves the candidate unless this owner already pinned this repo at this SHA, and says which happened. */
  readonly save: (candidate: PipelineVersion) => Promise<SavedVersion>;
  readonly list: (ownerId: OwnerId) => Promise<ReadonlyArray<PipelineVersion>>;
  readonly find: (ownerId: OwnerId, id: VersionId) => Promise<Result<PipelineVersion, ApiError>>;
};

export const openPipelineVersions = (db: DatabaseSync): PipelineVersions => {
  db.exec(SCHEMA);
  const insert = db.prepare(`
    INSERT INTO pipeline_versions
      (id, owner_id, connection_id, repo_owner, repo_name, sha, saved_from_type, saved_from_name, saved_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (owner_id, repo_owner, repo_name, sha) DO NOTHING
  `);
  const byPin = db.prepare(`
    SELECT * FROM pipeline_versions
    WHERE owner_id = ? AND repo_owner = ? AND repo_name = ? AND sha = ?
  `);
  const byOwner = db.prepare(`
    SELECT * FROM pipeline_versions WHERE owner_id = ? ORDER BY saved_at DESC, id
  `);
  const byId = db.prepare(`
    SELECT * FROM pipeline_versions WHERE owner_id = ? AND id = ?
  `);
  return {
    save: async (candidate) => {
      insert.run(
        candidate.id,
        candidate.ownerId,
        candidate.connectionId,
        candidate.repo.owner,
        candidate.repo.name,
        candidate.sha,
        candidate.savedFrom.type,
        candidate.savedFrom.name,
        candidate.savedAt,
      );
      const [version] = PinnedRow.parse(
        byPin.all(candidate.ownerId, candidate.repo.owner, candidate.repo.name, candidate.sha),
      );
      return { status: version.id === candidate.id ? 'created' : 'existing', version };
    },
    list: async (ownerId) => Rows.parse(byOwner.all(ownerId)),
    find: async (ownerId, id) => RowById.parse(byId.all(ownerId, id)),
  };
};
