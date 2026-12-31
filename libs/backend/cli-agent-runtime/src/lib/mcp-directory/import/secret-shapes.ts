/**
 * What a found server's command line or address may show (issue #1503).
 *
 * A credential in an argument or a URL has no name of its own, so it cannot
 * move to the encrypted slot the way an env or header value does: the import
 * refuses the entry. The list still shows the entry, with the credential
 * masked. Both answers come from the same functions here, so an entry is
 * refused exactly when its display had to hide something.
 *
 * `redactSecrets` (shared) is not used: it is made for prose and hides long
 * mixed-case paths and pinned digests, which are normal in a command line.
 */

import {
  MCP_IMPORT_MASK,
  type McpImportDisplay,
  type McpServerConfig,
} from '@ptah-extension/shared';

/** The names and the masked command, arguments and URL of one config. */
export function displayOf(config: McpServerConfig): McpImportDisplay {
  const envNames = Object.keys(config.env ?? {});
  if (config.type === 'stdio') {
    return {
      command: maskText(config.command),
      args: maskArgs(config.args ?? []),
      envNames,
      headerNames: [],
    };
  }
  return {
    url: maskUrl(config.url),
    envNames,
    headerNames: Object.keys(config.headers ?? {}),
  };
}

/** Whether the command, an argument or the URL looks like it holds a secret. */
export function holdsVisibleSecret(config: McpServerConfig): boolean {
  if (config.type !== 'stdio') return maskUrl(config.url) !== config.url;
  const args = config.args ?? [];
  return (
    maskText(config.command) !== config.command ||
    maskArgs(args).some((arg, index) => arg !== args[index])
  );
}

/** Words that name a credential in a flag, a variable or a query parameter. */
const SECRET_WORDS: ReadonlySet<string> = new Set([
  'auth',
  'authorization',
  'bearer',
  'cookie',
  'credentials',
  'jwt',
  'key',
  'keys',
  'pass',
  'passwords',
  'pat',
  'pwd',
  'secrets',
  'sig',
  'tokens',
]);

/** The same names written as one word: `apikey`, `accesstoken`. */
const SECRET_SUFFIX =
  /(?:token|secret|password|passwd|passphrase|apikey|accesskey|secretkey|privatekey|authkey|signature|credential)$/;

/** `--no-auth`, `--max-tokens`: a switch or a number, not a credential. */
const HARMLESS_FIRST_WORDS: ReadonlySet<string> = new Set([
  'no',
  'max',
  'min',
  'num',
]);

/** `--token-file`, `--auth-type`: says where or how, not the credential. */
const HARMLESS_LAST_WORDS: ReadonlySet<string> = new Set([
  'env',
  'file',
  'host',
  'id',
  'method',
  'mode',
  'name',
  'path',
  'port',
  'provider',
  'server',
  'type',
  'url',
  'var',
]);

/** Query parameters that carry a credential under a neutral name. */
const SECRET_QUERY_NAMES: ReadonlySet<string> = new Set([
  'code',
  'config',
  'hmac',
  'session',
  'sid',
  'ticket',
]);

/** A plain variable reference (a blocker of its own), with its auth scheme. */
const VARIABLE_REFERENCES =
  /(?:\b(?:bearer|basic|token)\s+)?\$\{(?:env:)?[A-Za-z_]\w*\}/gi;

/** Token prefixes and schemes that are a credential wherever they appear. */
const KNOWN_TOKEN = new RegExp(
  [
    '(?<![A-Za-z0-9])(?:',
    [
      'sk-(?=[\\w-]{0,64}[A-Z0-9])[\\w-]{8}',
      '(?:sk|rk|pk)_(?:live|test)_\\w{4}',
      'gh[pousr]_[A-Za-z0-9]{8}',
      'github_pat_\\w{8}',
      'glpat-[\\w-]{8}',
      'xox[abeprs]-[\\w-]{8}',
      '(?:AKIA|ASIA)[0-9A-Z]{12}',
      'AIza[\\w-]{10}',
      'npm_[A-Za-z0-9]{20}',
      'pypi-(?=[\\w-]{0,64}[A-Z])[\\w-]{16}',
      'hf_[A-Za-z0-9]{20}',
      'eyJ[\\w-]{6,2048}\\.[\\w-]',
      '[Bb]earer\\s+[^\\s"\']{4}',
      '[Bb]asic\\s+(?=[A-Za-z0-9+/]{0,64}[A-Z0-9=])[A-Za-z0-9+/]{6}',
    ].join('|'),
    ')|-----BEGIN [A-Z ]{0,32}PRIVATE KEY',
  ].join(''),
);

/** `Authorization: ...` and the usual key headers, as `-H` takes them. */
const HEADER_WITH_VALUE =
  /(?<![\w-])(?:(?:proxy-)?authorization|cookie|(?:x-)?(?:api-key|auth-token|access-token))["']?\s*:\s*[^\s"']/i;

/** Pinned content hashes: public, and normal in an image or git reference. */
const PINNED_HASHES =
  /sha(?:256|384|512)[:-][A-Za-z0-9+/=]+|[#@][0-9a-f]{40}(?![0-9a-f])|\/nix\/store\/[a-z0-9]{32}-/g;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EMBEDDED_URL = /\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>]+/gi;

/** Each argument, masked by itself or because the flag before it names it. */
function maskArgs(args: readonly string[]): string[] {
  return args.map((arg, index) => {
    const flag = index === 0 ? '' : args[index - 1];
    if (isFlagWithSecretValue(flag, arg)) return MCP_IMPORT_MASK;
    const assigned = /^(-{1,2}[A-Za-z][\w.-]*)=([\s\S]*)$/.exec(arg);
    if (assigned === null) return maskText(arg);
    const [, name, value] = assigned;
    return isFlagWithSecretValue(name, value)
      ? `${name}=${MCP_IMPORT_MASK}`
      : `${name}=${maskText(value)}`;
  });
}

/** Whether `flag` takes a credential and `value` is one, not another flag. */
function isFlagWithSecretValue(flag: string, value: string): boolean {
  const name = /^-{1,2}([A-Za-z][\w.-]*)$/.exec(flag)?.[1];
  if (name === undefined || value.startsWith('--')) return false;
  const literal = withoutVariables(value);
  if (literal === '' || /^[\w-]+:\s*$/.test(literal)) return false;
  // curl's short form. Other tools use `-H` for a host.
  if (name === 'H') return /^[\w-]+:(?!\/\/)\s*\D/.test(literal);
  return isSecretName(name) || /(?:^|-)headers?$/i.test(name);
}

/** Free text (a command, a positional argument) with its secrets hidden. */
function maskText(text: string): string {
  const rest = text.replace(EMBEDDED_URL, ' ');
  if (textHoldsSecret(rest)) return MCP_IMPORT_MASK;
  return text.replace(EMBEDDED_URL, (url) => maskUrl(url));
}

function textHoldsSecret(raw: string): boolean {
  const text = withoutVariables(raw);
  return (
    KNOWN_TOKEN.test(text) ||
    HEADER_WITH_VALUE.test(text) ||
    hasSecretAssignment(text) ||
    text
      .replace(PINNED_HASHES, ' ')
      .split(/[\s"'`/\\:@,;=?&#|<>(){}[\].]+/)
      .some(looksRandom)
  );
}

/** `API_KEY=x`, `"apiKey": "x"` and `--token x` inside one string. */
function hasSecretAssignment(text: string): boolean {
  for (const [, name] of text.matchAll(/(?<![\w.-])([\w.-]+)=["']?[^\s"']/g)) {
    if (isSecretName(name)) return true;
  }
  for (const [, name] of text.matchAll(
    /["']([\w.-]+)["']\s*:\s*["']?[^\s"',}]/g,
  )) {
    if (isSecretName(name)) return true;
  }
  for (const [, flag, value] of text.matchAll(
    /(?:^|\s)(-{1,2}[A-Za-z][\w.-]*)(?=\s+["']?([^\s"'][^"']{0,200}))/g,
  )) {
    if (isFlagWithSecretValue(flag, value)) return true;
  }
  return false;
}

/** The URL with userinfo, secret parameters and token-like parts hidden. */
function maskUrl(url: string): string {
  const parts =
    /^(\s*[a-z][a-z0-9+.-]*:\/\/)([^/?#]*@)?([^/?#]*)([^?#]*)(\?[^#]*)?(#[\s\S]*)?$/i.exec(
      url,
    );
  if (parts === null) {
    return /[@?]/.test(url) || textHoldsSecret(url) ? MCP_IMPORT_MASK : url;
  }
  const [, scheme, userinfo = '', host, path, query = '', hash = ''] = parts;
  const masked = [
    scheme,
    // `git@host` is the fixed login name of a git remote.
    userinfo === '' || userinfo === 'git@' ? userinfo : `${MCP_IMPORT_MASK}@`,
    host,
    path
      .split('/')
      .map((part) => (textHoldsSecret(decode(part)) ? MCP_IMPORT_MASK : part))
      .join('/'),
    maskParameters(query),
    maskParameters(hash),
  ].join('');
  // The parser accepts spellings the pattern above reads differently
  // (`https:///user:pass@host`), so its own answer has the last word.
  return masked === url && parsedUrlHoldsSecret(url) ? MCP_IMPORT_MASK : masked;
}

function maskParameters(text: string): string {
  return text.replace(/([^?#&;=]+)(?:=([^&;]*))?/g, (part, name, value) => {
    if (value === undefined) {
      return textHoldsSecret(decode(name)) ? MCP_IMPORT_MASK : part;
    }
    return isSecretParameter(decode(name), decode(value))
      ? `${name}=${MCP_IMPORT_MASK}`
      : part;
  });
}

function isSecretParameter(name: string, value: string): boolean {
  if (withoutVariables(value) === '') return false;
  return (
    isSecretName(name) ||
    SECRET_QUERY_NAMES.has(name.toLowerCase()) ||
    maskText(value) !== value
  );
}

function parsedUrlHoldsSecret(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    url.password !== '' ||
    (url.username !== '' && url.username !== 'git') ||
    [...url.searchParams].some(([name, value]) =>
      isSecretParameter(name, value),
    )
  );
}

function isSecretName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word !== '');
  if (words.length === 0) return false;
  if (HARMLESS_FIRST_WORDS.has(words[0])) return false;
  if (HARMLESS_LAST_WORDS.has(words[words.length - 1])) return false;
  return words.some(
    (word) => SECRET_WORDS.has(word) || SECRET_SUFFIX.test(word),
  );
}

/**
 * Whether one word looks generated rather than written: at least 24
 * characters that keep switching between lower case, upper case and digits.
 * Written names switch rarely (`McpServer-v2` at a capital or a version), a
 * random string at about every second character.
 */
function looksRandom(word: string): boolean {
  if (UUID.test(word)) return true;
  if (word.length < 24) return false;
  let pairs = 0;
  let switches = 0;
  const kinds = new Set<string>();
  let previous = '';
  for (const char of word) {
    const kind = /[a-z]/.test(char)
      ? 'lower'
      : /[A-Z]/.test(char)
        ? 'upper'
        : /\d/.test(char)
          ? 'digit'
          : '';
    if (kind !== '') kinds.add(kind);
    if (kind !== '' && previous !== '') {
      pairs += 1;
      if (kind !== previous) switches += 1;
    }
    previous = kind;
  }
  if (kinds.size < 2) return false;
  if (kinds.has('lower') && kinds.has('upper')) return switches >= pairs * 0.42;
  // Hex and base32 keys have no separators; `linux-x86-64-py310` does.
  return /[A-Za-z0-9]{20}/.test(word) && switches >= pairs * 0.25;
}

function withoutVariables(text: string): string {
  return text.replace(VARIABLE_REFERENCES, '').trim();
}

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    // degradation-audit: optional-capability - a stray `%` is not an escape;
    // the text is then checked as written.
    return text;
  }
}
