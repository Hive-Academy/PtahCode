/**
 * OutputStyleRpcHandlers — unit specs (plan §13, TASK_2026_197 B4).
 *
 * Coverage:
 *   METHODS               — the six names, and the manifest entry claims them
 *   register()            — wires all six
 *   every method          — malformed params → INVALID_PARAMS via RpcUserError
 *   every named method    — traversal / reserved device names rejected with
 *                           ZERO filesystem calls
 *   Req 7.6               — no absolute host path, no raw exception text
 *   Req 4.4               — save with a changed name rebinds the selection in
 *                           the SAME call
 *   Req 4.6               — delete of the active style clears it
 *   Req 2.4               — activating `default` / `null` clears the selection
 *   E5                    — diagnose reports an orphaned selection
 *
 * The output-styles services are the REAL ones over a mock filesystem, not
 * stubs. The two behaviours this batch actually owns — rebind and clear — are
 * decisions made from what the writer reports, so a stubbed writer would let
 * the spec agree with itself about a contract it invented.
 *
 * Source-under-test:
 *   libs/backend/rpc-handlers/src/lib/handlers/output-style-rpc.handlers.ts
 */

// ---------------------------------------------------------------------------
// Importing the manifest pulls in every handler class. Same stubs as
// `rpc-allowlist.spec.ts` — see `test-utils/heavy-module-mocks.ts`.
// ---------------------------------------------------------------------------
jest.mock('@ptah-extension/workspace-intelligence', () =>
  require('../../test-utils/heavy-module-mocks').workspaceIntelligenceMock(),
);

jest.mock('@ptah-extension/memory-curator', () => ({
  ...jest.requireActual('@ptah-extension/memory-curator'),
  deriveWorkspaceFingerprint: jest.fn(),
}));

import 'reflect-metadata';
import * as probeFs from 'node:fs';
import * as nodeFs from 'node:fs/promises';
import * as os from 'node:os';
import { runWithRpcSource } from '../remote-access/rpc-caller-context';
import * as path from 'path';

import type { IDisposable } from '@ptah-extension/platform-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import {
  createMockFileSystemProvider,
  type MockFileSystemProvider,
} from '@ptah-extension/platform-core/testing';
import type { Logger, RpcHandler } from '@ptah-extension/vscode-core';
import { RpcUserError } from '@ptah-extension/vscode-core';
import {
  createMockRpcHandler,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import {
  userOutputStyleDirectory,
  ClaudeSettingsWriter,
  OutputStyleActivationResolver,
  OutputStyleDiscoveryService,
  OutputStyleFileWriter,
} from '@ptah-extension/output-styles';
import {
  OUTPUT_STYLE_SELECTED_NAME_DEF,
  OUTPUT_STYLE_VISUAL_REPORTS_DEF,
  type ISettingsStore,
} from '@ptah-extension/settings-core';
import type {
  AuthEnv,
  OutputStyleActivateResult,
  OutputStyleDeleteResult,
  OutputStyleDiagnoseResult,
  OutputStyleGetResult,
  OutputStyleListResult,
  OutputStyleSaveResult,
  OutputStyleSetVisualReportsResult,
  RpcMethodName,
} from '@ptah-extension/shared';
import type { ActiveAuthEnvView } from '@ptah-extension/auth-providers-tokens';
import { RPC_METHOD_NAMES } from '@ptah-extension/shared';

import { RPC_HANDLER_MANIFEST } from '../host-profile';
import { OutputStyleRpcHandlers } from './output-style-rpc.handlers';

const WORKSPACE_ROOT = path.join('d:', 'tmp', 'ws-output-style-rpc');
const FAKE_HOME = path.join('d:', 'tmp', 'home-output-style-rpc');
const SELECTION_KEY = OUTPUT_STYLE_SELECTED_NAME_DEF.key;
const VISUAL_REPORTS_KEY = OUTPUT_STYLE_VISUAL_REPORTS_DEF.key;

function projectFile(name: string): string {
  return path.join(WORKSPACE_ROOT, '.claude', 'output-styles', name);
}

function userFile(name: string): string {
  return path.join(FAKE_HOME, '.claude', 'output-styles', name);
}

function styleFile(name: string, body = `Body of ${name}.`): string {
  return `---\nname: ${name}\ndescription: The ${name} style.\n---\n\n${body}\n`;
}

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeWorkspace(
  root: string | undefined,
  registeredFolders?: readonly string[],
): IWorkspaceProvider {
  return {
    getWorkspaceRoot: jest.fn(() => root),
    getWorkspaceFolders: jest.fn(() =>
      registeredFolders
        ? [...registeredFolders]
        : root === undefined
          ? []
          : [root],
    ),
  } as unknown as IWorkspaceProvider;
}

/** Minimal in-memory `ISettingsStore`. Only the global half is exercised. */
function makeSettingsStore(
  seed: Record<string, unknown> = {},
): ISettingsStore & {
  data: Record<string, unknown>;
} {
  const data: Record<string, unknown> = { ...seed };
  return {
    data,
    readGlobal<T>(key: string): T | undefined {
      return data[key] as T | undefined;
    },
    async writeGlobal<T>(key: string, value: T): Promise<void> {
      if (value === undefined) delete data[key];
      else data[key] = value;
    },
    readSecret: () => Promise.resolve(undefined),
    writeSecret: () => Promise.resolve(),
    deleteSecret: () => Promise.resolve(),
    watchGlobal: (): IDisposable => ({ dispose: () => undefined }),
    watchSecret: (): IDisposable => ({ dispose: () => undefined }),
    flushSync: () => undefined,
  };
}

interface Harness {
  readonly handlers: OutputStyleRpcHandlers;
  readonly rpc: MockRpcHandler;
  readonly fs: MockFileSystemProvider;
  readonly workspace: IWorkspaceProvider;
  readonly settings: ReturnType<typeof makeSettingsStore>;
  readonly discovery: OutputStyleDiscoveryService;
  readonly activation: OutputStyleActivationResolver;
  /** The REAL parity writer over the same mock filesystem, not a stub. */
  readonly settingsWriter: ClaudeSettingsWriter;
  call<T>(method: RpcMethodName, params: unknown): Promise<T>;
}

interface HarnessOptions {
  readonly selected?: string;
  readonly workspaceRoot?: string | null;
  readonly baseUrl?: string;
  readonly registeredFolders?: readonly string[];
}

function makeHarness(options: HarnessOptions = {}): Harness {
  const fs = createMockFileSystemProvider();
  const workspace = makeWorkspace(
    options.workspaceRoot === null
      ? undefined
      : (options.workspaceRoot ?? WORKSPACE_ROOT),
    options.registeredFolders,
  );
  const logger = makeLogger();
  const rpc = createMockRpcHandler();
  const settings = makeSettingsStore(
    options.selected === undefined ? {} : { [SELECTION_KEY]: options.selected },
  );

  const discovery = new OutputStyleDiscoveryService(fs, workspace, logger);
  const fileWriter = new OutputStyleFileWriter(fs, workspace, logger);
  const activation = new OutputStyleActivationResolver();
  const settingsWriter = new ClaudeSettingsWriter(fs, workspace, logger);
  const active: AuthEnv | null =
    options.baseUrl === undefined
      ? null
      : { ANTHROPIC_BASE_URL: options.baseUrl };
  const activeAuthView: ActiveAuthEnvView = {
    get: () => active,
    active: () => active,
    revision: () => 0,
  };

  const handlers = new OutputStyleRpcHandlers(
    logger,
    rpc as unknown as RpcHandler,
    discovery,
    fileWriter,
    activation,
    settingsWriter,
    settings,
    undefined,
    activeAuthView,
    options.registeredFolders ? workspace : undefined,
  );
  handlers.register();

  return {
    handlers,
    rpc,
    fs,
    workspace,
    settings,
    discovery,
    activation,
    settingsWriter,
    call: <T>(method: RpcMethodName, params: unknown): Promise<T> => {
      const handler = rpc.__handlers().get(method);
      if (handler === undefined) {
        throw new Error(`Method not registered: ${method}`);
      }
      return handler(params) as Promise<T>;
    },
  };
}

describe('OutputStyleRpcHandlers', () => {
  const originalHome = process.env['HOME'];
  const originalUserProfile = process.env['USERPROFILE'];

  beforeEach(() => {
    process.env['HOME'] = FAKE_HOME;
    process.env['USERPROFILE'] = FAKE_HOME;
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = originalHome;
    if (originalUserProfile === undefined) delete process.env['USERPROFILE'];
    else process.env['USERPROFILE'] = originalUserProfile;
  });

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  describe('METHODS and registration', () => {
    it('declares exactly the seven outputStyle methods', () => {
      expect(OutputStyleRpcHandlers.METHODS).toEqual([
        'outputStyle:list',
        'outputStyle:get',
        'outputStyle:activate',
        'outputStyle:save',
        'outputStyle:delete',
        'outputStyle:diagnose',
        'outputStyle:setVisualReports',
      ]);
    });

    it('declares only names the shared registry knows', () => {
      for (const method of OutputStyleRpcHandlers.METHODS) {
        expect(RPC_METHOD_NAMES).toContain(method);
      }
    });

    it('matches the manifest entry that owns them', () => {
      const entry = RPC_HANDLER_MANIFEST.find((e) => e.key === 'outputStyle');
      expect(entry).toBeDefined();
      expect(entry?.methods).toEqual(OutputStyleRpcHandlers.METHODS);
      expect(entry?.requires).toEqual([]);
      expect(entry?.handler).toBe(OutputStyleRpcHandlers);
    });

    it('register() wires every declared method', () => {
      const { rpc } = makeHarness();
      expect(rpc.getRegisteredMethods().sort()).toEqual(
        [...OutputStyleRpcHandlers.METHODS].sort(),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Boundary — INVALID_PARAMS
  // -------------------------------------------------------------------------

  describe('parameter validation', () => {
    const malformed: ReadonlyArray<readonly [RpcMethodName, unknown]> = [
      ['outputStyle:list', { workspaceRoot: 42 }],
      ['outputStyle:get', { name: 'Terse' }], // tier missing
      ['outputStyle:activate', { name: 7 }],
      ['outputStyle:save', { tier: 'builtin', name: 'Terse' }], // not writable
      ['outputStyle:delete', { name: 'Terse', tier: 'builtin' }],
      ['outputStyle:diagnose', { workspaceRoot: false }],
      ['outputStyle:setVisualReports', {}],
      ['outputStyle:setVisualReports', { enabled: 'true' }],
      ['outputStyle:setVisualReports', { enabled: true, workspaceRoot: 1 }],
    ];

    it.each(malformed)(
      '%s rejects malformed params',
      async (method, params) => {
        const { call } = makeHarness();
        await expect(call(method, params)).rejects.toBeInstanceOf(RpcUserError);
        await expect(call(method, params)).rejects.toMatchObject({
          errorCode: 'INVALID_PARAMS',
        });
      },
    );

    it('rejects a save whose body is not a string', async () => {
      const { call } = makeHarness();
      await expect(
        call('outputStyle:save', {
          tier: 'project',
          name: 'Terse',
          description: '',
          keepCodingInstructions: true,
          body: { not: 'a string' },
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    });

    it('rejects a negative E8 stamp', async () => {
      const { call } = makeHarness();
      await expect(
        call('outputStyle:save', {
          tier: 'project',
          name: 'Terse',
          description: '',
          keepCodingInstructions: true,
          body: 'x',
          expectedByteLength: -1,
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
    });
  });

  // -------------------------------------------------------------------------
  // Boundary — traversal / reserved names, before any FS call
  // -------------------------------------------------------------------------

  describe('unsafe names are rejected before any filesystem call', () => {
    const unsafe = [
      '../escape',
      '..\\escape',
      '.claude/output-styles/x',
      'C:evil',
      '..',
      'CON',
      'nul.md',
      'lpt9',
    ];

    it.each(unsafe)('outputStyle:save rejects %p', async (name) => {
      const { call, fs } = makeHarness();
      await expect(
        call('outputStyle:save', {
          workspaceRoot: WORKSPACE_ROOT,
          tier: 'project',
          name,
          description: '',
          keepCodingInstructions: true,
          body: 'x',
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

      expect(fs.writeFile).not.toHaveBeenCalled();
      expect(fs.readFile).not.toHaveBeenCalled();
      expect(fs.readDirectory).not.toHaveBeenCalled();
      expect(fs.exists).not.toHaveBeenCalled();
      expect(fs.stat).not.toHaveBeenCalled();
      expect(fs.delete).not.toHaveBeenCalled();
    });

    it.each(unsafe)('outputStyle:delete rejects %p', async (name) => {
      const { call, fs } = makeHarness();
      await expect(
        call('outputStyle:delete', {
          workspaceRoot: WORKSPACE_ROOT,
          tier: 'project',
          name,
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

      expect(fs.delete).not.toHaveBeenCalled();
      expect(fs.readDirectory).not.toHaveBeenCalled();
      expect(fs.exists).not.toHaveBeenCalled();
    });

    it.each(unsafe)('outputStyle:get rejects %p', async (name) => {
      const { call, fs } = makeHarness();
      await expect(
        call('outputStyle:get', {
          workspaceRoot: WORKSPACE_ROOT,
          tier: 'project',
          name,
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

      expect(fs.readDirectory).not.toHaveBeenCalled();
      expect(fs.exists).not.toHaveBeenCalled();
    });

    it.each(unsafe)('outputStyle:activate rejects %p', async (name) => {
      const { call, fs, settings } = makeHarness();
      await expect(
        call('outputStyle:activate', {
          workspaceRoot: WORKSPACE_ROOT,
          name,
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });

      expect(fs.readDirectory).not.toHaveBeenCalled();
      expect(settings.data[SELECTION_KEY]).toBeUndefined();
    });

    it('rejects a rename whose ORIGINAL name is unsafe', async () => {
      const { call, fs } = makeHarness();
      await expect(
        call('outputStyle:save', {
          workspaceRoot: WORKSPACE_ROOT,
          tier: 'project',
          name: 'Terse',
          description: '',
          keepCodingInstructions: true,
          body: 'x',
          originalName: '../escape',
        }),
      ).rejects.toMatchObject({ errorCode: 'INVALID_PARAMS' });
      expect(fs.writeFile).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // list / get
  // -------------------------------------------------------------------------

  describe('outputStyle:list', () => {
    it('returns built-ins plus discovered files and the active state', async () => {
      const { call, fs } = makeHarness({ selected: 'Terse' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleListResult>('outputStyle:list', {
        workspaceRoot: WORKSPACE_ROOT,
      });

      expect(result.styles.map((s) => s.name)).toContain('Terse');
      expect(result.styles.map((s) => s.name)).toContain('default');
      expect(result.invalid).toEqual([]);
      expect(result.active).toEqual({
        name: 'Terse',
        tier: 'project',
        missing: false,
      });
    });

    it('treats an unparseable stored selection as no selection', async () => {
      const { call, settings } = makeHarness();
      settings.data[SELECTION_KEY] = { not: 'a string' };

      const result = await call<OutputStyleListResult>('outputStyle:list', {
        workspaceRoot: WORKSPACE_ROOT,
      });

      expect(result.active.name).toBeNull();
      expect(result.active.missing).toBe(false);
    });

    it('carries the visual reports switch, off when never written', async () => {
      const { call, settings } = makeHarness();
      const off = await call<OutputStyleListResult>('outputStyle:list', {});
      expect(off.visualReports).toEqual({ enabled: false });

      settings.data[VISUAL_REPORTS_KEY] = true;
      const on = await call<OutputStyleListResult>('outputStyle:list', {});
      expect(on.visualReports).toEqual({ enabled: true });

      settings.data[VISUAL_REPORTS_KEY] = 'yes';
      const corrupt = await call<OutputStyleListResult>('outputStyle:list', {});
      expect(corrupt.visualReports).toEqual({ enabled: false });
    });

    it('carries the visual reports switch for a remote caller too', async () => {
      const { call, settings } = makeHarness();
      settings.data[VISUAL_REPORTS_KEY] = true;

      const remote = await runWithRpcSource(
        { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
        () => call<OutputStyleListResult>('outputStyle:list', {}),
      );

      expect(remote.visualReports).toEqual({ enabled: true });
    });
  });

  describe('outputStyle:setVisualReports', () => {
    it('stores true, then false, in the global key', async () => {
      const { call, settings } = makeHarness();

      const on = await call<OutputStyleSetVisualReportsResult>(
        'outputStyle:setVisualReports',
        { workspaceRoot: WORKSPACE_ROOT, enabled: true },
      );
      expect(on).toEqual({ success: true, enabled: true });
      expect(settings.data[VISUAL_REPORTS_KEY]).toBe(true);

      const off = await call<OutputStyleSetVisualReportsResult>(
        'outputStyle:setVisualReports',
        { enabled: false },
      );
      expect(off).toEqual({ success: true, enabled: false });
      expect(settings.data[VISUAL_REPORTS_KEY]).toBe(false);
    });

    it('leaves the style selection untouched', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });
      await call('outputStyle:setVisualReports', { enabled: true });
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });

    it('returns a sanitized failure with the stored value to roll back to', async () => {
      const { call, settings } = makeHarness();
      settings.data[VISUAL_REPORTS_KEY] = false;
      jest
        .spyOn(settings, 'writeGlobal')
        .mockRejectedValueOnce(
          new Error(
            `EACCES: permission denied, open '${FAKE_HOME}/.ptah/settings.json'`,
          ),
        );

      const result = await call<OutputStyleSetVisualReportsResult>(
        'outputStyle:setVisualReports',
        { enabled: true },
      );

      expect(result).toEqual({
        success: false,
        enabled: false,
        error: {
          code: 'WRITE_FAILED',
          message: 'Failed to save the Visual reports setting.',
        },
      });
      expect(JSON.stringify(result)).not.toContain(FAKE_HOME);
    });
  });

  describe('outputStyle:get', () => {
    it('returns the body plus the E8 guard stamp for a file tier', async () => {
      const { call, fs } = makeHarness();
      const content = styleFile('Terse');
      await fs.writeFile(projectFile('terse.md'), content);

      const result = await call<OutputStyleGetResult>('outputStyle:get', {
        workspaceRoot: WORKSPACE_ROOT,
        name: 'Terse',
        tier: 'project',
      });

      expect(result.style?.name).toBe('Terse');
      expect(result.style?.body).toContain('Body of Terse.');
      expect(result.style?.byteLength).toBe(
        new TextEncoder().encode(content).length,
      );
      expect(result.style?.relativePath).toBe('.claude/output-styles/terse.md');
    });

    it('returns null for a style that is not in the requested tier', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleGetResult>('outputStyle:get', {
        workspaceRoot: WORKSPACE_ROOT,
        name: 'Terse',
        tier: 'user',
      });

      expect(result.style).toBeNull();
    });

    it('returns a built-in without a guard stamp', async () => {
      const { call, fs } = makeHarness();

      const result = await call<OutputStyleGetResult>('outputStyle:get', {
        workspaceRoot: WORKSPACE_ROOT,
        name: 'Learning',
        tier: 'builtin',
      });

      expect(result.style?.editable).toBe(false);
      expect(result.style?.mtime).toBeUndefined();
      expect(fs.stat).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // activate
  // -------------------------------------------------------------------------

  describe('outputStyle:activate', () => {
    it('persists the chosen name and reports the flag path', async () => {
      const { call, fs, settings } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        { workspaceRoot: WORKSPACE_ROOT, name: 'Terse' },
      );

      expect(result.success).toBe(true);
      expect(result.decision).toEqual({ path: 'flag', styleName: 'Terse' });
      expect(result.parity).toBeUndefined();
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });

    it('injects a user-tier style on a localhost provider (Req 5.2)', async () => {
      const { call, fs } = makeHarness({ baseUrl: 'http://127.0.0.1:4000' });
      await fs.writeFile(userFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        { workspaceRoot: WORKSPACE_ROOT, name: 'Terse' },
      );

      expect(result.decision).toMatchObject({
        path: 'inject',
        styleName: 'Terse',
      });
    });

    it('clears the selection for `default` (Req 2.4)', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        { workspaceRoot: WORKSPACE_ROOT, name: 'default' },
      );

      expect(result.success).toBe(true);
      expect(result.decision).toEqual({ path: 'none' });
      expect(settings.data[SELECTION_KEY]).toBe('');
    });

    it('clears the selection for null', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });

      await call<OutputStyleActivateResult>('outputStyle:activate', {
        workspaceRoot: WORKSPACE_ROOT,
        name: null,
      });

      expect(settings.data[SELECTION_KEY]).toBe('');
    });

    it('refuses an unknown style and leaves the previous selection intact', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        { workspaceRoot: WORKSPACE_ROOT, name: 'Ghost' },
      );

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('NOT_FOUND');
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });
  });

  // -------------------------------------------------------------------------
  // activate — opt-in CLI parity (B7 / P4b, plan §4.1, §4.2, R6, E2)
  //
  // The batch's core invariant is the last three cases: a parity write that
  // fails, in three different ways, must leave the selection exactly as the
  // user set it. Activation rides the flag tier and never depended on this
  // file, so there is nothing to roll back — these specs prove the code agrees.
  // -------------------------------------------------------------------------

  describe('outputStyle:activate — opt-in CLI parity', () => {
    const PROJECT_SETTINGS = path.join(
      WORKSPACE_ROOT,
      '.claude',
      'settings.json',
    );
    const LOCAL_SETTINGS = path.join(
      WORKSPACE_ROOT,
      '.claude',
      'settings.local.json',
    );

    function seedRaw(
      fs: MockFileSystemProvider,
      target: string,
      raw: string,
    ): void {
      fs.__state.files.set(target, new TextEncoder().encode(raw));
    }

    function readRaw(fs: MockFileSystemProvider, target: string): string {
      const bytes = fs.__state.files.get(target);
      if (bytes === undefined) throw new Error(`not written: ${target}`);
      return new TextDecoder().decode(bytes);
    }

    function settingsWasWritten(fs: MockFileSystemProvider): boolean {
      return (
        fs.__state.files.has(PROJECT_SETTINGS) ||
        fs.__state.files.has(LOCAL_SETTINGS)
      );
    }

    it('writes NOTHING when parity is not requested (default OFF, R6)', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        { workspaceRoot: WORKSPACE_ROOT, name: 'Terse' },
      );

      expect(result.success).toBe(true);
      expect(result.parity).toBeUndefined();
      expect(settingsWasWritten(fs)).toBe(false);
    });

    it('writes NOTHING when parity is explicitly disabled', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: false, tier: 'project' },
        },
      );

      expect(result.parity).toBeUndefined();
      expect(settingsWasWritten(fs)).toBe(false);
    });

    it('mirrors the chosen name into the project tier when opted in (E2)', async () => {
      const { call, fs, settings } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'project' },
        },
      );

      expect(result.success).toBe(true);
      expect(result.parity).toEqual({
        written: true,
        writtenPath: '.claude/settings.json',
        tier: 'project',
      });
      expect(JSON.parse(readRaw(fs, PROJECT_SETTINGS))).toEqual({
        outputStyle: 'Terse',
      });
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });

    it('targets settings.local.json for the local tier', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'local' },
        },
      );

      expect(result.parity?.writtenPath).toBe('.claude/settings.local.json');
      expect(fs.__state.files.has(PROJECT_SETTINGS)).toBe(false);
    });

    it('keeps every unrelated key in a co-owned settings file (Req 2.2)', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));
      seedRaw(
        fs,
        PROJECT_SETTINGS,
        '{\n  "permissions": { "allow": ["Bash(ls)"] }\n}\n',
      );

      await call<OutputStyleActivateResult>('outputStyle:activate', {
        workspaceRoot: WORKSPACE_ROOT,
        name: 'Terse',
        parity: { enabled: true, tier: 'project' },
      });

      expect(JSON.parse(readRaw(fs, PROJECT_SETTINGS))).toEqual({
        permissions: { allow: ['Bash(ls)'] },
        outputStyle: 'Terse',
      });
    });

    it('clears the key when the selection is cleared (Req 2.4)', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Terse' });
      seedRaw(fs, PROJECT_SETTINGS, '{\n  "outputStyle": "Terse"\n}\n');

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'default',
          parity: { enabled: true, tier: 'project' },
        },
      );

      expect(result.parity?.written).toBe(true);
      expect(JSON.parse(readRaw(fs, PROJECT_SETTINGS))).toEqual({});
      expect(settings.data[SELECTION_KEY]).toBe('');
    });

    it('does not mirror a selection that was REFUSED', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Terse' });

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Ghost',
          parity: { enabled: true, tier: 'project' },
        },
      );

      expect(result.success).toBe(false);
      expect(result.parity).toBeUndefined();
      expect(settingsWasWritten(fs)).toBe(false);
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });

    // ---- THE INVARIANT ----------------------------------------------------

    it('a MALFORMED settings file fails parity but leaves the selection active', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Explanatory' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));
      seedRaw(fs, PROJECT_SETTINGS, '{ this is not json');

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'project' },
        },
      );

      // The selection succeeded and is persisted.
      expect(result.success).toBe(true);
      expect(result.error).toBeUndefined();
      expect(result.decision).toEqual({ path: 'flag', styleName: 'Terse' });
      expect(settings.data[SELECTION_KEY]).toBe('Terse');

      // Only the parity half failed, and the file was left untouched.
      expect(result.parity?.written).toBe(false);
      expect(result.parity?.error?.code).toBe('SETTINGS_MALFORMED');
      expect(readRaw(fs, PROJECT_SETTINGS)).toBe('{ this is not json');
    });

    it('a THROWN write failure still leaves the selection active', async () => {
      const harness = makeHarness({ selected: 'Explanatory' });
      await harness.fs.writeFile(projectFile('terse.md'), styleFile('Terse'));
      jest
        .spyOn(harness.settingsWriter, 'setOutputStyle')
        .mockRejectedValueOnce(
          new Error(`EACCES: permission denied, open '${PROJECT_SETTINGS}'`),
        );

      const result = await harness.call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'project' },
        },
      );

      expect(result.success).toBe(true);
      expect(harness.settings.data[SELECTION_KEY]).toBe('Terse');
      expect(result.parity?.written).toBe(false);
      expect(result.parity?.error?.code).toBe('WRITE_FAILED');
    });

    it('a NO_WORKSPACE parity target still leaves the selection active', async () => {
      const { call, settings } = makeHarness({ workspaceRoot: null });

      const result = await call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          name: 'Explanatory',
          parity: { enabled: true, tier: 'project' },
        },
      );

      expect(result.success).toBe(true);
      expect(settings.data[SELECTION_KEY]).toBe('Explanatory');
      expect(result.parity?.written).toBe(false);
      expect(result.parity?.error?.code).toBe('NO_WORKSPACE');
    });

    it('keeps absolute host paths out of every parity message (Req 7.6)', async () => {
      const harness = makeHarness();
      await harness.fs.writeFile(projectFile('terse.md'), styleFile('Terse'));
      seedRaw(harness.fs, PROJECT_SETTINGS, '{ this is not json');

      const malformed = await harness.call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'project' },
        },
      );

      jest
        .spyOn(harness.settingsWriter, 'setOutputStyle')
        .mockRejectedValueOnce(
          new Error(`EACCES: permission denied, open '${PROJECT_SETTINGS}'`),
        );
      const thrown = await harness.call<OutputStyleActivateResult>(
        'outputStyle:activate',
        {
          workspaceRoot: WORKSPACE_ROOT,
          name: 'Terse',
          parity: { enabled: true, tier: 'project' },
        },
      );

      for (const outcome of [malformed.parity, thrown.parity]) {
        const text = `${outcome?.error?.message ?? ''} ${outcome?.error?.path ?? ''}`;
        expect(text).not.toContain(WORKSPACE_ROOT);
        expect(text).not.toContain(FAKE_HOME);
        expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
      }
    });
  });

  // -------------------------------------------------------------------------
  // save — Req 4.4
  // -------------------------------------------------------------------------

  describe('outputStyle:save', () => {
    it('creates a new style and reports a relative path', async () => {
      const { call } = makeHarness();

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'House Style',
        description: 'The house voice.',
        keepCodingInstructions: true,
        body: 'Write plainly.',
      });

      expect(result.success).toBe(true);
      expect(result.path).toBe('.claude/output-styles/house-style.md');
      expect(result.rebound).toBe(false);
      expect(path.isAbsolute(result.path ?? '')).toBe(false);
    });

    it('rebinds the selection when the ACTIVE style is renamed (Req 4.4)', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Terse' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Very Terse',
        description: 'The Terse style.',
        keepCodingInstructions: true,
        body: 'Body of Terse.',
        originalName: 'Terse',
      });

      expect(result.success).toBe(true);
      expect(result.rebound).toBe(true);
      // Same call — no client-side activate follow-up.
      expect(settings.data[SELECTION_KEY]).toBe('Very Terse');
    });

    it('does NOT rebind when the renamed style was not the active one', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Explanatory' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Very Terse',
        description: 'The Terse style.',
        keepCodingInstructions: true,
        body: 'Body of Terse.',
        originalName: 'Terse',
      });

      expect(result.rebound).toBe(false);
      expect(settings.data[SELECTION_KEY]).toBe('Explanatory');
    });

    it('does NOT rebind when an edit leaves the name unchanged', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Terse' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
        description: 'A revised description.',
        keepCodingInstructions: true,
        body: 'Body of Terse.',
        originalName: 'Terse',
      });

      expect(result.rebound).toBe(false);
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });

    it('surfaces a structured failure without touching the selection', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
        description: '',
        keepCodingInstructions: true,
        body: 'x',
        originalName: 'Ghost',
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('NOT_FOUND');
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });
  });

  // -------------------------------------------------------------------------
  // delete — Req 4.6
  // -------------------------------------------------------------------------

  describe('outputStyle:delete', () => {
    it('clears the selection when the deleted style was active (Req 4.6)', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Terse' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleDeleteResult>('outputStyle:delete', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
      });

      expect(result).toEqual({ success: true, clearedActive: true });
      expect(settings.data[SELECTION_KEY]).toBe('');
    });

    it('leaves an unrelated selection alone', async () => {
      const { call, fs, settings } = makeHarness({ selected: 'Explanatory' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleDeleteResult>('outputStyle:delete', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
      });

      expect(result).toEqual({ success: true, clearedActive: false });
      expect(settings.data[SELECTION_KEY]).toBe('Explanatory');
    });

    it('does not clear the selection when the delete failed', async () => {
      const { call, settings } = makeHarness({ selected: 'Terse' });

      const result = await call<OutputStyleDeleteResult>('outputStyle:delete', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
      });

      expect(result.success).toBe(false);
      expect(result.clearedActive).toBe(false);
      expect(settings.data[SELECTION_KEY]).toBe('Terse');
    });
  });

  // -------------------------------------------------------------------------
  // diagnose
  // -------------------------------------------------------------------------

  describe('outputStyle:diagnose', () => {
    it('reports the decision, visible tiers and a healthy selection', async () => {
      const { call, fs } = makeHarness({ selected: 'Terse' });
      await fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const result = await call<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
        { workspaceRoot: WORKSPACE_ROOT },
      );

      expect(result.decision).toEqual({ path: 'flag', styleName: 'Terse' });
      expect(result.visibleTiers).toEqual(['builtin', 'user', 'project']);
      expect(result.activeName).toBe('Terse');
      expect(result.activeMissing).toBe(false);
    });

    it('drops the user tier on a localhost provider (E3)', async () => {
      const { call } = makeHarness({ baseUrl: 'http://localhost:11434' });

      const result = await call<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
        { workspaceRoot: WORKSPACE_ROOT },
      );

      expect(result.visibleTiers).toEqual(['builtin', 'project']);
    });

    it('names an orphaned selection (E5)', async () => {
      const { call } = makeHarness({ selected: 'Ghost' });

      const result = await call<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
        { workspaceRoot: WORKSPACE_ROOT },
      );

      expect(result.activeName).toBe('Ghost');
      expect(result.activeMissing).toBe(true);
      expect(result.decision).toEqual({ path: 'none' });
    });

    it('is re-resolved rather than cached (Req 5.6)', async () => {
      const harness = makeHarness({ selected: 'Terse' });
      await harness.fs.writeFile(projectFile('terse.md'), styleFile('Terse'));

      const first = await harness.call<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
        { workspaceRoot: WORKSPACE_ROOT },
      );
      expect(first.activeMissing).toBe(false);

      await harness.fs.delete(projectFile('terse.md'));

      const second = await harness.call<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
        { workspaceRoot: WORKSPACE_ROOT },
      );
      expect(second.activeMissing).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Req 7.6 — nothing path-shaped and nothing raw reaches a client
  // -------------------------------------------------------------------------

  describe('surfaced messages (Req 7.6)', () => {
    function assertClean(text: string): void {
      expect(text).not.toContain(WORKSPACE_ROOT);
      expect(text).not.toContain(FAKE_HOME);
      expect(text).not.toMatch(/[A-Za-z]:[\\/]/);
    }

    it('keeps the host path out of a write failure', async () => {
      const { call, fs } = makeHarness();
      fs.writeFile.mockRejectedValueOnce(
        new Error(`EACCES: permission denied, open '${projectFile('x.md')}'`),
      );

      const result = await call<OutputStyleSaveResult>('outputStyle:save', {
        workspaceRoot: WORKSPACE_ROOT,
        tier: 'project',
        name: 'Terse',
        description: '',
        keepCodingInstructions: true,
        body: 'x',
      });

      expect(result.success).toBe(false);
      expect(result.error?.code).toBe('WRITE_FAILED');
      assertClean(result.error?.message ?? '');
      assertClean(result.error?.path ?? '');
    });

    it('keeps the host path out of an invalid-file diagnostic', async () => {
      const { call, fs } = makeHarness();
      await fs.writeFile(
        projectFile('broken.md'),
        '---\ntheme: dark\n---\n\nBody.\n',
      );

      const result = await call<OutputStyleListResult>('outputStyle:list', {
        workspaceRoot: WORKSPACE_ROOT,
      });

      expect(result.invalid).toHaveLength(1);
      assertClean(result.invalid[0].error.message);
      assertClean(result.invalid[0].relativePath);
    });

    it('replaces an unexpected internal failure with a generic message', async () => {
      const harness = makeHarness();
      const raw = `ENOENT: no such file or directory, scandir '${projectFile('')}'`;
      jest
        .spyOn(harness.discovery, 'discover')
        .mockRejectedValueOnce(new Error(raw));

      await expect(
        harness.call('outputStyle:list', { workspaceRoot: WORKSPACE_ROOT }),
      ).rejects.toThrow('Failed to list output styles.');
    });
  });
});

function supportsPolicyFileLinks(): boolean {
  const directory = probeFs.mkdtempSync(
    path.join(os.tmpdir(), 'policy-link-probe-'),
  );
  try {
    const target = path.join(directory, 'target.md');
    probeFs.writeFileSync(target, 'example-note');
    probeFs.symlinkSync(target, path.join(directory, 'linked.md'), 'file');
    return true;
  } catch {
    return false;
  } finally {
    probeFs.rmSync(directory, { recursive: true, force: true });
  }
}
const policyLinkTest = supportsPolicyFileLinks() ? it : it.skip;

describe('remote output style response copies', () => {
  policyLinkTest.each(['outputStyle:list', 'outputStyle:get'] as const)(
    'filters project bodies without changing discovery for %s',
    async (method) => {
      const root = await nodeFs.realpath(
        await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-policy-')),
      );
      try {
        const directory = path.join(root, '.claude/output-styles');
        await nodeFs.mkdir(directory, { recursive: true });
        await nodeFs.mkdir(path.join(root, '.git'));
        await nodeFs.writeFile(
          path.join(root, '.git/config'),
          'example-token-value',
        );
        await nodeFs.symlink(
          path.join(root, '.git/config'),
          path.join(directory, 'linked.md'),
          'file',
        );
        const h = makeHarness({ workspaceRoot: root });
        await h.fs.writeFile(
          path.join(directory, 'linked.md'),
          '---\nname: linked\n---\n\nexample-token-value\n',
        );
        const cached = await h.discovery.discover({ workspaceRoot: root });
        const original = JSON.parse(JSON.stringify(cached));
        jest.spyOn(h.discovery, 'discover').mockResolvedValue(cached);
        const params = { workspaceRoot: root, name: 'linked', tier: 'project' };
        const call = (remote: boolean) =>
          runWithRpcSource(
            remote
              ? { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' }
              : { kind: 'desktop' },
            () =>
              h.call<OutputStyleGetResult | OutputStyleListResult>(
                method,
                params,
              ),
          );
        const style = (result: OutputStyleGetResult | OutputStyleListResult) =>
          'styles' in result
            ? result.styles.find((entry) => entry.name === 'linked')
            : result.style;
        expect(style(await call(false))).toMatchObject({
          body: 'example-token-value',
          description: 'example-token-value',
        });
        const remote = await call(true);
        expect(style(remote)).toMatchObject({
          name: 'linked',
          description: '',
          body: '',
          contentHidden: true,
        });
        expect(style(remote)).not.toBe(
          cached.styles.find((entry) => entry.name === 'linked'),
        );
        if ('styles' in remote) {
          expect(
            remote.styles.filter((entry) => entry.tier === 'builtin'),
          ).toEqual(cached.styles.filter((entry) => entry.tier === 'builtin'));
        }
        expect(cached).toEqual(original);
        expect(style(await call(false))?.body).toBe('example-token-value');
      } finally {
        jest.restoreAllMocks();
        await nodeFs.rm(root, { recursive: true, force: true });
      }
    },
  );

  policyLinkTest.each([
    'outputStyle:activate',
    'outputStyle:diagnose',
  ] as const)(
    'blanks remote decision body for linked project style without mutating service result on %s',
    async (method) => {
      const root = await nodeFs.realpath(
        await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-decision-')),
      );
      try {
        const directory = path.join(root, '.claude/output-styles');
        await nodeFs.mkdir(directory, { recursive: true });
        await nodeFs.mkdir(path.join(root, '.git'));
        await nodeFs.writeFile(
          path.join(root, '.git/config'),
          'example-token-value',
        );
        await nodeFs.symlink(
          path.join(root, '.git/config'),
          path.join(directory, 'linked.md'),
          'file',
        );
        const h = makeHarness({ workspaceRoot: root, selected: 'linked' });
        await h.fs.writeFile(
          path.join(directory, 'linked.md'),
          '---\nname: linked\n---\n\nexample-token-value\n',
        );
        const cached = await h.discovery.discover({
          workspaceRoot: root,
          activeName: 'linked',
        });
        const original = JSON.parse(JSON.stringify(cached));
        jest.spyOn(h.discovery, 'discover').mockResolvedValue(cached);
        const serviceDecision = {
          path: 'inject' as const,
          styleName: 'linked',
          body: 'example-token-value',
        };
        jest.spyOn(h.activation, 'resolve').mockReturnValue(serviceDecision);
        const params =
          method === 'outputStyle:activate'
            ? { workspaceRoot: root, name: 'linked' }
            : { workspaceRoot: root };
        const call = (remote: boolean) =>
          runWithRpcSource(
            remote
              ? { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' }
              : { kind: 'desktop' },
            () =>
              h.call<OutputStyleActivateResult | OutputStyleDiagnoseResult>(
                method,
                params,
              ),
          );

        const before = await call(false);
        expect(before.decision).toEqual(serviceDecision);

        const remote = await call(true);
        expect(remote.decision).toEqual({
          path: 'inject',
          styleName: 'linked',
          body: '',
        });
        expect(remote.decision).not.toBe(serviceDecision);
        expect(serviceDecision.body).toBe('example-token-value');
        expect(cached).toEqual(original);

        const after = await call(false);
        expect(after.decision).toEqual(serviceDecision);
      } finally {
        jest.restoreAllMocks();
        await nodeFs.rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe('remote user output styles', () => {
  it.each(['outputStyle:activate', 'outputStyle:diagnose'] as const)(
    'blanks remote decision body for linked user style on %s',
    async (method) => {
      const directory = userOutputStyleDirectory();
      const target = path.join(directory, 'linked.md');
      const h = makeHarness({
        selected: 'linked',
        baseUrl: 'http://127.0.0.1:4000',
      });
      await h.fs.writeFile(target, styleFile('linked', 'example-token-value'));
      const cached = await h.discovery.discover({ activeName: 'linked' });
      jest.spyOn(h.discovery, 'discover').mockResolvedValue(cached);
      const filesystem =
        jest.requireActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        );
      jest
        .spyOn(filesystem, 'realpath')
        .mockImplementation((async (value: string) =>
          value === target
            ? path.join(directory, '.git/config')
            : value) as typeof filesystem.realpath);
      try {
        const params =
          method === 'outputStyle:activate' ? { name: 'linked' } : {};
        const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
          h.call<OutputStyleActivateResult | OutputStyleDiagnoseResult>(
            method,
            params,
          ),
        );
        expect(desktop.decision).toEqual({
          path: 'inject',
          styleName: 'linked',
          body: 'example-token-value',
        });

        const remote = await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          () =>
            h.call<OutputStyleActivateResult | OutputStyleDiagnoseResult>(
              method,
              params,
            ),
        );
        expect(remote.decision).toEqual({
          path: 'inject',
          styleName: 'linked',
          body: '',
        });
        expect(
          cached.styles.find((style) => style.name === 'linked')?.body,
        ).toBe('example-token-value');
      } finally {
        jest.restoreAllMocks();
      }
    },
  );
  it.each(['outputStyle:list', 'outputStyle:get'] as const)(
    'checks the user tier directory for %s',
    async (method) => {
      const directory = userOutputStyleDirectory();
      const target = path.join(directory, 'linked.md');
      const h = makeHarness();
      await h.fs.writeFile(target, styleFile('linked', 'example-token-value'));
      const cached = await h.discovery.discover();
      jest.spyOn(h.discovery, 'discover').mockResolvedValue(cached);
      const filesystem =
        jest.requireActual<typeof import('node:fs/promises')>(
          'node:fs/promises',
        );
      const realpath = jest
        .spyOn(filesystem, 'realpath')
        .mockImplementation((async (value: string) =>
          value === target
            ? path.join(directory, '.git/config')
            : value) as typeof filesystem.realpath);
      try {
        const result = await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          () =>
            h.call<OutputStyleGetResult | OutputStyleListResult>(method, {
              name: 'linked',
              tier: 'user',
            }),
        );
        const entry =
          'styles' in result
            ? result.styles.find((style) => style.name === 'linked')
            : result.style;
        expect(entry).toMatchObject({
          body: '',
          description: '',
          contentHidden: true,
        });
        expect(realpath).toHaveBeenCalledWith(directory);
        expect(realpath).toHaveBeenCalledWith(target);
        expect(
          cached.styles.find((style) => style.name === 'linked')?.body,
        ).toBe('example-token-value');
      } finally {
        jest.restoreAllMocks();
      }
    },
  );
});

describe('remote output style roots', () => {
  policyLinkTest.each([
    'outputStyle:list',
    'outputStyle:get',
    'outputStyle:activate',
    'outputStyle:diagnose',
  ] as const)('checks the root before discovery for %s', async (method) => {
    const root = await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-root-'));
    try {
      const target = path.join(root, '.aws');
      const linked = path.join(root, 'derived');
      await nodeFs.mkdir(target);
      await nodeFs.symlink(target, linked);
      const h = makeHarness({ workspaceRoot: linked });
      const discover = jest.spyOn(h.discovery, 'discover');
      await expect(
        runWithRpcSource(
          {
            kind: 'remote',
            deviceId: 'device-example',
            clientId: 'client-example',
          },
          () =>
            h.call(method, {
              workspaceRoot: linked,
              name: 'example',
              tier: 'project',
            }),
        ),
      ).rejects.toThrow('This file is not available on a remote device.');
      expect(discover).not.toHaveBeenCalled();
      await runWithRpcSource({ kind: 'desktop' }, () =>
        h.call(method, {
          workspaceRoot: linked,
          name: 'example',
          tier: 'project',
        }),
      );
      expect(discover).toHaveBeenCalled();
    } finally {
      await nodeFs.rm(root, { recursive: true, force: true });
    }
  });

  it('keeps ordinary project styles visible remotely when the workspace lives below a listed parent segment', async () => {
    const base = await nodeFs.realpath(
      await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-parent-')),
    );
    try {
      const workspaceRoot = path.join(base, '.docker-projects', 'my-workspace');
      const styleDir = path.join(workspaceRoot, '.claude', 'output-styles');
      await nodeFs.mkdir(styleDir, { recursive: true });
      await nodeFs.writeFile(
        path.join(styleDir, 'concise.md'),
        '---\nname: concise\ndescription: example-desc\n---\n\nexample-body\n',
      );
      const h = makeHarness({
        workspaceRoot,
        registeredFolders: [workspaceRoot],
      });
      await h.fs.writeFile(
        path.join(styleDir, 'concise.md'),
        '---\nname: concise\ndescription: example-desc\n---\n\nexample-body\n',
      );
      const remote = await runWithRpcSource(
        {
          kind: 'remote',
          deviceId: 'device-example',
          clientId: 'client-example',
        },
        () =>
          h.call<OutputStyleGetResult>('outputStyle:get', {
            workspaceRoot,
            name: 'concise',
            tier: 'project',
          }),
      );
      expect(remote.style).toMatchObject({
        name: 'concise',
        description: 'example-desc',
        body: 'example-body',
      });
      expect(remote.style?.contentHidden).toBeUndefined();
    } finally {
      await nodeFs.rm(base, { recursive: true, force: true });
    }
  });

  policyLinkTest(
    'filters linked invalid project style entries for remote callers without changing discovery',
    async () => {
      const root = await nodeFs.realpath(
        await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-invalid-policy-')),
      );
      try {
        const directory = path.join(root, '.claude/output-styles');
        await nodeFs.mkdir(directory, { recursive: true });
        await nodeFs.mkdir(path.join(root, '.git'));
        const invalidContent =
          '---\n*example_alias_from_file\n---\n\nexample-body\n';
        const unrecogContent =
          '---\nexample_key_from_file: example-value\n---\n\nexample-body\n';
        await nodeFs.writeFile(path.join(root, '.git/config'), invalidContent);
        await nodeFs.writeFile(path.join(root, '.git/HEAD'), unrecogContent);
        await nodeFs.symlink(
          path.join(root, '.git/config'),
          path.join(directory, 'linked-yaml.md'),
          'file',
        );
        await nodeFs.symlink(
          path.join(root, '.git/HEAD'),
          path.join(directory, 'linked-key.md'),
          'file',
        );
        await nodeFs.writeFile(
          path.join(directory, 'ordinary-invalid.md'),
          '---\nordinary_key: example-value\n---\n',
        );

        const h = makeHarness({ workspaceRoot: root });
        await h.fs.writeFile(
          path.join(directory, 'linked-yaml.md'),
          invalidContent,
        );
        await h.fs.writeFile(
          path.join(directory, 'linked-key.md'),
          unrecogContent,
        );
        await h.fs.writeFile(
          path.join(directory, 'ordinary-invalid.md'),
          '---\nordinary_key: example-value\n---\n',
        );

        const cached = await h.discovery.discover({ workspaceRoot: root });
        const original = JSON.parse(JSON.stringify(cached));
        jest.spyOn(h.discovery, 'discover').mockResolvedValue(cached);

        const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
          h.call<OutputStyleListResult>('outputStyle:list', {
            workspaceRoot: root,
          }),
        );
        expect(
          desktop.invalid.find((entry) => entry.fileName === 'linked-yaml.md')
            ?.error.message,
        ).toContain('example_alias_from_file');
        expect(
          desktop.invalid.find((entry) => entry.fileName === 'linked-key.md')
            ?.error.message,
        ).toContain('example_key_from_file');

        const remote = await runWithRpcSource(
          { kind: 'remote', deviceId: 'device-a', clientId: 'client-a' },
          () =>
            h.call<OutputStyleListResult>('outputStyle:list', {
              workspaceRoot: root,
            }),
        );

        const remoteYaml = remote.invalid.find(
          (entry) => entry.fileName === 'linked-yaml.md',
        );
        const remoteKey = remote.invalid.find(
          (entry) => entry.fileName === 'linked-key.md',
        );
        const remoteOrdinary = remote.invalid.find(
          (entry) => entry.fileName === 'ordinary-invalid.md',
        );

        expect(remoteYaml).toBeDefined();
        expect(remoteYaml?.error.message).not.toContain(
          'example_alias_from_file',
        );
        expect(remoteYaml?.openable).toBe(false);
        expect(remoteYaml?.relativePath).toBe(
          '.claude/output-styles/linked-yaml.md',
        );

        expect(remoteKey).toBeDefined();
        expect(remoteKey?.error.message).not.toContain('example_key_from_file');
        expect(remoteKey?.error).not.toHaveProperty('key');
        expect(remoteKey?.openable).toBe(false);

        expect(remoteOrdinary).toEqual(
          cached.invalid.find(
            (entry) => entry.fileName === 'ordinary-invalid.md',
          ),
        );
        expect(cached).toEqual(original);
      } finally {
        jest.restoreAllMocks();
        await nodeFs.rm(root, { recursive: true, force: true });
      }
    },
  );
});

describe('remote writes to output styles', () => {
  const remoteSource = {
    kind: 'remote',
    deviceId: 'device-a',
    clientId: 'client-a',
  } as const;
  const originalHome = process.env['HOME'];
  const originalUserProfile = process.env['USERPROFILE'];
  let base: string;
  let root: string;
  let directory: string;
  let h: Harness;

  /** The policy reads the disk, the services read the mock: keep both alike. */
  async function writeStyle(name: string): Promise<void> {
    const file = path.join(directory, `${name}.md`);
    await nodeFs.writeFile(file, styleFile(name));
    await h.fs.writeFile(file, styleFile(name));
  }

  function save(params: Record<string, unknown>): Record<string, unknown> {
    return {
      workspaceRoot: root,
      tier: 'project',
      description: 'Edited.',
      keepCodingInstructions: true,
      body: 'Edited body.',
      ...params,
    };
  }

  const stored = (name: string): Promise<string> =>
    h.fs.readFile(path.join(directory, `${name}.md`));

  beforeEach(async () => {
    base = await nodeFs.realpath(
      await nodeFs.mkdtemp(path.join(os.tmpdir(), 'style-write-')),
    );
    root = path.join(base, 'workspace');
    process.env['HOME'] = path.join(base, 'home');
    process.env['USERPROFILE'] = path.join(base, 'home');
    directory = path.join(root, '.claude', 'output-styles');
    await nodeFs.mkdir(directory, { recursive: true });
    h = makeHarness({ workspaceRoot: root, registeredFolders: [root] });
    await writeStyle('ordinary');
    await writeStyle('shared');
    // A second name for the same file makes its content unavailable remotely.
    await nodeFs.link(
      path.join(directory, 'shared.md'),
      path.join(base, 'second-name.md'),
    );
  });

  afterEach(async () => {
    if (originalHome === undefined) delete process.env['HOME'];
    else process.env['HOME'] = originalHome;
    if (originalUserProfile === undefined) delete process.env['USERPROFILE'];
    else process.env['USERPROFILE'] = originalUserProfile;
    await nodeFs.rm(base, { recursive: true, force: true });
  });

  it.each(['outputStyle:list', 'outputStyle:get'] as const)(
    'returns a hidden entry that cannot be edited and has no stamps for %s',
    async (method) => {
      const entryOf = async (name: string) => {
        const result = await runWithRpcSource(remoteSource, () =>
          h.call<OutputStyleGetResult | OutputStyleListResult>(method, {
            workspaceRoot: root,
            name,
            tier: 'project',
          }),
        );
        return 'styles' in result
          ? result.styles.find((style) => style.name === name)
          : result.style;
      };

      const hidden = await entryOf('shared');
      expect(hidden).toMatchObject({
        contentHidden: true,
        body: '',
        editable: false,
        deletable: false,
        immutableReason: 'This file is not available on a remote device.',
      });
      expect(hidden).not.toHaveProperty('mtime');
      expect(hidden).not.toHaveProperty('byteLength');

      const ordinary = await entryOf('ordinary');
      expect(ordinary).toMatchObject({ editable: true, deletable: true });
      if (method === 'outputStyle:get')
        expect(ordinary).toHaveProperty('byteLength');
    },
  );

  describe('a hidden style whose file text gives another name', () => {
    const remote = <T>(method: RpcMethodName, params: object = {}) =>
      runWithRpcSource(remoteSource, () =>
        h.call<T>(method, { workspaceRoot: root, ...params }),
      );
    async function writeHidden(fileName: string): Promise<void> {
      const file = path.join(directory, fileName);
      const text =
        '---\nname: Parsed secret\nkeep-coding-instructions: true\n---\n\nBody.\n';
      await nodeFs.writeFile(file, text);
      await h.fs.writeFile(file, text);
      await nodeFs.link(file, path.join(base, `${fileName}.second-name`));
    }

    it('is listed, opened, activated and reported by its file name', async () => {
      await writeHidden('house.md');
      const activated = await remote<OutputStyleActivateResult>(
        'outputStyle:activate',
        { name: 'house' },
      );
      expect(activated).toMatchObject({
        success: true,
        decision: { styleName: 'house' },
      });
      const list = await remote<OutputStyleListResult>('outputStyle:list');
      expect(
        list.styles.find((style) => style.fileName === 'house.md'),
      ).toMatchObject({
        name: 'house',
        contentHidden: true,
        keepCodingInstructions: false,
        shadowed: false,
      });
      expect(list.active).toMatchObject({ name: 'house', missing: false });
      const opened = await remote<OutputStyleGetResult>('outputStyle:get', {
        name: 'house',
        tier: 'project',
      });
      expect(opened.style).toMatchObject({ name: 'house', body: '' });
      const diagnosed = await remote<OutputStyleDiagnoseResult>(
        'outputStyle:diagnose',
      );
      expect(diagnosed).toMatchObject({
        activeName: 'house',
        decision: { styleName: 'house' },
      });
      expect(
        JSON.stringify([activated, list, opened, diagnosed]),
      ).not.toContain('Parsed secret');

      const desktop = await runWithRpcSource({ kind: 'desktop' }, () =>
        h.call<OutputStyleListResult>('outputStyle:list', {
          workspaceRoot: root,
        }),
      );
      expect(desktop.active).toMatchObject({
        name: 'Parsed secret',
        missing: false,
      });
    });

    it('does not confirm a guess of the name in the file', async () => {
      await writeHidden('house.md');
      expect(
        await remote<OutputStyleGetResult>('outputStyle:get', {
          name: 'Parsed secret',
          tier: 'project',
        }),
      ).toEqual({ style: null });
      expect(
        await remote<OutputStyleActivateResult>('outputStyle:activate', {
          name: 'Parsed secret',
        }),
      ).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    });

    it('does not take the name of a style that can be read', async () => {
      const file = path.join(directory, 'other.md');
      await nodeFs.writeFile(file, styleFile('house'));
      await h.fs.writeFile(file, styleFile('house'));
      await writeHidden('house.md');
      const list = await remote<OutputStyleListResult>('outputStyle:list');
      const shadowed = (fileName: string) =>
        list.styles.find((style) => style.fileName === fileName)?.shadowed;
      expect(shadowed('other.md')).toBe(false);
      expect(shadowed('house.md')).toBe(true);
      expect(
        await remote<OutputStyleGetResult>('outputStyle:get', {
          name: 'house',
          tier: 'project',
        }),
      ).toMatchObject({ style: { fileName: 'other.md' } });
    });

    async function writeNamed(fileName: string, name: string): Promise<void> {
      const file = path.join(directory, fileName);
      await nodeFs.writeFile(file, styleFile(name));
      await h.fs.writeFile(file, styleFile(name));
    }
    const desktopList = () =>
      runWithRpcSource({ kind: 'desktop' }, () =>
        h.call<OutputStyleListResult>('outputStyle:list', {
          workspaceRoot: root,
        }),
      );

    it('does not mark a style that only the name in the file outranks', async () => {
      await writeNamed('guess.md', 'Parsed secret');
      await writeHidden('house.md');
      const shadowed = ({ styles }: OutputStyleListResult) =>
        styles.find((style) => style.fileName === 'guess.md')?.shadowed;
      expect(shadowed(await desktopList())).toBe(true);
      expect(
        shadowed(await remote<OutputStyleListResult>('outputStyle:list')),
      ).toBe(false);
    });

    it.each([
      ['a readable style that it outranks', 'guess.md', 'Parsed secret'],
      ['it when a readable style outranks it', 'zebra.md', 'house'],
    ])('refuses to activate %s', async (_, fileName, requested) => {
      await writeHidden('house.md');
      await writeNamed(fileName, 'Parsed secret');
      const result = await remote<OutputStyleActivateResult>(
        'outputStyle:activate',
        { name: requested, parity: { enabled: true, tier: 'project' } },
      );
      expect(result).toEqual({
        success: false,
        decision: { path: 'none' },
        error: {
          code: 'IMMUTABLE',
          message: 'This file is not available on a remote device.',
        },
      });
      expect((await desktopList()).active.name).toBeNull();
    });

    it('selects the hidden style when its file name ranks higher', async () => {
      await writeNamed('first.md', 'house');
      await writeHidden('house.md');
      const list = await remote<OutputStyleListResult>('outputStyle:list');
      expect(
        list.styles
          .filter((style) => style.name === 'house')
          .map((style) => [style.fileName, style.shadowed]),
      ).toEqual([
        ['first.md', true],
        ['house.md', false],
      ]);
      expect(
        await remote<OutputStyleActivateResult>('outputStyle:activate', {
          name: 'house',
        }),
      ).toMatchObject({ success: true });
      expect((await desktopList()).active.name).toBe('Parsed secret');
    });

    it('does not mirror its name into a settings file', async () => {
      await writeHidden('house.md');
      const result = await remote<OutputStyleActivateResult>(
        'outputStyle:activate',
        { name: 'house', parity: { enabled: true, tier: 'project' } },
      );
      expect(result).toMatchObject({
        success: true,
        parity: {
          written: false,
          tier: 'project',
          error: {
            code: 'IMMUTABLE',
            message: 'This file is not available on a remote device.',
          },
        },
      });
      expect(
        await h.fs.exists(path.join(root, '.claude', 'settings.json')),
      ).toBe(false);
      expect(
        await remote<OutputStyleActivateResult>('outputStyle:activate', {
          name: 'ordinary',
          parity: { enabled: true, tier: 'project' },
        }),
      ).toMatchObject({ parity: { written: true } });
    });

    describe('and a remote save or delete by name', () => {
      const HIDDEN_TEXT =
        '---\nname: Parsed secret\nkeep-coding-instructions: true\n---\n\nBody.\n';
      const edit = (originalName: string) =>
        remote<OutputStyleSaveResult>(
          'outputStyle:save',
          save({ name: 'renamed', originalName }),
        );
      const remove = (name: string) =>
        remote<OutputStyleDeleteResult>('outputStyle:delete', {
          name,
          tier: 'project',
        });
      const textOf = async (result: Promise<object>, name: string) =>
        JSON.stringify(await result).replaceAll(name, '<name>');

      it('answers for a right guess as for a wrong one', async () => {
        await writeHidden('house.md');
        for (const call of [edit, remove]) {
          const wrong = await textOf(call('Wrong guess'), 'Wrong guess');
          expect(wrong).toContain('NOT_FOUND');
          expect(await textOf(call('Parsed secret'), 'Parsed secret')).toBe(
            wrong,
          );
        }
        expect(await stored('house')).toBe(HIDDEN_TEXT);
      });

      it('refuses the listed name of the hidden file', async () => {
        await writeHidden('house.md');
        for (const call of [edit, remove]) {
          expect(await call('house')).toMatchObject({
            success: false,
            error: { code: 'IMMUTABLE' },
          });
        }
        expect(await stored('house')).toBe(HIDDEN_TEXT);
      });

      it('uses the readable file when a hidden one has the same name', async () => {
        // The hidden file comes first, so a search by name alone finds it.
        await writeHidden('house.md');
        await writeNamed('zebra.md', 'Parsed secret');
        const { style } = await remote<OutputStyleGetResult>(
          'outputStyle:get',
          { name: 'Parsed secret', tier: 'project' },
        );
        expect(style).toMatchObject({
          fileName: 'zebra.md',
          byteLength: Buffer.byteLength(styleFile('Parsed secret')),
        });
        expect(await edit('Parsed secret')).toMatchObject({ success: true });
        expect(await h.fs.exists(path.join(directory, 'zebra.md'))).toBe(false);
        await writeNamed('zebra.md', 'Parsed secret');
        expect(await remove('Parsed secret')).toMatchObject({ success: true });
        expect(await stored('house')).toBe(HIDDEN_TEXT);
      });

      it('keeps the selection of a hidden style that has the same name', async () => {
        await writeHidden('house.md');
        await remote('outputStyle:activate', { name: 'house' });
        await writeNamed('guess.md', 'Parsed secret');
        expect(await edit('Parsed secret')).toMatchObject({
          success: true,
          rebound: false,
        });
        await writeNamed('guess.md', 'Parsed secret');
        expect(await remove('Parsed secret')).toEqual({
          success: true,
          clearedActive: false,
        });
        expect((await desktopList()).active.name).toBe('Parsed secret');
      });

      it('creates a style with the name in the hidden file like any other', async () => {
        await writeHidden('house.md');
        const create = (name: string) =>
          remote<OutputStyleSaveResult>('outputStyle:save', save({ name }));
        expect(await create('Parsed secret')).toMatchObject({
          success: true,
          rebound: false,
        });
        expect(await stored('house')).toBe(HIDDEN_TEXT);
      });
    });

    it('does not name a selection without a style in this folder', async () => {
      // The selection can come from a hidden file of another folder.
      h = makeHarness({
        workspaceRoot: root,
        registeredFolders: [root],
        selected: 'Parsed secret',
      });
      expect(
        await remote<OutputStyleListResult>('outputStyle:list'),
      ).toMatchObject({ active: { name: 'Hidden style', missing: true } });
      expect(
        await remote<OutputStyleDiagnoseResult>('outputStyle:diagnose'),
      ).toMatchObject({ activeName: 'Hidden style', activeMissing: true });
      expect((await desktopList()).active).toMatchObject({
        name: 'Parsed secret',
        missing: true,
      });
    });
  });

  it.each([
    ['an edit', { name: 'shared', originalName: 'shared' }],
    ['a confirmed replacement', { name: 'shared', overwrite: true }],
    [
      'a rename onto it',
      { name: 'shared', originalName: 'ordinary', overwrite: true },
    ],
    ['a rename of it', { name: 'renamed', originalName: 'shared' }],
  ])('refuses %s of a hidden style and keeps the file', async (_, params) => {
    const result = await runWithRpcSource(remoteSource, () =>
      h.call<OutputStyleSaveResult>('outputStyle:save', save(params)),
    );
    expect(result).toEqual({
      success: false,
      error: {
        code: 'IMMUTABLE',
        message: 'This file is not available on a remote device.',
      },
    });
    expect(await stored('shared')).toBe(styleFile('shared'));
    expect(await stored('ordinary')).toBe(styleFile('ordinary'));
    expect(await h.fs.exists(path.join(directory, 'renamed.md'))).toBe(false);
  });

  it('refuses to delete a hidden style and keeps the file', async () => {
    const result = await runWithRpcSource(remoteSource, () =>
      h.call<OutputStyleDeleteResult>('outputStyle:delete', {
        workspaceRoot: root,
        name: 'shared',
        tier: 'project',
      }),
    );
    expect(result).toMatchObject({
      success: false,
      clearedActive: false,
      error: { code: 'IMMUTABLE' },
    });
    expect(await stored('shared')).toBe(styleFile('shared'));
  });

  it.each([
    ['outputStyle:save', { originalName: 'shared' }],
    ['outputStyle:delete', {}],
  ] as const)(
    '%s checks the chosen file when the active workspace changes meanwhile',
    async (method, params) => {
      const other = path.join(base, 'other');
      const otherStyles = path.join(other, '.claude', 'output-styles');
      await nodeFs.mkdir(otherStyles, { recursive: true });
      await nodeFs.writeFile(
        path.join(otherStyles, 'shared.md'),
        styleFile('shared'),
      );
      h = makeHarness({
        workspaceRoot: root,
        registeredFolders: [root, other],
      });
      await writeStyle('shared');
      let active = root;
      jest
        .spyOn(h.discovery, 'resolveWorkspaceRoot')
        .mockImplementation((explicit) => explicit ?? active);
      const original = h.fs.readFile.getMockImplementation();
      if (!original) throw new Error('The mock file system has no readFile.');
      h.fs.readFile.mockImplementation(async (file) => {
        const content = await original(file);
        // The writer has chosen its file; now the user opens the other folder.
        active = other;
        return content;
      });

      const result = await runWithRpcSource(remoteSource, () =>
        h.call<OutputStyleSaveResult | OutputStyleDeleteResult>(
          method,
          save({ ...params, name: 'shared', workspaceRoot: undefined }),
        ),
      );

      expect(active).toBe(other);
      expect(result).toMatchObject({
        success: false,
        error: { code: 'IMMUTABLE' },
      });
      expect(await stored('shared')).toBe(styleFile('shared'));
    },
  );

  describe('when the active workspace changes during a request without a root', () => {
    let other: string;
    let active: string;

    const otherFile = (name: string): string =>
      path.join(other, '.claude', 'output-styles', `${name}.md`);

    async function useMovableWorkspace(selected?: string): Promise<void> {
      other = path.join(base, 'other');
      await nodeFs.mkdir(path.dirname(otherFile('any')), { recursive: true });
      h = makeHarness({
        workspaceRoot: root,
        registeredFolders: [root, other],
        selected,
      });
      await writeStyle('ordinary');
      await writeStyle('shared');
      active = root;
      jest
        .mocked(h.workspace.getWorkspaceRoot)
        .mockImplementation(() => active);
    }

    /** Discovery has read the first folder; now the user opens the other. */
    function switchAfterRead(): void {
      const original = h.fs.readFile.getMockImplementation();
      if (!original) throw new Error('The mock file system has no readFile.');
      h.fs.readFile.mockImplementation(async (file) => {
        const content = await original(file);
        active = other;
        return content;
      });
    }

    /** The root check has started; now the user opens the other folder. */
    function switchAtRootCheck(): void {
      jest.mocked(h.workspace.getWorkspaceFolders).mockImplementation(() => {
        active = other;
        return [root, other];
      });
    }

    it.each(['outputStyle:list', 'outputStyle:get'] as const)(
      '%s hides the body of the file that was read',
      async (method) => {
        await useMovableWorkspace();
        switchAfterRead();
        const result = await runWithRpcSource(remoteSource, () =>
          h.call<OutputStyleGetResult | OutputStyleListResult>(method, {
            name: 'shared',
            tier: 'project',
          }),
        );
        expect(active).toBe(other);
        const style =
          'styles' in result
            ? result.styles.find((entry) => entry.name === 'shared')
            : result.style;
        expect(style).toMatchObject({ contentHidden: true, body: '' });
      },
    );

    it.each(['outputStyle:activate', 'outputStyle:diagnose'] as const)(
      '%s hides the body of the file that was read',
      async (method) => {
        await useMovableWorkspace('shared');
        jest.spyOn(h.activation, 'resolve').mockReturnValue({
          path: 'inject',
          styleName: 'shared',
          body: 'Body of shared.',
        });
        switchAfterRead();
        const result = await runWithRpcSource(remoteSource, () =>
          h.call<OutputStyleActivateResult | OutputStyleDiagnoseResult>(
            method,
            method === 'outputStyle:activate' ? { name: 'shared' } : {},
          ),
        );
        expect(active).toBe(other);
        expect(result.decision).toMatchObject({ path: 'inject', body: '' });
      },
    );

    it('outputStyle:save writes to the workspace that was checked', async () => {
      await useMovableWorkspace();
      switchAtRootCheck();
      const result = await runWithRpcSource(remoteSource, () =>
        h.call<OutputStyleSaveResult>(
          'outputStyle:save',
          save({ name: 'created', workspaceRoot: undefined }),
        ),
      );
      expect(active).toBe(other);
      expect(result).toMatchObject({ success: true });
      expect(await h.fs.exists(otherFile('created'))).toBe(false);
      expect(await stored('created')).toContain('Edited body.');
    });

    it('outputStyle:delete removes the file of the workspace that was checked', async () => {
      await useMovableWorkspace();
      await nodeFs.writeFile(otherFile('ordinary'), styleFile('ordinary'));
      await h.fs.writeFile(otherFile('ordinary'), styleFile('ordinary'));
      switchAtRootCheck();
      const result = await runWithRpcSource(remoteSource, () =>
        h.call<OutputStyleDeleteResult>('outputStyle:delete', {
          name: 'ordinary',
          tier: 'project',
        }),
      );
      expect(active).toBe(other);
      expect(result).toMatchObject({ success: true });
      expect(await h.fs.exists(otherFile('ordinary'))).toBe(true);
      expect(await h.fs.exists(path.join(directory, 'ordinary.md'))).toBe(
        false,
      );
    });
  });

  it('keeps remote edit, create and delete of permitted styles', async () => {
    const remote = <T>(method: RpcMethodName, params: unknown): Promise<T> =>
      runWithRpcSource(remoteSource, () => h.call<T>(method, params));

    expect(
      await remote<OutputStyleSaveResult>(
        'outputStyle:save',
        save({ name: 'ordinary', originalName: 'ordinary' }),
      ),
    ).toMatchObject({ success: true });
    expect(await stored('ordinary')).toContain('Edited body.');
    expect(
      await remote<OutputStyleSaveResult>(
        'outputStyle:save',
        save({ name: 'created' }),
      ),
    ).toMatchObject({ success: true });
    expect(
      await remote<OutputStyleDeleteResult>('outputStyle:delete', {
        workspaceRoot: root,
        name: 'ordinary',
        tier: 'project',
      }),
    ).toMatchObject({ success: true });
  });

  it('creates the first remote user style when the directory is absent', async () => {
    const result = await runWithRpcSource(remoteSource, () =>
      h.call<OutputStyleSaveResult>(
        'outputStyle:save',
        save({ tier: 'user', name: 'first' }),
      ),
    );
    expect(result).toMatchObject({ success: true });
  });

  it('refuses the first remote user style when an existing parent leads to a restricted folder', async () => {
    const home = path.join(base, 'home');
    await nodeFs.mkdir(path.join(home, '.ssh'), { recursive: true });
    await nodeFs.symlink(
      path.join(home, '.ssh'),
      path.join(home, '.claude'),
      'junction',
    );
    const first = (source: Parameters<typeof runWithRpcSource>[0]) =>
      runWithRpcSource(source, () =>
        h.call<OutputStyleSaveResult>(
          'outputStyle:save',
          save({ tier: 'user', name: 'first' }),
        ),
      );
    const file = path.join(home, '.claude', 'output-styles', 'first.md');

    expect(await first(remoteSource)).toEqual({
      success: false,
      error: {
        code: 'IMMUTABLE',
        message: 'This file is not available on a remote device.',
      },
    });
    expect(await h.fs.exists(file)).toBe(false);

    expect(await first({ kind: 'desktop' })).toMatchObject({ success: true });
    expect(await h.fs.exists(file)).toBe(true);
  });

  it('keeps desktop edits of a style with a second name', async () => {
    const result = await runWithRpcSource({ kind: 'desktop' }, () =>
      h.call<OutputStyleSaveResult>(
        'outputStyle:save',
        save({ name: 'shared', originalName: 'shared' }),
      ),
    );
    expect(result).toMatchObject({ success: true });
    expect(await stored('shared')).toContain('Edited body.');
  });
});
