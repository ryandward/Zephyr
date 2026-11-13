/**
 * The GUI's only way to data: the JSON API, with every reply parsed by the schema the server shares.
 * A reply the schema refuses is thrown, and the page says it failed instead of drawing half of it.
 */
import {
  ConnectionList,
  ErrorBody,
  fail,
  FileView,
  ok,
  PipelineVersion,
  PipelineVersionList,
  RefListing,
  RepoList,
  ResolvedRef,
  SavedVersion,
  Tree,
  type ApiError,
  type ConnectionId,
  type OwnerId,
  type Ref,
  type RepoSlug,
  type Result,
  type SaveVersionRequest,
  type Sha,
  type TreePath,
  type VersionId,
} from '@zephyr/shared';
import type { z } from 'zod';

const read = async <S extends z.ZodType>(
  response: Response,
  body: S,
): Promise<Result<z.infer<S>, ApiError>> =>
  response.ok
    ? ok(body.parse(await response.json()))
    : fail(ErrorBody.parse(await response.json()).error);

const get = async <S extends z.ZodType>(
  url: string,
  body: S,
): Promise<Result<z.infer<S>, ApiError>> => read(await fetch(url), body);

const repoUrl = (connectionId: ConnectionId, repo: RepoSlug): string =>
  `/api/connections/${connectionId}/repos/${repo.owner}/${repo.name}`;

const versionsUrl = (ownerId: OwnerId): string =>
  `/api/owners/${encodeURIComponent(ownerId)}/pipeline-versions`;

const queryOf = (pairs: ReadonlyArray<readonly [string, string]>): string => {
  const params = new URLSearchParams();
  pairs.forEach(([name, value]) => params.append(name, value));
  return params.toString();
};

export const listConnections = (): Promise<Result<ConnectionList, ApiError>> =>
  get('/api/connections', ConnectionList);

export const listRepos = (connectionId: ConnectionId): Promise<Result<RepoList, ApiError>> =>
  get(`/api/connections/${connectionId}/repos`, RepoList);

export const listRefs = (
  connectionId: ConnectionId,
  repo: RepoSlug,
): Promise<Result<RefListing, ApiError>> => get(`${repoUrl(connectionId, repo)}/refs`, RefListing);

export const resolveRef = (
  connectionId: ConnectionId,
  repo: RepoSlug,
  ref: Ref,
): Promise<Result<ResolvedRef, ApiError>> =>
  get(
    `${repoUrl(connectionId, repo)}/resolve?${queryOf([
      ['type', ref.type],
      ['name', ref.name],
    ])}`,
    ResolvedRef,
  );

export const readTree = (
  connectionId: ConnectionId,
  repo: RepoSlug,
  sha: Sha,
): Promise<Result<Tree, ApiError>> =>
  get(`${repoUrl(connectionId, repo)}/commits/${sha}/tree`, Tree);

export const readFile = (
  connectionId: ConnectionId,
  repo: RepoSlug,
  sha: Sha,
  path: TreePath,
): Promise<Result<FileView, ApiError>> =>
  get(`${repoUrl(connectionId, repo)}/commits/${sha}/file?${queryOf([['path', path]])}`, FileView);

export const listVersions = (ownerId: OwnerId): Promise<Result<PipelineVersionList, ApiError>> =>
  get(versionsUrl(ownerId), PipelineVersionList);

export const findVersion = (
  ownerId: OwnerId,
  versionId: VersionId,
): Promise<Result<PipelineVersion, ApiError>> =>
  get(`${versionsUrl(ownerId)}/${versionId}`, PipelineVersion);

export const saveVersion = async (
  ownerId: OwnerId,
  request: SaveVersionRequest,
): Promise<Result<SavedVersion, ApiError>> =>
  read(
    await fetch(versionsUrl(ownerId), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }),
    SavedVersion,
  );
