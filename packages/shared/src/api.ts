/**
 * The JSON API's vocabulary. The server returns these shapes and the client parses them, so each one
 * is a schema first and a type second: a value is checked once, where it crosses the wire.
 */
import { z } from 'zod';

/** A full commit SHA. A saved pipeline version is pinned to one of these and to nothing else. */
export const Sha = z
  .string()
  .regex(/^[0-9a-f]{40}$/, 'expected a full 40-character commit SHA')
  .brand<'Sha'>();
export type Sha = z.infer<typeof Sha>;

/**
 * Names one way the signed-in person reaches GitHub: the configured list of public repos, or the
 * repos their accounts granted the GitHub App.
 */
export const ConnectionId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'expected a lowercase connection id')
  .brand<'ConnectionId'>();
export type ConnectionId = z.infer<typeof ConnectionId>;

/**
 * Whoever a saved record belongs to. The service derives it from the signed-in session, as the
 * provider's name and the provider's own id for the person (`github:583231`), and no request ever
 * supplies it. Zephyr stores it and filters by it and never interprets it.
 */
export const OwnerId = z.string().min(1).max(200).brand<'OwnerId'>();
export type OwnerId = z.infer<typeof OwnerId>;

/** The signed-in person, as the GUI shows them. */
export const Account = z.object({ login: z.string().min(1).max(100) });
export type Account = z.infer<typeof Account>;

export const VersionId = z.uuid().brand<'VersionId'>();
export type VersionId = z.infer<typeof VersionId>;

/**
 * An owner login or a repository name. Both become path segments of a GitHub URL, so the pattern admits
 * no slash, no query or fragment character and no dot segment.
 */
const GitHubName = z
  .string()
  .regex(/^[A-Za-z0-9._-]{1,100}$/, 'expected a GitHub owner or repository name')
  .refine((name) => name !== '.' && name !== '..', 'a dot segment is not a name');

export const RepoSlug = z.object({ owner: GitHubName, name: GitHubName });
export type RepoSlug = z.infer<typeof RepoSlug>;

/** Reads the `owner/name` spelling a person types, in configuration and in the GUI's address bar. */
export const RepoSlugText = z
  .string()
  .regex(/^[^/]+\/[^/]+$/, 'expected owner/name')
  .transform((text) => ({
    owner: text.slice(0, text.indexOf('/')),
    name: text.slice(text.indexOf('/') + 1),
  }))
  .pipe(RepoSlug);

export const slugText = (slug: RepoSlug): string => `${slug.owner}/${slug.name}`;

const refNameIsWellFormed = (name: string): boolean =>
  !/[\u0000- \u007f~^:?*[\\]/.test(name) &&
  !name.includes('..') &&
  !name.includes('@{') &&
  !name.endsWith('.') &&
  name !== '@' &&
  name.split('/').every((part) => part !== '' && !part.startsWith('.') && !part.endsWith('.lock'));

/**
 * A branch or tag name under git's own check-ref-format rules. A name that passes cannot hold a dot
 * segment or an empty segment, so it can be joined into a GitHub URL without escaping its repository.
 */
export const RefName = z
  .string()
  .min(1)
  .max(255)
  .refine(refNameIsWellFormed, 'expected a well-formed git ref name');
export type RefName = z.infer<typeof RefName>;

export const RefType = z.enum(['branch', 'tag']);
export type RefType = z.infer<typeof RefType>;

/** A movable name. It is shown to people and it is never what a saved version is pinned to. */
export const Ref = z.object({ type: RefType, name: RefName });
export type Ref = z.infer<typeof Ref>;

/** A path inside a commit's tree, as git stores it: slash-separated, with no empty or dot segment. */
export const TreePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (path) =>
      !path.includes('\u0000') &&
      path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
    'expected a path with no empty or dot segment',
  )
  .brand<'TreePath'>();
export type TreePath = z.infer<typeof TreePath>;

/** `whenEmpty` is what the GUI says under the label when the connection lists no repos, which is how a person learns what would fill it. */
export const ConnectionSummary = z.object({
  id: ConnectionId,
  label: z.string(),
  whenEmpty: z.string(),
});
export type ConnectionSummary = z.infer<typeof ConnectionSummary>;

export const ConnectionList = z.object({ connections: z.array(ConnectionSummary).readonly() });
export type ConnectionList = z.infer<typeof ConnectionList>;

export const Repo = z.object({
  owner: GitHubName,
  name: GitHubName,
  defaultBranch: RefName,
  visibility: z.enum(['public', 'private', 'internal']),
});
export type Repo = z.infer<typeof Repo>;

/** `truncated` says the service stopped paging GitHub at its cap, so the list is a prefix and not the whole set. */
export const Coverage = z.enum(['complete', 'truncated']);
export type Coverage = z.infer<typeof Coverage>;

export const RepoList = z.object({ repos: z.array(Repo).readonly(), coverage: Coverage });
export type RepoList = z.infer<typeof RepoList>;

export const RefEntry = z.object({ name: RefName, sha: Sha });
export type RefEntry = z.infer<typeof RefEntry>;

export const RefList = z.object({ entries: z.array(RefEntry).readonly(), coverage: Coverage });
export type RefList = z.infer<typeof RefList>;

export const RefListing = z.object({ defaultBranch: RefName, branches: RefList, tags: RefList });
export type RefListing = z.infer<typeof RefListing>;

/** What a ref pointed at when the service asked GitHub. The SHA is the durable half of the pair. */
export const ResolvedRef = z.object({ ref: Ref, sha: Sha });
export type ResolvedRef = z.infer<typeof ResolvedRef>;

export const TreeEntry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('file'), path: TreePath, size: z.number().int().nonnegative() }),
  z.object({ type: z.literal('directory'), path: TreePath }),
  z.object({ type: z.literal('symlink'), path: TreePath }),
  z.object({ type: z.literal('submodule'), path: TreePath }),
]);
export type TreeEntry = z.infer<typeof TreeEntry>;

/**
 * What the tree alone says about running this repo. The three Nextflow files count only at the repo
 * root, where Nextflow looks for them; a Dockerfile counts at any depth, so its paths are listed.
 */
export const PipelineSignals = z.object({
  mainNf: z.boolean(),
  nextflowConfig: z.boolean(),
  nextflowSchema: z.boolean(),
  dockerfiles: z.array(TreePath).readonly(),
});
export type PipelineSignals = z.infer<typeof PipelineSignals>;

/**
 * A commit's whole tree. When GitHub cuts the listing short the tree cannot answer whether a file is
 * absent, so a truncated tree carries no signals at all.
 */
export const Tree = z.discriminatedUnion('coverage', [
  z.object({
    coverage: z.literal('complete'),
    sha: Sha,
    entries: z.array(TreeEntry).readonly(),
    signals: PipelineSignals,
  }),
  z.object({ coverage: z.literal('truncated'), sha: Sha, entries: z.array(TreeEntry).readonly() }),
]);
export type Tree = z.infer<typeof Tree>;

/** One file at one commit. Only a `text` body carries content; the other two say why there is none to show. */
export const FileView = z.discriminatedUnion('body', [
  z.object({ body: z.literal('text'), path: TreePath, size: z.number().int().nonnegative(), text: z.string() }),
  z.object({ body: z.literal('binary'), path: TreePath, size: z.number().int().nonnegative() }),
  z.object({ body: z.literal('too_large'), path: TreePath, size: z.number().int().nonnegative() }),
]);
export type FileView = z.infer<typeof FileView>;

/**
 * A repo pinned to a commit. `sha` is the version; `savedFrom` records the branch or tag the person
 * picked, for display, and nothing ever resolves it again.
 */
export const PipelineVersion = z.object({
  id: VersionId,
  ownerId: OwnerId,
  connectionId: ConnectionId,
  repo: RepoSlug,
  sha: Sha,
  savedFrom: Ref,
  savedAt: z.iso.datetime(),
});
export type PipelineVersion = z.infer<typeof PipelineVersion>;

export const PipelineVersionList = z.object({ versions: z.array(PipelineVersion).readonly() });
export type PipelineVersionList = z.infer<typeof PipelineVersionList>;

/**
 * The caller sends the SHA it was looking at together with the ref it came from. The server saves only
 * when the ref still resolves to that SHA, so nobody saves a commit they did not see.
 */
export const SaveVersionRequest = z.object({
  connectionId: ConnectionId,
  repo: RepoSlug,
  ref: Ref,
  sha: Sha,
});
export type SaveVersionRequest = z.infer<typeof SaveVersionRequest>;

/** `existing` means this owner had already saved this repo at this SHA, and `version` is that earlier record. */
export const SavedVersion = z.object({
  status: z.enum(['created', 'existing']),
  version: PipelineVersion,
});
export type SavedVersion = z.infer<typeof SavedVersion>;

/**
 * `unauthenticated` covers every way a caller is not signed in: no session, a session that expired or
 * was signed out, and a GitHub grant the person revoked. Each one has the same answer, signing in again.
 */
export const ApiError = z.discriminatedUnion('reason', [
  z.object({ reason: z.literal('invalid_request'), issues: z.array(z.string()).readonly() }),
  z.object({ reason: z.literal('unauthenticated') }),
  z.object({
    reason: z.literal('not_found'),
    resource: z.enum(['route', 'connection', 'repo', 'ref', 'commit', 'file', 'pipeline_version']),
  }),
  z.object({ reason: z.literal('not_a_file'), entry: z.enum(['directory', 'symlink', 'submodule']) }),
  z.object({ reason: z.literal('rate_limited'), resetAt: z.iso.datetime() }),
  z.object({ reason: z.literal('ref_moved'), ref: Ref, expected: Sha, actual: Sha }),
  z.object({ reason: z.literal('internal') }),
]);
export type ApiError = z.infer<typeof ApiError>;

export const ErrorBody = z.object({ error: ApiError });
export type ErrorBody = z.infer<typeof ErrorBody>;
