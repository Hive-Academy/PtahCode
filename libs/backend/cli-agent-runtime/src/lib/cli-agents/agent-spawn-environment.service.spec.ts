import 'reflect-metadata';
import { homedir } from 'os';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as path from 'path';
import { promises as fsPromises } from 'fs';
import type {
  ICallerWorkspaceResolver,
  IMcpServerStatus,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type {
  CliAdapterManifest,
  CliDetectionResult,
  CliType,
} from '@ptah-extension/shared';
import {
  normalizeWorkspaceRoot,
  PTAH_CLI_PERMISSION_CAPABILITIES,
} from '@ptah-extension/shared';
import {
  AgentSpawnEnvironment,
  DEFAULT_CONCURRENT_AGENTS,
  MAX_CONCURRENT_AGENTS,
  MIN_CONCURRENT_AGENTS,
} from './agent-spawn-environment.service';
import {
  MIN_SDK_IDLE_RELEASE_MS,
  SDK_IDLE_RELEASE_MS,
} from './agent-process-manager-helpers';

jest.mock('fs', () => {
  const actual = jest.requireActual('fs');
  return {
    ...actual,
    promises: {
      ...actual.promises,
      realpath: jest.fn((p: string) => Promise.resolve(p)),
    },
  };
});

const ROOT_A = 'D:\\projects\\workspace-a';
const ROOT_B = 'D:\\projects\\workspace-b';
const mockedRealpath = fsPromises.realpath as jest.MockedFunction<
  typeof fsPromises.realpath
>;

type EnvironmentArgs = ConstructorParameters<typeof AgentSpawnEnvironment>;

interface EnvironmentHarness {
  environment: AgentSpawnEnvironment;
  logger: {
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    debug: jest.Mock;
  };
  sentryService: { captureException: jest.Mock };
  cliDetection: {
    getAdapter: jest.Mock;
    getDetection: jest.Mock;
    getInstalledClis: jest.Mock;
  };
}

describe('memory admission settings', () => {
  afterEach(() => {
    delete process.env['PTAH_VERIFY_FAKE_FREE_GB'];
  });

  it('clamps memory and queue timeout settings', () => {
    expect(
      makeEnvironment({
        config: { minFreeMemoryGb: -1, spawnQueueTimeoutMs: 1 },
      }).environment.minFreeMemoryGb(),
    ).toBe(0);
    expect(
      makeEnvironment({
        config: { minFreeMemoryGb: 200, spawnQueueTimeoutMs: 900_000 },
      }).environment.minFreeMemoryGb(),
    ).toBe(100);
    expect(
      makeEnvironment({
        config: { spawnQueueTimeoutMs: 1 },
      }).environment.spawnQueueTimeoutMs(),
    ).toBe(60_000);
    expect(
      makeEnvironment({
        config: { spawnQueueTimeoutMs: 900_000 },
      }).environment.spawnQueueTimeoutMs(),
    ).toBe(600_000);
  });

  it('reads the verification free memory override', () => {
    process.env['PTAH_VERIFY_FAKE_FREE_GB'] = '2.5';
    expect(makeEnvironment().environment.freeMemory()).toBe(2.5 * 1024 ** 3);
  });
});

function makeEnvironment(
  options: {
    providerRoot?: string | undefined;
    config?: Record<string, unknown>;
    effort?: string;
    installed?: CliType[];
    harnessPreflight?: { ensure: jest.Mock } | null;
    mcpServerStatus?: IMcpServerStatus | null;
    resolver?: ICallerWorkspaceResolver | null;
    trustedRoots?: readonly string[];
  } = {},
): EnvironmentHarness {
  const config = options.config ?? {};
  const installed = options.installed ?? ['codex'];
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const providerRoot =
    'providerRoot' in options ? options.providerRoot : ROOT_A;
  const workspaceProvider = {
    getWorkspaceRoot: jest.fn().mockReturnValue(providerRoot),
    getWorkspaceFolders: jest
      .fn()
      .mockReturnValue(providerRoot ? [providerRoot] : []),
    getConfiguration: jest.fn(
      (_section: string, key: string, dflt?: unknown) => {
        const lastSegment = key.split('.').pop() ?? key;
        return lastSegment in config ? config[lastSegment] : dflt;
      },
    ),
    setConfiguration: jest.fn(),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;
  const detectionOf = (cli: CliType): CliDetectionResult => ({
    cli,
    installed: installed.includes(cli),
    messagingMode: 'queue',
  });
  const cliDetection = {
    getAdapter: jest.fn(() => ({})),
    getDetection: jest.fn((cli: CliType) => Promise.resolve(detectionOf(cli))),
    getInstalledClis: jest.fn(() =>
      Promise.resolve(installed.map((cli) => detectionOf(cli))),
    ),
  };
  const sentryService = { captureException: jest.fn() };
  const environment = new AgentSpawnEnvironment(
    logger as unknown as EnvironmentArgs[0],
    cliDetection as unknown as EnvironmentArgs[1],
    workspaceProvider,
    {
      effort: { get: jest.fn(() => options.effort ?? '') },
    } as unknown as EnvironmentArgs[3],
    sentryService as unknown as EnvironmentArgs[4],
    (options.harnessPreflight ?? null) as unknown as EnvironmentArgs[5],
    options.mcpServerStatus ?? null,
    options.resolver ?? null,
    options.trustedRoots ? { roots: () => options.trustedRoots ?? [] } : null,
  );
  return { environment, logger, sentryService, cliDetection };
}

describe('AgentSpawnEnvironment', () => {
  it('restores only the Pi call and checks the lease after dispatch returns', async () => {
    const other = new AsyncLocalStorage<string>();
    const ticket = { agentId: 'a', startedAt: 'now' } as Parameters<
      typeof AgentSpawnEnvironment.captureSpawnAdmission
    >[0];
    const check = jest.fn();
    const lease = jest.fn();
    await other.run('old', () =>
      AgentSpawnEnvironment.withPiCall(
        { ownerId: 'owner', chatMode: 'ask', check, lease },
        async () => {
          AgentSpawnEnvironment.captureSpawnAdmission(ticket);
          await Promise.resolve();
          AgentSpawnEnvironment.withSpawnAdmission(ticket, () =>
            expect(other.getStore()).toBe('old'),
          );
          expect(lease).not.toHaveBeenCalled();
        },
      ),
    );
    other.run('new', () =>
      AgentSpawnEnvironment.withSpawnAdmission(ticket, () => {
        expect(other.getStore()).toBe('new');
        expect(AgentSpawnEnvironment.piCall?.ownerId).toBe('owner');
      }),
    );
    expect(lease).toHaveBeenCalledTimes(1);
    expect(check).toHaveBeenCalledTimes(2);
  });
  it('shares Codex model, effort and legacy sandbox configuration with the API lane', () => {
    const { environment } = makeEnvironment({
      config: {
        codexModel: 'gpt-configured',
        codexReasoningEffort: 'max',
        codexSandboxMode: 'read-only',
      },
    });
    expect(environment.resolveModel('codex-api', undefined).model).toBe(
      'gpt-configured',
    );
    expect(environment.resolveReasoningEffort('codex-api').effort).toBe(
      'xhigh',
    );
    const adapter = {
      name: 'codex-api',
      capabilities: () => ({
        permissionModes: {
          plan: {
            state: 'supported',
            nativeMode: 'read-only',
            networkModes: ['deny'],
          },
        },
        networkModes: { deny: { state: 'supported' } },
      }),
    } as unknown as Parameters<typeof environment.resolveLanePolicy>[0];
    expect(environment.resolveLanePolicy(adapter, {})).toMatchObject({
      cli: 'codex-api',
      sandboxMode: 'read-only',
      networkAccess: false,
      requested: { permissionSource: 'saved', networkSource: 'saved' },
    });

    expect(() =>
      environment.resolveLanePolicy(adapter, {
        permission: 'ask',
        parentLevel: 'yolo',
      }),
    ).toThrow(
      expect.objectContaining({
        refusal: expect.objectContaining({ cli: 'codex-api' }),
      }),
    );

    const configured = makeEnvironment({
      config: {
        cliLaneDefaults: {
          codex: { permission: 'yolo' },
          'codex-api': { permission: 'plan', network: 'deny' },
        },
      },
    });
    expect(configured.environment.resolveLanePolicy(adapter, {})).toMatchObject(
      {
        cli: 'codex-api',
        sandboxMode: 'read-only',
        networkAccess: false,
      },
    );
  });

  it('spawns with yolo permission and network allowed when no lane policy row or permission was requested', () => {
    const { environment } = makeEnvironment();
    const manifest = PTAH_CLI_PERMISSION_CAPABILITIES as CliAdapterManifest;
    const adapter = {
      name: 'ptah-cli' as const,
      capabilities: () => manifest,
    } as unknown as Parameters<typeof environment.resolveLanePolicy>[0];

    expect(environment.resolveLanePolicy(adapter, {})).toMatchObject({
      requested: {
        permission: 'yolo',
        network: 'allow',
        permissionSource: 'built-in',
        networkSource: 'built-in',
      },
      permissionMode: 'bypassPermissions',
    });
  });

  it('caps a ptah-cli lane to plan under a plan parent despite the yolo built-in default', () => {
    const { environment } = makeEnvironment();
    const manifest = PTAH_CLI_PERMISSION_CAPABILITIES as CliAdapterManifest;
    const adapter = {
      name: 'ptah-cli' as const,
      capabilities: () => manifest,
    } as unknown as Parameters<typeof environment.resolveLanePolicy>[0];

    expect(
      environment.resolveLanePolicy(adapter, { parentLevel: 'plan' }),
    ).toMatchObject({
      requested: { permission: 'plan', permissionSource: 'parent-plan' },
      permissionMode: 'plan',
    });
  });

  it('retains valid budget limits when another key is invalid', () => {
    const { environment, logger } = makeEnvironment({
      config: {
        warnRatio: 2,
        stopWeightedTokens: 2_000,
        maxDurationMin: 30,
      },
    });
    expect(environment.resolveAgentBudgetSettings()).toMatchObject({
      warnRatio: 0.85,
      stopWeightedTokens: 2_000,
      maxDurationMin: 30,
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    mockedRealpath.mockImplementation(async (p) => String(p));
  });

  describe('resolveReasoningEffort()', () => {
    it('checks configured effort against the native list before applying fallback precedence', () => {
      const { environment } = makeEnvironment({
        config: { codexReasoningEffort: 'max' },
        effort: 'high',
      });
      expect(
        environment.resolveReasoningEffort('codex', {
          nativeEfforts: {
            provenance: 'native',
            supported: ['max'],
            default: null,
          },
        }),
      ).toMatchObject({ effort: 'max', step: 2, disposition: 'native-match' });
    });

    it('uses the Copilot CLI default unless a Copilot effort is selected', () => {
      const { environment } = makeEnvironment({ effort: 'high' });
      expect(environment.resolveReasoningEffort('codex').effort).toBe('high');
      expect(
        environment.resolveReasoningEffort('copilot').effort,
      ).toBeUndefined();
    });

    it('lets a concrete per-CLI setting win over the UI selection', () => {
      const { environment } = makeEnvironment({
        effort: 'high',
        config: { codexReasoningEffort: 'low' },
      });
      expect(environment.resolveReasoningEffort('codex')).toEqual({
        effort: 'low',
        step: 2,
        ignored: [],
        requested: 'low',
        provenance: 'ptah-fallback',
        disposition: 'fallback-allowlist',
      });
    });

    it('lets the spawn effort win, and applies the reviewer default', () => {
      const { environment } = makeEnvironment({
        effort: 'high',
        config: { codexReasoningEffort: 'low' },
      });
      expect(
        environment.resolveReasoningEffort('codex', { effort: 'xhigh' }).effort,
      ).toBe('xhigh');
      expect(
        makeEnvironment({ effort: 'high' }).environment.resolveReasoningEffort(
          'codex',
          { roleName: 'code-logic-reviewer' },
        ),
      ).toEqual({
        effort: 'medium',
        step: 4,
        ignored: [],
        requested: 'medium',
        provenance: 'ptah-fallback',
        disposition: 'fallback-allowlist',
      });
    });

    it("maps UI 'max' to 'xhigh' for codex", () => {
      const { environment } = makeEnvironment({ effort: 'max' });
      expect(environment.resolveReasoningEffort('codex').effort).toBe('xhigh');
    });

    it('reads the per-CLI config and drops an unknown value', () => {
      expect(
        makeEnvironment({
          config: { copilotReasoningEffort: 'medium' },
        }).environment.resolveReasoningEffort('copilot').effort,
      ).toBe('medium');
      expect(
        makeEnvironment({
          config: { codexReasoningEffort: 'turbo' },
        }).environment.resolveReasoningEffort('codex'),
      ).toEqual({
        effort: undefined,
        step: 6,
        ignored: [{ step: 2, value: 'turbo', reason: 'fallback-refused' }],
        requested: 'turbo',
        provenance: 'ptah-fallback',
        disposition: 'fallback-refused',
      });
    });

    it.each([
      ['minimal', undefined],
      ['medium', 'medium'],
      ['xhigh', 'xhigh'],
      ['max', 'max'],
      ['', undefined],
    ])("maps accepted antigravity effort '%s' to %s", (effort, expected) => {
      const { environment } = makeEnvironment({ effort });
      expect(environment.resolveReasoningEffort('antigravity').effort).toBe(
        expected,
      );
    });

    it('passes a pi setting through raw over the UI selection', () => {
      const { environment } = makeEnvironment({
        effort: 'low',
        config: { piReasoningEffort: 'max' },
      });
      expect(environment.resolveReasoningEffort('pi').effort).toBe('max');
    });

    it('gives pi the UI effort when its setting is empty (R2.3 step 5)', () => {
      const { environment } = makeEnvironment({ effort: 'low' });
      expect(environment.resolveReasoningEffort('pi')).toEqual({
        effort: 'low',
        step: 5,
        ignored: [],
        requested: 'low',
        provenance: 'ptah-fallback',
        disposition: 'fallback-allowlist',
      });
    });

    it('is undefined for a CLI with no effort channel', () => {
      const { environment } = makeEnvironment({ effort: 'high' });
      expect(environment.resolveReasoningEffort('cursor')).toEqual({
        effort: undefined,
        step: 6,
        ignored: [],
        requested: undefined,
        provenance: 'unknown',
        disposition: 'none-requested',
      });
    });
  });

  describe('resolveModel()', () => {
    const low = 'gemini-4-hydrogen-low';
    const route = {
      routeId: 'r',
      phaseId: 'review',
      laneId: 'antigravity',
      source: 'ranking',
      model: 'lane-default',
      effort: 'high',
      decisionModel: null,
      proposalConfidence: null,
    } as const;

    it.each([undefined, low])(
      'refuses a below-floor default with request %s',
      (request) => {
        const { environment } = makeEnvironment({
          config: { antigravityModel: low },
        });
        expect(() =>
          environment.resolveModel('antigravity', request, undefined, {
            ...route,
            belowFloorModel: low,
          }),
        ).toThrow(
          expect.objectContaining({
            name: 'LaneSpawnPolicyError',
            refusal: expect.objectContaining({
              code: 'MODEL_BELOW_EFFORT_FLOOR',
            }),
          }),
        );
      },
    );

    it('checks the live policy even when a resumed lane has a stale snapshot', () => {
      const config = { antigravityModel: low, spawnRoutingPolicy: 'off' };
      const { environment } = makeEnvironment({ config });
      const facts = { ...route, belowFloorModel: low, effort: 'xhigh' };
      expect(
        environment.resolveModel('antigravity', undefined, undefined, {
          ...facts,
          spawnRoutingPolicy: 'enforce',
        }),
      ).toEqual({ model: low, source: 'setting' });
      config.spawnRoutingPolicy = 'advise';
      expect(() =>
        environment.resolveModel('antigravity', undefined, undefined, {
          ...facts,
          spawnRoutingPolicy: 'off',
        }),
      ).toThrow('is below the effort floor for review');
    });

    it('allows a different requested or replayed model even if the setting remains excluded', () => {
      const { environment } = makeEnvironment({
        config: { antigravityModel: low },
      });
      const model = 'gemini-4-hydrogen-high';
      expect(
        environment.resolveModel('antigravity', model, undefined, {
          ...route,
          belowFloorModel: low,
          spawnRoutingPolicy: 'enforce',
        }),
      ).toEqual({ model, source: 'request' });
    });

    it.each(['gemini-4-hydrogen-high', undefined])(
      'allows a changed or cleared setting (%s)',
      (model) => {
        const { environment } = makeEnvironment({
          config: { antigravityModel: model },
        });
        expect(
          environment.resolveModel('antigravity', undefined, undefined, {
            ...route,
            belowFloorModel: low,
          }),
        ).toEqual({ model, source: model ? 'setting' : 'cli-default' });
      },
    );

    it('keeps ordinary defaults and prefers a concrete route over the setting', () => {
      const { environment } = makeEnvironment({
        config: { antigravityModel: low },
      });
      for (const facts of [undefined, route]) {
        expect(
          environment.resolveModel('antigravity', undefined, undefined, facts),
        ).toEqual({ model: low, source: 'setting' });
      }
      const model = 'gemini-4-hydrogen-high';
      expect(
        environment.resolveModel('antigravity', undefined, undefined, {
          ...route,
          model,
        }),
      ).toEqual({ model, source: 'route' });
    });

    it('uses a Claude tier as a model alias only without an explicit model', () => {
      const { environment } = makeEnvironment({
        config: { claudeModel: 'sonnet' },
      });
      expect(environment.resolveModel('claude', undefined, 'haiku')).toEqual({
        model: 'haiku',
        source: 'request',
      });
      expect(environment.resolveModel('claude', 'opus', 'haiku')).toEqual({
        model: 'opus',
        source: 'request',
      });
      expect(environment.resolveModel('codex', undefined, 'haiku')).toEqual({
        model: undefined,
        source: 'cli-default',
      });
    });

    it('prefers the requested model over the configured one', () => {
      const { environment } = makeEnvironment({
        config: { codexModel: 'gpt-configured' },
      });
      expect(environment.resolveModel('codex', 'gpt-requested')).toEqual({
        model: 'gpt-requested',
        source: 'request',
      });
    });

    it('reads the per-CLI model key when no model is requested', () => {
      const { environment } = makeEnvironment({
        config: { opencodeModel: 'gpt-5-codex' },
      });
      expect(environment.resolveModel('opencode', undefined)).toEqual({
        model: 'gpt-5-codex',
        source: 'setting',
      });
    });

    it('defaults an unset Codex model to the Ptah lane default', () => {
      const { environment } = makeEnvironment();
      expect(environment.resolveModel('codex', undefined)).toEqual({
        model: undefined,
        source: 'cli-default',
      });
    });

    it('treats a whitespace-only grok setting as the CLI default and trims a real one', () => {
      expect(
        makeEnvironment({
          config: { grokModel: '   ' },
        }).environment.resolveModel('grok', undefined),
      ).toEqual({ model: undefined, source: 'cli-default' });
      expect(
        makeEnvironment({
          config: { grokModel: ' grok-4.7 ' },
        }).environment.resolveModel('grok', undefined),
      ).toEqual({ model: 'grok-4.7', source: 'setting' });
    });

    it('ignores a whitespace-only requested model and falls back to the setting', () => {
      const { environment } = makeEnvironment({
        config: { grokModel: 'grok-4.7' },
      });
      expect(environment.resolveModel('grok', '  ')).toEqual({
        model: 'grok-4.7',
        source: 'setting',
      });
    });

    it('is undefined for a CLI without a model key', () => {
      const { environment } = makeEnvironment({
        config: { codexModel: 'unused' },
      });
      expect(environment.resolveModel('ptah-cli', undefined)).toEqual({
        model: undefined,
        source: 'cli-default',
      });
    });
  });

  describe('maxConcurrentAgents()', () => {
    it('clamps a configured value above the maximum down to 100', () => {
      const { environment } = makeEnvironment({
        config: { maxConcurrentAgents: 200 },
      });

      expect(environment.maxConcurrentAgents()).toBe(100);
    });

    it('preserves a configured value up to the maximum (previous cap of 20 no longer applies)', () => {
      const { environment } = makeEnvironment({
        config: { maxConcurrentAgents: 60 },
      });

      expect(environment.maxConcurrentAgents()).toBe(60);
    });

    it.each([0, -5])(
      'clamps a configured %i up to the minimum of 1',
      (configured) => {
        const { environment } = makeEnvironment({
          config: { maxConcurrentAgents: configured },
        });

        expect(environment.maxConcurrentAgents()).toBe(1);
      },
    );

    it('preserves a configured value inside the supported range', () => {
      const { environment } = makeEnvironment({
        config: { maxConcurrentAgents: 12 },
      });

      expect(environment.maxConcurrentAgents()).toBe(12);
    });

    it('falls back to 5 for a non-finite configured value', () => {
      const { environment } = makeEnvironment({
        config: { maxConcurrentAgents: Number.NaN },
      });

      expect(environment.maxConcurrentAgents()).toBe(5);
    });

    it('exports the bounds the clamp enforces', () => {
      expect([
        MIN_CONCURRENT_AGENTS,
        DEFAULT_CONCURRENT_AGENTS,
        MAX_CONCURRENT_AGENTS,
      ]).toEqual([1, 5, 100]);
    });
  });

  describe('sdkIdleReleaseMs()', () => {
    it('uses the default when nothing is configured', () => {
      expect(makeEnvironment().environment.sdkIdleReleaseMs()).toBe(
        SDK_IDLE_RELEASE_MS,
      );
    });

    it('raises a configured window below the floor to the floor', () => {
      const { environment } = makeEnvironment({
        config: { sdkIdleReleaseMs: 500 },
      });
      expect(environment.sdkIdleReleaseMs()).toBe(MIN_SDK_IDLE_RELEASE_MS);
    });

    it('keeps a configured window above the floor', () => {
      const { environment } = makeEnvironment({
        config: { sdkIdleReleaseMs: 20_000 },
      });
      expect(environment.sdkIdleReleaseMs()).toBe(20_000);
    });

    it.each([
      ['a non-number', 'soon'],
      ['zero', 0],
      ['a negative number', -1],
      ['NaN', Number.NaN],
    ])('falls back to the default for %s', (_label, value) => {
      const { environment } = makeEnvironment({
        config: { sdkIdleReleaseMs: value },
      });
      expect(environment.sdkIdleReleaseMs()).toBe(SDK_IDLE_RELEASE_MS);
    });
  });

  describe('preferredCli()', () => {
    it('returns the first preferred CLI that is installed', async () => {
      const { environment } = makeEnvironment({
        installed: ['codex', 'pi'],
        config: { preferredAgentOrder: ['copilot', 'pi', 'codex'] },
      });
      await expect(environment.preferredCli()).resolves.toBe('pi');
    });

    it('skips unknown and disabled preferred entries and falls to auto-detect', async () => {
      const { environment } = makeEnvironment({
        installed: ['antigravity', 'codex'],
        config: {
          preferredAgentOrder: ['not-a-cli', 'antigravity'],
          disabledClis: ['antigravity'],
        },
      });
      await expect(environment.preferredCli()).resolves.toBe('codex');
    });

    it('returns null when every installed CLI is disabled', async () => {
      const { environment } = makeEnvironment({
        installed: ['codex'],
        config: { disabledClis: ['codex'] },
      });
      await expect(environment.preferredCli()).resolves.toBeNull();
    });
  });

  describe('workspace scope', () => {
    it('prefers the caller resolver over the provider root', () => {
      const { environment } = makeEnvironment({
        providerRoot: ROOT_B,
        resolver: { resolveCallerWorkspaceRoot: () => ROOT_A },
      });
      expect(environment.scopedWorkspaceRoot()).toBe(ROOT_A);
    });

    it('falls to the home directory when nothing is open', () => {
      const { environment } = makeEnvironment({ providerRoot: undefined });
      expect(environment.scopedWorkspaceRoot()).toBeUndefined();
      expect(environment.workspaceRoot()).toBe(homedir());
    });

    it('treats an undefined scope and a missing directory as visible', () => {
      const { environment } = makeEnvironment();
      expect(environment.isWithinScope(ROOT_B, undefined)).toBe(true);
      expect(
        environment.isWithinScope(undefined, normalizeWorkspaceRoot(ROOT_A)),
      ).toBe(true);
    });

    it('matches the root and its children but not a prefix sibling', () => {
      const { environment } = makeEnvironment();
      const scopeKey = normalizeWorkspaceRoot(ROOT_A);
      expect(
        environment.isWithinScope('d:/projects/WORKSPACE-A', scopeKey),
      ).toBe(true);
      expect(environment.isWithinScope(`${ROOT_A}\\sub`, scopeKey)).toBe(true);
      expect(environment.isWithinScope(`${ROOT_A}-two\\sub`, scopeKey)).toBe(
        false,
      );
    });
  });

  // Fixtures join with the host separator: a hard-coded `\` is a file-name
  // character on POSIX, where the containment gate (TASK_2026_2424) refuses it.
  describe('validateWorkingDirectory() — no resolver registered', () => {
    it('accepts the workspace and an injected trusted root, but rejects other directories', async () => {
      const { environment } = makeEnvironment({ trustedRoots: [ROOT_B] });
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'src')),
      ).resolves.toBeUndefined();
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_B, 'attempt-1')),
      ).resolves.toBeUndefined();
      await expect(
        environment.validateWorkingDirectory('D:\\outside\\attempt-1'),
      ).rejects.toThrow(/within workspace root/);
    });

    it('skips an absent trusted root while keeping workspace validation', async () => {
      const { environment, logger } = makeEnvironment({
        trustedRoots: [ROOT_B],
      });
      mockedRealpath.mockImplementation(async (input) => {
        if (String(input) === ROOT_B)
          throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return String(input);
      });
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'src')),
      ).resolves.toBeUndefined();
      await expect(
        environment.validateWorkingDirectory('D:\\outside\\src'),
      ).rejects.toThrow(/within workspace root/);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Skipping unresolved trusted root'),
        expect.any(Object),
      );
    });

    it('rejects a symlink from a trusted root to a directory outside it', async () => {
      const { environment } = makeEnvironment({ trustedRoots: [ROOT_B] });
      mockedRealpath.mockImplementation(async (input) =>
        String(input) === path.join(ROOT_B, 'linked')
          ? 'D:\\outside\\payload'
          : String(input),
      );
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_B, 'linked')),
      ).rejects.toThrow(/within workspace root/);
    });

    it('validates the working directory against the platform provider root, as before', async () => {
      const { environment } = makeEnvironment({ providerRoot: ROOT_A });
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'sub')),
      ).resolves.toBeUndefined();
      await expect(
        environment.validateWorkingDirectory(ROOT_B),
      ).rejects.toThrow(/within workspace root/);
    });

    it('rejects a symlink or junction whose physical target escapes the workspace', async () => {
      const { environment } = makeEnvironment({ providerRoot: ROOT_A });
      mockedRealpath.mockImplementation(async (input) => {
        const value = String(input);
        if (value === path.join(ROOT_A, 'linked-out'))
          return 'D:\\outside\\payload';
        return value;
      });

      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'linked-out')),
      ).rejects.toThrow(/within workspace root/);
    });

    it('fails closed when physical path resolution fails', async () => {
      const { environment } = makeEnvironment({ providerRoot: ROOT_A });
      mockedRealpath.mockRejectedValueOnce(new Error('ENOENT'));

      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'missing')),
      ).rejects.toThrow(/Cannot resolve working directory scope: ENOENT/);
    });

    it('rejects a Windows sibling whose path only shares the workspace prefix', async () => {
      const { environment } = makeEnvironment({ providerRoot: ROOT_A });
      await expect(
        environment.validateWorkingDirectory(
          path.join(`${ROOT_A}-evil`, 'sub'),
        ),
      ).rejects.toThrow(/within workspace root/);
    });

    it('rejects an empty working directory', async () => {
      const { environment } = makeEnvironment({ providerRoot: ROOT_A });
      await expect(environment.validateWorkingDirectory('  ')).rejects.toThrow(
        'Working directory is required but was empty.',
      );
    });
  });

  describe('validateWorkingDirectory() — resolver registered', () => {
    it('a spawn into the CALLER workspace passes although the provider points at another (the 2026-08-31 regression)', async () => {
      const { environment } = makeEnvironment({
        providerRoot: ROOT_B,
        resolver: { resolveCallerWorkspaceRoot: () => ROOT_A },
      });
      await expect(
        environment.validateWorkingDirectory(
          path.join(ROOT_A, '.claude-worktrees', 'native-loop'),
        ),
      ).resolves.toBeUndefined();
    });

    it('a resolver answering undefined (anonymous caller, UI RPC) falls to the provider root — unchanged', async () => {
      const { environment } = makeEnvironment({
        providerRoot: ROOT_A,
        resolver: { resolveCallerWorkspaceRoot: () => undefined },
      });
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_A, 'sub')),
      ).resolves.toBeUndefined();
    });

    it('a resolver refusal (declared workspace not open) propagates — it must not degrade to the provider root', async () => {
      const { environment } = makeEnvironment({
        providerRoot: ROOT_B,
        resolver: {
          resolveCallerWorkspaceRoot: () => {
            throw new Error(
              "The caller declared workspace 'D:\\closed', but that folder is not open in this window",
            );
          },
        },
      });
      await expect(
        environment.validateWorkingDirectory(path.join(ROOT_B, 'sub')),
      ).rejects.toThrow(/declared workspace/);
    });
  });

  describe('mcpPort()', () => {
    it('is undefined when no MCP server status is registered', () => {
      expect(makeEnvironment().environment.mcpPort()).toBeUndefined();
    });

    it('returns the bound port from the status port', () => {
      const { environment } = makeEnvironment({
        mcpServerStatus: { getPort: () => 51821 } as IMcpServerStatus,
      });
      expect(environment.mcpPort()).toBe(51821);
    });

    it('reports a status failure to Sentry and disables MCP', () => {
      const { environment, sentryService } = makeEnvironment({
        mcpServerStatus: {
          getPort: () => {
            throw new Error('status unavailable');
          },
        } as unknown as IMcpServerStatus,
      });
      expect(environment.mcpPort()).toBeUndefined();
      expect(sentryService.captureException).toHaveBeenCalledWith(
        expect.any(Error),
        { errorSource: 'AgentProcessManager.resolveMcpPort' },
      );
    });
  });

  describe('runHarnessPreflight()', () => {
    it('is a no-op without a preflight', async () => {
      await expect(
        makeEnvironment().environment.runHarnessPreflight(ROOT_A),
      ).resolves.toBeUndefined();
    });

    it('runs the preflight for the working directory', async () => {
      const ensure = jest.fn(() => Promise.resolve());
      const { environment } = makeEnvironment({ harnessPreflight: { ensure } });
      await environment.runHarnessPreflight(`${ROOT_A}\\sub`);
      expect(ensure).toHaveBeenCalledWith(`${ROOT_A}\\sub`);
    });

    it('swallows a preflight failure and logs it', async () => {
      const ensure = jest.fn(() => Promise.reject(new Error('disk full')));
      const { environment, logger } = makeEnvironment({
        harnessPreflight: { ensure },
      });
      await expect(
        environment.runHarnessPreflight(ROOT_A),
      ).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('disk full'),
      );
    });
  });

  describe('piConfiguredAgent()', () => {
    const configs = [
      {
        id: 'agent-a',
        name: 'Agent A',
        providerId: 'anthropic',
        enabled: true,
        updatedAt: 1,
        credentialSource: 'instance' as const,
      },
    ];

    it('refuses effort and files on a configured Pi lane with guidance', () => {
      expect(() =>
        AgentSpawnEnvironment.piConfiguredAgent(configs, 'agent-a', {
          effort: 'low',
        } as never),
      ).toThrow(/saved agent/i);
      expect(() =>
        AgentSpawnEnvironment.piConfiguredAgent(configs, 'agent-a', {
          files: ['src/index.ts'],
        } as never),
      ).toThrow(/task text/i);
    });
  });
});
