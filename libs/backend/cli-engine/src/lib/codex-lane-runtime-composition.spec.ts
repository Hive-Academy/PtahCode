import 'reflect-metadata';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountRefService,
  CodexUsageRefResolver,
} from '@ptah-extension/auth-providers';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { container as rootContainer } from 'tsyringe';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type CodexAdapterFactory,
  type CodexLaneProfileResolver,
  type CodexLaneRuntimeProvider,
} from '@ptah-extension/cli-agent-runtime';
import {
  CODEX_RUNTIME_TOKENS,
  CodexAccountProbe,
  CodexRuntime,
  CodexSelectionSnapshot,
  type CodexContext,
  type CodexExecutionProfile,
  type CodexSelectionSnapshotPort,
} from '@ptah-extension/codex-runtime';
import { Logger } from '@ptah-extension/vscode-core';
import { registerCliCodexLaneFactory } from './codex-lane-runtime-composition';

describe('CLI Codex lane composition', () => {
  const logger = Object.create(Logger.prototype) as Logger;

  it('resolves the account service after composition and again for each home', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      registerCliCodexLaneFactory(scope, logger, {
        env: {},
        platform: { platform: 'linux', arch: 'x64' },
      });
      const { profiles } = scope
        .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
        .create() as unknown as { profiles: CodexLaneProfileResolver };
      expect(profiles.usageRefForHome).toEqual(expect.any(Function));
      const refForHome = jest.fn(async (home: string) =>
        home === '/tmp/codex-home-a' ? 'scope-a' : 'scope-b',
      );
      const useFactory = jest.fn(() => ({ refForHome }));
      scope.register<Pick<CodexAccountRefService, 'refForHome'>>(CodexAccountRefService, { useFactory });

      await expect(profiles.usageRefForHome?.('/tmp/codex-home-a')).resolves.toBe('scope-a');
      await expect(profiles.usageRefForHome?.('/tmp/codex-home-b')).resolves.toBe('scope-b');
      expect(refForHome.mock.calls).toEqual([['/tmp/codex-home-a'], ['/tmp/codex-home-b']]);
      expect(useFactory).toHaveBeenCalledTimes(2);
    } finally {
      await scope.dispose();
    }
  });

  it('opens the account database once before it reads ownership, and retries a failed open', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      const order: string[] = [];
      let open = false;
      let failNext = true;
      const openAndMigrate = jest.fn(async () => {
        order.push('open');
        if (failNext) {
          failNext = false;
          throw new Error('migration failed');
        }
        open = true;
      });
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: {
          get isOpen() {
            return open;
          },
          openAndMigrate,
        },
      });
      const refForHome = jest.fn(async () => {
        order.push(open ? 'ref' : 'ref-without-database');
        return 'ambient:fixture';
      });
      scope.register<Pick<CodexAccountRefService, 'refForHome'>>(CodexAccountRefService, {
        useValue: { refForHome } as Pick<CodexAccountRefService, 'refForHome'>,
      });
      registerCliCodexLaneFactory(scope, logger, {
        env: {},
        platform: { platform: 'linux', arch: 'x64' },
      });
      const { profiles } = scope
        .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
        .create() as unknown as { profiles: CodexLaneProfileResolver };

      // The first open fails: the lookup still runs and fails closed by itself.
      await expect(profiles.usageRefForHome?.('/tmp/codex-home')).resolves.toBe('ambient:fixture');
      // The next launch retries the open, and a third one reuses the open connection.
      await expect(profiles.usageRefForHome?.('/tmp/codex-home')).resolves.toBe('ambient:fixture');
      await expect(profiles.usageRefForHome?.('/tmp/codex-home')).resolves.toBe('ambient:fixture');
      expect(openAndMigrate).toHaveBeenCalledTimes(2);
      expect(order).toEqual(['open', 'ref-without-database', 'open', 'ref', 'ref']);
    } finally {
      await scope.dispose();
    }
  });

  it('reads ownership without a database when the host registers none, and opens one that registers later', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      const refForHome = jest.fn(async () => 'ambient:fixture');
      scope.register<Pick<CodexAccountRefService, 'refForHome'>>(CodexAccountRefService, {
        useValue: { refForHome } as Pick<CodexAccountRefService, 'refForHome'>,
      });
      registerCliCodexLaneFactory(scope, logger, {
        env: {},
        platform: { platform: 'linux', arch: 'x64' },
      });
      const { profiles } = scope
        .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
        .create() as unknown as { profiles: CodexLaneProfileResolver };
      await expect(profiles.usageRefForHome?.('/tmp/codex-home')).resolves.toBe('ambient:fixture');
      expect(refForHome).toHaveBeenCalledTimes(1);

      // SQLite registers after lane composition, and after a launch that found none.
      let open = false;
      const openAndMigrate = jest.fn(async () => { open = true; });
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: { get isOpen() { return open; }, openAndMigrate },
      });
      await expect(profiles.usageRefForHome?.('/tmp/codex-home')).resolves.toBe('ambient:fixture');
      expect(openAndMigrate).toHaveBeenCalledTimes(1);
    } finally {
      await scope.dispose();
    }
  });

  it('opens the account database once for two launches at the same time', async () => {
    const scope = rootContainer.createChildContainer();
    try {
      let open = false;
      let finish: () => void = () => undefined;
      const openAndMigrate = jest.fn(async () => {
        await new Promise<void>((resolve) => { finish = resolve; });
        open = true;
      });
      scope.register(PERSISTENCE_TOKENS.SQLITE_CONNECTION, {
        useValue: { get isOpen() { return open; }, openAndMigrate },
      });
      const refForHome = jest.fn(async () => (open ? 'ambient:fixture' : 'ref-without-database'));
      scope.register<Pick<CodexAccountRefService, 'refForHome'>>(CodexAccountRefService, {
        useValue: { refForHome } as Pick<CodexAccountRefService, 'refForHome'>,
      });
      registerCliCodexLaneFactory(scope, logger, {
        env: {},
        platform: { platform: 'linux', arch: 'x64' },
      });
      const { profiles } = scope
        .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
        .create() as unknown as { profiles: CodexLaneProfileResolver };
      const first = profiles.usageRefForHome?.('/tmp/codex-home-a');
      const second = profiles.usageRefForHome?.('/tmp/codex-home-b');
      await Promise.resolve();
      finish();
      await expect(first).resolves.toBe('ambient:fixture');
      await expect(second).resolves.toBe('ambient:fixture');
      expect(openAndMigrate).toHaveBeenCalledTimes(1);
    } finally {
      await scope.dispose();
    }
  });

  it('refuses launch before opening a runtime when ownership is degraded', async () => {
    const scope = rootContainer.createChildContainer();
    const home = realpathSync(tmpdir());
    const open = jest.spyOn(CodexRuntime.prototype, 'open');
    try {
      scope.registerInstance(CODEX_RUNTIME_TOKENS.SelectionSnapshot, {
        selectForOpen: async () => ({ selected: { path: '/tmp/codex' } }),
      });
      scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
      scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getConfiguration: (_section: string, _key: string, fallback: unknown) => fallback,
      });
      jest.spyOn(CodexAccountProbe, 'forHost').mockReturnValue({
        probe: async () => ({ status: 'signed-in', account: { type: 'chatgpt' } }),
      } as unknown as CodexAccountProbe);
      scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, {
        identifyHome: () => ({ kind: 'degraded' }),
      });
      scope.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(CodexUsageRefResolver, {
        resolve: jest.fn(),
      });
      registerCliCodexLaneFactory(scope, logger, {
        env: { CODEX_HOME: home },
        platform: { platform: 'linux', arch: 'x64' },
      });
      const lane = scope
        .resolve<CodexAdapterFactory>(CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY)
        .create();
      await expect(lane.runSdk?.({ workingDirectory: home, task: 'fixture' })).rejects.toMatchObject({
        name: 'ProviderAccountStoreError',
        code: 'unavailable-storage',
      });
      expect(open).not.toHaveBeenCalled();
    } finally {
      jest.restoreAllMocks();
      await scope.dispose();
    }
  });

  it.each([{ env: { CODEX_HOME: '' } }, { env: { HOME: '' } }])(
    'reports an explicitly empty Codex home as not installed for $env',
    async ({ env }) => {
      const container = rootContainer.createChildContainer();
      const selected = {
        path: '/bin/codex',
        version: '0.165.0',
        source: 'installed' as const,
        reason: 'Using installed Codex 0.165.0',
      };
      const selectForOpen = jest.fn(async () => ({ selected }));
      container.register<CodexSelectionSnapshotPort>(
        CODEX_RUNTIME_TOKENS.SelectionSnapshot,
        {
          useValue: {
            selectForOpen,
            current: () => selected,
            activateFallback: async () => selected,
            markUnsupported: () => undefined,
          },
        },
      );
      try {
        registerCliCodexLaneFactory(container, logger, {
          env,
          platform: { platform: 'linux', arch: 'x64' },
        });
        const lane = container
          .resolve<CodexAdapterFactory>(
            CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
          )
          .create();
        await expect(lane.detect()).resolves.toEqual({
          cli: 'codex',
          installed: false,
          messagingMode: 'steer',
        });
        expect(selectForOpen).toHaveBeenCalledTimes(1);
      } finally {
        await container.dispose();
      }
    },
  );

  it('keeps a non-empty HOME installed when the same binary resolves', async () => {
    const container = rootContainer.createChildContainer();
    const selected = {
      path: '/bin/codex',
      version: '0.165.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.165.0',
    };
    const selectForOpen = jest.fn(async () => ({ selected }));
    container.register<CodexSelectionSnapshotPort>(
      CODEX_RUNTIME_TOKENS.SelectionSnapshot,
      {
        useValue: {
          selectForOpen,
          current: () => selected,
          activateFallback: async () => selected,
          markUnsupported: () => undefined,
        },
      },
    );
    try {
      registerCliCodexLaneFactory(container, logger, {
        env: { HOME: '/tmp' },
        platform: { platform: 'linux', arch: 'x64' },
      });
      const lane = container
        .resolve<CodexAdapterFactory>(
          CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
        )
        .create();
      await expect(lane.detect()).resolves.toMatchObject({
        cli: 'codex',
        installed: true,
        path: '/bin/codex',
        version: '0.165.0',
      });
      expect(selectForOpen).toHaveBeenCalledTimes(1);
    } finally {
      await container.dispose();
    }
  });

  it.each([
    { platform: 'linux', arch: 'x64' },
    { platform: 'darwin', arch: 'arm64' },
    { platform: 'win32', arch: 'x64' },
  ])(
    'registers lanes and one snapshot on $platform/$arch',
    async (platform) => {
      const container = rootContainer.createChildContainer();
      try {
        registerCliCodexLaneFactory(container, logger, { env: {}, platform });
        expect(
          container.isRegistered(
            CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
          ),
        ).toBe(true);
        const snapshot = container.resolve<CodexSelectionSnapshotPort>(
          CODEX_RUNTIME_TOKENS.SelectionSnapshot,
        );
        expect(snapshot.selectForOpen).toEqual(expect.any(Function));
        registerCliCodexLaneFactory(container, logger, { env: {}, platform });
        expect(container.resolve(CODEX_RUNTIME_TOKENS.SelectionSnapshot)).toBe(
          snapshot,
        );
      } finally {
        await container.dispose();
      }
    },
  );

  it.each([
    ['chatgpt', 'openai-codex', 'subscription'],
    ['apiKey', 'codex-api', 'api-key'],
  ])(
    'pins %s to %s for execution and catalog and rechecks dispatch',
    async (type, providerId, mode) => {
      const scope = rootContainer.createChildContainer();
      const home = realpathSync(tmpdir());
      const log = jest.fn();
      const laneLogger = {
        debug: log,
        info: log,
        warn: log,
        error: log,
      } as unknown as Logger;
      const probe = jest
        .fn()
        .mockResolvedValue({ status: 'signed-in', account: { type } });
      const admit = jest.fn().mockResolvedValue(true);
      const readBillingMode = jest.fn().mockResolvedValue(mode);
      const open = jest
        .spyOn(CodexRuntime.prototype, 'open')
        .mockResolvedValue({ readBillingMode } as unknown as CodexContext);
      const selection = new CodexSelectionSnapshot({
        installedCandidates: async () => ['/installed'],
        bundledCandidate: async () => '/bundled',
        canonicalNativePath: async (path) => path,
        readVersion: async () => 'codex-cli 0.166.0',
      });
      scope.registerInstance(CODEX_RUNTIME_TOKENS.SelectionSnapshot, selection);
      scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
        admit,
      });
      scope.registerInstance(SDK_TOKENS.SDK_SESSION_METADATA_STORE, {});
      scope.registerInstance(SDK_TOKENS.SDK_PROCESS_SPAWNER, {});
      scope.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
        getConfiguration: (_section: string, _key: string, fallback: unknown) =>
          fallback,
      });
      jest
        .spyOn(CodexAccountProbe, 'forHost')
        .mockReturnValue({ probe } as unknown as CodexAccountProbe);
      try {
        registerCliCodexLaneFactory(scope, laneLogger, {
          env: { CODEX_HOME: home },
          platform: { platform: 'linux', arch: 'x64' },
        });
        const { profiles, runtime } = scope
          .resolve<CodexAdapterFactory>(
            CLI_AGENT_RUNTIME_TOKENS.CODEX_ADAPTER_FACTORY,
          )
          .create() as unknown as {
          profiles: CodexLaneProfileResolver;
          runtime: CodexLaneRuntimeProvider;
        };
        const options = { workingDirectory: home, task: 'fixture' };
        const { lane } = await profiles.resolve(options, 'first-turn');
        expect(lane.identity).toMatchObject({
          normalizedHome: home,
          providerId,
        });
        expect(probe).toHaveBeenCalledWith(
          home,
          expect.objectContaining({ refresh: true, includeQuota: true }),
        );

        const context = await runtime.openCatalog('/installed', home);
        try {
          expect(admit).toHaveBeenCalledWith(home, providerId);
          expect(admit.mock.invocationCallOrder[0]).toBeLessThan(
            open.mock.invocationCallOrder[0],
          );
          await expect(context.readBillingMode?.()).resolves.toBe(mode);
          const profile = open.mock.calls[0][0] as CodexExecutionProfile & {
            admitChatDispatch(home: string, id: string): Promise<boolean>;
          };
          expect(profile.providerId).toBe(providerId);
          await expect(
            profile.admitChatDispatch(home, providerId),
          ).resolves.toBe(true);
          admit.mockResolvedValue(false);
          await expect(
            profile.admitChatDispatch(home, providerId),
          ).resolves.toBe(false);
          await expect(profile.admitChatDispatch(home, 'codex')).resolves.toBe(
            false,
          );
          await expect(
            profile.admitChatDispatch(home + '-other', providerId),
          ).resolves.toBe(false);
          expect(admit).toHaveBeenCalledTimes(3);
          await expect(runtime.openCatalog('/installed', home)).rejects.toThrow(
            'Codex lane account unavailable.',
          );
          expect(open).toHaveBeenCalledTimes(1);
        } finally {
          await context.close();
        }
        probe.mockResolvedValueOnce({ status: 'signed-in' });
        await expect(profiles.resolve(options, 'first-turn')).rejects.toThrow(
          'Codex lane account unavailable.',
        );
        probe.mockRejectedValueOnce(new Error('PRIVATE_SENTINEL'));
        await expect(profiles.resolve(options, 'first-turn')).rejects.toThrow(
          /^Codex lane account unavailable\.$/,
        );
        const output = JSON.stringify(
          { lane, logs: log.mock.calls },
          (_key, value) => (value instanceof Error ? value.message : value),
        );
        expect(output).not.toContain('PRIVATE_SENTINEL');
      } finally {
        jest.restoreAllMocks();
        await scope.dispose();
      }
    },
  );
});
