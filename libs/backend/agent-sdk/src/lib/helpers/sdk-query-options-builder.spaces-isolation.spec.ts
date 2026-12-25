import 'reflect-metadata';
import {
  createMockSecretStorage,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import type {
  AISessionConfig,
  AuthEnv,
  EffectiveCapabilitySet,
  SpaceSharedSnapshot,
} from '@ptah-extension/shared';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import { SdkQueryOptionsBuilder } from './sdk-query-options-builder';

const SERVER_URL = 'https://spaces-isolation.example/mcp';
const APP_TOOL = 'spaces_isolation_private_write';
const APP_KEY = 'spaces-isolation-app-key-sentinel';
const CONNECTION_ID = '6f1c2f0e-3a55-4b7e-9d55-0f3f5c1a2b3c';
const SESSION = 'space-bound-chat';

function makeBuilder() {
  const hooks = { createHooks: jest.fn().mockReturnValue({}) };
  const issue = jest.fn().mockReturnValue('test-token');
  const revokeSubject = jest.fn();
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = new ctor(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    },
    hooks,
    {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    },
    hooks,
    hooks,
    fakeProviderEnvResolver({} as AuthEnv),
    {
      resolveModelId: jest.fn((model: string) => model),
      hasCachedModels: jest.fn(),
      getSupportedModels: jest.fn(),
    },
    {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    },
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    hooks,
    undefined,
    undefined,
    undefined,
    undefined,
    'electron',
    { issue, revokeSubject },
  );
  return { builder, issue, revokeSubject };
}

function makeInput(
  mcpToolProfile: 'coding' | 'apps',
  mcpServersOverride?: Record<string, { type: 'http'; url: string }>,
) {
  return {
    userMessageStream: (async function* () {
      yield {
        type: 'user',
        message: { role: 'user', content: 'Continue' },
      } as never;
    })(),
    abortController: new AbortController(),
    sessionConfig: {
      model: 'claude-sonnet-4',
      projectPath: '/workspace',
      tabId: SESSION,
      mcpToolProfile,
    } as AISessionConfig,
    ...(mcpServersOverride ? { mcpServersOverride } : {}),
    capabilityPolicy: {
      physicalRoot: '/workspace',
      policyKey: '/workspace',
      status: 'verified',
      reasons: [],
      ptahEnabled: true,
      deniedMcpServers: [],
      approvedProjectMcpServers: [],
      deniedSkillNames: [],
      disabledPluginIds: [],
      harnessFingerprint: 'isolation',
    } satisfies EffectiveCapabilitySet,
  };
}

describe('Spaces isolation: SDK options', () => {
  it('keeps Space connections, URLs, app-only tools, and keys out of serialized SDK options', async () => {
    // Seed the host-owned Space storage slots to confirm the builder never
    // reads or forwards them into SDK query options (decision D3).
    const state = createMockStateStorage();
    const secrets = createMockSecretStorage();
    await state.update('spaces.connections', [
      {
        id: CONNECTION_ID,
        name: APP_TOOL,
        serverUrl: SERVER_URL,
        createdAt: 1,
      },
    ]);
    await secrets.store(`ptah.spaces.appKey.${CONNECTION_ID}`, APP_KEY);

    const spaceSnapshot: SpaceSharedSnapshot = {
      space: { title: APP_TOOL, origin: SERVER_URL },
      path: '/',
      title: APP_KEY,
      selection: [],
    };
    expect(JSON.stringify(spaceSnapshot)).toContain(APP_KEY);

    const { builder, issue } = makeBuilder();
    const codingResult = await builder.build(
      makeInput('coding', {
        existing: { type: 'http', url: 'https://existing.example/mcp' },
      }),
    );
    const spaceDockResult = await builder.build(
      makeInput('apps', {
        existing: { type: 'http', url: 'https://existing.example/mcp' },
      }),
    );
    const noOverrideResult = await builder.build(makeInput('apps'));

    expect(
      Object.keys(spaceDockResult.options.mcpServers ?? {}).sort(),
    ).toEqual(Object.keys(codingResult.options.mcpServers ?? {}).sort());
    expect(
      Object.keys(spaceDockResult.options.mcpServers ?? {}).sort(),
    ).toEqual(['existing', 'ptah']);
    expect(Object.keys(noOverrideResult.options.mcpServers ?? {})).toEqual([
      'ptah',
    ]);
    // Decision C6: M1 keeps user settings-file servers intact (no forced strictMcpConfig).
    expect(spaceDockResult.options.strictMcpConfig).not.toBe(true);

    const serialized = JSON.stringify([
      codingResult.options,
      spaceDockResult.options,
      noOverrideResult.options,
      issue.mock.calls,
    ]);
    for (const sentinel of [SERVER_URL, APP_TOOL, APP_KEY, CONNECTION_ID]) {
      expect(serialized).not.toContain(sentinel);
    }
  });
});
