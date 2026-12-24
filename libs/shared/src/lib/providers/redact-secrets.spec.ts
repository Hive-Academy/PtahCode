import { REDACTED, redactSecrets } from './redact-secrets';

describe('redactSecrets', () => {
  describe('camelCase and typed assignments', () => {
    it.each([
      ["dbPassword = 'hunter2abc'", `dbPassword = '${REDACTED}'`],
      [
        'const smtpPassword: string = "hunter2abc"',
        `const smtpPassword: string = "${REDACTED}"`,
      ],
      ['stripeSecret := "plainvalue1"', `stripeSecret := "${REDACTED}"`],
      ["password: string = 'hunter2abc'", `password: string = '${REDACTED}'`],
      [
        'let apiToken: string | null = "abc def"',
        `let apiToken: string | null = "${REDACTED}"`,
      ],
      ['githubToken=abc123xyz', `githubToken=${REDACTED}`],
      ['GITHUB_TOKEN=abc123xyz', `GITHUB_TOKEN=${REDACTED}`],
      [
        "awsSecretAccessKey = 'abc123xyz'",
        `awsSecretAccessKey = '${REDACTED}'`,
      ],
      ['AWS_SECRET_ACCESS_KEY=abc123xyz', `AWS_SECRET_ACCESS_KEY=${REDACTED}`],
      ["DBPassword = 'hunter2abc'", `DBPassword = '${REDACTED}'`],
      [
        'const APIToken: string = "abc123xyz"',
        `const APIToken: string = "${REDACTED}"`,
      ],
    ])('redacts only the value in %s', (input, expected) => {
      expect(redactSecrets(input)).toBe(expected);
    });

    it('keeps a value that ends with base64 padding whole', () => {
      expect(redactSecrets('password: abc==')).toBe(`password: ${REDACTED}`);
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
    ])('keeps %s unchanged', (input) => {
      expect(redactSecrets(input)).toBe(input);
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
    ];
    const start = Date.now();
    for (const input of inputs) {
      redactSecrets(input);
    }
    expect(Date.now() - start).toBeLessThan(2000);
  });
});
