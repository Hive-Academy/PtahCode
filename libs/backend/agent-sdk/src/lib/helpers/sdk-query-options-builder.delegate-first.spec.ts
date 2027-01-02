import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import type {
  AISessionConfig,
  AuthEnv,
  EffectiveCapabilitySet,
} from '@ptah-extension/shared';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import { DelegateFirstService } from '../delegate-first/delegate-first.service';
import { DELEGATE_FIRST_CHILD_SETTING } from '../delegate-first/delegate-first.types';
import type {
  CanUseTool,
  HookCallbackMatcher,
  HookEvent,
  HookInput,
  HookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';
import {
  SdkQueryOptionsBuilder,
  unverifiedCapabilityPolicy,
  type QueryOptionsInput,
} from './sdk-query-options-builder';
import {
  SessionIdResolvedCallbackRegistry,
  type SessionIdResolvedPayload,
} from './session-id-resolved-callback-registry';

const TAB = '11111111-1111-4111-8111-111111111111';
const SDK_ID = '22222222-2222-4222-8222-222222222222';
const CWD = '/nonexistent/delegate-first-repo';
const EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'Stop',
] as const;
const SPAWN = 'mcp__ptah__ptah_agent_spawn';
// Two parameters follow the delegate-first gate: the caller limit provider and
// the bot run attendance port.
const DELEGATE_FIRST_INDEX = SdkQueryOptionsBuilder.length - 3;

type Hooks = Partial<Record<HookEvent, HookCallbackMatcher[]>>;

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

const existing: Record<(typeof EVENTS)[number], HookCallbackMatcher> = {
  PreToolUse: { hooks: [async () => ({})] },
  PostToolUse: { hooks: [async () => ({})] },
  PostToolUseFailure: { hooks: [async () => ({})] },
  Stop: { hooks: [async () => ({})] },
};

function makeBuilder(
  service: DelegateFirstService | undefined,
  permission: CanUseTool,
): SdkQueryOptionsBuilder {
  const none = { createHooks: jest.fn().mockReturnValue({}) };
  const some = {
    createHooks: jest
      .fn()
      .mockReturnValue(
        Object.fromEntries(EVENTS.map((event) => [event, [existing[event]]])),
      ),
  };
  const args: unknown[] = [
    makeLogger(),
    {
      createCallback: jest.fn().mockReturnValue(permission),
      budgetToolDenial: jest.fn().mockResolvedValue(null),
    },
    some,
    {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    },
    none,
    none,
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
    ...Array.from({ length: 10 }, () => none),
  ];
  args[23] = 'electron';
  args[24] = {
    issue: jest.fn().mockReturnValue('test-token'),
    revokeSubject: jest.fn(),
  };
  args[DELEGATE_FIRST_INDEX] = service;
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...values: unknown[]
  ) => SdkQueryOptionsBuilder;
  return new ctor(...args);
}

function setup(withService = true, setting: boolean | 'unset' = true) {
  const callbacks = new SessionIdResolvedCallbackRegistry(makeLogger());
  const workspace = createMockWorkspaceProvider({
    config:
      setting === 'unset'
        ? {}
        : { [`ptah.${DELEGATE_FIRST_CHILD_SETTING}`]: setting },
  });
  const service = new DelegateFirstService(
    callbacks,
    makeLogger(),
    createMockStateStorage(),
    workspace,
  );
  service.connectAvailability({
    read: () => ({ status: 'available', checkedAt: Date.now() }),
    whenFresh: async () => ({ status: 'available', checkedAt: Date.now() }),
    refresh: () => undefined,
  });
  const permission = jest.fn<ReturnType<CanUseTool>, Parameters<CanUseTool>>(
    async () => ({ behavior: 'deny', message: 'no' }),
  );
  const builder = makeBuilder(withService ? service : undefined, permission);
  const build = async (
    config: Partial<AISessionConfig> = {},
    input: Partial<QueryOptionsInput> = {},
  ) => {
    const { options } = await builder.build({
      userMessageStream: (async function* () {
        // No message is needed to build the options.
      })(),
      abortController: new AbortController(),
      sessionConfig: {
        model: 'claude-sonnet-4',
        projectPath: CWD,
        tabId: TAB,
        ...config,
      } as AISessionConfig,
      sessionId: TAB,
      ...input,
    });
    return { hooks: options.hooks as Hooks, canUseTool: options.canUseTool };
  };
  return { service, callbacks, build };
}

function counts(hooks: Hooks): number[] {
  return EVENTS.map((event) => hooks[event]?.length ?? 0);
}

function writeInput(sessionId = SDK_ID): HookInput {
  return {
    hook_event_name: 'PreToolUse',
    session_id: sessionId,
    transcript_path: '',
    cwd: CWD,
    tool_name: 'Write',
    tool_input: {
      file_path: `${CWD}/a.ts`,
      content: Array.from({ length: 600 }, () => 'x').join('\n'),
    },
    tool_use_id: 'tool-1',
  } as HookInput;
}

async function runLast(
  hooks: Hooks,
  event: HookEvent,
  input: HookInput,
): Promise<HookJSONOutput> {
  const callback = hooks[event]?.at(-1)?.hooks[0];
  if (!callback) throw new Error(`No ${event} hook`);
  return callback(input, undefined, { signal: new AbortController().signal });
}

async function callSpawn(canUseTool: CanUseTool | undefined) {
  if (!canUseTool) throw new Error('No canUseTool');
  return canUseTool(SPAWN, {}, {
    signal: new AbortController().signal,
    toolUseID: 'spawn-1',
  } as Parameters<CanUseTool>[2]);
}

const phase = (disallowedTools: string[]) =>
  ({
    kind: 'batch',
    toolProfile: { disallowedTools },
  }) as unknown as QueryOptionsInput['phase'];

describe('SdkQueryOptionsBuilder delegate-first wiring', () => {
  it('appends one matcher to each event and keeps the existing order', async () => {
    const without = (await setup(false).build()).hooks;
    const { hooks } = await setup().build();

    expect(counts(hooks)).toEqual(counts(without).map((count) => count + 1));
    expect(Object.keys(hooks)).toEqual(Object.keys(without));
    expect(hooks.PreToolUse?.map((entry) => entry.matcher)).toEqual([
      ...(without.PreToolUse ?? []).map((entry) => entry.matcher),
      undefined,
    ]);
    for (const event of EVENTS) {
      expect(without[event]?.at(-1)).toBe(existing[event]);
      expect(hooks[event]?.at(-2)).toBe(existing[event]);
    }
  });

  it.each<[string, Partial<AISessionConfig>, Partial<QueryOptionsInput>]>([
    ['the MCP server does not run', {}, { mcpServerRunning: false }],
    [
      'the capability policy turns the Ptah server off',
      {},
      {
        capabilityPolicy: {
          ...unverifiedCapabilityPolicy(CWD, 'test'),
          ptahEnabled: false,
        } as EffectiveCapabilitySet,
      },
    ],
    ['the tool profile is apps', { mcpToolProfile: 'apps' }, {}],
    ['the role is Command Center', { sessionRole: 'command-center' }, {}],
    ['the phase denies the spawn tool', {}, { phase: phase([SPAWN]) }],
    [
      'the phase denies the bare spawn tool name',
      {},
      { phase: phase(['ptah_agent_spawn']) },
    ],
  ])('adds nothing when %s', async (_name, config, input) => {
    const { service, build } = setup();
    service.begin(TAB, 'child');
    const apply = jest.spyOn(service, 'apply');
    const { hooks, canUseTool } = await build(config, input);
    const without = await setup(false).build(config, input);

    expect(counts(hooks)).toEqual(counts(without.hooks));
    await callSpawn(canUseTool);
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps the hooks when a phase denies only other tools', async () => {
    const input = { phase: phase(['WebSearch']) };
    const { hooks } = await setup().build({}, input);
    const without = (await setup(false).build({}, input)).hooks;
    expect(counts(hooks)).toEqual(counts(without).map((count) => count + 1));
  });

  it('refuses a large write of a gated session before and after its SDK id is known', async () => {
    const { service, callbacks, build } = setup();
    const live: { id?: string } = {};
    service.begin(TAB, 'child');
    const { hooks } = await build({}, { sessionIdResolver: () => live.id });
    const denied = {
      hookSpecificOutput: expect.objectContaining({
        permissionDecision: 'deny',
      }),
    };

    expect(await runLast(hooks, 'PreToolUse', writeInput())).toMatchObject(
      denied,
    );
    // The service learns the id first; the resolver still has no answer.
    callbacks.notifyAll({
      tabId: TAB,
      realSessionId: SDK_ID,
    } as SessionIdResolvedPayload);
    expect(await runLast(hooks, 'PreToolUse', writeInput())).toMatchObject(
      denied,
    );
    live.id = SDK_ID;
    expect(await runLast(hooks, 'PreToolUse', writeInput())).toMatchObject(
      denied,
    );
  });

  it.each<[string, boolean | 'unset']>([
    ['it is false', false],
    ['it is not set (the default)', 'unset'],
  ])(
    'refuses no edit and keeps the permission result when the setting is off: %s',
    async (_name, setting) => {
      const { service, build } = setup(true, setting);
      service.begin(TAB, 'child');
      const { hooks, canUseTool } = await build();

      expect(service.isActive({ tabId: TAB })).toBe(false);
      expect(await runLast(hooks, 'PreToolUse', writeInput())).toEqual({});
      expect(await callSpawn(canUseTool)).toEqual({
        behavior: 'deny',
        message: 'no',
      });
      expect(service.openReason({ tabId: TAB })).toBeNull();
    },
  );

  it('reads the resolver on each call', async () => {
    const { service, build } = setup();
    const live: { id?: string } = {};
    const { hooks } = await build({}, { sessionIdResolver: () => live.id });
    const isActive = jest.spyOn(service, 'isActive');

    await runLast(hooks, 'PreToolUse', writeInput('from-hook'));
    live.id = SDK_ID;
    await runLast(hooks, 'PreToolUse', writeInput('from-hook'));

    expect(isActive.mock.calls).toEqual([
      [{ tabId: TAB, sessionId: 'from-hook' }],
      [{ tabId: TAB, sessionId: SDK_ID }],
    ]);
  });

  it('does only the record lookup for a session without a record', async () => {
    const { service, build } = setup();
    const { hooks } = await build();
    const availability = jest.spyOn(service, 'availability');
    const request = jest.spyOn(service, 'request');

    expect(await runLast(hooks, 'PreToolUse', writeInput())).toEqual({});
    expect(availability).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it('opens the gate after a denied spawn and returns the result unchanged', async () => {
    const { service, build } = setup();
    service.begin(TAB, 'child');
    const { canUseTool } = await build();

    expect(await callSpawn(canUseTool)).toEqual({
      behavior: 'deny',
      message: 'no',
    });
    expect(service.openReason({ tabId: TAB })).toEqual({
      kind: 'spawn-failed',
      cause: 'permission-denied',
    });
  });
});
