import { createHash } from 'node:crypto';
import {
  SPACE_HOST_LENGTH,
  SPACE_KEY_LENGTH,
  SPACE_PATH_MAX_LENGTH,
  SpacePathSchema,
  buildSpaceDocumentUrl,
  encodeBase32Lower,
  isValidSpaceHost,
  isValidSpaceKey,
  isValidSpacePath,
  parseSpaceDocumentUrl,
  spaceHostDigestInput,
  spaceHostFromDigest,
  spaceKeyFromDigest,
  spaceOrigin,
} from './space-path';

const sha256 = (text: string): Uint8Array =>
  new Uint8Array(createHash('sha256').update(text, 'utf8').digest());

describe('encodeBase32Lower (RFC 4648, no padding, lower case)', () => {
  it.each([
    ['', ''],
    ['f', 'my'],
    ['fo', 'mzxq'],
    ['foo', 'mzxw6'],
    ['foob', 'mzxw6yq'],
    ['fooba', 'mzxw6ytb'],
    ['foobar', 'mzxw6ytboi'],
  ])('encodes the RFC 4648 test vector %p', (input, expected) => {
    expect(encodeBase32Lower(new TextEncoder().encode(input))).toBe(expected);
  });
});

describe('space host and key', () => {
  const digest = sha256(
    spaceHostDigestInput('conn-1', 'https://app.example.com'),
  );

  it('makes the digest input from the connection id and the server origin only', () => {
    expect(spaceHostDigestInput('conn-1', 'https://app.example.com')).toBe(
      '["conn-1","https://app.example.com"]',
    );
  });

  it('takes the first 26 base32 characters of the digest as the host', () => {
    const host = spaceHostFromDigest(digest);
    expect(host).toHaveLength(SPACE_HOST_LENGTH);
    expect(host).toBe(encodeBase32Lower(digest).slice(0, 26));
    expect(isValidSpaceHost(host)).toBe(true);
  });

  it('gives two connections to one server two hosts', () => {
    const other = sha256(
      spaceHostDigestInput('conn-2', 'https://app.example.com'),
    );
    expect(spaceHostFromDigest(other)).not.toBe(spaceHostFromDigest(digest));
  });

  it('takes the first 16 base32 characters of the tool name digest as the key', () => {
    const key = spaceKeyFromDigest(sha256('open_dashboard'));
    expect(key).toHaveLength(SPACE_KEY_LENGTH);
    expect(isValidSpaceKey(key)).toBe(true);
  });

  it('refuses a digest that is too short', () => {
    expect(() => spaceHostFromDigest(new Uint8Array(16))).toThrow();
    expect(() => spaceKeyFromDigest(new Uint8Array(9))).toThrow();
  });

  it.each([
    '',
    'A'.repeat(26),
    'a'.repeat(25),
    'a'.repeat(27),
    '0'.repeat(26),
    'a1'.repeat(13),
  ])('refuses the host %p', (host) => {
    expect(isValidSpaceHost(host)).toBe(false);
  });
});

describe('space document URL', () => {
  const host = 'abcdefghijklmnopqrstuvwxyz';
  const key = 'abcdefghijklmnop';

  it('builds and parses the document URL and the origin', () => {
    const url = buildSpaceDocumentUrl(host, key);
    expect(url).toBe(`ptah-space://${host}/s/${key}/index.html`);
    expect(parseSpaceDocumentUrl(url)).toEqual({ host, spaceKey: key });
    expect(spaceOrigin(host)).toBe(`ptah-space://${host}`);
  });

  it('refuses to build a URL from an invalid host or key', () => {
    expect(() => buildSpaceDocumentUrl('bad', key)).toThrow();
    expect(() => buildSpaceDocumentUrl(host, 'bad')).toThrow();
  });

  it.each([
    `ptah-space://${host}/s/${key}/index.html?x=1`,
    `ptah-space://${host}/s/${key}/index.html#x`,
    `ptah-space://user:pw@${host}/s/${key}/index.html`,
    `ptah-space://${host}:8080/s/${key}/index.html`,
    `ptah-space://${host}/s/${key}/other.html`,
    `ptah-space://${host}/s/${key}/../index.html`,
    `ptah-space://${host}/index.html`,
    `ptah-space://${host.toUpperCase()}/s/${key}/index.html`,
    `ptah-artifact://${host}/s/${key}/index.html`,
    `https://${host}/s/${key}/index.html`,
    'not a url',
  ])('refuses %p', (url) => {
    expect(parseSpaceDocumentUrl(url)).toBeNull();
  });
});

describe('space path rule', () => {
  it.each(['/', '/overview', '/clients/42?tab=notes', '/مرحبا'])(
    'accepts %p',
    (path) => {
      expect(isValidSpacePath(path)).toBe(true);
      expect(SpacePathSchema.safeParse(path).success).toBe(true);
    },
  );

  it.each([
    '',
    'overview',
    '//evil.example/x',
    'https://evil.example/',
    'javascript:alert(1)',
    '/a\\b',
    '/a\u0000b',
    '/a\nb',
    '/a\u007fb',
    '/a\u0085b',
    `/${'a'.repeat(SPACE_PATH_MAX_LENGTH)}`,
  ])('refuses %p', (path) => {
    expect(isValidSpacePath(path)).toBe(false);
    expect(SpacePathSchema.safeParse(path).success).toBe(false);
  });

  it('refuses a value that is not a string', () => {
    expect(isValidSpacePath(42)).toBe(false);
    expect(isValidSpacePath(undefined)).toBe(false);
  });
});
