import { EventEmitter } from 'node:events';
import { realpathSync } from 'node:fs';
import { PassThrough, Writable } from 'node:stream';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import {
  CODEX_OUTBOUND_FRAME_BYTES,
  CodexAppServerProcess,
  CodexHomeMismatchError,
  CodexProcessFailureError,
  CodexRequestRejectedError,
  CodexUnsupportedMethodError,
} from './codex-app-server-process';
import { CodexProtocolError } from './codex-protocol-validator';
import { CodexMcpConfigError } from './codex-mcp-config';
import {
  CodexRuntime,
  CodexPreTurnConfigRejectedError,
  CodexRuntimeClosedError,
} from './codex-runtime';
import { CodexActiveSkillCatalog } from './codex-active-skill-catalog';
import { CodexContextStateError } from './codex-context-state-error';
import { CodexTurnTooLargeError } from './codex-turn-too-large-error';
import {
  codexProfileFingerprint,
  resolveCodexLevelPolicy,
} from './codex-execution-profile';
import { RuntimeContext, type CodexRuntimeOptions } from './codex-context';
import * as selection from './select-codex-executable';
import {
  CodexResumeProfileChangedError,
  CODEX_RESUME_PROFILE_CHANGED_CODE,
  CODEX_RESUME_PROFILE_CHANGED_MESSAGE,
  isCodexResumeProfileChangedError,
} from './codex-resume-profile-error';
import type {
  CodexExecutionProfile,
  CodexMcpServer,
  CodexPermissionLevel,
  CodexThreadIdentity,
} from './codex-runtime.types';
import {
  codexRequestSchemas,
  validateCodexResult,
} from './codex-protocol-validator';

const profile: CodexExecutionProfile = {
  contextId: 'chat',
  consumer: 'chat',
  normalizedHome:
    process.platform === 'win32' ? 'C:\\home\\codex' : '/home/codex',
  providerId: 'codex',
  workspaceId: 'workspace',
  cwd: '/work',
  model: 'model',
  permissionLevel: 'ask',
  codexSandboxMode: 'workspace-write-no-network',
  approvalPolicy: 'untrusted',
  sandboxPolicy: {
    mode: 'workspace-write',
    networkAccess: false,
    writableRoots: ['/work'],
  },
  instructionSources: [],
  mcpServers: [],
  attachments: [],
  profileFingerprint: 'fingerprint',
};
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
function blankDenial() {
  return {
    decision: 'decline' as const,
    denialReason: ' \n\t ',
  };
}
const turn = (id: string, status = 'inProgress') => ({ id, status, items: [] });
function profileAtLevel(
  permissionLevel: CodexPermissionLevel,
  profileFingerprint = 'fingerprint',
): CodexExecutionProfile {
  return {
    ...profile,
    permissionLevel,
    codexSandboxMode: 'workspace-write-no-network',
    ...resolveCodexLevelPolicy(
      profile.consumer,
      permissionLevel,
      profile.cwd,
      'workspace-write-no-network',
    ),
    profileFingerprint,
  };
}
const catalogModel = {
  id: 'catalog-id',
  model: 'wire-model',
  displayName: 'Catalog model',
  description: 'Model description',
  hidden: false,
  isDefault: true,
  defaultReasoningEffort: 'medium',
  supportedReasoningEfforts: [
    { reasoningEffort: 'medium', description: 'Balanced' },
    { reasoningEffort: 'high', description: 'Thorough' },
  ],
};
const ptahUrl = 'http://localhost:4823/session/tab-1/workspace/D%3A%5Cws';
const ptahServer: CodexMcpServer = {
  name: 'ptah',
  transport: 'http',
  url: ptahUrl,
  headerReferences: {},
  toolTimeoutSec: 960,
};
const baseLane: NonNullable<CodexExecutionProfile['lane']> = {
  suppressedTools: ['agents', 'plugins', 'apps', 'skills', 'mcp:user.server'],
  disabledUserMcpServers: ['user.server'],
  autoCompactTokens: 5000,
  toolOutputTokenLimit: 3000,
  webSearch: 'disabled',
  explicitFullAccess: false,
};
const laneProfile: CodexExecutionProfile = {
  ...profile,
  contextId: 'lane',
  consumer: 'lane',
  approvalPolicy: 'never',
  lane: baseLane,
  mcpServers: [ptahServer],
};
const laneConfig = {
  agents: { enabled: false },
  features: { plugins: false, apps: false },
  skills: { include_instructions: false },
  model_auto_compact_token_limit: 5000,
  tool_output_token_limit: 3000,
  web_search: 'disabled',
  approval_policy: 'never',
  mcp_servers: {
    'user.server': { enabled: false },
    ptah: {
      url: ptahUrl,
      tool_timeout_sec: 960,
      default_tools_approval_mode: 'approve',
    },
  },
};

class FakeChild extends EventEmitter implements SpawnedProcessHandle {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly frames: Record<string, unknown>[] = [];
  readonly pid = 42;
  readonly whenSpawned = Promise.resolve(42);
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  failMethod?: string;
  failCode = -1;
  failMessage?: string;
  holdMethod?: string;
  steerResultTurnId?: string;
  modelPages: unknown[] = [{ data: [catalogModel] }, { data: [catalogModel] }];
  historyThread?: Record<string, unknown>;
  reportedCodexHome =
    process.platform === 'win32' ? 'C:\\home\\codex' : '/home/codex';
  completeBeforeReply = false;
  turnNumber = 0;
  readonly fixtureErrors: string[] = [];
  readonly stdin = new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      const frame: Record<string, unknown> = JSON.parse(chunk.toString());
      this.frames.push(frame);
      done();
      queueMicrotask(() => this.respond(frame));
    },
    final: (done) => {
      done();
      queueMicrotask(() => {
        if (this.exitCode !== null || this.signalCode !== null) return;
        this.exitCode = 0;
        this.emit('close', 0, null);
      });
    },
  });
  constructor(readonly threadId: string) {
    super();
  }
  kill(): boolean {
    this.killed = true;
    this.emit('close', 1, null);
    return true;
  }
  send(value: unknown): void {
    this.stdout.emit('data', Buffer.from(JSON.stringify(value) + '\n'));
  }
  notify(method: string, params: unknown): void {
    this.send({ method, params });
  }
  complete(status = 'completed', id = `turn-${this.turnNumber}`): void {
    this.notify('turn/completed', {
      threadId: this.threadId,
      turn: turn(id, status),
    });
  }
  approval(id = 'approval', command = 'echo hello'): void {
    this.send({
      id,
      method: 'item/commandExecution/requestApproval',
      params: {
        threadId: this.threadId,
        turnId: `turn-${this.turnNumber}`,
        itemId: 'command',
        startedAtMs: 1,
        command,
        cwd: '/work',
      },
    });
  }
  fileApproval(id = 'file-approval'): void {
    this.send({
      id,
      method: 'item/fileChange/requestApproval',
      params: {
        threadId: this.threadId,
        turnId: `turn-${this.turnNumber}`,
        itemId: 'file',
        startedAtMs: 1,
      },
    });
  }
  private respond(frame: Record<string, unknown>): void {
    const method = frame['method'];
    if (
      typeof method !== 'string' ||
      frame['id'] === undefined ||
      method === this.holdMethod
    )
      return;
    if (method === this.failMethod) {
      this.send({
        id: frame['id'],
        error: {
          code: this.failCode,
          message: this.failMessage ?? 'secret raw error',
        },
      });
      return;
    }
    let result: unknown;
    switch (method) {
      case 'skills/list':
        result = {
          data: [
            {
              skills: [
                {
                  name: 'orchestration',
                  path: '/skills/orchestration/SKILL.md',
                  enabled: true,
                  pluginId: 'ptah-core@local',
                },
                {
                  name: 'disabled',
                  path: '/skills/disabled/SKILL.md',
                  enabled: false,
                },
              ],
            },
          ],
        };
        break;
      case 'model/list':
        result = this.modelPages.shift();
        break;
      case 'initialize':
        result = {
          codexHome: this.reportedCodexHome,
          platformFamily: 'unix',
          platformOs: 'linux',
          userAgent: 'test',
        };
        break;
      case 'thread/start':
      case 'thread/resume':
        result = {
          thread: {
            id: this.threadId,
            cliVersion: '0.165.0',
            createdAt: 1,
            updatedAt: 1,
            cwd: '/work',
            ephemeral: false,
            modelProvider: 'openai',
            preview: '',
            projectId: null,
            sessionId: 'session',
            source: 'appServer',
            status: { type: 'idle' },
            turns: [],
          },
          approvalPolicy: profile.approvalPolicy,
          approvalsReviewer: 'user',
          cwd: '/work',
          model: 'model',
          modelProvider: 'openai',
          sandbox: {
            type: 'workspaceWrite',
            networkAccess: false,
            writableRoots: ['/work'],
          },
        };
        break;
      case 'thread/read':
        result = {
          thread: this.historyThread ?? {
            id: this.threadId,
            cliVersion: '0.165.0',
            createdAt: 1,
            updatedAt: 1,
            cwd: '/work',
            ephemeral: false,
            modelProvider: 'openai',
            preview: '',
            projectId: null,
            sessionId: 'session',
            source: 'appServer',
            status: { type: 'idle' },
            turns: [],
          },
        };
        break;
      case 'thread/list':
      case 'thread/turns/list':
      case 'thread/items/list':
        result = { data: [], nextCursor: null };
        break;
      case 'turn/start': {
        const value = turn(`turn-${++this.turnNumber}`);
        this.notify('turn/started', { threadId: this.threadId, turn: value });
        if (this.completeBeforeReply) this.complete();
        result = { turn: value };
        break;
      }
      case 'turn/steer':
        result = {
          turnId: this.steerResultTurnId ?? `turn-${this.turnNumber}`,
        };
        break;
      default:
        result = {};
    }
    try {
      validateCodexResult(method as keyof typeof codexRequestSchemas, result);
    } catch (error) {
      this.fixtureErrors.push(String(error));
    }
    this.send({ id: frame['id'], result });
  }
}

describe('CodexRuntime', () => {
  let runtime: CodexRuntime;
  let options: CodexRuntimeOptions;
  let children: FakeChild[];
  let persist: jest.Mock<Promise<void>, [CodexThreadIdentity]>;
  let inactive: jest.Mock<Promise<void>, [CodexThreadIdentity]>;
  async function waitForSpawnedChild(): Promise<FakeChild> {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (children[0]) return children[0];
      await Promise.resolve();
    }
    throw new Error('Codex fixture did not spawn a child');
  }
  beforeEach(() => {
    children = [];
    persist = jest.fn<Promise<void>, [CodexThreadIdentity]>(
      async () => undefined,
    );
    inactive = jest.fn<Promise<void>, [CodexThreadIdentity]>(
      async () => undefined,
    );
    options = {
      spawner: {
        spawnProcess: jest.fn(() => {
          const child = new FakeChild(`thread-${children.length + 1}`);
          children.push(child);
          return child;
        }),
      },
      selectionSnapshot: {
        selectForOpen: jest.fn(async () => ({
          selected: {
            path: realpathSync(process.execPath),
            version: '0.165.0',
            source: 'installed' as const,
            reason: 'Using installed Codex 0.165.0.',
          },
        })),
        current: jest.fn(() => undefined),
        markUnsupported: jest.fn(),
        activateFallback: jest.fn(async () => {
          throw new Error('No fallback');
        }),
      },
      store: { persist, markInactive: inactive, read: async () => undefined },
      sink: { request: jest.fn(async () => 'decline' as const) },
      clock: {
        now: Date.now,
        setTimeout: (callback, delay) => {
          const timer = setTimeout(callback, delay);
          return { dispose: () => clearTimeout(timer) };
        },
      },
      logger: {
        debug: jest.fn(),
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
      },
    };
    runtime = new CodexRuntime(options);
  });
  afterEach(async () => {
    await runtime.close();
    for (const child of children) {
      expect(child.listenerCount('exit')).toBe(0);
      expect(child.listenerCount('error')).toBe(1);
      expect(() => child.emit('error', new Error('late secret'))).not.toThrow();
      expect(child.listenerCount('close')).toBe(0);
      expect(child.stdout.listenerCount('data')).toBe(0);
      expect(child.stdin.listenerCount('finish')).toBe(0);
    }
  });

  describe('API runtime boundary', () => {
    const key = 'SENTINEL_KEY_9f8a7b';
    const api = {
      ...profile,
      providerId: 'codex-api',
      apiProvider: {
        id: 'ptah-api',
        baseUrl: 'https://api.openai.com/v1',
        envKey: 'PTAH_CODEX_API_KEY',
      },
    } as const;
    const selected = {
      path: realpathSync(process.execPath),
      version: '0.177.3',
      source: 'installed',
      reason: 'fixture',
    } as const;
    const bundledFallback = { ...selected, source: 'bundled' as const };
    const apiCredential = {
      revision: 1,
      materializeEnv: jest.fn(() => ({ PTAH_CODEX_API_KEY: key })),
    };

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('refuses an old executable before accessing the credential', async () => {
      const read = jest.fn(() => apiCredential);
      await expect(
        runtime.open(api, undefined, undefined, undefined, {
          get apiCredential() {
            return read();
          },
        }),
      ).rejects.toThrow('Installed Codex 0.165.0 does not support Codex (API)');
      expect(read).not.toHaveBeenCalled();
      expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('checks the advertised fallback before reading the handle and refuses missing credentials', async () => {
      const gate = jest
        .spyOn(selection, 'assertCodexApiExecutableSupported')
        .mockRejectedValueOnce(new Error('unsupported fallback'))
        .mockResolvedValue(undefined);
      const read = jest.fn(() => apiCredential);
      await expect(
        runtime.open(
          api,
          undefined,
          undefined,
          { selected, bundledFallback },
          {
            get apiCredential() {
              return read();
            },
          },
        ),
      ).rejects.toThrow('unsupported fallback');
      expect(gate).toHaveBeenCalledWith(selected, bundledFallback);
      expect(read).not.toHaveBeenCalled();
      await expect(
        runtime.open(api, undefined, undefined, { selected }),
      ).rejects.toMatchObject({ code: 'codexApiKeyUnavailable' });
      const failed = runtime.open(
        api,
        undefined,
        undefined,
        { selected },
        {
          get apiCredential(): never {
            throw new Error(key, { cause: new Error(key) });
          },
        },
      );
      await expect(failed).rejects.toMatchObject({
        message: 'codexApiKeyUnavailable',
      });
      await expect(failed).rejects.not.toHaveProperty('cause');
      expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it.each([
      [api, 'openai-codex', undefined],
      [api, 'codex-api', undefined],
      [profile, 'codex-api', 'env-key'],
      [profile, profile.providerId, 'env-key'],
    ] as const)(
      'rejects an incompatible provider or transport before selection %#',
      async (target, providerId, apiTransport) => {
        await expect(
          runtime.open(target, {
            ...profile,
            providerId,
            apiTransport,
            threadId: 'thread',
            processGeneration: 1,
          }),
        ).rejects.toThrow(
          'different Codex provider or legacy login. Start a new thread',
        );
        expect(options.selectionSnapshot.selectForOpen).not.toHaveBeenCalled();
        expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
      },
    );

    it('passes the same API selection and isolated config on retry and skips usage hooks', async () => {
      const gate = jest
        .spyOn(selection, 'assertCodexApiExecutableSupported')
        .mockResolvedValue(undefined);
      const actual = { ...bundledFallback, path: '/fixture/bundle' };
      jest
        .mocked(options.selectionSnapshot.activateFallback)
        .mockResolvedValue(actual);
      const opening = jest
        .spyOn(RuntimeContext.prototype, 'open')
        .mockRejectedValueOnce(
          new CodexUnsupportedMethodError(
            'thread/start',
            selected.version,
            'installed',
          ),
        )
        .mockResolvedValue(undefined);
      jest.spyOn(RuntimeContext.prototype, 'listModels').mockResolvedValue([]);
      const usage = {
        onContextOpened: jest.fn(),
        onContextClosed: jest.fn(),
        onRateLimitsUpdated: jest.fn(),
      };
      runtime = new CodexRuntime({ ...options, usage });
      const context = await runtime.open(
        api,
        undefined,
        undefined,
        { selected, bundledFallback },
        { apiCredential },
      );
      expect(gate.mock.calls).toEqual([[selected, bundledFallback], [actual]]);
      expect(opening).toHaveBeenCalledTimes(2);
      for (const instance of opening.mock.contexts) {
        expect(instance).toMatchObject({
          options: { apiCredential, modelProvider: 'ptah-api' },
          threadConfig: {
            model_providers: { 'ptah-api': { env_key: 'PTAH_CODEX_API_KEY' } },
          },
        });
      }
      await context.close();
      expect(usage.onContextOpened).not.toHaveBeenCalled();
      expect(usage.onContextClosed).not.toHaveBeenCalled();
      expect(usage.onRateLimitsUpdated).not.toHaveBeenCalled();
    });

    it('gates the first-turn bundle retry and hands off the original credential separately', async () => {
      const gate = jest
        .spyOn(selection, 'assertCodexApiExecutableSupported')
        .mockResolvedValue(undefined);
      jest
        .mocked(options.selectionSnapshot.activateFallback)
        .mockResolvedValue(bundledFallback);
      const opening = jest
        .spyOn(RuntimeContext.prototype, 'open')
        .mockResolvedValue(undefined);
      jest.spyOn(RuntimeContext.prototype, 'listModels').mockResolvedValue([]);
      const context = await runtime.open(
        api,
        undefined,
        undefined,
        { selected, bundledFallback },
        { apiCredential },
      );
      const retry = await runtime.retryFirstTurnOnBundle(
        context,
        api,
        undefined,
        'turn/start',
      );
      expect(gate.mock.calls).toEqual([
        [selected, bundledFallback],
        [bundledFallback, undefined],
      ]);
      expect(opening.mock.contexts[1]).toMatchObject({
        options: {
          executable: bundledFallback,
          apiCredential,
          modelProvider: 'ptah-api',
        },
      });
      await retry.close();
    });

    it('omits rejected keys and nested causes from API diagnostics', async () => {
      jest
        .spyOn(selection, 'assertCodexApiExecutableSupported')
        .mockResolvedValue(undefined);
      jest
        .spyOn(RuntimeContext.prototype, 'open')
        .mockRejectedValue(
          new CodexProcessFailureError(key, 'thread/start', {
            cause: new Error(key),
          }),
        );
      jest
        .spyOn(RuntimeContext.prototype, 'stderrTail')
        .mockReturnValue('invalid configuration in `' + key + '`');
      const opening = runtime.open(
        api,
        undefined,
        undefined,
        { selected },
        { apiCredential },
      );
      await expect(opening).rejects.toMatchObject({
        code: 'codexApiConfigRejected',
        message: 'codexApiConfigRejected',
      });
      await expect(opening).rejects.not.toHaveProperty('cause');
      await expect(opening).rejects.not.toHaveProperty('rejectedKey');
      expect(
        JSON.stringify(jest.mocked(options.logger.error).mock.calls),
      ).not.toContain(key);
    });
  });

  it('drains a pending executable lookup and fences late opens during shutdown', async () => {
    const selected = await options.selectionSnapshot.selectForOpen();
    let finishLookup!: (selection: typeof selected) => void;
    jest.mocked(options.selectionSnapshot.selectForOpen).mockReturnValueOnce(
      new Promise((resolve) => {
        finishLookup = resolve;
      }),
    );
    const opening = expect(runtime.open(profile)).rejects.toBeInstanceOf(
      CodexRuntimeClosedError,
    );
    const settled = jest.fn();
    const closing = runtime.close().then(settled);

    await expect(
      runtime.open(profile, undefined, undefined, selected),
    ).rejects.toBeInstanceOf(CodexRuntimeClosedError);
    expect(settled).not.toHaveBeenCalled();
    expect(options.spawner.spawnProcess).not.toHaveBeenCalled();

    finishLookup(selected);
    await Promise.all([opening, closing]);
    expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
  });

  it('closes the registered child when shutdown interrupts initialization', async () => {
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild('opening-thread');
      child.holdMethod = 'initialize';
      children.push(child);
      return child;
    });
    const opening = expect(runtime.open(profile)).rejects.toBeInstanceOf(
      CodexRuntimeClosedError,
    );
    const child = await waitForSpawnedChild();
    expect(child.frames).toContainEqual(
      expect.objectContaining({ method: 'initialize' }),
    );

    await Promise.all([runtime.close(), opening]);
    expect(child.exitCode).toBe(0);
    expect(children).toHaveLength(1);
    expect(persist).not.toHaveBeenCalled();
  });

  it('fences a caller-aborted open after executable selection', async () => {
    const selected = await options.selectionSnapshot.selectForOpen();
    const controller = new AbortController();
    jest
      .mocked(options.selectionSnapshot.selectForOpen)
      .mockImplementationOnce(async () => {
        controller.abort();
        return selected;
      });

    await expect(
      runtime.open(profile, undefined, undefined, undefined, {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CodexRuntimeClosedError);
    expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
    await expect(runtime.open(profile)).resolves.toBeDefined();
  });

  it('closes the context when the caller cancels in the open completion microtask', async () => {
    const controller = new AbortController();
    const onContextOpened = jest.fn().mockImplementationOnce(() => {
      queueMicrotask(() => controller.abort());
    });
    runtime = new CodexRuntime({ ...options, usage: { onContextOpened } });

    await expect(
      runtime.open(profile, undefined, undefined, undefined, {
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(CodexRuntimeClosedError);

    expect(children).toHaveLength(1);
    expect(children[0].exitCode).toBe(0);
    await expect(runtime.open(profile)).resolves.toBeDefined();
  });

  it.each(['failed', 'aborted'] as const)(
    'reports the observed exit at acquisition for a %s open even after the close deadline',
    async (outcome) => {
      jest.useFakeTimers({
        doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'],
      });
      try {
        jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
          const child = new FakeChild('opening-thread');
          Object.defineProperty(child, 'pid', { value: undefined });
          jest.spyOn(child.stdin, 'end').mockReturnValue(child.stdin);
          jest.spyOn(child, 'kill').mockReturnValue(true);
          if (outcome === 'failed') child.failMethod = 'initialize';
          else child.holdMethod = 'initialize';
          children.push(child);
          return child;
        });
        const onProcessAcquired = jest.fn<void, [Promise<void>]>();
        runtime = new CodexRuntime({ ...options, onProcessAcquired });
        const controller = new AbortController();
        const opening = expect(
          runtime.open(profile, undefined, undefined, undefined, {
            signal: controller.signal,
          }),
        ).rejects.toThrow(
          outcome === 'failed'
            ? 'Codex context could not be opened'
            : CodexRuntimeClosedError,
        );
        const child = await waitForSpawnedChild();
        expect(onProcessAcquired).toHaveBeenCalledTimes(1);
        const receipt = onProcessAcquired.mock.calls[0][0];
        const observedExit = jest.fn();
        void receipt.then(observedExit);
        if (outcome === 'aborted') controller.abort();
        await jest.advanceTimersByTimeAsync(1000);
        await opening;
        await runtime.close();
        expect(observedExit).not.toHaveBeenCalled();

        child.emit('close', 0, null);
        await receipt;
        expect(observedExit).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('drains executable fallback without spawning the bundle after shutdown', async () => {
    const { selected: installed } =
      await options.selectionSnapshot.selectForOpen();
    const bundled = { ...installed, source: 'bundled' as const };
    let fallbackStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      fallbackStarted = resolve;
    });
    let finishFallback!: (selection: typeof bundled) => void;
    jest
      .mocked(options.selectionSnapshot.activateFallback)
      .mockImplementationOnce(() => {
        fallbackStarted();
        return new Promise((resolve) => {
          finishFallback = resolve;
        });
      });
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild('installed-thread');
      child.failMethod = 'model/list';
      child.failCode = -32601;
      children.push(child);
      return child;
    });
    const opening = expect(runtime.open(profile)).rejects.toBeInstanceOf(
      CodexRuntimeClosedError,
    );
    await started;
    const settled = jest.fn();
    const closing = runtime.close().then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    finishFallback(bundled);
    await Promise.all([opening, closing]);
    expect(options.selectionSnapshot.activateFallback).toHaveBeenCalledWith(
      installed,
      'model/list',
    );
    expect(children).toHaveLength(1);
  });

  it('sends a native skill input only for an enabled skill advertised for the thread cwd', async () => {
    const context = await runtime.open(profile);
    await expect(context.listSkillCommands?.()).resolves.toEqual([
      'orchestration',
      'ptah-core@local:orchestration',
      'ptah-core:orchestration',
    ]);
    await expect(
      context.resolveSkillCommand?.('plain message'),
    ).resolves.toBeUndefined();
    await expect(
      context.resolveSkillCommand?.('/DISABLED'),
    ).resolves.toBeUndefined();
    await expect(
      context.resolveSkillCommand?.('/unknown'),
    ).resolves.toBeUndefined();
    const text = '/PTAH-CORE:ORCHESTRATION summarize';
    const skill = await context.resolveSkillCommand?.(text);
    await context.startTurn({ text, skill });
    expect(children[0].frames).toContainEqual(
      expect.objectContaining({
        method: 'skills/list',
        params: { cwds: [profile.cwd] },
      }),
    );
    expect(children[0].frames).toContainEqual(
      expect.objectContaining({
        method: 'turn/start',
        params: expect.objectContaining({
          input: [
            { type: 'text', text },
            {
              type: 'skill',
              name: 'orchestration',
              path: '/skills/orchestration/SKILL.md',
            },
          ],
        }),
      }),
    );
  });

  it('registers the enabled skill catalog only while its chat context is open', async () => {
    const catalog = new CodexActiveSkillCatalog();
    runtime = new CodexRuntime({ ...options, activeSkillCatalog: catalog });
    const context = await runtime.open(profile);
    await expect(catalog.list(profile.cwd)).resolves.toContain('orchestration');
    await context.close();
    await expect(catalog.list(profile.cwd)).resolves.toEqual([]);
  });

  it.each([
    ['gateway', { ...profile, consumer: 'gateway' as const }],
    ['lane', laneProfile],
  ] as const)(
    'keeps %s contexts out of the main-chat skill catalog',
    async (_consumer, opened) => {
      const catalog = new CodexActiveSkillCatalog();
      const register = jest.spyOn(catalog, 'register');
      runtime = new CodexRuntime({ ...options, activeSkillCatalog: catalog });
      const context = await runtime.open(opened);
      expect(register).not.toHaveBeenCalled();
      await context.close();
    },
  );

  it('switches to the bundled executable once for a missing required catalog method', async () => {
    const installed = {
      path: realpathSync(process.execPath),
      version: '0.165.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.165.0.',
    };
    const bundled = {
      ...installed,
      source: 'bundled' as const,
      reason:
        'Installed Codex 0.165.0 lacks required method model/list; using bundled Codex 0.165.0.',
    };
    const activateFallback = jest.fn(async () => bundled);
    options = {
      ...options,
      selectionSnapshot: {
        selectForOpen: async () => ({
          selected: installed,
          bundledFallback: bundled,
        }),
        current: () => bundled,
        markUnsupported: jest.fn(),
        activateFallback,
      },
    };
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild(`thread-${children.length + 1}`);
      if (children.length === 0) {
        child.failMethod = 'model/list';
        child.failCode = -32601;
      }
      children.push(child);
      return child;
    });
    runtime = new CodexRuntime(options);
    const context = await runtime.open(profile);
    expect(context.identity.threadId).toBe('thread-2');
    expect(children).toHaveLength(2);
    expect(activateFallback).toHaveBeenCalledTimes(1);
    expect(activateFallback).toHaveBeenCalledWith(installed, 'model/list');
  });

  it('keeps bundled identity after installed model/list fallback and reports bundled turn/start failure', async () => {
    const installed = {
      path: realpathSync(process.execPath),
      version: '0.166.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.166.0.',
    };
    const bundled = {
      ...installed,
      version: '0.165.0',
      source: 'bundled' as const,
      reason: 'Using bundled Codex 0.165.0.',
    };
    const activateFallback = jest.fn(async () => bundled);
    options = {
      ...options,
      selectionSnapshot: {
        selectForOpen: async () => ({
          selected: installed,
          bundledFallback: bundled,
        }),
        current: () => bundled,
        markUnsupported: jest.fn(),
        activateFallback,
      },
      spawner: {
        spawnProcess: jest.fn(() => {
          const child = new FakeChild(`thread-${children.length + 1}`);
          child.failMethod =
            children.length === 0 ? 'model/list' : 'turn/start';
          child.failCode = -32601;
          children.push(child);
          return child;
        }),
      },
    };
    runtime = new CodexRuntime(options);
    const context = await runtime.open(laneProfile);
    await expect(context.startTurn({ text: 'go' })).rejects.toMatchObject({
      code: 'codexUnsupportedMethod',
      method: 'turn/start',
      source: 'bundled',
    });
    await expect(
      runtime.retryFirstTurnOnBundle(
        context,
        laneProfile,
        undefined,
        'turn/start',
      ),
    ).rejects.toThrow('Codex bundled retry is unavailable');
    expect(activateFallback).toHaveBeenCalledTimes(1);
    expect(children).toHaveLength(2);
  });

  it('starts a new bundled thread after a zero-turn installed context rejects turn/start', async () => {
    const installed = {
      path: realpathSync(process.execPath),
      version: '0.166.0',
      source: 'installed' as const,
      reason: 'Using installed Codex.',
    };
    const bundled = {
      ...installed,
      source: 'bundled' as const,
      reason: 'Using bundled Codex.',
    };
    options = {
      ...options,
      selectionSnapshot: {
        selectForOpen: async () => ({
          selected: installed,
          bundledFallback: bundled,
        }),
        current: () => bundled,
        markUnsupported: jest.fn(),
        activateFallback: jest.fn(async () => bundled),
      },
    };
    runtime = new CodexRuntime(options);
    const context = await runtime.open(profile);
    children[0].failMethod = 'turn/start';
    children[0].failCode = -32601;
    await expect(context.startTurn({ text: 'go' })).rejects.toMatchObject({
      method: 'turn/start',
      source: 'installed',
    });
    const replacement = await runtime.retryFirstTurnOnBundle(
      context,
      profile,
      undefined,
      'turn/start',
    );
    expect(replacement.identity.threadId).toBe('thread-2');
    expect(children[1].frames.map((frame) => frame['method'])).toContain(
      'thread/start',
    );
    expect(children[1].frames.map((frame) => frame['method'])).not.toContain(
      'thread/resume',
    );
  });

  it('attaches the child-budget observer without replacing the opened context', async () => {
    const markUnsupported = jest.fn();
    const readSetting = jest.fn((_key: string, fallback: number) => fallback);
    runtime = new CodexRuntime({
      ...options,
      selectionSnapshot: { ...options.selectionSnapshot, markUnsupported },
      childBudget: { readSetting },
    });
    const context = await runtime.open(profile);
    expect(readSetting).toHaveBeenCalledTimes(4);
    runtime.markUnsupported(context, 'turn/start');
    expect(markUnsupported).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'installed' }),
      'turn/start',
    );
    await context.close();
  });

  it('opens the context when the child-budget settings cannot be read', async () => {
    runtime = new CodexRuntime({
      ...options,
      childBudget: {
        readSetting: () => {
          throw new Error('no workspace');
        },
      },
    });
    await expect(runtime.open(profile)).resolves.toBeDefined();
    expect(options.logger.warn).toHaveBeenCalledWith(
      '[Codex budget] Child budget observer unavailable',
      { errorClass: 'Error' },
    );
  });

  it('records an unsupported installed turn for the context selection', async () => {
    const markUnsupported = jest.fn();
    options = {
      ...options,
      selectionSnapshot: {
        ...options.selectionSnapshot,
        markUnsupported,
      },
    };
    runtime = new CodexRuntime(options);
    const context = await runtime.open(profile);
    expect(runtime.markUnsupported(context, 'turn/start')).toBe(false);
    expect(markUnsupported).toHaveBeenCalledWith(
      expect.objectContaining({ source: 'installed', version: '0.165.0' }),
      'turn/start',
    );
  });

  it('resumes the saved thread on bundled retry when the context has turn history', async () => {
    const installed = {
      path: realpathSync(process.execPath),
      version: '0.166.0',
      source: 'installed' as const,
      reason: 'Using installed Codex.',
    };
    const bundled = {
      ...installed,
      source: 'bundled' as const,
      reason: 'Using bundled Codex.',
    };
    options = {
      ...options,
      spawner: {
        spawnProcess: jest.fn(() => {
          const child = new FakeChild('thread-1');
          children.push(child);
          return child;
        }),
      },
      selectionSnapshot: {
        selectForOpen: async () => ({
          selected: installed,
          bundledFallback: bundled,
        }),
        current: () => bundled,
        markUnsupported: jest.fn(),
        activateFallback: jest.fn(async () => bundled),
      },
    };
    runtime = new CodexRuntime(options);
    const resume: CodexThreadIdentity = {
      threadId: 'thread-1',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      workspaceId: profile.workspaceId,
      providerId: profile.providerId,
      profileFingerprint: profile.profileFingerprint,
    };
    const context = await runtime.open(profile, resume);
    children[0].failMethod = 'turn/start';
    children[0].failCode = -32601;
    await expect(context.startTurn({ text: 'go' })).rejects.toMatchObject({
      method: 'turn/start',
      source: 'installed',
    });
    const replacement = await runtime.retryFirstTurnOnBundle(
      context,
      profile,
      undefined,
      'turn/start',
    );
    expect(replacement.identity.threadId).toBe('thread-1');
    expect(children[1].frames.map((frame) => frame['method'])).toContain(
      'thread/resume',
    );
    expect(children[1].frames.map((frame) => frame['method'])).not.toContain(
      'thread/start',
    );
  });

  it('opens two lanes while their executable probes complete out of order', async () => {
    let firstStarted: (() => void) | undefined;
    let releaseFirst: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const selected = {
      path: realpathSync(process.execPath),
      version: '0.166.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.166.0.',
    };
    let probes = 0;
    options = {
      ...options,
      selectionSnapshot: {
        selectForOpen: async () => {
          if (++probes === 1) {
            firstStarted?.();
            await blocked;
          }
          return { selected: { ...selected } };
        },
        current: () => undefined,
        markUnsupported: jest.fn(),
        activateFallback: async () => {
          throw new Error('No fallback');
        },
      },
    };
    runtime = new CodexRuntime(options);
    const firstOpen = runtime.open({ ...laneProfile, contextId: 'lane-one' });
    await started;
    const second = await runtime.open({
      ...laneProfile,
      contextId: 'lane-two',
    });
    releaseFirst?.();
    const first = await firstOpen;
    expect(first.identity.contextId).toBe('lane-one');
    expect(second.identity.contextId).toBe('lane-two');
    expect(children).toHaveLength(2);
  });

  it('opens a lane while a concurrent history read resolves another executable probe', async () => {
    let laneProbeStarted: (() => void) | undefined;
    let releaseLaneProbe: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      laneProbeStarted = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      releaseLaneProbe = resolve;
    });
    const selected = {
      path: realpathSync(process.execPath),
      version: '0.166.0',
      source: 'installed' as const,
      reason: 'Using installed Codex 0.166.0.',
    };
    let probes = 0;
    options = {
      ...options,
      selectionSnapshot: {
        selectForOpen: async () => {
          if (++probes === 1) {
            laneProbeStarted?.();
            await blocked;
          }
          return { selected: { ...selected } };
        },
        current: () => undefined,
        markUnsupported: jest.fn(),
        activateFallback: async () => {
          throw new Error('No fallback');
        },
      },
      spawner: {
        spawnProcess: jest.fn(() => {
          const child = new FakeChild(
            children.length === 0 ? 'saved-thread' : 'lane-thread',
          );
          children.push(child);
          return child;
        }),
      },
    };
    runtime = new CodexRuntime(options);
    const laneOpen = runtime.open(laneProfile);
    await started;
    const historyIdentity: CodexThreadIdentity = {
      threadId: 'saved-thread',
      contextId: laneProfile.contextId,
      processGeneration: 1,
      normalizedHome: laneProfile.normalizedHome,
      providerId: laneProfile.providerId,
      workspaceId: laneProfile.workspaceId,
      profileFingerprint: laneProfile.profileFingerprint,
    };
    await expect(
      runtime.readHistory(laneProfile, historyIdentity),
    ).resolves.toMatchObject({ rootThreadId: 'saved-thread' });
    releaseLaneProbe?.();
    await expect(laneOpen).resolves.toMatchObject({
      identity: expect.objectContaining({ contextId: laneProfile.contextId }),
    });
    expect(children).toHaveLength(2);
  });

  it('reads saved history while the chat context is open without resuming or persisting', async () => {
    const context = await runtime.open(profile);
    const persisted = persist.mock.calls.length;
    const inactiveBefore = inactive.mock.calls.length;
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild(context.identity.threadId);
      children.push(child);
      return child;
    });
    const snapshot = await runtime.readHistory(profile, context.identity);
    expect(snapshot.rootThreadId).toBe(context.identity.threadId);
    expect(snapshot.threads).toHaveLength(1);
    expect(children[1].frames.map((frame) => frame['method'])).toContain(
      'thread/read',
    );
    expect(children[1].frames.map((frame) => frame['method'])).not.toContain(
      'thread/resume',
    );
    expect(children[1].frames.map((frame) => frame['method'])).not.toContain(
      'turn/start',
    );
    expect(persist).toHaveBeenCalledTimes(persisted);
    expect(inactive).toHaveBeenCalledTimes(inactiveBefore);
    await context.close();
  });

  it('refuses a history read under a different home before spawning', async () => {
    const context = await runtime.open(profile);
    const identity = context.identity;
    await context.close();
    await expect(
      runtime.readHistory({ ...profile, normalizedHome: '/other' }, identity),
    ).rejects.toMatchObject({ code: 'homeMismatch' });
    expect(children).toHaveLength(1);
  });

  it('closes an ephemeral history process after a successful read', async () => {
    const context = await runtime.open(profile);
    const identity = context.identity;
    await context.close();
    runtime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    const snapshot = await runtime.readHistory(profile, identity);
    expect(snapshot.rootThreadId).toBe(identity.threadId);
    expect(children[1].killed || children[1].exitCode !== null).toBe(true);
  });

  it('aborts and closes an in-flight history process when its signal fires', async () => {
    const identity: CodexThreadIdentity = {
      threadId: 'saved-thread',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      providerId: profile.providerId,
      workspaceId: profile.workspaceId,
      profileFingerprint: profile.profileFingerprint,
    };
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild(identity.threadId);
      child.holdMethod = 'thread/read';
      children.push(child);
      return child;
    });
    const controller = new AbortController();
    const pending = runtime.readHistory(profile, identity, controller.signal);
    await flush();
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(children[0].killed || children[0].exitCode !== null).toBe(true);
  });

  it('aborts in-flight history reads when the runtime closes', async () => {
    const identity: CodexThreadIdentity = {
      threadId: 'saved-thread',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      providerId: profile.providerId,
      workspaceId: profile.workspaceId,
      profileFingerprint: profile.profileFingerprint,
    };
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild(identity.threadId);
      child.holdMethod = 'thread/read';
      children.push(child);
      return child;
    });
    const pending = runtime.readHistory(profile, identity);
    const rejection = expect(pending).rejects.toBeDefined();
    await flush();
    await runtime.close();
    await rejection;
    expect(children[0].killed || children[0].exitCode !== null).toBe(true);
    await expect(runtime.readHistory(profile, identity)).rejects.toBeDefined();
    expect(children).toHaveLength(1);
  });

  it('rejects a history process whose verified Codex home differs', async () => {
    const identity: CodexThreadIdentity = {
      threadId: 'saved-thread',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      providerId: profile.providerId,
      workspaceId: profile.workspaceId,
      profileFingerprint: profile.profileFingerprint,
    };
    jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
      const child = new FakeChild(identity.threadId);
      child.reportedCodexHome = '/another-home';
      children.push(child);
      return child;
    });
    await expect(runtime.readHistory(profile, identity)).rejects.toMatchObject({
      code: 'homeMismatch',
    });
    expect(children[0].frames.map((frame) => frame['method'])).not.toContain(
      'thread/read',
    );
  });

  it('reports an unavailable binary as a typed process failure', async () => {
    const context = await runtime.open(profile);
    const identity = context.identity;
    await context.close();
    runtime = new CodexRuntime({
      ...options,
      selectionSnapshot: {
        ...options.selectionSnapshot,
        selectForOpen: async () => ({
          selected: {
            path: '/missing/codex',
            version: '0.165.0',
            source: 'installed',
            reason: 'unavailable',
          },
        }),
      },
    });
    await expect(runtime.readHistory(profile, identity)).rejects.toMatchObject({
      code: 'processFailure',
    });
  });

  it('keeps an unclassified read rejection distinct from missing thread', async () => {
    const context = await runtime.open(profile);
    runtime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(context.identity.threadId);
          child.failMethod = 'thread/read';
          children.push(child);
          return child;
        },
      },
    });
    await expect(
      runtime.readHistory(profile, context.identity),
    ).rejects.toMatchObject({ code: 'requestRejected' });
    await context.close();
  });

  it('classifies only an explicit thread-not-found response', async () => {
    const context = await runtime.open(profile);
    runtime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(context.identity.threadId);
          child.failMethod = 'thread/read';
          child.failMessage = 'Thread not found';
          children.push(child);
          return child;
        },
      },
    });
    await expect(
      runtime.readHistory(profile, context.identity),
    ).rejects.toMatchObject({ code: 'threadNotFound' });
    await context.close();
  });

  describe('readHistoryTail', () => {
    const tailBound = { maxTurns: 200, maxTurnPages: 8, maxItemPages: 16 };
    const tailIdentity = (): CodexThreadIdentity => ({
      threadId: 'saved-thread',
      contextId: profile.contextId,
      processGeneration: 1,
      normalizedHome: profile.normalizedHome,
      providerId: profile.providerId,
      workspaceId: profile.workspaceId,
      profileFingerprint: profile.profileFingerprint,
    });
    const spawnTailChild = (
      configure: (child: FakeChild) => void = () => undefined,
    ) => {
      jest.mocked(options.spawner.spawnProcess).mockImplementation(() => {
        const child = new FakeChild('saved-thread');
        configure(child);
        children.push(child);
        return child;
      });
    };
    const closed = (child: FakeChild) =>
      child.killed || child.exitCode !== null;
    const methods = (child: FakeChild) =>
      child.frames.map((frame) => frame['method']);

    it('reads the root tail through read methods only and closes the process', async () => {
      spawnTailChild();
      const tail = await runtime.readHistoryTail(
        profile,
        tailIdentity(),
        tailBound,
      );
      expect(tail).toMatchObject({
        thread: { id: 'saved-thread', turns: [] },
        coversWholeHistory: true,
      });
      expect(methods(children[0])).toEqual(
        expect.arrayContaining(['thread/read', 'thread/turns/list']),
      );
      for (const method of [
        'thread/list',
        'thread/resume',
        'turn/start',
        'thread/compact',
      ])
        expect(methods(children[0])).not.toContain(method);
      const turnList = children[0].frames.find(
        (frame) => frame['method'] === 'thread/turns/list',
      );
      expect(turnList?.['params']).toMatchObject({
        sortDirection: 'desc',
        itemsView: 'full',
        limit: 25,
      });
      expect(closed(children[0])).toBe(true);
    });

    it('closes the process when a turn page is rejected', async () => {
      spawnTailChild((child) => {
        child.failMethod = 'thread/turns/list';
      });
      await expect(
        runtime.readHistoryTail(profile, tailIdentity(), tailBound),
      ).rejects.toMatchObject({ code: 'requestRejected' });
      expect(closed(children[0])).toBe(true);
    });

    it('closes the process when nothing fits inside the bound', async () => {
      spawnTailChild();
      await expect(
        runtime.readHistoryTail(profile, tailIdentity(), {
          ...tailBound,
          maxTurnPages: 0,
        }),
      ).rejects.toMatchObject({ code: 'pageLimitExceeded' });
      expect(closed(children[0])).toBe(true);
    });

    it('aborts and closes an in-flight tail read when its signal fires', async () => {
      spawnTailChild((child) => {
        child.holdMethod = 'thread/turns/list';
      });
      const controller = new AbortController();
      const pending = runtime.readHistoryTail(
        profile,
        tailIdentity(),
        tailBound,
        controller.signal,
      );
      const rejection = expect(pending).rejects.toBeDefined();
      await flush();
      controller.abort();
      await rejection;
      expect(closed(children[0])).toBe(true);
    });

    it('refuses a tail read under a different home before spawning', async () => {
      spawnTailChild();
      await expect(
        runtime.readHistoryTail(
          { ...profile, normalizedHome: '/other' },
          tailIdentity(),
          tailBound,
        ),
      ).rejects.toMatchObject({ code: 'homeMismatch' });
      expect(children).toHaveLength(0);
    });

    it('aborts an in-flight tail read when the runtime closes', async () => {
      spawnTailChild((child) => {
        child.holdMethod = 'thread/read';
      });
      const pending = runtime.readHistoryTail(
        profile,
        tailIdentity(),
        tailBound,
      );
      const rejection = expect(pending).rejects.toBeDefined();
      await flush();
      await runtime.close();
      await rejection;
      expect(closed(children[0])).toBe(true);
    });
  });

  async function resumeWithProfile(
    permissionLevel: CodexPermissionLevel,
    initialPermissionLevel: CodexPermissionLevel = 'ask',
  ) {
    const context = await runtime.open(profileAtLevel(initialPermissionLevel));
    await context.updateNextTurn({ permissionLevel });
    const identity = context.identity;
    await context.close();
    runtime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    const resumed = await runtime.open(
      profileAtLevel(permissionLevel, identity.profileFingerprint),
      identity,
    );
    return { resumed, identity, child: children[1] };
  }

  it('binds model-less native usage to the accepted model after a mid-session switch', async () => {
    const context = await runtime.open(profile);
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    const nativeCounts = (inputTokens: number, outputTokens: number) => ({
      inputTokens,
      cachedInputTokens: 0,
      outputTokens,
      reasoningOutputTokens: 0,
      totalTokens: inputTokens + outputTokens,
    });
    await context.startTurn({ text: 'first' });
    children[0].notify('thread/tokenUsage/updated', {
      threadId: context.identity.threadId,
      turnId: 'turn-1',
      tokenUsage: { last: nativeCounts(8, 2), total: nativeCounts(8, 2) },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'usage',
      evidence: { modelId: 'model' },
    });
    children[0].complete();
    await iterator.next();
    await context.updateNextTurn({ model: 'gpt-4o' });
    await context.startTurn({ text: 'second' });
    children[0].notify('thread/tokenUsage/updated', {
      threadId: context.identity.threadId,
      turnId: 'turn-2',
      tokenUsage: { last: nativeCounts(8, 2), total: nativeCounts(16, 4) },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'usage',
      evidence: { modelId: 'gpt-4o' },
    });
    await iterator.return?.();
  });

  it('seeds model-less native usage from the validated thread/resume result', async () => {
    const { resumed, child } = await resumeWithProfile('ask');
    const events = resumed.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    await resumed.startTurn({ text: 'resumed' });
    child.notify('thread/tokenUsage/updated', {
      threadId: resumed.identity.threadId,
      turnId: 'turn-1',
      tokenUsage: {
        last: {
          inputTokens: 8,
          cachedInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
          totalTokens: 10,
        },
        total: {
          inputTokens: 8,
          cachedInputTokens: 0,
          outputTokens: 2,
          reasoningOutputTokens: 0,
          totalTokens: 10,
        },
      },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'usage',
      evidence: { modelId: 'model' },
    });
    await iterator.return?.();
  });

  it('preserves the exact open failure and reports its root cause once', async () => {
    const root = new CodexProtocolError('invalidResult', 'thread/start');
    const original = new CodexProcessFailureError(
      'Codex invalid protocol frame',
      'thread/start',
      { cause: root },
    );
    const request = jest
      .spyOn(CodexAppServerProcess.prototype, 'request')
      .mockRejectedValueOnce(original);
    try {
      await expect(runtime.open(profile)).rejects.toMatchObject({
        message: 'Codex context could not be opened',
        cause: original,
      });
      expect(options.logger.error).toHaveBeenCalledTimes(1);
      expect(options.logger.error).toHaveBeenCalledWith(
        'Codex context could not be opened',
        expect.objectContaining({
          errorClass: 'CodexProcessFailureError',
          errorMessage: 'Codex invalid protocol frame',
          failedMethod: 'thread/start',
          rootCauseClass: 'CodexProtocolError',
          rootCauseMessage: root.message,
        }),
      );
    } finally {
      request.mockRestore();
    }
  });

  it('does not log JSON parser excerpts from a protocol failure', async () => {
    const original = new CodexProcessFailureError(
      'Codex invalid protocol frame',
      'thread/start',
      {
        cause: new SyntaxError('Unexpected PRIVATE_FRAME_SENTINEL'),
      },
    );
    const request = jest
      .spyOn(CodexAppServerProcess.prototype, 'request')
      .mockRejectedValueOnce(original);
    try {
      await expect(runtime.open(profile)).rejects.toMatchObject({
        cause: original,
      });
      expect(options.logger.error).toHaveBeenCalledWith(
        'Codex context could not be opened',
        expect.objectContaining({
          rootCauseClass: 'SyntaxError',
          rootCauseMessage: 'Invalid JSON',
        }),
      );
      expect(
        JSON.stringify(jest.mocked(options.logger.error).mock.calls),
      ).not.toContain('PRIVATE_FRAME_SENTINEL');
    } finally {
      request.mockRestore();
    }
  });

  it('keeps the original persistence error instance as cause', async () => {
    const original = new Error('Storage unavailable');
    persist.mockRejectedValueOnce(original);
    const failure: unknown = await runtime
      .open(profile)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error('Expected open failure');
    expect(failure.cause).toBe(original);
    expect(failure.message).toBe('Codex context could not be opened');
    expect(options.logger.error).toHaveBeenCalledTimes(1);
  });

  it('rethrows the same home mismatch without wrapping', async () => {
    const original = new CodexHomeMismatchError();
    const start = jest
      .spyOn(CodexAppServerProcess.prototype, 'start')
      .mockRejectedValueOnce(original);
    try {
      await expect(runtime.open(profile)).rejects.toBe(original);
      expect(options.logger.error).toHaveBeenCalledTimes(1);
    } finally {
      start.mockRestore();
    }
  });

  it('logs a rejected thread/start with its code and no remote payload', async () => {
    const opening = runtime.open({
      ...profile,
      model: 'PRIVATE_REQUEST_SENTINEL',
    });
    const child = await waitForSpawnedChild();
    child.failMethod = 'thread/start';
    child.stderr.write('Authorization: Bearer secret-key\nstartup failed\n');
    const failure: unknown = await opening.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error)) throw new Error('Expected open failure');
    expect(failure.cause).toBeInstanceOf(CodexRequestRejectedError);
    expect(options.logger.error).toHaveBeenCalledTimes(1);
    expect(options.logger.error).toHaveBeenCalledWith(
      'Codex context could not be opened',
      expect.objectContaining({
        errorClass: 'CodexRequestRejectedError',
        failedMethod: 'thread/start',
        rpcCode: -1,
        stderrTail: expect.stringContaining('startup failed'),
      }),
    );
    for (const log of Object.values(options.logger)) {
      const calls = jest.mocked(log).mock.calls;
      expect(JSON.stringify(calls)).not.toMatch(
        /PRIVATE_REQUEST_SENTINEL|secret raw error|secret-key/,
      );
    }
  });

  it('lists models from its own process and maps the catalog fields', async () => {
    const context = await runtime.open(profile);
    await expect(context.listModels()).resolves.toEqual([
      {
        id: 'catalog-id',
        model: 'wire-model',
        displayName: 'Catalog model',
        description: 'Model description',
        isDefault: true,
        supportedEfforts: ['medium', 'high'],
        defaultEffort: 'medium',
      },
    ]);
    expect(children[0].frames).toContainEqual(
      expect.objectContaining({
        method: 'model/list',
        params: { limit: 100 },
      }),
    );
    expect(children[0].fixtureErrors).toEqual([]);
  });

  it('sends the model slug rather than the catalog key on thread and turn start', async () => {
    const catalog = await runtime.open(profile);
    const [selected] = await catalog.listModels();
    expect(selected.id).not.toBe(selected.model);
    const context = await runtime.open({
      ...profile,
      contextId: 'selected-model',
      model: selected.model,
    });
    await context.startTurn({ text: 'hi' });
    for (const method of ['thread/start', 'turn/start']) {
      expect(children[1].frames).toContainEqual(
        expect.objectContaining({
          method,
          params: expect.objectContaining({ model: 'wire-model' }),
        }),
      );
    }
  });

  it('fetches all model pages using opaque cursors including an empty cursor', async () => {
    const context = await runtime.open(profile);
    children[0].modelPages = [
      { data: [catalogModel], nextCursor: '' },
      {
        data: [{ ...catalogModel, id: 'second', isDefault: false }],
        nextCursor: null,
      },
    ];
    expect((await context.listModels()).map((model) => model.id)).toEqual([
      'catalog-id',
      'second',
    ]);
    expect(
      children[0].frames
        .filter((frame) => frame['method'] === 'model/list')
        .map((frame) => frame['params']),
    ).toEqual([{ limit: 100 }, { limit: 100 }, { limit: 100, cursor: '' }]);
  });

  it('normalizes display metadata and preserves omitted effort fields', async () => {
    const context = await runtime.open(profile);
    children[0].modelPages = [
      { data: [{ id: 'future', model: 'future-model' }] },
    ];
    await expect(context.listModels()).resolves.toStrictEqual([
      {
        id: 'future',
        model: 'future-model',
        displayName: 'future-model',
        description: undefined,
        isDefault: false,
      },
    ]);
  });

  // TASK_2026_714 8j: codex-cli 0.155.1 additive protocol strips unknown keys;
  // invalid fixtures must violate required fields, types, or value constraints.
  it.each([
    { data: [{ ...catalogModel, isDefault: 'yes' }] },
    {
      data: [
        {
          ...catalogModel,
          supportedReasoningEfforts: [{ reasoningEffort: '', description: '' }],
        },
      ],
    },
    { unexpected: 'secret' },
    { data: [{ ...catalogModel, model: 123, unexpected: 'secret' }] },
  ])(
    'rejects invalid model responses without exposing payloads',
    async (response) => {
      const context = await runtime.open(profile);
      children[0].modelPages = [response];
      await expect(context.listModels()).rejects.toThrow(
        'Codex model listing failed',
      );
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].modelPages = [{ data: [catalogModel] }];
      await expect(context.listModels()).resolves.toMatchObject([
        { id: 'catalog-id', model: 'wire-model' },
      ]);
      await expect(
        context.startTurn({ text: 'still usable' }),
      ).resolves.toMatchObject({ turnId: 'turn-1' });
    },
  );

  it('bounds model pagination and rejects repeated cursors without partial results', async () => {
    const context = await runtime.open(profile);
    children[0].modelPages = [
      { data: [catalogModel], nextCursor: 'repeat' },
      { data: [catalogModel], nextCursor: 'repeat' },
    ];
    await expect(context.listModels()).rejects.toThrow(
      'Codex model listing failed',
    );
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'model/list'),
    ).toHaveLength(3);
    await expect(
      context.startTurn({ text: 'still usable' }),
    ).resolves.toMatchObject({ turnId: 'turn-1' });
  });

  it('stops after 100 model pages even when every cursor is distinct', async () => {
    const context = await runtime.open(profile);
    children[0].modelPages = Array.from({ length: 101 }, (_, page) => ({
      data: [],
      nextCursor: String(page),
    }));
    await expect(context.listModels()).rejects.toThrow(
      'Codex model listing failed',
    );
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'model/list'),
    ).toHaveLength(101);
    await expect(
      context.startTurn({ text: 'still usable' }),
    ).resolves.toMatchObject({ turnId: 'turn-1' });
  });

  it('starts the first turn after a billing timeout and ignores the late account reply', async () => {
    const context = await runtime.open(profile);
    const child = children[0];
    child.holdMethod = 'account/read';
    jest.useFakeTimers({
      doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'],
    });
    try {
      const billing = expect(context.readBillingMode?.()).rejects.toThrow(
        'timed out',
      );
      const requestId = child.frames.find(
        (frame) => frame['method'] === 'account/read',
      )?.['id'];
      expect(requestId).toEqual(expect.any(Number));
      await jest.advanceTimersByTimeAsync(10_000);
      await billing;

      await expect(context.startTurn({ text: 'first' })).resolves.toMatchObject(
        { turnId: 'turn-1' },
      );
      child.send({
        id: requestId,
        result: { account: { type: 'apiKey' }, requiresOpenaiAuth: true },
      });
      child.complete();
      await expect(context.startTurn({ text: 'next' })).resolves.toMatchObject({
        turnId: 'turn-2',
      });
      expect(child.stdin.writableEnded).toBe(false);
    } finally {
      jest.useRealTimers();
      await context.close();
    }
  });

  it('sanitizes model request rejections', async () => {
    const context = await runtime.open(profile);
    children[0].failMethod = 'model/list';
    await expect(context.listModels()).rejects.toThrow(
      'Codex model listing failed',
    );
    await expect(
      context.startTurn({ text: 'still usable' }),
    ).resolves.toMatchObject({ turnId: 'turn-1' });
  });

  it('rejects model listing on a closed context without sending a request', async () => {
    const context = await runtime.open(profile);
    const requestsBeforeClose = children[0].frames.filter(
      (frame) => frame['method'] === 'model/list',
    ).length;
    await context.close();
    await expect(context.listModels()).rejects.toThrow(
      'Codex context is not ready',
    );
    await expect(
      context.updateNextTurn({ permissionLevel: 'plan' }),
    ).rejects.toMatchObject({
      name: 'CodexContextStateError',
      state: 'closed',
    });
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'model/list'),
    ).toHaveLength(requestsBeforeClose);
  });

  it('distinguishes an opening context from a closed context by type and state', () => {
    expect(new CodexContextStateError('opening')).toMatchObject({
      name: 'CodexContextStateError',
      state: 'opening',
      message: 'Codex context is not ready',
    });
    expect(new CodexContextStateError('closed')).toMatchObject({
      name: 'CodexContextStateError',
      state: 'closed',
      message: 'Codex context is not ready',
    });
  });

  it('strictly validates model list request parameters', () => {
    const schema = codexRequestSchemas['model/list'].params;
    expect(
      schema.safeParse({ cursor: null, includeHidden: false, limit: 0 })
        .success,
    ).toBe(true);
    for (const params of [
      { limit: -1 },
      { limit: 1.5 },
      { limit: 4_294_967_296 },
      { cursor: 1 },
      { unknown: true },
    ]) {
      expect(schema.safeParse(params).success).toBe(false);
    }
  });

  it.each([undefined, '/wrong/home'])(
    'fails closed with a typed home mismatch for %s',
    async (verified) => {
      const getter = jest
        .spyOn(CodexAppServerProcess.prototype, 'verifiedCodexHome', 'get')
        .mockReturnValue(verified);
      try {
        await expect(runtime.open(profile)).rejects.toMatchObject({
          code: 'codexHomeMismatch',
        });
        expect(persist).not.toHaveBeenCalled();
        expect(children[0].stdin.writableEnded).toBe(true);
      } finally {
        getter.mockRestore();
      }
    },
  );

  it.each(['chat', 'lane'] as const)(
    'isolates same-home chat/%s processes, settings and turns',
    async (consumer) => {
      const first = await runtime.open(profile);
      const second = await runtime.open({
        ...(consumer === 'lane' ? laneProfile : profile),
        contextId: 'other',
        consumer,
      });
      await first.updateNextTurn({ model: 'other-model' });
      const [one, two] = await Promise.all([
        first.startTurn({ text: 'one' }),
        second.startTurn({ text: 'two' }),
      ]);
      expect(children).toHaveLength(2);
      expect(one.threadId).not.toBe(two.threadId);
      expect(
        children[0].frames.find((frame) => frame['method'] === 'turn/start')?.[
          'params'
        ],
      ).toMatchObject({
        model: 'other-model',
        input: [{ type: 'text', text: 'one' }],
      });
      expect(
        children[1].frames.find((frame) => frame['method'] === 'turn/start')?.[
          'params'
        ],
      ).toMatchObject({
        model: 'model',
        input: [{ type: 'text', text: 'two' }],
      });
    },
  );

  it('waits for identity commit before exposing a usable context', async () => {
    let commit: () => void = () => undefined;
    persist.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          commit = resolve;
        }),
    );
    const opening = runtime.open(profile);
    await flush();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(
      children[0].frames.some((frame) => frame['method'] === 'turn/start'),
    ).toBe(false);
    await expect(runtime.open(profile)).rejects.toThrow('already open');
    commit();
    const context = await opening;
    await context.startTurn({ text: 'go' });
    expect(context.identity).toEqual(persist.mock.calls[0][0]);
  });

  it('closes a persistence orphan and starts a fresh thread on a later open', async () => {
    persist.mockRejectedValueOnce(new Error('secret storage path'));
    await expect(runtime.open(profile)).rejects.toThrow('could not be opened');
    expect(children[0].stdin.writableEnded).toBe(true);
    expect(inactive).not.toHaveBeenCalled();
    const context = await runtime.open(profile);
    expect(context.identity.threadId).toBe('thread-2');
    expect(context.identity.processGeneration).toBe(2);
  });

  it('retains committed identity on crash and resumes only the exact identity', async () => {
    const context = await runtime.open(profile);
    const identity = context.identity;
    await context.close();
    expect(inactive).toHaveBeenCalledWith(identity);
    await expect(
      runtime.open({ ...profile, providerId: 'other' }, identity),
    ).rejects.toThrow(
      'different Codex provider or legacy login. Start a new thread',
    );
    const resumedRuntime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    const resumed = await resumedRuntime.open(profile, identity);
    expect(resumed.identity.processGeneration).toBe(2);
    expect(
      children[1].frames.find((frame) => frame['method'] === 'thread/resume')?.[
        'params'
      ],
    ).toMatchObject({ threadId: identity.threadId });
    await resumedRuntime.close();
  });

  it('resumes with a supplied Auto-edit profile and auto-accepts a plain file change', async () => {
    const { resumed, identity, child } = await resumeWithProfile('auto-edit');
    expect(persist).toHaveBeenCalledWith(identity);
    expect(resumed.turnPermissionLevel).toBe('auto-edit');
    await resumed.startTurn({ text: 'go' });
    expect(resumed.turnPermissionLevel).toBe('auto-edit');
    expect(
      child.frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: {
        type: 'workspaceWrite',
        networkAccess: false,
        writableRoots: ['/work'],
      },
    });
    child.fileApproval();
    await flush();
    await flush();
    expect(options.sink.request).not.toHaveBeenCalled();
    expect(
      child.frames.find((frame) => frame['id'] === 'file-approval'),
    ).toEqual({ id: 'file-approval', result: { decision: 'accept' } });
    expect(child.fixtureErrors).toEqual([]);
  });

  it('resumes with a supplied Ask profile and keeps a plain file change interactive', async () => {
    const { resumed, child } = await resumeWithProfile('ask', 'auto-edit');
    expect(resumed.turnPermissionLevel).toBe('ask');
    await resumed.startTurn({ text: 'go' });
    expect(resumed.turnPermissionLevel).toBe('ask');
    expect(
      child.frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: {
        type: 'workspaceWrite',
        networkAccess: false,
        writableRoots: ['/work'],
      },
    });
    child.fileApproval();
    await flush();
    await flush();
    expect(options.sink.request).toHaveBeenCalledTimes(1);
    expect(
      child.frames.find((frame) => frame['id'] === 'file-approval'),
    ).toEqual({ id: 'file-approval', result: { decision: 'decline' } });
    expect(child.fixtureErrors).toEqual([]);
  });

  it('resumes with a supplied Plan profile and declines a plain file change', async () => {
    const { resumed, child } = await resumeWithProfile('plan');
    expect(resumed.turnPermissionLevel).toBe('plan');
    await resumed.startTurn({ text: 'go' });
    expect(resumed.turnPermissionLevel).toBe('plan');
    expect(
      child.frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'readOnly', networkAccess: false },
    });
    child.fileApproval();
    await flush();
    await flush();
    expect(options.sink.request).not.toHaveBeenCalled();
    expect(
      child.frames.find((frame) => frame['id'] === 'file-approval'),
    ).toEqual({ id: 'file-approval', result: { decision: 'decline' } });
    expect(child.fixtureErrors).toEqual([]);
  });

  it.each(['ask', 'auto-edit'] as const)(
    'refuses an older %s profile before spawning with a logged stable code',
    async (permissionLevel) => {
      const identity: CodexThreadIdentity = {
        contextId: profile.contextId,
        threadId: 'stored-thread',
        processGeneration: 3,
        normalizedHome: profile.normalizedHome,
        providerId: profile.providerId,
        workspaceId: profile.workspaceId,
        profileFingerprint: 'pre-D14-fingerprint',
      };
      const failure = await runtime
        .open({ ...profile, permissionLevel }, identity)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CodexResumeProfileChangedError);
      expect(isCodexResumeProfileChangedError(failure)).toBe(true);
      expect(
        isCodexResumeProfileChangedError(
          new Error('wrapper', { cause: failure }),
        ),
      ).toBe(false);
      expect(failure).toMatchObject({
        name: 'CodexResumeProfileChangedError',
        code: CODEX_RESUME_PROFILE_CHANGED_CODE,
        message: CODEX_RESUME_PROFILE_CHANGED_MESSAGE,
      });
      expect(options.logger.error).toHaveBeenCalledTimes(1);
      expect(options.logger.error).toHaveBeenCalledWith(
        expect.stringContaining('Start a new chat'),
        { code: 'resume-profile-changed' },
      );
      expect(children).toHaveLength(0);
      expect(persist).not.toHaveBeenCalled();
      expect(inactive).not.toHaveBeenCalled();
    },
  );

  it('sends the exact Manual thread and turn policy frames', async () => {
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'hi' });
    const frames = children[0].frames;
    expect(frames.find((frame) => frame['method'] === 'thread/start')).toEqual({
      id: expect.any(Number),
      method: 'thread/start',
      params: {
        cwd: '/work',
        model: 'model',
        approvalPolicy: 'untrusted',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
      },
    });
    expect(frames.find((frame) => frame['method'] === 'turn/start')).toEqual({
      id: expect.any(Number),
      method: 'turn/start',
      params: {
        threadId: context.identity.threadId,
        input: [{ type: 'text', text: 'hi' }],
        model: 'model',
        effort: null,
        approvalPolicy: 'untrusted',
        approvalsReviewer: 'user',
        cwd: '/work',
        sandboxPolicy: {
          type: 'workspaceWrite',
          networkAccess: false,
          writableRoots: ['/work'],
        },
      },
    });
    expect(children[0].fixtureErrors).toEqual([]);
  });

  it('refuses an oversized output schema before writing and returns to idle on the same thread', async () => {
    const context = await runtime.open(profile);
    const child = children[0];
    const before = child.frames.length;
    const refused = context.startTurn({
      text: 'hi',
      attachments: [{ type: 'image', mediaType: 'image/png', data: 'AA==' }],
      outputSchema: {
        type: 'string',
        description: 'x'.repeat(CODEX_OUTBOUND_FRAME_BYTES),
      },
    });
    await expect(refused).rejects.toBeInstanceOf(CodexTurnTooLargeError);
    await expect(refused).rejects.toMatchObject({ reason: 'frame' });
    expect(child.frames.length).toBe(before);
    await expect(context.startTurn({ text: 'retry' })).resolves.toMatchObject({
      threadId: child.threadId,
      turnId: 'turn-1',
    });
    expect(child.frames.slice(before).map((frame) => frame['method'])).toEqual([
      'turn/start',
    ]);
    expect(children.length).toBe(1);
    child.complete();
  });

  it('refuses an oversized steer ID before writing and keeps the active turn steerable', async () => {
    const context = await runtime.open(profile);
    const active = await context.startTurn({ text: 'first' });
    const child = children[0];
    const before = child.frames.length;
    const refused = context.steer(
      {
        text: 'hi',
        clientUserMessageId: 'x'.repeat(CODEX_OUTBOUND_FRAME_BYTES),
      },
      active.turnId,
    );
    await expect(refused).rejects.toBeInstanceOf(CodexTurnTooLargeError);
    await expect(refused).rejects.toMatchObject({ reason: 'frame' });
    expect(child.frames.length).toBe(before);
    await expect(
      context.steer(
        { text: 'retry', clientUserMessageId: 'small' },
        active.turnId,
      ),
    ).resolves.toEqual(active);
    child.complete();
    await expect(context.startTurn({ text: 'next' })).resolves.toMatchObject({
      threadId: child.threadId,
      turnId: 'turn-2',
    });
    expect(child.frames.slice(before).map((frame) => frame['method'])).toEqual([
      'turn/steer',
      'turn/start',
    ]);
    expect(children.length).toBe(1);
    child.complete();
  });

  it('serializes admission, steers the expected in-flight turn, and starts a new turn when idle', async () => {
    const context = await runtime.open(profile);
    const [started, steered] = await Promise.all([
      context.startTurn({ text: 'first' }),
      context.steer({ text: 'follow-up', clientUserMessageId: 'follow-up-1' }),
    ]);
    expect(steered).toEqual(started);
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/steer')?.[
        'params'
      ],
    ).toEqual({
      threadId: 'thread-1',
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: 'follow-up' }],
      clientUserMessageId: 'follow-up-1',
    });
    await expect(context.startTurn({ text: 'overlap' })).rejects.toThrow(
      'already active',
    );
    children[0].complete();
    expect((await context.steer({ text: 'next' })).turnId).toBe('turn-2');
  });

  it('writes edit decline before the follow-up steer and never writes a modified command', async () => {
    const edited = {
      decision: 'decline' as const,
      editNotSupported: true as const,
      followUpMessage: 'Use a different approach',
    };
    runtime = new CodexRuntime({
      ...options,
      sink: { request: async () => edited },
    });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].approval();
    await flush();
    await flush();
    const frames = children[0].frames;
    const declined = frames.findIndex((frame) => frame['id'] === 'approval');
    const steered = frames.findIndex(
      (frame) => frame['method'] === 'turn/steer',
    );
    expect(declined).toBeGreaterThan(-1);
    expect(frames[declined]).toEqual({
      id: 'approval',
      result: { decision: 'decline' },
    });
    expect(steered).toBeGreaterThan(declined);
    expect(frames[steered]['params']).toMatchObject({
      expectedTurnId: 'turn-1',
      input: [{ type: 'text', text: edited.followUpMessage }],
    });
  });

  it.each([-1, -32601])(
    'reports a refused follow-up for steer code %i and keeps the turn alive',
    async (rpcCode) => {
      runtime = new CodexRuntime({
        ...options,
        sink: {
          request: async () => ({
            decision: 'decline',
            editNotSupported: true,
            followUpMessage: 'Try again',
          }),
        },
      });
      const context = await runtime.open(profile);
      await context.startTurn({ text: 'go' });
      const events = context.events(new AbortController().signal);
      const iterator = events[Symbol.asyncIterator]();
      children[0].failMethod = 'turn/steer';
      children[0].failCode = rpcCode;
      children[0].approval();
      await flush();
      await flush();
      expect((await iterator.next()).value).toMatchObject({
        type: 'error',
        turnId: 'turn-1',
        error: {
          code: 'codexFollowUpRejected',
          message: 'Codex rejected the follow-up instruction.',
          retryable: true,
        },
      });
      const frames = children[0].frames;
      expect(frames.filter((frame) => frame['id'] === 'approval')).toEqual([
        { id: 'approval', result: { decision: 'decline' } },
      ]);
      expect(
        frames.findIndex((frame) => frame['id'] === 'approval'),
      ).toBeLessThan(
        frames.findIndex((frame) => frame['method'] === 'turn/steer'),
      );
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].failMethod = undefined;
      await expect(context.steer({ text: 'retry' })).resolves.toMatchObject({
        turnId: 'turn-1',
      });
      children[0].complete();
      expect((await iterator.next()).value).toMatchObject({
        type: 'terminal',
        status: 'completed',
      });
      await context.close();
      expect((await iterator.next()).done).toBe(true);
    },
  );

  it('steers a typed deny reason after the unchanged decline', async () => {
    const reason = 'say "no"';
    const feedback =
      'The user denied this command request with the message: "say \\"no\\"". Respect this decision, do not retry the same call, and adjust your approach.';
    const reply = {
      decision: 'decline' as const,
      denialReason: reason,
    };
    runtime = new CodexRuntime({
      ...options,
      sink: { request: async () => reply },
    });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].approval();
    await flush();
    await flush();
    const frames = children[0].frames;
    const declined = frames.findIndex((frame) => frame['id'] === 'approval');
    const steered = frames.findIndex(
      (frame) => frame['method'] === 'turn/steer',
    );
    expect(frames[declined]).toEqual({
      id: 'approval',
      result: { decision: 'decline' },
    });
    expect(steered).toBeGreaterThan(declined);
    expect(frames[steered]).toEqual({
      id: expect.any(Number),
      method: 'turn/steer',
      params: {
        threadId: 'thread-1',
        expectedTurnId: 'turn-1',
        input: [{ type: 'text', text: feedback }],
      },
    });
    expect(
      JSON.stringify(jest.mocked(options.logger.warn).mock.calls),
    ).not.toContain(reason);
  });

  it('asks async chat questions through the shared port and steers one answer on the live turn', async () => {
    const ask = jest.fn(async () => ({ 'question:0': { answers: ['A'] } }));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?', options: ['A', 'B'] }],
      },
    });
    await flush();
    await flush();
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'userInput',
        requestId: 'question',
        details: {
          questions: [
            {
              id: 'question:0',
              header: '',
              question: 'Which?',
              options: [
                { label: 'A', description: '' },
                { label: 'B', description: '' },
              ],
            },
          ],
        },
      }),
      expect.any(AbortSignal),
    );
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toHaveLength(1);
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/steer')?.[
        'params'
      ],
    ).toMatchObject({
      expectedTurnId: 'turn-1',
      input: [
        {
          type: 'text',
          text: 'User has answered your questions: "Which?"="A". You can now continue with the user\'s answers in mind.',
        },
      ],
    });
  });

  it('presents a question as text when no card port is registered', async () => {
    runtime = new CodexRuntime(options);
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'userInputAsync',
      presentation: 'text',
      text: 'Choose one',
    });
    expect(options.logger.warn).toHaveBeenCalledWith(
      'Codex async question used text presentation or was already presented.',
      { code: 'codex-user-input-text-fallback', cause: 'card-unavailable' },
    );
  });

  it('opens one card and steers once for a repeated async completion', async () => {
    const ask = jest.fn(async () => ({ 'question:0': { answers: ['A'] } }));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    const completion = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    };
    children[0].notify('item/completed', completion);
    children[0].notify('item/completed', completion);
    await flush();
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toHaveLength(1);
  });

  it('keeps visible deltas as text when completion first reveals async delivery', async () => {
    const ask = jest.fn(async () => ({}));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    children[0].notify('item/started', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      startedAtMs: 1,
      item: { type: 'agentMessage', id: 'question', text: '' },
    });
    children[0].notify('item/agentMessage/delta', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'question',
      delta: 'Choose',
    });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'textDelta',
      delta: 'Choose',
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'userInputAsync',
      presentation: 'text',
      text: 'Choose one',
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('quotes each answered question in a single same-turn steer', async () => {
    const ask = jest.fn(async () => ({
      'question:0': { answers: ['Line 1\nLine 2'] },
      'question:1': { answers: ['Yes'] },
    }));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Two questions',
        delivery: 'async',
        questions: [{ title: 'Say "yes"?' }, { title: 'Continue?' }],
      },
    });
    await flush();
    await flush();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toHaveLength(1);
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/steer')?.[
        'params'
      ],
    ).toMatchObject({
      input: [
        {
          type: 'text',
          text: 'User has answered your questions: "Say \\"yes\\"?"="Line 1\\nLine 2", "Continue?"="Yes". You can now continue with the user\'s answers in mind.',
        },
      ],
    });
  });

  it('logs a dismissed or empty async answer without steering', async () => {
    const ask = jest.fn(async () => ({}));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    expect(options.logger.warn).toHaveBeenCalledWith(
      'Codex user answer was not delivered.',
      { code: 'codex-user-input-undelivered', cause: 'dismissed' },
    );
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toHaveLength(0);
  });

  it.each(['refused', 'unsupported', 'different-turn'] as const)(
    'emits one error when an answered async question steer is %s on a live turn',
    async (outcome) => {
      const ask = jest.fn(async () => ({ 'question:0': { answers: ['Yes'] } }));
      runtime = new CodexRuntime({ ...options, requestUserInput: ask });
      const context = await runtime.open(profile);
      await context.startTurn({ text: 'go' });
      const events = context.events(new AbortController().signal);
      if (outcome === 'refused' || outcome === 'unsupported') {
        children[0].failMethod = 'turn/steer';
        if (outcome === 'unsupported') children[0].failCode = -32601;
      } else children[0].steerResultTurnId = 'turn-other';
      children[0].notify('item/completed', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        completedAtMs: 2,
        item: {
          type: 'agentMessage',
          id: 'question',
          text: 'Choose one',
          delivery: 'async',
          questions: [{ title: 'Which?' }],
        },
      });
      await flush();
      await flush();
      expect(options.logger.warn).toHaveBeenCalledWith(
        'Codex user answer was not delivered.',
        {
          code: 'codex-user-input-undelivered',
          cause: outcome === 'different-turn' ? 'failed' : 'refused',
        },
      );
      children[0].complete();
      await context.close();
      const received = [];
      for await (const event of events) received.push(event);
      expect(received.filter((event) => event.type === 'error')).toEqual([
        expect.objectContaining({
          contextId: profile.contextId,
          threadId: 'thread-1',
          turnId: 'turn-1',
          sequence: expect.any(Number),
          error: {
            code: 'codexFollowUpRejected',
            message: 'Codex rejected the follow-up instruction.',
            retryable: true,
          },
        }),
      ]);
    },
  );

  it('does not emit a follow-up error when the answer steer is refused after terminal', async () => {
    const ask = jest.fn(async () => ({ 'question:0': { answers: ['Yes'] } }));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    const events = context.events(new AbortController().signal);
    children[0].holdMethod = 'turn/steer';
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    await flush();
    const steer = children[0].frames.find(
      (frame) => frame['method'] === 'turn/steer',
    );
    expect(steer).toBeDefined();
    children[0].complete();
    await flush();
    children[0].send({
      id: steer?.['id'],
      error: { code: -1, message: 'refused' },
    });
    await flush();
    expect(options.logger.warn).toHaveBeenCalledWith(
      'Codex user answer was not delivered.',
      { code: 'codex-user-input-undelivered', cause: 'refused' },
    );
    await context.close();
    const received = [];
    for await (const event of events) received.push(event);
    expect(received.filter((event) => event.type === 'error')).toHaveLength(0);
  });

  it('keeps an async card pending across turn completion and starts a follow-up turn when answered', async () => {
    let answer: (value: { 'question:0': { answers: string[] } }) => void = () =>
      undefined;
    const ask = jest.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<{ 'question:0': { answers: string[] } }>((resolve) => {
          answer = resolve;
          expect(signal.aborted).toBe(false);
        }),
    );
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    const signal = ask.mock.calls[0][1];
    children[0].complete();
    await flush();
    expect(signal.aborted).toBe(false);
    answer({ 'question:0': { answers: ['Option A'] } });
    await flush();
    await flush();
    const startedTurns = children[0].frames.filter(
      (frame) => frame['method'] === 'turn/start',
    );
    expect(startedTurns).toHaveLength(2);
    expect(startedTurns[1]?.['params']).toMatchObject({
      threadId: 'thread-1',
      input: [
        {
          type: 'text',
          text: 'User has answered your questions: "Which?"="Option A". You can now continue with the user\'s answers in mind.',
        },
      ],
    });
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toHaveLength(0);
  });

  it('aborts a pending async card on context close and never delivers a late answer', async () => {
    let answer: (value: { 'question:0': { answers: string[] } }) => void = () =>
      undefined;
    const ask = jest.fn(
      (_request: unknown, signal: AbortSignal) =>
        new Promise<{ 'question:0': { answers: string[] } }>((resolve) => {
          answer = resolve;
          expect(signal.aborted).toBe(false);
        }),
    );
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    const signal = ask.mock.calls[0][1];
    children[0].complete();
    await flush();
    expect(signal.aborted).toBe(false);
    await context.close();
    expect(signal.aborted).toBe(true);
    answer({ 'question:0': { answers: ['private answer'] } });
    await flush();
    expect(
      children[0].frames.filter(
        (frame) =>
          frame['method'] === 'turn/steer' || frame['method'] === 'turn/start',
      ),
    ).toHaveLength(1);
    expect(options.logger.warn).toHaveBeenCalledWith(
      'Codex user answer was not delivered.',
      { code: 'codex-user-input-undelivered', cause: 'turn-ended' },
    );
    expect(
      JSON.stringify(jest.mocked(options.logger.warn).mock.calls),
    ).not.toContain('private answer');
  });

  it('aborts a synchronous requestUserInput server request when the turn completes', async () => {
    let syncSignal: AbortSignal | undefined;
    const ask = jest.fn((_request: unknown, signal: AbortSignal) => {
      syncSignal = signal;
      return new Promise<Record<string, { answers: string[] }>>(
        () => undefined,
      );
    });
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].send({
      id: 'sync-question',
      method: 'item/tool/requestUserInput',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'item-sync',
        isBlocking: true,
        questions: [{ id: 'q', header: 'Question', question: 'Which?' }],
      },
    });
    await flush();
    expect(syncSignal?.aborted).toBe(false);
    children[0].complete();
    await flush();
    expect(syncSignal?.aborted).toBe(true);
  });

  it('cancels a superseded async card when a second user turn starts before an answer', async () => {
    let questionSignal: AbortSignal | undefined;
    const ask = jest.fn((_request: unknown, signal: AbortSignal) => {
      questionSignal = signal;
      return new Promise<Record<string, { answers: string[] }>>(
        () => undefined,
      );
    });
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'first' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    children[0].complete();
    await flush();
    expect(questionSignal?.aborted).toBe(false);
    await context.startTurn({ text: 'second message' });
    expect(questionSignal?.aborted).toBe(true);
  });

  it('aborts a pending async card on interrupt', async () => {
    let questionSignal: AbortSignal | undefined;
    const ask = jest.fn((_request: unknown, signal: AbortSignal) => {
      questionSignal = signal;
      return new Promise<Record<string, { answers: string[] }>>(
        () => undefined,
      );
    });
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    await flush();
    expect(questionSignal?.aborted).toBe(false);
    await context.interrupt('turn-1');
    expect(questionSignal?.aborted).toBe(true);
  });

  it('asks async gateway questions through the shared card like chat', async () => {
    const ask = jest.fn(async () => ({ 'question:0': { answers: ['A'] } }));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open({ ...profile, consumer: 'gateway' });
    await context.startTurn({ text: 'go' });
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?', options: ['A', 'B'] }],
      },
    });
    expect((await iterator.next()).value).toMatchObject({
      type: 'userInputAsync',
      presentation: 'card',
      text: 'Choose one',
    });
    expect(ask).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'userInput',
        requestId: 'question',
      }),
      expect.any(AbortSignal),
    );
  });

  it('does not show async cards to lane consumers', async () => {
    const ask = jest.fn(async () => ({}));
    runtime = new CodexRuntime({ ...options, requestUserInput: ask });
    const context = await runtime.open(laneProfile);
    await context.startTurn({ text: 'go' });
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'turn-1',
      completedAtMs: 2,
      item: {
        type: 'agentMessage',
        id: 'question',
        text: 'Choose one',
        delivery: 'async',
        questions: [{ title: 'Which?' }],
      },
    });
    const received = (await iterator.next()).value;
    expect(received).toMatchObject({
      type: 'userInputAsync',
      text: 'Choose one',
    });
    expect(received).not.toMatchObject({ presentation: 'card' });
    expect(ask).not.toHaveBeenCalled();
  });

  it.each([
    ['accept', 'accept'],
    ['cancel', 'cancel'],
    ['a blank deny reason', 'decline'],
  ] as const)('sends no steer frame for %s', async (_label, decision) => {
    const reply = decision === 'decline' ? blankDenial() : decision;
    runtime = new CodexRuntime({
      ...options,
      sink: { request: async () => reply },
    });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].approval();
    await flush();
    await flush();
    expect(
      children[0].frames.filter((frame) => frame['id'] === 'approval'),
    ).toEqual([{ id: 'approval', result: { decision } }]);
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toEqual([]);
  });

  it.each([-1, -32601])(
    'keeps the decline for denial steer code %i and logs a refused warning',
    async (rpcCode) => {
      const reason = 'too risky';
      const reply = {
        decision: 'decline' as const,
        denialReason: reason,
      };
      runtime = new CodexRuntime({
        ...options,
        sink: { request: async () => reply },
      });
      const context = await runtime.open(profile);
      await context.startTurn({ text: 'go' });
      const events = context.events(new AbortController().signal);
      children[0].failMethod = 'turn/steer';
      children[0].failCode = rpcCode;
      children[0].approval();
      await flush();
      await flush();
      expect(
        children[0].frames.filter((frame) => frame['id'] === 'approval'),
      ).toEqual([{ id: 'approval', result: { decision: 'decline' } }]);
      expect(
        children[0].frames.findIndex((frame) => frame['id'] === 'approval'),
      ).toBeLessThan(
        children[0].frames.findIndex(
          (frame) => frame['method'] === 'turn/steer',
        ),
      );
      expect(options.logger.warn).toHaveBeenCalledWith(
        'Codex denial feedback was not delivered.',
        { code: 'codex-denial-feedback-undelivered', cause: 'refused' },
      );
      expect(
        JSON.stringify(jest.mocked(options.logger.warn).mock.calls),
      ).not.toContain(reason);
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].failMethod = undefined;
      await expect(context.steer({ text: 'retry' })).resolves.toMatchObject({
        turnId: 'turn-1',
      });
      children[0].complete();
      await context.close();
      const received = [];
      for await (const event of events) received.push(event);
      expect(received.filter((event) => event.type === 'error')).toHaveLength(
        0,
      );
    },
  );

  it('logs a coded warning and does not steer when the turn already ended', async () => {
    const reason = 'too late';
    const reply = {
      decision: 'decline' as const,
      denialReason: reason,
    };
    runtime = new CodexRuntime({
      ...options,
      sink: { request: async () => reply },
    });
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    children[0].approval();
    await flush();
    children[0].complete();
    await flush();
    expect(
      children[0].frames.filter((frame) => frame['id'] === 'approval'),
    ).toEqual([{ id: 'approval', result: { decision: 'decline' } }]);
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/steer'),
    ).toEqual([]);
    expect(options.logger.warn).toHaveBeenCalledWith(
      'Codex denial feedback was not delivered.',
      { code: 'codex-denial-feedback-undelivered', cause: 'turn-ended' },
    );
    expect(
      JSON.stringify(jest.mocked(options.logger.warn).mock.calls),
    ).not.toContain(reason);
    await context.close();
  });

  it('blocks new turns until an interrupted turn is terminal, then approvals still work', async () => {
    const context = await runtime.open(profile);
    const receipt = await context.startTurn({ text: 'go' });
    expect(await context.interrupt('wrong')).toBe(false);
    expect(await context.interrupt(receipt.turnId)).toBe(true);
    await expect(context.startTurn({ text: 'too soon' })).rejects.toThrow(
      'already active',
    );
    await expect(context.steer({ text: 'too soon' })).rejects.toThrow(
      'cannot be steered',
    );
    children[0].complete('interrupted');
    await context.startTurn({ text: 'again' });
    children[0].approval();
    await flush();
    expect(options.sink.request).toHaveBeenCalledTimes(1);
  });

  it.each([
    'turn/start',
    'turn/steer',
    'turn/interrupt',
    'thread/compact/start',
  ])('keeps the context usable after rejection of %s', async (method) => {
    const context = await runtime.open(profile);
    if (method === 'turn/steer' || method === 'turn/interrupt')
      await context.startTurn({ text: 'go' });
    children[0].failMethod = method;
    const rejected =
      method === 'turn/start'
        ? context.startTurn({ text: 'go' })
        : method === 'turn/steer'
          ? context.steer({ text: 'edit' })
          : method === 'turn/interrupt'
            ? context.interrupt('turn-1')
            : context.compact();
    await expect(rejected).rejects.toMatchObject({
      code: 'codexRequestRejected',
      retryable: true,
    });
    expect(children[0].stdin.writableEnded).toBe(false);
    children[0].failMethod = undefined;
    if (method === 'turn/steer' || method === 'turn/interrupt')
      children[0].complete();
    await expect(context.startTurn({ text: 'again' })).resolves.toBeDefined();
  });
  it.each(['turn/steer', 'turn/interrupt', 'thread/compact/start'] as const)(
    'keeps basic turns available when optional %s is unsupported',
    async (method) => {
      const context = await runtime.open(profile);
      if (method !== 'thread/compact/start')
        await context.startTurn({ text: 'go' });
      children[0].failMethod = method;
      children[0].failCode = -32601;
      if (method === 'turn/steer')
        await expect(context.steer({ text: 'edit' })).rejects.toMatchObject({
          method,
          code: 'codexUnsupportedMethod',
        });
      else if (method === 'turn/interrupt')
        await expect(context.interrupt('turn-1')).resolves.toBe(false);
      else
        await expect(context.compact()).rejects.toMatchObject({
          method,
          code: 'codexUnsupportedMethod',
        });
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].failMethod = undefined;
      if (method !== 'thread/compact/start') children[0].complete();
      await expect(context.startTurn({ text: 'again' })).resolves.toBeDefined();
    },
  );
  it('cancels approvals arriving while interrupting', async () => {
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    await context.interrupt('turn-1');
    children[0].approval();
    await flush();
    expect(children[0].frames.at(-1)).toEqual({
      id: 'approval',
      result: { decision: 'cancel' },
    });
    expect(options.sink.request).not.toHaveBeenCalled();
    expect(children[0].stdin.writableEnded).toBe(false);
  });
  it('buffers events and terminal before the first next call', async () => {
    const context = await runtime.open(profile);
    const events = context.events(new AbortController().signal);
    await context.startTurn({ text: 'go' });
    children[0].complete();
    await context.close();
    const received = [];
    for await (const event of events) received.push(event);
    expect(received.filter((event) => event.type === 'terminal')).toHaveLength(
      1,
    );
  });
  it('closes only the overflowing subscriber', async () => {
    const context = await runtime.open(profile);
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    await context.startTurn({ text: 'go' });
    for (let i = 0; i < 1030; i++)
      children[0].notify('item/agentMessage/delta', {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'message',
        delta: 'x',
      });
    expect((await iterator.next()).value).toMatchObject({
      type: 'error',
      error: { code: 'codexSubscriberOverflow' },
    });
    expect((await iterator.next()).done).toBe(true);
    expect(children[0].stdin.writableEnded).toBe(false);
    children[0].complete();
    await expect(context.startTurn({ text: 'again' })).resolves.toBeDefined();
  });
  it.each(['interrupt', 'compact'] as const)(
    'bounds the %s completion wait',
    async (operation) => {
      const context = await runtime.open(profile);
      jest.useFakeTimers({
        doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'],
      });
      try {
        if (operation === 'interrupt') {
          await context.startTurn({ text: 'go' });
          await context.interrupt('turn-1');
        }
        const compacting =
          operation === 'compact'
            ? expect(context.compact()).rejects.toThrow('compaction failed')
            : Promise.resolve();
        await flush();
        await jest.advanceTimersByTimeAsync(120_000);
        await compacting;
        await expect(context.startTurn({ text: 'later' })).rejects.toThrow(
          'not ready',
        );
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('emits one sanitized terminal failure on crash and ignores late approvals', async () => {
    let answer: (decision: 'accept') => void = () => undefined;
    runtime = new CodexRuntime({
      ...options,
      sink: {
        request: () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      },
    });
    const context = await runtime.open(profile);
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    const event = iterator.next();
    await context.startTurn({ text: 'go' });
    children[0].approval();
    await flush();
    children[0].emit('exit', 1, null);
    answer('accept');
    expect((await event).value).toMatchObject({
      type: 'terminal',
      status: 'failed',
      turnId: 'turn-1',
      error: { retryable: false },
    });
    expect((await iterator.next()).done).toBe(true);
    await context.close();
    expect(children[0].frames.some((frame) => frame['id'] === 'approval')).toBe(
      false,
    );
    expect(inactive).toHaveBeenCalledWith(context.identity);
  });

  it('does not resurrect a terminal-before-reply turn or emit a second terminal on exit', async () => {
    const context = await runtime.open(profile);
    const events = context.events(new AbortController().signal);
    const iterator = events[Symbol.asyncIterator]();
    const terminal = iterator.next();
    children[0].completeBeforeReply = true;
    await context.startTurn({ text: 'fast' });
    expect((await terminal).value).toMatchObject({
      type: 'terminal',
      status: 'completed',
    });
    await context.close();
    expect((await iterator.next()).done).toBe(true);
  });

  it('stages revisioned model/effort settings and validates permission levels', async () => {
    const context = await runtime.open({ ...profile, effort: 'high' });
    await context.startTurn({ text: 'go' });
    expect(
      await context.updateNextTurn({ model: 'next', effort: undefined }),
    ).toEqual({ timing: 'nextTurn', revision: 1 });
    expect((await context.steer({ text: 'current' })).revision).toBe(0);
    await expect(
      context.updateNextTurn({
        permissionLevel: 'invalid' as CodexPermissionLevel,
      }),
    ).rejects.toThrow('Invalid Codex turn settings');
    await expect(context.updateNextTurn({ model: '' })).rejects.toThrow(
      'Invalid',
    );
    children[0].complete();
    expect((await context.startTurn({ text: 'next' })).revision).toBe(1);
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/start')[1][
        'params'
      ],
    ).toMatchObject({ model: 'next', effort: null });
  });

  it.each(['ask', 'plan', 'auto-edit', 'yolo'] as const)(
    'sends the %s policy after changing the next turn level',
    async (level) => {
      const initialLevel: CodexPermissionLevel =
        level === 'ask' ? 'plan' : 'ask';
      const initialPolicy = resolveCodexLevelPolicy(
        'chat',
        initialLevel,
        '/work',
        'workspace-write-no-network',
      );
      const initialProfile: CodexExecutionProfile = {
        ...profile,
        permissionLevel: initialLevel,
        ...initialPolicy,
        profileFingerprint: codexProfileFingerprint({
          permissionLevel: initialLevel,
          codexSandboxMode: 'workspace-write-no-network',
          ...initialPolicy,
        }),
      };
      const context = await runtime.open(initialProfile);
      const original = context.identity;
      const nextPolicy = resolveCodexLevelPolicy(
        'chat',
        level,
        '/work',
        'workspace-write-no-network',
      );
      await expect(
        context.updateNextTurn({ permissionLevel: level }),
      ).resolves.toEqual({ timing: 'nextTurn', revision: 1 });
      expect(context.turnPermissionLevel).toBe(level);
      expect(context.identity).toEqual({
        ...original,
        profileFingerprint: codexProfileFingerprint({
          permissionLevel: level,
          codexSandboxMode: 'workspace-write-no-network',
          ...nextPolicy,
        }),
      });
      expect(persist).toHaveBeenLastCalledWith(context.identity);
      expect(persist).toHaveBeenCalledTimes(2);
      await context.startTurn({ text: 'next' });
      expect(
        children[0].frames.find((frame) => frame['method'] === 'turn/start')?.[
          'params'
        ],
      ).toMatchObject({
        approvalPolicy: nextPolicy.approvalPolicy,
        sandboxPolicy:
          level === 'plan'
            ? { type: 'readOnly', networkAccess: false }
            : {
                type: 'workspaceWrite',
                networkAccess: false,
                writableRoots: ['/work'],
              },
      });
    },
  );

  it('uses full access by default for writable turns and read only for plan', async () => {
    const planPolicy = resolveCodexLevelPolicy('chat', 'plan', '/work');
    const context = await runtime.open({
      ...profile,
      codexSandboxMode: undefined,
      permissionLevel: 'plan',
      ...planPolicy,
      profileFingerprint: codexProfileFingerprint({
        permissionLevel: 'plan',
        ...planPolicy,
      }),
    });

    for (const level of ['ask', 'auto-edit', 'yolo', 'plan'] as const) {
      await context.updateNextTurn({ permissionLevel: level });
      await context.startTurn({ text: level });
      const frame = children[0].frames
        .filter((entry) => entry['method'] === 'turn/start')
        .at(-1);
      expect(frame?.['params']).toMatchObject({
        sandboxPolicy:
          level === 'plan'
            ? { type: 'readOnly', networkAccess: false }
            : { type: 'dangerFullAccess' },
      });
      children[0].complete();
    }
  });

  it('holds the active turn level for the bridge and restores the original policy on rollback', async () => {
    runtime = new CodexRuntime({
      ...options,
      sink: { request: jest.fn(async () => 'accept' as const) },
    });
    const initialFingerprint = codexProfileFingerprint({
      permissionLevel: 'ask',
      codexSandboxMode: profile.codexSandboxMode,
      approvalPolicy: profile.approvalPolicy,
      sandboxPolicy: profile.sandboxPolicy,
    });
    const context = await runtime.open({
      ...profile,
      profileFingerprint: initialFingerprint,
    });
    const original = context.identity;
    await context.startTurn({ text: 'first' });
    await context.updateNextTurn({ permissionLevel: 'plan' });
    expect(context.turnPermissionLevel).toBe('ask');
    children[0].approval('before-next-turn');
    await flush();
    expect(
      children[0].frames.find((frame) => frame['id'] === 'before-next-turn'),
    ).toMatchObject({ result: { decision: 'accept' } });
    children[0].complete();
    expect(context.turnPermissionLevel).toBe('plan');
    await context.startTurn({ text: 'second' });
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/start')[1][
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'on-request',
      sandboxPolicy: { type: 'readOnly' },
    });
    children[0].approval('after-next-turn');
    await flush();
    expect(
      children[0].frames.find((frame) => frame['id'] === 'after-next-turn'),
    ).toMatchObject({ result: { decision: 'decline' } });
    await context.updateNextTurn({ permissionLevel: 'ask' });
    expect(context.turnPermissionLevel).toBe('plan');
    expect(context.identity).toEqual(original);
    children[0].complete();
    await context.startTurn({ text: 'third' });
    expect(
      children[0].frames.filter((frame) => frame['method'] === 'turn/start')[2][
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/work'] },
    });
  });

  it('keeps level, fingerprint, model and next frame unchanged when re-persist fails', async () => {
    const context = await runtime.open(profile);
    const original = context.identity;
    persist.mockRejectedValueOnce(new Error('store unavailable'));
    await expect(
      context.updateNextTurn({ permissionLevel: 'plan', model: 'changed' }),
    ).rejects.toThrow('store unavailable');
    expect(context.turnPermissionLevel).toBe('ask');
    expect(context.identity).toBe(original);
    await context.startTurn({ text: 'still ask' });
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      model: 'model',
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/work'] },
    });
  });

  it('rejects a pending level update on close and deactivates the last committed identity', async () => {
    const context = await runtime.open(profile);
    const original = context.identity;
    let finishPersist: () => void = () => undefined;
    persist.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishPersist = resolve;
        }),
    );
    const update = context.updateNextTurn({
      permissionLevel: 'plan',
      model: 'changed',
    });
    await flush();
    expect(persist).toHaveBeenCalledTimes(2);
    const pendingIdentity = persist.mock.calls[1][0];
    expect(pendingIdentity).not.toEqual(original);
    const closing = context.close();
    expect(inactive).not.toHaveBeenCalled();
    finishPersist();
    await expect(update).rejects.toThrow('Codex context closed');
    await closing;
    expect(context.turnPermissionLevel).toBe('ask');
    expect(context.identity).toBe(original);
    expect(context).toMatchObject({
      levelPolicy: {
        approvalPolicy: profile.approvalPolicy,
        sandboxPolicy: profile.sandboxPolicy,
      },
      settings: { model: profile.model, permissionLevel: 'ask' },
    });
    expect(inactive).toHaveBeenNthCalledWith(1, pendingIdentity);
    expect(inactive).toHaveBeenLastCalledWith(original);
  });

  it('uses the opening plan policy for an idle notification before the next ask turn', async () => {
    runtime = new CodexRuntime({
      ...options,
      sink: { request: jest.fn(async () => 'accept' as const) },
    });
    const planPolicy = resolveCodexLevelPolicy(
      'chat',
      'plan',
      '/work',
      'workspace-write-no-network',
    );
    const context = await runtime.open({
      ...profile,
      permissionLevel: 'plan',
      ...planPolicy,
      profileFingerprint: codexProfileFingerprint({
        permissionLevel: 'plan',
        codexSandboxMode: 'workspace-write-no-network',
        ...planPolicy,
      }),
    });
    await context.updateNextTurn({ permissionLevel: 'ask' });
    expect(context.turnPermissionLevel).toBe('ask');
    children[0].turnNumber = 1;
    children[0].notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-1'),
    });
    expect(context.turnPermissionLevel).toBe('plan');
    children[0].approval('plan-read', 'Get-Content /work/file');
    await flush();
    expect(
      children[0].frames.find((frame) => frame['id'] === 'plan-read'),
    ).toMatchObject({ result: { decision: 'decline' } });
    children[0].complete();
    expect(context.turnPermissionLevel).toBe('ask');
    await context.startTurn({ text: 'next' });
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/work'] },
    });
    expect(context.turnPermissionLevel).toBe('ask');
  });

  it('uses the last sent ask policy for an idle notification after staging plan', async () => {
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'first' });
    children[0].complete();
    await context.updateNextTurn({ permissionLevel: 'plan' });
    expect(context.turnPermissionLevel).toBe('plan');
    children[0].turnNumber = 2;
    children[0].notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-2'),
    });
    expect(context.turnPermissionLevel).toBe('ask');
  });

  it('snapshots the last sent level, not the opening level, for an idle notification after a level change', async () => {
    const planPolicy = resolveCodexLevelPolicy(
      'chat',
      'plan',
      '/work',
      'workspace-write-no-network',
    );
    const context = await runtime.open({
      ...profile,
      permissionLevel: 'plan',
      ...planPolicy,
      profileFingerprint: codexProfileFingerprint({
        permissionLevel: 'plan',
        codexSandboxMode: 'workspace-write-no-network',
        ...planPolicy,
      }),
    });
    await context.updateNextTurn({ permissionLevel: 'ask' });
    await context.startTurn({ text: 'first' });
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/start')?.[
        'params'
      ],
    ).toMatchObject({
      approvalPolicy: 'untrusted',
      sandboxPolicy: { type: 'workspaceWrite', writableRoots: ['/work'] },
    });
    children[0].complete();
    await context.updateNextTurn({ permissionLevel: 'plan' });
    expect(context.turnPermissionLevel).toBe('plan');
    children[0].turnNumber = 2;
    children[0].notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-2'),
    });
    expect(context.turnPermissionLevel).toBe('ask');
  });

  it('keeps the last sent level after a rejected turn/start', async () => {
    const context = await runtime.open(profile);
    await context.updateNextTurn({ permissionLevel: 'plan' });
    children[0].failMethod = 'turn/start';
    await expect(context.startTurn({ text: 'rejected' })).rejects.toMatchObject(
      {
        code: 'codexRequestRejected',
      },
    );
    expect(context.turnPermissionLevel).toBe('plan');
    children[0].turnNumber = 1;
    children[0].notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-1'),
    });
    expect(context.turnPermissionLevel).toBe('ask');
  });

  it('holds the level of a notification-started turn until it completes', async () => {
    runtime = new CodexRuntime({
      ...options,
      sink: { request: jest.fn(async () => 'accept' as const) },
    });
    const context = await runtime.open(profile);
    children[0].turnNumber = 1;
    children[0].notify('turn/started', {
      threadId: 'thread-1',
      turn: turn('turn-1'),
    });
    expect(context.turnPermissionLevel).toBe('ask');
    await context.updateNextTurn({ permissionLevel: 'plan' });
    expect(context.turnPermissionLevel).toBe('ask');
    children[0].approval('notification-turn');
    await flush();
    expect(
      children[0].frames.find((frame) => frame['id'] === 'notification-turn'),
    ).toMatchObject({ result: { decision: 'accept' } });
    children[0].complete();
    expect(context.turnPermissionLevel).toBe('plan');
    await context.startTurn({ text: 'next' });
    expect(context.turnPermissionLevel).toBe('plan');
    children[0].approval('next-turn');
    await flush();
    expect(
      children[0].frames.find((frame) => frame['id'] === 'next-turn'),
    ).toMatchObject({ result: { decision: 'decline' } });
  });

  it('coalesces compaction and reserves admission until its completion event', async () => {
    const context = await runtime.open(profile);
    const compacting = context.compact();
    expect(context.compact()).toBe(compacting);
    const next = context.startTurn({ text: 'after compaction' });
    await flush();
    expect(
      children[0].frames.filter(
        (frame) => frame['method'] === 'thread/compact/start',
      ),
    ).toHaveLength(1);
    expect(
      children[0].frames.some((frame) => frame['method'] === 'turn/start'),
    ).toBe(false);
    children[0].notify('item/completed', {
      threadId: 'thread-1',
      turnId: 'compact',
      item: { id: 'compact-item', type: 'contextCompaction' },
      completedAtMs: 1,
    });
    await compacting;
    await next;
  });

  it('keeps long active compaction alive and clears the watchdog on completion', async () => {
    const context = await runtime.open(profile);
    jest.useFakeTimers({
      doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'],
    });
    try {
      const compacting = context.compact();
      await flush();
      for (let step = 0; step < 4; step++) {
        await jest.advanceTimersByTimeAsync(25_000);
        children[0].notify('item/started', {
          threadId: 'thread-1',
          turnId: 'compact',
          item: { id: 'compact-item', type: 'contextCompaction' },
          startedAtMs: 1,
        });
      }
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].notify('item/completed', {
        threadId: 'thread-1',
        turnId: 'compact',
        item: { id: 'compact-item', type: 'contextCompaction' },
        completedAtMs: 1,
      });
      await compacting;
      await jest.advanceTimersByTimeAsync(30_000);
      await expect(context.startTurn({ text: 'after' })).resolves.toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('fails compaction after activity stops and ignores another thread activity', async () => {
    const context = await runtime.open(profile);
    jest.useFakeTimers({
      doNotFake: ['queueMicrotask', 'setImmediate', 'nextTick'],
    });
    try {
      const compacting = expect(context.compact()).rejects.toThrow(
        'compaction failed',
      );
      await flush();
      await jest.advanceTimersByTimeAsync(100_000);
      children[0].notify('item/started', {
        threadId: 'thread-1',
        turnId: 'compact',
        item: { id: 'compact-item', type: 'contextCompaction' },
        startedAtMs: 1,
      });
      await jest.advanceTimersByTimeAsync(100_000);
      expect(children[0].stdin.writableEnded).toBe(false);
      children[0].notify('item/started', {
        threadId: 'other-thread',
        turnId: 'compact',
        item: { id: 'compact-item', type: 'contextCompaction' },
        startedAtMs: 1,
      });
      await jest.advanceTimersByTimeAsync(20_000);
      await compacting;
      await expect(context.startTurn({ text: 'later' })).rejects.toThrow(
        'not ready',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('releases a compaction reservation on close', async () => {
    const context = await runtime.open(profile);
    const compacting = expect(context.compact()).rejects.toThrow(
      'compaction failed',
    );
    await flush();
    await context.close();
    await compacting;
  });

  it('aborts event waiting and translates input cancellation into interrupt', async () => {
    const context = await runtime.open(profile);
    const controller = new AbortController();
    const iterator = context.events(controller.signal)[Symbol.asyncIterator]();
    const waiting = iterator.next();
    controller.abort();
    expect((await waiting).done).toBe(true);
    const input = new AbortController();
    await context.startTurn({ text: 'go', signal: input.signal });
    input.abort();
    await flush();
    expect(
      children[0].frames.some((frame) => frame['method'] === 'turn/interrupt'),
    ).toBe(true);
  });

  it('fails malformed process traffic even while no request is pending', async () => {
    const context = await runtime.open(profile);
    await context.startTurn({ text: 'go' });
    // Unknown methods are ignored, but method/result routing conflicts stay fatal.
    children[0].send({ method: 'not-a-pinned-method', params: {}, result: {} });
    await flush();
    await expect(context.steer({ text: 'again' })).rejects.toThrow('not ready');
  });

  it('marks an identity inactive if the process exits during its persistence', async () => {
    let commit: () => void = () => undefined;
    persist.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          commit = resolve;
        }),
    );
    const opening = expect(runtime.open(profile)).rejects.toThrow(
      'could not be opened',
    );
    await flush();
    children[0].emit('exit', 1, null);
    commit();
    await opening;
    expect(inactive).toHaveBeenCalledWith(persist.mock.calls[0][0]);
  });

  it('refuses unsupported lane limits and suppressions before spawn', async () => {
    const cases: NonNullable<CodexExecutionProfile['lane']>[] = [
      { ...baseLane, maxTurns: 1 },
      { ...baseLane, maxBudgetUsd: 0.5 },
      { ...baseLane, suppressedTools: ['shell'] },
    ];
    for (const lane of cases) {
      await expect(runtime.open({ ...laneProfile, lane })).rejects.toThrow(
        'unsupported',
      );
    }
    expect(children).toHaveLength(0);
  });

  it('does not send lane fields on a chat profile', async () => {
    await expect(runtime.open({ ...profile, lane: baseLane })).rejects.toThrow(
      'lane consumer',
    );
    expect(children).toHaveLength(0);
  });

  it('sends exact lane start and resume frames with only nested lane config', async () => {
    const context = await runtime.open(laneProfile);
    expect(
      children[0].frames.find((frame) => frame['method'] === 'thread/start'),
    ).toMatchObject({
      method: 'thread/start',
      params: {
        cwd: '/work',
        model: 'model',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
        config: laneConfig,
      },
    });
    const startParams = children[0].frames.find(
      (frame) => frame['method'] === 'thread/start',
    )?.['params'];
    expect(startParams).toEqual({
      cwd: '/work',
      model: 'model',
      approvalPolicy: 'never',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
      config: laneConfig,
    });
    const identity = context.identity;
    await context.close();
    const resumedRuntime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    try {
      await resumedRuntime.open(laneProfile, identity);
      const resumeParams = children[1].frames.find(
        (frame) => frame['method'] === 'thread/resume',
      )?.['params'];
      expect(resumeParams).toEqual({
        cwd: '/work',
        model: 'model',
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandbox: 'workspace-write',
        config: laneConfig,
        threadId: identity.threadId,
      });
    } finally {
      await resumedRuntime.close();
    }
  });

  it.each(['missing', 'throws'] as const)(
    'preserves thread settings when resumed skill lookup %s',
    async (lookup) => {
      const original = await runtime.open(profile);
      const identity = original.identity;
      await original.close();
      const resumedRuntime = new CodexRuntime({
        ...options,
        spawner: {
          spawnProcess: () => {
            const child = new FakeChild(identity.threadId);
            if (lookup === 'throws') child.failMethod = 'skills/list';
            children.push(child);
            return child;
          },
        },
      });
      try {
        const context = await resumedRuntime.open(
          { ...profile, model: undefined, effort: undefined },
          identity,
          undefined,
          undefined,
          { preserveTurnSettings: true },
        );
        const skill = context.resolveSkillCommand?.('/missing');
        if (lookup === 'throws') {
          await expect(skill).rejects.toBeDefined();
        } else {
          await expect(skill).resolves.toBeUndefined();
        }
        const resumeParams = children[1].frames.find(
          (frame) => frame['method'] === 'thread/resume',
        )?.['params'];
        expect(resumeParams).toMatchObject({ threadId: identity.threadId });
        expect(resumeParams).not.toHaveProperty('model');
        expect(resumeParams).not.toHaveProperty('effort');
        await context.startTurn({ text: 'next message' });
        const turnParams = children[1].frames.find(
          (frame) => frame['method'] === 'turn/start',
        )?.['params'];
        expect(turnParams).toMatchObject({ threadId: identity.threadId });
        expect(turnParams).not.toHaveProperty('model');
        expect(turnParams).not.toHaveProperty('effort');
      } finally {
        await resumedRuntime.close();
      }
    },
  );

  it.each(['chat', 'gateway'] as const)(
    'keeps %s start and resume frames unchanged',
    async (consumer) => {
      const baseline: CodexExecutionProfile = {
        ...profile,
        consumer,
        mcpServers: [ptahServer],
      };
      const context = await runtime.open(baseline);
      const expected = {
        approvalPolicy: 'untrusted',
        approvalsReviewer: 'user',
        config: { 'mcp_servers.ptah': { url: ptahUrl, tool_timeout_sec: 960 } },
        cwd: '/work',
        model: 'model',
        sandbox: 'workspace-write',
      };
      const startFrame = children[0].frames.find(
        (frame) => frame['method'] === 'thread/start',
      );
      expect(JSON.stringify(startFrame)).toBe(
        JSON.stringify({ id: 2, method: 'thread/start', params: expected }),
      );
      const identity = context.identity;
      await context.close();
      const resumedRuntime = new CodexRuntime({
        ...options,
        spawner: {
          spawnProcess: () => {
            const child = new FakeChild(identity.threadId);
            children.push(child);
            return child;
          },
        },
      });
      try {
        await resumedRuntime.open(baseline, identity);
        const resumeFrame = children
          .at(-1)
          ?.frames.find((frame) => frame['method'] === 'thread/resume');
        expect(JSON.stringify(resumeFrame)).toBe(
          JSON.stringify({
            id: 2,
            method: 'thread/resume',
            params: {
              approvalPolicy: 'untrusted',
              approvalsReviewer: 'user',
              config: expected.config,
              cwd: '/work',
              model: 'model',
              sandbox: 'workspace-write',
              threadId: identity.threadId,
            },
          }),
        );
      } finally {
        await resumedRuntime.close();
      }
    },
  );

  it('exposes a safe pre-turn config rejection after the failed context closes', async () => {
    const opening = runtime.open(laneProfile);
    await waitForSpawnedChild();
    children[0].failMethod = 'thread/start';
    children[0].stderr.write(
      'Error loading config.toml: invalid transport\nAuthorization: Bearer secret-key\n',
    );
    const failure: unknown = await opening.catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CodexPreTurnConfigRejectedError);
    if (!(failure instanceof CodexPreTurnConfigRejectedError))
      throw new Error('Expected config rejection');
    expect(failure.code).toBe('codexPreTurnConfigRejected');
    expect(failure.retryEligible).toBe(true);
    expect(JSON.stringify(failure)).not.toContain('secret-key');
    expect(children[0].stdin.writableEnded).toBe(true);
    expect(persist).not.toHaveBeenCalled();
    children[0].failMethod = undefined;
    const retry = await runtime.open(laneProfile);
    expect(retry.identity.processGeneration).toBe(2);
  });

  it.each([
    [
      'named key',
      'Error loading config.toml: invalid transport in `mcp_servers.user-server`',
      'mcp_servers.user-server',
    ],
    [
      'unsafe key',
      'Error loading config.toml: invalid transport in `mcp_servers./secret`',
      undefined,
    ],
    ['no key', 'Error loading config.toml: invalid transport', undefined],
  ] as const)(
    'exposes %s safely on pre-turn config rejection',
    async (_case, diagnostic, expected) => {
      const opening = runtime.open(laneProfile);
      await waitForSpawnedChild();
      children[0].failMethod = 'thread/start';
      children[0].stderr.write(`${diagnostic}\n`);
      const failure: unknown = await opening.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CodexPreTurnConfigRejectedError);
      if (!(failure instanceof CodexPreTurnConfigRejectedError))
        throw new Error('Expected config rejection');
      expect(failure.rejectedKey).toBe(expected);
      expect(failure.message).not.toContain(diagnostic);
    },
  );

  it.each([
    ['invalid override', 'Invalid override (missing "="): agents.enabled'],
    ['unknown config key', 'Unknown config key: agents.unsupported'],
    ['unknown field', 'Unknown field: unsupported'],
    ['failed config parse', 'Failed to parse config.toml: invalid value'],
  ] as const)(
    'classifies an RPC rejection with %s before a turn',
    async (_form, diagnostic) => {
      const opening = runtime.open(laneProfile);
      await waitForSpawnedChild();
      children[0].failMethod = 'thread/start';
      children[0].stderr.write(`${diagnostic}\n`);
      const failure: unknown = await opening.catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(CodexPreTurnConfigRejectedError);
      if (!(failure instanceof CodexPreTurnConfigRejectedError))
        throw new Error('Expected config rejection');
      expect(failure.method).toBe('thread/start');
      expect(children[0].stdin.writableEnded).toBe(true);
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it('classifies a process failure with failed TOML deserialization before a turn', async () => {
    const opening = runtime.open(laneProfile);
    await waitForSpawnedChild();
    children[0].holdMethod = 'thread/start';
    await flush();
    children[0].stderr.write(
      'Failed to deserialize TOML config: invalid value\n',
    );
    children[0].exitCode = 1;
    children[0].stdout.end();
    children[0].stderr.end();
    children[0].emit('close', 1, null);
    const failure: unknown = await opening.catch((error: unknown) => error);
    expect(
      children[0].frames.some((frame) => frame['method'] === 'thread/start'),
    ).toBe(true);
    expect(failure).toBeInstanceOf(CodexPreTurnConfigRejectedError);
    if (!(failure instanceof CodexPreTurnConfigRejectedError))
      throw new Error('Expected config rejection');
    expect(failure.method).toBe('thread/start');
    expect(children[0].stdin.writableEnded).toBe(true);
    expect(persist).not.toHaveBeenCalled();
  });

  it('classifies a signal-only exit with a config diagnostic before a turn', async () => {
    const opening = runtime.open(laneProfile);
    await waitForSpawnedChild();
    children[0].holdMethod = 'thread/start';
    await flush();
    children[0].stderr.write('Error loading config.toml: invalid value\n');
    children[0].signalCode = 'SIGTERM';
    children[0].stdout.end();
    children[0].stderr.end();
    children[0].emit('close', null, 'SIGTERM');
    const failure: unknown = await opening.catch((error: unknown) => error);
    expect(children[0].exitCode).toBeNull();
    expect(failure).toBeInstanceOf(CodexPreTurnConfigRejectedError);
    if (!(failure instanceof CodexPreTurnConfigRejectedError))
      throw new Error('Expected config rejection');
    expect(failure.method).toBe('thread/start');
    expect(children[0].stdin.writableEnded).toBe(true);
  });

  it('does not classify a model rejection as a lane config rejection', async () => {
    const opening = runtime.open(laneProfile);
    await waitForSpawnedChild();
    children[0].failMethod = 'thread/start';
    children[0].failMessage = 'Model rejected: unavailable';
    children[0].stderr.write('Model rejected: unavailable\n');
    const failure: unknown = await opening.catch((error: unknown) => error);
    expect(failure).not.toBeInstanceOf(CodexPreTurnConfigRejectedError);
    expect(failure).toBeInstanceOf(Error);
    if (!(failure instanceof Error))
      throw new Error('Expected model rejection');
    expect(failure.cause).toBeInstanceOf(CodexRequestRejectedError);
  });

  it('does not expose config retry after a turn has started', async () => {
    const context = await runtime.open(laneProfile);
    await context.startTurn({ text: 'go' });
    children[0].complete();
    await flush();
    children[0].failMethod = 'turn/start';
    children[0].stderr.write('Error loading config.toml: secret-key\n');
    const failure: unknown = await context
      .startTurn({ text: 'again' })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CodexRequestRejectedError);
    expect(failure).not.toBeInstanceOf(CodexPreTurnConfigRejectedError);
  });

  it('sends profile MCP servers as native config overrides on thread/start', async () => {
    await runtime.open({ ...profile, mcpServers: [ptahServer] });
    const params = children[0].frames.find(
      (frame) => frame['method'] === 'thread/start',
    )?.['params'];
    expect(params).toEqual(
      expect.objectContaining({
        config: {
          'mcp_servers.ptah': { url: ptahUrl, tool_timeout_sec: 960 },
        },
      }),
    );
    expect(params).not.toHaveProperty('mcp_servers');
  });

  it('sends the same config overrides on thread/resume', async () => {
    const context = await runtime.open({
      ...profile,
      mcpServers: [ptahServer],
      systemPrompt: 'Base instructions',
      developerPrompt: 'Developer instructions',
    });
    const identity = context.identity;
    await context.close();
    const resumedRuntime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    await resumedRuntime.open(
      {
        ...profile,
        mcpServers: [ptahServer],
        systemPrompt: 'Base instructions',
        developerPrompt: 'Developer instructions',
      },
      identity,
    );
    const resumedParams = children[1].frames.find(
      (frame) => frame['method'] === 'thread/resume',
    )?.['params'];
    expect(resumedParams).toEqual(
      expect.objectContaining({
        threadId: identity.threadId,
        baseInstructions: 'Base instructions',
        developerInstructions: 'Developer instructions',
        config: {
          'mcp_servers.ptah': { url: ptahUrl, tool_timeout_sec: 960 },
        },
      }),
    );
    await resumedRuntime.close();
  });

  it('resumes with changed prompts and sends the current instructions', async () => {
    const context = await runtime.open({
      ...profile,
      systemPrompt: 'Original base',
      developerPrompt: 'Original developer',
      outputStyle: 'Original style',
    });
    const identity = context.identity;
    await context.close();
    const resumedRuntime = new CodexRuntime({
      ...options,
      spawner: {
        spawnProcess: () => {
          const child = new FakeChild(identity.threadId);
          children.push(child);
          return child;
        },
      },
    });
    const resumed = await resumedRuntime.open(
      {
        ...profile,
        systemPrompt: 'Current base',
        developerPrompt: 'Current developer',
        outputStyle: 'Current style',
      },
      identity,
    );
    expect(resumed.identity.threadId).toBe(identity.threadId);
    const resumedParams = children[1].frames.find(
      (frame) => frame['method'] === 'thread/resume',
    )?.['params'];
    expect(resumedParams).toEqual(
      expect.objectContaining({
        threadId: identity.threadId,
        baseInstructions: 'Current base',
        developerInstructions: 'Current developer\n\nCurrent style',
      }),
    );
    await resumedRuntime.close();
  });

  it('resolves MCP header secrets into the frame only', async () => {
    const headerProfile: CodexExecutionProfile = {
      ...profile,
      mcpServers: [
        {
          name: 'ptah',
          transport: 'http',
          url: ptahUrl,
          headerReferences: { Authorization: 'ref:auth' },
          toolTimeoutSec: 960,
        },
      ],
    };
    await runtime.open(
      headerProfile,
      undefined,
      new Map([['ref:auth', 'Bearer sk-SECRET-123']]),
    );
    const params = children[0].frames.find(
      (frame) => frame['method'] === 'thread/start',
    )?.['params'];
    expect(params).toEqual(
      expect.objectContaining({
        config: {
          'mcp_servers.ptah': {
            url: ptahUrl,
            http_headers: { Authorization: 'Bearer sk-SECRET-123' },
            tool_timeout_sec: 960,
          },
        },
      }),
    );
    for (const log of Object.values(options.logger))
      expect(JSON.stringify(jest.mocked(log).mock.calls)).not.toContain(
        'sk-SECRET-123',
      );
    expect(persist).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(persist.mock.calls)).not.toContain('sk-SECRET-123');
    expect(JSON.stringify(headerProfile)).not.toContain('sk-SECRET-123');
    expect(headerProfile.profileFingerprint).not.toContain('sk-SECRET-123');
  });

  it('refuses an unresolved MCP secret reference before spawning a child', async () => {
    const failure: unknown = await runtime
      .open(
        {
          ...profile,
          mcpServers: [
            {
              name: 'ptah',
              transport: 'http',
              url: ptahUrl,
              headerReferences: { Authorization: 'ref:auth' },
            },
          ],
        },
        undefined,
        new Map(),
      )
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CodexMcpConfigError);
    if (!(failure instanceof CodexMcpConfigError))
      throw new Error('Expected a CodexMcpConfigError');
    expect(failure.code).toBe('unresolved-reference');
    expect(failure.serverName).toBe('ptah');
    expect(failure.message).not.toContain('ref:auth');
    expect(options.spawner.spawnProcess).not.toHaveBeenCalled();
    expect(children).toHaveLength(0);
    expect(persist).not.toHaveBeenCalled();
    expect(options.logger.error).not.toHaveBeenCalled();
  });

  it('omits the config key when the profile has no MCP servers', async () => {
    await runtime.open(profile);
    const params = children[0].frames.find(
      (frame) => frame['method'] === 'thread/start',
    )?.['params'];
    expect(params).toMatchObject({ cwd: '/work', model: 'model' });
    expect(params).not.toHaveProperty('config');
  });

  it('uses valid pinned handshake fixtures', async () => {
    await runtime.open(profile).catch(() => undefined);
    expect(children[0].fixtureErrors).toEqual([]);
    expect(children[0].frames.map((frame) => frame['method'])).toContain(
      'thread/start',
    );
  });

  it('keeps an undefined model patch unchanged and applies initial profile input only once', async () => {
    const context = await runtime.open({
      ...profile,
      enhancedPrompt: 'Context',
      attachments: [{ type: 'file', path: '/work/file' }],
    });
    await context.updateNextTurn({ model: undefined });
    await context.startTurn({ text: 'go' });
    await context.steer({ text: 'follow-up' });
    const started = children[0].frames.find(
      (frame) => frame['method'] === 'turn/start',
    );
    expect(started?.['params']).toMatchObject({
      model: 'model',
      input: [
        { type: 'text', text: 'Context\n\ngo' },
        { type: 'mention', name: '/work/file', path: '/work/file' },
      ],
    });
    expect(
      children[0].frames.find((frame) => frame['method'] === 'turn/steer')?.[
        'params'
      ],
    ).toMatchObject({ input: [{ type: 'text', text: 'follow-up' }] });
  });
});
