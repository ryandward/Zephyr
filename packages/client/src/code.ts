/**
 * The read-only code pane: one file's text with syntax highlighting, or the reason there is no text
 * to show. What the file is comes with it from the service, which asked GitHub Linguist; this module
 * holds no table of names or extensions.
 */
import { orFail, type FileKind, type FileView } from '@zephyr/shared';
import hljs from 'highlight.js/lib/common';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import groovy from 'highlight.js/lib/languages/groovy';
import { el, group } from './dom.js';

hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('groovy', groovy);

/** Highlighting a very long file freezes the tab, so past this many characters the text is shown plain. */
const HIGHLIGHT_LIMIT = 200_000;

const PLAIN = 'plaintext';
const NO_GRAMMAR = { grammar: 'none' } as const;

/** A text file as the pane shows it: the one body that has content, and so the one that has a kind. */
export type OpenText = Extract<FileView, { body: 'text' }>;

/**
 * The highlight.js grammar for a file. Linguist records an editor mode for each language, and
 * highlight.js answers to most of those names; where it does not, it usually answers to the
 * language's own name. A language it knows by neither is shown plain.
 */
const grammarOf = (kind: FileKind): string => {
  switch (kind.use) {
    case 'unrecognized':
      return PLAIN;
    case 'import':
    case 'read': {
      const grammar = orFail(
        [kind.language.highlight, kind.language.name.toLowerCase()].find(
          (name) => orFail(hljs.getLanguage(name), NO_GRAMMAR).ok,
        ),
        NO_GRAMMAR,
      );
      return grammar.ok ? grammar.value : PLAIN;
    }
  }
};

/** What the file is, in the words Linguist uses for it. A file Linguist cannot name is described by its size alone. */
const described = (file: OpenText): string => {
  switch (file.kind.use) {
    case 'import':
    case 'read':
      return `${file.kind.language.name}, ${file.size} bytes, read-only`;
    case 'unrecognized':
      return `${file.size} bytes, read-only`;
  }
};

/**
 * Shows one file. `actions` is what the screen lets a person do with a text file; it sits between
 * the file's description and its text, so an action is always read as being about this file.
 */
export const codePane = (file: FileView, actions: (file: OpenText) => ReadonlyArray<Node>): Node => {
  switch (file.body) {
    case 'text': {
      const grammar = file.text.length > HIGHLIGHT_LIMIT ? PLAIN : grammarOf(file.kind);
      const code = el('code', [['class', `language-${grammar}`]], [file.text]);
      hljs.highlightElement(code);
      return group([
        el('h3', [], [file.path]),
        el('p', [], [described(file)]),
        group(actions(file)),
        el('pre', [], [code]),
      ]);
    }
    case 'binary':
      return group([
        el('h3', [], [file.path]),
        el('p', [], [`A binary file of ${file.size} bytes. There is no text to show.`]),
      ]);
    case 'too_large':
      return group([
        el('h3', [], [file.path]),
        el(
          'p',
          [],
          [`${file.size} bytes, which is more than the 1 MB GitHub serves as file contents.`],
        ),
      ]);
  }
};
