import type { ProviderSessionOpenRequest } from './provider-session.types';

const common = {
  runId: 'test-chat',
  approvals: { request: async () => 'decline' as const },
  policy: { cwd: '/fixture', permission: 'ask' as const },
};
const pi = {
  ...common,
  profile: 'pi',
  consumer: 'chat',
  model: 'fixture-model',
  source: {
    sourceId: 'anthropic',
    connectionId: 'anthropic',
    keyRevision: 1,
    consentRevision: 1,
  },
  toolProfile: 'coding',
} as const satisfies ProviderSessionOpenRequest;

it('admits existing ACP literals and only transport-free Pi requests', () => {
  const admit = (request: ProviderSessionOpenRequest) => request.profile;
  expect(admit(pi)).toBe('pi');
  for (const profile of ['antigravity', 'copilot', 'kimi'] as const) {
    expect(
      admit({
        ...common,
        profile,
        consumer: 'chat',
        binaryPath: '/fixture/cli',
        mcp: [],
        baseEnv: {},
      }),
    ).toBe(profile);
  }
  // @ts-expect-error Pi cannot select an external binary
  admit({ ...pi, binaryPath: '/fixture/cli' });
  // @ts-expect-error Pi cannot attach an MCP server
  admit({ ...pi, mcp: [] });
  const credential = { ...pi, credential: 'fixture' };
  const environment = { ...pi, env: { FIXTURE: 'value' } };
  // @ts-expect-error Even non-literal Pi inputs cannot carry a credential
  admit(credential);
  // @ts-expect-error Even non-literal Pi inputs cannot carry an environment
  admit(environment);
  // @ts-expect-error Pi cannot request an ACP credential
  admit({ ...pi, credentialKind: 'api-key' });
  // @ts-expect-error Pi cannot inherit the host environment
  admit({ ...pi, baseEnv: {} });
  // @ts-expect-error Pi cannot receive provider environment variables
  admit({ ...pi, apiKeyEnv: {} });
  // @ts-expect-error Pi cannot report an external process
  admit({ ...pi, onSpawn: () => undefined });
});
