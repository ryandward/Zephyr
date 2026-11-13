/**
 * The screens: a repo list, a branch and tag picker, a file tree beside a code pane, and the saved
 * versions. Each one fetches what it shows from the JSON API and returns plain DOM nodes.
 */
import {
  fold,
  foldOption,
  none,
  OwnerId,
  slugText,
  some,
  TreePath,
  type ApiError,
  type ConnectionId,
  type FileView,
  type Option,
  type PipelineVersion,
  type Ref,
  type RefList,
  type RefListing,
  type Repo,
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
import { href, LOCAL_OWNER, refParam, type Location } from './location.js';
import { fileTree } from './tree.js';

const MAIN_NF = TreePath.parse('main.nf');
const NEXTFLOW_CONFIG = TreePath.parse('nextflow.config');
const NEXTFLOW_SCHEMA = TreePath.parse('nextflow_schema.json');

const shortSha = (sha: Sha): string => sha.slice(0, 10);

const describe = (error: ApiError): string => {
  switch (error.reason) {
    case 'invalid_request':
      return `The request was refused: ${error.issues.join('; ')}`;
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

const alert = (error: ApiError): HTMLElement => el('p', [['role', 'alert']], [describe(error)]);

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
          fold<{ readonly repos: ReadonlyArray<Repo> }, ApiError, Node>(
            await listRepos(connection.id),
            alert,
            (list) =>
              el(
                'ul',
                [],
                list.repos.map((repo) => repoItem(connection.id, repo)),
              ),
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

const coverageNote = (list: RefList, noun: string): ReadonlyArray<Node> => {
  switch (list.coverage) {
    case 'complete':
      return [];
    case 'truncated':
      return [
        el('p', [['role', 'status']], [`Only the first ${list.entries.length} ${noun} are listed.`]),
      ];
  }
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
      group(coverageNote(refs.branches, 'branches')),
      group(coverageNote(refs.tags, 'tags')),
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

const presence = (present: boolean, path: TreePath, linkTo: (path: TreePath) => string): Node =>
  present ? link(linkTo(path), ['yes']) : document.createTextNode('no');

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
    case 'complete':
      return el(
        'dl',
        [['class', 'signals']],
        [
          el('dt', [], ['main.nf']),
          el('dd', [], [presence(tree.signals.mainNf, MAIN_NF, linkTo)]),
          el('dt', [], ['nextflow.config']),
          el('dd', [], [presence(tree.signals.nextflowConfig, NEXTFLOW_CONFIG, linkTo)]),
          el('dt', [], ['nextflow_schema.json']),
          el('dd', [], [presence(tree.signals.nextflowSchema, NEXTFLOW_SCHEMA, linkTo)]),
          el('dt', [], ['Dockerfile']),
          el(
            'dd',
            [],
            tree.signals.dockerfiles.length === 0
              ? ['no']
              : tree.signals.dockerfiles.flatMap((path) => [link(linkTo(path), [path]), ' ']),
          ),
        ],
      );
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

const saveForm = (location: Extract<Location, { view: 'commit' }>): HTMLElement => {
  const owner = document.createElement('input');
  owner.setAttribute('name', 'owner');
  owner.setAttribute('value', LOCAL_OWNER);
  owner.setAttribute('required', '');
  const outcome = el('output', [], []);
  const form = el(
    'form',
    [['class', 'save']],
    [
      el('label', [], ['Owner id ', owner]),
      ' ',
      el(
        'button',
        [['type', 'submit']],
        [`Save ${location.ref.type} ${location.ref.name} as a pipeline version`],
      ),
      outcome,
    ],
  );

  const save = async (): Promise<void> => {
    const ownerId = OwnerId.safeParse(owner.value.trim());
    if (!ownerId.success) return outcome.replaceChildren('Type an owner id first.');
    const saved = await saveVersion(ownerId.data, {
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
      () => window.location.assign(href({ view: 'saved', ownerId: ownerId.data })),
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

const ownerForm = (ownerId: OwnerId): HTMLElement =>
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
          ['name', 'view'],
          ['value', 'saved'],
        ],
        [],
      ),
      el(
        'label',
        [],
        [
          'Owner id ',
          el(
            'input',
            [
              ['name', 'owner'],
              ['value', ownerId],
              ['required', ''],
            ],
            [],
          ),
        ],
      ),
      ' ',
      el('button', [['type', 'submit']], ['Show']),
    ],
  );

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
          link(
            href({
              view: 'version',
              ownerId: version.ownerId,
              versionId: version.id,
              open: none,
            }),
            ['Open'],
          ),
        ],
      ),
    ],
  );

const versionsTable = (versions: ReadonlyArray<PipelineVersion>): HTMLElement =>
  versions.length === 0
    ? el('p', [], ['This owner has saved nothing yet.'])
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

export const savedView = async (ownerId: OwnerId): Promise<Node> => {
  const list = await listVersions(ownerId);
  return el(
    'section',
    [],
    [
      el('h2', [], ['Saved pipeline versions']),
      ownerForm(ownerId),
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
  const found = await findVersion(location.ownerId, location.versionId);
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
        href({
          view: 'version',
          ownerId: location.ownerId,
          versionId: location.versionId,
          open: some(path),
        }),
    }),
  ]);
};

export const nowhereView = (): Node =>
  el('p', [['role', 'alert']], ['This address is not a Zephyr screen. ', link('/', ['Go to the repo list'])]);
