/**
 * What naming promises: a shape written out anywhere in the model reads as its name, the shape's
 * own writing stays where the name is declared, and nothing is named on a guess. The models here are
 * written by hand in the form TypeDoc writes them, cut down to what the three promises turn on.
 */
import { describe, expect, it } from 'vitest';
import { nameShapes } from './naming.js';

const TEXT = { type: 'intrinsic', name: 'string' };

/** A branded id, the way the model writes `string & $brand<"Sha">`. */
const brand = (name: string): unknown => ({
  type: 'intersection',
  types: [
    TEXT,
    {
      type: 'reference',
      name: '$brand',
      package: 'zod',
      target: { packageName: 'zod', qualifiedName: '$brand' },
      typeArguments: [{ type: 'literal', value: name }],
    },
  ],
});

/** A property of an object type. Every writing of one has an id and a source line of its own. */
const property = (id: number, name: string, type: unknown): unknown => ({
  id,
  name,
  variant: 'declaration',
  kind: 1024,
  flags: {},
  sources: [{ fileName: 'api.ts', line: id }],
  type,
});

const object = (id: number, properties: ReadonlyArray<unknown>): unknown => ({
  type: 'reflection',
  declaration: { id, name: '__type', variant: 'declaration', kind: 65536, flags: {}, children: properties },
});

/** `type <name> = <type>`, which is where a shape gets its name. */
const alias = (id: number, name: string, type: unknown): unknown => ({
  id,
  name,
  variant: 'declaration',
  kind: 2097152,
  flags: {},
  type,
});

/** A function `read(): Promise<returned>`. */
const reading = (returned: unknown): unknown => ({
  id: 6,
  name: 'read',
  variant: 'declaration',
  kind: 64,
  flags: {},
  signatures: [
    {
      id: 7,
      name: 'read',
      variant: 'signature',
      kind: 4096,
      flags: {},
      type: { type: 'reference', name: 'Promise', package: 'typescript', typeArguments: [returned] },
    },
  ],
});

/** How the model writes a name that has a page: by the id of its declaration. */
const named = (target: number, name: string): unknown => ({ type: 'reference', target, name });

const SOURCE = { packageName: '@zephyr/shared', packagePath: 'src/api.ts', qualifiedName: '' };

describe('naming the shapes in a model', () => {
  it('writes a shape as its name wherever it is written out, and leaves its own writing alone', () => {
    const model = {
      schemaVersion: '2.0',
      children: [
        alias(1, 'Sha', brand('Sha')),
        alias(2, 'Pinned', object(3, [property(4, 'sha', brand('Sha')), property(5, 'entry', TEXT)])),
        // The same shape again, with its fields in the other order and ids and source lines of its own.
        reading(object(8, [property(9, 'entry', TEXT), property(10, 'sha', brand('Sha'))])),
        // A name for plain text. A writing of `string` is no sign that this name was meant.
        alias(11, 'Entry', TEXT),
      ],
      symbolIdMap: {
        '1': SOURCE,
        '2': SOURCE,
        '3': SOURCE,
        '4': SOURCE,
        '5': SOURCE,
        '6': SOURCE,
        '7': SOURCE,
        '8': SOURCE,
        '9': SOURCE,
        '10': SOURCE,
        '11': SOURCE,
      },
    };

    expect(nameShapes(model)).toEqual({
      model: {
        schemaVersion: '2.0',
        children: [
          alias(1, 'Sha', brand('Sha')),
          // Its own writing stays, and the id inside it reads as `Sha`.
          alias(2, 'Pinned', object(3, [property(4, 'sha', named(1, 'Sha')), property(5, 'entry', TEXT)])),
          // The whole object is one name. Nothing inside it is left to name.
          reading(named(2, 'Pinned')),
          alias(11, 'Entry', TEXT),
        ],
        // The declarations of the writing that became a name, 8, 9 and 10, are gone from the index.
        symbolIdMap: {
          '1': SOURCE,
          '2': SOURCE,
          '3': SOURCE,
          '4': SOURCE,
          '5': SOURCE,
          '6': SOURCE,
          '7': SOURCE,
          '11': SOURCE,
        },
      },
      named: ['Sha', 'Pinned'],
      shared: [],
    });
  });

  it('leaves a shape written out when the code declares it under two names', () => {
    const model = {
      schemaVersion: '2.0',
      children: [
        alias(1, 'Account', object(2, [property(3, 'login', TEXT)])),
        alias(4, 'Person', object(5, [property(6, 'login', TEXT)])),
        alias(7, 'Session', object(8, [property(9, 'who', object(10, [property(11, 'login', TEXT)]))])),
      ],
      symbolIdMap: {},
    };

    // Nothing in the writing inside `Session` says which of the two names was meant.
    expect(nameShapes(model)).toEqual({
      model,
      named: ['Session'],
      shared: [['Account', 'Person']],
    });
  });
});
