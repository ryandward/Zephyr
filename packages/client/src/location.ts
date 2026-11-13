/**
 * The address bar is the GUI's only state. Every screen is a query string, so a link is a plain
 * `<a href>`, the ref picker is a plain GET form, and reloading or sharing a URL shows the same screen.
 */
import {
  ConnectionId,
  foldOption,
  none,
  OwnerId,
  RefName,
  RepoSlugText,
  Sha,
  slugText,
  some,
  TreePath,
  VersionId,
  type Option,
  type Ref,
  type RepoSlug,
} from '@zephyr/shared';
import { z } from 'zod';

/**
 * Zephyr has no users, so the GUI needs some owner id to file saved versions under. This is the
 * one it fills in until a person types another; the app these screens move into will supply its own.
 */
export const LOCAL_OWNER = OwnerId.parse('local-dev');

export type Location =
  | { readonly view: 'repos' }
  | { readonly view: 'repo'; readonly connectionId: ConnectionId; readonly repo: RepoSlug }
  | {
      /** A ref the page has not resolved yet. Loading it asks GitHub where the ref points now. */
      readonly view: 'ref';
      readonly connectionId: ConnectionId;
      readonly repo: RepoSlug;
      readonly ref: Ref;
      readonly open: Option<TreePath>;
    }
  | {
      /** A ref beside the SHA it resolved to when the person opened it. Nothing here is resolved again. */
      readonly view: 'commit';
      readonly connectionId: ConnectionId;
      readonly repo: RepoSlug;
      readonly ref: Ref;
      readonly sha: Sha;
      readonly open: Option<TreePath>;
    }
  | { readonly view: 'saved'; readonly ownerId: OwnerId }
  | {
      readonly view: 'version';
      readonly ownerId: OwnerId;
      readonly versionId: VersionId;
      readonly open: Option<TreePath>;
    }
  | { readonly view: 'nowhere' };

/** The picker's option values: `branch:main`, `tag:v1.0.0`. Git allows no colon in a ref name, so the prefix cannot be mistaken for part of it. */
const RefParam = z.union([
  z
    .string()
    .startsWith('branch:')
    .transform((text) => ({ type: 'branch' as const, name: text.slice('branch:'.length) })),
  z
    .string()
    .startsWith('tag:')
    .transform((text) => ({ type: 'tag' as const, name: text.slice('tag:'.length) })),
]).pipe(z.object({ type: z.enum(['branch', 'tag']), name: RefName }));

export const refParam = (ref: Ref): string => `${ref.type}:${ref.name}`;

/**
 * `URLSearchParams.getAll` answers with every value of a name, so a parameter that is not in the URL
 * is an empty list and one that is there is a list of one. These three read that list.
 */
const given = <S extends z.ZodType>(value: S) => z.tuple([value]).transform(([only]) => only);
const absent = z.tuple([]);
const optional = <S extends z.ZodType>(value: S) =>
  z.union([
    z.tuple([value]).transform(([only]) => some(only)),
    z.tuple([]).transform((): Option<never> => none),
  ]);

/** Tried in order, most specific first. A query string that fits none of them is not a Zephyr screen. */
const Query = z.union([
  z
    .object({ version: given(VersionId), owner: given(OwnerId), path: optional(TreePath) })
    .transform(
      (query): Location => ({
        view: 'version',
        ownerId: query.owner,
        versionId: query.version,
        open: query.path,
      }),
    ),
  z
    .object({ view: given(z.literal('saved')), owner: given(OwnerId) })
    .transform((query): Location => ({ view: 'saved', ownerId: query.owner })),
  z
    .object({ view: given(z.literal('saved')), owner: absent })
    .transform((): Location => ({ view: 'saved', ownerId: LOCAL_OWNER })),
  z
    .object({
      connection: given(ConnectionId),
      repo: given(RepoSlugText),
      ref: given(RefParam),
      sha: given(Sha),
      path: optional(TreePath),
    })
    .transform(
      (query): Location => ({
        view: 'commit',
        connectionId: query.connection,
        repo: query.repo,
        ref: query.ref,
        sha: query.sha,
        open: query.path,
      }),
    ),
  z
    .object({
      connection: given(ConnectionId),
      repo: given(RepoSlugText),
      ref: given(RefParam),
      sha: absent,
      path: optional(TreePath),
    })
    .transform(
      (query): Location => ({
        view: 'ref',
        connectionId: query.connection,
        repo: query.repo,
        ref: query.ref,
        open: query.path,
      }),
    ),
  z
    .object({ connection: given(ConnectionId), repo: given(RepoSlugText), ref: absent, sha: absent })
    .transform(
      (query): Location => ({ view: 'repo', connectionId: query.connection, repo: query.repo }),
    ),
  z
    .object({ connection: absent, repo: absent, version: absent, view: absent })
    .transform((): Location => ({ view: 'repos' })),
]);

export const readLocation = (search: string): Location => {
  const params = new URLSearchParams(search);
  const query = Query.safeParse({
    connection: params.getAll('connection'),
    repo: params.getAll('repo'),
    ref: params.getAll('ref'),
    sha: params.getAll('sha'),
    path: params.getAll('path'),
    view: params.getAll('view'),
    owner: params.getAll('owner'),
    version: params.getAll('version'),
  });
  return query.success ? query.data : { view: 'nowhere' };
};

const withPath = (
  pairs: ReadonlyArray<readonly [string, string]>,
  open: Option<TreePath>,
): ReadonlyArray<readonly [string, string]> =>
  foldOption<TreePath, ReadonlyArray<readonly [string, string]>>(
    open,
    () => pairs,
    (path) => pairs.concat([['path', path]]),
  );

const query = (pairs: ReadonlyArray<readonly [string, string]>): string => {
  const params = new URLSearchParams();
  pairs.forEach(([name, value]) => params.append(name, value));
  return `/?${params.toString()}`;
};

/** The URL of a screen. Every link and every redirect in the GUI is built here. */
export const href = (location: Location): string => {
  switch (location.view) {
    case 'repos':
    case 'nowhere':
      return '/';
    case 'repo':
      return query([
        ['connection', location.connectionId],
        ['repo', slugText(location.repo)],
      ]);
    case 'ref':
      return query(
        withPath(
          [
            ['connection', location.connectionId],
            ['repo', slugText(location.repo)],
            ['ref', refParam(location.ref)],
          ],
          location.open,
        ),
      );
    case 'commit':
      return query(
        withPath(
          [
            ['connection', location.connectionId],
            ['repo', slugText(location.repo)],
            ['ref', refParam(location.ref)],
            ['sha', location.sha],
          ],
          location.open,
        ),
      );
    case 'saved':
      return query([
        ['view', 'saved'],
        ['owner', location.ownerId],
      ]);
    case 'version':
      return query(
        withPath(
          [
            ['version', location.versionId],
            ['owner', location.ownerId],
          ],
          location.open,
        ),
      );
  }
};
