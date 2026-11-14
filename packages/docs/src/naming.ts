/**
 * Gives every shape in TypeDoc's model the name the code declares it under.
 *
 * TypeDoc takes types from the compiler, and the compiler does not keep the name of a type that is
 * read off a schema: `type Account = z.infer<typeof Account>` comes back as the whole shape, there
 * and wherever a function or another shape mentions it. So the model spells the same shape out
 * again and again, and a function declared as `Promise<Result<Account, ApiError>>` is documented
 * with both written in full.
 *
 * The model also holds each name beside its shape, once, where the name is declared. This module
 * reads those, and then walks the model. Wherever a type is written out and is spelled exactly
 * like a shape that has a name, the writing is replaced by the name, which TypeDoc draws as a link
 * to the page that shows the shape. The one writing left as it is is the shape's own, under its
 * own name.
 *
 * @module
 */
import { foldOption, none, some, type Option } from '@zephyr/shared';
import { z } from 'zod';
import { Alias, Type } from './model.js';
import { isShape, spell } from './spelling.js';

/** A value in the model is a list, a record of named values, or a leaf: text, a number, a flag or a null. */
const Node = z.union([
  z.array(z.unknown()).transform((items) => ({ node: 'list' as const, items })),
  z.record(z.string(), z.unknown()).transform((fields) => ({ node: 'record' as const, fields })),
  z.unknown().transform((leaf) => ({ node: 'leaf' as const, leaf })),
]);

export type Naming = {
  /** The model, with every shape that has exactly one name written as that name. */
  readonly model: unknown;
  /** The names that shapes are now written as. */
  readonly named: ReadonlyArray<string>;
  /**
   * The shapes the code declares under more than one name, each as its names. Nothing in a writing
   * of such a shape says which name was meant, so every writing of it stays as it was.
   */
  readonly shared: ReadonlyArray<ReadonlyArray<string>>;
};

/** Every type alias the model declares, wherever it sits. */
const aliasesIn = (value: unknown): ReadonlyArray<Alias> => {
  const node = Node.parse(value);
  switch (node.node) {
    case 'list':
      return node.items.flatMap(aliasesIn);
    case 'record': {
      const below = Object.values(node.fields).flatMap(aliasesIn);
      const here = Alias.safeParse(node.fields);
      return here.success ? [here.data].concat(below) : below;
    }
    case 'leaf':
      return [];
  }
};

/** A declaration, as far as the model's index goes: anything with an id. */
const Declared = z.object({ id: z.number() });

/** The id of every declaration a value holds, spelled the way the index spells its keys. */
const idsIn = (value: unknown): ReadonlyArray<string> => {
  const node = Node.parse(value);
  switch (node.node) {
    case 'list':
      return node.items.flatMap(idsIn);
    case 'record': {
      const below = Object.values(node.fields).flatMap(idsIn);
      const here = Declared.safeParse(node.fields);
      return here.success ? [String(here.data.id)].concat(below) : below;
    }
    case 'leaf':
      return [];
  }
};

/** The model's index: for each declaration's id, where in the code the declaration came from. */
const Index = z.record(z.string(), z.unknown());

/**
 * The model with its index cut down to the declarations the model still holds. The declarations
 * inside a writing that a name replaced are gone with it, and TypeDoc refuses an index entry for a
 * declaration it cannot find.
 */
const indexedAsHeld = (model: unknown): unknown => {
  const node = Node.parse(model);
  switch (node.node) {
    case 'list':
    case 'leaf':
      return model;
    case 'record': {
      const held = new Set(idsIn(model));
      return Object.fromEntries(
        Object.entries(node.fields).map(([key, field]): readonly [string, unknown] => {
          const index = Index.safeParse(field);
          return key === 'symbolIdMap' && index.success
            ? [
                key,
                Object.fromEntries(
                  Object.entries(index.data).flatMap(
                    ([id, source]): ReadonlyArray<readonly [string, unknown]> =>
                      held.has(id) ? [[id, source]] : [],
                  ),
                ),
              ]
            : [key, field];
        }),
      );
    }
  }
};

export const nameShapes = (model: unknown): Naming => {
  const declared = Array.from(
    Map.groupBy(
      aliasesIn(model).filter((alias) => isShape(alias.type)),
      (alias) => spell(alias.type),
    ).values(),
  );
  const named = declared.filter((names) => names.length === 1).flat();
  const byShape = new Map(
    named.map((alias): readonly [string, Alias] => [spell(alias.type), alias]),
  );

  /** The name a type goes by. It has none when no shape with exactly one name is spelled like it. */
  const nameOf = (type: Type): Option<Alias> => {
    const alias = byShape.get(spell(type));
    return alias === undefined ? none : some(alias);
  };

  /**
   * A value of the model with the shapes in it named. `own` is the id of the alias whose declared
   * shape this value is, for the one value under each alias that is one: that writing stays, and
   * the shapes inside it are named like any others. A value that is no type this package can spell
   * is not a writing of a shape, and it is only gone through.
   */
  const within = (value: unknown, own: Option<number>): unknown => {
    const type = Type.safeParse(value);
    if (!type.success) return inside(value);
    return foldOption(
      nameOf(type.data),
      () => inside(value),
      (alias) =>
        foldOption(
          own,
          () => false,
          (id) => id === alias.id,
        )
          ? inside(value)
          : { type: 'reference', target: alias.id, name: alias.name },
    );
  };

  /** A value of the model that is not itself replaced, with every value it holds gone through. */
  const inside = (value: unknown): unknown => {
    const node = Node.parse(value);
    switch (node.node) {
      case 'list':
        return node.items.map((item) => within(item, none));
      case 'record': {
        const declaration = Alias.safeParse(node.fields);
        const own: Option<number> = declaration.success ? some(declaration.data.id) : none;
        return Object.fromEntries(
          Object.entries(node.fields).map(([key, field]): readonly [string, unknown] => [
            key,
            within(field, key === 'type' ? own : none),
          ]),
        );
      }
      case 'leaf':
        return node.leaf;
    }
  };

  return {
    model: indexedAsHeld(within(model, none)),
    named: named.map((alias) => alias.name),
    shared: declared
      .filter((names) => names.length > 1)
      .map((names) => names.map((alias) => alias.name)),
  };
};
