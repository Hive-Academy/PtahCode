/** Refuses a frontmatter language that Ptah does not support. */
const unsupportedEngine = {
  parse: (): never => {
    throw new Error('Unsupported frontmatter language. Use YAML.');
  },
};

/**
 * The options for EVERY `gray-matter` call. Ptah frontmatter is YAML.
 *
 * `language` is only a default: the name after the opening `---` wins, so the
 * other built-in engines must be replaced here. A header in another language
 * then fails like malformed YAML does. A JSON header still parses as data.
 *
 * Any options object also opts out of the module-global cache of `gray-matter`,
 * which keeps a half-parsed entry after a parse error.
 */
export const YAML_FRONTMATTER_OPTIONS = {
  language: 'yaml',
  engines: { js: unsupportedEngine, javascript: unsupportedEngine },
};
