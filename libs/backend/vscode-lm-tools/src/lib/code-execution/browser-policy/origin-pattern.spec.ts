import {
  originOf,
  originPatternCovers,
  parseOriginPattern,
  urlMatchesOrigins,
} from './origin-pattern';

describe('parseOriginPattern', () => {
  it.each([
    ['https://example.com', 'https://example.com'],
    ['HTTPS://Example.COM', 'https://example.com'],
    ['https://example.com:443', 'https://example.com'],
    ['http://example.com:80', 'http://example.com'],
    ['https://example.com:8443', 'https://example.com:8443'],
    ['http://localhost:4200', 'http://localhost:4200'],
    ['http://[::1]:3000', 'http://[::1]:3000'],
    ['https://*.example.com', 'https://*.example.com'],
    ['https://bücher.example', 'https://xn--bcher-kva.example'],
  ])('accepts %s', (input, canonical) => {
    expect(parseOriginPattern(input)?.canonical).toBe(canonical);
  });

  it.each([
    '',
    '*',
    'example.com',
    '//example.com',
    'ftp://example.com',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://',
    'https://example.com/',
    'https://example.com/path',
    'https://example.com?q=1',
    'https://example.com#f',
    'https://user:pw@example.com',
    'https://user@example.com',
    'https://*',
    'https://*.com',
    'https://*.*.example.com',
    'https://a.*.example.com',
    'https://*example.com',
    'https://exa*mple.com',
    '*://example.com',
    'https://example.com:*',
    'https://example.com:99999',
    'https://example.com.',
    'https://a..example.com',
    'https://*.127.0.0.1',
    'https://*.[::1]',
    'https://example.com\\@evil.com',
    'https://ex%61mple.com',
    ' https://example.com',
    'https://example.com\n',
  ])('refuses %j', (input) => {
    expect(parseOriginPattern(input)).toBeUndefined();
  });

  it('refuses values that are not text', () => {
    for (const value of [undefined, null, 1, {}, ['https://example.com']]) {
      expect(parseOriginPattern(value)).toBeUndefined();
    }
  });
});

describe('urlMatchesOrigins', () => {
  it('matches nothing with an empty list', () => {
    expect(urlMatchesOrigins('https://example.com/', [])).toBe(false);
  });

  it.each([
    ['https://example.com/a?b#c', 'https://example.com', true],
    ['https://example.com:443/', 'https://example.com', true],
    ['http://example.com/', 'https://example.com', false],
    ['https://example.com:8443/', 'https://example.com', false],
    ['https://www.example.com/', 'https://example.com', false],
    ['https://example.com.evil.com/', 'https://example.com', false],
    ['https://example.com@evil.com/', 'https://example.com', false],
    ['https://user:pw@example.com/', 'https://example.com', false],
    ['https://example.com./', 'https://example.com', false],
    ['https://a.example.com/', 'https://*.example.com', true],
    ['https://a.b.example.com/', 'https://*.example.com', true],
    ['https://example.com/', 'https://*.example.com', false],
    ['https://notexample.com/', 'https://*.example.com', false],
    ['https://a.example.com:444/', 'https://*.example.com', false],
    ['data:text/html,hi', 'https://example.com', false],
    ['blob:https://example.com/1', 'https://example.com', false],
    ['not a url', 'https://example.com', false],
    ['https://example.com/', 'broken pattern', false],
  ])('%s against %s is %s', (url, pattern, expected) => {
    expect(urlMatchesOrigins(url, [pattern])).toBe(expected);
  });
});

describe('originOf', () => {
  it('returns the origin of http and https URLs only', () => {
    expect(originOf('https://u:p@Example.com:443/x?y')).toBe(
      'https://example.com',
    );
    expect(originOf('about:blank')).toBeUndefined();
    expect(originOf('junk')).toBeUndefined();
  });
});

describe('originPatternCovers', () => {
  it.each([
    ['https://a.com', 'https://a.com', true],
    ['https://*.a.com', 'https://x.a.com', true],
    ['https://*.a.com', 'https://*.x.a.com', true],
    ['https://*.a.com', 'https://*.a.com', true],
    ['https://*.a.com', 'https://a.com', false],
    ['https://a.com', 'https://*.a.com', false],
    ['https://x.a.com', 'https://*.a.com', false],
    ['https://*.x.a.com', 'https://*.a.com', false],
    ['https://a.com', 'http://a.com', false],
    ['https://a.com', 'https://a.com:444', false],
    ['junk', 'https://a.com', false],
  ])('%s covers %s: %s', (outer, inner, expected) => {
    expect(originPatternCovers(outer, inner)).toBe(expected);
  });
});
