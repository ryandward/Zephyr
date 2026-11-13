/**
 * Every call Zephyr makes to GitHub. The service reads repos through the REST API only: nothing is
 * cloned, and every reply is parsed into the API's own types before it leaves this file.
 */
import {
  fail,
  ok,
  orFail,
  Sha,
  type ApiError,
  type FileView,
  type Ref,
  type RefEntry,
  type RefList,
  type RefListing,
  type Repo,
  type RepoSlug,
  type Result,
  type Tree,
  type TreePath,
} from '@zephyr/shared';
import { toTree } from '../signals.js';
import type { Authorize } from './authorize.js';
import { WireContent, WireRefPage, WireRepo, WireSeconds, WireTree } from './wire.js';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';
const USER_AGENT = 'zephyr';
const JSON_MEDIA = 'application/vnd.github+json';
/** Answers a commit lookup with the bare 40-character SHA instead of the whole commit. */
const SHA_MEDIA = 'application/vnd.github.sha';
/** Answers a contents lookup with one object for a file, a directory, a symlink or a submodule. */
const OBJECT_MEDIA = 'application/vnd.github.object+json';
const TIMEOUT_MS = 15_000;
const PER_PAGE = 100;
/** A repo with more refs than this many pages gets a truncated list, so one request cannot spend the whole rate limit. */
const MAX_REF_PAGES = 5;
/** Git calls a file binary when a NUL byte appears in its first 8000 bytes. The viewer uses the same rule. */
const BINARY_SNIFF_BYTES = 8000;

/** The slice of `fetch` the client uses. The real `fetch` fits it, and so does a table of recorded replies. */
export type Fetch = (
  url: string,
  init: { readonly method: 'GET'; readonly headers: Headers; readonly signal: AbortSignal },
) => Promise<Response>;

export type GitHubDeps = {
  readonly fetch: Fetch;
  readonly authorize: Authorize;
  readonly now: () => Date;
};

export type GitHub = {
  readonly repo: (slug: RepoSlug) => Promise<Result<Repo, ApiError>>;
  readonly refs: (slug: RepoSlug) => Promise<Result<RefListing, ApiError>>;
  readonly resolve: (slug: RepoSlug, ref: Ref) => Promise<Result<Sha, ApiError>>;
  readonly tree: (slug: RepoSlug, sha: Sha) => Promise<Result<Tree, ApiError>>;
  readonly file: (slug: RepoSlug, sha: Sha, path: TreePath) => Promise<Result<FileView, ApiError>>;
};

/** The replies a caller tells apart. Any other status is a failure nobody here handles, so `request` throws on it. */
type Reply =
  | { readonly status: 'ok'; readonly response: Response }
  | { readonly status: 'not_found' }
  | { readonly status: 'unprocessable' }
  | { readonly status: 'rate_limited'; readonly resetAt: string };

type Missing = Extract<ApiError, { reason: 'not_found' }>['resource'];

/** GitHub leaves a header off a reply it does not apply to, and that is the one reason a read comes back empty. */
const NOT_SENT = { header: 'not_sent' } as const;

const secondsHeader = (response: Response, name: string): Result<number, typeof NOT_SENT> => {
  const sent = orFail(response.headers.get(name), NOT_SENT);
  return sent.ok ? ok(WireSeconds.parse(sent.value)) : sent;
};

/**
 * Tells a rate limit apart from any other refusal. The primary limit sends `x-ratelimit-remaining: 0`
 * beside the second its window resets, and a secondary limit sends `retry-after`. A 403 or 429 with
 * neither is not a rate limit, and nobody here handles it.
 */
const rateLimited = async (deps: GitHubDeps, path: string, response: Response): Promise<Reply> => {
  const body = await response.text();
  const remaining = orFail(response.headers.get('x-ratelimit-remaining'), NOT_SENT);
  const reset = secondsHeader(response, 'x-ratelimit-reset');
  const retryAfter = secondsHeader(response, 'retry-after');
  if (remaining.ok && remaining.value === '0' && reset.ok) {
    return { status: 'rate_limited', resetAt: new Date(reset.value * 1000).toISOString() };
  }
  if (retryAfter.ok) {
    const resetAt = new Date(deps.now().getTime() + retryAfter.value * 1000).toISOString();
    return { status: 'rate_limited', resetAt };
  }
  throw new Error(`GitHub refused GET ${path} with ${response.status}: ${body}`);
};

const request = async (deps: GitHubDeps, path: string, accept: string): Promise<Reply> => {
  const headers = new Headers();
  headers.set('accept', accept);
  headers.set('x-github-api-version', API_VERSION);
  headers.set('user-agent', USER_AGENT);
  (await deps.authorize()).forEach(([name, value]) => headers.set(name, value));
  const response = await deps.fetch(`${API}${path}`, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  switch (response.status) {
    case 200:
      return { status: 'ok', response };
    case 404:
      await response.text();
      return { status: 'not_found' };
    case 422:
      await response.text();
      return { status: 'unprocessable' };
    case 403:
    case 429:
      return rateLimited(deps, path, response);
    default:
      throw new Error(`GitHub answered ${response.status} to GET ${path}: ${await response.text()}`);
  }
};

/** Reads a reply for a lookup where GitHub's 404 and 422 both mean the thing asked for is not there. */
const found = (reply: Reply, missing: Missing): Result<Response, ApiError> => {
  switch (reply.status) {
    case 'ok':
      return ok(reply.response);
    case 'not_found':
    case 'unprocessable':
      return fail({ reason: 'not_found', resource: missing });
    case 'rate_limited':
      return fail({ reason: 'rate_limited', resetAt: reply.resetAt });
  }
};

const repoPath = (slug: RepoSlug): string =>
  `/repos/${encodeURIComponent(slug.owner)}/${encodeURIComponent(slug.name)}`;

/** Escapes each segment and keeps the slashes. The schemas upstream have already refused dot segments. */
const escapeSegments = (path: string): string => path.split('/').map(encodeURIComponent).join('/');

/**
 * The ref's full name, so a branch and a tag that share a short name never get confused. It has to be
 * the full `refs/tags/NAME`: GitHub's docs also offer `tags/NAME`, and that form answers 422 for an
 * annotated tag (epi2me-labs/wf-clone-validation v1.8.4 is one) while the full name resolves it.
 */
const qualified = (ref: Ref): string => {
  switch (ref.type) {
    case 'branch':
      return `refs/heads/${escapeSegments(ref.name)}`;
    case 'tag':
      return `refs/tags/${escapeSegments(ref.name)}`;
  }
};

const getRepo = async (deps: GitHubDeps, slug: RepoSlug): Promise<Result<Repo, ApiError>> => {
  const reply = found(await request(deps, repoPath(slug), JSON_MEDIA), 'repo');
  if (!reply.ok) return reply;
  return ok(WireRepo.parse(await reply.value.json()));
};

const listRefs = (
  deps: GitHubDeps,
  slug: RepoSlug,
  collection: 'branches' | 'tags',
): Promise<Result<RefList, ApiError>> => {
  const from = async (
    page: number,
    before: ReadonlyArray<RefEntry>,
  ): Promise<Result<RefList, ApiError>> => {
    const path = `${repoPath(slug)}/${collection}?per_page=${PER_PAGE}&page=${page}`;
    const reply = found(await request(deps, path, JSON_MEDIA), 'repo');
    if (!reply.ok) return reply;
    const fetched = WireRefPage.parse(await reply.value.json());
    const entries = before.concat(fetched);
    if (fetched.length < PER_PAGE) return ok({ entries, coverage: 'complete' });
    if (page === MAX_REF_PAGES) return ok({ entries, coverage: 'truncated' });
    return from(page + 1, entries);
  };
  return from(1, []);
};

const listAllRefs = async (
  deps: GitHubDeps,
  slug: RepoSlug,
): Promise<Result<RefListing, ApiError>> => {
  const [repo, branches, tags] = await Promise.all([
    getRepo(deps, slug),
    listRefs(deps, slug, 'branches'),
    listRefs(deps, slug, 'tags'),
  ]);
  if (!repo.ok) return repo;
  if (!branches.ok) return branches;
  if (!tags.ok) return tags;
  return ok({
    defaultBranch: repo.value.defaultBranch,
    branches: branches.value,
    tags: tags.value,
  });
};

/**
 * Asks GitHub which commit a branch or tag points at right now. GitHub peels an annotated tag to its
 * commit here, and it answers a ref that does not exist with 422 where a missing repo gets 404.
 */
const resolveRef = async (
  deps: GitHubDeps,
  slug: RepoSlug,
  ref: Ref,
): Promise<Result<Sha, ApiError>> => {
  const reply = await request(deps, `${repoPath(slug)}/commits/${qualified(ref)}`, SHA_MEDIA);
  switch (reply.status) {
    case 'ok':
      return ok(Sha.parse((await reply.response.text()).trim()));
    case 'unprocessable':
      return fail({ reason: 'not_found', resource: 'ref' });
    case 'not_found':
      return fail({ reason: 'not_found', resource: 'repo' });
    case 'rate_limited':
      return fail({ reason: 'rate_limited', resetAt: reply.resetAt });
  }
};

const getTree = async (
  deps: GitHubDeps,
  slug: RepoSlug,
  sha: Sha,
): Promise<Result<Tree, ApiError>> => {
  const path = `${repoPath(slug)}/git/trees/${sha}?recursive=1`;
  const reply = found(await request(deps, path, JSON_MEDIA), 'commit');
  if (!reply.ok) return reply;
  const wire = WireTree.parse(await reply.value.json());
  return ok(toTree(sha, wire.tree, wire.truncated));
};

const toFileView = (path: TreePath, file: Extract<WireContent, { type: 'file' }>): FileView => {
  switch (file.encoding) {
    case 'none':
      return { body: 'too_large', path, size: file.size };
    case 'base64': {
      const bytes = Buffer.from(file.content, 'base64');
      return bytes.subarray(0, BINARY_SNIFF_BYTES).includes(0)
        ? { body: 'binary', path, size: file.size }
        : { body: 'text', path, size: file.size, text: new TextDecoder().decode(bytes) };
    }
  }
};

const getFile = async (
  deps: GitHubDeps,
  slug: RepoSlug,
  sha: Sha,
  path: TreePath,
): Promise<Result<FileView, ApiError>> => {
  const url = `${repoPath(slug)}/contents/${escapeSegments(path)}?ref=${sha}`;
  const reply = found(await request(deps, url, OBJECT_MEDIA), 'file');
  if (!reply.ok) return reply;
  const content = WireContent.parse(await reply.value.json());
  switch (content.type) {
    case 'file':
      return ok(toFileView(path, content));
    case 'dir':
      return fail({ reason: 'not_a_file', entry: 'directory' });
    case 'symlink':
      return fail({ reason: 'not_a_file', entry: 'symlink' });
    case 'submodule':
      return fail({ reason: 'not_a_file', entry: 'submodule' });
  }
};

export const createGitHub = (deps: GitHubDeps): GitHub => ({
  repo: (slug) => getRepo(deps, slug),
  refs: (slug) => listAllRefs(deps, slug),
  resolve: (slug, ref) => resolveRef(deps, slug, ref),
  tree: (slug, sha) => getTree(deps, slug, sha),
  file: (slug, sha, path) => getFile(deps, slug, sha, path),
});
