/**
 * redactSecrets — removes credential-shaped substrings from free text before
 * it leaves the backend in a UI event (the `tool-failure` snippet).
 *
 * Pure and best-effort: it over-redacts rather than under-redacts, and the
 * unredacted text stays in the backend log only.
 */

export const REDACTED = '[REDACTED]';

/**
 * Replaces a credential name, not a value. It differs from `REDACTED` because
 * callers count that marker to report how many values were found.
 */
const REDACTED_NAME = '[REDACTED-NAME]';

const KEY_NAME_LIST = [
  'api[_-]?key',
  'x-api-key',
  'access[_-]?token',
  'refresh[_-]?token',
  'auth[_-]?token',
  'session[_-]?token',
  'id[_-]?token',
  'token',
  'client[_-]?secret',
  'secret',
  'password',
  'passwd',
  'pwd',
  'private[_-]?key',
  'secret[_-]?key',
  'access[_-]?key(?:[_-]?id)?',
  'signing[_-]?key',
  'encryption[_-]?key',
  'passphrase',
  // `pass` alone is an ordinary word (`pass: 3`), so it counts only after a
  // service name: `dbPass`, `DB_PASS`, `smtp_password`, `dbpassword`.
  '(?:db|database|smtp|mail|email|ftp|ssh|redis|mysql|postgres|pg|mongo|admin|root|user)[_-]?pass(?:word|wd)?',
];

/** Matches each letter in either case, for the case-sensitive rules below. */
const anyCase = (name: string): string =>
  name.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

/** The name list of the wider rules; it adds the AWS secret access key name. */
const WIDE_NAMES = ['secret[_-]?access[_-]?key', ...KEY_NAME_LIST]
  .map(anyCase)
  .join('|');

/**
 * Where a name may start inside an identifier that `KEY_PATTERN` skips:
 * after a camelCase boundary (`dbPassword`, `awsSecretAccessKey`) or after an
 * upper-case abbreviation (`DBPassword`). The rules that use it have no `i`
 * flag, so `[A-Z]` and `[a-z]` keep their meaning. `author`, `tokens`,
 * `tokenizer`, `passwordField` and `secretary` are not matched: the name must
 * end the identifier or continue with `_` or `-`.
 */
const CAMEL_START = '(?:(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]))';
const KEY_END = '(?:[_-][A-Za-z0-9_-]{0,64})?(?![A-Za-z0-9])';
const CAMEL_KEY = `${CAMEL_START}(?:${WIDE_NAMES})${KEY_END}`;
const WIDE_KEY = `(?:(?<![A-Za-z0-9])|${CAMEL_START})(?:${WIDE_NAMES})${KEY_END}`;

/**
 * A credential name inside a longer identifier: `GITHUB_TOKEN`,
 * `OPENAI_API_KEY`, `client_secret_value`. Extra segments are allowed only
 * when `_` or `-` separates them, so `author` and `tokens` stay ordinary
 * words. The look-around keeps the match linear, and the suffix is bounded.
 */
const KEY_PATTERN = `(?<![A-Za-z0-9])(?:${WIDE_NAMES})${KEY_END}`;

/**
 * The space between `=` or `:` and the value. It may cross a line break
 * (`password:\n  hunter2`), but not when the next line is another credential
 * assignment: for `secretKey=\npassword = x`, taking `password` as the value
 * would leave `x` in the text. That name may have a prefix, such as `config.`
 * or `/app/`. The rules that use this gap have no `i` flag.
 */
const VALUE_GAP = `(?:[^\\S\\r\\n]*|\\s*(?![^\\s=]{0,64}${WIDE_KEY}["']?\\s*[:=]))`;

/**
 * The same space before a quoted value. The quoted text on the next line is a
 * name only when its quote closes before the `=` or `:`. `"abc.token=xyz"` is
 * a value and must be redacted as a whole.
 */
const QUOTED_NAME = `(?:"[^\\s="]{0,64}${WIDE_KEY}"|'[^\\s=']{0,64}${WIDE_KEY}')`;
const QUOTED_GAP = `(?:[^\\S\\r\\n]*|\\s*(?!${QUOTED_NAME}\\s*[:=]))`;

/**
 * Assignments that follow an empty one. `password:\nabc.token=xyz` can be two
 * assignments or one password with a credential name in it, and the text does
 * not tell which. The value rules redact `xyz`; this also redacts the name.
 * Each line is consumed once and the name is bounded, so the scan is linear.
 */
const NAME_AFTER_EMPTY = `([^\\S\\r\\n]*[\\r\\n]\\s*)[^\\s=]{0,64}${WIDE_KEY}(["']?\\s*[:=])`;
const NAMES_AFTER_EMPTY = new RegExp(
  `(${WIDE_KEY}["']?\\s*[:=])((?:${NAME_AFTER_EMPTY})+)`,
  'g',
);
const NAME_AFTER_EMPTY_EACH = new RegExp(NAME_AFTER_EMPTY, 'g');

/**
 * A masked text that reads as an ordinary variable name: `api_key`,
 * `DB_PASSWORD`. Any other text (`x9.token`, `/app/password`) can be the value
 * of the empty assignment before it, so it counts as a value. A false count
 * only asks the user to check; a missed one hides a credential.
 */
const PLAIN_NAME = /^["']?[A-Za-z_-]+$/;

const maskName = (match: string, gap: string, end: string): string => {
  const name = match.slice(gap.length, match.length - end.length);
  return gap + (PLAIN_NAME.test(name) ? REDACTED_NAME : REDACTED) + end;
};

/** A quoted value through its closing quote; the two branches are disjoint. */
const QUOTED_VALUE = `(["'])(?:(?!\\2)[^\\\\]|\\\\[\\s\\S])*\\2?`;

/**
 * A typed assignment with a quoted value: `password: string = 'x'`,
 * `Map<K, V> = "x"`, `&str = "x"`. The type is up to 80 characters that are
 * not quotes, line breaks, `=` or `;`, so the scan is bounded. It runs after
 * the original rules, so it only adds redactions: a value those rules redact
 * is already gone when it runs. The original rules may already have replaced
 * the type name, which is acceptable.
 */
const TYPED_ASSIGNMENT = `(${WIDE_KEY}["']?\\s*:[^"'\\r\\n=;]{1,80}=\\s*)${QUOTED_VALUE}`;

/** Ordered: the structural rules run before the token-shape rules. */
const RULES: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly replace: string;
}> = [
  // The body of a PEM private key, as one unit. It runs first, so no other rule
  // can cut the block apart. The fence lines stay, so the reader sees what was
  // removed. Without the END line of the same type it redacts to the end of the
  // text, because truncated text still holds the key body.
  {
    pattern:
      /(-----BEGIN ((?:(?:(?!-----)[^\r\n]){0,64} )?PRIVATE KEY(?: BLOCK)?)-----(?:\r?\n)?)[\s\S]*?((?:\r?\n[ \t>+*]{0,8})?-----END \2-----|$)/g,
    replace: `$1${REDACTED}$3`,
  },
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
      `(${KEY_PATTERN}["']?\\s*[:=]${QUOTED_GAP})${QUOTED_VALUE}`,
      'g',
    ),
    replace: `$1$2${REDACTED}$2`,
  },
  // An unquoted value: `api_key=abc`, `token: abc`.
  {
    pattern: new RegExp(
      `(${KEY_PATTERN}["']?\\s*[:=]${VALUE_GAP})(?!["'])[^\\s&,;'"]+`,
      'g',
    ),
    replace: `$1${REDACTED}`,
  },
  // The same two rules for names that start at a camelCase boundary or after
  // an upper-case abbreviation: `dbPassword = 'x'`, `DBPassword: x`.
  {
    pattern: new RegExp(
      `(${CAMEL_KEY}["']?\\s*[:=]${QUOTED_GAP})${QUOTED_VALUE}`,
      'g',
    ),
    replace: `$1$2${REDACTED}$2`,
  },
  {
    pattern: new RegExp(
      `(${CAMEL_KEY}["']?\\s*[:=]${VALUE_GAP})(?!["'])[^\\s&,;'"]+`,
      'g',
    ),
    replace: `$1${REDACTED}`,
  },
  // A typed assignment with a quoted value. It runs after the rules above, so it
  // cannot hide a key from them; it only redacts a value they did not reach.
  {
    pattern: new RegExp(TYPED_ASSIGNMENT, 'g'),
    replace: `$1$2${REDACTED}$2`,
  },
  // A quoted value right after a value the rules above redacted:
  // `stripeSecret := "x"` (the unquoted rule took the `=`) and
  // `password: string="x"` (it took `string=`). It runs after them, so it only
  // adds redactions.
  {
    pattern: new RegExp(
      `(${WIDE_KEY}["']?\\s*[:=]\\s*\\[REDACTED\\]\\s*)${QUOTED_VALUE}`,
      'g',
    ),
    replace: `$1$2${REDACTED}$2`,
  },
  // Provider token prefixes (OpenAI/Anthropic, GitHub, Slack, AWS, Google, GitLab).
  {
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|npm_[A-Za-z0-9]{36}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})/g,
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
  // Last, because the rules above find a value by its name.
  return result.replace(
    NAMES_AFTER_EMPTY,
    (_match, first: string, names: string) =>
      first + names.replace(NAME_AFTER_EMPTY_EACH, maskName),
  );
}
