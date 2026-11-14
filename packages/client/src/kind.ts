/**
 * What a person calls the thing a file can be saved as. The language is GitHub Linguist's name for it
 * and the noun is the class it is saved under: "Nextflow workflow", "Python script".
 *
 * @module
 */
import type { FileKind, Importable, PipelineVersion } from '@zephyr/shared';

const named = (language: string, importable: Importable): string => {
  switch (importable.as) {
    case 'workflow':
      return `${language} workflow`;
    case 'script':
      return `${language} script`;
    // Linguist's name for a notebook, "Jupyter Notebook", already says what it is.
    case 'notebook':
      return language;
  }
};

export const importName = (kind: Extract<FileKind, { use: 'import' }>): string =>
  named(kind.language.name, kind.importable);

export const savedName = (version: PipelineVersion): string =>
  named(version.language, version.importedAs);
