/**
 * Best-effort, known-pattern redaction of a carried-over conversation.
 *
 * The shared `redactSecrets` is not used: its long-hex and long-base64 rules
 * remove commit hashes and file paths, which the new session needs. Pure.
 *
 * Limits: a secret without a known name or token shape stays, and so does a
 * literal deeper inside a kept expression (`token: load({ x: 'secret' })`). An
 * unquoted value that reads as code (`password: null`, `token = config.x`)
 * stays, and an env-style line can lose code (`token=getToken()`).
 */
export const REDACTED = '[REDACTED]';

/** Matches each letter in either case; the rules below need `[A-Z]` as it is. */
const anyCase = (names: string): string =>
  names.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

/** `pass` alone is an ordinary word (`pass: 3`), so it needs a service name. */
const NAMES = anyCase(
  [
    '(?:api|app|secret|access|signing|encryption|private|master|shared|account|auth|subscription)[_-]?(?:access[_-]?)?key(?:[_-]?id)?',
    '(?:api|access|refresh|auth|session|id|bearer)[_-]?token',
    'token',
    'npm[_-]auth',
    '(?:api|client|app)[_-]?secret',
    'secret',
    '(?:db|database|smtp|mail|email|ftp|ssh|redis|mysql|postgres|pg|mongo|admin|root|user)[_-]?pass(?:word|wd)?',
    'password',
    'passwd',
    'passphrase',
    'passcode',
    'pwd',
  ].join('|'),
);
/** The name ends the identifier, so `tokens`, `author` and `token_count` stay. */
const NAME_END = `(?:[_-](?:${anyCase('value|old|new|prod|dev|test|staging|live|base|primary|secondary')}|[0-9]{1,4}))?(?![A-Za-z0-9])`;
/** The working directory of a shell (`PWD=/repo`) is a path, not a password. */
const NOT_WORKING_DIRECTORY = `(?!${anyCase('pwd')}["']?\\s*[:=]\\s*["']?(?:[/~.]|[A-Za-z]:[\\\\/]))`;
/** A name starts an identifier or a segment of one: `DB_PASSWORD`, `dbPassword`, `DBPassword`. */
const NAME_START = `(?:(?<![A-Za-z0-9])${NOT_WORKING_DIRECTORY}|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z]))`;
const KEY = `${NAME_START}(?:${NAMES})${NAME_END}`;
/** The closing quote of the name, escaped or not, and the assignment. */
const NAME_QUOTE = `\\\\{0,8}["'\`]?`;
const ASSIGN = `${NAME_QUOTE}\\s*(?::=|=>|={1,3}|:)`;
/**
 * May cross a line break, but not into another credential assignment: for
 * `secretKey=\npassword = x` the value `x` would stay.
 */
const GAP = `(?:[^\\S\\r\\n]*|\\s*(?!["'\`]?[A-Za-z0-9_-]{0,64}(?:${NAMES})${NAME_END}${NAME_QUOTE}\\s*[:=]))`;

/** Quoted values end at their closing quote or at the end of the line. */
const QUOTED = `(?<quote>["'\`])(?:(?!\\k<quote>)[^\\\\\\r\\n]|\\\\[\\s\\S])*\\k<quote>?`;
/** A value inside a JSON string: `\"password\":\"x\"`. */
const ESCAPED = `(?<escape>\\\\{1,8})(?<inner>["'])(?:(?!\\k<inner>)[^\\\\\\r\\n]|(?!\\k<escape>\\k<inner>)\\\\+["']?)*(?:\\k<escape>\\k<inner>)?`;
const VALUE = `(?:${ESCAPED}|${QUOTED}|[^\\s,;&]+)`;

/** An unquoted value that is clearly code; it stays. Every part is bounded. */
const IDENTIFIER = '[A-Za-z_$][A-Za-z0-9_$]{0,63}';
/** Without digits: `ya29.a0Af` is a token, `config.apiKey` is not. */
const MEMBERS = '(?:\\??\\.[A-Za-z_$]{1,64}){1,8}';
const CODE = `(?:${[
  // A keyword, a literal or a type name.
  '(?:await|new|this|self|typeof|async|function|undefined|null|nil|None|true|false|True|False|string|str|number|boolean|unknown|any|never|void)(?=[\\s,;|.()\\[\\]{}<>]|$)',
  '[A-Z][A-Za-z]{0,63}<',
  // A call that closes on its line or goes on below it.
  `${IDENTIFIER}(?:\\??\\.${IDENTIFIER}){0,8}\\((?:[^\\r\\n]{0,200}\\)|[^\\S\\r\\n]{0,8}(?:[\\r\\n]|$))`,
  // Member access, by a common root or by the punctuation after it.
  `(?:process|import|this|self|config|options|opts|params|args|props|state|env|settings|req|request|res|response|result|data|body|ctx|context|session|user|event|input)${MEMBERS}(?=[\\s,;)\\]}|?!]|$)`,
  `[A-Za-z_$]{1,64}${MEMBERS}(?=[,;)\\]}])`,
  `${IDENTIFIER}(?:${MEMBERS})?\\[["'\`]?[A-Za-z0-9_$-]{1,64}["'\`]?\\]`,
  // An object, list or block opens.
  '[{(\\[][\\])}]?(?=[\\s,;]|$)',
].join('|')})`;
const BEFORE_QUOTE = `(?=\\\\{0,8}["'\`])`;
/** `===` compares: only a literal on its right side is a value. */
const ASSIGN_UNQUOTED = `${NAME_QUOTE}\\s*(?::=|=>|=(?!=)|:)`;

/** Shell words up to an option, over line continuations. Bounded, so linear. */
const COMMAND_WORDS = '(?:[^\\r\\n;|&]|\\\\\\r?\\n){0,300}?\\s';
const SHELL_VALUE = `(?:${QUOTED}|\\S+)`;

/**
 * Order matters: whole blocks and header lines first, then vendor token
 * shapes, then assignments. Every repetition is bounded, or its branches are
 * disjoint and nothing after it can fail, so the cost stays linear.
 */
const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    REDACTED,
  ],
  // The end of a key block whose start was cut off.
  [/^[A-Za-z0-9+/=\s]+-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----/, REDACTED],
  // Credentials in a URL authority: `https://user:pass@host`.
  // The password can hold an `@` itself: the last one before the path counts.
  [
    /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#@]+@(?:[^\s/?#@"'`<>,;()]*@)*/gi,
    `$1${REDACTED}@`,
  ],
  [/(\bhooks\.slack\.com\/(?:services|workflows|triggers)\/)[^\s"'`<>]+/gi, `$1${REDACTED}`],
  [/((?:[?&]|&amp;)(?:key|sig|signature|x-amz-signature)=)[^\s&#"'<>]+/gi, `$1${REDACTED}`],
  // Headers as object keys, then as plain header lines.
  [
    new RegExp(
      `(\\b(?:(?:proxy-)?authorization|(?:set-)?cookie)\\\\{0,8}["']\\s*[:=]\\s*)(?:\\[[^\\]\\r\\n]*\\]?|${VALUE})`,
      'gi',
    ),
    `$1${REDACTED}`,
  ],
  [/\bAuthorization\s*[:=][^\r\n]*/gi, `Authorization: ${REDACTED}`],
  // A cookie holds `name=value`; `cookie: a small file` is prose.
  [/\b((?:set-)?cookie\s*:)(?=[^\r\n=]{1,200}=)[^\r\n]*/gi, `$1 ${REDACTED}`],
  [/\bBearer\s+[^\s"',;]+/gi, `Bearer ${REDACTED}`],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, REDACTED],
  [/\b(?:[sr]k_(?:live|test)|whsec)_[A-Za-z0-9]{8,}/g, REDACTED],
  [/\bnpm_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}/g, REDACTED],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, REDACTED],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REDACTED],
  [/\bxox[abprs]-[A-Za-z0-9-]+/g, REDACTED],
  [/\bAIza[0-9A-Za-z_-]{35}/g, REDACTED],
  // Bounded: a run of `eyJ-` restarts the header at every dash.
  [/\beyJ[A-Za-z0-9_-]{1,1024}\.[A-Za-z0-9_-]{1,16384}\.[A-Za-z0-9_-]+/g, REDACTED],
  [/\bhf_[A-Za-z0-9]{16,}/g, REDACTED],
  [/\bSG\.[A-Za-z0-9_-]{8,128}\.[A-Za-z0-9_-]{8,}/g, REDACTED],
  // Commands that take a secret in a short option or by position.
  [
    new RegExp(
      `(\\bcurl\\b(?:[^\\r\\n]|\\\\\\r?\\n){0,300}?\\s(?:-[A-Za-z]{0,8}u|--user)[ \\t=]{0,8})(?:(?<quote>["'])[^\\s:"']{0,128}:(?:(?!\\k<quote>)[^\\r\\n])*\\k<quote>?|[^\\s:"']{1,128}:\\S+)`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(
      `(\\b(?:docker[ \\t]{1,8}login\\b${COMMAND_WORDS}-p[ \\t=]{0,8}|sshpass[ \\t]{1,8}-p[ \\t]{0,8}|mysql[a-z]{0,16}\\b${COMMAND_WORDS}-p(?=\\S)))${SHELL_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(
      `(\\baws[ \\t]{1,8}configure[ \\t]{1,8}set[ \\t]{1,8}[A-Za-z0-9_.-]{0,64}?${KEY}[ \\t]{1,8})${SHELL_VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  // `NAME=value` at the start of a line: the value runs to the next space.
  // An indented line counts for a NAME in capitals; others are often arguments.
  [
    new RegExp(
      `(^(?:[ \\t]*(?:export[ \\t]+)?(?=[A-Z0-9_]+=)|export[ \\t]+)?[A-Za-z0-9_]{0,64}?${KEY}=)(?!\\\\{0,8}["'\`])\\S+`,
      'gm',
    ),
    `$1${REDACTED}`,
  ],
  // `- name: PASSWORD` and then `value: x`, also as JSON.
  [
    new RegExp(
      `(\\bname["']?[ \\t]{0,8}:[ \\t]{0,8}["']?[A-Za-z0-9_.-]{0,64}?${KEY}["']?[ \\t]{0,8},?\\s{0,64}["']?value["']?[ \\t]{0,8}:[ \\t]{0,8})(?:${QUOTED}|[^\\r\\n]+)`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  // `pass` as a quoted key with a quoted value.
  [
    new RegExp(`(\\\\{0,8}["']${anyCase('pass')}\\\\{0,8}["']\\s{0,64}:\\s{0,64})(?:${ESCAPED}|${QUOTED})`, 'g'),
    `$1${REDACTED}`,
  ],
  // The fallback of a lookup: `process.env.API_KEY || 'x'`.
  [
    new RegExp(`(${KEY}["'\`\\])]{0,3}\\s{0,64}(?:\\|\\||\\?\\?)=?\\s{0,64})${QUOTED}`, 'g'),
    `$1${REDACTED}`,
  ],
  // A literal given to a call: `token = decode('x')`. A lookup names its key.
  [
    new RegExp(
      `(${KEY}${ASSIGN}\\s{0,64}(?:(?:await|new)\\s{1,64})?(?!(?:${IDENTIFIER}\\.){0,8}(?:Symbol|get[A-Za-z]{0,64}|env)\\(|Symbol\\.for\\()${IDENTIFIER}(?:\\??\\.${IDENTIFIER}){0,8}\\(\\s{0,64})${QUOTED}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  // A command option: `--password x`, `["--password", "x"]`.
  [
    new RegExp(
      `(--(?:[A-Za-z0-9]{1,32}[_-]){0,6}(?:${NAMES}|${anyCase('pass')})${NAME_END}(?:["'][ \\t]*,[ \\t]*|[ \\t]+))(?!-)${VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
  // A typed declaration: `password: string = 'x'`.
  [new RegExp(`(${KEY}["']?\\s*:[^"'\`\\r\\n=;]{1,80}=\\s*)${QUOTED}`, 'g'), `$1${REDACTED}`],
  [
    new RegExp(
      `(${KEY}(?:${ASSIGN}${GAP}${BEFORE_QUOTE}|${ASSIGN_UNQUOTED}${GAP}(?!${CODE}|\\\\{0,8}["'\`])))${VALUE}`,
      'g',
    ),
    `$1${REDACTED}`,
  ],
];

const BLOCK_NAME = `["']?[A-Za-z0-9_.-]{0,64}?${KEY}["']?`;
/** The first line of a YAML block scalar; group 1 is its indentation. */
const blockScalar = (name: string): RegExp =>
  new RegExp(`^([ \\t]*(?:-[ \\t]+)*)${name}[ \\t]*:[ \\t]*[|>][-+0-9]{0,2}[ \\t]*(?:#.*)?\\r?$`);
const SECRET_BLOCK = blockScalar(BLOCK_NAME);
const VALUE_BLOCK = blockScalar(`["']?value["']?`);
const SECRET_ITEM = new RegExp(`\\bname["']?[ \\t]*:[ \\t]*${BLOCK_NAME}[ \\t]*\\r?$`);

/** `password: |` and `password: >`: all lines indented deeper than the name go. */
function redactBlockScalars(text: string): string {
  const kept: string[] = [];
  let depth = -1;
  let previous = '';
  for (const line of text.split('\n')) {
    if (depth >= 0) {
      const indent = line.search(/\S/);
      if (indent < 0 || indent > depth) {
        if (indent > depth && kept[kept.length - 1].trim() !== REDACTED)
          kept.push(line.slice(0, indent) + REDACTED);
        continue;
      }
      depth = -1;
    }
    const block =
      SECRET_BLOCK.exec(line) ?? (SECRET_ITEM.test(previous) ? VALUE_BLOCK.exec(line) : null);
    if (block) depth = block[1].length;
    kept.push(line);
    previous = line;
  }
  return kept.join('\n');
}

export function redactKnownSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (redacted, [pattern, replacement]) => redacted.replace(pattern, replacement),
    redactBlockScalars(text),
  );
}
