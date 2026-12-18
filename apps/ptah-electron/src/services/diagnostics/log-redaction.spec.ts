import { REDACTED, isSecretFieldName, redactSecrets } from './log-redaction';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';

describe('redactSecrets /auth path', () => {
  it('masks a 43-character /auth token and leaves a shorter segment', () => {
    const text = `listening http://localhost:51820/auth/${TOKEN}/workspace/%2Fws Bearer ${TOKEN}`;
    const redacted = redactSecrets(text);
    expect(redacted).not.toContain(TOKEN);
    expect(redacted).toContain(`/auth/${REDACTED}/workspace/%2Fws`);
    expect(redacted).toContain(`Bearer ${REDACTED}`);
  });

  it('does not mask an /auth segment that is not 43 characters', () => {
    const text = 'http://localhost:51820/auth/short/workspace/x';
    expect(redactSecrets(text)).toBe(text);
  });
});

// #1715 B15: provider names are redacted by name, the route keeps its host.
describe('redactSecrets provider env names', () => {
  const SENTINEL = 'B15SENTINEL0123456789abcdef';

  it.each([
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'OPENAI_API_KEY',
    'GROQ_API_KEY',
    'CURSOR_API_KEY',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
  ])('masks %s=value and the JSON field form', (name) => {
    const text = `env ${name}=${SENTINEL} {"${name}":"${SENTINEL}"} ${name.toLowerCase()}: ${SENTINEL}`;
    const redacted = redactSecrets(text);
    expect(redacted).not.toContain(SENTINEL);
    expect(redacted).toContain(`${name}=${REDACTED}`);
  });

  it('keeps only the host of ANTHROPIC_BASE_URL', () => {
    const text = `ANTHROPIC_BASE_URL=https://u:${SENTINEL}@gw.example.com:8443/v1 {"ANTHROPIC_BASE_URL":"https://gw.example.com/p?k=${SENTINEL}"}`;
    const redacted = redactSecrets(text);
    expect(redacted).not.toContain(SENTINEL);
    expect(redacted).not.toContain('8443');
    expect(redacted).toContain('ANTHROPIC_BASE_URL=[host gw.example.com]');
    expect(redacted).toContain('"ANTHROPIC_BASE_URL":"[host gw.example.com]"');
  });

  it.each([
    ["ANTHROPIC_API_KEY='abc123SECRET'", "ANTHROPIC_API_KEY='[REDACTED]'"],
    ["export ANTHROPIC_BASE_URL='https://u:k@host'", "export ANTHROPIC_BASE_URL='[host host]'"],
    ['ANTHROPIC_BASE_URL=https://h/p?a=1&k=SECRET#x,y;z', 'ANTHROPIC_BASE_URL=[host h]'],
    [String.raw`CLAUDE_CONFIG_DIR="C:\Users\dev\My Configs\.claude"`, 'CLAUDE_CONFIG_DIR="[REDACTED]"'],
    ["ANTHROPIC_API_KEY=\"\"'private-credential' env", 'ANTHROPIC_API_KEY=[REDACTED] env'],
    [String.raw`ANTHROPIC_API_KEY=abc\ def rest`, 'ANTHROPIC_API_KEY=[REDACTED] rest'],
    ["ANTHROPIC_BASE_URL='https://'gw.example/path", 'ANTHROPIC_BASE_URL=[host gw.example]'],
    ['ANTHROPIC_API_KEY:\nnext', 'ANTHROPIC_API_KEY:\nnext'],
    ['password:\n  my-credential-value', 'password:\n  [REDACTED]'],
    ['Failed to refresh token:\n    at refresh (auth.js:1:1)', 'Failed to refresh token:\n    at refresh (auth.js:1:1)'],
    ["ANTHROPIC_API_KEY=abc'def rest\nnext line", 'ANTHROPIC_API_KEY=[REDACTED] rest\nnext line'],
    [JSON.stringify({ CODEX_HOME: 'before"after' }), '{"CODEX_HOME":"[REDACTED]"}'],
  ])('redacts the complete assignment in %s', (input, expected) => {
    expect(redactSecrets(input)).toBe(expected);
  });

  it('leaves tier model ids and unrelated names readable', () => {
    const text = 'ANTHROPIC_DEFAULT_SONNET_MODEL=claude-sonnet-x PATH=/usr/bin';
    expect(redactSecrets(text)).toBe(text);
  });

  it('treats provider route and config names as secret fields', () => {
    expect(isSecretFieldName('ANTHROPIC_BASE_URL')).toBe(true);
    expect(isSecretFieldName('KIMI_CODE_HOME')).toBe(true);
    expect(isSecretFieldName('inputTokens')).toBe(false);
  });
});

it('removes remote credentials and partial prefixes without matching numeric UUIDs', () => {
  const uuid = 'abcdefab-1234-4567-8abc-abcdefabcdef';
  expect(redactSecrets(`ptr1.ABCDEFGHJKMN.${TOKEN} ptr1. ${uuid}`)).toBe(
    `${REDACTED} ${REDACTED} ${uuid}`,
  );
});
