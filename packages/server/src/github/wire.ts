/**
 * GitHub's REST payloads, read once. Each schema names only the fields Zephyr uses and hands back the
 * API's own shape, so no GitHub field name travels further into the service than this file.
 *
 * @module
 */
import { RefEntry, RefName, Repo, Sha, TreeEntry, TreePath } from '@zephyr/shared';
import { z } from 'zod';
import { Principal } from '../principal.js';
import { AccessToken, RefreshToken } from './tokens.js';

export const WireRepo = z
  .object({
    name: z.string(),
    owner: z.object({ login: z.string() }),
    default_branch: z.string(),
    visibility: z.string(),
  })
  .transform((repo) => ({
    owner: repo.owner.login,
    name: repo.name,
    defaultBranch: repo.default_branch,
    visibility: repo.visibility,
  }))
  .pipe(Repo);

/** One page of `GET /repos/{owner}/{repo}/branches` or `/tags`: both list a name beside the commit it points at. */
export const WireRefPage = z
  .array(
    z
      .object({ name: RefName, commit: z.object({ sha: Sha }) })
      .transform((ref): RefEntry => ({ name: ref.name, sha: ref.commit.sha })),
  )
  .readonly();

const SYMLINK_MODE = '120000';

const WireTreeEntry = z
  .discriminatedUnion('type', [
    z.object({
      type: z.literal('blob'),
      path: TreePath,
      mode: z.string(),
      size: z.number().int().nonnegative(),
    }),
    z.object({ type: z.literal('tree'), path: TreePath }),
    z.object({ type: z.literal('commit'), path: TreePath }),
  ])
  .transform((entry): TreeEntry => {
    switch (entry.type) {
      case 'blob':
        return entry.mode === SYMLINK_MODE
          ? { type: 'symlink', path: entry.path }
          : { type: 'file', path: entry.path, size: entry.size };
      case 'tree':
        return { type: 'directory', path: entry.path };
      case 'commit':
        return { type: 'submodule', path: entry.path };
    }
  });

/** `GET /repos/{owner}/{repo}/git/trees/{sha}?recursive=1`. GitHub sets `truncated` when it cut the listing short. */
export const WireTree = z.object({
  truncated: z.boolean(),
  tree: z.array(WireTreeEntry).readonly(),
});

/**
 * `GET /repos/{owner}/{repo}/contents/{path}` under the object media type, which answers every kind of
 * path with one object. GitHub sends a file's bytes as base64 up to 1 MB and sends `encoding: "none"`
 * with no bytes above that.
 */
export const WireContent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('file'),
    size: z.number().int().nonnegative(),
    encoding: z.enum(['base64', 'none']),
    content: z.string(),
  }),
  z.object({ type: z.literal('dir') }),
  z.object({ type: z.literal('symlink') }),
  z.object({ type: z.literal('submodule') }),
]);
export type WireContent = z.infer<typeof WireContent>;

/**
 * `GET /user` under a user access token: who the token belongs to. GitHub's numeric id never changes
 * and a login can, so the id is what an owner is keyed by.
 */
export const WireViewer = z
  .object({ id: z.number().int().positive(), login: z.string() })
  .transform((viewer) => ({ ownerId: `github:${viewer.id}`, login: viewer.login }))
  .pipe(Principal);

/** One page of `GET /user/installations`: the App installations the signed-in person can reach. */
export const WireInstallationPage = z
  .object({ installations: z.array(z.object({ id: z.number().int().positive() })).readonly() })
  .transform((page): ReadonlyArray<number> => page.installations.map((installation) => installation.id));

/** One page of `GET /user/installations/{id}/repositories`: the repos of one installation this person can read. */
export const WireInstallationRepoPage = z
  .object({ repositories: z.array(WireRepo).readonly() })
  .transform((page): ReadonlyArray<Repo> => page.repositories);

/** How long a grant lasts, as GitHub counts it: whole seconds from the moment it answered. */
const WireLifetime = z.number().int().positive();

/**
 * `POST https://github.com/login/oauth/access_token`. GitHub answers 200 whether or not it issued
 * anything, so the body alone says which happened: a pair of expiring tokens, a single token that
 * never expires (the App has token expiration turned off), or a refusal with its reason.
 */
export const WireGrant = z.union([
  z
    .object({
      access_token: AccessToken,
      expires_in: WireLifetime,
      refresh_token: RefreshToken,
      refresh_token_expires_in: WireLifetime,
    })
    .transform((grant) => ({
      grant: 'issued' as const,
      accessToken: grant.access_token,
      accessSeconds: grant.expires_in,
      refreshToken: grant.refresh_token,
      refreshSeconds: grant.refresh_token_expires_in,
    })),
  z.object({ access_token: z.string() }).transform(() => ({ grant: 'unexpiring' as const })),
  z
    .object({ error: z.string() })
    .transform((refusal) => ({ grant: 'refused' as const, error: refusal.error })),
]);

/** A header that counts whole seconds: `x-ratelimit-reset` as an epoch second, `retry-after` as a wait. */
const WireSeconds = z
  .string()
  .regex(/^\d{1,12}$/)
  .transform(Number);

/**
 * The headers of a 403 or a 429, read for what they say about a rate limit. The primary limit sends
 * `x-ratelimit-remaining: 0` beside the second its window resets, and a secondary limit sends
 * `retry-after`. GitHub leaves each header off a reply it does not apply to, so a refusal with
 * neither is not a rate limit.
 */
export const WireRateLimit = z.union([
  z
    .object({ 'x-ratelimit-remaining': z.literal('0'), 'x-ratelimit-reset': WireSeconds })
    .transform((headers) => ({
      limit: 'primary' as const,
      resetsAtSecond: headers['x-ratelimit-reset'],
    })),
  z
    .object({ 'retry-after': WireSeconds })
    .transform((headers) => ({ limit: 'secondary' as const, waitSeconds: headers['retry-after'] })),
  z.object({}).transform(() => ({ limit: 'none' as const })),
]);
