/** The read-only code pane: one file's text with syntax highlighting, or the reason there is no text to show. */
import type { FileView } from '@zephyr/shared';
import hljs from 'highlight.js/lib/common';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import groovy from 'highlight.js/lib/languages/groovy';
import { el, group } from './dom.js';
import { languageOf } from './language.js';

hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('groovy', groovy);

/** Highlighting a very long file freezes the tab, so past this many characters the text is shown plain. */
const HIGHLIGHT_LIMIT = 200_000;

export const codePane = (file: FileView): Node => {
  switch (file.body) {
    case 'text': {
      const language = file.text.length > HIGHLIGHT_LIMIT ? 'plaintext' : languageOf(file.path);
      const code = el('code', [['class', `language-${language}`]], [file.text]);
      hljs.highlightElement(code);
      return group([
        el('h3', [], [file.path]),
        el('p', [], [`${file.size} bytes, read-only, highlighted as ${language}`]),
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
