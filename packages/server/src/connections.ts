/**
 * A connection is one way of reaching GitHub: it says which repos it can see and it hands out a
 * reader for each of them. Today there is one kind, the anonymous connection over a configured list
 * of public repos. A GitHub App installation becomes a second kind by supplying its own `Authorize`
 * and by listing the repos its installation was granted.
 */
import {
  collect,
  ok,
  orFail,
  type ApiError,
  type ConnectionSummary,
  type FileView,
  type Ref,
  type RefListing,
  type Repo,
  type RepoSlug,
  type Result,
  type Sha,
  type Tree,
  type TreePath,
} from '@zephyr/shared';
import { anonymous } from './github/authorize.js';
import { createGitHub, type Fetch, type GitHub } from './github/client.js';

/** Everything the service reads from one repo. A caller gets one only for a repo its connection can see. */
export type RepoReader = {
  readonly refs: () => Promise<Result<RefListing, ApiError>>;
  readonly resolve: (ref: Ref) => Promise<Result<Sha, ApiError>>;
  readonly tree: (sha: Sha) => Promise<Result<Tree, ApiError>>;
  readonly file: (sha: Sha, path: TreePath) => Promise<Result<FileView, ApiError>>;
};

export type Connection = {
  readonly summary: ConnectionSummary;
  readonly repos: () => Promise<Result<ReadonlyArray<Repo>, ApiError>>;
  readonly repo: (slug: RepoSlug) => Result<RepoReader, ApiError>;
};

const reader = (github: GitHub, slug: RepoSlug): RepoReader => ({
  refs: () => github.refs(slug),
  resolve: (ref) => github.resolve(slug, ref),
  tree: (sha) => github.tree(slug, sha),
  file: (sha, path) => github.file(slug, sha, path),
});

/** GitHub treats owner and repository names as case-insensitive, so the list is matched the same way. */
const sameRepo = (a: RepoSlug, b: RepoSlug): boolean =>
  a.owner.toLowerCase() === b.owner.toLowerCase() && a.name.toLowerCase() === b.name.toLowerCase();

/**
 * The connection that needs no credential. It sees exactly the public repos it was configured with,
 * and it answers any other repo as not found without asking GitHub, so the service never becomes an
 * open relay to the GitHub API.
 */
export const publicConnection = (
  config: { readonly summary: ConnectionSummary; readonly repos: ReadonlyArray<RepoSlug> },
  deps: { readonly fetch: Fetch; readonly now: () => Date },
): Connection => {
  const github = createGitHub({ fetch: deps.fetch, now: deps.now, authorize: anonymous });
  return {
    summary: config.summary,
    repos: async () => collect(await Promise.all(config.repos.map((slug) => github.repo(slug)))),
    repo: (slug) => {
      const listed = orFail(
        config.repos.find((candidate) => sameRepo(candidate, slug)),
        { reason: 'not_found', resource: 'repo' } as const,
      );
      // The reader is built from the configured spelling, so GitHub always sees one name per repo.
      return listed.ok ? ok(reader(github, listed.value)) : listed;
    },
  };
};
