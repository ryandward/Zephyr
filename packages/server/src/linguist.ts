/**
 * What a file is, by GitHub Linguist's rules. Linguist is what GitHub classifies every repo with: it
 * reads a file's name, its shebang line and its text, and names one language for it or none. Its
 * record for that language says which interpreters run it, if any. This module keeps no list of file
 * names or extensions of its own; it only joins Linguist's answer to the three questions an import
 * asks of it.
 */
import {
  fail,
  ok,
  orFail,
  type FileKind,
  type Importable,
  type Result,
  type TreePath,
} from '@zephyr/shared';
import linguist from 'linguist-js';
import * as languages from 'linguist-languages';
import { z } from 'zod';

const NOT_NAMED = { linguist: 'no_name' } as const;
const NOT_RUNNABLE = { linguist: 'not_runnable' } as const;

/**
 * Linguist's record for each language it knows: its name, the editor mode it highlights with, and the
 * interpreters that run it.
 */
const RECORDS: ReadonlyArray<languages.Language> = Object.values(languages);

/**
 * The languages a registry gives a class of their own, keyed by Linguist's name for each. The four
 * workflow languages carry the descriptor type the GA4GH Tool Registry Service files them under, and
 * a notebook is the class Dockstore registers notebooks as. This table is the one join between
 * Linguist and the registries, and its keys are Linguist's own closed set of names, so a name
 * Linguist does not have cannot be written into it.
 */
const REGISTERED: ReadonlyMap<languages.LanguageName, Importable> = new Map<
  languages.LanguageName,
  Importable
>([
  ['Common Workflow Language', { as: 'workflow', descriptorType: 'CWL' }],
  ['WDL', { as: 'workflow', descriptorType: 'WDL' }],
  ['Nextflow', { as: 'workflow', descriptorType: 'NFL' }],
  ['Snakemake', { as: 'workflow', descriptorType: 'SMK' }],
  ['Jupyter Notebook', { as: 'notebook' }],
]);

/**
 * The editor mode for a language the detector names and the records do not hold. The two packages
 * are separate copies of Linguist's data, so one can know a language the other has yet to learn.
 */
const PLAIN = 'text';

/** Linguist was given one file, so it answers with one name, with null for a file it cannot name, or with nothing for a file it will not count. */
const Named = z.union([
  z.tuple([z.string()]).transform(([name]): Result<string, typeof NOT_NAMED> => ok(name)),
  z.tuple([z.null()]).transform((): Result<string, typeof NOT_NAMED> => fail(NOT_NAMED)),
  z.tuple([]).transform((): Result<string, typeof NOT_NAMED> => fail(NOT_NAMED)),
]);

/**
 * Vendored paths are kept, because a person who clicks a file wants to know what that file is
 * wherever it sits. Child languages are kept apart from their parents, so a Snakefile is Snakemake
 * and not Python. Nothing is fetched: the rules come from the copy the package ships.
 */
const nameOf = async (path: TreePath, text: string): Promise<Result<string, typeof NOT_NAMED>> => {
  const analysis = await linguist([path], {
    fileContent: [text],
    offline: true,
    keepVendored: true,
    childLanguages: true,
  });
  return Named.parse(Object.values(analysis.files.results));
};

/**
 * What a language can be imported as. A language a registry has a class for is that class. Any other
 * language is a script exactly when Linguist lists an interpreter for it, which is Linguist's own
 * record of the language being run straight from its source.
 */
const importableAs = (record: languages.Language): Result<Importable, typeof NOT_RUNNABLE> => {
  const registered = orFail(REGISTERED.get(record.name), NOT_RUNNABLE);
  if (registered.ok) return registered;
  const interpreters = orFail(record.interpreters, NOT_RUNNABLE);
  return interpreters.ok && interpreters.value.length > 0
    ? ok({ as: 'script' })
    : fail(NOT_RUNNABLE);
};

export const kindOf = async (path: TreePath, text: string): Promise<FileKind> => {
  const named = await nameOf(path, text);
  if (!named.ok) return { use: 'unrecognized' };
  // The detector's answer is a string until it is matched to a record, which is where it becomes one of Linguist's names.
  const record = orFail(
    RECORDS.find((language) => language.name === named.value),
    NOT_NAMED,
  );
  if (!record.ok) return { use: 'read', language: { name: named.value, highlight: PLAIN } };
  const language = { name: record.value.name, highlight: record.value.aceMode };
  const importable = importableAs(record.value);
  return importable.ok
    ? { use: 'import', language, importable: importable.value }
    : { use: 'read', language };
};
