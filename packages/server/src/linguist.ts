/**
 * What a file is, by GitHub Linguist's rules. Linguist is what GitHub classifies every repo with: it
 * reads a file's name, its shebang line and its text, and names one language for it or none. Its
 * record for that language says which interpreters run it, if any. This module keeps no list of file
 * names or extensions of its own; it only joins Linguist's answer to the three questions an import
 * asks of it.
 *
 * @module
 */
import type { FileKind, Importable, Language, TreePath } from '@zephyr/shared';
import linguist from 'linguist-js';
import * as languages from 'linguist-languages';
import { z } from 'zod';

/** What a file with a language is: one of the two kinds that carry a language. */
type Classified = Extract<FileKind, { use: 'import' | 'read' }>;

/**
 * Linguist's record for each language it knows: its name, the editor mode it highlights with, and the
 * interpreters that run it.
 */
const RECORDS: ReadonlyArray<languages.Language> = Object.values(languages);

/**
 * The languages a registry gives a class of their own, each as Linguist's own record of it. The four
 * workflow languages carry the descriptor type the GA4GH Tool Registry Service files them under, and
 * a notebook is the class Dockstore registers notebooks as. This table is the one join between
 * Linguist and the registries, and it holds the records themselves, so a language Linguist does not
 * have cannot be written into it.
 */
const REGISTERED: ReadonlyArray<{
  readonly language: languages.Language;
  readonly importable: Importable;
}> = [
  {
    language: languages['Common Workflow Language'],
    importable: { as: 'workflow', descriptorType: 'CWL' },
  },
  { language: languages.WDL, importable: { as: 'workflow', descriptorType: 'WDL' } },
  { language: languages.Nextflow, importable: { as: 'workflow', descriptorType: 'NFL' } },
  { language: languages.Snakemake, importable: { as: 'workflow', descriptorType: 'SMK' } },
  { language: languages['Jupyter Notebook'], importable: { as: 'notebook' } },
];

/** The editor mode shown for a language the detector names and the records do not hold. */
const PLAIN = 'text';

const shown = (language: languages.Language): Language => ({
  name: language.name,
  highlight: language.aceMode,
});

/**
 * Whether a language is run straight from its source. Linguist lists the programs that run a
 * language, and it lists none for a language nothing runs directly.
 */
const Run = z.union([
  z
    .object({ interpreters: z.array(z.string()).min(1) })
    .transform(() => 'by_an_interpreter' as const),
  z.object({}).transform(() => 'by_nothing' as const),
]);

type Entry = readonly [name: string, kind: Classified];

/** A language a registry has a class for is imported as that class. */
const registered: ReadonlyArray<Entry> = REGISTERED.map(
  ({ language, importable }): Entry => [
    language.name,
    { use: 'import', language: shown(language), importable },
  ],
);

/**
 * Any other language is a script exactly when Linguist lists an interpreter for it, which is
 * Linguist's own record of the language being run straight from its source. One with no interpreter
 * is only there to be read.
 */
const unregistered: ReadonlyArray<Entry> = RECORDS.filter(
  (language) => !REGISTERED.some((entry) => entry.language === language),
).map((language): Entry => {
  switch (Run.parse(language)) {
    case 'by_an_interpreter':
      return [
        language.name,
        { use: 'import', language: shown(language), importable: { as: 'script' } },
      ];
    case 'by_nothing':
      return [language.name, { use: 'read', language: shown(language) }];
  }
});

/**
 * What a file in each of Linguist's languages is, under the language's name. It is worked out once,
 * here, from the records and the registry table, so classifying a file asks nothing of either again.
 */
const KINDS: ReadonlyMap<string, Classified> = new Map(unregistered.concat(registered));

/**
 * What the detector made of one file. The detector and the records are separate copies of Linguist's
 * data, so the detector can name a language the records have yet to learn: `unlisted` is that case,
 * and all that is known of such a language is its name.
 */
type Detected =
  | { readonly detected: 'language'; readonly kind: Classified }
  | { readonly detected: 'unlisted'; readonly name: string }
  | { readonly detected: 'nothing' };

const NOTHING: Detected = { detected: 'nothing' };

/** The detector's answer is a string until it is matched to a record's name here, which is where it becomes one of Linguist's languages. */
const named = (name: string): Detected => {
  const kind = KINDS.get(name);
  return kind === undefined ? { detected: 'unlisted', name } : { detected: 'language', kind };
};

/** Linguist was given one file, so it answers with one name, with null for a file it cannot name, or with nothing for a file it will not count. */
const Detection = z.union([
  z.tuple([z.string()]).transform(([name]): Detected => named(name)),
  z.tuple([z.null()]).transform((): Detected => NOTHING),
  z.tuple([]).transform((): Detected => NOTHING),
]);

/**
 * Vendored paths are kept, because a person who clicks a file wants to know what that file is
 * wherever it sits. Child languages are kept apart from their parents, so a Snakefile is Snakemake
 * and not Python. Nothing is fetched: the rules come from the copy the package ships.
 */
const detect = async (path: TreePath, text: string): Promise<Detected> => {
  const analysis = await linguist([path], {
    fileContent: [text],
    offline: true,
    keepVendored: true,
    childLanguages: true,
  });
  return Detection.parse(Object.values(analysis.files.results));
};

export const kindOf = async (path: TreePath, text: string): Promise<FileKind> => {
  const detected = await detect(path, text);
  switch (detected.detected) {
    case 'language':
      return detected.kind;
    // Nothing says what runs a language the records do not hold, so it is shown and is not imported.
    case 'unlisted':
      return { use: 'read', language: { name: detected.name, highlight: PLAIN } };
    case 'nothing':
      return { use: 'unrecognized' };
  }
};
