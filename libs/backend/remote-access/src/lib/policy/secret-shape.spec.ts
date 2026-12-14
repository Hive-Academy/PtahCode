import { findSecretShapes, KEY_SHAPED_PATTERN, URL_USERINFO_PATTERN } from './secret-shape';

describe('findSecretShapes', () => {
  it.each([
    'keyHint', 'APIKeyHint', 'KEY', 'apiKey', 'Token', 'accessToken',
    'refreshToken', 'botToken', 'Secret', 'clientSecret', 'password', 'privateKey',
  ])('SECRET_FIELD_NAMES matches %s exactly, ignoring case', (field) => {
    expect(findSecretShapes({ rows: [{ [field]: 1 }] })).toEqual([
      { path: 'rows[0].' + field, rule: 'SECRET_FIELD_NAMES' },
    ]);
  });

  it('ignores tokens.input and numeric counts', () => {
    expect(findSecretShapes({ tokens: { input: 1 } })).toEqual([]);
  });

  it('MASKED_HINT_PATTERN detects a masked hint', () => {
    expect(findSecretShapes(['•••• abcd'])).toEqual([{ path: '[0]', rule: 'MASKED_HINT_PATTERN' }]);
  });

  it('DEVICE_TOKEN_PATTERN detects a device token', () => {
    expect(findSecretShapes('prefix PTR1.example')).toEqual([{ path: '', rule: 'DEVICE_TOKEN_PATTERN' }]);
  });

  it('URL_USERINFO_PATTERN distinguishes URL credentials from scp shorthand', () => {
    expect(URL_USERINFO_PATTERN.test('ssh://user:pass@host/r')).toBe(true);
    expect(URL_USERINFO_PATTERN.test('user@host:path')).toBe(false);
    expect(URL_USERINFO_PATTERN.test('https://host/user@example')).toBe(false);
  });

  it('URL_USERINFO_PATTERN does not mistake a query or fragment "@" for userinfo', () => {
    // A regex that only looks for "<scheme>://<no-slash-or-at>+@" cannot
    // tell the authority component apart from an unrelated "@" that the URL
    // parser would place in the query string or fragment instead.
    expect(URL_USERINFO_PATTERN.test('https://example.test?contact=a@b.test')).toBe(false);
    expect(URL_USERINFO_PATTERN.test('https://example.test#@team')).toBe(false);
  });

  it('URL_USERINFO_PATTERN parses rather than stopping at the first disallowed character', () => {
    // A password containing a literal space is parsed (and percent-encoded)
    // by the WHATWG URL parser so long as the candidate span reaches past
    // it; a bare regex would treat the space as the end of the match.
    expect(URL_USERINFO_PATTERN.test('https://user:two-words@example.test/repo')).toBe(true);
  });

  it('URL_USERINFO_PATTERN finds credentials in a second URL with no separating whitespace', () => {
    // A candidate span that runs to the next whitespace alone would let a
    // comma-joined second URL get folded into the first URL's path, hiding
    // its credentials from the parser entirely.
    expect(
      URL_USERINFO_PATTERN.test('https://example.test/r,ssh://user:pass@host/r'),
    ).toBe(true);
  });

  it('findSecretShapes detects URL userinfo credentials, not only the standalone pattern', () => {
    expect(findSecretShapes({ remote: 'https://user:pass@host/repo.git' })).toEqual([
      { path: 'remote', rule: 'URL_USERINFO_PATTERN' },
    ]);
  });

  it.each(['access_token', 'api_key', 'client_secret', 'refresh_token', 'API-Key'])(
    'SECRET_FIELD_NAMES matches %s once word separators are stripped',
    (field) => {
      expect(findSecretShapes({ [field]: 1 })).toEqual([
        { path: field, rule: 'SECRET_FIELD_NAMES' },
      ]);
    },
  );

  it('KEY_SHAPED_PATTERN detects a 40-character mixed run', () => {
    const key = 'A0_-' + 'b'.repeat(36);
    expect(findSecretShapes({ value: '/' + key + '/' })).toEqual([
      { path: 'value', rule: 'KEY_SHAPED_PATTERN' },
    ]);
    expect(KEY_SHAPED_PATTERN.test(key.slice(0, 39))).toBe(false);
    expect(KEY_SHAPED_PATTERN.test('A0/' + 'b'.repeat(40))).toBe(false);
    expect(KEY_SHAPED_PATTERN.test('Aa'.repeat(24))).toBe(false);
    expect(KEY_SHAPED_PATTERN.test('A0'.repeat(24))).toBe(false);
  });

  it('ignores a 40-hex commit SHA', () => {
    expect(findSecretShapes('1da177e4c3f41524e886b7f1b8a0c1fc7321cac2')).toEqual([]);
  });

  it('ignores a UUID', () => {
    expect(findSecretShapes('550e8400-e29b-41d4-a716-446655440000')).toEqual([]);
  });

  it('reports all matching paths and rules without matched values', () => {
    const row = { token: 'ptr1.example •••• abcd' };
    const findings = findSecretShapes({ nested: [row, row] });
    expect(findings).toStrictEqual(['nested[0].token', 'nested[1].token'].flatMap((path) => [
      { path, rule: 'SECRET_FIELD_NAMES' },
      { path, rule: 'MASKED_HINT_PATTERN' },
      { path, rule: 'DEVICE_TOKEN_PATTERN' },
    ]));
  });

  it('skips functions, class instances and cycles', () => {
    class Example { password = 'ptr1.example'; }
    const cycle: Record<string, unknown> = {};
    cycle['self'] = cycle;
    expect(findSecretShapes([Object.assign(jest.fn(), new Example()), new Example(), cycle])).toEqual([]);
  });
});
