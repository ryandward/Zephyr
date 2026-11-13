/**
 * Turns the API's flat, path-sorted tree listing into nested lists. A directory is a `<details>`,
 * closed unless the open file sits inside it, and a file is a link.
 */
import { foldOption, must, TreePath, type Option, type TreeEntry } from '@zephyr/shared';
import { el, link } from './dom.js';

const baseName = (path: TreePath): string => path.slice(path.lastIndexOf('/') + 1);

export const fileTree = (
  entries: ReadonlyArray<TreeEntry>,
  open: Option<TreePath>,
  linkTo: (path: TreePath) => string,
): HTMLElement => {
  const root = el('ul', [['class', 'tree']], []);
  const lists = new Map<TreePath, HTMLElement>();

  const isOpen = (path: TreePath): boolean =>
    foldOption(
      open,
      () => false,
      (opened) => opened === path,
    );
  const holdsOpen = (directory: TreePath): boolean =>
    foldOption(
      open,
      () => false,
      (opened) => opened.startsWith(`${directory}/`),
    );

  /** Git lists a directory before anything inside it, so the parent's list always exists by now. */
  const listOf = (path: TreePath): HTMLElement => {
    const slash = path.lastIndexOf('/');
    return slash === -1
      ? root
      : must(
          lists.get(TreePath.parse(path.slice(0, slash))),
          `the tree lists ${path} before its directory`,
        );
  };

  entries.forEach((entry) => {
    const name = baseName(entry.path);
    switch (entry.type) {
      case 'directory': {
        const list = el('ul', [], []);
        lists.set(entry.path, list);
        const state: ReadonlyArray<readonly [string, string]> = holdsOpen(entry.path)
          ? [['open', '']]
          : [];
        listOf(entry.path).append(
          el('li', [], [el('details', state, [el('summary', [], [`${name}/`]), list])]),
        );
        return;
      }
      case 'file': {
        const anchor = link(linkTo(entry.path), [name]);
        if (isOpen(entry.path)) anchor.setAttribute('aria-current', 'page');
        listOf(entry.path).append(el('li', [], [anchor]));
        return;
      }
      case 'symlink':
        listOf(entry.path).append(el('li', [], [`${name} (symlink)`]));
        return;
      case 'submodule':
        listOf(entry.path).append(el('li', [], [`${name} (submodule)`]));
        return;
    }
  });
  return root;
};
