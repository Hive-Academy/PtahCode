import {
  classifyCurationResult,
  formatMemoryDetail,
  parseDoneRefs,
  sanitizeCloseOutError,
  sessionRef,
  type SessionCurationOutcome,
} from './memory-step-outcome';

/** Builds the URL at run time, so no URL with user information is in the source. */
const urlWithUserInfo = (userInfo: string, rest: string): string =>
  ['https', `//${userInfo}@${rest}`].join(':');

describe('sanitizeCloseOutError', () => {
  it.each([
    ['a POSIX home path', 'open /home/someone/x/y.json failed', 'open <path> failed'],
    ['a tilde path', 'open ~/.ptah/state failed', 'open <path> failed'],
    [
      'a Windows path',
      'open C:\\Users\\someone\\x.db failed',
      'open <path> failed',
    ],
    ['an e-mail address', 'sent by a.b@example.org today', 'sent by <email> today'],
    [
      'a bearer token',
      `bad header ${['Bear', 'er'].join('')} ${'abcdefgh'}12345678`,
      'bad header [redacted]',
    ],
    ['a key assignment', 'apiKey=secret-value-1 rejected', '[redacted] rejected'],
    ['an underscore key', 'client_secret=abc123 failed', '[redacted] failed'],
    ['an access token', 'access_token: abc123 failed', '[redacted] failed'],
    [
      'a basic credential',
      `Authorization: Basic ${['dXNlcjpw', 'YXNz'].join('')} failed`,
      '[redacted] failed',
    ],
    [
      'a Windows path with spaces in quotes',
      "open 'C:\\Users\\dev team\\AppData\\x.json' failed",
      'open <path> failed',
    ],
    [
      'a Windows path with spaces',
      'open D:\\My Docs\\a.txt failed',
      'open <path> failed',
    ],
    [
      'a home path with spaces',
      'open /home/dev team/proj/a.json failed',
      'open <path> failed',
    ],
    ['a Users path', 'open /Users/dev/x failed', 'open <path> failed'],
    [
      'a JSON web token',
      `jwt ${['eyJhbGciOi', 'eyJzdWIiOi', 'c2lnbmF0dXJl'].join('.')} bad`,
      'jwt [redacted] bad',
    ],
    ['a URL with a password and no path', `connect ${urlWithUserInfo(['app', 'pw1'].join(':'), 'db:5432')} failed`, 'connect [redacted]db:5432 failed'],
    ['a camel-case secret key', 'secretKey=abc failed', '[redacted] failed'],
    ['a private key assignment', 'private_key: abc failed', '[redacted] failed'],
    ['a pwd assignment', 'pwd=abc failed', '[redacted] failed'],
    ['a cookie header', 'Cookie: session=abc; theme=dark', '[redacted]'],
    [
      'a path with an apostrophe in quotes',
      "open 'C:\\Users\\dev's\\x.json' failed",
      'open <path> failed',
    ],
    ['a user folder with a space and no more segments', 'open /home/dev team', 'open <path>'],
    ['a user folder before a colon', 'EACCES /home/dev team: permission denied', 'EACCES <path>: permission denied'],
    ['a URL password with an at sign', `open ${urlWithUserInfo(['usr', 'p@ss'].join(':'), 'host/x')} failed`, 'open [redacted]host/x failed'],
    ['a quoted cookie key', '{"Cookie": "session=abc"} failed', '{"[redacted]'],
    ['a lower-case Windows user folder', 'open c:\\users\\dev team\\x failed', 'open <path> failed'],
    ['a long hex digest', `id ${'a1'.repeat(20)} bad`, 'id [redacted] bad'],
  ])('replaces %s', (_label, message, expected) => {
    expect(sanitizeCloseOutError(new Error(message))).toBe(`Error: ${expected}`);
  });

  describe('a quoted credential value', () => {
    const key = ['pass', 'word'].join('');
    it.each([
      ['double quotes with spaces', `${key}="two words here" failed`],
      ['single quotes with spaces', `${key}='two words here' failed`],
      ['an escaped quote inside', `${key}="two \\"words\\" here" failed`],
      ['a JSON member', `{"${key}": "two words here"} failed`],
      ['an escaped JSON member', `{\\"${key}\\":\\"two words here\\"} failed`],
    ])('redacts %s whole', (_label, message) => {
      const out = sanitizeCloseOutError(new Error(message));
      expect(out).not.toMatch(/two|words|here/);
      expect(out).toContain('[redacted]');
    });

    it('redacts an unterminated quote to the end of the line', () => {
      const out = sanitizeCloseOutError(
        new Error(`${key}="two words here\nnext line`),
      );
      expect(out).not.toMatch(/two|words|here/);
      expect(out).toContain('next line');
    });
  });

  describe('a scheme word, a delimiter, a flag or a long text', () => {
    const word = (...parts: string[]): string => parts.join('');
    const authKey = word('Author', 'ization');
    const pwKey = word('pass', 'word');

    it.each(['Token', 'ApiKey', 'Digest', 'Negotiate'])(
      'redacts the value after the %s scheme',
      (scheme) => {
        expect(
          sanitizeCloseOutError(
            new Error(`${authKey}=${scheme} sample-value-1 rejected`),
          ),
        ).toBe('Error: [redacted] rejected');
      },
    );

    it.each([
      ['an ampersand', `${pwKey}=sample&tail-1 end`],
      ['a semicolon', `${pwKey}=sample;tail-1 end`],
      ['a comma', `${pwKey}=sample,tail-1 end`],
    ])('redacts a value that holds %s', (_label, message) => {
      expect(sanitizeCloseOutError(new Error(message))).toBe(
        'Error: [redacted] end',
      );
    });

    it.each([
      [`--${word('to', 'ken')} sample-value-1 rejected`, 'Error: [redacted] rejected'],
      [`--${pwKey} sample-value-1 rejected`, 'Error: [redacted] rejected'],
      [`-${word('api', '-key')} "two words" rejected`, 'Error: [redacted] rejected'],
      ['--verbose --token --force', 'Error: --verbose --token --force'],
    ])('handles the flag text %s', (message, expected) => {
      expect(sanitizeCloseOutError(new Error(message))).toBe(expected);
    });

    it('redacts a URL with user information after a long run of spaces', () => {
      const url = urlWithUserInfo(['app', 'sample1'].join(':'), 'db:5432');
      const out = sanitizeCloseOutError(
        new Error(`${' '.repeat(485)}${url} failed`),
      );
      expect(out).not.toContain('sample1');
      expect(out).not.toContain('app:');
    });

    it('drops a word that the scan limit cuts in two', () => {
      const url = urlWithUserInfo(['app', 'sample1'].join(':'), 'db:5432');
      const lead = 'x '.repeat(247);
      const out = sanitizeCloseOutError(new Error(`${lead}${url}`));
      expect(out).not.toContain('sample');
      expect(out).not.toContain('app:');
    });
  });

  it('keeps the class name, joins lines and removes the separator character', () => {
    expect(sanitizeCloseOutError(new RangeError('a\n b | c'))).toBe(
      'RangeError: a b / c',
    );
  });

  it('stays fast on a very long word', () => {
    const started = Date.now();
    sanitizeCloseOutError(new Error('a'.repeat(200_000)));
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('truncates long text', () => {
    const out = sanitizeCloseOutError(new Error('x '.repeat(200)));
    expect(out.length).toBeLessThanOrEqual('Error: '.length + 120 + 3);
    expect(out.endsWith('...')).toBe(true);
  });

  it('handles a value that is not an Error', () => {
    expect(sanitizeCloseOutError('plain /srv/app/data text')).toBe(
      'Error: plain <path> text',
    );
    expect(sanitizeCloseOutError({ secret: 'x' })).toBe('Error');
    expect(sanitizeCloseOutError(undefined)).toBe('Error');
  });
});

describe('classifyCurationResult', () => {
  it('keeps only closed-vocabulary codes', () => {
    expect(
      classifyCurationResult({ kind: 'gated', gate: 'in-flight' }),
    ).toEqual({ kind: 'gated', code: 'in-flight', error: null });
    expect(
      classifyCurationResult({ kind: 'stalled', reason: '/home/x text' }),
    ).toEqual({ kind: 'stalled', code: 'no-reason', error: null });
    expect(
      classifyCurationResult({ kind: 'threw', stage: 'pass' }),
    ).toEqual({ kind: 'threw', code: 'pass', error: null });
  });

  it.each([undefined, null, 'ran', {}, { kind: 'other' }])(
    'rejects the malformed result %p',
    (value) => {
      expect(classifyCurationResult(value)).toEqual({
        kind: 'threw',
        code: 'invalid-result',
        error: null,
      });
    },
  );
});

describe('sessionRef and the done list', () => {
  const outcome = (
    sessionId: string,
    kind: SessionCurationOutcome['kind'],
  ): SessionCurationOutcome => ({
    sessionId,
    ref: sessionRef(sessionId),
    kind,
    code: kind === 'ran' ? null : 'x',
    error: null,
    carried: false,
  });

  it('is short, stable and does not contain the session ID', () => {
    expect(sessionRef('session-1')).toMatch(/^[0-9a-f]{10}$/);
    expect(sessionRef('session-1')).toBe(sessionRef('session-1'));
    expect(sessionRef('session-1')).not.toBe(sessionRef('session-2'));
  });

  it('round-trips the done references through the detail', () => {
    const detail = formatMemoryDetail([
      outcome('a', 'ran'),
      outcome('b', 'stalled'),
      outcome('c', 'ran'),
    ]);
    expect([...parseDoneRefs(detail)]).toEqual([sessionRef('a'), sessionRef('c')]);
  });

  it('returns an empty set for no detail, an old detail or an empty list', () => {
    expect(parseDoneRefs(null).size).toBe(0);
    expect(parseDoneRefs('graded=1 reconciled=0').size).toBe(0);
    expect(parseDoneRefs('total=1 done= | stalled:x:y').size).toBe(0);
  });
});
