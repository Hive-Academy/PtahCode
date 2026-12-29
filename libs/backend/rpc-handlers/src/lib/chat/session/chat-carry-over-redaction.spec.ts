import { redactKnownSecrets } from './chat-carry-over-redaction';

describe('redactKnownSecrets', () => {
  // Every secret holds this marker, so a leak of a part of it shows.
  const S = 'hunter2';

  it.each([
    ['a JSON password', `{"password": "${S}"}`],
    ['a compact JSON key', `{"api_key":"${S}"}`],
    ['a JSON access token', `{"access_token": "ya29.${S}"}`],
    ['escaped JSON', `{"body":"{\\"password\\":\\"${S}\\"}"}`],
    [
      'an escaped quote inside escaped JSON',
      `{\\"password\\":\\"a\\\\\\"b ${S}\\"}`,
    ],
    ['an escaped quote inside a value', `{"password": "a\\"b ${S}"}`],
    ['a value with spaces', `password = 'one two ${S}'`],
    ['an AWS secret key', `AWS_SECRET_ACCESS_KEY=${S}`],
    ['SECRET_KEY', `SECRET_KEY=${S}`],
    ['access_key', `access_key: ${S}`],
    ['a signing key', `SIGNING_KEY=${S}`],
    ['an encryption key', `encryptionKey: '${S}'`],
    ['a private key name', `"private_key": "${S}"`],
    ['a passphrase', `passphrase: ${S}`],
    ['passwd', `passwd=${S}`],
    ['pwd', `pwd=${S}`],
    ['db_pass', `DB_PASS=${S}`],
    ['a camelCase name', `awsSecretAccessKey = "${S}"`],
    ['an abbreviation in front', `DBPassword: ${S}`],
    ['an environment suffix', `API_KEY_PROD=${S}`],
    ['a typed declaration', `password: string = "${S}"`],
    ['a Go assignment', `dbPassword := "${S}"`],
    ['a value on the next line', `password:\n  ${S}`],
    [
      'a name without a value before the next one',
      `secretKey=\npassword = ${S}`,
    ],
    ['an option', `mysql --password ${S} -h db`],
    ['an option with a prefix', `run --db-password "${S} x"`],
    ['an option in an array', `["--token", "${S}"]`],
    ['a Stripe live key', `sk_live_${S}ABCDEF`],
    ['a Stripe restricted key', `rk_live_${S}ABCDEF`],
    ['an npm token', `npm_${S}abcdefghijklmnopqrstuvwxyz012`],
    ['a Cookie header', `Cookie: theme=dark; sid=${S}`],
    ['a Set-Cookie header', `Set-Cookie: sid=${S}; HttpOnly`],
    [
      'a cookie as an object key',
      `{"set-cookie": ["a=1; Path=/", "sid=${S}"]}`,
    ],
    ['a Basic header as an object key', `{"Authorization": "Basic ${S}"}`],
    ['a URL key', `https://x.dev/v1?alt=json&key=${S}`],
    ['the first URL parameter', `https://x.dev/v1?key=${S}&alt=json`],
    ['a whole env value', `PASSWORD=abc;x,y&${S}`],
    ['a whole exported env value', `export DB_PASSWORD=a;b,${S}&c`],
    ['an indented env value', `  API_KEY=a;${S}`],
    ['code on an env-style line', `API_TOKEN=getToken('${S}')`],
    ['SECRET_KEY_BASE', `SECRET_KEY_BASE=${S}`],
    ['API_KEY_PRIMARY', `API_KEY_PRIMARY: ${S}`],
    ['NPM_AUTH', `NPM_AUTH: ${S}`],
    ['a quoted pass key', `{"user":"ann","pass": "${S}"}`],
    ['an escaped pass key', `{\\"pass\\":\\"${S}\\"}`],
    ['an Azure key header', `Ocp-Apim-Subscription-Key: ${S}`],
    ['a YAML block scalar', `password: |\n  a\n\n  ${S}\nuser: ann`],
    [
      'a folded YAML block scalar',
      `  - api_key: >-\r\n      a\r\n      ${S}\r\n`,
    ],
    ['a YAML name and value pair', `- name: DB_PASSWORD\n  value: ${S} x`],
    [
      'a YAML name and block value',
      `- name: DB_PASSWORD\n  value: |\n    a\n    ${S}`,
    ],
    ['a JSON name and value pair', `{"name": "API_KEY", "value": "${S}"}`],
    ['curl -u', `curl -s https://x.dev/a?b&c -u ann:${S} -o out`],
    ['curl -u over two lines', `curl -s https://x.dev \\\n  -u "ann:a ${S}"`],
    ['docker login -p', `docker login -u ann -p ${S} ghcr.io`],
    ['sshpass', `sshpass -p '${S}' ssh ann@host`],
    ['mysql -p', `mysql -uroot -p${S} db`],
    ['aws configure set', `aws configure set aws_secret_access_key ${S}`],
    [
      'aws configure set with a profile',
      `aws configure set profile.a.aws_session_token ${S}`,
    ],
    ['a Hugging Face token', `hf_${S}abcdefghijklmnopqrstuvwxyz`],
    ['a SendGrid key', `SG.${S}abcdefghijklmno.${S}abcdefghijklmnopqrstuvwxyz`],
    ['a Slack webhook', `https://hooks.slack.com/services/T000/B000/${S}`],
    ['a URL password with an @', `https://ann:p@ss@${S}@host.dev/x`],
    ['a fallback literal', `const a = process.env.API_KEY || "${S}";`],
    [
      'a nullish fallback literal',
      `const a = process.env['API_KEY'] ?? '${S}';`,
    ],
    ['a JWT', `eyJhbGciOi.eyJzdWIi${S}.c2ln`],
    ['a literal given to a call', `const token = await decode('${S}');`],
    ['a compared literal', `if (password === '${S}') {}`],
    ['an unquoted value with dots and digits', `api_token: ya29.${S}`],
    // Built from parts, so that a secret scanner does not report this line.
    ['a value that starts like a keyword', ['password', `new-${S}`].join(': ')],
    ['the end of a cut key block', `${S}/abc=\n-----END PRIVATE KEY-----`],
  ])('redacts %s', (_label, text) => {
    const result = redactKnownSecrets(text);
    expect(result).toContain('[REDACTED]');
    expect(result).not.toContain(S);
  });

  it('keeps the text around a value', () => {
    expect(
      redactKnownSecrets(`{"user":"ann","password":"${S}","port":5432}`),
    ).toBe('{"user":"ann","password":[REDACTED],"port":5432}');
    expect(redactKnownSecrets(`GET /v1?key=${S}&alt=json now`)).toBe(
      'GET /v1?key=[REDACTED]&alt=json now',
    );
    expect(redactKnownSecrets(`GET /v1?token=${S}&alt=json now`)).toBe(
      'GET /v1?token=[REDACTED]&alt=json now',
    );
    expect(
      redactKnownSecrets(
        `spec:\n  password: |\n    a\n    ${S}\n  user: ann\n`,
      ),
    ).toBe('spec:\n  password: [REDACTED]\n    [REDACTED]\n  user: ann\n');
    expect(redactKnownSecrets('PASSWORD=abc;x,y&z\nexport API_KEY=a;b c')).toBe(
      'PASSWORD=[REDACTED]\nexport API_KEY=[REDACTED] c',
    );
  });

  it.each([
    'tokens: 512',
    '{"max_tokens": 512, "token_count": 3}',
    'pass: 3, fail: 0',
    'the password is required',
    'author: Ann, authors: 2',
    'secretary: Bob',
    'cookie: a small text file',
    'PWD=/home/ann/repo',
    'keyboard: qwerty, key: value',
    'Commit 3f9a1c2e7b4d5a6f8e9d0c1b2a3f4e5d6c7b8a9f touched src/lib/token/password.ts.',
    'https://x.dev/list?page=2&sort=name',
    'const token = await this.getToken()',
    'const token = this.tokens.next;',
    'const { token } = config; use({ token: config.token, a: 1 });',
    'interface A { token: string; secret?: string | undefined; password: null }',
    'const schema = z.object({ secret: z.string(), apiKey: z.string().min(1) });',
    "export const TOKEN = Symbol.for('Logger');",
    "const token = process.env['API_KEY'];",
    'const token = Symbol.for(',
    'if (token === expected) return;',
    'if (token === undefined || password === null) return;',
    'let token: Promise<string>;',
    'const secret = new Secret(input);',
    '{"passed": 3, "pass": 3}',
    '- name: LOG_LEVEL\n  value: debug',
    'docker run -p 8080:80 image',
    'docker login ghcr.io && docker run -p 8080:80 image',
    'mysql -u root -p shop',
    'git clone git@github.com:a/b.git',
  ])('leaves %s alone', (text) => {
    expect(redactKnownSecrets(text)).toBe(text);
  });

  it.each([
    ['joined segments', 'ab-'],
    ['option prefixes', '--ab-'],
    ['dashes', '-'],
    ['names without a value', 'password '],
    ['joined names', 'secret_'],
    ['camelCase names', 'aPassword'],
    ['names and line breaks', 'password:\n'],
    ['open quotes', 'password="'],
    ['escaped open quotes', 'password=\\"'],
    ['backslashes', '\\'],
    ['a value of backslashes', 'password="\\\\'],
    ['cookies without a value', 'cookie:'],
    ['typed declarations', 'password:a '],
    ['key blocks', '-----BEGIN PRIVATE KEY'],
    ['base64', 'Ab1+'],
    ['spaces', ' '],
    ['JWT starts', 'eyJ-'],
    ['JWT headers', `${'eyJ-'.repeat(200)}.${'a'.repeat(4_000)} `],
    ['curl commands', 'curl '],
    ['mysql commands', 'mysql '],
    ['docker logins', 'docker login '],
    ['block scalars', 'password: |\n '],
    ['named items', 'name: password\n'],
    ['member access', 'a.'],
    ['open calls', 'token: a('],
    ['URL passwords', 'a@'],
    ['URLs with passwords', 'x://a@'],
    ['fallbacks', 'API_KEY || '],
    ['env lines', 'A_PASSWORD='],
    ['capitals', 'A_'],
    ['SendGrid starts', 'SG.aaaaaaaaaa'],
  ])('stays linear on a long run of %s', (_label, unit) => {
    const text = `password: ${unit.repeat(Math.ceil(400_000 / unit.length))}`;
    const started = performance.now();
    redactKnownSecrets(text);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
