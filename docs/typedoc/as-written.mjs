// @ts-check
/**
 * A TypeDoc plugin that shows a signature's types the way the source writes them.
 *
 * TypeDoc takes the type of a parameter and of a return value from the compiler, and the compiler
 * does not keep the name of a type that is read off a schema. `type Account = z.infer<typeof Account>`
 * comes back as the whole shape, so a function the source declares as
 * `Promise<Result<Account, ApiError>>` was documented with both shapes written out in full, and so
 * was every other signature that mentions a shape of the API.
 *
 * Where the source wrote a type, the page should say that type. This plugin replaces what TypeDoc
 * made of the compiler's type with what it makes of the written annotation, which keeps each name
 * and links it to the page that shows its shape. A type nobody wrote, an inferred one, is left as
 * TypeDoc had it.
 */
import { Converter, makeRecursiveVisitor, TypeScript as ts } from 'typedoc';

/**
 * Converts a written type and puts it in place of the one a reflection holds. The type being
 * replaced may have registered reflections of its own, one for each object type written out inside
 * it, and those leave the project with it.
 *
 * @param {import('typedoc').Context} around The context whose scope is the reflection's parent.
 * @param {import('typedoc').SignatureReflection | import('typedoc').ParameterReflection} reflection
 * @param {import('typescript').TypeNode} written
 */
const showAsWritten = (around, reflection, written) => {
  reflection.type?.visit(
    makeRecursiveVisitor({
      reflection: (type) => around.project.removeReflection(type.declaration),
    }),
  );
  reflection.type = around.converter.convertType(around.withScope(reflection), written);
};

/**
 * Whether a written return type is one TypeDoc reads from the node already, or one that only means
 * something beside the signature it is on: `this`, and a type predicate such as `x is string`.
 *
 * @param {import('typescript').TypeNode} written
 */
const standsAlone = (written) =>
  written.kind !== ts.SyntaxKind.ThisType && !ts.isTypePredicateNode(written);

/** @param {import('typedoc').Application} app */
export const load = (app) => {
  app.converter.on(Converter.EVENT_CREATE_SIGNATURE, (context, signature, declaration) => {
    // A signature with no declaration in the source, or one written in a JSDoc comment, wrote no types.
    if (declaration === undefined || !ts.isFunctionLike(declaration)) return;

    if (declaration.type !== undefined && standsAlone(declaration.type)) {
      showAsWritten(context, signature, declaration.type);
    }

    // A parameter is matched to its declaration by name, so a `this` parameter, which the signature
    // leaves out, and a destructured one, which has no name to match, are both left as they were.
    const written = new Map(
      declaration.parameters.flatMap((parameter) =>
        ts.isIdentifier(parameter.name) && parameter.type !== undefined && standsAlone(parameter.type)
          ? [[parameter.name.text, parameter.type]]
          : [],
      ),
    );
    const inSignature = context.withScope(signature);
    for (const parameter of signature.parameters ?? []) {
      const type = written.get(parameter.name);
      if (type !== undefined) showAsWritten(inSignature, parameter, type);
    }
  });
};
