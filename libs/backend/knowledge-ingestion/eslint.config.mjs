import baseConfig from '../../../eslint.config.mjs';

/**
 * The workspace config, plus one ignore: the synthetic corpus under
 * `src/lib/__fixtures__/synthetic/corpus/` is test DATA, not source. It holds
 * deliberately damaged Markdown and HTML and a small fake repository whose
 * TypeScript files are meant to look like ingestible content, including
 * patterns a linter would rightly reject. The compiler ignores the same tree
 * (see `tsconfig.json`). Everything else in this library is linted normally.
 */
export default [
  ...baseConfig,
  { ignores: ['src/lib/__fixtures__/synthetic/corpus/**'] },
];
