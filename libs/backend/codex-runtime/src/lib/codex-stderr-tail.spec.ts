import { CodexStderrTail, redactCodexDiagnostics, scrubActiveSecret } from './codex-stderr-tail';

describe('redactCodexDiagnostics — JSON colon form', () => {
  it('redacts a double-quoted "apiKey" value', () => {
    const out = redactCodexDiagnostics('{"apiKey":"private-json-key"}');
    expect(out).not.toContain('private');
    expect(out).toBe('{"apiKey":[REDACTED]}');
  });

  it('redacts an sk- prefixed "apiKey" value', () => {
    const out = redactCodexDiagnostics('{"apiKey":"sk-private-123"}');
    expect(out).not.toContain('private');
    expect(out).toContain('"apiKey":');
    expect(out).toContain('[REDACTED]');
  });

  it("redacts a single-quoted 'token' value with spaces around the colon", () => {
    const out = redactCodexDiagnostics("{'token': 'abc'}");
    expect(out).not.toContain('abc');
    expect(out).toBe("{'token': [REDACTED]}");
  });

  it('redacts api_key / api-key spellings and unquoted values', () => {
    const out = redactCodexDiagnostics(
      'api_key: private-a, "api-key" : private-b}',
    );
    expect(out).not.toContain('private');
  });

  it('keeps the login variant discriminator "type":"apiKey" exactly', () => {
    expect(redactCodexDiagnostics('{"type":"apiKey"}')).toBe(
      '{"type":"apiKey"}',
    );
  });

  it('redacts only the key value in a full account/login/start request', () => {
    const out = redactCodexDiagnostics(
      '{"method":"account/login/start","params":{"type":"apiKey","apiKey":"private-full"}}',
    );
    expect(out).toBe(
      '{"method":"account/login/start","params":{"type":"apiKey","apiKey":[REDACTED]}}',
    );
  });

  it('leaves unrelated keys that merely contain "token" untouched', () => {
    expect(redactCodexDiagnostics('{"max_tokens":5}')).toBe('{"max_tokens":5}');
  });
});

describe('CodexStderrTail', () => {
  it('redacts credentials across chunks before shortening the tail', () => {
    const tail = new CodexStderrTail();
    tail.append(Buffer.from('Authorization: Bear'));
    tail.append('er private-auth\nBearer private-bearer\nsk-private-key\n');
    tail.append(
      'api_key=private-api api-key="private quoted" token=private-token\n',
    );
    expect(tail.tail()).not.toMatch(/private/);
    expect(tail.tail()).toContain('[REDACTED]');
    expect(tail.tail(12)).not.toContain('private');
    expect(tail.tail(0)).toBe('');
  });

  it('redacts an unfinished quoted credential across reads', () => {
    const tail = new CodexStderrTail();
    tail.append('api_key="private value');
    expect(tail.tail()).not.toContain('private');
    expect(tail.tail()).not.toContain('value');
    tail.append(' continued"\nready');
    expect(tail.tail()).not.toContain('continued');
    expect(tail.tail()).toContain('ready');
  });

  it('drops oldest lines and bounds retained UTF-8 bytes', () => {
    const tail = new CodexStderrTail();
    tail.append('oldest\n');
    for (let i = 0; i < 75; i++) tail.append(`line-${i}\n`);
    expect(tail.tail()).not.toContain('oldest');
    expect(tail.tail()).not.toContain('line-0\n');
    expect(tail.tail()).toContain('line-74');
    expect(tail.tail().split('\n').length).toBeLessThanOrEqual(50);
    for (let i = 0; i < 50; i++) tail.append(`${'é'.repeat(150)}\n`);
    expect(Buffer.byteLength(tail.tail())).toBeLessThanOrEqual(8192);
    expect(Buffer.byteLength(tail.tail(31))).toBeLessThanOrEqual(31);
    expect(tail.tail()).not.toContain('\uFFFD');
  });

  it('discards an oversized line until newline without exposing a credential suffix', () => {
    const tail = new CodexStderrTail();
    tail.append('Authorization: ');
    tail.append('private'.repeat(2000));
    tail.append('private-suffix');
    expect(tail.tail()).not.toContain('private');
    tail.append('\nrecovered');
    expect(tail.tail()).toContain('recovered');
    expect(Buffer.byteLength(tail.tail())).toBeLessThanOrEqual(8192);
  });

  it('decodes fragmented UTF-8 Buffer chunks', () => {
    const tail = new CodexStderrTail();
    const bytes = Buffer.from('é');
    tail.append(bytes.subarray(0, 1));
    tail.append(bytes.subarray(1));
    expect(tail.tail()).toBe('é');
  });
});

describe('active Codex API secret', () => {
  it('scrubs literal matches before pattern redaction', () => {
    const value = 'prefix.sk-test$[x]suffix';
    expect(scrubActiveSecret(value + value, value)).toBe('[REDACTED][REDACTED]');
    expect(redactCodexDiagnostics(value, value)).toBe('[REDACTED]');
    expect(scrubActiveSecret('unchanged', '')).toBe('unchanged');
  });

  it('withholds every possible split, including UTF-8 and embedded newlines', () => {
    const secret = 'SENTINEL_KEY_9f8a7b🟢\nend';
    const bytes = Buffer.from(secret);
    for (let split = 1; split < bytes.length; split++) {
      const tail = new CodexStderrTail(secret);
      tail.append(bytes.subarray(0, split));
      expect(tail.tail()).toBe('');
      expect(JSON.stringify(tail)).not.toContain('SENTINEL');
      tail.append(bytes.subarray(split));
      expect(tail.tail()).toBe('[REDACTED]');
      expect(tail.tail(4)).toBe('TED]');
    }
  });

  it('scrubs before enforcing line and byte limits', () => {
    const tail = new CodexStderrTail();
    const secret = 's'.repeat(9000) + '\n'.repeat(60) + 'end';
    tail.setActiveSecret(secret);
    tail.append('before ' + secret + ' after');
    expect(tail.tail()).toBe('before [REDACTED] after');
  });
});
