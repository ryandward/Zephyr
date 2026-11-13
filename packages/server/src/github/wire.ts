/**
 * GitHub's REST payloads, read once. Each schema names only the fields Zephyr uses and hands back the
 * API's own shape, so no GitHub field name travels further into the service than this file.
 */
import { RefEntry, RefName, Repo, Sha, TreeEntry, TreePath } from '@zephyr/shared';
import { z } from 'zod';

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

/** A header that counts whole seconds: `x-ratelimit-reset` as an epoch second, `retry-after` as a wait. */
export const WireSeconds = z
  .string()
  .regex(/^\d{1,12}$/)
  .transform(Number);
