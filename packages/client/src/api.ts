/**
 * The GUI's only way to data: the JSON API, with every reply parsed by the schema the server shares.
 * A reply the schema refuses is thrown, and the page says it failed instead of drawing half of it.
 *
 * @module
 */
import {
  Account,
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

/**
 * Every read asks the service, even when the browser holds a copy: `no-cache` sends the copy's
 * validator along, and the service answers that the copy still stands or sends a new reply. The
 * service builds the reply afresh before it answers, so a copy in a shape an earlier build sent, or
 * of a file the person can no longer read, never reaches the schema below.
 */
const get = async <S extends z.ZodType>(
  url: string,
  body: S,
): Promise<Result<z.infer<S>, ApiError>> => read(await fetch(url, { cache: 'no-cache' }), body);

const repoUrl = (connectionId: ConnectionId, repo: RepoSlug): string =>
  `/api/connections/${connectionId}/repos/${repo.owner}/${repo.name}`;

/** The signed-in person's own saved versions. The session cookie says whose, so the address does not. */
const VERSIONS_URL = '/api/pipeline-versions';

const queryOf = (pairs: ReadonlyArray<readonly [string, string]>): string => {
  const params = new URLSearchParams();
  pairs.forEach(([name, value]) => params.append(name, value));
  return params.toString();
};

/** Who is signed in. A browser with no session gets `unauthenticated`, as it would from any other call. */
export const whoAmI = (): Promise<Result<Account, ApiError>> => get('/api/session', Account);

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

export const listVersions = (): Promise<Result<PipelineVersionList, ApiError>> =>
  get(VERSIONS_URL, PipelineVersionList);

export const findVersion = (versionId: VersionId): Promise<Result<PipelineVersion, ApiError>> =>
  get(`${VERSIONS_URL}/${versionId}`, PipelineVersion);

export const saveVersion = async (
  request: SaveVersionRequest,
): Promise<Result<SavedVersion, ApiError>> =>
  read(
    await fetch(VERSIONS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    }),
    SavedVersion,
  );
