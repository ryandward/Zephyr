/**
 * Turns the API's flat tree listing into nested lists. A directory is a `<details>`, closed unless
 * the open file sits inside it, and a file is a link. Each level is made by grouping the paths under
 * one directory by their first name, so a directory's list is built together with everything that
 * goes into it, and nothing depends on the order the listing came in.
 *
 * @module
 */
import { foldOption, type Option, type TreeEntry, type TreePath } from '@zephyr/shared';
import { el, link } from './dom.js';

/** An entry beside its path under the directory being listed. At the top that is its whole path. */
type Under = { readonly entry: TreeEntry; readonly within: string };

/** The first name of a path: `conf/test.config` is under `conf`, and `main.nf` is `main.nf` itself. */
const firstName = (within: string): string =>
  within.replace(/^(?<first>[^/]+)(?:\/.*)?$/s, '$<first>');

/** A path with its first name taken off: `conf/test.config` is `test.config` under `conf`. */
const pastFirstName = (within: string): string =>
  within.replace(/^[^/]+\/(?<rest>.*)$/s, '$<rest>');

export const fileTree = (
  entries: ReadonlyArray<TreeEntry>,
  open: Option<TreePath>,
  linkTo: (path: TreePath) => string,
): HTMLElement => {
  const isOpen = (path: TreePath): boolean =>
    foldOption(
      open,
      () => false,
      (opened) => opened === path,
    );
  /** `directory` is a directory's whole path with the slash that ends it. */
  const holdsOpen = (directory: string): boolean =>
    foldOption(
      open,
      () => false,
      (opened) => opened.startsWith(directory),
    );

  const directory = (name: string, path: string, inside: ReadonlyArray<Node>): HTMLElement => {
    const state: ReadonlyArray<readonly [string, string]> = holdsOpen(path) ? [['open', '']] : [];
    return el(
      'li',
      [],
      [el('details', state, [el('summary', [], [`${name}/`]), el('ul', [], inside)])],
    );
  };

  /** An entry with nothing listed under it. For a directory that means the listing shows it empty. */
  const leaf = (name: string, path: string, entry: TreeEntry): HTMLElement => {
    switch (entry.type) {
      case 'directory':
        return directory(name, path, []);
      case 'file': {
        const anchor = link(linkTo(entry.path), [name]);
        if (isOpen(entry.path)) anchor.setAttribute('aria-current', 'page');
        return el('li', [], [anchor]);
      }
      case 'symlink':
        return el('li', [], [`${name} (symlink)`]);
      case 'submodule':
        return el('li', [], [`${name} (submodule)`]);
    }
  };

  /**
   * The items of one directory, whose whole path with its closing slash is `above`. A name with
   * paths under it is a directory, and those paths are its own level. A name with none is whatever
   * its entry says it is.
   */
  const level = (under: ReadonlyArray<Under>, above: string): ReadonlyArray<Node> =>
    Array.from(Map.groupBy(under, (item) => firstName(item.within))).flatMap(([name, named]) => {
      const path = `${above}${name}/`;
      const inside = named
        .filter((item) => item.within !== name)
        .map((item) => ({ entry: item.entry, within: pastFirstName(item.within) }));
      return inside.length > 0
        ? [directory(name, path, level(inside, path))]
        : named.map((item) => leaf(name, path, item.entry));
    });

  return el(
    'ul',
    [['class', 'tree']],
    level(
      entries.map((entry) => ({ entry, within: entry.path })),
      '',
    ),
  );
};
