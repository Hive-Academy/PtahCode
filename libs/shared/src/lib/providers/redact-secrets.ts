/**
 * redactSecrets — removes credential-shaped substrings from free text before
 * it leaves the backend in a UI event (the `tool-failure` snippet).
 *
 * Pure and best-effort: it over-redacts rather than under-redacts, and the
 * unredacted text stays in the backend log only.
 */

export const REDACTED = '[REDACTED]';

/** Matches each letter in either case, so the rules run without the `i` flag. */
const anyCase = (name: string): string =>
  name.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

const KEY_NAMES = [
  'api[_-]?key',
  'x-api-key',
  'access[_-]?token',
  'refresh[_-]?token',
  'auth[_-]?token',
  'session[_-]?token',
  'id[_-]?token',
  'token',
  'client[_-]?secret',
  'secret[_-]?access[_-]?key',
  'secret',
  'password',
  'passwd',
  'pwd',
  'private[_-]?key',
]
  .map(anyCase)
  .join('|');

/**
 * A credential name inside a longer identifier: `GITHUB_TOKEN`,
 * `OPENAI_API_KEY`, `client_secret_value`, `dbPassword`, `DBPassword`. The name
 * starts at a non-alphanumeric character, at a camelCase boundary (a
 * lower-case letter or digit, then an upper-case letter) or after an
 * upper-case abbreviation (an upper-case letter, then a capitalized word). Extra segments after it are allowed
 * only when `_` or `-` separates them, so `author`, `tokens`, `tokenizer`,
 * `passwordField` and `secretary` stay ordinary words. The look-around keeps
 * the match linear, and the suffix is bounded.
 */
const KEY_PATTERN = `(?:(?<![A-Za-z0-9])|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]))(?:${KEY_NAMES})(?:[_-][A-Za-z0-9_-]{0,64})?(?![A-Za-z0-9])`;

/**
 * An optional type annotation before the assignment sign:
 * `password: string = 'x'`. It counts only when `=` follows it (after a space,
 * or directly before a quote), so `password: abc==` keeps its value shape.
 * Every repetition is bounded.
 */
const TYPE_NAME = '[A-Za-z_][A-Za-z0-9_.<>\\[\\]]{0,32}';
const TYPE_UNION = `${TYPE_NAME}(?:\\s?\\|\\s?${TYPE_NAME}){0,3}`;
const TYPE_ANNOTATION = `(?:\\s{0,8}:\\s{0,8}${TYPE_UNION}(?=\\s+=|=["']))?`;

/** The assignment sign: `:`, `=` or `:=`. */
const ASSIGN = '\\s*(?::=|:(?!=)|=(?!=))\\s*';

/** The key, its optional quote and type annotation, and the sign. */
const KEY_PREFIX = `${KEY_PATTERN}["']?${TYPE_ANNOTATION}${ASSIGN}`;

/** Ordered: the structural rules run before the token-shape rules. */
const RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly replace: string;
}> = [
  // Credentials in a URL authority: `https://user:pass@host`, `https://token@host`.
  // The scheme length is bounded so a long word cannot backtrack quadratically.
  {
    pattern: /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#@]+@/gi,
    replace: `$1${REDACTED}@`,
  },
  // `Authorization: Bearer abc`, `proxy-authorization=Basic abc`.
  {
    pattern:
      /(\b(?:proxy-)?authorization\b["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token|digest)\s+)?[^\s,;'"]+/gi,
    replace: `$1${REDACTED}`,
  },
  // A bare `Bearer abc` scheme outside a header.
  {
    pattern: /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replace: `$1${REDACTED}`,
  },
  // A quoted value, through its closing quote (it may hold spaces or escaped
  // quotes): `"password": "alpha beta"`, `token='a b'`. An unterminated
  // quote redacts to the end of the text. The two branches are disjoint, so
  // the repetition is linear.
  {
    pattern: new RegExp(
      `(${KEY_PREFIX})(["'])(?:(?!\\2)[^\\\\]|\\\\[\\s\\S])*\\2?`,
      'g',
    ),
    replace: `$1$2${REDACTED}$2`,
  },
  // An unquoted value: `api_key=abc`, `token: abc`. A word before ` =` is a
  // type annotation (`password: string = 'x'`), not the value.
  {
    pattern: new RegExp(
      `(${KEY_PREFIX})(?!["'])(?!${TYPE_UNION}\\s+=(?!=))[^\\s&,;'"]+`,
      'g',
    ),
    replace: `$1${REDACTED}`,
  },
  // Provider token prefixes (OpenAI/Anthropic, GitHub, Slack, AWS, Google, GitLab).
  {
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})/g,
    replace: REDACTED,
  },
  // JSON Web Tokens.
  {
    pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
    replace: REDACTED,
  },
  // Long hex runs (keys, digests).
  { pattern: /\b[0-9a-f]{32,}\b/gi, replace: REDACTED },
  // Long base64 / base64url runs that mix digits, upper and lower case.
  {
    pattern:
      /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}={0,2}/g,
    replace: REDACTED,
  },
];

/** Returns `text` with credential-shaped substrings replaced by `[REDACTED]`. */
export function redactSecrets(text: string): string {
  let result = text;
  for (const rule of RULES) {
    result = result.replace(rule.pattern, rule.replace);
  }
  return result;
}
