import { stripAnthropicApiVersionSuffix } from './provider-base-url';

describe('stripAnthropicApiVersionSuffix', () => {
  it('strips a trailing /v1 segment', () => {
    expect(stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v1')).toBe(
      'http://127.0.0.1:8888',
    );
  });

  it('strips a trailing /v1 segment with a trailing slash', () => {
    expect(stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v1/')).toBe(
      'http://127.0.0.1:8888',
    );
  });

  it('is case-insensitive', () => {
    expect(stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/V1')).toBe(
      'http://127.0.0.1:8888',
    );
  });

  it('strips a multi-digit version segment', () => {
    expect(stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v10')).toBe(
      'http://127.0.0.1:8888',
    );
  });

  it('strips a trailing /v1 segment after other path segments', () => {
    expect(
      stripAnthropicApiVersionSuffix('https://gw.example.com/api/v1'),
    ).toBe('https://gw.example.com/api');
  });

  it('keeps a query string after stripping the version segment', () => {
    expect(
      stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v1?token=abc'),
    ).toBe('http://127.0.0.1:8888?token=abc');
  });

  it('keeps a fragment after stripping the version segment', () => {
    expect(
      stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v1#frag'),
    ).toBe('http://127.0.0.1:8888#frag');
  });

  it('leaves a base URL with no version segment unchanged, aside from a trailing slash', () => {
    expect(stripAnthropicApiVersionSuffix('https://api.z.ai/api/anthropic')).toBe(
      'https://api.z.ai/api/anthropic',
    );
    expect(
      stripAnthropicApiVersionSuffix('https://api.z.ai/api/anthropic/'),
    ).toBe('https://api.z.ai/api/anthropic');
  });

  it('does not strip a /vN segment that is not at the end of the path', () => {
    expect(
      stripAnthropicApiVersionSuffix('https://api.sakana.ai/v1/anthropic'),
    ).toBe('https://api.sakana.ai/v1/anthropic');
  });

  it('is idempotent', () => {
    const once = stripAnthropicApiVersionSuffix('http://127.0.0.1:8888/v1');
    expect(stripAnthropicApiVersionSuffix(once)).toBe(once);
  });

  it('falls back to a plain string strip for an unparseable value', () => {
    expect(stripAnthropicApiVersionSuffix('not a url/v1')).toBe(
      'not a url',
    );
  });
});
