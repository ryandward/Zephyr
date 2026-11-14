/**
 * The parts of TypeDoc's model this package reads. TypeDoc writes everything it found in the code
 * to one JSON file: every module, every declaration, and every type as a tree of nodes. Each schema
 * here names only the fields that decide how a shape is spelled, so an id, a comment or a source
 * line never makes two writings of one shape look different.
 *
 * @module
 */
import { z } from 'zod';

/** TypeDoc's number for a type alias, which is the `kind` of a declaration such as `type Sha = ...`. */
const TYPE_ALIAS = 2097152;

/** The model's own version. These schemas were written against this one and read no other. */
export const Model = z.object({ schemaVersion: z.literal('2.0') });

/**
 * The value of a literal type, read as the way a type writes it: `"tag"` with its quotes, `42`,
 * `true`, `null`, and `42n` for a number too big for JSON, which TypeDoc writes in two parts. That
 * writing is all a spelling needs, and it keeps the text `"1"` apart from the number `1`.
 */
const Literal = z.union([
  z.string().transform((text) => JSON.stringify(text)),
  z.number().transform((count) => String(count)),
  z.boolean().transform((flag) => String(flag)),
  z.null().transform(() => 'null'),
  z
    .object({ value: z.string(), negative: z.boolean() })
    .transform((big) => `${big.negative ? '-' : ''}${big.value}n`),
]);

/**
 * One node of a type. TypeDoc has more kinds of node than these. A type holding any other kind does
 * not fit, so it is never taken for a shape this package knows the spelling of.
 */
export type Type =
  | { readonly type: 'intrinsic'; readonly name: string }
  | { readonly type: 'literal'; readonly value: string }
  | {
      readonly type: 'reference';
      readonly name: string;
      /** The package the name comes from, which is empty where TypeDoc recorded none. */
      readonly package: string;
      readonly typeArguments: ReadonlyArray<Type>;
    }
  | { readonly type: 'union'; readonly types: ReadonlyArray<Type> }
  | { readonly type: 'intersection'; readonly types: ReadonlyArray<Type> }
  | { readonly type: 'array'; readonly elementType: Type }
  | { readonly type: 'typeOperator'; readonly operator: string; readonly target: Type }
  | { readonly type: 'tuple'; readonly elements: ReadonlyArray<Type> }
  | { readonly type: 'namedTupleMember'; readonly name: string; readonly element: Type }
  | { readonly type: 'reflection'; readonly declaration: Members };

/** What TypeDoc marks on a property or a parameter. A flag it leaves off is one that is not set. */
export type Flags = {
  readonly isOptional: boolean;
  readonly isReadonly: boolean;
  readonly isRest: boolean;
};

/** What an object type or a function type is made of: its properties, and the ways it is called. */
export type Members = {
  readonly children: ReadonlyArray<{
    readonly name: string;
    readonly flags: Flags;
    readonly type: Type;
  }>;
  readonly signatures: ReadonlyArray<{
    readonly parameters: ReadonlyArray<{ readonly flags: Flags; readonly type: Type }>;
    readonly type: Type;
  }>;
};

export const Flags = z.object({
  isOptional: z.boolean().default(false),
  isReadonly: z.boolean().default(false),
  isRest: z.boolean().default(false),
});

/** A list this package has no spelling for. A type that has anything in it does not fit. */
const Nothing = z.array(z.unknown()).max(0).default([]);

export const Type: z.ZodType<Type> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({ type: z.literal('intrinsic'), name: z.string() }),
    z.object({ type: z.literal('literal'), value: Literal }),
    z.object({
      type: z.literal('reference'),
      name: z.string(),
      package: z.string().default(''),
      typeArguments: z.array(Type).default([]),
    }),
    z.object({ type: z.literal('union'), types: z.array(Type) }),
    z.object({ type: z.literal('intersection'), types: z.array(Type) }),
    z.object({ type: z.literal('array'), elementType: Type }),
    z.object({ type: z.literal('typeOperator'), operator: z.string(), target: Type }),
    z.object({ type: z.literal('tuple'), elements: z.array(Type).default([]) }),
    z.object({ type: z.literal('namedTupleMember'), name: z.string(), element: Type }),
    z.object({ type: z.literal('reflection'), declaration: Members }),
  ]),
);

const Members: z.ZodType<Members> = z.object({
  children: z.array(z.object({ name: z.string(), flags: Flags, type: Type })).default([]),
  signatures: z
    .array(
      z.object({
        parameters: z.array(z.object({ flags: Flags, type: Type })).default([]),
        type: Type,
        typeParameters: Nothing,
      }),
    )
    .default([]),
  indexSignatures: Nothing,
});

/** A declaration that gives a type a name, with the type it names. */
export const Alias = z.object({
  variant: z.literal('declaration'),
  kind: z.literal(TYPE_ALIAS),
  id: z.number(),
  name: z.string(),
  type: Type,
});
export type Alias = z.infer<typeof Alias>;
