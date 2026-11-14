/**
 * The JSON API. Every route reads who is calling from the session, parses its request with a schema,
 * runs one operation that returns a result, and writes that result out; a failure no operation names
 * reaches the error handler at the bottom and becomes a 500.
 *
 * @module
 */
import { randomUUID } from 'node:crypto';
import {
  ConnectionId,
  fail,
  fold,
  ok,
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
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { z } from 'zod';
import { authRoutes, callerOf, type AuthDeps } from './auth.js';
import type { PublicUrl } from './config.js';
import type { Connection, RepoReader } from './connections.js';
import type { Failure } from './failure.js';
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
  ) => Promise<Result<ReadonlyArray<Connection>, Failure>>;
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
 * The caller's own browser may keep a copy, and it has to ask the service before using it. The
 * service answers every such question the way it answers a first request: it asks GitHub, as the
 * caller, and builds the reply. Express then compares that reply with the validator the browser sent,
 * which Express made from the bytes of the reply the browser holds, and sends `304` when they are the
 * same. So a copy only ever saves a download. It never stands in for GitHub's answer: a person whose
 * access was withdrawn gets GitHub's refusal, and a build that reads a file differently sends its
 * own reply.
 */
const REVALIDATED = 'private, no-cache';

/**
 * Who a write is from, read off its `Origin` header. A browser names the page's origin on every write
 * a page makes. A request with no `Origin` header was not made by a page at all, so there is no other
 * site it could be from.
 */
const senderOf = (publicUrl: PublicUrl) =>
  z.union([
    z.object({ origin: z.literal(publicUrl.origin) }).transform(() => 'own_page' as const),
    z.object({ origin: z.string() }).transform(() => 'another_site' as const),
    z.object({}).transform(() => 'no_page' as const),
  ]);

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
  res
    .status(statusOf(error))
    .vary('cookie')
    .set('cache-control', UNCACHED)
    .json({ error } satisfies ErrorBody);
};

/**
 * Says why there is no answer. Every reason but one is the API's own and is sent as it is. A reply
 * from GitHub the service did not expect is the operator's to read, so what GitHub said goes to the
 * log and the caller is told `internal`, as they are for any failure the service did not see coming.
 */
const sendFailure = (res: Response, failure: Failure): void => {
  switch (failure.reason) {
    case 'unexpected_reply':
      console.error(failure.detail);
      return sendError(res, { reason: 'internal' });
    case 'invalid_request':
    case 'unauthenticated':
    case 'not_found':
    case 'ref_moved':
    case 'not_a_file':
    case 'not_importable':
    case 'internal':
    case 'rate_limited':
      return sendError(res, failure);
  }
};

const send = <T>(res: Response, status: number, cache: string, result: Result<T, Failure>): void =>
  fold(
    result,
    (failure) => sendFailure(res, failure),
    (value) => {
      res.status(status).vary('cookie').set('cache-control', cache).json(value);
    },
  );

const invalid = (error: z.ZodError): ApiError => ({
  reason: 'invalid_request',
  issues: error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`),
});

/**
 * Runs one operation for the caller on a parsed request. A caller with no session is told so before
 * anything about the request is looked at, and a request the schema refuses gets a 400.
 */
const answer = async <I, T>(
  caller: Result<Principal, ApiError>,
  res: Response,
  cache: string,
  input: z.ZodSafeParseResult<I>,
  run: (principal: Principal, input: I) => Promise<Result<T, Failure>>,
): Promise<void> => {
  if (!caller.ok) return sendError(res, caller.error);
  if (!input.success) return sendError(res, invalid(input.error));
  return send(res, 200, cache, await run(caller.value, input.data));
};

/**
 * A write has to come from the service's own pages. `SameSite=Lax` already keeps the session cookie
 * off a cross-site POST; this refuses one outright when the browser names another origin.
 */
const sameOrigin = (publicUrl: PublicUrl): RequestHandler => {
  const Sender = senderOf(publicUrl);
  return (req, res, next) => {
    switch (req.method) {
      case 'GET':
      case 'HEAD':
        return next();
      default:
        switch (Sender.parse(req.headers)) {
          case 'own_page':
          case 'no_page':
            return next();
          case 'another_site':
            return sendError(res, {
              reason: 'invalid_request',
              issues: [`origin: expected ${publicUrl.origin}`],
            });
        }
    }
  };
};

/** The request names a connection by its id, and an id that is none of this person's is not found. */
const connectionFor = async (
  deps: AppDeps,
  principal: Principal,
  id: ConnectionId,
): Promise<Result<Connection, Failure>> => {
  const connections = await deps.connections(principal);
  if (!connections.ok) return connections;
  const named = connections.value.find((connection) => connection.summary.id === id);
  return named === undefined ? fail({ reason: 'not_found', resource: 'connection' }) : ok(named);
};

const readerFor = async (
  deps: AppDeps,
  principal: Principal,
  connectionId: ConnectionId,
  slug: RepoSlug,
): Promise<Result<RepoReader, Failure>> => {
  const connection = await connectionFor(deps, principal, connectionId);
  return connection.ok ? connection.value.repo(slug) : connection;
};

const listConnections = async (
  deps: AppDeps,
  principal: Principal,
): Promise<Result<ConnectionList, Failure>> => {
  const connections = await deps.connections(principal);
  return connections.ok
    ? ok({ connections: connections.value.map((connection) => connection.summary) })
    : connections;
};

const listRepos = async (
  deps: AppDeps,
  principal: Principal,
  connectionId: ConnectionId,
): Promise<Result<RepoList, Failure>> => {
  const connection = await connectionFor(deps, principal, connectionId);
  return connection.ok ? connection.value.repos() : connection;
};

const listRefs = async (
  deps: AppDeps,
  principal: Principal,
  input: z.infer<typeof RepoParams>,
): Promise<Result<RefListing, Failure>> => {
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
): Promise<Result<ResolvedRef, Failure>> => {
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
): Promise<Result<Tree, Failure>> => {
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
): Promise<Result<FileView, Failure>> => {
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
): Promise<Result<SavedVersion, Failure>> => {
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

  /** Every route under `/api` starts here, by asking who the request is from. */
  const caller = (req: Request): Promise<Result<Principal, ApiError>> => callerOf(deps.auth, req);

  app.get('/api/session', async (req, res) =>
    answer(
      await caller(req),
      res,
      UNCACHED,
      NoInput.safeParse({}),
      async (principal): Promise<Result<Account, ApiError>> => ok({ login: principal.login }),
    ),
  );

  app.get('/api/connections', async (req, res) =>
    answer(await caller(req), res, UNCACHED, NoInput.safeParse({}), (principal) =>
      listConnections(deps, principal),
    ),
  );

  app.get('/api/connections/:connectionId/repos', async (req, res) =>
    answer(
      await caller(req),
      res,
      REVALIDATED,
      ConnectionParams.safeParse(req.params),
      (principal, input) => listRepos(deps, principal, input.connectionId),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/refs', async (req, res) =>
    answer(
      await caller(req),
      res,
      UNCACHED,
      RepoParams.safeParse(req.params),
      (principal, input) => listRefs(deps, principal, input),
    ),
  );

  app.get('/api/connections/:connectionId/repos/:owner/:name/resolve', async (req, res) =>
    answer(
      await caller(req),
      res,
      UNCACHED,
      ResolveInput.safeParse({ params: req.params, query: req.query }),
      (principal, input) => resolveRef(deps, principal, input),
    ),
  );

  app.get(
    '/api/connections/:connectionId/repos/:owner/:name/commits/:sha/tree',
    async (req, res) =>
      answer(
        await caller(req),
        res,
        REVALIDATED,
        CommitParams.safeParse(req.params),
        (principal, input) => readTree(deps, principal, input),
      ),
  );

  app.get(
    '/api/connections/:connectionId/repos/:owner/:name/commits/:sha/file',
    async (req, res) =>
      answer(
        await caller(req),
        res,
        REVALIDATED,
        FileInput.safeParse({ params: req.params, query: req.query }),
        (principal, input) => readFile(deps, principal, input),
      ),
  );

  app.get('/api/pipeline-versions', async (req, res) =>
    answer(await caller(req), res, UNCACHED, NoInput.safeParse({}), (principal) =>
      listVersions(deps, principal),
    ),
  );

  app.get('/api/pipeline-versions/:versionId', async (req, res) =>
    answer(
      await caller(req),
      res,
      UNCACHED,
      VersionParams.safeParse(req.params),
      (principal, input) => findVersion(deps, principal, input),
    ),
  );

  app.post('/api/pipeline-versions', async (req, res) => {
    const principal = await caller(req);
    if (!principal.ok) return sendError(res, principal.error);
    const body = SaveVersionRequest.safeParse(req.body);
    if (!body.success) return sendError(res, invalid(body.error));
    const saved = await saveVersion(deps, principal.value, body.data);
    if (!saved.ok) return sendFailure(res, saved.error);
    return send(res, statusOfSave(saved.value), UNCACHED, saved);
  });

  app.use('/api', (_req, res) => sendError(res, { reason: 'not_found', resource: 'route' }));
  app.use(express.static(deps.clientDir));
  app.use(handleFailure);
  return app;
};
