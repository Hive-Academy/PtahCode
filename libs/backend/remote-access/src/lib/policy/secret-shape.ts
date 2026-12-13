export const SECRET_FIELD_NAMES: ReadonlySet<string> = new Set([
  'keyhint', 'apikeyhint', 'key', 'apikey', 'token', 'accesstoken',
  'refreshtoken', 'bottoken', 'secret', 'clientsecret', 'password', 'privatekey',
]);

export const MASKED_HINT_PATTERN = /•{2,}\s*\S{2,}/u;
export const DEVICE_TOKEN_PATTERN = /ptr1\./i;
export const URL_USERINFO_PATTERN = /[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i;
// Only try the lookaheads at the start of a run, even for long encoded blobs.
export const KEY_SHAPED_PATTERN =
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{40,}/;

const stringRules = { MASKED_HINT_PATTERN, DEVICE_TOKEN_PATTERN, KEY_SHAPED_PATTERN };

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
        if (SECRET_FIELD_NAMES.has(field.toLowerCase())) {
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
