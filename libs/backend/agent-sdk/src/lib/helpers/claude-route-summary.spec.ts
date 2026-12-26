import { describeClaudeRoute } from './claude-route-summary';

const subscription = {
  named: undefined,
  claudeConfigDir: '/home/test/.claude',
  settingSources: ['user', 'project', 'local'],
  betas: undefined,
  betaDecision: 'no-api-credential',
  env: {},
} as const;

describe('describeClaudeRoute', () => {
  it('reports an ambient subscription without a profile or beta', () => {
    expect(describeClaudeRoute(subscription)).toStrictEqual({
      account: 'ambient',
      claudeConfigDir: subscription.claudeConfigDir,
      settingSources: subscription.settingSources,
      betas: [],
      betaDecision: 'no-api-credential',
      credential: 'none',
      endpoint: 'first-party',
    });
  });

  it('includes only the profile ID from a named route', () => {
    const named = { profileId: 'work', runId: 'private' };
    const result = describeClaudeRoute({ ...subscription, named });

    expect(result).toMatchObject({
      account: 'named',
      profileId: 'work',
      credential: 'none',
      betaDecision: 'no-api-credential',
      betas: [],
    });
    expect(JSON.stringify(result)).not.toContain(named.runId);
  });

  it('prefers the API key without exposing either credential', () => {
    const env = {
      ANTHROPIC_API_KEY: 'sk-ant-SECRET',
      ANTHROPIC_AUTH_TOKEN: 'bearer-SECRET',
    };
    const result = describeClaudeRoute({
      ...subscription,
      env,
      betas: ['context-1m-2025-08-07'],
      betaDecision: 'sent',
    });

    expect(result.credential).toBe('api-key');
    expect(JSON.stringify(result)).not.toContain(env.ANTHROPIC_API_KEY);
    expect(JSON.stringify(result)).not.toContain(env.ANTHROPIC_AUTH_TOKEN);
  });

  it('recognizes a token behind a cleared key on a third-party endpoint', () => {
    const result = describeClaudeRoute({
      ...subscription,
      betaDecision: 'third-party-endpoint',
      env: {
        ANTHROPIC_API_KEY: '  ',
        ANTHROPIC_AUTH_TOKEN: 'fixture',
        ANTHROPIC_BASE_URL: 'https://proxy.example',
      },
    });

    expect(result.credential).toBe('auth-token');
    expect(result.endpoint).toBe('third-party');
  });

  it('reads lowercase names on Windows, where the child env keeps the shell spelling', () => {
    const result = describeClaudeRoute(
      {
        ...subscription,
        env: {
          anthropic_base_url: 'https://gateway.example/v1',
          anthropic_auth_token: 'fixture',
        },
      },
      'win32',
    );

    expect(result.credential).toBe('auth-token');
    expect(result.endpoint).toBe('third-party');
  });

  it('keeps the API-key precedence on Windows for lowercase names', () => {
    const result = describeClaudeRoute(
      {
        ...subscription,
        env: {
          anthropic_api_key: 'fixture-key',
          anthropic_auth_token: 'fixture-token',
        },
      },
      'win32',
    );

    expect(result.credential).toBe('api-key');
  });

  it('does not fold names off Windows, where a lowercase name is a different variable', () => {
    const result = describeClaudeRoute(
      {
        ...subscription,
        env: {
          anthropic_base_url: 'https://gateway.example/v1',
          anthropic_auth_token: 'fixture',
        },
      },
      'linux',
    );

    expect(result.credential).toBe('none');
    expect(result.endpoint).toBe('first-party');
  });
});
