/**
 * How a shape is spelled. Two writings of a type are the same shape exactly when they are spelled
 * the same, so a spelling is what a shape is recognised by. It is never shown to anyone: parts
 * whose order means nothing, the members of a union and the properties of an object, are sorted,
 * and every union and intersection is wrapped so it reads one way wherever it sits.
 *
 * @module
 */
import type { Members, Type } from './model.js';

const members = (declaration: Members): string => {
  const properties = declaration.children
    .map((property) => {
      const readonly = property.flags.isReadonly ? 'readonly ' : '';
      const optional = property.flags.isOptional ? '?' : '';
      return `${readonly}${property.name}${optional}: ${spell(property.type)}`;
    })
    .toSorted();
  const calls = declaration.signatures.map((signature) => {
    const parameters = signature.parameters.map((parameter) => {
      const rest = parameter.flags.isRest ? '...' : '';
      const optional = parameter.flags.isOptional ? '?' : '';
      return `${rest}${spell(parameter.type)}${optional}`;
    });
    return `(${parameters.join(', ')}) => ${spell(signature.type)}`;
  });
  return `{ ${properties.concat(calls).join('; ')} }`;
};

export const spell = (type: Type): string => {
  switch (type.type) {
    case 'intrinsic':
      return type.name;
    case 'literal':
      return type.value;
    case 'reference': {
      const name = `${type.package}:${type.name}`;
      return type.typeArguments.length === 0
        ? name
        : `${name}<${type.typeArguments.map(spell).join(', ')}>`;
    }
    case 'union':
      return `(${type.types.map(spell).toSorted().join(' | ')})`;
    case 'intersection':
      return `(${type.types.map(spell).toSorted().join(' & ')})`;
    case 'array':
      return `${spell(type.elementType)}[]`;
    case 'typeOperator':
      return `${type.operator} ${spell(type.target)}`;
    case 'tuple':
      return `[${type.elements.map(spell).join(', ')}]`;
    case 'namedTupleMember':
      return `${type.name}: ${spell(type.element)}`;
    case 'reflection':
      return members(type.declaration);
  }
};

/**
 * Whether a type has a structure of its own to recognise: an object, a union or an intersection. A
 * name for anything simpler, a plain `string` or a single literal, says more than its structure
 * does, and a writing of `string` is no sign that the name was meant.
 */
export const isShape = (type: Type): boolean => {
  switch (type.type) {
    case 'reflection':
    case 'union':
    case 'intersection':
      return true;
    case 'intrinsic':
    case 'literal':
    case 'reference':
    case 'array':
    case 'typeOperator':
    case 'tuple':
    case 'namedTupleMember':
      return false;
  }
};
