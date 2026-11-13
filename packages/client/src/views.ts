/**
 * The screens: signing in, a repo list, a branch and tag picker, a file tree beside a code pane, and
 * the saved versions. Each one fetches what it shows from the JSON API and returns plain DOM nodes.
 */
import {
  fold,
  foldOption,
  none,
  slugText,
  some,
  TreePath,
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
import { codePane } from './code.js';
import { el, group, link, type Attributes } from './dom.js';
import { href, refParam, type Location } from './location.js';
import { fileTree } from './tree.js';

const MAIN_NF = TreePath.parse('main.nf');
const NEXTFLOW_CONFIG = TreePath.parse('nextflow.config');
const NEXTFLOW_SCHEMA = TreePath.parse('nextflow_schema.json');

/** The service's own address that sends a browser to GitHub's sign-in page. It is a plain link, not an API call. */
const SIGN_IN = '/auth/github';
const SIGN_OUT = '/auth/logout';

const shortSha = (sha: Sha): string => sha.slice(0, 10);

const describe = (error: ApiError): string => {
  switch (error.reason) {
    case 'invalid_request':
      return `The request was refused: ${error.issues.join('; ')}`;
    case 'unauthenticated':
      return 'You are signed out, or GitHub no longer honours the access you granted.';
    case 'not_found':
      return `That ${error.resource.replace('_', ' ')} was not found.`;
    case 'not_a_file':
      return `That path is a ${error.entry}, not a file.`;
    case 'rate_limited':
      return `GitHub's rate limit is spent. It reopens at ${new Date(error.resetAt).toLocaleTimeString()}.`;
    case 'ref_moved':
      return (
        `The ${error.ref.type} ${error.ref.name} now points at ${shortSha(error.actual)}, ` +
        `not at the ${shortSha(error.expected)} this page shows. Nothing was saved.`
      );
    case 'internal':
      return 'The server failed. Its log has the cause.';
  }
};

/** Says what went wrong. The one failure a person fixes from here, being signed out, comes with the link that fixes it. */
const alert = (error: ApiError): HTMLElement => {
  switch (error.reason) {
    case 'unauthenticated':
      return el(
        'p',
        [['role', 'alert']],
        [describe(error), ' ', link(SIGN_IN, ['Sign in with GitHub'])],
      );
    case 'invalid_request':
    case 'not_found':
    case 'not_a_file':
    case 'rate_limited':
    case 'ref_moved':
    case 'internal':
      return el('p', [['role', 'alert']], [describe(error)]);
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

const commitCode = (sha: Sha): HTMLElement => el('code', [['title', sha]], [shortSha(sha)]);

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

/**
 * One of the files Nextflow reads from the top of a repo. The row names the file and says in words
 * whether it is there; the name is a link exactly when there is a file to open.
 */
const rootFile = (
  present: boolean,
  path: TreePath,
  linkTo: (path: TreePath) => string,
): ReadonlyArray<Node> => [
  el('dt', [], [present ? link(linkTo(path), [path]) : path]),
  el('dd', [], [present ? 'Found' : 'Not found']),
];

/** What the tree says about running this repo as a pipeline, under a heading that says what is being checked. */
const signals = (tree: Tree, linkTo: (path: TreePath) => string): HTMLElement => {
  switch (tree.coverage) {
    case 'truncated':
      return el(
        'p',
        [['role', 'status']],
        [
          'GitHub cut this tree short, so the file list is incomplete and it cannot say which pipeline files are missing.',
        ],
      );
    case 'complete': {
      const rootFiles: ReadonlyArray<readonly [present: boolean, path: TreePath]> = [
        [tree.signals.mainNf, MAIN_NF],
        [tree.signals.nextflowConfig, NEXTFLOW_CONFIG],
        [tree.signals.nextflowSchema, NEXTFLOW_SCHEMA],
      ];
      return el(
        'section',
        [],
        [
          el('h3', [], ['Pipeline files']),
          el(
            'p',
            [],
            [
              'Zephyr looks at the top of the repo for the three files Nextflow runs a pipeline ' +
                'from, and anywhere in it for a Dockerfile. A name that is a link opens that file.',
            ],
          ),
          el(
            'dl',
            [['class', 'signals']],
            rootFiles
              .flatMap(([present, path]) => rootFile(present, path, linkTo))
              .concat([
                el('dt', [], ['Dockerfile']),
                el(
                  'dd',
                  [],
                  tree.signals.dockerfiles.length === 0
                    ? ['Not found']
                    : tree.signals.dockerfiles.flatMap((path) => [link(linkTo(path), [path]), ' ']),
                ),
              ]),
          ),
        ],
      );
    }
  }
};

type Browse = {
  readonly connectionId: ConnectionId;
  readonly repo: RepoSlug;
  readonly sha: Sha;
  readonly open: Option<TreePath>;
  readonly linkTo: (path: TreePath) => string;
};

const pane = (browse: Browse): Promise<Node> =>
  foldOption<TreePath, Promise<Node>>(
    browse.open,
    () => Promise.resolve(el('p', [], ['Pick a file from the tree to read it.'])),
    async (path) =>
      fold<FileView, ApiError, Node>(
        await readFile(browse.connectionId, browse.repo, browse.sha, path),
        alert,
        codePane,
      ),
  );

/** The pipeline flags, the file tree and the code pane for one commit. */
const browser = async (browse: Browse): Promise<Node> => {
  const [tree, code] = await Promise.all([
    readTree(browse.connectionId, browse.repo, browse.sha),
    pane(browse),
  ]);
  return fold<Tree, ApiError, Node>(tree, alert, (listing) =>
    group([
      signals(listing, browse.linkTo),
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

/** Saves the commit on the page under whoever is signed in. The form names no owner, so it cannot name the wrong one. */
const saveForm = (location: Extract<Location, { view: 'commit' }>): HTMLElement => {
  const outcome = el('output', [], []);
  const form = el(
    'form',
    [['class', 'save']],
    [
      el(
        'button',
        [['type', 'submit']],
        [`Save ${location.ref.type} ${location.ref.name} as a pipeline version`],
      ),
      outcome,
    ],
  );

  const save = async (): Promise<void> => {
    const saved = await saveVersion({
      connectionId: location.connectionId,
      repo: location.repo,
      ref: location.ref,
      sha: location.sha,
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
        saveForm(location),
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
    }),
  ]);

/** Asks where the ref points right now, then shows that commit. Every link on the page carries the SHA from here on. */
export const refView = async (location: Extract<Location, { view: 'ref' }>): Promise<Node> => {
  const resolved = await resolveRef(location.connectionId, location.repo, location.ref);
  if (!resolved.ok) return alert(resolved.error);
  return commitView({
    view: 'commit',
    connectionId: location.connectionId,
    repo: location.repo,
    ref: location.ref,
    sha: resolved.value.sha,
    open: location.open,
  });
};

const versionRow = (version: PipelineVersion): HTMLElement =>
  el(
    'tr',
    [],
    [
      el('td', [], [slugText(version.repo)]),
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
                ['Repo', 'Saved from', 'Pinned commit', 'Saved', ''].map((heading) =>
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
      el('h2', [], ['Saved pipeline versions']),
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
            'A saved pipeline version, pinned to commit ',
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
      open: location.open,
      linkTo: (path) =>
        href({ view: 'version', versionId: location.versionId, open: some(path) }),
    }),
  ]);
};

export const nowhereView = (): Node =>
  el('p', [['role', 'alert']], ['This address is not a Zephyr screen. ', link('/', ['Go to the repo list'])]);
