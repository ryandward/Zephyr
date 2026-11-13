/**
 * Which highlight.js grammar a path gets. highlight.js has no Nextflow grammar, and Nextflow scripts
 * and configs are Groovy, so they are highlighted as Groovy. A name nothing here recognizes is shown
 * as plain text.
 */
const byExtension = (extension: string): string => {
  switch (extension) {
    case 'nf':
    case 'groovy':
    case 'gradle':
    case 'config':
      return 'groovy';
    case 'py':
      return 'python';
    case 'r':
      return 'r';
    case 'sh':
    case 'bash':
      return 'bash';
    case 'json':
    case 'snap':
      return 'json';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'md':
      return 'markdown';
    case 'js':
    case 'mjs':
      return 'javascript';
    case 'ts':
      return 'typescript';
    case 'pl':
    case 'pm':
      return 'perl';
    case 'toml':
    case 'ini':
    case 'cfg':
      return 'ini';
    case 'xml':
    case 'html':
    case 'svg':
      return 'xml';
    case 'css':
      return 'css';
    case 'sql':
      return 'sql';
    case 'java':
      return 'java';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'c':
    case 'h':
      return 'c';
    case 'cpp':
    case 'hpp':
      return 'cpp';
    case 'lua':
      return 'lua';
    case 'diff':
    case 'patch':
      return 'diff';
    default:
      return 'plaintext';
  }
};

export const languageOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (name === 'Dockerfile') return 'dockerfile';
  if (name === 'Makefile') return 'makefile';
  // nf-test specs are a Groovy DSL named like `main.nf.test`.
  if (name.endsWith('.nf.test')) return 'groovy';
  return byExtension(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
};
