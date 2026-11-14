/**
 * The screens: signing in, a repo list, a branch and tag picker, a file tree beside a code pane, and
 * the saved versions. Each one fetches what it shows from the JSON API and returns plain DOM nodes.
 *
 * @module
 */
import {
  fold,
  foldOption,
  none,
  slugText,
  some,
  type Account,
  type ApiError,
  type ConnectionId,
  type ConnectionSummary,
  type Coverage,
  type FileView,
  type Option,
  type PipelineVersion,
  type Ref,
  type RefListing,
  type Repo,
  type RepoList,
  type RepoSlug,
  type Sha,
  type Tree,
  type TreePath,
} from '@zephyr/shared';
import {
  findVersion,
  listConnections,
  listRefs,
  listRepos,
  listVersions,
  readFile,
  readTree,
  resolveRef,
  saveVersion,
} from './api.js';
import { codePane, type OpenText } from './code.js';
import { el, group, link, type Attributes, type Children } from './dom.js';
import { importName, savedName } from './kind.js';
import { href, refParam, type Location } from './location.js';
import { fileTree } from './tree.js';

/** The service's own address that sends a browser to GitHub's sign-in page. It is a plain link, not an API call. */
const SIGN_IN = '/auth/github';
const SIGN_OUT = '/auth/logout';

/**
 * A commit, by its SHA. The element holds all forty characters, so copying it or searching the page
 * finds the whole SHA, and the stylesheet shows the first ten of them.
 */
const commitCode = (sha: Sha): HTMLElement =>
  el(
    'code',
    [
      ['class', 'sha'],
      ['title', sha],
    ],
    [sha],
  );

const describe = (error: ApiError): Children => {
  switch (error.reason) {
    case 'invalid_request':
      return [`The request was refused: ${error.issues.join('; ')}`];
    case 'unauthenticated':
      return ['You are signed out, or GitHub no longer honours the access you granted.'];
    case 'not_found':
      return [`That ${error.resource.replace('_', ' ')} was not found.`];
    case 'not_a_file':
      return [`That path is a ${error.entry}, not a file.`];
    case 'not_importable':
      return [
        `${error.path} is not a workflow, a script or a notebook, so there is nothing in it to save.`,
      ];
    case 'rate_limited':
      return [
        `GitHub's rate limit is spent. It reopens at ${new Date(error.resetAt).toLocaleTimeString()}.`,
      ];
    case 'ref_moved':
      return [
        `The ${error.ref.type} ${error.ref.name} now points at `,
        commitCode(error.actual),
        ', not at the ',
        commitCode(error.expected),
        ' this page shows. Nothing was saved.',
      ];
    case 'internal':
      return ['The server failed. Its log has the cause.'];
  }
};

/** Says what went wrong. The one failure a person fixes from here, being signed out, comes with the link that fixes it. */
const alert = (error: ApiError): HTMLElement => {
  switch (error.reason) {
    case 'unauthenticated':
      return el(
        'p',
        [['role', 'alert']],
        describe(error).concat([' ', link(SIGN_IN, ['Sign in with GitHub'])]),
      );
    case 'invalid_request':
    case 'not_found':
    case 'not_a_file':
    case 'not_importable':
    case 'rate_limited':
    case 'ref_moved':
    case 'internal':
      return el('p', [['role', 'alert']], describe(error));
  }
};

/**
 * What a browser with no session is shown in place of every screen. Any other failure to learn who
 * is signed in is reported as the failure it is.
 */
export const signedOutView = (error: ApiError): Node => {
  switch (error.reason) {
    case 'unauthenticated':
      return el(
        'section',
        [],
        [
          el('h2', [], ['Sign in']),
          el(
            'p',
            [],
            [
              'Zephyr reads repos through GitHub with your own permissions. You sign in on ' +
                "GitHub's page, so Zephyr never sees your password, and you can take the access " +
                'back in your GitHub settings at any time.',
            ],
          ),
          el('p', [], [link(SIGN_IN, ['Sign in with GitHub'])]),
        ],
      );
    case 'invalid_request':
    case 'not_found':
    case 'not_a_file':
    case 'not_importable':
    case 'rate_limited':
    case 'ref_moved':
    case 'internal':
      return alert(error);
  }
};

/** Who is signed in, beside the button that signs them out. The button is a plain form post. */
export const accountBar = (account: Account): Node =>
  el(
    'form',
    [
      ['method', 'post'],
      ['action', SIGN_OUT],
    ],
    [`Signed in as ${account.login} `, el('button', [['type', 'submit']], ['Sign out'])],
  );

const repoItem = (connectionId: ConnectionId, repo: Repo): HTMLElement =>
  el(
    'li',
    [],
    [
      link(href({ view: 'repo', connectionId, repo: { owner: repo.owner, name: repo.name } }), [
        slugText(repo),
      ]),
      ` (${repo.visibility}, default branch ${repo.defaultBranch})`,
    ],
  );

const coverageNote = (coverage: Coverage, listed: number, noun: string): ReadonlyArray<Node> => {
  switch (coverage) {
    case 'complete':
      return [];
    case 'truncated':
      return [el('p', [['role', 'status']], [`Only the first ${listed} ${noun} are listed.`])];
  }
};

const repoList = (connection: ConnectionSummary, list: RepoList): Node =>
  list.repos.length === 0
    ? el('p', [], [connection.whenEmpty])
    : group([
        el(
          'ul',
          [],
          list.repos.map((repo) => repoItem(connection.id, repo)),
        ),
        group(coverageNote(list.coverage, list.repos.length, 'repos')),
      ]);

export const reposView = async (): Promise<Node> => {
  const connections = await listConnections();
  if (!connections.ok) return alert(connections.error);
  const sections = await Promise.all(
    connections.value.connections.map(async (connection) =>
      el(
        'section',
        [],
        [
          el('h3', [], [connection.label]),
          fold<RepoList, ApiError, Node>(await listRepos(connection.id), alert, (list) =>
            repoList(connection, list),
          ),
        ],
      ),
    ),
  );
  return el('section', [], [el('h2', [], ['Repos']), group(sections)]);
};

const refOption = (ref: Ref, selected: Ref): HTMLElement => {
  const value = refParam(ref);
  const attributes: Attributes =
    value === refParam(selected)
      ? [
          ['value', value],
          ['selected', ''],
        ]
      : [['value', value]];
  return el('option', attributes, [ref.name]);
};

const picker = (
  connectionId: ConnectionId,
  repo: RepoSlug,
  refs: RefListing,
  selected: Ref,
): HTMLElement =>
  el(
    'form',
    [
      ['method', 'get'],
      ['action', '/'],
    ],
    [
      el(
        'input',
        [
          ['type', 'hidden'],
          ['name', 'connection'],
          ['value', connectionId],
        ],
        [],
      ),
      el(
        'input',
        [
          ['type', 'hidden'],
          ['name', 'repo'],
          ['value', slugText(repo)],
        ],
        [],
      ),
      el('label', [['for', 'ref']], ['Branch or tag ']),
      el(
        'select',
        [
          ['id', 'ref'],
          ['name', 'ref'],
        ],
        [
          el(
            'optgroup',
            [['label', 'Branches']],
            refs.branches.entries.map((branch) =>
              refOption({ type: 'branch', name: branch.name }, selected),
            ),
          ),
          el(
            'optgroup',
            [['label', 'Tags']],
            refs.tags.entries.map((tag) => refOption({ type: 'tag', name: tag.name }, selected)),
          ),
        ],
      ),
      ' ',
      el('button', [['type', 'submit']], ['Open']),
      group(coverageNote(refs.branches.coverage, refs.branches.entries.length, 'branches')),
      group(coverageNote(refs.tags.coverage, refs.tags.entries.length, 'tags')),
    ],
  );

export const repoView = async (location: Extract<Location, { view: 'repo' }>): Promise<Node> => {
  const refs = await listRefs(location.connectionId, location.repo);
  return el(
    'section',
    [],
    [
      el('h2', [], [slugText(location.repo)]),
      fold<RefListing, ApiError, Node>(refs, alert, (listing) =>
        picker(location.connectionId, location.repo, listing, {
          type: 'branch',
          name: listing.defaultBranch,
        }),
      ),
    ],
  );
};

type Browse = {
  readonly connectionId: ConnectionId;
  readonly repo: RepoSlug;
  readonly sha: Sha;
  readonly open: Option<TreePath>;
  readonly linkTo: (path: TreePath) => string;
  /** What a person can do with the open file from this screen, shown on the file itself. */
  readonly actions: (file: OpenText) => ReadonlyArray<Node>;
};

const pane = (browse: Browse): Promise<Node> =>
  foldOption<TreePath, Promise<Node>>(
    browse.open,
    () => Promise.resolve(el('p', [], ['Pick a file from the tree to read it.'])),
    async (path) =>
      fold<FileView, ApiError, Node>(
        await readFile(browse.connectionId, browse.repo, browse.sha, path),
        alert,
        (file) => codePane(file, browse.actions),
      ),
  );

/** The file tree and the code pane for one commit. The tree is the only list of files on the page. */
const browser = async (browse: Browse): Promise<Node> => {
  const [tree, code] = await Promise.all([
    readTree(browse.connectionId, browse.repo, browse.sha),
    pane(browse),
  ]);
  return fold<Tree, ApiError, Node>(tree, alert, (listing) =>
    group([
      group(coverageNote(listing.coverage, listing.entries.length, 'files')),
      el(
        'div',
        [['class', 'browser']],
        [
          el(
            'nav',
            [['aria-label', 'Files']],
            [fileTree(listing.entries, browse.open, browse.linkTo)],
          ),
          el('article', [], [code]),
        ],
      ),
    ]),
  );
};

/**
 * Saves the open file, at the commit on the page, under whoever is signed in. The request names the
 * file and no kind: the label on the button is what the service said the file is, and the service
 * reads the file again when it saves.
 */
const saveForm = (
  location: Extract<Location, { view: 'commit' }>,
  entry: TreePath,
  what: string,
): HTMLElement => {
  const outcome = el('output', [], []);
  const form = el(
    'form',
    [['class', 'save']],
    [el('button', [['type', 'submit']], [`Save this ${what}`]), outcome],
  );

  const save = async (): Promise<void> => {
    const saved = await saveVersion({
      connectionId: location.connectionId,
      repo: location.repo,
      ref: location.ref,
      sha: location.sha,
      entry,
    });
    return fold(
      saved,
      (error) =>
        outcome.replaceChildren(
          alert(error),
          link(
            href({
              view: 'ref',
              connectionId: location.connectionId,
              repo: location.repo,
              ref: location.ref,
              open: none,
            }),
            [`Open ${location.ref.name} again`],
          ),
        ),
      () => window.location.assign(href({ view: 'saved' })),
    );
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    save().catch((error: unknown) => {
      outcome.replaceChildren('Saving failed. The browser console has the cause.');
      throw error;
    });
  });
  return form;
};

export const commitView = async (
  location: Extract<Location, { view: 'commit' }>,
): Promise<Node> =>
  group([
    el(
      'section',
      [],
      [
        el('h2', [], [slugText(location.repo)]),
        el(
          'p',
          [],
          [
            `${location.ref.type} `,
            el('strong', [], [location.ref.name]),
            ' at commit ',
            commitCode(location.sha),
            ' ',
            link(
              href({ view: 'repo', connectionId: location.connectionId, repo: location.repo }),
              ['Pick another branch or tag'],
            ),
          ],
        ),
      ],
    ),
    await browser({
      connectionId: location.connectionId,
      repo: location.repo,
      sha: location.sha,
      open: location.open,
      linkTo: (path) =>
        href({
          view: 'commit',
          connectionId: location.connectionId,
          repo: location.repo,
          ref: location.ref,
          sha: location.sha,
          open: some(path),
        }),
      // A file something can run offers to be saved. Any other file is only there to be read.
      actions: (file): ReadonlyArray<Node> => {
        switch (file.kind.use) {
          case 'import':
            return [saveForm(location, file.path, importName(file.kind))];
          case 'read':
          case 'unrecognized':
            return [];
        }
      },
    }),
  ]);

/** Asks where the ref points right now, then shows that commit. Every link on the page carries the SHA from here on. */
export const refView = async (location: Extract<Location, { view: 'ref' }>): Promise<Node> => {
  const resolved = await resolveRef(location.connectionId, location.repo, location.ref);
  if (!resolved.ok) return alert(resolved.error);
  const pinned: Extract<Location, { view: 'commit' }> = {
    view: 'commit',
    connectionId: location.connectionId,
    repo: location.repo,
    ref: location.ref,
    sha: resolved.value.sha,
    open: location.open,
  };
  // The address becomes the commit's own, in place. Reloading this page or sharing its link then
  // shows this commit, and not wherever the branch or tag points by the time someone opens it.
  window.history.replaceState({}, '', href(pinned));
  return commitView(pinned);
};

const versionRow = (version: PipelineVersion): HTMLElement =>
  el(
    'tr',
    [],
    [
      el('td', [], [slugText(version.repo)]),
      el('td', [], [el('code', [], [version.entry])]),
      el('td', [], [savedName(version)]),
      el('td', [], [`${version.savedFrom.type} ${version.savedFrom.name}`]),
      el('td', [], [commitCode(version.sha)]),
      el('td', [], [new Date(version.savedAt).toLocaleString()]),
      el(
        'td',
        [],
        [
          link(href({ view: 'version', versionId: version.id, open: none }), ['Open']),
        ],
      ),
    ],
  );

const versionsTable = (versions: ReadonlyArray<PipelineVersion>): HTMLElement =>
  versions.length === 0
    ? el('p', [], ['You have saved nothing yet.'])
    : el(
        'table',
        [],
        [
          el(
            'thead',
            [],
            [
              el(
                'tr',
                [],
                ['Repo', 'File', 'Saved as', 'Saved from', 'Pinned commit', 'Saved', ''].map((heading) =>
                  el('th', [['scope', 'col']], [heading]),
                ),
              ),
            ],
          ),
          el('tbody', [], versions.map(versionRow)),
        ],
      );

export const savedView = async (): Promise<Node> => {
  const list = await listVersions();
  return el(
    'section',
    [],
    [
      el('h2', [], ['Saved versions']),
      fold<{ readonly versions: ReadonlyArray<PipelineVersion> }, ApiError, Node>(
        list,
        alert,
        (saved) => versionsTable(saved.versions),
      ),
    ],
  );
};

export const versionView = async (
  location: Extract<Location, { view: 'version' }>,
): Promise<Node> => {
  const found = await findVersion(location.versionId);
  if (!found.ok) return alert(found.error);
  const version = found.value;
  return group([
    el(
      'section',
      [],
      [
        el('h2', [], [slugText(version.repo)]),
        el(
          'p',
          [],
          [
            `A saved ${savedName(version)}: `,
            el('code', [], [version.entry]),
            ', pinned to commit ',
            commitCode(version.sha),
            `. It was saved from the ${version.savedFrom.type} `,
            el('strong', [], [version.savedFrom.name]),
            ` on ${new Date(version.savedAt).toLocaleString()}. That name is a label: wherever it points today, this version stays on this commit.`,
          ],
        ),
      ],
    ),
    await browser({
      connectionId: version.connectionId,
      repo: version.repo,
      sha: version.sha,
      // Opening a saved version shows the file that was saved, until the person picks another.
      open: foldOption<TreePath, Option<TreePath>>(location.open, () => some(version.entry), some),
      linkTo: (path) =>
        href({ view: 'version', versionId: location.versionId, open: some(path) }),
      actions: (): ReadonlyArray<Node> => [],
    }),
  ]);
};

export const nowhereView = (): Node =>
  el('p', [['role', 'alert']], ['This address is not a Zephyr screen. ', link('/', ['Go to the repo list'])]);
