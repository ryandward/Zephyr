/**
 * The GUI builds plain DOM nodes with no framework. Text always goes in as a text node, so nothing
 * read from a repo is ever parsed as HTML.
 *
 * @module
 */
export type Attributes = ReadonlyArray<readonly [name: string, value: string]>;
export type Children = ReadonlyArray<Node | string>;

export const el = (tag: string, attributes: Attributes, children: Children): HTMLElement => {
  const element = document.createElement(tag);
  attributes.forEach(([name, value]) => element.setAttribute(name, value));
  children.forEach((child) => element.append(child));
  return element;
};

export const link = (to: string, children: Children): HTMLElement => el('a', [['href', to]], children);

/** Several nodes handed around as one, for a view that renders siblings. */
export const group = (children: Children): DocumentFragment => {
  const fragment = document.createDocumentFragment();
  children.forEach((child) => fragment.append(child));
  return fragment;
};
