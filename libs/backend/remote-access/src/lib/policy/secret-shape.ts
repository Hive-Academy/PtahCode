export const SECRET_FIELD_NAMES: ReadonlySet<string> = new Set([
  'keyhint', 'apikeyhint', 'key', 'apikey', 'token', 'accesstoken',
  'refreshtoken', 'bottoken', 'secret', 'clientsecret', 'password', 'privatekey',
]);

export const MASKED_HINT_PATTERN = /•{2,}\s*\S{2,}/u;
export const DEVICE_TOKEN_PATTERN = /ptr1\./i;
// A regex alone cannot tell authority userinfo (`user:pass@host`) apart from
// an unrelated `@` in a query string or fragment (`?contact=a@b`, `#@team`),
// and it treats a space in the password as an end-of-match boundary instead
// of a character to percent-encode. This pattern only finds where a
// candidate `scheme://` span starts; `hasUrlUserinfo` below parses each one
// with the WHATWG URL parser, which resolves authority boundaries and
// escaping the way a real client does.
const URL_START_PATTERN = /[a-z][a-z0-9+.-]*:\/\//gi;
export const URL_USERINFO_PATTERN = { test: hasUrlUserinfo };
// Only try the lookaheads at the start of a run, even for long encoded blobs.
export const KEY_SHAPED_PATTERN =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}/;

export function hasUrlUserinfo(value: string): boolean {
  const starts = [...value.matchAll(URL_START_PATTERN)].map((match) => match.index);
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i];
    // A second "scheme://" with no separating whitespace (e.g. a
    // comma-joined list) must not be swallowed into the first candidate's
    // path: bound each candidate at the next URL start as well as the next
    // whitespace, whichever comes first.
    const whitespace = /\s/.exec(value.slice(start));
    let end = whitespace ? start + whitespace.index : value.length;
    const nextStart = starts[i + 1];
    if (nextStart !== undefined && nextStart < end) end = nextStart;
    try {
      const url = new URL(value.slice(start, end));
      if (url.username !== '' || url.password !== '') return true;
    } catch {
      // Not a parseable URL (e.g. a bare "a://b" with no host); not a hit.
    }
  }
  return false;
}

const stringRules = {
  MASKED_HINT_PATTERN, DEVICE_TOKEN_PATTERN, KEY_SHAPED_PATTERN, URL_USERINFO_PATTERN,
};

// Field names arrive in any casing or word-separator style (camelCase,
// PascalCase, snake_case, kebab-case). Strip separators before matching so
// `access_token` and `accessToken` both hit `accesstoken`.
function normalizeFieldName(field: string): string {
  return field.toLowerCase().replace(/[^a-z0-9]/g, '');
}

export function findSecretShapes(value: unknown): { path: string; rule: string }[] {
  const findings: { path: string; rule: string }[] = [];
  const ancestors = new WeakSet<object>();

  function visit(node: unknown, path: string): void {
    if (typeof node === 'string') {
      for (const [rule, pattern] of Object.entries(stringRules)) {
        if (pattern.test(node)) findings.push({ path, rule });
      }
      return;
    }
    if (!node || typeof node !== 'object' || ancestors.has(node)) return;

    ancestors.add(node);
    if (Array.isArray(node)) {
      node.forEach((item, index) => visit(item, path + '[' + index + ']'));
    } else if (Object.getPrototypeOf(node) === Object.prototype || Object.getPrototypeOf(node) === null) {
      for (const [field, child] of Object.entries(node)) {
        const childPath = path ? path + '.' + field : field;
        if (SECRET_FIELD_NAMES.has(normalizeFieldName(field))) {
          findings.push({ path: childPath, rule: 'SECRET_FIELD_NAMES' });
        }
        visit(child, childPath);
      }
    }
    ancestors.delete(node);
  }

  visit(value, '');
  return findings;
}
