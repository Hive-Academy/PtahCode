import { sanitizeToolInput } from './permission-description';

// #1715 B15: the name-shape heuristic missed routing identity.
describe('sanitizeToolInput provider env', () => {
  const SENTINEL = 'sk-B15-SENTINEL-0123456789';

  it('hides routing identity and keeps the base URL host only', () => {
    const out = sanitizeToolInput({
      env: {
        ANTHROPIC_BASE_URL: `https://u:${SENTINEL}@gw.example.com/v1`,
        CLAUDE_CONFIG_DIR: '/home/someone/.claude-work',
        CODEX_HOME: '/home/someone/.codex',
        GROK_HOME: '/home/someone/.grok',
        KIMI_CODE_HOME: '/home/someone/.kimi',
        ANTHROPIC_API_KEY: SENTINEL,
        NODE_ENV: 'production',
      },
    });
    const env = out['env'] as Record<string, unknown>;

    expect(JSON.stringify(out)).not.toContain(SENTINEL);
    expect(JSON.stringify(out)).not.toContain('someone');
    expect(env['ANTHROPIC_BASE_URL']).toBe('[host gw.example.com]');
    expect(env['NODE_ENV']).toBe('production');
  });

  it.each([
    ["ANTHROPIC_API_KEY=\"\"'private-credential' env", 'ANTHROPIC_API_KEY=[redacted] env'],
    [String.raw`ANTHROPIC_API_KEY=abc\ def rest`, 'ANTHROPIC_API_KEY=[redacted] rest'],
    ["ANTHROPIC_BASE_URL='https://'gw.example/path", 'ANTHROPIC_BASE_URL=[host gw.example]'],
  ])('masks the complete provider shell word', (command, expected) => {
    expect(sanitizeToolInput({ command })['command']).toBe(expected);
  });

  it('flags a command that sets ANTHROPIC_BASE_URL', () => {
    const out = sanitizeToolInput({
      command: "ANTHROPIC_BASE_URL=https://x.example/p?k=fixture CODEX_HOME='private path' claude -p hi",
    });
    expect(out['command']).toBe("ANTHROPIC_BASE_URL=[host x.example] CODEX_HOME='[redacted]' claude -p hi");
    expect(out['_securityWarning']).toBeDefined();
  });
});
