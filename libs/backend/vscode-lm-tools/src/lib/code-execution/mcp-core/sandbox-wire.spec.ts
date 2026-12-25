import {
  MAX_CALL_FRAME_BYTES,
  MAX_DONE_FRAME_BYTES,
  MAX_ERROR_CHARS,
  MAX_LOG_CHARS,
  MAX_PATH_CHARS,
  SandboxProtocolError,
  encodeReplyFrame,
  encodeStartFrame,
  isApiKey,
  parseJsonText,
  parseProcessFrame,
} from './sandbox-wire';

describe('sandbox wire format', () => {
  describe('parseProcessFrame: call frames', () => {
    it('reads a well-formed call', () => {
      expect(parseProcessFrame('C\t7\tfiles.read\t["a.ts"]')).toEqual({
        type: 'call',
        id: 7,
        path: 'files.read',
        argsJson: '["a.ts"]',
      });
    });

    it('keeps tabs that belong to the arguments', () => {
      const frame = parseProcessFrame('C\t1\tx.y\t["a\\tb\t"]');
      expect(frame).toMatchObject({ type: 'call', argsJson: '["a\\tb\t"]' });
    });

    it.each([
      ['no fields', 'C\t'],
      ['no path', 'C\t1\t\t[]'],
      ['no arguments field', 'C\t1\tfiles.read'],
      ['a zero id', 'C\t0\tx\t[]'],
      ['a negative id', 'C\t-1\tx\t[]'],
      ['an id with letters', 'C\t1a\tx\t[]'],
      ['an id with 11 digits', 'C\t12345678901\tx\t[]'],
      ['a missing tab after the type', 'C1\tx\t[]'],
    ])('refuses %s', (_name, line) => {
      expect(() => parseProcessFrame(line)).toThrow(SandboxProtocolError);
    });

    it('refuses a path that is too long', () => {
      const path = 'a'.repeat(MAX_PATH_CHARS + 1);
      expect(() => parseProcessFrame(`C\t1\t${path}\t[]`)).toThrow(
        SandboxProtocolError,
      );
    });

    it('refuses arguments over the size limit before parsing them', () => {
      const args = '['.repeat(MAX_CALL_FRAME_BYTES + 1);
      expect(() => parseProcessFrame(`C\t1\tx\t${args}`)).toThrow(
        /call arguments too large/,
      );
    });

    it('counts bytes, not characters, against the size limit', () => {
      // 3 bytes per character: fewer characters than the limit, more bytes.
      const args = '\u20ac'.repeat(Math.floor(MAX_CALL_FRAME_BYTES / 2));
      expect(args.length).toBeLessThan(MAX_CALL_FRAME_BYTES);
      expect(() => parseProcessFrame(`C\t1\tx\t${args}`)).toThrow(
        /call arguments too large/,
      );
    });
  });

  describe('parseProcessFrame: log frames', () => {
    it('reads a log line and cuts it to the limit', () => {
      const message = 'm'.repeat(MAX_LOG_CHARS + 50);
      const frame = parseProcessFrame(`L\twarn\t${JSON.stringify(message)}`);
      expect(frame).toMatchObject({ type: 'log', level: 'warn' });
      expect((frame as { message: string }).message).toHaveLength(
        MAX_LOG_CHARS,
      );
    });

    it.each([
      ['an unknown level', 'L\tfatal\t"x"'],
      ['a message that is not JSON', 'L\tlog\tnot json'],
      ['a message that is not text', 'L\tlog\t{"a":1}'],
      ['no message', 'L\tlog'],
    ])('refuses %s', (_name, line) => {
      expect(() => parseProcessFrame(line)).toThrow(SandboxProtocolError);
    });
  });

  describe('parseProcessFrame: done frames', () => {
    it.each([
      ['undefined', '{"k":"u"}', { k: 'u' }],
      ['a string', '{"k":"s","v":"x"}', { k: 's', v: 'x' }],
      ['JSON text', '{"k":"j","v":"[1]"}', { k: 'j', v: '[1]' }],
      ['plain text', '{"k":"t","v":"1n"}', { k: 't', v: '1n' }],
      [
        'an error with code and name',
        '{"k":"e","m":"boom","c":"E_X","n":"TypeError"}',
        { k: 'e', m: 'boom', c: 'E_X', n: 'TypeError' },
      ],
    ])('reads %s', (_name, json, outcome) => {
      expect(parseProcessFrame(`D\t${json}`)).toEqual({
        type: 'done',
        outcome,
      });
    });

    it('drops an error code or name of a wrong shape', () => {
      expect(
        parseProcessFrame('D\t{"k":"e","m":"x","c":"bad code!","n":"1"}'),
      ).toEqual({ type: 'done', outcome: { k: 'e', m: 'x' } });
    });

    it.each([
      ['unknown kind', 'D\t{"k":"z"}'],
      ['a value that is not text', 'D\t{"k":"s","v":1}'],
      ['a missing value', 'D\t{"k":"j"}'],
      ['an array', 'D\t[]'],
      ['not JSON', 'D\t{'],
      ['an inherited kind', 'D\t{}'],
      ['an error without message', 'D\t{"k":"e"}'],
      [
        'an error message over the limit',
        `D\t{"k":"e","m":"${'x'.repeat(MAX_ERROR_CHARS + 1)}"}`,
      ],
    ])('refuses %s', (_name, line) => {
      expect(() => parseProcessFrame(line)).toThrow(SandboxProtocolError);
    });
  });

  it.each(['', 'X', 'Z\tx', 'R\t1\t{}', 'C', 'hello'])(
    'refuses the unknown frame %p',
    (line) => {
      expect(() => parseProcessFrame(line)).toThrow(SandboxProtocolError);
    },
  );

  describe('JSON text', () => {
    it('drops the __proto__ key at every depth', () => {
      const value = parseJsonText(
        '{"a":{"__proto__":{"polluted":true},"b":1},"__proto__":{"x":1}}',
      ) as Record<string, unknown>;
      expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(value, '__proto__')).toBe(
        false,
      );
      expect(value).toEqual({ a: { b: 1 } });
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    });

    it.each([
      [
        'a key spelled with escapes',
        '{"\\u005f\\u005fproto\\u005f\\u005f":{"x":1},"b":1}',
      ],
      ['a key with one escape', '{"__pro\\u0074o__":{"x":1},"b":1}'],
      ['a key in a nested value', '{"a":[{"\\u005f_proto__":{"x":1}}],"b":1}'],
      ['a literal key', '{"__proto__":{"x":1},"b":1}'],
    ])('drops %s', (_name, text) => {
      const value = parseJsonText(text) as Record<string, unknown>;
      expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(value, '__proto__')).toBe(
        false,
      );
      expect(JSON.stringify(value)).not.toContain('"x":1');
    });

    it('parses text without a risky key as plain JSON', () => {
      const text = JSON.stringify({
        a: [1, 'two\\n', { b: null }],
        c: 'proto',
      });
      expect(parseJsonText(text)).toEqual(JSON.parse(text));
    });
  });

  describe('frames the host writes', () => {
    it('has no raw line break inside a frame', () => {
      const start = encodeStartFrame({
        src: 'a\nb\r\nc\u2028',
        shape: '{}',
        timeoutMs: 5,
      });
      expect(start.endsWith('\n')).toBe(true);
      expect(start.slice(0, -1)).not.toMatch(/[\n\r]/);
      expect(encodeReplyFrame(3, '{"ok":true}')).toBe('R\t3\t{"ok":true}\n');
    });
  });

  describe('api keys', () => {
    it.each(['files', 'read2', '_x', '$y'])('accepts %s', (key) => {
      expect(isApiKey(key)).toBe(true);
    });
    it.each(['', '1a', 'a.b', 'a b', 'a-b', '__proto__', '0'])(
      'refuses %p',
      (key) => {
        expect(isApiKey(key)).toBe(false);
      },
    );
  });
  describe('result frame size', () => {
    it('refuses a result frame over the byte limit before parsing it', () => {
      // 2 bytes per character: fewer characters than the limit, more bytes.
      const text = '\u00e9'.repeat(Math.floor(MAX_DONE_FRAME_BYTES / 2) + 1);
      expect(text.length).toBeLessThan(MAX_DONE_FRAME_BYTES);
      expect(() => parseProcessFrame(`D\t${text}`)).toThrow(/result too large/);
    });

    it('accepts a result frame that is small', () => {
      expect(parseProcessFrame('D\t{"k":"u"}')).toEqual({
        type: 'done',
        outcome: { k: 'u' },
      });
    });
  });
});
