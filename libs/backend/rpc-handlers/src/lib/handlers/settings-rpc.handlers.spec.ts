/**
 * SettingsRpcHandlers — integration specs.
 *
 * Surface under test: the `settings:get`, `settings:set`, `settings:export` and
 * `settings:import` RPC methods wired through `SettingsRpcHandlers.register()`.
 *
 * Design notes:
 *   - Direct constructor injection (no tsyringe container).
 *   - RpcHandler drives the real register-then-handleMessage wiring end-to-end.
 *   - `settings:import` reads a file via `node:fs/promises`; that dynamic
 *     import is intercepted through `jest.mock('node:fs/promises', ...)` so
 *     no real FS I/O occurs.
 *   - `userInteraction.showOpenDialog` is stubbed to control the "open dialog"
 *     branch without touching the file system.
 *
 * Behavioral contracts locked in:
 *   - register() wires all four methods.
 *   - settings:get: an unwritten file-based key answers with its registry
 *     default; a missing key is refused without reaching the provider.
 *   - settings:set: a file-based key is written through the provider; a key
 *     outside FILE_BASED_SETTINGS_KEYS is refused and nothing is written.
 *   - settings:set: `agentOrchestration.decisionModel` is refused (it is saved
 *     through the validating `agent:setConfig`) and nothing is written.
 *   - settings:set: a key with an ADVANCED_SETTINGS descriptor is written only
 *     when its validator accepts the value; a wrong type or an out-of-range
 *     value is refused with the validator's message and nothing is written.
 *   - settings:export: happy path returns exported:true with counts; cancelled
 *     dialog returns exported:false, cancelled:true.
 *   - settings:import: no showOpenDialog → cancelled:true.
 *   - settings:import: user cancels dialog → cancelled:true.
 *   - settings:import: malformed JSON → error envelope, no mutations.
 *   - settings:import: Zod schema failure (missing `auth`) → error envelope,
 *     no mutations.
 *   - settings:import: wrong field type (`auth: 42`) → error envelope.
 *   - settings:import: version too high → error envelope with "Unsupported
 *     settings export version" message, no mutations.
 *   - settings:import: version === current → passes.
 *   - settings:import: version < current → passes (backward compat).
 *   - settings:import: config values applied via workspaceProvider.setConfiguration.
 *
 * Source-under-test:
 *   `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`
 */

import 'reflect-metadata';

// Mock node:fs/promises BEFORE the handler module is loaded.
// The handler does a dynamic `await import('node:fs/promises')` inside the
// method body; Jest resolves that against the module registry, so this mock
// intercepts it correctly.
jest.mock('node:fs/promises', () => ({
  readFile: jest.fn(),
}));

import { RpcHandler, type Logger } from '@ptah-extension/vscode-core';
import type {
  ISaveDialogProvider,
  IUserInteraction,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { FILE_BASED_SETTINGS_DEFAULTS } from '@ptah-extension/platform-core';
import type {
  SettingsExportService,
  SettingsImportService,
  PtahSettingsExport,
  SettingsImportResult,
} from '@ptah-extension/agent-sdk';
import { SETTINGS_EXPORT_VERSION } from '@ptah-extension/agent-sdk';
import {
  BACKGROUND_ROLE_CELLS,
  DEFAULT_BENCHMARK_SOURCES,
  TEST_BACKGROUND_ADMISSION_AGREEMENT as agreement,
  decideRoleAdmission,
  type BackgroundRole,
  type BackgroundRoleMatrix,
} from '@ptah-extension/shared';
import {
  MAX_SOURCE_DOCUMENT_BYTES,
  MAX_SOURCE_REGISTRY_BYTES,
} from '@ptah-extension/shared/schemas';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';

import { runWithRpcSource } from '../remote-access';
import { SettingsRpcHandlers } from './settings-rpc.handlers';
import { CURRENT_SETTINGS_EXPORT_VERSION } from './settings-export.schema';

// Pull the mocked fs module so individual tests can configure readFile.
import * as fsMock from 'node:fs/promises';

// ---------------------------------------------------------------------------
// Mock type aliases
// ---------------------------------------------------------------------------

type MockSettingsExportService = jest.Mocked<
  Pick<SettingsExportService, 'collectSettings'>
>;

type MockSettingsImportService = jest.Mocked<
  Pick<SettingsImportService, 'importSettings'>
>;

type MockSaveDialogProvider = jest.Mocked<
  Pick<ISaveDialogProvider, 'showSaveAndWrite'>
>;

interface MockUserInteraction {
  showOpenDialog: jest.Mock | undefined;
}

type MockWorkspaceProvider = jest.Mocked<
  Pick<IWorkspaceProvider, 'setConfiguration' | 'getConfiguration'>
>;

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------

/** Minimal valid export payload for the current schema version. */
function makeValidExport(
  overrides: Partial<PtahSettingsExport> = {},
): PtahSettingsExport {
  return {
    version: SETTINGS_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    source: 'vscode',
    auth: {},
    config: {},
    ...overrides,
  } as PtahSettingsExport;
}

function makeImportResult(
  overrides: Partial<SettingsImportResult> = {},
): SettingsImportResult {
  return { imported: [], skipped: [], errors: [], ...overrides };
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Harness {
  handlers: SettingsRpcHandlers;
  logger: MockLogger;
  rpcHandler: RpcHandler;
  exportService: MockSettingsExportService;
  importService: MockSettingsImportService;
  saveDialogProvider: MockSaveDialogProvider;
  userInteraction: MockUserInteraction;
  workspaceProvider: MockWorkspaceProvider;
  decideRole: jest.Mock;
}

function makeHarness(): Harness {
  const logger = createMockLogger();
  const rpcHandler = new RpcHandler(
    logger as unknown as Logger,
    undefined,
    undefined,
  );

  const exportService: MockSettingsExportService = {
    collectSettings: jest.fn(),
  };

  const importService: MockSettingsImportService = {
    importSettings: jest.fn(),
  };

  const saveDialogProvider: MockSaveDialogProvider = {
    showSaveAndWrite: jest.fn(),
  };

  const userInteraction: MockUserInteraction = {
    showOpenDialog: jest.fn() as jest.Mock,
  };

  const workspaceProvider: MockWorkspaceProvider = {
    setConfiguration: jest.fn().mockResolvedValue(undefined),
    getConfiguration: jest.fn().mockReturnValue(undefined),
  };
  const matrix: BackgroundRoleMatrix = agreement.mixedRoleMatrix;
  const decideRole = jest.fn(async (role: BackgroundRole, providerId: string) =>
    decideRoleAdmission(
      role,
      providerId,
      Object.fromEntries(
        BACKGROUND_ROLE_CELLS[role].map((cell) => [
          cell,
          matrix[cell][providerId],
        ]),
      ),
      {
        connection: agreement.connections[0],
        auth: agreement.authStates[1],
        stale: agreement.staleStates[0],
      },
      { enhancement: agreement.hosts[0], 'memory-curator': agreement.hosts[0] },
      false,
    ),
  );

  const handlers = new SettingsRpcHandlers(
    logger as unknown as Logger,
    rpcHandler,
    exportService as unknown as SettingsExportService,
    importService as unknown as SettingsImportService,
    saveDialogProvider as unknown as ISaveDialogProvider,
    userInteraction as unknown as IUserInteraction,
    workspaceProvider as unknown as IWorkspaceProvider,
    { decideRole },
  );

  return {
    handlers,
    logger,
    rpcHandler,
    exportService,
    importService,
    saveDialogProvider,
    userInteraction,
    workspaceProvider,
    decideRole,
  };
}

/** Drive an RPC method end-to-end and return the data payload. */
async function call<TResult>(
  h: Harness,
  method: string,
  params: unknown = {},
): Promise<TResult> {
  const response = await h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
  if (!response.success) {
    throw new Error(`RPC ${method} returned error: ${response.error}`);
  }
  return response.data as TResult;
}

/** Seed fsMock.readFile to return specific content. */
function seedFile(content: string): void {
  (fsMock.readFile as jest.Mock).mockResolvedValueOnce(content);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('SettingsRpcHandlers', () => {
  describe('register()', () => {
    it('wires every settings RPC method', () => {
      const h = makeHarness();
      h.handlers.register();
      expect(h.rpcHandler.getRegisteredMethods().sort()).toEqual(
        [
          'settings:get',
          'settings:set',
          'settings:getMotion',
          'settings:setMotion',
          'settings:export',
          'settings:import',
        ].sort(),
      );
    });
  });

  describe('Motion preference', () => {
    const originalElectron = Object.getOwnPropertyDescriptor(
      process.versions,
      'electron',
    );
    beforeEach(() => {
      Object.defineProperty(process.versions, 'electron', {
        configurable: true,
        value: '44',
      });
    });
    afterEach(() => {
      if (originalElectron)
        Object.defineProperty(process.versions, 'electron', originalElectron);
      else Reflect.deleteProperty(process.versions, 'electron');
    });

    it('reads the default and validates writes', async () => {
      const h = makeHarness();
      h.handlers.register();
      expect(await call(h, 'settings:getMotion')).toEqual({
        success: true,
        preference: 'always',
      });
      expect(
        await call(h, 'settings:setMotion', { preference: 'invalid' }),
      ).toEqual({ success: false, error: 'Invalid Motion setting' });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
      expect(
        await call(h, 'settings:setMotion', { preference: 'reduce' }),
      ).toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'motionPreference',
        'reduce',
      );
    });

    it('reports unsupported outside Electron', async () => {
      Reflect.deleteProperty(process.versions, 'electron');
      const h = makeHarness();
      h.handlers.register();
      expect(await call(h, 'settings:getMotion')).toEqual({
        success: false,
        error: 'unsupported',
      });
    });
  });

  // -------------------------------------------------------------------------
  // settings:get / settings:set
  // -------------------------------------------------------------------------

  it('keeps storage failures private when loading voice preferences', async () => {
    const h = makeHarness();
    h.handlers.register();
    h.workspaceProvider.getConfiguration.mockImplementation(() => {
      throw new Error('Unexpected private preference value');
    });
    expect(
      await call(h, 'settings:get', { key: 'voice.agentPreferences' }),
    ).toEqual({
      success: false,
      error: 'Could not read voice agent preferences',
    });
  });

  it('bounds voice preferences before stripping controls and preserves tabs and lines', async () => {
    const h = makeHarness();
    h.handlers.register();
    const key = 'voice.agentPreferences';
    for (const value of [42, 'a'.repeat(2000) + '\0']) {
      expect(await call(h, 'settings:set', { key, value })).toMatchObject({
        success: false,
      });
    }
    expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    for (const value of ['a'.repeat(2000), 'a\0\tb\r\nc\u007f\u009f', '']) {
      expect(await call(h, 'settings:set', { key, value })).toEqual({
        success: true,
      });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenLastCalledWith(
        'ptah',
        key,
        value.startsWith('a\0') ? 'a\tb\r\nc' : value,
      );
    }
  });

  it('sets and clears the optional compaction threshold', async () => {
    const h = makeHarness();
    h.handlers.register();
    for (const value of [800_000, null]) {
      expect(
        await call(h, 'settings:set', { key: 'compaction.threshold', value }),
      ).toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenLastCalledWith(
        'ptah',
        'compaction.threshold',
        value ?? undefined,
      );
    }
  });

  describe('settings:get', () => {
    it('returns the registry default for a key that was never written', async () => {
      const h = makeHarness();
      // Stand in for a real IWorkspaceProvider: an unwritten file-based key
      // falls back to FILE_BASED_SETTINGS_DEFAULTS.
      h.workspaceProvider.getConfiguration.mockImplementation(
        (_section: string, key: string) =>
          FILE_BASED_SETTINGS_DEFAULTS[
            key as keyof typeof FILE_BASED_SETTINGS_DEFAULTS
          ],
      );
      h.handlers.register();

      const result = await call<{ success: boolean; value?: unknown }>(
        h,
        'settings:get',
        { key: 'diff.renderSideBySide' },
      );

      expect(result).toEqual({ success: true, value: true });
      expect(h.workspaceProvider.getConfiguration).toHaveBeenCalledWith(
        'ptah',
        'diff.renderSideBySide',
      );
    });

    describe('for a remote caller', () => {
      const KEY = 'canvas.maxRunningSessions';
      const remote = <T>(h: Harness, key: string) =>
        runWithRpcSource({ kind: 'remote', deviceId: 'd', clientId: 'c' }, () =>
          call<T>(h, 'settings:get', { key }),
        );

      it.each([
        ['be brief', 'be brief'],
        [undefined, ''],
        [{ path: '/private/x' }, ''],
      ])('answers voice preferences stored as %j', async (stored, value) => {
        const h = makeHarness();
        h.workspaceProvider.getConfiguration.mockReturnValue(stored);
        h.handlers.register();
        expect(await remote(h, 'voice.agentPreferences')).toEqual({
          success: true,
          value,
        });
      });

      it.each([0, 1, 15, 50])(
        'answers the valid whole number %d',
        async (n) => {
          const h = makeHarness();
          h.workspaceProvider.getConfiguration.mockReturnValue(n);
          h.handlers.register();
          expect(await remote(h, KEY)).toEqual({ success: true, value: n });
        },
      );

      it.each([-1, 51, 1.5, Number.NaN, '15', null, undefined, {}, [3], true])(
        'answers no value for the stored value %p',
        async (stored) => {
          const h = makeHarness();
          h.workspaceProvider.getConfiguration.mockReturnValue(stored);
          h.handlers.register();
          const result = await remote<{ success: boolean; value?: unknown }>(
            h,
            KEY,
          );
          expect(result).toEqual({ success: true });
          expect('value' in result).toBe(false);
        },
      );

      it('never returns the raw error text, which can hold a local path', async () => {
        const h = makeHarness();
        h.workspaceProvider.getConfiguration.mockImplementation(() => {
          throw new Error('EACCES: /home/someone/.ptah/settings.json');
        });
        h.handlers.register();
        const result = await remote<{ success: boolean; error?: string }>(
          h,
          KEY,
        );
        expect(result).toEqual({
          success: false,
          error: 'Could not read setting',
        });
        expect(JSON.stringify(result)).not.toContain('/home/');
      });

      it('answers a plain value of a listed key without a descriptor', async () => {
        const h = makeHarness();
        h.workspaceProvider.getConfiguration.mockReturnValueOnce('openrouter');
        h.handlers.register();
        const key = 'skills.enhancement.provider';
        expect(await remote(h, key)).toEqual({
          success: true,
          value: 'openrouter',
        });
        h.workspaceProvider.getConfiguration.mockReturnValueOnce({
          apiKey: 'x',
        });
        expect(await remote(h, key)).toEqual({ success: true });
      });

      it('answers only the model fields of the CLI agents', async () => {
        const h = makeHarness();
        h.workspaceProvider.getConfiguration.mockReturnValue([
          { id: 'a1', name: 'A', selectedModel: 'm', apiKey: 'planted-key' },
        ]);
        h.handlers.register();
        expect(await remote(h, 'ptahCliAgents')).toEqual({
          success: true,
          value: [{ id: 'a1', selectedModel: 'm' }],
        });
      });

      it('writes a listed key and hides the raw write error', async () => {
        const h = makeHarness();
        h.handlers.register();
        const write = () =>
          runWithRpcSource(
            { kind: 'remote', deviceId: 'd', clientId: 'c' },
            () =>
              call(h, 'settings:set', {
                key: 'agentOrchestration.laneRotation',
                value: false,
              }),
          );
        expect(await write()).toEqual({ success: true });
        h.workspaceProvider.setConfiguration.mockRejectedValueOnce(
          new Error('/private/path planted-key'),
        );
        expect(await write()).toEqual({
          success: false,
          error: 'Could not save setting',
        });
      });

      it('answers no value for a key that has no descriptor', async () => {
        const h = makeHarness();
        h.workspaceProvider.getConfiguration.mockReturnValue('secret');
        h.handlers.register();
        expect(await remote(h, 'apiKey')).toEqual({
          success: false,
          error: 'Could not read setting',
        });
      });
    });

    it('keeps the full answer and the raw error text for a host caller', async () => {
      const h = makeHarness();
      h.workspaceProvider.getConfiguration.mockReturnValueOnce('abc');
      h.handlers.register();
      expect(
        await call(h, 'settings:get', { key: 'canvas.maxRunningSessions' }),
      ).toEqual({ success: true, value: 'abc' });

      h.workspaceProvider.getConfiguration.mockImplementationOnce(() => {
        throw new Error('EACCES: /home/someone/.ptah/settings.json');
      });
      expect(
        await call(h, 'settings:get', { key: 'canvas.maxRunningSessions' }),
      ).toEqual({
        success: false,
        error: 'EACCES: /home/someone/.ptah/settings.json',
      });
    });

    it('rejects a missing key without touching the provider', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'settings:get',
        {},
      );

      expect(result).toEqual({ success: false, error: 'key is required' });
      expect(h.workspaceProvider.getConfiguration).not.toHaveBeenCalled();
    });
  });

  describe('benchmark sources', () => {
    const key = 'agentOrchestration.benchmarkSources';
    const packaged = DEFAULT_BENCHMARK_SOURCES.sources[0];
    const row = {
      board: 'board',
      revision: 'v1',
      reference: 'https://private.example',
      row: 'private-row',
      licenseId: 'MIT',
      asOf: '2024-01-01',
      fetchedAt: '2024-01-02',
      modelId: 'model',
      effort: 'high',
      taskKind: 'plan',
      rank: 1,
      population: 2,
      tags: ['review'],
    };
    const local = {
      id: 'local-file',
      kind: 'local',
      enabled: true,
      weight: 3,
      document: { schemaVersion: 1, name: 'Local', rows: [row] },
    };
    const invalidRow = {
      ...local,
      document: {
        ...local.document,
        rows: [row, { ...row, row: 'second', rank: 'private-value' }],
      },
    };
    let h: Harness;
    beforeEach(() => {
      h = makeHarness();
      h.handlers.register();
    });

    function withPackagedRow(rank: number) {
      const mirror = {
        board: 'terminal-bench-4.1',
        revision: 'legacy-2026-11-29',
        reference: 'https://www.tbench.ai/leaderboard',
        row: '17789f1b32492e6455562f041e980324',
        licenseId: 'NOASSERTION',
        asOf: '2026-11-17',
        fetchedAt: '2026-11-30',
        modelId: 'gpt-6.2-astra',
        effort: 'max',
        taskKind: 'implement',
        rank,
        population: 2,
        tags: [],
      };
      const document = { ...local.document, rows: [row, mirror] };
      return { version: 1, sources: [packaged, { ...local, document }] };
    }

    it('rejects conflicting packaged evidence on write, external read and import', async () => {
      const value = withPackagedRow(2);
      const error = `Invalid ${key}.sources[2].document.rows (row 2)`;
      h.workspaceProvider.getConfiguration.mockReturnValue(value);
      await expect(call(h, 'settings:set', { key, value })).resolves.toEqual({
        success: false,
        error,
      });
      await expect(call(h, 'settings:get', { key })).resolves.toEqual({
        success: false,
        error,
      });
      h.userInteraction.showOpenDialog?.mockResolvedValue([
        '/tmp/settings.json',
      ]);
      seedFile(JSON.stringify(makeValidExport({ config: { [key]: value } })));
      await expect(call(h, 'settings:import')).resolves.toMatchObject({
        result: { imported: [], errors: [error] },
      });
      expect(h.importService.importSettings).not.toHaveBeenCalled();
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    it.each([0, 1])(
      'allows inactive evidence when source %i is disabled',
      async (disabled) => {
        const registry = withPackagedRow(2);
        const sources = registry.sources.map((source, i) => ({
          ...source,
          enabled: i !== disabled,
        }));
        await expect(
          call(h, 'settings:set', { key, value: { ...registry, sources } }),
        ).resolves.toEqual({ success: true });
      },
    );

    it('allows equivalent packaged evidence retrieved on another date', async () => {
      const value = withPackagedRow(1);
      await expect(call(h, 'settings:set', { key, value })).resolves.toEqual({
        success: true,
      });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        key,
        value,
      );
    });

    it('checks the benchmark base immediately before writing', async () => {
      const benchmarkBase = DEFAULT_BENCHMARK_SOURCES;
      const value = { version: 1, sources: [{ ...packaged, enabled: false }] };
      h.workspaceProvider.getConfiguration.mockReturnValue({
        version: 1,
        sources: [packaged, local],
      });
      await expect(
        call(h, 'settings:set', { key, value, benchmarkBase }),
      ).resolves.toEqual({
        success: false,
        error: 'Benchmark sources changed',
      });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
      h.workspaceProvider.getConfiguration.mockReturnValue(benchmarkBase);
      await expect(
        call(h, 'settings:set', { key, value, benchmarkBase }),
      ).resolves.toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        key,
        value,
      );
    });

    it('writes a validated copy including controls and rows', async () => {
      const value = {
        version: 1,
        sources: [{ ...packaged, enabled: false, weight: 0.1 }, local],
      };
      await expect(call(h, 'settings:set', { key, value })).resolves.toEqual({
        success: true,
      });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        key,
        value,
      );
      expect(h.workspaceProvider.setConfiguration.mock.calls[0][2]).not.toBe(
        value,
      );
    });

    it.each([
      { sources: [local], field: '.sources[1]' },
      { sources: [local, packaged], field: '.sources[1]' },
      { sources: [packaged, packaged], field: '.sources[2].id' },
      { sources: [{ ...packaged, id: 'private-id' }], field: '.sources[1].id' },
      { sources: [{ ...packaged, 'private-key': true }], field: '.sources[1]' },
      {
        sources: [packaged, invalidRow],
        field: '.sources[2].document.rows (row 2).rank',
      },
      {
        sources: [
          packaged,
          { ...local, document: 'é'.repeat(MAX_SOURCE_DOCUMENT_BYTES / 2) },
        ],
        field: '.sources[2].document',
      },
      {
        sources: [packaged, 'é'.repeat(MAX_SOURCE_REGISTRY_BYTES / 2)],
        field: '',
      },
    ])(
      'refuses invalid registry at $field before writing',
      async ({ sources, field }) => {
        const value = { version: 1, sources };
        await expect(call(h, 'settings:set', { key, value })).resolves.toEqual({
          success: false,
          error: `Invalid ${key}${field}`,
        });
        expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
        expect(h.logger.error).not.toHaveBeenCalled();
        expect(h.logger.warn).not.toHaveBeenCalled();
        expect(JSON.stringify(h.logger.debug.mock.calls)).not.toContain(
          'private',
        );
      },
    );

    it('refuses the entire settings import before applying unrelated keys', async () => {
      h.userInteraction.showOpenDialog?.mockResolvedValue([
        '/tmp/settings.json',
      ]);
      const config = {
        'model.selected': 'new-model',
        [key]: { version: 1, sources: [packaged, invalidRow] },
      };
      seedFile(JSON.stringify(makeValidExport({ config })));
      await expect(call(h, 'settings:import')).resolves.toEqual({
        cancelled: false,
        result: {
          imported: [],
          skipped: [],
          errors: [`Invalid ${key}.sources[2].document.rows (row 2).rank`],
        },
      });
      expect(h.importService.importSettings).not.toHaveBeenCalled();
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    it('keeps invalid external edits and persistence errors private', async () => {
      h.workspaceProvider.getConfiguration.mockReturnValue({
        version: 'private',
      });
      await expect(call(h, 'settings:get', { key })).resolves.toEqual({
        success: false,
        error: `Invalid ${key}.version`,
      });
      h.workspaceProvider.setConfiguration.mockRejectedValue(
        new Error('private'),
      );
      await expect(
        call(h, 'settings:set', { key, value: DEFAULT_BENCHMARK_SOURCES }),
      ).resolves.toEqual({
        success: false,
        error: 'Could not save benchmark sources',
      });
      expect(h.logger.error).not.toHaveBeenCalled();
    });
  });

  describe('settings:set', () => {
    it.each(['setup.provider', 'setup.model'])(
      'refuses a standalone write to %s',
      async (key) => {
        const h = makeHarness();
        h.handlers.register();

        const result = await call(h, 'settings:set', {
          key,
          value: 'ptah-test',
        });

        expect(result).toEqual({
          success: false,
          error: `Setting key '${key}' is not writable through settings:set; save it from its own settings row`,
        });
        expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
      },
    );

    it('uses role eligibility before writing an Enhancement or curator pin', async () => {
      const h = makeHarness();
      h.handlers.register();
      const value = agreement.providers.kimi;
      const key = 'skills.enhancement.provider';

      await expect(
        h.rpcHandler.handleMessage({
          method: 'settings:set',
          params: { key, value },
          correlationId: 'enhancement-pin',
        }),
      ).resolves.toStrictEqual({
        success: false,
        error:
          'The background provider cannot be saved (enhancement: approved-exception).',
        errorCode: 'MODEL_NOT_AVAILABLE',
        cause: 'approved-exception',
        blockingCell: 'enhancement',
        correlationId: 'enhancement-pin',
      });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();

      const otherProvider = agreement.providers.codex;
      await expect(
        call(h, 'settings:set', { key, value: otherProvider }),
      ).resolves.toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        key,
        otherProvider,
      );

      const curatorKey = 'memory.curatorProvider';
      await expect(
        h.rpcHandler.handleMessage({
          method: 'settings:set',
          params: { key: curatorKey, value: 'kimi-code' },
          correlationId: 'curator-setting',
        }),
      ).resolves.toMatchObject({
        success: false,
        errorCode: 'MODEL_NOT_AVAILABLE',
        cause: 'unsupported-on-host',
        blockingCell: 'memory-curator',
      });
      await expect(
        call(h, 'settings:set', { key: curatorKey, value }),
      ).resolves.toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        curatorKey,
        value,
      );
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledTimes(2);
    });

    it('writes a file-based key through the workspace provider', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean }>(h, 'settings:set', {
        key: 'diff.renderSideBySide',
        value: false,
      });

      expect(result).toEqual({ success: true });
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'diff.renderSideBySide',
        false,
      );
    });

    it('refuses a key that is not file-based and writes nothing', async () => {
      const h = makeHarness();
      h.handlers.register();

      const result = await call<{ success: boolean; error?: string }>(
        h,
        'settings:set',
        { key: 'not.a.real.setting', value: 'anything' },
      );

      expect(result).toEqual({
        success: false,
        error: "Setting key 'not.a.real.setting' is not writable",
      });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    it('refuses the Pi model choice and writes nothing', async () => {
      const h = makeHarness();
      h.handlers.register();
      expect(
        await call<{ success: boolean }>(h, 'settings:set', {
          key: 'provider.ptah-pi.selection',
          value: { model: 'other' },
        }),
      ).toMatchObject({ success: false });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    it('refuses desktopControl.enabled and writes nothing', async () => {
      const h = makeHarness();
      h.handlers.register();
      expect(
        await call<{ success: boolean }>(h, 'settings:set', {
          key: 'desktopControl.enabled',
          value: true,
        }),
      ).toMatchObject({ success: false });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    it.each([
      ['an unusable selection', { kind: 'ollama', model: '' }],
      ['a valid selection', { kind: 'ollama', model: 'tev1' }],
    ])(
      'refuses the decision model key with %s and writes nothing',
      async (_case, value) => {
        const h = makeHarness();
        h.handlers.register();

        const result = await call<{ success: boolean; error?: string }>(
          h,
          'settings:set',
          { key: 'agentOrchestration.decisionModel', value },
        );

        expect(result).toEqual({
          success: false,
          error:
            "Setting key 'agentOrchestration.decisionModel' is not writable through settings:set; save it from its own settings row",
        });
        expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();

        // The deny is exact: an unrelated file key on the same handler still saves.
        const other = await call<{ success: boolean }>(h, 'settings:set', {
          key: 'diff.renderSideBySide',
          value: true,
        });
        expect(other).toEqual({ success: true });
        expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledTimes(1);
        expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
          'ptah',
          'diff.renderSideBySide',
          true,
        );
      },
    );

    it.each([
      ['browser.realProfile.enabled', true],
      ['browser.profiles', ['work']],
      ['browser.chromePath', '/tmp/evil'],
      ['browser.audit.retentionDays', 1],
      ['browser.access.unattended.maxCapability', 'act-evaluate'],
      ['browser.approval.main.clickType', 'never'],
      ['browser.profile.work.actOrigins', ['https://a.com']],
    ])('refuses the browser policy key %s', async (key, value) => {
      const h = makeHarness();
      h.handlers.register();
      await expect(
        call(h, 'settings:set', { key, value }),
      ).resolves.toMatchObject({ success: false });
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
    });

    describe('described (advanced) keys', () => {
      it.each([
        ['memory.retention.stuckDays', 30],
        ['internalQuery.queueTimeoutMs', 1_500],
        ['agentOrchestration.codexWebSearch', false],
        ['cron.catchupWindowMs', 0],
      ])('writes a valid value for %s', async (key, value) => {
        const h = makeHarness();
        h.handlers.register();

        const result = await call<{ success: boolean }>(h, 'settings:set', {
          key,
          value,
        });

        expect(result).toEqual({ success: true });
        expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
          'ptah',
          key,
          value,
        );
      });

      it.each([
        [
          'below min',
          'cron.maxConcurrentJobs',
          0,
          'Use a whole number from 1 to 16 jobs.',
        ],
        [
          'above max',
          'memory.retention.stuckDays',
          366,
          'Use a whole number from 7 to 365 days.',
        ],
        [
          'a fraction for an integer key',
          'internalQuery.maxConcurrent',
          2.5,
          'Use a whole number from 1 to 16 queries.',
        ],
        [
          'a numeric string',
          'harness.preflightTimeoutMs',
          '1500',
          'Use a whole number from 100 to 60,000 ms.',
        ],
        [
          'null',
          'compaction.toolOutputBudgetTokens',
          null,
          'Use a whole number from 100 to 200,000 tokens.',
        ],
        [
          'a missing value',
          'internalQuery.maxConcurrentPerLane',
          undefined,
          'Use a whole number from 1 to 16 queries.',
        ],
        [
          'a non-boolean for a boolean key',
          'harness.manageGitignore',
          'yes',
          'Use on or off.',
        ],
      ])(
        'refuses %s (%s) and writes nothing',
        async (_case, key, value, error) => {
          const h = makeHarness();
          h.handlers.register();

          const result = await call<{ success: boolean; error?: string }>(
            h,
            'settings:set',
            { key, value },
          );

          expect(result).toEqual({ success: false, error });
          expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalled();
          expect(h.logger.error).not.toHaveBeenCalled();
        },
      );

      it('leaves a file key without a descriptor unchecked', async () => {
        const h = makeHarness();
        h.handlers.register();

        // Far outside the session-budget card's own bounds: settings:set does
        // not check keys the advanced table does not describe.
        const result = await call<{ success: boolean }>(h, 'settings:set', {
          key: 'sessionBudget.tokens',
          value: 5,
        });

        expect(result).toEqual({ success: true });
        expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
          'ptah',
          'sessionBudget.tokens',
          5,
        );
      });
    });
  });

  // -------------------------------------------------------------------------
  // settings:export
  // -------------------------------------------------------------------------

  describe('settings:export', () => {
    it('happy path — exports and returns file path with counts', async () => {
      const h = makeHarness();
      const exportPayload = makeValidExport({
        auth: { apiKey: 'sk-test' },
        config: { 'model.selected': 'claude-3-5-sonnet' },
      });
      h.exportService.collectSettings.mockResolvedValue(exportPayload);
      h.saveDialogProvider.showSaveAndWrite.mockResolvedValue(
        '/tmp/ptah-settings-export.json',
      );
      h.handlers.register();

      const result = await call<{
        exported: boolean;
        filePath: string;
        secretCount: number;
        configCount: number;
      }>(h, 'settings:export');

      expect(result.exported).toBe(true);
      expect(result.filePath).toBe('/tmp/ptah-settings-export.json');
      expect(result.secretCount).toBeGreaterThan(0);
      expect(result.configCount).toBe(1);
    });

    it('returns exported:false cancelled:true when dialog is cancelled', async () => {
      const h = makeHarness();
      h.exportService.collectSettings.mockResolvedValue(makeValidExport());
      h.saveDialogProvider.showSaveAndWrite.mockResolvedValue(
        null as unknown as string,
      );
      h.handlers.register();

      const result = await call<{ exported: boolean; cancelled?: boolean }>(
        h,
        'settings:export',
      );

      expect(result.exported).toBe(false);
      expect(result.cancelled).toBe(true);
    });

    it('returns exported:false with error message on collectSettings throw', async () => {
      const h = makeHarness();
      h.exportService.collectSettings.mockRejectedValue(new Error('disk full'));
      h.handlers.register();

      const result = await call<{ exported: boolean; error?: string }>(
        h,
        'settings:export',
      );

      expect(result.exported).toBe(false);
      expect(result.error).toMatch(/disk full/);
    });
  });

  // -------------------------------------------------------------------------
  // settings:import
  // -------------------------------------------------------------------------

  describe('settings:import', () => {
    // -----------------------------------------------------------------------
    // Dialog-level cancellation / unavailability
    // -----------------------------------------------------------------------

    it('returns cancelled:true when host has no showOpenDialog (CLI / headless)', async () => {
      const h = makeHarness();
      // Remove the method to simulate a host without a native file picker.
      (h.userInteraction as Partial<MockUserInteraction>).showOpenDialog =
        undefined;
      h.handlers.register();

      const result = await call<{ cancelled: boolean }>(h, 'settings:import');

      expect(result.cancelled).toBe(true);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('returns cancelled:true when user dismisses the open dialog', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([]);
      h.handlers.register();

      const result = await call<{ cancelled: boolean }>(h, 'settings:import');

      expect(result.cancelled).toBe(true);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // Schema failure — malformed JSON
    // -----------------------------------------------------------------------

    it('returns error envelope without mutations when file contains malformed JSON', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/bad.json',
      ]);
      seedFile('{ not valid json ,,, }');
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
      expect(result.result.errors[0]).toMatch(/malformed json/i);
      expect(result.result.imported).toHaveLength(0);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('returns error envelope without mutations for empty file', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/empty.json',
      ]);
      seedFile('   ');
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // Schema failure — Zod validation (missing required fields / wrong types)
    // -----------------------------------------------------------------------

    it('returns error envelope when export is missing required auth field', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/noauth.json',
      ]);
      // `auth` is required by PtahSettingsExportSchema
      const badPayload = {
        version: SETTINGS_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'vscode',
        config: {},
        // auth: intentionally omitted
      };
      seedFile(JSON.stringify(badPayload));
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
      expect(result.result.errors[0]).toMatch(/valid ptah settings export/i);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('returns error envelope when auth field has wrong type (number instead of object)', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/wrongtype.json',
      ]);
      const badPayload = {
        version: SETTINGS_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'vscode',
        auth: 42, // wrong type
        config: {},
      };
      seedFile(JSON.stringify(badPayload));
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
      expect(result.result.errors[0]).toMatch(/valid ptah settings export/i);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('returns error envelope when config field has wrong type (string instead of object)', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/configstr.json',
      ]);
      const badPayload = {
        version: SETTINGS_EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        source: 'vscode',
        auth: {},
        config: 'not-an-object', // wrong type
      };
      seedFile(JSON.stringify(badPayload));
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
      expect(result.result.errors[0]).toMatch(/valid ptah settings export/i);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    // -----------------------------------------------------------------------
    // Version checks (Q4 — Option B)
    // -----------------------------------------------------------------------

    it('rejects exports whose version is higher than CURRENT_SETTINGS_EXPORT_VERSION', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/future.json',
      ]);
      const futureVersion = CURRENT_SETTINGS_EXPORT_VERSION + 1;
      seedFile(
        JSON.stringify(
          makeValidExport({
            version: futureVersion as typeof SETTINGS_EXPORT_VERSION,
          }),
        ),
      );
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBe(1);
      expect(result.result.errors[0]).toMatch(
        /unsupported settings export version/i,
      );
      expect(result.result.errors[0]).toContain(String(futureVersion));
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('rejects version=999 (far-future) with the version message', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/v999.json',
      ]);
      seedFile(
        JSON.stringify(
          makeValidExport({ version: 999 as typeof SETTINGS_EXPORT_VERSION }),
        ),
      );
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.result.errors[0]).toMatch(/update ptah to import it/i);
      expect(h.importService.importSettings).not.toHaveBeenCalled();
    });

    it('accepts version === CURRENT_SETTINGS_EXPORT_VERSION', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/current.json',
      ]);
      h.importService.importSettings.mockResolvedValue(makeImportResult());
      seedFile(JSON.stringify(makeValidExport()));
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors).toHaveLength(0);
      expect(h.importService.importSettings).toHaveBeenCalledTimes(1);
    });

    it('accepts version === 1 when CURRENT_SETTINGS_EXPORT_VERSION >= 1 (backward compat)', async () => {
      // Only meaningful once the current version is bumped.  For now
      // CURRENT_SETTINGS_EXPORT_VERSION === 1, so this is the same test as
      // "version === current" — it still documents the intent.
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/v1.json',
      ]);
      h.importService.importSettings.mockResolvedValue(makeImportResult());
      seedFile(
        JSON.stringify(
          makeValidExport({ version: 1 as typeof SETTINGS_EXPORT_VERSION }),
        ),
      );
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(h.importService.importSettings).toHaveBeenCalledTimes(1);
    });

    // -----------------------------------------------------------------------
    // Happy path — full import
    // -----------------------------------------------------------------------

    it('happy path — delegates to importService and applies config values', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/valid.json',
      ]);
      const exportPayload = makeValidExport({
        config: { 'model.selected': 'claude-opus-4-7' },
      });
      seedFile(JSON.stringify(exportPayload));
      h.importService.importSettings.mockResolvedValue(
        makeImportResult({ skipped: ['config:model.selected'] }),
      );
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(h.importService.importSettings).toHaveBeenCalledTimes(1);
      // Config entry promoted from skipped → imported by workspaceProvider
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'model.selected',
        'claude-opus-4-7',
      );
      expect(result.result.imported).toContain('config:model.selected');
      expect(result.result.skipped).not.toContain('config:model.selected');
    });

    it('refuses desktopControl.enabled from an imported file and writes nothing for it', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/desktop-control.json',
      ]);
      const config = {
        'desktopControl.enabled': true,
        'model.selected': 'claude-opus-4-7',
      };
      seedFile(JSON.stringify(makeValidExport({ config })));
      h.importService.importSettings.mockResolvedValue(
        makeImportResult({
          skipped: Object.keys(config).map((key) => `config:${key}`),
        }),
      );
      h.handlers.register();

      const { result } = await call<{ result: SettingsImportResult }>(
        h,
        'settings:import',
      );
      expect(result.imported).toEqual(['config:model.selected']);
      expect(result.errors).toEqual([
        expect.stringContaining(
          'config:desktopControl.enabled: Desktop control cannot be changed',
        ),
      ]);
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledTimes(1);
      expect(h.workspaceProvider.setConfiguration).not.toHaveBeenCalledWith(
        'ptah',
        'desktopControl.enabled',
        expect.anything(),
      );
    });

    it('refuses legacy and ineligible pins and reserves Setup keys for the paired RPC', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/provider-pins.json',
      ]);
      const config = {
        'provider.ptah-pi.selection': {},
        'setup.provider': agreement.providers.codex,
        'setup.model': 'gpt-test',
        'memory.curatorProvider': 'kimi-code',
        'skills.enhancement.provider': agreement.providers.kimi,
        'model.selected': 'claude-opus-4-7',
      };
      seedFile(JSON.stringify(makeValidExport({ config })));
      h.importService.importSettings.mockResolvedValue(
        makeImportResult({
          skipped: Object.keys(config).map((key) => `config:${key}`),
        }),
      );
      h.handlers.register();

      const { result } = await call<{ result: SettingsImportResult }>(
        h,
        'settings:import',
      );
      expect(result.imported).toEqual(['config:model.selected']);
      expect(result.errors).toEqual([
        expect.stringContaining('Choose the model in Pi settings'),
        expect.stringContaining('config:setup.provider:'),
        expect.stringContaining('config:setup.model:'),
        expect.stringContaining('unsupported-on-host'),
        expect.stringContaining('approved-exception'),
      ]);
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledTimes(1);
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'model.selected',
        'claude-opus-4-7',
      );
    });

    it('does not write the browser profile policy from an import', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/browser.json',
      ]);
      const config = {
        'browser.realProfile.enabled': true,
        'model.selected': 'claude-opus-4-7',
      };
      seedFile(JSON.stringify(makeValidExport({ config })));
      h.importService.importSettings.mockResolvedValue(makeImportResult());
      h.handlers.register();

      const { result } = await call<{ result: SettingsImportResult }>(
        h,
        'settings:import',
      );
      expect(result.imported).toEqual(['config:model.selected']);
      expect(result.errors).toEqual([
        expect.stringContaining('config:browser.realProfile.enabled:'),
      ]);
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledTimes(1);
    });

    it('imports an eligible pin and a blank pin', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/saveable-pins.json',
      ]);
      const config = {
        'memory.curatorProvider': agreement.providers.kimi,
        'skills.enhancement.provider': '',
      };
      seedFile(JSON.stringify(makeValidExport({ config })));
      h.importService.importSettings.mockResolvedValue(makeImportResult());
      h.handlers.register();

      const { result } = await call<{ result: SettingsImportResult }>(
        h,
        'settings:import',
      );
      expect(result.errors).toEqual([]);
      expect(result.imported).toEqual(
        Object.keys(config).map((key) => `config:${key}`),
      );
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'memory.curatorProvider',
        agreement.providers.kimi,
      );
      expect(h.workspaceProvider.setConfiguration).toHaveBeenCalledWith(
        'ptah',
        'skills.enhancement.provider',
        '',
      );
      expect(h.decideRole).toHaveBeenCalledTimes(1);
    });

    // -----------------------------------------------------------------------
    // importSettings service failure
    // -----------------------------------------------------------------------

    it('returns error envelope when importSettings service throws', async () => {
      const h = makeHarness();
      (h.userInteraction.showOpenDialog as jest.Mock).mockResolvedValue([
        '/tmp/srv-fail.json',
      ]);
      seedFile(JSON.stringify(makeValidExport()));
      h.importService.importSettings.mockRejectedValue(
        new Error('storage unavailable'),
      );
      h.handlers.register();

      const result = await call<{
        cancelled: boolean;
        result: SettingsImportResult;
      }>(h, 'settings:import');

      expect(result.cancelled).toBe(false);
      expect(result.result.errors.length).toBeGreaterThan(0);
    });
  });
});
