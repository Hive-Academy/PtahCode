import { REDACTED, redactSecrets } from './redact-secrets';

/**
 * The rules of `redactSecrets` before the camelCase, typed-assignment and
 * abbreviation rules were added, copied unchanged. The invariant test below
 * checks that every value this version redacts is still redacted.
 */
const referenceRedact: (text: string) => string = (() => {
  const REDACTED = '[REDACTED]';

  const KEY_NAMES = [
    'api[_-]?key',
    'x-api-key',
    'access[_-]?token',
    'refresh[_-]?token',
    'auth[_-]?token',
    'session[_-]?token',
    'id[_-]?token',
    'token',
    'client[_-]?secret',
    'secret',
    'password',
    'passwd',
    'pwd',
    'private[_-]?key',
  ].join('|');

  /**
   * A credential name inside a longer identifier: `GITHUB_TOKEN`,
   * `OPENAI_API_KEY`, `client_secret_value`. Extra segments are allowed only
   * when `_` or `-` separates them, so `author` and `tokens` stay ordinary
   * words. The look-around keeps the match linear, and the suffix is bounded.
   */
  const KEY_PATTERN = `(?<![A-Za-z0-9])(?:${KEY_NAMES})(?:[_-][A-Za-z0-9_-]{0,64})?(?![A-Za-z0-9])`;

  /** Ordered: the structural rules run before the token-shape rules. */
  const RULES: ReadonlyArray<{
    readonly pattern: RegExp;
    readonly replace: string;
  }> = [
    // Credentials in a URL authority: `https://user:pass@host`, `https://token@host`.
    // The scheme length is bounded so a long word cannot backtrack quadratically.
    {
      pattern: /\b([a-z][a-z0-9+.-]{0,31}:\/\/)[^\s/?#@]+@/gi,
      replace: `$1${REDACTED}@`,
    },
    // `Authorization: Bearer abc`, `proxy-authorization=Basic abc`.
    {
      pattern:
        /(\b(?:proxy-)?authorization\b["']?\s*[:=]\s*["']?)(?:(?:bearer|basic|token|digest)\s+)?[^\s,;'"]+/gi,
      replace: `$1${REDACTED}`,
    },
    // A bare `Bearer abc` scheme outside a header.
    {
      pattern: /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
      replace: `$1${REDACTED}`,
    },
    // A quoted value, through its closing quote (it may hold spaces or escaped
    // quotes): `"password": "alpha beta"`, `token='a b'`. An unterminated
    // quote redacts to the end of the text. The two branches are disjoint, so
    // the repetition is linear.
    {
      pattern: new RegExp(
        `(${KEY_PATTERN}["']?\\s*[:=]\\s*)(["'])(?:(?!\\2)[^\\\\]|\\\\[\\s\\S])*\\2?`,
        'gi',
      ),
      replace: `$1$2${REDACTED}$2`,
    },
    // An unquoted value: `api_key=abc`, `token: abc`.
    {
      pattern: new RegExp(
        `(${KEY_PATTERN}["']?\\s*[:=]\\s*)(?!["'])[^\\s&,;'"]+`,
        'gi',
      ),
      replace: `$1${REDACTED}`,
    },
    // Provider token prefixes (OpenAI/Anthropic, GitHub, Slack, AWS, Google, GitLab).
    {
      pattern:
        /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})/g,
      replace: REDACTED,
    },
    // JSON Web Tokens.
    {
      pattern: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
      replace: REDACTED,
    },
    // Long hex runs (keys, digests).
    { pattern: /\b[0-9a-f]{32,}\b/gi, replace: REDACTED },
    // Long base64 / base64url runs that mix digits, upper and lower case.
    {
      pattern:
        /(?<![A-Za-z0-9+/_-])(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{32,}={0,2}/g,
      replace: REDACTED,
    },
  ];

  /** Returns `text` with credential-shaped substrings replaced by `[REDACTED]`. */
  function redactSecrets(text: string): string {
    let result = text;
    for (const rule of RULES) {
      result = result.replace(rule.pattern, rule.replace);
    }
    return result;
  }
  return redactSecrets;
})();

describe('redactSecrets', () => {
  describe('camelCase, abbreviation and typed assignments', () => {
    it.each([
      ["dbPassword = 'SENTINELhunter'", 'SENTINELhunter'],
      ['const smtpPassword: string = "SENTINELhunter"', 'SENTINELhunter'],
      ['stripeSecret := "SENTINELplain"', 'SENTINELplain'],
      ["password: string = 'SENTINELhunter'", 'SENTINELhunter'],
      ['let apiToken: string | null = "abc def"', 'abc def'],
      ['let apiKey: Map<string, number> = "abc def"', 'abc def'],
      ['let password: &str = "SENTINELghi"', 'SENTINELghi'],
      ['githubToken=SENTINELabc', 'SENTINELabc'],
      ['const dbPassword: string="SENTINELhunter"', 'SENTINELhunter'],
      ['token: string|null="SENTINEL value"', 'SENTINEL value'],
      ['let apiKey: string="SENTINELabc"', 'SENTINELabc'],
      ["awsSecretAccessKey = 'SENTINELabc'", 'SENTINELabc'],
      ['AWS_SECRET_ACCESS_KEY=SENTINELabc', 'SENTINELabc'],
      ["DBPassword = 'SENTINELhunter'", 'SENTINELhunter'],
      ['const APIToken: string = "SENTINELabc"', 'SENTINELabc'],
    ])('redacts the value in %s', (input, value) => {
      const out = redactSecrets(input);
      expect(out).not.toContain(value);
      expect(out).toContain(REDACTED);
    });

    it.each([
      ["dbPassword = 'SENTINELhunter'", `dbPassword = '${REDACTED}'`],
      ['stripeSecret = "SENTINELplain"', `stripeSecret = "${REDACTED}"`],
      [
        'AWS_SECRET_ACCESS_KEY=SENTINELabc',
        `AWS_SECRET_ACCESS_KEY=${REDACTED}`,
      ],
      ["DBPassword = 'SENTINELhunter'", `DBPassword = '${REDACTED}'`],
    ])('replaces only the value in %s', (input, expected) => {
      expect(redactSecrets(input)).toBe(expected);
    });
  });

  describe('compound credential names', () => {
    it.each([
      'secretKey',
      'clientSecretKey',
      'stripeSecretKey',
      'jwtSecretKey',
      'secretAccessKey',
      'accessKeyId',
      'awsAccessKeyId',
      'signingKey',
      'dataEncryptionKey',
      'sshPassphrase',
      'dbPass',
      'myDbPass',
      'dbpassword',
      'smtpPass',
      'SECRET_KEY',
      'AWS_ACCESS_KEY_ID',
      'DB_PASS',
      'secret_key',
    ])('redacts every assignment form of %s', (name) => {
      for (const input of [
        `${name} = "hunter2value"`,
        `${name}: 'hunter2value'`,
        `"${name}": "hunter2value"`,
        `${name}=hunter2value`,
        `const ${name}: string = "hunter2value"`,
        `${name} := "hunter2value"`,
      ]) {
        expect(redactSecrets(input)).not.toContain('hunter2value');
      }
    });

    it.each([
      'pass = 3',
      'firstPass = true',
      'bypass: "x"',
      'compass = "north"',
      'userPassed = true',
      'keyboard = "qwerty"',
      'primaryKey: "id"',
      'secretKeys = 4',
      'accessKeyIdentifierLength = 20',
    ])('keeps %s unchanged', (input) => {
      expect(redactSecrets(input)).toBe(input);
    });
  });

  describe('ordinary words', () => {
    it.each([
      'author = "ada"',
      'tokens = 12',
      'tokenizer = "bpe"',
      'maxTokens = 4096',
      'const passwordField = "x"',
      'secretary: "Ada"',
      'const TheSecretary = "Ada"',
      'DBPasswordField = "x"',
      'MAXTOKENS = 4096',
      'mytoken=value',
    ])('keeps %s unchanged', (input) => {
      expect(redactSecrets(input)).toBe(input);
    });
  });

  describe('invariant: every value the original rules redact stays redacted', () => {
    const SENTINEL = 'SENTINEL';
    const table: ReadonlyArray<readonly [string, string]> = [
      ['Authorization: Bearer SENTINELtoken', 'SENTINELtoken'],
      ['authorization=Basic dXNlcjpwYXNz', 'dXNlcjpwYXNz'],
      ['sent bearer SENTINEL.abc.def', SENTINEL],
      ['GET /v1?api_key=SENTINEL&q=1', SENTINEL],
      ['token=SENTINEL failed', SENTINEL],
      ['{"password": "SENTINEL"}', SENTINEL],
      ['{"password":"alpha SENTINEL beta"}', 'beta'],
      ['{ "client_secret" : "one two SENTINEL" }', 'two SENTINEL'],
      ["token='SENTINEL and more'", 'and more'],
      ['{"password":"a\\"b SENTINEL c"}', 'SENTINEL c'],
      ['api_key="SENTINEL never closed', 'never closed'],
      ['env GITHUB_TOKEN=SENTINEL set', SENTINEL],
      ['OPENAI_API_KEY: SENTINEL', SENTINEL],
      ['DB_PASSWORD=SENTINEL', SENTINEL],
      ['client_secret_value=SENTINEL', SENTINEL],
      ['{"MY-API-KEY": "SENTINEL x"}', 'SENTINEL x'],
      ['clone https://alice:SENTINEL@example.com/repo.git', SENTINEL],
      ['fetch https://SENTINEL@github.com/x', SENTINEL],
      ['token: SENTINEL =x', 'SENTINEL'],
      ['msg="password: foo value x=" token="SENTINEL"', 'SENTINEL'],
      ["note='use token :=' password: 'alpha SENTINEL'", 'alpha SENTINEL'],
      ['msg="password: x token :=" token="SENTINEL"', 'SENTINEL'],
      ["password: a for user=' token='alpha SENTINEL'", 'alpha SENTINEL'],
      ['api_key: b=" secret: SENTINEL"', 'SENTINEL'],
      ['print("password: u + y); api_key=SENTINEL', 'SENTINEL'],
      ["token: foo = 'x' other_token: 'SENTINEL'", 'SENTINEL'],
      ['password=SENTINEL => y', 'SENTINEL'],
      ['password: SENTINEL => y', 'SENTINEL'],
      ['password = SENTINEL == y', 'SENTINEL'],
      ['secret==SENTINEL', 'SENTINEL'],
      ['name==SENTINEL token=SENTINELxyz', 'SENTINELxyz'],
      ["password: 'SENTINEL' = 'x'", 'SENTINEL'],
      ['PASSWORD=SENTINELvalue', 'SENTINELvalue'],
      ['Password: SENTINELvalue', 'SENTINELvalue'],
      ['TOKEN=SENTINELvalue', 'SENTINELvalue'],
      ['Api_Key: SENTINELvalue', 'SENTINELvalue'],
      ['x-api-key: SENTINELvalue', 'SENTINELvalue'],
      ['X-API-KEY=SENTINELvalue', 'SENTINELvalue'],
      ['"secret": SENTINELvalue,', 'SENTINELvalue'],
      ["pwd='SENTINEL value'", 'SENTINEL value'],
      ['private_key = SENTINELvalue', 'SENTINELvalue'],
      ['id-token: SENTINELvalue', 'SENTINELvalue'],
      ['url?access_token=SENTINELvalue&x=1', 'SENTINELvalue'],
    ];

    it.each(table)('keeps redacting the value in %s', (input, value) => {
      // The table is valid only where the original rules redact the value.
      expect(referenceRedact(input)).not.toContain(value);
      expect(redactSecrets(input)).not.toContain(value);
    });

    it('redacts more, not less, than the original rules on every input', () => {
      const marks = (text: string): number => text.split(REDACTED).length - 1;
      for (const [input] of table) {
        expect(marks(redactSecrets(input))).toBeGreaterThanOrEqual(
          marks(referenceRedact(input)),
        );
      }
    });
  });

  it('stays fast on long inputs', () => {
    const inputs = [
      `dbPassword${' '.repeat(50_000)}`,
      `password:${' string'.repeat(20_000)}`,
      `token${'a'.repeat(100_000)}`,
      `x${'Password:'.repeat(20_000)}`,
      `password: ${'a|'.repeat(50_000)}`,
      `${'AB'.repeat(50_000)}Password`,
      `x${'Secret_'.repeat(20_000)}`,
      `x${'DbPass'.repeat(20_000)}`,
      `x${'AccessKeyId'.repeat(20_000)}`,
      `password: ${'a '.repeat(50_000)}`,
      `dbPassword: ${'<K, V>'.repeat(20_000)}`,
      `${'dbPassword: T '.repeat(10_000)}`,
      `password: x = ${"'".repeat(1)}${'y '.repeat(50_000)}`,
    ];
    const start = Date.now();
    for (const input of inputs) {
      redactSecrets(input);
    }
    expect(Date.now() - start).toBeLessThan(2000);
  });

  it.each([
    'secretKey=\npassword = SENTINEL',
    'token:\n  password: SENTINEL',
    'dbPassword=\r\nstripeSecret = SENTINEL',
    'SECRET_KEY=\nGITHUB_TOKEN=SENTINEL',
    '"secretKey":\n"password": "SENTINEL"',
    'accessKey=\n\npassphrase=\napiKey=SENTINEL',
    'secretKey=\nconfig.password = SENTINEL',
    'secretKey=\nspring.datasource.password = SENTINEL',
    'token:\n  "db.password": "SENTINEL"',
    'secretKey=\n/app/prod/password = SENTINEL',
    'secretKey=\n$env:DB_PASSWORD = SENTINEL',
  ])('redacts the assignment after an empty one: %j', (input) => {
    expect(redactSecrets(input)).not.toContain('SENTINEL');
  });

  it.each([
    'password:\n  SENTINEL',
    'password:\n  SENTINEL==',
    'secretKey:\n  "SENTINEL"',
    'password:\n  "SENTINEL.token=xyz"',
    "password:\n  'SENTINEL.token: xyz'",
    'dbPassword=\n"/SENTINEL/password=xyz and SENTINEL"',
    'password:\n  SENTINEL.token=xyz',
    'password:\n  xyz.token=SENTINEL',
    'dbPassword:\n  SENTINEL/password: xyz',
    'password:\n  token_SENTINEL=xyz',
    'password:\n  SENTINEL.token=',
    'secretKey=\npassword=\nSENTINEL.token=xyz',
    'secretKey=\r\n\r\nSENTINEL.token=xyz',
    'secretKey=\nconfig.password=\n  SENTINEL',
  ])('still redacts a value on the next line: %j', (input) => {
    expect(redactSecrets(input)).not.toContain('SENTINEL');
  });

  it('stays linear on repeated empty assignments', () => {
    const start = Date.now();
    redactSecrets('secretKey=\n'.repeat(20_000));
    redactSecrets(`password=${'\n'.repeat(50_000)}`);
    redactSecrets(`password=\n${'a_'.repeat(50_000)}`);
    redactSecrets(`password=\n${'a.'.repeat(50_000)}`);
    redactSecrets('password=\na.token.'.repeat(10_000));
    redactSecrets('password=\na.token='.repeat(10_000));
    redactSecrets(`password=${' \n '.repeat(50_000)}`);
    redactSecrets(`password=\n"${'a.token'.repeat(20_000)}`);
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe('provider key shapes from the v2.1.5 release review', () => {
  // Fixtures are joined at run time: they are not real keys, and a literal
  // key shape would trip the push-protection scanner. Each body is short or
  // lowercase, so only the provider rule matches it, not the generic base64 rule.
  const fixtures: ReadonlyArray<readonly [string, string]> = [
    ['Stripe live key', ['sk', 'live', 'aB3dE5fG7hJ9kL1mN2pQ'].join('_')],
    ['Stripe restricted key', ['rk', 'test', 'aB3dE5fG7hJ9kL1mN2pQ'].join('_')],
    [
      'npm token',
      ['npm', 'abcdefghijklmnopqrstuvwxyz0123456789'.slice(0, 36)].join('_'),
    ],
    [
      'SendGrid key',
      [
        'SG',
        'abcdefghijklmnopqrstuv',
        'abcdefghijklmnopqrstuvwxyz0123456789abcdefg',
      ].join('.'),
    ],
  ];

  it.each(fixtures)('redacts the %s', (_label, secret) => {
    expect(redactSecrets(`see ${secret} here`)).toBe(`see ${REDACTED} here`);
  });
});

describe('PEM private keys', () => {
  // Joined at run time: a literal key block would trip the push-protection
  // scanner. The short body lines match no other rule.
  const marker = (edge: 'BEGIN' | 'END', type: string): string =>
    ['-----', edge, ' ', type, '-----'].join('');
  const pem = (type: string, newline = '\n'): string =>
    [marker('BEGIN', type), 'bodyone', 'bodytwo+/==', marker('END', type)].join(
      newline,
    );
  /** What stays of a key block: its two fence lines around one marker. */
  const fenced = (type: string, newline = '\n'): string =>
    [marker('BEGIN', type), REDACTED, marker('END', type)].join(newline);
  const RSA = ['RSA', 'PRIVATE', 'KEY'].join(' ');
  const PLAIN = ['PRIVATE', 'KEY'].join(' ');

  it.each([
    RSA,
    PLAIN,
    `EC ${PLAIN}`,
    `ENCRYPTED ${PLAIN}`,
    `OPENSSH ${PLAIN}`,
    `PGP ${PLAIN} BLOCK`,
  ])('redacts the body of a %s block and keeps its fence lines', (type) => {
    expect(redactSecrets(`before\n${pem(type)}\nafter`)).toBe(
      `before\n${fenced(type)}\nafter`,
    );
    expect(redactSecrets(`before\r\n${pem(type, '\r\n')}\r\nafter`)).toBe(
      `before\r\n${fenced(type, '\r\n')}\r\nafter`,
    );
  });

  it.each(['    ', '> ', '+', ' * '])(
    'redacts a block whose lines start with "%s"',
    (prefix) => {
      expect(
        redactSecrets(`a\n${prefix}${pem(RSA, `\n${prefix}`)}\nafter`),
      ).toBe(
        `a\n${prefix}${marker('BEGIN', RSA)}\n${REDACTED}\n${prefix}${marker('END', RSA)}\nafter`,
      );
    },
  );

  it('redacts to the end of the text without an END line', () => {
    const open = `${marker('BEGIN', RSA)}\nbodyone\n\nbodytwo`;
    const cut = `before ${marker('BEGIN', RSA)}\n${REDACTED}`;
    expect(redactSecrets(`before ${open}`)).toBe(cut);
    expect(redactSecrets(`before ${open}\n-----END RSA PRIV`)).toBe(cut);
    expect(
      redactSecrets(`before ${open}\n${marker('END', 'CERTIFICATE')}\nrest`),
    ).toBe(cut);
  });

  it('changes nothing in a text that is redacted already', () => {
    for (const text of [pem(RSA), `${marker('BEGIN', RSA)}\nbodyone`]) {
      const once = redactSecrets(text);
      expect(redactSecrets(once)).toBe(once);
    }
  });

  it('redacts two blocks one by one', () => {
    expect(redactSecrets(`a\n${pem(RSA)}\nb\n${pem(PLAIN)}\nc`)).toBe(
      `a\n${fenced(RSA)}\nb\n${fenced(PLAIN)}\nc`,
    );
  });

  it('redacts a key in JSON text with escaped line breaks', () => {
    const json = JSON.stringify({ note: `${pem(PLAIN)}\n`, id: 'kept' });
    expect(json).toContain('\\nbodyone\\n');
    expect(redactSecrets(json)).toBe(
      `{"note":"${fenced(PLAIN, '')}\\n","id":"kept"}`,
    );
    expect(
      redactSecrets(JSON.stringify({ private_key: pem(PLAIN), id: 'kept' })),
    ).toBe(`{"private_key":"${REDACTED}","id":"kept"}`);
  });

  it('keeps certificates and public keys', () => {
    const text = `${pem('CERTIFICATE')}\n${pem('PUBLIC KEY')}`;
    expect(redactSecrets(text)).toBe(text);
  });

  it('keeps a certificate next to a redacted key', () => {
    for (const newline of ['\n', '\\n', ' ']) {
      const certificate = pem('CERTIFICATE', newline);
      expect(
        redactSecrets([certificate, pem(PLAIN, newline), 'end'].join(newline)),
      ).toBe(
        [
          certificate,
          fenced(PLAIN, newline === '\n' ? newline : ''),
          'end',
        ].join(newline),
      );
    }
  });

  it('stays fast on many BEGIN lines', () => {
    const start = Date.now();
    redactSecrets('-----BEGIN '.repeat(50_000));
    redactSecrets(`${marker('BEGIN', RSA)}\n`.repeat(20_000));
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
