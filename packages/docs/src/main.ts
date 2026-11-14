/**
 * The shell. It reads the model TypeDoc wrote, names the shapes in it, and writes the model back
 * for TypeDoc to draw the site from. `npm run docs` runs it between TypeDoc's two passes.
 *
 * @module
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { fail, fold, ok, type Result } from '@zephyr/shared';
import { z } from 'zod';
import { Model } from './model.js';
import { nameShapes, type Naming } from './naming.js';

/** Where the model is read from, and where the model with its shapes named is written. */
const Paths = z.object({ read: z.string(), named: z.string() });
type Paths = z.infer<typeof Paths>;

/**
 * The ways this ends with nothing written. The command line named no two files, or the file it
 * named is a model in a version this package was not written against.
 */
type Refusal =
  | { readonly refused: 'arguments' }
  | { readonly refused: 'model'; readonly path: string };

const name = (paths: Paths): Result<Naming, Refusal> => {
  const model: unknown = JSON.parse(readFileSync(paths.read, 'utf8'));
  if (!Model.safeParse(model).success) return fail({ refused: 'model', path: paths.read });
  const naming = nameShapes(model);
  writeFileSync(paths.named, JSON.stringify(naming.model));
  return ok(naming);
};

const report = (naming: Naming): number => {
  console.log(`named ${naming.named.length} shapes: ${naming.named.toSorted().join(', ')}`);
  naming.shared.forEach((names) => {
    console.warn(
      `${names.join(' and ')} are one shape under ${names.length} names, so it stays written out`,
    );
  });
  return 0;
};

const refuse = (refusal: Refusal): number => {
  switch (refusal.refused) {
    case 'arguments':
      console.error('usage: node main.js --read <model.json> --named <model.json>');
      return 2;
    case 'model':
      console.error(
        `${refusal.path} is not a TypeDoc model of version 2.0, which is the one this reads`,
      );
      return 1;
  }
};

const paths = Paths.safeParse(
  parseArgs({ options: { read: { type: 'string' }, named: { type: 'string' } } }).values,
);
const outcome: Result<Naming, Refusal> = paths.success
  ? name(paths.data)
  : fail({ refused: 'arguments' });

// The process ends with the status of whichever of the two happened.
process.exit(fold(outcome, refuse, report));
