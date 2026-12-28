import {
  classifyCurationResult,
  formatMemoryDetail,
  parseDoneRefs,
  describeCloseOutError,
  sessionRef,
  type SessionCurationOutcome,
} from './memory-step-outcome';

/** Builds a string at run time, so no credential-like text is in the source. */
const word = (...parts: string[]): string => parts.join('');

describe('describeCloseOutError', () => {
  const secretText = [
    word('pass', 'word=sample-value-1'),
    word('Author', 'ization: Token sample-value-2'),
    word('--to', 'ken sample-value-3'),
    word('https', '://app:sample4@db.example.test:5432/x'),
    'open /home/someone/.ptah/state.db for someone@example.test',
    'C:\\Users\\Jane Doe\\x.db',
    'x'.repeat(5_000),
  ].join(' ');

  it('gives the class name only when there is no code', () => {
    expect(describeCloseOutError(new TypeError('anything'))).toBe('TypeError');
  });

  it('adds a code that has the strict form', () => {
    expect(
      describeCloseOutError(Object.assign(new Error('x'), { code: 'EACCES' })),
    ).toBe('Error/EACCES');
    expect(
      describeCloseOutError(
        Object.assign(new RangeError('x'), { code: 'SQLITE_BUSY' }),
      ),
    ).toBe('RangeError/SQLITE_BUSY');
  });

  it.each([
    ['a lower-case code', 'eacces'],
    ['a code with a symbol', 'E-ACCES'],
    ['a code with a space', 'E ACCES'],
    ['a one-letter code', 'E'],
    ['a long code', 'E'.repeat(41)],
    ['a code that carries a path', '/home/someone/x'],
    ['a number', 13],
    ['an object', { text: 'x' }],
  ])('leaves out %s', (_label, code) => {
    expect(describeCloseOutError(Object.assign(new Error('x'), { code }))).toBe(
      'Error',
    );
  });

  it('replaces a class name that is not an identifier or is too long', () => {
    const odd = new Error('x');
    odd.name = word('bad name ', 'sample-value-1');
    expect(describeCloseOutError(odd)).toBe('Error');
    const long = new Error('x');
    long.name = 'A'.repeat(41);
    expect(describeCloseOutError(long)).toBe('Error');
  });

  it('describes the cause one level only', () => {
    const inner = Object.assign(new SyntaxError('inner'), { code: 'ERR_X' });
    const outer = new TypeError('outer', { cause: inner });
    expect(describeCloseOutError(outer)).toBe('TypeError<-SyntaxError/ERR_X');
    const deep = new TypeError('outer', {
      cause: new RangeError('mid', { cause: new Error('deep') }),
    });
    expect(describeCloseOutError(deep)).toBe('TypeError<-RangeError');
  });

  it('never carries the message, name or code text of an exception', () => {
    const error = Object.assign(
      new Error(secretText, { cause: new Error(secretText) }),
      {
        code: secretText,
      },
    );
    error.name = secretText;
    const out = describeCloseOutError(error);
    expect(out).toBe('Error<-Error');
    expect(out).not.toMatch(/sample|someone|Jane|example|\.ptah|x{10}/);
  });

  it.each([
    ['a string', secretText],
    ['an object', { message: secretText }],
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
  ])('gives a fixed word for %s', (_label, value) => {
    expect(describeCloseOutError(value)).toBe('NonError');
  });

  it('survives a getter that throws', () => {
    const error = new Error('x');
    Object.defineProperty(error, 'code', {
      get() {
        throw new Error(secretText);
      },
    });
    Object.defineProperty(error, 'cause', {
      get() {
        throw new Error(secretText);
      },
    });
    expect(describeCloseOutError(error)).toBe('Error');
  });
});

describe('classifyCurationResult', () => {
  it('drops a code that is not a known word of its field', () => {
    const text = word('sample-', 'value-1');
    expect(classifyCurationResult({ kind: 'gated', gate: text })).toMatchObject(
      {
        code: 'no-gate',
      },
    );
    expect(
      classifyCurationResult({ kind: 'stalled', reason: text }),
    ).toMatchObject({ code: 'no-reason' });
    expect(
      classifyCurationResult({
        kind: 'failed',
        reason: 'curator-error',
        observations: text,
      }),
    ).toMatchObject({ code: 'curator-error' });
    expect(
      classifyCurationResult({ kind: 'threw', stage: text }),
    ).toMatchObject({
      code: 'no-stage',
    });
  });

  it('keeps only closed-vocabulary codes', () => {
    expect(
      classifyCurationResult({ kind: 'gated', gate: 'in-flight' }),
    ).toEqual({ kind: 'gated', code: 'in-flight', error: null });
    expect(
      classifyCurationResult({ kind: 'stalled', reason: '/home/x text' }),
    ).toEqual({ kind: 'stalled', code: 'no-reason', error: null });
    expect(classifyCurationResult({ kind: 'threw', stage: 'pass' })).toEqual({
      kind: 'threw',
      code: 'pass',
      error: null,
    });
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
    expect([...parseDoneRefs(detail)]).toEqual([
      sessionRef('a'),
      sessionRef('c'),
    ]);
  });

  it('returns an empty set for no detail, an old detail or an empty list', () => {
    expect(parseDoneRefs(null).size).toBe(0);
    expect(parseDoneRefs('graded=1 reconciled=0').size).toBe(0);
    expect(parseDoneRefs('total=1 done= | stalled:x:y').size).toBe(0);
  });
});
