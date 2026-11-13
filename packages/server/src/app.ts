/**
 * The JSON API. Every route parses its request with a schema, runs one operation that returns a
 * result, and writes that result out; a failure no operation names reaches the error handler at the
 * bottom and becomes a 500.
 */
import { randomUUID } from 'node:crypto';
import {
  ConnectionId,
  fail,
  fold,
  ok,
  orFail,
  OwnerId,
  Ref,
  RepoSlug,
  SaveVersionRequest,
  Sha,
  TreePath,
  VersionId,
  type ApiError,
  type ConnectionList,
  type ErrorBody,
  type FileView,
  type PipelineVersion,
  type PipelineVersionList,
  type RefListing,
  type RepoList,
  type ResolvedRef,
  type Result,
  type SavedVersion,
  type Tree,
} from '@zephyr/shared';
import express, { type ErrorRequestHandler, type Express, type Response } from 'express';
import { z } from 'zod';
import type { Connection, RepoReader } from './connections.js';
import type { PipelineVersions } from './store/pipeline_versions.js';

export type AppDeps = {
  readonly connections: ReadonlyArray<Connection>;
  readonly versions: PipelineVersions;
  readonly now: () => Date;
  /** The built GUI. The API does not depend on it; a directory that does not exist serves nothing. */
  readonly clientDir: string;
};

const ConnectionParams = z.object({ connectionId: ConnectionId });
const RepoParams = z.object({
  connectionId: ConnectionId,
  owner: RepoSlug.shape.owner,
  name: RepoSlug.shape.name,
});
const CommitParams = RepoParams.extend({ sha: Sha });
const ResolveInput = z.object({ params: RepoParams, query: Ref });
const FileInput = z.object({ params: CommitParams, query: z.object({ path: TreePath }) });
const OwnerParams = z.object({ ownerId: OwnerId });
const VersionParams = z.object({ ownerId: OwnerId, versionId: VersionId });

/** body-parser marks the errors that are the caller's doing with one of these types. */
const UnreadableBody = z.object({ type: z.enum(['entity.parse.failed', 'entity.too.large']) });

/** A branch, a tag and a saved list can change between two requests, so nothing keeps a copy. */
const UNCACHED = 'no-store';
/** The repo list changes when someone edits the configuration or an installation, which is rare. */
const BRIEFLY = 'private, max-age=60';
/**
 * A tree and a file are addressed by commit SHA, so their bytes can never change. Only the caller's
 * own browser keeps them, which also keeps a page of navigation from spending GitHub's rate limit.
 */
const PINNED = 'private, max-age=86400, immutable';

const statusOf = (error: ApiError): number => {
  switch (error.reason) {
    case 'invalid_request':
      return 400;
    case 'not_found':
      return 404;
    case 'ref_moved':
      return 409;
    case 'not_a_file':
      return 422;
    case 'internal':
      return 500;
    case 'rate_limited':
      return 503;
  }
};

const sendError = (res: Response, error: ApiError): void => {
  res.status(statusOf(error)).set('cache-control', UNCACHED).json({ error } satisfies ErrorBody);
};

const send = <T>(res: Response, status: number, cache: string, result: Result<T, ApiError>): void =>
  fold(
    result,
    (error) => sendError(res, error),
    (value) => {
      res.status(status).set('cache-control', cache).json(value);
    },
  );

const invalid = (error: z.ZodError): ApiError => ({
  reason: 'invalid_request',
  issues: error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`),
});

/** Runs one operation on a parsed request, or answers 400 with what the schema refused. */
const answer = async <I, T>(
  res: Response,
  cache: string,
  input: z.ZodSafeParseResult<I>,
  run: (input: I) => Promise<Result<T, ApiError>>,
): Promise<void> => {
  if (!input.success) return sendError(res, invalid(input.error));
  return send(res, 200, cache, await run(input.data));
};

const connectionFor = (deps: AppDeps, id: ConnectionId): Result<Connection, ApiError> =>
  orFail(
    deps.connections.find((connection) => connection.summary.id === id),
    { reason: 'not_found', resource: 'connection' } as const,
  );

const readerFor = (
  deps: AppDeps,
  connectionId: ConnectionId,
  slug: RepoSlug,
): Result<RepoReader, ApiError> => {
  const connection = connectionFor(deps, connectionId);
  return connection.ok ? connection.value.repo(slug) : connection;
};

const listRepos = async (
  deps: AppDeps,
  connectionId: ConnectionId,
): Promise<Result<RepoList, ApiError>> => {
  const connection = connectionFor(deps, connectionId);
  if (!connection.ok) return connection;
  const repos = await connection.value.repos();
  return repos.ok ? ok({ repos: repos.value }) : repos;
};

const listRefs = async (
  deps: AppDeps,
  input: z.infer<typeof RepoParams>,
): Promise<Result<RefListing, ApiError>> => {
  const repo = readerFor(deps, input.connectionId, { owner: input.owner, name: input.name });
  return repo.ok ? repo.value.refs() : repo;
};

const resolveRef = async (
  deps: AppDeps,
  input: z.infer<typeof ResolveInput>,
): Promise<Result<ResolvedRef, ApiError>> => {
  const { params, query: ref } = input;
  const repo = readerFor(deps, params.connectionId, { owner: params.owner, name: params.name });
  if (!repo.ok) return repo;
  const sha = await repo.value.resolve(ref);
  return sha.ok ? ok({ ref, sha: sha.value }) : sha;
};

const readTree = async (
  deps: AppDeps,
  input: z.infer<typeof CommitParams>,
): Promise<Result<Tree, ApiError>> => {
  const repo = readerFor(deps, input.connectionId, { owner: input.owner, name: input.name });
  return repo.ok ? repo.value.tree(input.sha) : repo;
};

const readFile = async (
  deps: AppDeps,
  input: z.infer<typeof FileInput>,
): Promise<Result<FileView, ApiError>> => {
  const { params, query } = input;
  const repo = readerFor(deps, params.connectionId, { owner: params.owner, name: params.name });
  return repo.ok ? repo.value.file(params.sha, query.path) : repo;
};

/**
 * Pins a repo to the SHA the caller was looking at. The ref is resolved one more time here: if it
 * has moved since the caller read it, nothing is saved and the caller learns where it points now.
 * Past this function the ref is a label and only the SHA is ever used.
 */
const saveVersion = async (
  deps: AppDeps,
  ownerId: OwnerId,
  request: SaveVersionRequest,
): Promise<Result<SavedVersion, ApiError>> => {
  const repo = readerFor(deps, request.connectionId, request.repo);
  if (!repo.ok) return repo;
  const current = await repo.value.resolve(request.ref);
  if (!current.ok) return current;
  if (current.value !== request.sha) {
    return fail({
      reason: 'ref_moved',
      ref: request.ref,
      expected: request.sha,
      actual: current.value,
    });
  }
  return ok(
    await deps.versions.save({
      id: VersionId.parse(randomUUID()),
      ownerId,
      connectionId: request.connectionId,
      repo: request.repo,
      sha: request.sha,
      savedFrom: request.ref,
      savedAt: deps.now().toISOString(),
    }),
  );
};

const listVersions = async (
  deps: AppDeps,
  ownerId: OwnerId,
): Promise<Result<PipelineVersionList, ApiError>> =>
  ok({ versions: await deps.versions.list(ownerId) });

const findVersion = (
  deps: AppDeps,
  input: z.infer<typeof VersionParams>,
): Promise<Result<PipelineVersion, ApiError>> => deps.versions.find(input.ownerId, input.versionId);

const statusOfSave = (saved: SavedVersion): number => {
  switch (saved.status) {
    case 'created':
      return 201;
    case 'existing':
      return 200;
  }
};

const handleFailure: ErrorRequestHandler = (err: unknown, _req, res, next) => {
  if (res.headersSent) return next(err);
  const unreadable = UnreadableBody.safeParse(err);
  if (unreadable.success) {
    return sendError(res, { reason: 'invalid_request', issues: [`body: ${unreadable.data.type}`] });
  }
  console.error(err);
  return sendError(res, { reason: 'internal' });
};

export const createApp = (deps: AppDeps): Express => {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/connections', (_req, res) => {
    const list: ConnectionList = {
      connections: deps.connections.map((connection) => connection.summary),
    };
    send(res, 200, UNCACHED, ok(list));
  });

  app.get('/api/connections/:connectionId/repos', (req, res) =>
    answer(res, BRIEFLY, ConnectionParams.safeParse(req.params), (input) =>
      listRepos(deps, input.connectionId),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/refs', (req, res) =>
    answer(res, UNCACHED, RepoParams.safeParse(req.params), (input) => listRefs(deps, input)),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/resolve', (req, res) =>
    answer(
      res,
      UNCACHED,
      ResolveInput.safeParse({ params: req.params, query: req.query }),
      (input) => resolveRef(deps, input),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/commits/:sha/tree', (req, res) =>
    answer(res, PINNED, CommitParams.safeParse(req.params), (input) => readTree(deps, input)),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/commits/:sha/file', (req, res) =>
    answer(res, PINNED, FileInput.safeParse({ params: req.params, query: req.query }), (input) =>
      readFile(deps, input),
    ),
  );

  app.get('/api/owners/:ownerId/pipeline-versions', (req, res) =>
    answer(res, UNCACHED, OwnerParams.safeParse(req.params), (input) =>
      listVersions(deps, input.ownerId),
    ),
  );

  app.get('/api/owners/:ownerId/pipeline-versions/:versionId', (req, res) =>
    answer(res, UNCACHED, VersionParams.safeParse(req.params), (input) => findVersion(deps, input)),
  );

  app.post('/api/owners/:ownerId/pipeline-versions', async (req, res) => {
    const params = OwnerParams.safeParse(req.params);
    if (!params.success) return sendError(res, invalid(params.error));
    const body = SaveVersionRequest.safeParse(req.body);
    if (!body.success) return sendError(res, invalid(body.error));
    const saved = await saveVersion(deps, params.data.ownerId, body.data);
    if (!saved.ok) return sendError(res, saved.error);
    return send(res, statusOfSave(saved.value), UNCACHED, saved);
  });

  app.use('/api', (_req, res) => sendError(res, { reason: 'not_found', resource: 'route' }));
  app.use(express.static(deps.clientDir));
  app.use(handleFailure);
  return app;
};
