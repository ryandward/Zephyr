/**
 * The JSON API. Every route reads who is calling from the session, parses its request with a schema,
 * runs one operation that returns a result, and writes that result out; a failure no operation names
 * reaches the error handler at the bottom and becomes a 500.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  ConnectionId,
  fail,
  fold,
  ok,
  orFail,
  Ref,
  RepoSlug,
  SaveVersionRequest,
  Sha,
  TreePath,
  VersionId,
  type Account,
  type ApiError,
  type ConnectionList,
  type ErrorBody,
  type FileKind,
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
import express, {
  type ErrorRequestHandler,
  type Express,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { authenticate, authRoutes, principalOf, type AuthDeps } from './auth.js';
import type { PublicUrl } from './config.js';
import type { Connection, RepoReader } from './connections.js';
import type { Principal } from './principal.js';
import type { PipelineVersions } from './store/pipeline_versions.js';

export type AppDeps = {
  readonly auth: AuthDeps;
  /**
   * Every way this person reaches GitHub, each reading with their own token. It fails as
   * `unauthenticated` when the grant behind their session is gone.
   */
  readonly connections: (
    principal: Principal,
  ) => Promise<Result<ReadonlyArray<Connection>, ApiError>>;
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
const NoInput = z.object({});
const VersionParams = z.object({ versionId: VersionId });

/** body-parser marks the errors that are the caller's doing with one of these types. */
const UnreadableBody = z.object({ type: z.enum(['entity.parse.failed', 'entity.too.large']) });

/** A branch, a tag and a saved list can change between two requests, so nothing keeps a copy. */
const UNCACHED = 'no-store';
/**
 * The caller's own browser may keep a copy, and it has to ask the service before using it. A copy is
 * never trusted on its age alone: a reply is the service's reading of what GitHub holds, and a newer
 * build of the service can read the same bytes differently.
 */
const REVALIDATED = 'private, no-cache';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The validator for a reply that is decided by its URL: a tree or a file at a commit SHA, whose bytes
 * can never change. It names the three things such a reply depends on. The URL holds the commit and
 * the path. The build is the running service, since what a file is called and how a reply is shaped
 * belong to the code that made it. The day bounds how long a copy outlives the access that fetched it.
 * A browser that sends this validator back already holds this build's reply for this URL, so the
 * service can answer it without asking GitHub again.
 */
const validatorOf = (build: string, now: Date, url: string): string => {
  const day = Math.floor(now.getTime() / DAY_MS);
  const address = createHash('sha256').update(url).digest('base64url').slice(0, 22);
  return `"${build}-${day}-${address}"`;
};

const NO_ORIGIN = { origin: 'not_sent' } as const;

const statusOf = (error: ApiError): number => {
  switch (error.reason) {
    case 'invalid_request':
      return 400;
    case 'unauthenticated':
      return 401;
    case 'not_found':
      return 404;
    case 'ref_moved':
      return 409;
    case 'not_a_file':
    case 'not_importable':
      return 422;
    case 'internal':
      return 500;
    case 'rate_limited':
      return 503;
  }
};

/**
 * Every answer depends on who asked, so every answer varies by the session cookie: a browser that
 * kept a private file for one person does not show it to the next one who signs in there.
 */
const sendError = (res: Response, error: ApiError): void => {
  // A refusal is never the reply a validator stands for.
  res.removeHeader('etag');
  res
    .status(statusOf(error))
    .vary('cookie')
    .set('cache-control', UNCACHED)
    .json({ error } satisfies ErrorBody);
};

const send = <T>(res: Response, status: number, cache: string, result: Result<T, ApiError>): void =>
  fold(
    result,
    (error) => sendError(res, error),
    (value) => {
      res.status(status).vary('cookie').set('cache-control', cache).json(value);
    },
  );

const invalid = (error: z.ZodError): ApiError => ({
  reason: 'invalid_request',
  issues: error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`),
});

/**
 * Runs one operation for the signed-in caller on a parsed request. A caller with no session is told
 * so before anything about the request is looked at, and a request the schema refuses gets a 400.
 */
const answer = async <I, T>(
  res: Response,
  cache: string,
  input: z.ZodSafeParseResult<I>,
  run: (principal: Principal, input: I) => Promise<Result<T, ApiError>>,
): Promise<void> => {
  const principal = principalOf(res);
  if (!principal.ok) return sendError(res, principal.error);
  if (!input.success) return sendError(res, invalid(input.error));
  return send(res, 200, cache, await run(principal.value, input.data));
};

/**
 * Answers a request for a tree or a file at a commit. The caller is checked first, as for any other
 * request. Then, when the browser already holds this build's reply for this URL, it is told so and
 * GitHub is not asked; otherwise the operation runs and its reply goes out under the validator.
 */
const answerPinned = async <I, T>(
  pinned: { readonly build: string; readonly now: () => Date },
  res: Response,
  input: z.ZodSafeParseResult<I>,
  run: (principal: Principal, input: I) => Promise<Result<T, ApiError>>,
): Promise<void> => {
  const principal = principalOf(res);
  if (!principal.ok) return sendError(res, principal.error);
  if (!input.success) return sendError(res, invalid(input.error));
  res.set('etag', validatorOf(pinned.build, pinned.now(), res.req.originalUrl));
  if (res.req.fresh) {
    res.status(304).vary('cookie').set('cache-control', REVALIDATED).end();
    return;
  }
  return send(res, 200, REVALIDATED, await run(principal.value, input.data));
};

/**
 * A write has to come from the service's own pages. `SameSite=Lax` already keeps the session cookie
 * off a cross-site POST; this refuses one outright when the browser names another origin. A request
 * with no `Origin` header was not made by a page at all, so there is no other site it could be from.
 */
const sameOrigin =
  (publicUrl: PublicUrl): RequestHandler =>
  (req, res, next) => {
    switch (req.method) {
      case 'GET':
      case 'HEAD':
        return next();
      default: {
        const origin = orFail(req.get('origin'), NO_ORIGIN);
        if (!origin.ok || origin.value === publicUrl.origin) return next();
        return sendError(res, {
          reason: 'invalid_request',
          issues: [`origin: expected ${publicUrl.origin}`],
        });
      }
    }
  };

const connectionFor = async (
  deps: AppDeps,
  principal: Principal,
  id: ConnectionId,
): Promise<Result<Connection, ApiError>> => {
  const connections = await deps.connections(principal);
  if (!connections.ok) return connections;
  return orFail(
    connections.value.find((connection) => connection.summary.id === id),
    { reason: 'not_found', resource: 'connection' } as const,
  );
};

const readerFor = async (
  deps: AppDeps,
  principal: Principal,
  connectionId: ConnectionId,
  slug: RepoSlug,
): Promise<Result<RepoReader, ApiError>> => {
  const connection = await connectionFor(deps, principal, connectionId);
  return connection.ok ? connection.value.repo(slug) : connection;
};

const listConnections = async (
  deps: AppDeps,
  principal: Principal,
): Promise<Result<ConnectionList, ApiError>> => {
  const connections = await deps.connections(principal);
  return connections.ok
    ? ok({ connections: connections.value.map((connection) => connection.summary) })
    : connections;
};

const listRepos = async (
  deps: AppDeps,
  principal: Principal,
  connectionId: ConnectionId,
): Promise<Result<RepoList, ApiError>> => {
  const connection = await connectionFor(deps, principal, connectionId);
  return connection.ok ? connection.value.repos() : connection;
};

const listRefs = async (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof RepoParams>,
): Promise<Result<RefListing, ApiError>> => {
  const repo = await readerFor(deps, principal, input.connectionId, {
    owner: input.owner,
    name: input.name,
  });
  return repo.ok ? repo.value.refs() : repo;
};

const resolveRef = async (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof ResolveInput>,
): Promise<Result<ResolvedRef, ApiError>> => {
  const { params, query: ref } = input;
  const repo = await readerFor(deps, principal, params.connectionId, {
    owner: params.owner,
    name: params.name,
  });
  if (!repo.ok) return repo;
  const sha = await repo.value.resolve(ref);
  return sha.ok ? ok({ ref, sha: sha.value }) : sha;
};

const readTree = async (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof CommitParams>,
): Promise<Result<Tree, ApiError>> => {
  const repo = await readerFor(deps, principal, input.connectionId, {
    owner: input.owner,
    name: input.name,
  });
  return repo.ok ? repo.value.tree(input.sha) : repo;
};

const readFile = async (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof FileInput>,
): Promise<Result<FileView, ApiError>> => {
  const { params, query } = input;
  const repo = await readerFor(deps, principal, params.connectionId, {
    owner: params.owner,
    name: params.name,
  });
  return repo.ok ? repo.value.file(params.sha, query.path) : repo;
};

/** What a file can be saved as. Only text that Linguist calls a workflow, a script or a notebook can be. */
const importableIn = (
  file: FileView,
): Result<Extract<FileKind, { use: 'import' }>, ApiError> => {
  switch (file.body) {
    case 'binary':
    case 'too_large':
      return fail({ reason: 'not_importable', path: file.path });
    case 'text':
      switch (file.kind.use) {
        case 'import':
          return ok(file.kind);
        case 'read':
        case 'unrecognized':
          return fail({ reason: 'not_importable', path: file.path });
      }
  }
};

/**
 * Pins one file of a repo to the SHA the caller was looking at, under the caller's own owner id. The
 * ref is resolved one more time here: if it has moved since the caller read it, nothing is saved and
 * the caller learns where it points now. Past this function the ref is a label and only the SHA is
 * ever used.
 *
 * The caller says which file. What that file is, the service reads for itself at that SHA, so a
 * saved version never records a kind someone only claimed.
 */
const saveVersion = async (
  deps: AppDeps,
  principal: Principal,
  request: SaveVersionRequest,
): Promise<Result<SavedVersion, ApiError>> => {
  const repo = await readerFor(deps, principal, request.connectionId, request.repo);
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
  const file = await repo.value.file(request.sha, request.entry);
  if (!file.ok) return file;
  const kind = importableIn(file.value);
  if (!kind.ok) return kind;
  return ok(
    await deps.versions.save({
      id: VersionId.parse(randomUUID()),
      ownerId: principal.ownerId,
      connectionId: request.connectionId,
      repo: request.repo,
      sha: request.sha,
      entry: request.entry,
      language: kind.value.language.name,
      importedAs: kind.value.importable,
      savedFrom: request.ref,
      savedAt: deps.now().toISOString(),
    }),
  );
};

const listVersions = async (
  deps: AppDeps,
  principal: Principal,
): Promise<Result<PipelineVersionList, ApiError>> =>
  ok({ versions: await deps.versions.list(principal.ownerId) });

const findVersion = (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof VersionParams>,
): Promise<Result<PipelineVersion, ApiError>> =>
  deps.versions.find(principal.ownerId, input.versionId);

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
  app.use(sameOrigin(deps.auth.publicUrl));
  app.use(express.json({ limit: '16kb' }));
  app.use('/auth', authRoutes(deps.auth));
  app.use('/api', authenticate(deps.auth));

  // The moment this service started stands for its build: a restart is the only way its code changes.
  const pinned = { build: deps.now().getTime().toString(36), now: deps.now };

  app.get('/api/session', (_req, res) =>
    answer(
      res,
      UNCACHED,
      NoInput.safeParse({}),
      async (principal): Promise<Result<Account, ApiError>> => ok({ login: principal.login }),
    ),
  );

  app.get('/api/connections', (_req, res) =>
    answer(res, UNCACHED, NoInput.safeParse({}), (principal) => listConnections(deps, principal)),
  );

  app.get('/api/connections/:connectionId/repos', (req, res) =>
    answer(res, REVALIDATED, ConnectionParams.safeParse(req.params), (principal, input) =>
      listRepos(deps, principal, input.connectionId),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/refs', (req, res) =>
    answer(res, UNCACHED, RepoParams.safeParse(req.params), (principal, input) =>
      listRefs(deps, principal, input),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/resolve', (req, res) =>
    answer(
      res,
      UNCACHED,
      ResolveInput.safeParse({ params: req.params, query: req.query }),
      (principal, input) => resolveRef(deps, principal, input),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/commits/:sha/tree', (req, res) =>
    answerPinned(pinned, res, CommitParams.safeParse(req.params), (principal, input) =>
      readTree(deps, principal, input),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/commits/:sha/file', (req, res) =>
    answerPinned(
      pinned,
      res,
      FileInput.safeParse({ params: req.params, query: req.query }),
      (principal, input) => readFile(deps, principal, input),
    ),
  );

  app.get('/api/pipeline-versions', (_req, res) =>
    answer(res, UNCACHED, NoInput.safeParse({}), (principal) => listVersions(deps, principal)),
  );

  app.get('/api/pipeline-versions/:versionId', (req, res) =>
    answer(res, UNCACHED, VersionParams.safeParse(req.params), (principal, input) =>
      findVersion(deps, principal, input),
    ),
  );

  app.post('/api/pipeline-versions', async (req, res) => {
    const principal = principalOf(res);
    if (!principal.ok) return sendError(res, principal.error);
    const body = SaveVersionRequest.safeParse(req.body);
    if (!body.success) return sendError(res, invalid(body.error));
    const saved = await saveVersion(deps, principal.value, body.data);
    if (!saved.ok) return sendError(res, saved.error);
    return send(res, statusOfSave(saved.value), UNCACHED, saved);
  });

  app.use('/api', (_req, res) => sendError(res, { reason: 'not_found', resource: 'route' }));
  app.use(express.static(deps.clientDir));
  app.use(handleFailure);
  return app;
};
