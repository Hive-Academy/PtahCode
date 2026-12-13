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
