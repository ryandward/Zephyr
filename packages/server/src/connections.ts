/**
 * A connection is one way a signed-in person reaches GitHub: it says which repos it lists and it
 * hands out a reader for each of them. Every connection of one request reads through the same GitHub
 * client, which carries that person's own token, so GitHub answers each call with their permissions
 * and bills it to their rate limit.
 *
 * @module
 */
import {
  collect,
  ConnectionId,
  fail,
  ok,
  type ConnectionSummary,
  type FileView,
  type OwnerId,
  type Ref,
  type RefListing,
  type RepoList,
  type RepoSlug,
  type Result,
  type Sha,
  type Tree,
  type TreePath,
} from '@zephyr/shared';
import type { Failure } from './failure.js';
import type { GitHub } from './github/client.js';
import type { AccessToken } from './github/tokens.js';
import type { Principal } from './principal.js';

/** Everything the service reads from one repo. A caller gets one only for a repo its connection can see. */
export type RepoReader = {
  readonly refs: () => Promise<Result<RefListing, Failure>>;
  readonly resolve: (ref: Ref) => Promise<Result<Sha, Failure>>;
  readonly tree: (sha: Sha) => Promise<Result<Tree, Failure>>;
  readonly file: (sha: Sha, path: TreePath) => Promise<Result<FileView, Failure>>;
};

export type Connection = {
  readonly summary: ConnectionSummary;
  readonly repos: () => Promise<Result<RepoList, Failure>>;
  readonly repo: (slug: RepoSlug) => Result<RepoReader, Failure>;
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
 * A short list of public repos the operator configured, for pipelines a person does not own and so
 * cannot grant. It lists exactly those repos and answers any other one as not found without asking
 * GitHub.
 */
export const publicConnection = (
  config: { readonly summary: ConnectionSummary; readonly repos: ReadonlyArray<RepoSlug> },
  github: GitHub,
): Connection => ({
  summary: config.summary,
  repos: async () => {
    const repos = collect(await Promise.all(config.repos.map((slug) => github.repo(slug))));
    return repos.ok ? ok({ repos: repos.value, coverage: 'complete' }) : repos;
  },
  repo: (slug) => {
    // The request names the repo, and a name the operator did not list is not found here.
    const listed = config.repos.find((candidate) => sameRepo(candidate, slug));
    // The reader is built from the configured spelling, so GitHub always sees one name per repo.
    return listed === undefined
      ? fail({ reason: 'not_found', resource: 'repo' })
      : ok(reader(github, listed));
  },
});

/**
 * The repos the person's accounts granted the GitHub App. GitHub is the only gate here: the list is
 * the one GitHub computes from the token, and a reader for a repo the person cannot read gets GitHub's
 * own 404, so Zephyr holds no copy of anyone's permissions to fall out of date.
 */
export const grantedConnection = (summary: ConnectionSummary, github: GitHub): Connection => ({
  summary,
  repos: () => github.grantedRepos(),
  repo: (slug) => ok(reader(github, slug)),
});

const PUBLIC = ConnectionId.parse('public');
const GRANTED = ConnectionId.parse('github');

/** Every connection one signed-in person has, all of them reading through that person's client. */
export const connectionsOf = (
  github: GitHub,
  publicRepos: ReadonlyArray<RepoSlug>,
): ReadonlyArray<Connection> => [
  publicConnection(
    {
      summary: {
        id: PUBLIC,
        label: 'Public repos',
        whenEmpty: 'No public repos are configured.',
      },
      repos: publicRepos,
    },
    github,
  ),
  grantedConnection(
    {
      id: GRANTED,
      label: 'Repos you granted Zephyr on GitHub',
      whenEmpty:
        'None yet. Install the Zephyr GitHub App on your account or an organization, and the repos you grant it are listed here.',
    },
    github,
  ),
];

export type Reach = {
  /** The owner's access token, refreshed first when it is due. It fails when their grant is gone. */
  readonly accessToken: (ownerId: OwnerId) => Promise<Result<AccessToken, Failure>>;
  /** A GitHub client that reads as whoever the token belongs to. */
  readonly githubAs: (accessToken: AccessToken) => GitHub;
  readonly publicRepos: ReadonlyArray<RepoSlug>;
};

/**
 * Builds one person's connections for one call to the API. Their token is looked up once, before
 * GitHub is asked anything, so a person whose grant is gone is told so here and every GitHub call the
 * request goes on to make carries the same token.
 */
export const connectionsFor =
  (reach: Reach) =>
  async (principal: Principal): Promise<Result<ReadonlyArray<Connection>, Failure>> => {
    const accessToken = await reach.accessToken(principal.ownerId);
    return accessToken.ok
      ? ok(connectionsOf(reach.githubAs(accessToken.value), reach.publicRepos))
      : accessToken;
  };
