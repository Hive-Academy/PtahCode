import { classifyCliStderr } from '../cli-stderr-severity';
import { laneStderrLine, redactLaneStderr } from './lane-stderr-redaction';

describe('redactLaneStderr', () => {
  it('redacts the value of a quoted secret key', () => {
    const result = redactLaneStderr('payload {"api_key":"x-secret-value","model":"m"}');
    expect(result).toBe('payload {"api_key":"[REDACTED]","model":"m"}');
  });

  describe('a quoted secret value', () => {
    it('redacts past an escaped double quote in a double-quoted value', () => {
      const result = redactLaneStderr('body {"token": "ab\\"cd", "model":"m"}');
      expect(result).toBe('body {"token": "[REDACTED]", "model":"m"}');
      expect(result).not.toContain('cd');
    });

    it('redacts past an escaped single quote in a single-quoted value', () => {
      const result = redactLaneStderr("body {'password': 'ab\\'cd', 'model': 'm'}");
      expect(result).toBe("body {'password': '[REDACTED]', 'model': 'm'}");
      expect(result).not.toContain('cd');
    });

    it('redacts a value that holds the other quote type', () => {
      expect(redactLaneStderr(`{"token": 'a"b', "model":"m"}`)).toBe(
        `{"token": '[REDACTED]', "model":"m"}`,
      );
      expect(redactLaneStderr(`{'secret': "a'b", 'model':'m'}`)).toBe(
        `{'secret': "[REDACTED]", 'model':'m'}`,
      );
    });

    it('redacts an escaped backslash and stops at the real closing quote', () => {
      expect(redactLaneStderr('{"token": "ab\\\\", "model":"m"}')).toBe(
        '{"token": "[REDACTED]", "model":"m"}',
      );
    });

    it('redacts an unterminated value to the end of the line', () => {
      expect(redactLaneStderr('{"api_key": "abc unterminated tail')).toBe(
        '{"api_key": "[REDACTED]',
      );
    });
  });

  describe('an inline secret value with quotes', () => {
    it('redacts a value that starts with a quote', () => {
      expect(redactLaneStderr('cfg token="ab cd" next')).toBe('cfg token=[REDACTED]');
    });

    it('redacts past a quote inside an unquoted value', () => {
      expect(redactLaneStderr('cfg token=ab"cd tail')).toBe('cfg token=[REDACTED]');
    });

    it('redacts past a quote inside a Bearer credential', () => {
      expect(redactLaneStderr('sending Bearer ab"cd now')).toBe(
        'sending Bearer [REDACTED] now',
      );
    });
  });

  it.each([
    ['an open quoted value', `{"token": "${'a'.repeat(100_000)}`, true],
    ['many quoted secrets', '"token":"x" '.repeat(9_000), true],
    ['an inline value of escaped quotes', `token= ${'a\\"'.repeat(33_000)}`, true],
    // No key/value shape: nothing to redact, but the key part must not go quadratic.
    ['a quote then many secret words', `"${'token '.repeat(17_000)}`, false],
    ['a quote then many escaped quotes', `"${'\\"'.repeat(50_000)}`, false],
    ['many non-secret quoted pairs', '"model":"m" '.repeat(9_000), false],
    ['a long key that names a secret', `{"${'a'.repeat(50_000)}token${'a'.repeat(50_000)}": "x"}`, true],
  ])('handles a ~100 KB line with %s quickly', (_name, line, redacts) => {
    // The best of three runs: a one-off stall of the host (305 ms was seen on
    // CI for a run that takes 0-2 ms) does not fail the test, but a run that
    // is slow on every try does.
    let result = '';
    let best = Infinity;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = Date.now();
      result = redactLaneStderr(line);
      best = Math.min(best, Date.now() - started);
    }
    expect(best).toBeLessThan(250);
    if (redacts) {
      expect(result).toContain('[REDACTED]');
    } else {
      expect(result).toBe(line);
    }
  });

  describe('a quoted key of any length', () => {
    it('redacts a key with 1,000 characters around the secret word', () => {
      const key = `${'a'.repeat(1_000)}token${'b'.repeat(1_000)}`;
      expect(redactLaneStderr(`{"${key}": "s3cr3t", "model":"m"}`)).toBe(
        `{"${key}": "[REDACTED]", "model":"m"}`,
      );
    });

    it('still finds a secret pair inside the value of a non-secret pair', () => {
      expect(redactLaneStderr(`{"msg": "{'token': 'abc'}"}`)).toBe(
        `{"msg": "{'token': '[REDACTED]'}"}`,
      );
    });

    it('leaves a non-secret pair unchanged', () => {
      const line = '{"model": "gemini", "mode": "fast"}';
      expect(redactLaneStderr(line)).toBe(line);
    });
  });

  describe('a secret word as the last segment of a field name', () => {
    it.each([
      ['access_token=abc123', 'access_token=[REDACTED]'],
      ['refresh_token: abc123', 'refresh_token: [REDACTED]'],
      ['id_token=abc.def', 'id_token=[REDACTED]'],
      ['client_secret=s3cr3t', 'client_secret=[REDACTED]'],
      ['x-api-key: k-123', 'x-api-key: [REDACTED]'],
      ['private_key=abc', 'private_key=[REDACTED]'],
    ])('redacts %p', (raw, expected) => {
      expect(redactLaneStderr(`cfg ${raw}`)).toBe(`cfg ${expected}`);
    });

    it.each(['tokenizer=bpe', 'monkey=banana', 'key=enter', 'mytoken=abc', 'tokens: 42'])(
      'leaves the ordinary field %p unchanged',
      (raw) => {
        expect(redactLaneStderr(`cfg ${raw}`)).toBe(`cfg ${raw}`);
      },
    );
  });

  it('redacts a Bearer credential', () => {
    const result = redactLaneStderr('sending Bearer abc.def-123 now');
    expect(result).toBe('sending Bearer [REDACTED] now');
  });

  it('redacts an inline token= field', () => {
    expect(redactLaneStderr('url token=xyz789')).toBe('url token=[REDACTED]');
  });

  it('redacts an inline password: field', () => {
    expect(redactLaneStderr('login password: hunter2')).toBe(
      'login password: [REDACTED]',
    );
  });

  it('scrubs every occurrence of the lane MCP token', () => {
    const token = 'lane-tok-42';
    const result = redactLaneStderr(`first ${token} then ${token}`, token);
    expect(result).toBe('first [REDACTED] then [REDACTED]');
    expect(result).not.toContain(token);
  });

  it.each([undefined, ''])(
    'treats a %p token as a no-op and inserts no marker',
    (token) => {
      expect(redactLaneStderr('plain line', token)).toBe('plain line');
    },
  );

  it('returns a line with no secret unchanged', () => {
    const line = 'warming up the model cache (3/5)';
    expect(redactLaneStderr(line, 'unrelated-token')).toBe(line);
  });

  it.each([
    'HTTP 401 Unauthorized',
    'RESOURCE_EXHAUSTED: quota exceeded',
    '429 Too Many Requests',
  ])('keeps %p and its stderr severity intact', (raw) => {
    const redacted = redactLaneStderr(raw);
    expect(redacted).toBe(raw);
    expect(classifyCliStderr(redacted)).toBe(classifyCliStderr(raw));
  });

  describe('a secret field and a status on one line', () => {
    const raw = 'request authorization: Bearer abc.def 401 Unauthorized';

    it('masks the rest of the line, status words included', () => {
      // The field rule runs to the end of the line, so the redacted text alone
      // reads as `info`; the lane must not classify on it.
      const redacted = redactLaneStderr(raw);
      expect(redacted).toBe('request authorization: [REDACTED]');
      expect(classifyCliStderr(redacted)).toBe('info');
    });

    it('keeps the error severity of the original line and emits only redacted text', () => {
      expect(laneStderrLine(raw, 'lane-tok')).toEqual({
        severity: 'error',
        text: 'request authorization: [REDACTED]',
      });
    });

    it('classifies a line with no status word as info', () => {
      expect(laneStderrLine('token=abc123').severity).toBe('info');
    });
  });
});
