import { mergeCodexApiProviderConfig } from './codex-mcp-config';
import {
  CodexProtocolError,
  codexRequestSchemas,
} from './codex-protocol-validator';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import type {
  ProcessSpawnRequest,
  ProcessQuery,
  SpawnedProcessHandle,
} from '@ptah-extension/platform-core';
import { killProcessTree } from '@ptah-extension/platform-core';
jest.mock('@ptah-extension/platform-core', () => ({
  ...jest.requireActual('@ptah-extension/platform-core'),
  killProcessTree: jest.fn(async () => undefined),
  queryWindowsProcesses: jest.fn(async () => []),
}));
import type {
  CodexExecutableSource,
  IProcessSpawner,
} from './codex-runtime-ports';
import type { CodexExecutionProfile } from './codex-runtime.types';
import { CodexTurnTooLargeError } from './codex-turn-too-large-error';
import {
  CODEX_INBOUND_FRAME_BYTES,
  CODEX_OUTBOUND_FRAME_BYTES,
  CodexAppServerProcess,
  CodexHomeMismatchError,
  CodexProcessFailureError,
  CodexUnsupportedMethodError,
} from './codex-app-server-process';

class FakeChild extends EventEmitter implements SpawnedProcessHandle {
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly frames: Record<string, unknown>[] = [];
  blockWrites = false;
  readonly stdin = new Writable({
    write: (chunk: Buffer, _encoding, done) => {
      const frame: Record<string, unknown> = JSON.parse(chunk.toString());
      this.frames.push(frame);
      if (!this.blockWrites) done();
    },
  });
  readonly whenSpawned = Promise.resolve(42);
  readonly pid = 42;
  killed = false;
  exitCode: number | null = null;
  readonly kill = jest.fn(() => {
    this.killed = true;
    return true;
  });
  send(value: unknown): void {
    this.stdout.emit('data', Buffer.from(JSON.stringify(value) + '\n'));
  }
  finish(): void {
    this.exitCode = 0;
    this.emit('close', 0, null);
  }
}

const executable: CodexExecutableSource = {
  path: realpathSync(process.execPath),
  source: 'installed',
  version: '0.165.0',
  reason: 'Using installed Codex 0.165.0.',
};
const profile: CodexExecutionProfile = {
  contextId: 'context',
  consumer: 'chat',
  normalizedHome:
    process.platform === 'win32' ? 'C:\\isolated\\home' : '/isolated/home',
  providerId: 'codex',
  workspaceId: 'workspace',
  cwd: '/work',
  model: 'model',
  permissionLevel: 'ask',
  approvalPolicy: {
    granular: {
      sandbox_approval: true,
      rules: true,
      skill_approval: true,
      request_permissions: true,
      mcp_elicitations: true,
    },
  },
  sandboxPolicy: { mode: 'read-only', networkAccess: false, writableRoots: [] },
  instructionSources: [],
  mcpServers: [],
  attachments: [],
  profileFingerprint: 'fingerprint',
};
const initializeResult = {
  codexHome:
    process.platform === 'win32' ? 'C:\\isolated\\home' : '/isolated/home',
  platformFamily: 'unix',
  platformOs: 'linux',
  userAgent: 'test',
};
const ids = { threadId: 'thread', turnId: 'turn' };
const remoteControlNotification = {
  method: 'remoteControl/status/changed',
  params: {
    installationId: 'installation',
    serverName: 'server',
    status: 'connected',
  },
};
const approval = {
  id: 'approval',
  method: 'item/fileChange/requestApproval',
  params: { ...ids, itemId: 'item', startedAtMs: 1 },
};

describe('CodexAppServerProcess', () => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(
    process,
    'platform',
  );
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  let child: FakeChild;
  let spawner: IProcessSpawner;
  let runtime: CodexAppServerProcess;
  let onNotification: jest.Mock;
  let onRequest: jest.Mock<Promise<unknown>, [unknown, AbortSignal]>;
  let windowsExecutableFixture: { dir: string; file: string } | undefined;

  // The home check normalizes with the (mocked) win32 platform, which needs a drive-rooted home.
  const windowsProfile: CodexExecutionProfile = {
    ...profile,
    normalizedHome: 'C:\\isolated\\home',
  };
  let activeProfile: CodexExecutionProfile = profile;

  function useWindowsExecutableFixture(orphanCleanup?: {
    query?: ProcessQuery;
    kill?: (pid: number) => Promise<void>;
    now?: () => number;
  }): void {
    activeProfile = windowsProfile;
    let path = executable.path;
    if (process.platform !== 'win32') {
      const dir = mkdtempSync(join(tmpdir(), 'codex-process-spec-'));
      const file = join(dir, 'codex.exe');
      writeFileSync(file, 'fixture');
      chmodSync(file, 0o755);
      windowsExecutableFixture = { dir, file };
      path = realpathSync(file);
    }
    runtime = new CodexAppServerProcess(
      spawner,
      { ...executable, path },
      windowsProfile,
      { onNotification, onRequest },
      logger,
      undefined,
      orphanCleanup,
    );
  }

  beforeEach(() => {
    windowsExecutableFixture = undefined;
    activeProfile = profile;
    jest.useFakeTimers();
    jest.clearAllMocks();
    child = new FakeChild();
    spawner = { spawnProcess: jest.fn(() => child) };
    onNotification = jest.fn();
    onRequest = jest.fn<Promise<unknown>, [unknown, AbortSignal]>(async () => ({
      decision: 'decline',
    }));
    runtime = new CodexAppServerProcess(
      spawner,
      executable,
      profile,
      {
        onNotification,
        onRequest,
      },
      logger,
    );
  });
  it('never spawns after closing during executable selection', async () => {
    let resolveExecutable!: (selection: typeof executable) => void;
    const selection = new Promise<typeof executable>((resolve) => {
      resolveExecutable = resolve;
    });
    runtime = new CodexAppServerProcess(
      spawner,
      () => selection,
      profile,
      { onNotification, onRequest },
      logger,
    );
    const starting = runtime.start();

    await runtime.close();
    await expect(runtime.exited).resolves.toBeUndefined();
    resolveExecutable(executable);

    await expect(starting).rejects.toThrow();
    expect(spawner.spawnProcess).not.toHaveBeenCalled();
  });

  it('refuses the spawn when shutdown begins while preparing the request', async () => {
    runtime = new CodexAppServerProcess(
      spawner,
      executable,
      profile,
      { onNotification, onRequest },
      logger,
      (request) => {
        void runtime.close();
        return request;
      },
    );

    await expect(runtime.start()).rejects.toThrow(
      'Codex initialization failed',
    );
    await expect(runtime.exited).resolves.toBeUndefined();
    expect(spawner.spawnProcess).not.toHaveBeenCalled();
  });

  it('settles the exit receipt when a spawner reports that no child started', async () => {
    Object.defineProperty(child, 'pid', { value: undefined });
    Object.defineProperty(child, 'whenSpawned', {
      value: Promise.resolve(null),
    });
    const starting = expect(runtime.start()).rejects.toThrow();
    child.emit('error', new Error('synthetic spawn failure'));
    await starting;
    await expect(runtime.exited).resolves.toBeUndefined();
    child.finish();
  });

  it('immediately kills an owned Windows tree and waits for observed exit', async () => {
    useWindowsExecutableFixture();
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true,
    });
    const started = runtime.start();
    child.send({
      id: 1,
      result: { ...initializeResult, codexHome: activeProfile.normalizedHome },
    });
    await started;
    const forced = runtime.forceKill();
    expect(runtime.forceKill()).toBe(forced);
    expect(killProcessTree).toHaveBeenCalledTimes(1);
    expect(killProcessTree).toHaveBeenCalledWith(
      42,
      'SIGKILL',
      expect.any(Function),
    );
    const observed = jest.fn();
    void forced.then(observed);
    await Promise.resolve();
    expect(observed).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await forced;
    expect(observed).toHaveBeenCalledTimes(1);
  });

  it.each(['win32', 'linux'] as const)(
    'stops the app server on %s',
    async (platform) => {
      if (process.platform === 'win32') useWindowsExecutableFixture();
      const started = runtime.start();
      try {
        child.send({ id: 1, result: initializeResult });
        await started;
        Object.defineProperty(process, 'platform', {
          value: platform,
          configurable: true,
        });
        const closing = runtime.close();
        expect(killProcessTree).not.toHaveBeenCalled();
        expect(child.kill).not.toHaveBeenCalled();
        jest.advanceTimersByTime(1000);
        if (platform === 'win32') {
          expect(killProcessTree).toHaveBeenCalledWith(
            42,
            'SIGKILL',
            expect.any(Function),
          );
          const failure = new Error('taskkill failed');
          const callback = jest.mocked(killProcessTree).mock.calls[0][2];
          callback?.(failure);
          expect(logger.error).toHaveBeenCalledWith(
            'Codex process tree kill failed',
            failure,
          );
          expect(child.kill).toHaveBeenCalledWith('SIGKILL');
        } else {
          expect(child.kill).toHaveBeenCalledWith('SIGKILL');
          expect(killProcessTree).not.toHaveBeenCalled();
        }
        await closing;
      } finally {
        if (platformDescriptor)
          Object.defineProperty(process, 'platform', platformDescriptor);
      }
    },
  );
  it('does not use the root fallback when exit is observed before tree-kill failure', async () => {
    if (process.platform === 'win32') useWindowsExecutableFixture();
    const started = runtime.start();
    child.send({ id: 1, result: initializeResult });
    await started;
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true,
    });
    try {
      jest
        .mocked(killProcessTree)
        .mockImplementationOnce(async (_pid, _signal, onError) => {
          child.exitCode = 1;
          child.emit('exit', null, 'SIGTERM');
          onError?.(new Error('taskkill failed'));
        });
      const closing = runtime.close();
      jest.advanceTimersByTime(1000);
      expect(killProcessTree).toHaveBeenCalledTimes(1);
      expect(child.kill).not.toHaveBeenCalled();
      await closing;
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
    }
  });
  it('does not tree-kill an app server after its exit was observed', async () => {
    if (process.platform === 'win32') useWindowsExecutableFixture();
    const started = runtime.start();
    child.send({ id: 1, result: initializeResult });
    await started;
    const original = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {
      value: 'win32',
      configurable: true,
    });
    try {
      child.emit('exit', null, 'SIGTERM');
      jest.advanceTimersByTime(1000);
      expect(killProcessTree).not.toHaveBeenCalled();
    } finally {
      if (original) Object.defineProperty(process, 'platform', original);
    }
  });
  describe('API launch isolation', () => {
    const key = 'SENTINEL_KEY_9f8a7b';
    const api = { ...profile, providerId: 'codex-api' };
    const guards = [
      'app-server',
      '-c',
      'shell_environment_policy.ignore_default_excludes=false',
      '-c',
      'features.shell_snapshot=false',
    ];
    const materializeEnv = jest.fn(() => ({ PTAH_CODEX_API_KEY: key }));
    const credential = { revision: 1, materializeEnv };

    beforeEach(() => {
      materializeEnv.mockClear();
    });

    it.each(['installed', 'bundled'] as const)(
      'isolates the %s child after wrapping',
      async (source) => {
        const wrap = jest.fn((request: ProcessSpawnRequest) => ({
          ...request,
          detached: true,
        }));
        runtime = new CodexAppServerProcess(
          spawner,
          { ...executable, source, version: '0.177.3' },
          api,
          { onNotification, onRequest },
          logger,
          wrap,
          undefined,
          credential,
        );
        await start();
        const spawn = jest.mocked(spawner.spawnProcess);
        expect(wrap.mock.invocationCallOrder[0]).toBeLessThan(
          materializeEnv.mock.invocationCallOrder[0],
        );
        expect(materializeEnv.mock.invocationCallOrder[0]).toBeLessThan(
          spawn.mock.invocationCallOrder[0],
        );
        expect(materializeEnv).toHaveBeenCalledTimes(1);
        expect(wrap.mock.calls[0][0].env).not.toHaveProperty(
          'PTAH_CODEX_API_KEY',
        );
        expect(JSON.stringify(wrap.mock.calls)).not.toContain(key);
        expect(spawn.mock.calls[0][0]).toMatchObject({
          args: guards,
          detached: true,
          env: { PTAH_CODEX_API_KEY: key },
        });
        expect(spawn.mock.calls[0][0].env).not.toBe(wrap.mock.calls[0][0].env);
        child.stderr.write('failure ' + key.slice(0, 6));
        child.stderr.write(key.slice(6) + '\n');
        expect(runtime.stderrTail()).toContain('failure [REDACTED]');
        expect(
          JSON.stringify([
            child.frames,
            runtime.stderrTail(),
            ...Object.values(logger).map((entry) => entry.mock.calls),
          ]),
        ).not.toContain(key);
      },
    );

    it('sends only provider metadata in thread frames and no credential in turn frames', async () => {
      runtime = new CodexAppServerProcess(
        spawner,
        executable,
        api,
        { onNotification, onRequest },
        logger,
        undefined,
        undefined,
        credential,
      );
      await start();
      const merged = mergeCodexApiProviderConfig(
        {},
        {
          id: 'ptah-api',
          envKey: 'PTAH_CODEX_API_KEY',
          baseUrl: 'https://api.openai.com/v1',
        },
      );
      const params = codexRequestSchemas['thread/start'].params.parse(merged);
      expect(params).toEqual(merged);
      const requests = [
        runtime.request('thread/start', params),
        runtime.request('thread/resume', { ...params, threadId: 'thread' }),
        runtime.request('turn/start', {
          threadId: 'thread',
          input: [{ type: 'text', text: 'hello' }],
        }),
      ];
      for (const [index, request] of requests.entries()) {
        child.send({
          id: index + 2,
          error: { code: -32602, message: 'fixture refusal' },
        });
        await expect(request).rejects.toMatchObject({ rpcCode: -32602 });
      }
      expect(child.frames.slice(-3)).toMatchObject([
        { method: 'thread/start', params },
        { method: 'thread/resume', params: { ...params, threadId: 'thread' } },
        { method: 'turn/start', params: { threadId: 'thread' } },
      ]);
      expect(JSON.stringify(child.frames)).not.toContain(key);
    });

    it('blocks a wrapper that removes isolation guards before materialization', async () => {
      runtime = new CodexAppServerProcess(
        spawner,
        executable,
        api,
        { onNotification, onRequest },
        logger,
        (request) => ({ ...request, args: ['app-server'] }),
        undefined,
        credential,
      );
      await expect(runtime.start()).rejects.toMatchObject({
        code: 'codexApiProviderUnsupported',
      });
      expect(materializeEnv).not.toHaveBeenCalled();
      expect(spawner.spawnProcess).not.toHaveBeenCalled();
    });

    it('excludes host and supplied API credentials from ChatGPT', async () => {
      jest.replaceProperty(process, 'env', {
        PTAH_CODEX_API_KEY: key,
        LANG: 'en',
      });
      runtime = new CodexAppServerProcess(
        spawner,
        executable,
        { ...profile, providerId: 'openai-codex' },
        { onNotification, onRequest },
        logger,
        undefined,
        undefined,
        credential,
      );
      await start();
      const request = jest.mocked(spawner.spawnProcess).mock.calls[0][0];
      expect(request.args).toEqual(['app-server']);
      expect(request.env).toEqual({
        LANG: 'en',
        CODEX_HOME: profile.normalizedHome,
      });
      expect(materializeEnv).not.toHaveBeenCalled();
    });

    it('drops the failed spawn environment and nested causes', async () => {
      jest.mocked(spawner.spawnProcess).mockImplementation(() => {
        throw new Error(key, { cause: new Error(key) });
      });
      runtime = new CodexAppServerProcess(
        spawner,
        executable,
        api,
        { onNotification, onRequest },
        logger,
        undefined,
        undefined,
        credential,
      );
      const starting = runtime.start();
      await expect(starting).rejects.toMatchObject({
        code: 'codexApiProviderUnsupported',
      });
      await expect(starting).rejects.not.toHaveProperty('cause');
      expect(
        JSON.stringify(jest.mocked(spawner.spawnProcess).mock.calls),
      ).not.toContain(key);
      expect(
        JSON.stringify(Object.values(logger).map((entry) => entry.mock.calls)),
      ).not.toContain(key);
    });

    it('does not resolve a credential after abort in the wrapper', async () => {
      const controller = new AbortController();
      runtime = new CodexAppServerProcess(
        spawner,
        executable,
        api,
        { onNotification, onRequest },
        logger,
        (request) => {
          controller.abort();
          return request;
        },
        undefined,
        credential,
      );
      await expect(runtime.start(controller.signal)).rejects.toThrow(
        'Codex initialization failed',
      );
      expect(materializeEnv).not.toHaveBeenCalled();
      expect(spawner.spawnProcess).not.toHaveBeenCalled();
    });
  });

  it('passes the original request through an optional spawn wrapper', async () => {
    const wrapper = jest.fn((request) => ({ ...request, detached: true }));
    runtime = new CodexAppServerProcess(
      spawner,
      executable,
      profile,
      { onNotification, onRequest },
      logger,
      wrapper,
    );
    const started = runtime.start();
    child.send({ id: 1, result: initializeResult });
    await started;
    expect(wrapper).toHaveBeenCalledTimes(1);
    expect(wrapper.mock.calls[0][0]).toMatchObject({
      command: executable.path,
      args: ['app-server'],
    });
    expect(spawner.spawnProcess).toHaveBeenCalledWith(
      expect.objectContaining({ detached: true }),
    );
  });

  it.each([0, 1])(
    'stops linked Windows descendants after root exit code %i only once',
    async (code) => {
      const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => [
        { ProcessId: 42, ParentProcessId: 1, CreationDate: '/Date(1000)/' },
        { ProcessId: 51, ParentProcessId: 42, CreationDate: '/Date(1010)/' },
        { ProcessId: 52, ParentProcessId: 51, CreationDate: '/Date(1020)/' },
        { ProcessId: 60, ParentProcessId: 99, CreationDate: '/Date(1015)/' },
        { ProcessId: 61, ParentProcessId: 42, CreationDate: '/Date(1200)/' },
      ]);
      const kill = jest.fn(async (_pid: number) => undefined);
      const now = jest
        .fn()
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(1050)
        .mockReturnValueOnce(1100);
      useWindowsExecutableFixture({ query, kill, now });
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await start();
      expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
      expect(spawner.spawnProcess).toHaveBeenCalledWith(
        expect.objectContaining({ windowsJobPolicy: 'job' }),
      );
      child.exitCode = code;
      child.emit('exit', code, null);
      expect(query).not.toHaveBeenCalled();
      await flush();
      await flush();
      expect(query).toHaveBeenCalledTimes(3);
      expect(kill.mock.calls.map(([pid]) => pid)).toEqual([51, 52]);
      child.emit('exit', code, null);
      child.finish();
      await runtime.close();
      expect(query).toHaveBeenCalledTimes(3);
      expect(killProcessTree).not.toHaveBeenCalled();
      expect(child.kill).not.toHaveBeenCalled();
      expect(now).toHaveBeenCalledTimes(3);
    },
  );

  it('skips orphan cleanup after a successful host tree kill', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => []);
    const kill = jest.fn(async (_pid: number) => undefined);
    useWindowsExecutableFixture({ query, kill, now: () => 1000 });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    let finishTreeKill!: () => void;
    const treeKilled = new Promise<void>((resolve) => {
      finishTreeKill = resolve;
    });
    jest.mocked(killProcessTree).mockImplementationOnce(() => {
      child.emit('exit', 0, null);
      return treeKilled;
    });
    const settled = jest.fn();
    const exited = runtime.exited.then(settled);
    const closing = runtime.close();
    jest.advanceTimersByTime(1000);
    expect(killProcessTree).toHaveBeenCalledWith(
      42,
      'SIGKILL',
      expect.any(Function),
    );
    await flush();
    await closing;
    expect(settled).not.toHaveBeenCalled();
    finishTreeKill();
    await exited;
    expect(child.kill).not.toHaveBeenCalled();
    child.emit('exit', 0, null);
    await flush();
    expect(query).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
  });

  it('cleans up once after a failed tree kill when the root exits later', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => []);
    useWindowsExecutableFixture({ query, now: () => 1000 });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    const closing = runtime.close();
    jest.advanceTimersByTime(1000);
    jest
      .mocked(killProcessTree)
      .mock.calls[0][2]?.(new Error('taskkill failed'));
    await closing;
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(query).not.toHaveBeenCalled();
    child.exitCode = 1;
    child.emit('exit', 1, null);
    await flush();
    expect(query).toHaveBeenCalledTimes(1);
    child.emit('exit', 1, null);
    await flush();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('cleans up once after a failed tree kill when the root already exited', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => []);
    useWindowsExecutableFixture({ query, now: () => 1000 });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    const closing = runtime.close();
    jest.advanceTimersByTime(1000);
    child.exitCode = 1;
    child.emit('exit', 1, null);
    jest
      .mocked(killProcessTree)
      .mock.calls[0][2]?.(new Error('taskkill failed'));
    await closing;
    await flush();
    expect(child.kill).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
    child.emit('exit', 1, null);
    await flush();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('uses the root exit time, not the delayed cleanup time, as the cutoff', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => [
      { ProcessId: 51, ParentProcessId: 42, CreationDate: '/Date(1500)/' },
      { ProcessId: 61, ParentProcessId: 42, CreationDate: '/Date(3000)/' },
    ]);
    const kill = jest.fn(async (_pid: number) => undefined);
    let clock = 1000;
    useWindowsExecutableFixture({ query, kill, now: () => clock });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    const closing = runtime.close();
    jest.advanceTimersByTime(1000);
    clock = 2000;
    child.exitCode = 1;
    child.emit('exit', 1, null);
    clock = 5000;
    jest
      .mocked(killProcessTree)
      .mock.calls[0][2]?.(new Error('taskkill failed'));
    await closing;
    await flush();
    expect(kill.mock.calls).toEqual([[51]]);
  });

  it.each([undefined, 0])(
    'skips orphan query when the root PID is %s',
    async (pid) => {
      const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => []);
      useWindowsExecutableFixture({ query, now: () => 1000 });
      Object.defineProperty(child, 'pid', { value: pid });
      Object.defineProperty(process, 'platform', { value: 'win32' });
      await start();
      child.emit('exit', 0, null);
      await Promise.resolve();
      expect(query).not.toHaveBeenCalled();
      child.finish();
      await runtime.close();
    },
  );

  it('logs a Windows orphan query rejection and settles close', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => {
      throw new Error('CIM failed');
    });
    const kill = jest.fn(async (_pid: number) => undefined);
    useWindowsExecutableFixture({
      query,
      kill,
      now: jest
        .fn()
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(1050)
        .mockReturnValueOnce(1100),
    });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    child.emit('exit', 1, null);
    await flush();
    child.finish();
    await runtime.close();
    expect(query).toHaveBeenCalledTimes(1);
    expect(kill).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      'Codex orphan descendant cleanup failed',
      expect.any(Error),
    );
  });

  it('logs a Windows orphan kill rejection without rejecting close', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => [
      { ProcessId: 51, ParentProcessId: 42, CreationDate: '/Date(1010)/' },
    ]);
    const kill = jest.fn(async (_pid: number) => {
      throw new Error('taskkill failed');
    });
    useWindowsExecutableFixture({
      query,
      kill,
      now: jest
        .fn()
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(1050)
        .mockReturnValueOnce(1100),
    });
    Object.defineProperty(process, 'platform', { value: 'win32' });
    await start();
    child.emit('exit', 0, null);
    await flush();
    await flush();
    child.finish();
    await runtime.close();
    await expect(runtime.exited).rejects.toThrow(
      'Codex orphan descendant settlement failed',
    );
    expect(kill).toHaveBeenCalledWith(51);
    expect(logger.error).toHaveBeenCalledWith(
      'Codex orphan descendant cleanup failed',
      expect.any(Error),
    );
  });

  it('does not query descendants on non-Windows exit', async () => {
    const query = jest.fn<ReturnType<ProcessQuery>, []>(async () => []);
    runtime = new CodexAppServerProcess(
      spawner,
      executable,
      profile,
      { onNotification, onRequest },
      logger,
      undefined,
      { query },
    );
    await start();
    Object.defineProperty(process, 'platform', { value: 'linux' });
    child.emit('exit', 0, null);
    child.finish();
    await runtime.close();
    expect(query).not.toHaveBeenCalled();
  });
  afterEach(async () => {
    const closing = runtime.close();
    child.finish();
    await closing;
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
    jest.restoreAllMocks();
    if (windowsExecutableFixture) {
      unlinkSync(windowsExecutableFixture.file);
      rmdirSync(windowsExecutableFixture.dir);
    }
    if (platformDescriptor)
      Object.defineProperty(process, 'platform', platformDescriptor);
  });
  async function start(): Promise<void> {
    const starting = runtime.start();
    child.send({
      id: 1,
      result: { ...initializeResult, codexHome: activeProfile.normalizedHome },
    });
    await starting;
  }
  async function flush(): Promise<void> {
    await jest.advanceTimersByTimeAsync(0);
  }

  it.each(['same chunk', 'separate chunks'])(
    'buffers notifications after the initialize response in %s',
    async (delivery) => {
      const second = {
        method: 'item/agentMessage/delta',
        params: { ...ids, itemId: 'item', delta: 'Hello' },
      };
      onNotification.mockImplementation(() => {
        expect(child.frames.at(-1)).toEqual({ method: 'initialized' });
      });
      const starting = runtime.start();
      const frames = [
        { id: 1, result: initializeResult },
        remoteControlNotification,
        second,
      ];
      if (delivery === 'same chunk') {
        child.stdout.emit(
          'data',
          Buffer.from(
            frames.map((frame) => JSON.stringify(frame) + '\n').join(''),
          ),
        );
      } else {
        for (const frame of frames) child.send(frame);
      }
      expect(child.frames).toHaveLength(1);
      expect(onNotification).not.toHaveBeenCalled();
      await starting;
      expect(onNotification).toHaveBeenCalledTimes(2);
      expect(onNotification).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining(remoteControlNotification),
      );
      expect(onNotification).toHaveBeenNthCalledWith(2, second);
      expect(child.stdin.writableEnded).toBe(false);
    },
  );

  // Unknown notifications are forward-compatible; only malformed envelopes fail.
  it('ignores an unknown notification before and after ready and logs it once', async () => {
    const starting = runtime.start();
    child.send({ id: 1, result: initializeResult });
    const notification = {
      method: 'future/notification',
      params: { secret: 'PRIVATE_NOTIFICATION_SENTINEL' },
    };
    child.send(notification);
    await starting;
    child.send(notification);
    expect(onNotification).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(
      'Codex unknown notification ignored',
      { method: 'future/notification' },
    );
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(
      'PRIVATE_NOTIFICATION_SENTINEL',
    );
    const pending = runtime.request('turn/interrupt', ids);
    child.send({ id: 2, result: {} });
    await expect(pending).resolves.toEqual({});
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('also ignores unknown notifications before the initialize response', async () => {
    const starting = runtime.start();
    child.send({ method: 'future/notification' });
    child.send({ id: 1, result: initializeResult });
    await starting;
    expect(onNotification).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('bounds unknown-method logging and redacts method names', async () => {
    await start();
    child.send({ method: 'future/Bearer secret-token' });
    for (let index = 0; index < 70; index++) {
      child.send({ method: `future/notification/${index}` });
    }
    child.send({ method: 'future/Bearer secret-token' });
    expect(logger.debug).toHaveBeenCalledTimes(64);
    expect(JSON.stringify(logger.debug.mock.calls)).toContain('[REDACTED]');
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain(
      'secret-token',
    );
    expect(onNotification).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(false);
  });

  it.each([approval, { id: 'unknown', method: 'future/request' }])(
    'rejects a server request before ready: $method',
    async (frame) => {
      const starting = runtime.start();
      child.send({ id: 1, result: initializeResult });
      child.send(frame);
      await expect(starting).rejects.toThrow('Codex invalid protocol frame');
      expect(onRequest).not.toHaveBeenCalled();
      expect(child.stdin.writableEnded).toBe(true);
      if (frame === approval) {
        await expect(starting).rejects.toMatchObject({
          cause: new Error('Unexpected server request'),
        });
      }
    },
  );

  it.each(['before response', 'before ready', 'after ready'])(
    'rejects server initialized notifications %s',
    async (timing) => {
      const starting = runtime.start();
      if (timing !== 'before response')
        child.send({ id: 1, result: initializeResult });
      if (timing === 'after ready') await starting;
      child.send({ method: 'initialized' });
      const failed =
        timing === 'after ready'
          ? runtime.request('turn/interrupt', ids)
          : starting;
      await expect(failed).rejects.toMatchObject({
        cause: new Error('Unexpected notification'),
      });
      expect(onNotification).not.toHaveBeenCalled();
      expect(child.stdin.writableEnded).toBe(true);
    },
  );

  it('rejects a valid notification before the initialize response', async () => {
    const starting = runtime.start();
    child.send(remoteControlNotification);
    await expect(starting).rejects.toMatchObject({
      cause: new Error('Unexpected notification'),
    });
    expect(onNotification).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('fails closed when more than 64 notifications arrive before ready', async () => {
    const starting = runtime.start();
    child.send({ id: 1, result: initializeResult });
    for (let index = 0; index < 65; index++)
      child.send(remoteControlNotification);
    await expect(starting).rejects.toMatchObject({
      cause: new Error('Codex pre-ready notification buffer limit reached'),
    });
    expect(onNotification).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('flushes exactly 64 buffered notifications without overflowing', async () => {
    const starting = runtime.start();
    child.send({ id: 1, result: initializeResult });
    for (let index = 0; index < 64; index++)
      child.send(remoteControlNotification);
    expect(onNotification).not.toHaveBeenCalled();
    await starting;
    expect(onNotification).toHaveBeenCalledTimes(64);
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('retains a buffered handler failure and discards remaining notifications', async () => {
    const original = new Error('Handler failed');
    onNotification.mockImplementationOnce(() => {
      throw original;
    });
    const starting = runtime.start();
    child.send({ id: 1, result: initializeResult });
    child.send(remoteControlNotification);
    child.send(remoteControlNotification);
    await expect(starting).rejects.toMatchObject({
      reason: 'Codex invalid protocol frame',
      method: remoteControlNotification.method,
      cause: original,
    });
    expect(onNotification).toHaveBeenCalledTimes(1);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('discards buffered notifications when home verification fails', async () => {
    const starting = runtime.start();
    child.send({
      id: 1,
      result: { ...initializeResult, codexHome: '/wrong/home' },
    });
    child.send(remoteControlNotification);
    await expect(starting).rejects.toBeInstanceOf(CodexHomeMismatchError);
    expect(onNotification).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('rejects an invalid thread/start result locally without logging payloads', async () => {
    await start();
    const timersBeforeRequest = jest.getTimerCount();
    const pending = runtime.request('thread/start', {
      model: 'PRIVATE_REQUEST_SENTINEL',
    });
    const failure = pending.catch((error: unknown) => error);
    child.send({ id: 2, result: { secret: 'PRIVATE_RESPONSE_SENTINEL' } });
    const error = await failure;
    expect(error).toBeInstanceOf(CodexProtocolError);
    if (!(error instanceof CodexProtocolError))
      throw new Error('Expected protocol error');
    expect(error.method).toBe('thread/start');
    expect(error).toMatchObject({
      code: 'invalidResult',
      method: 'thread/start',
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('Codex response result rejected', {
      method: 'thread/start',
      issues: JSON.stringify(error.issues),
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(
      /PRIVATE_REQUEST_SENTINEL|PRIVATE_RESPONSE_SENTINEL/,
    );
    expect(child.stdin.writableEnded).toBe(false);
    expect(jest.getTimerCount()).toBe(timersBeforeRequest);
  });

  it('records the inbound notification method', async () => {
    await start();
    const pending = runtime
      .request('thread/start', {})
      .catch((error: unknown) => error);
    child.send({ method: 'thread/started', params: { thread: {} } });
    expect(await pending).toMatchObject({
      method: 'thread/started',
      cause: expect.any(CodexProtocolError),
    });
  });

  it('keeps the original handler exception as cause', async () => {
    await start();
    const original = new Error('Unexpected notification');
    onNotification.mockImplementationOnce(() => {
      throw original;
    });
    const pending = runtime
      .request('thread/start', {})
      .catch((error: unknown) => error);
    child.send({
      method: 'turn/completed',
      params: {
        threadId: ids.threadId,
        turn: { id: 'turn', status: 'completed', items: [] },
      },
    });
    const error = await pending;
    expect(error).toBeInstanceOf(CodexProcessFailureError);
    if (!(error instanceof CodexProcessFailureError))
      throw new Error('Expected process failure');
    expect(error.cause).toBe(original);
    expect(error.method).toBe('turn/completed');
  });

  it('logs rejection code and method without stderr content', async () => {
    await start();
    child.stderr.emit('data', 'Bearer secret-bearer\n');
    child.stderr.emit(
      'data',
      Buffer.from(
        'api_key=secret-api\nAuthorization: secret-auth\nsk-secret-key\n',
      ),
    );
    const pending = runtime.request('thread/start', {
      model: 'PRIVATE_REQUEST_SENTINEL',
    });
    const rejected = expect(pending).rejects.toMatchObject({
      method: 'thread/start',
      rpcCode: -32600,
    });
    child.send({
      id: 2,
      error: { code: -32600, message: 'PRIVATE_RESPONSE_SENTINEL' },
    });
    await rejected;
    expect(logger.debug).toHaveBeenCalledWith(
      'Codex request rejected',
      expect.objectContaining({
        method: 'thread/start',
        rpcCode: -32600,
      }),
    );
    expect(JSON.stringify(logger.debug.mock.calls)).not.toContain('stderrTail');
    expect(JSON.stringify(logger.debug.mock.calls)).not.toMatch(
      /PRIVATE_REQUEST_SENTINEL|PRIVATE_RESPONSE_SENTINEL|secret-bearer|secret-api|secret-auth|sk-secret-key/,
    );
    child.stderr.emit(
      'data',
      Array.from({ length: 70 }, (_, i) => `line-${i}\n`).join(''),
    );
    expect(runtime.stderrTail()).not.toContain('line-0\n');
    expect(runtime.stderrTail().split('\n').length).toBeLessThanOrEqual(50);
    child.stderr.emit('data', 'x'.repeat(9000));
    expect(Buffer.byteLength(runtime.stderrTail())).toBeLessThanOrEqual(8192);
    expect(Buffer.byteLength(runtime.stderrTail(17))).toBeLessThanOrEqual(17);
    const closing = runtime.close();
    child.finish();
    await closing;
    expect(child.stderr.listenerCount('data')).toBe(0);
  });

  it('checks the native executable and initializes once with isolated child env and granular capability', async () => {
    const home = process.env['CODEX_HOME'];
    const starting = runtime.start();
    expect(runtime.start()).toBe(starting);
    child.send({ id: 1, result: initializeResult });
    await starting;
    expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
    expect(spawner.spawnProcess).toHaveBeenCalledWith({
      command: executable.path,
      args: ['app-server'],
      windowsJobPolicy: 'job',
      cwd: '/work',
      env: expect.objectContaining({ CODEX_HOME: profile.normalizedHome }),
    });
    expect(process.env['CODEX_HOME']).toBe(home);
    expect(child.frames).toEqual([
      {
        id: 1,
        method: 'initialize',
        params: {
          clientInfo: { name: 'ptah', version: '1' },
          capabilities: { experimentalApi: true },
        },
      },
      { method: 'initialized' },
    ]);
  });

  it.each(['linux', 'win32'] as const)(
    'inherits only allowlisted host variables on %s',
    async (platform) => {
      if (platform === 'win32') {
        useWindowsExecutableFixture();
      } else {
        activeProfile = { ...profile, normalizedHome: '/isolated/home' };
        runtime = new CodexAppServerProcess(
          spawner,
          executable,
          activeProfile,
          { onNotification, onRequest },
          logger,
        );
      }
      Object.defineProperty(process, 'platform', { value: platform });
      const allowed = {
        PATH: '/bin',
        PATHEXT: '.EXE',
        SYSTEMROOT: 'C:\\Windows',
        WINDIR: 'C:\\Windows',
        COMSPEC: 'cmd.exe',
        LANG: 'en_US.UTF-8',
        LC_ALL: 'C',
        HOME: '/host/home',
        USERPROFILE: 'C:\\Users\\host',
        TMP: '/tmp',
        TEMP: '/temp',
        TMPDIR: '/tmpdir',
      };
      const hostEnv = {
        ...allowed,
        CODEX_HOME: '/host/codex',
        ANTHROPIC_AUTH_TOKEN: 'host-secret',
        ANTHROPIC_BASE_URL: 'host-proxy',
        OPENAI_API_KEY: 'host-secret',
        CODEX_API_KEY: 'host-secret',
        GITHUB_TOKEN: 'host-secret',
        PTAH_INTERNAL: 'host-private',
        OTHER_SECRET: 'host-secret',
        OTHER_KEY: 'host-secret',
        LC_SECRET: 'host-secret',
        HTTPS_PROXY: 'host-proxy',
        NODE_OPTIONS: 'host-options',
        APPDATA: 'host-appdata',
      };
      jest.replaceProperty(process, 'env', hostEnv);
      await start();
      expect(spawner.spawnProcess).toHaveBeenCalledWith(
        expect.objectContaining({
          env: { ...allowed, CODEX_HOME: activeProfile.normalizedHome },
        }),
      );
      expect(process.env).toBe(hostEnv);
      expect(process.env['CODEX_HOME']).toBe('/host/codex');
    },
  );

  it('normalizes Windows case variants and excludes mixed-case secrets and home overrides', async () => {
    useWindowsExecutableFixture();
    Object.defineProperty(process, 'platform', { value: 'win32' });
    jest.replaceProperty(process, 'env', {
      Path: 'C:\\bin',
      SystemRoot: 'C:\\Windows',
      windir: 'C:\\Windows',
      ComSpec: 'cmd.exe',
      Temp: 'C:\\Temp',
      lc_all: 'C',
      codex_home: '/host/codex',
      Codex_Home: '/other/codex',
      Anthropic_Auth_Token: 'secret',
      OpenAI_API_Key: 'secret',
      Codex_Api_Key: 'secret',
      Github_Token: 'secret',
      Ptah_Internal: 'secret',
    });
    await start();
    expect(spawner.spawnProcess).toHaveBeenCalledWith(
      expect.objectContaining({
        env: {
          PATH: 'C:\\bin',
          SYSTEMROOT: 'C:\\Windows',
          WINDIR: 'C:\\Windows',
          COMSPEC: 'cmd.exe',
          TEMP: 'C:\\Temp',
          LC_ALL: 'C',
          CODEX_HOME: activeProfile.normalizedHome,
        },
      }),
    );
  });

  it('refuses a missing native executable without spawning or handshaking', async () => {
    runtime = new CodexAppServerProcess(
      spawner,
      { ...executable, path: '/missing/codex' },
      profile,
      { onNotification, onRequest },
    );
    await expect(runtime.start()).rejects.toThrow('initialization failed');
    expect(spawner.spawnProcess).not.toHaveBeenCalled();
  });

  it('exposes the verified home only after a successful handshake', async () => {
    expect(runtime.verifiedCodexHome).toBeUndefined();
    const starting = runtime.start();
    child.send({
      id: 1,
      result: {
        ...initializeResult,
        codexHome:
          process.platform === 'win32'
            ? 'C:\\isolated\\other\\..\\home\\'
            : '/isolated/other/../home/',
      },
    });
    await starting;
    expect(runtime.verifiedCodexHome).toBe(profile.normalizedHome);
  });

  it('rejects a different home with a sanitized typed error and closes the child', async () => {
    const rejected = expect(runtime.start()).rejects.toBeInstanceOf(
      CodexHomeMismatchError,
    );
    child.send({
      id: 1,
      result: { ...initializeResult, codexHome: '/other-user/private' },
    });
    await rejected;
    expect(runtime.verifiedCodexHome).toBeUndefined();
    expect(child.stdin.writableEnded).toBe(true);
    expect(child.frames).toHaveLength(1);
    child.finish();
    await runtime.close();
    await expect(runtime.start()).rejects.toThrow(
      'Codex home verification failed',
    );
  });

  it('decodes UTF-8 split at every byte and multiple frames per chunk', async () => {
    await start();
    const frame = {
      method: 'item/agentMessage/delta',
      params: { ...ids, itemId: 'item', delta: 'Hello 🌍 مرحبا' },
    };
    const bytes = Buffer.from(JSON.stringify(frame) + '\n');
    for (const byte of bytes) child.stdout.emit('data', Buffer.from([byte]));
    child.stdout.emit('data', Buffer.concat([bytes, bytes]));
    expect(onNotification).toHaveBeenCalledTimes(3);
    expect(onNotification).toHaveBeenLastCalledWith(frame);
  });

  it.each([
    'oversize',
    'malformed',
    'invalid-utf8',
    'invalid-unknown-notification-envelope',
    'unknown-id',
    'wrong-direction',
  ])('fails closed before dispatch for %s', async (kind) => {
    await start();
    const pending = runtime.request('turn/interrupt', ids);
    const rejected = expect(pending).rejects.toThrow('invalid protocol frame');
    if (kind === 'oversize')
      child.stdout.emit(
        'data',
        Buffer.alloc(CODEX_INBOUND_FRAME_BYTES + 1, 65),
      );
    if (kind === 'malformed')
      child.stdout.emit('data', Buffer.from('secret-invalid-json\n'));
    if (kind === 'invalid-utf8')
      child.stdout.emit('data', Buffer.from([0xff, 10]));
    if (kind === 'invalid-unknown-notification-envelope')
      // Unknown envelope keys are stripped; conflicting routing fields are invalid.
      child.send({ method: 'future/notification', result: {} });
    if (kind === 'unknown-id') child.send({ id: 99, result: {} });
    if (kind === 'wrong-direction')
      child.send({ id: 9, method: 'turn/interrupt', params: ids });
    await rejected;
    expect(onNotification).not.toHaveBeenCalled();
    expect(onRequest).not.toHaveBeenCalled();
    expect(child.stdin.writableEnded).toBe(true);
    if (kind === 'oversize')
      expect(logger.debug).toHaveBeenCalledWith(
        'Codex process failure',
        expect.objectContaining({ byteSize: CODEX_INBOUND_FRAME_BYTES + 1 }),
      );
  });

  it('accepts the echo of the largest turn it sends, images included', async () => {
    await start();
    // The server returns the user message with the same inline images.
    const image = 'data:image/png;base64,' + 'A'.repeat(7 * 1024 * 1024);
    const frame = {
      method: 'item/started',
      params: {
        ...ids,
        startedAtMs: 1,
        item: {
          type: 'userMessage',
          id: 'user-item',
          content: [
            { type: 'text', text: 'look' },
            ...Array.from({ length: 4 }, () => ({ type: 'image', url: image })),
          ],
        },
      },
    };
    const bytes = Buffer.byteLength(JSON.stringify(frame));
    expect(bytes).toBeGreaterThan(16 * 1024 * 1024);
    expect(bytes).toBeLessThan(CODEX_INBOUND_FRAME_BYTES);
    child.send(frame);
    expect(onNotification).toHaveBeenCalledTimes(1);
    expect(child.stdin.writableEnded).toBe(false);
    expect(child.killed).toBe(false);
  });

  it('accepts an inbound notification larger than the outbound frame cap', async () => {
    await start();
    const frame = {
      method: 'item/agentMessage/delta',
      params: {
        ...ids,
        itemId: 'item',
        delta: 'x'.repeat(CODEX_OUTBOUND_FRAME_BYTES + 1),
      },
    };
    child.send(frame);
    expect(onNotification).toHaveBeenCalledWith(frame);
    expect(child.killed).toBe(false);
  });

  it('shrinks the frame buffer to the initial size after a large completed frame', async () => {
    await start();
    const frameBuffer = (): unknown => Reflect.get(runtime, 'frameBuffer');
    const initial = frameBuffer();
    if (!(initial instanceof Buffer))
      throw new Error('Expected a frame buffer');
    expect(initial.length).toBe(1024 * 1024);
    const large = {
      method: 'item/agentMessage/delta',
      params: { ...ids, itemId: 'item', delta: 'x'.repeat(2 * 1024 * 1024) },
    };
    child.send(large);
    expect(onNotification).toHaveBeenCalledWith(large);
    const shrunk = frameBuffer();
    if (!(shrunk instanceof Buffer)) throw new Error('Expected a frame buffer');
    expect(shrunk.length).toBe(1024 * 1024);
    // Partial bytes of the next frame survive the reallocation.
    const following = {
      method: 'item/agentMessage/delta',
      params: { ...ids, itemId: 'item', delta: 'after' },
    };
    const bytes = Buffer.from(JSON.stringify(following) + '\n');
    child.stdout.emit('data', bytes.subarray(0, 11));
    child.stdout.emit('data', bytes.subarray(11));
    expect(onNotification).toHaveBeenLastCalledWith(following);
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('rejects only the invalid catalog result and releases its timer', async () => {
    await start();
    const timersBeforeRequests = jest.getTimerCount();
    const catalog = runtime.request('model/list', {});
    const other = runtime.request('turn/interrupt', ids);
    child.send({ id: 2, result: { secret: 'credential' } });
    await expect(catalog).rejects.toMatchObject({
      code: 'invalidResult',
      message: 'Codex protocol validation failed: invalidResult',
    });
    expect(child.stdin.writableEnded).toBe(false);
    expect(jest.getTimerCount()).toBe(timersBeforeRequests + 1);
    child.send({ id: 3, result: {} });
    await expect(other).resolves.toEqual({});
    expect(jest.getTimerCount()).toBe(timersBeforeRequests);
    const retry = runtime.request('model/list', {});
    child.send({ id: 4, result: { data: [], nextCursor: null } });
    await expect(retry).resolves.toEqual({
      data: [],
      nextCursor: null,
      skippedCount: 0,
    });
  });

  it('keeps concurrent and following requests alive after an invalid thread/list result', async () => {
    await start();
    const timersBeforeRequests = jest.getTimerCount();
    const history = runtime.request('thread/list', {});
    const concurrent = runtime.request('turn/interrupt', ids);
    child.send({ id: 2, result: { data: 'PRIVATE_HISTORY_SENTINEL' } });
    await expect(history).rejects.toMatchObject({
      code: 'invalidResult',
      method: 'thread/list',
      issues: [{ path: ['data'], code: 'invalid_type' }],
    });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('Codex response result rejected', {
      method: 'thread/list',
      issues: JSON.stringify([{ path: ['data'], code: 'invalid_type' }]),
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(
      'PRIVATE_HISTORY_SENTINEL',
    );
    expect(jest.getTimerCount()).toBe(timersBeforeRequests + 1);
    child.send({ id: 3, result: {} });
    await expect(concurrent).resolves.toEqual({});
    expect(jest.getTimerCount()).toBe(timersBeforeRequests);
    const following = runtime.request('thread/list', {});
    child.send({ id: 4, result: { data: [], nextCursor: null } });
    await expect(following).resolves.toEqual({ data: [], nextCursor: null });
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('still fails closed on a malformed catalog response envelope', async () => {
    await start();
    const catalog = runtime.request('model/list', {});
    // Response envelopes cannot carry params, even though unknown keys are stripped.
    child.send({ id: 2, result: {}, params: { unexpected: 'secret' } });
    await expect(catalog).rejects.toThrow('Codex invalid protocol frame');
    const failure = await catalog.catch((error: unknown) => error);
    // Include non-enumerable Error messages and nested causes in the payload check.
    expect(
      JSON.stringify(failure, ['message', 'cause', 'code', 'method']),
    ).not.toContain('secret');
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('replies method-not-found and keeps the session alive', async () => {
    await start();
    child.send({
      id: 'unknown',
      method: 'future/request',
      params: {},
      futureField: true,
    });
    expect(child.frames.at(-1)).toEqual({
      id: 'unknown',
      error: { code: -32601, message: 'Method not found' },
    });
    const pending = runtime.request('turn/interrupt', ids);
    child.send({ id: 2, result: {} });
    await expect(pending).resolves.toEqual({});
  });
  it('classifies an outbound -32601 without treating it as retryable', async () => {
    await start();
    const pending = runtime.request('model/list', {});
    child.send({
      id: 2,
      error: { code: -32601, message: 'private server text' },
    });
    await expect(pending).rejects.toMatchObject({
      method: 'model/list',
      version: '0.165.0',
      source: 'installed',
    });
    await expect(pending).rejects.toBeInstanceOf(CodexUnsupportedMethodError);
  });
  it('classifies a stale turn without exposing server text', async () => {
    await start();
    const pending = runtime.request('turn/interrupt', ids);
    child.send({
      id: 2,
      error: { code: -32000, message: 'no active turn secret' },
    });
    await expect(pending).rejects.toMatchObject({
      code: 'codexTurnNoLongerActive',
      retryable: true,
      message:
        'Codex turn/interrupt rejected because the expected turn is no longer active.',
    });
    expect(child.stdin.writableEnded).toBe(false);
  });

  it('accepts an initialize response after fifteen seconds and logs the verified start once', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      OPENAI_API_KEY: 'private-env-value',
    });
    const starting = runtime.start();
    jest.advanceTimersByTime(15_000);
    child.send({ id: 1, result: initializeResult });
    await starting;
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Codex process started', {
      source: 'installed',
      version: '0.165.0',
      startupDurationMs: 15_000,
    });
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(
      'private-env-value',
    );
  });

  it('times out the handshake at sixty seconds with the original error and one bounded diagnostic log', async () => {
    jest.replaceProperty(process, 'env', {
      ...process.env,
      OPENAI_API_KEY: 'private-env-value',
    });
    const starting = runtime.start();
    let settled = false;
    void starting.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    child.stderr.emit('data', 'Bearer secret-bearer\n');
    await jest.advanceTimersByTimeAsync(59_999);
    expect(settled).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
    const rejected = expect(starting).rejects.toMatchObject({
      name: 'CodexProcessFailureError',
      reason: 'Codex request timed out',
      method: 'initialize',
    });
    jest.advanceTimersByTime(1);
    await rejected;
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith('Codex process failure', {
      reason: 'Codex request timed out',
      method: 'initialize',
      elapsedMs: 60_000,
      timeoutMs: 60_000,
    });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain('stderrTail');
    expect(JSON.stringify(logger.warn.mock.calls)).not.toMatch(
      /secret-bearer|private-env-value/,
    );
    expect(child.frames).toHaveLength(1);
    expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('aborts a slow handshake promptly without waiting for its timeout', async () => {
    const controller = new AbortController();
    const starting = runtime.start(controller.signal);
    jest.advanceTimersByTime(5_000);
    const rejected = expect(starting).rejects.toMatchObject({
      name: 'CodexProcessFailureError',
      reason: 'Codex process aborted',
      method: 'initialize',
    });
    controller.abort();
    await rejected;
    expect(child.stdin.writableEnded).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('detaches a timed-out skill request and keeps the process open for later requests', async () => {
    await start();
    const skills = expect(
      runtime.request('skills/list', { cwds: ['/workspace'] }, 3_000),
    ).rejects.toThrow('Codex skill catalog timed out');
    await jest.advanceTimersByTimeAsync(3_000);
    await skills;

    await jest.advanceTimersByTimeAsync(30_000);
    child.send({ id: -1, result: { data: [] } });
    expect(child.stdin.writableEnded).toBe(false);
    const next = runtime.request(
      'skills/list',
      { cwds: ['/workspace'] },
      3_000,
    );
    child.send({ id: -2, result: { data: [] } });
    await expect(next).resolves.toEqual({ data: [] });
  });

  it('times out ordinary requests at thirty seconds and rejects every pending request', async () => {
    await start();
    const first = expect(
      runtime.request('turn/interrupt', ids),
    ).rejects.toThrow('timed out');
    const second = expect(
      runtime.request('thread/compact/start', { threadId: 'thread' }),
    ).rejects.toThrow('timed out');
    jest.advanceTimersByTime(30_000);
    await Promise.all([first, second]);
    expect(child.frames).toHaveLength(4);
  });

  it('absorbs late child errors after the close ceiling without retaining handlers', async () => {
    await start();
    const settled = jest.fn();
    const exited = runtime.exited.then(settled);
    const closing = runtime.close();
    await jest.advanceTimersByTimeAsync(1000);
    await closing;
    if (process.platform === 'win32')
      expect(killProcessTree).toHaveBeenCalledWith(
        42,
        'SIGKILL',
        expect.any(Function),
      );
    else expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(child.listenerCount('error')).toBe(1);
    expect(settled).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      'Codex process settlement failed',
      {
        code: 'settlement-timeout',
        pid: child.pid,
      },
    );
    expect(child.stdout.listenerCount('data')).toBe(0);
    expect(() =>
      child.emit('error', new Error('late kill secret')),
    ).not.toThrow();
    child.finish();
    await exited;
    expect(child.listenerCount('close')).toBe(0);
    expect(child.listenerCount('exit')).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('rejects a crash mid-request without exposing process error text', async () => {
    await start();
    const rejected = expect(
      runtime.request('turn/interrupt', ids),
    ).rejects.toThrow('Codex process failed');
    child.emit('error', new Error('secret credential'));
    await rejected;
    const closing = runtime.close();
    child.emit('exit', 1, null);
    child.finish();
    await closing;
    expect(child.listenerCount('error')).toBe(1);
    expect(() => child.emit('error', new Error('late secret'))).not.toThrow();
    expect(child.stdout.listenerCount('data')).toBe(0);
  });

  it('correlates out of order responses and sanitizes remote errors', async () => {
    await start();
    const first = runtime.request('turn/interrupt', ids);
    const second = runtime.request('turn/interrupt', ids);
    const rejected = expect(first).rejects.toThrow(
      'Codex turn/interrupt request was rejected (RPC -1).',
    );
    child.send({ id: 3, result: {} });
    child.send({
      id: 2,
      error: { code: -1, message: 'secret', data: { token: 'credential' } },
    });
    await expect(second).resolves.toEqual({});
    await rejected;
  });

  it('bounds the request map without sending the excess request', async () => {
    await start();
    const requests = Array.from({ length: 128 }, () =>
      runtime.request('turn/interrupt', ids).catch(() => undefined),
    );
    await expect(runtime.request('turn/interrupt', ids)).rejects.toThrow(
      'limit reached',
    );
    expect(child.frames).toHaveLength(130);
    void runtime.close();
    await Promise.all(requests);
  });

  it('bounds queued writes when the pipe is blocked', async () => {
    await start();
    child.blockWrites = true;
    const requests = Array.from({ length: 45 }, () =>
      runtime
        .request('turn/steer', {
          threadId: 'thread',
          expectedTurnId: 'x'.repeat(900_000),
          input: [],
        })
        .catch((error: unknown) => error),
    );
    const results = await Promise.all(requests);
    expect(
      results.every(
        (result) =>
          result instanceof Error &&
          result.message === 'Codex request write failed',
      ),
    ).toBe(true);
    expect(child.stdin.writableLength).toBeLessThan(38 * 1024 * 1024);
  });

  it('still writes requests while a large turn waits for the pipe', async () => {
    await start();
    child.blockWrites = true;
    // A turn near the frame limit leaves room for 4 MiB of other frames.
    const image = `data:image/png;base64,${'A'.repeat(30 * 1024 * 1024)}`;
    const turn = runtime
      .request('turn/start', {
        threadId: 'thread',
        input: [{ type: 'image', url: image }],
      })
      .catch((error: unknown) => error);
    const others = [0, 1].map(() =>
      runtime
        .request('turn/steer', {
          threadId: 'thread',
          expectedTurnId: 'x'.repeat(900_000),
          input: [],
        })
        .catch((error: unknown) => error),
    );
    await flush();
    // The pipe takes one frame at a time; the others wait behind the turn.
    expect(child.stdin.writableLength).toBeGreaterThan(32_500_000);
    expect(child.stdin.writableEnded).toBe(false);
    expect(child.killed).toBe(false);
    void runtime.close();
    await Promise.all([turn, ...others]);
  });

  it('sends a turn that carries an inline image larger than 1 MiB', async () => {
    await start();
    const image = `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`;
    const pending = runtime.request('turn/start', {
      threadId: 'thread',
      input: [
        { type: 'text', text: 'describe this' },
        { type: 'image', url: image },
      ],
    });
    await flush();
    const sent = child.frames.at(-1) as { id: number; method: string };
    expect(sent.method).toBe('turn/start');
    child.send({
      id: sent.id,
      result: {
        turn: { id: 'turn-1', status: 'inProgress', items: [], error: null },
      },
    });
    await expect(pending).resolves.toMatchObject({ turn: { id: 'turn-1' } });
  });

  it('refuses one byte over the JSON limit and sends the exact limit plus its newline', async () => {
    await start();
    const pending = runtime
      .request('turn/interrupt', ids)
      .catch((error: unknown) => error);
    await flush();
    const pendingId = runtime['nextId'];
    const timers = jest.getTimerCount();
    const id = pendingId + 1;
    const method = 'turn/start';
    // The input alone fits easily. Count escaped text and UTF-8 bytes, then
    // fill the rest of the serialized frame with ASCII schema metadata.
    const params = (size: number) => ({
      threadId: 'thread',
      input: [{ type: 'text' as const, text: 'café\n' }],
      outputSchema: { type: 'string', description: 'x'.repeat(size) },
    });
    const overhead = Buffer.byteLength(
      JSON.stringify({ id, method, params: params(0) }),
    );
    const padding = CODEX_OUTBOUND_FRAME_BYTES - overhead;
    // Measure the actual pipe write without parsing a second large JSON copy.
    const writes: { length: number; lastByte: number | undefined }[] = [];
    jest
      .spyOn(child.stdin, '_write')
      .mockImplementation((bytes: Buffer, _encoding, done) => {
        writes.push({ length: bytes.length, lastByte: bytes.at(-1) });
        done();
      });
    logger.debug.mockClear();
    logger.warn.mockClear();
    const refused = runtime.request(method, params(padding + 1));
    await expect(refused).rejects.toBeInstanceOf(CodexTurnTooLargeError);
    await expect(refused).rejects.toMatchObject({
      reason: 'frame',
      limitBytes: CODEX_OUTBOUND_FRAME_BYTES,
    });
    expect(writes).toEqual([]);
    expect(runtime['nextId']).toBe(pendingId);
    expect([...runtime['pending'].keys()]).toEqual([pendingId]);
    expect(jest.getTimerCount()).toBe(timers);
    expect(logger.debug).not.toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls).length).toBeLessThan(512);
    expect(logger.warn.mock.calls).toStrictEqual([
      [
        'Codex turn refused',
        {
          method,
          stage: 'frame',
          byteSize: CODEX_OUTBOUND_FRAME_BYTES + 1,
          limitBytes: CODEX_OUTBOUND_FRAME_BYTES,
          category: 'frame-too-large',
        },
      ],
    ]);

    child.send({ id: pendingId, result: {} });
    await expect(pending).resolves.toEqual({});
    const accepted = runtime.request(method, params(padding));
    child.send({
      id,
      result: {
        turn: { id: 'turn', status: 'inProgress', items: [], error: null },
      },
    });
    await expect(accepted).resolves.toMatchObject({ turn: { id: 'turn' } });
    await flush();
    expect(writes).toEqual([
      { length: CODEX_OUTBOUND_FRAME_BYTES + 1, lastByte: 10 },
    ]);
  });

  it('treats a failed stdin write as fatal and never retries the turn', async () => {
    await start();
    await flush();
    const write = jest
      .spyOn(child.stdin, '_write')
      .mockImplementationOnce((_bytes, _encoding, done) =>
        done(new Error('synthetic pipe failure')),
      );
    const send = () =>
      runtime.request('turn/start', {
        threadId: 'thread',
        input: [{ type: 'text', text: 'send once' }],
      });
    const rejected = expect(send()).rejects.toBeInstanceOf(
      CodexProcessFailureError,
    );
    await flush();
    await rejected;
    await expect(send()).rejects.toBeInstanceOf(CodexProcessFailureError);
    expect(write).toHaveBeenCalledTimes(1);
    expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('validates server requests and responses and uses the five minute approval deadline', async () => {
    await start();
    onRequest.mockImplementation(() => new Promise(() => undefined));
    child.send(approval);
    await flush();
    const signal = onRequest.mock.calls[0][1];
    jest.advanceTimersByTime(299_999);
    expect(signal.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(signal.aborted).toBe(true);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('sends a validated approval response and cancels its timer', async () => {
    await start();
    child.send(approval);
    await flush();
    expect(child.frames.at(-1)).toEqual({
      id: 'approval',
      result: { decision: 'decline' },
    });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not send invalid approval output or a late response after close', async () => {
    await start();
    let answer: ((value: unknown) => void) | undefined;
    onRequest.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    );
    child.send(approval);
    await flush();
    void runtime.close();
    expect(onRequest.mock.calls[0][1].aborted).toBe(true);
    answer?.({ decision: 'accept' });
    await flush();
    expect(child.frames).toHaveLength(2);
  });

  it('fails closed on invalid approval handler results', async () => {
    await start();
    onRequest.mockResolvedValue({ decision: 'secret-invalid' });
    child.send(approval);
    await flush();
    expect(child.frames).toHaveLength(2);
    expect(child.stdin.writableEnded).toBe(true);
  });

  it('double close stops sends, waits one second, kills once and releases without stdio close', async () => {
    await start();
    const closing = runtime.close();
    expect(runtime.close()).toBe(closing);
    expect(runtime.dispose()).toBe(closing);
    let settled = false;
    void closing.then(() => {
      settled = true;
    });
    await expect(runtime.request('turn/interrupt', ids)).rejects.toThrow(
      'closed',
    );
    jest.advanceTimersByTime(999);
    expect(child.kill).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    if (process.platform === 'win32')
      expect(killProcessTree).toHaveBeenCalledTimes(1);
    else expect(child.kill).toHaveBeenCalledTimes(1);
    child.emit('exit', 0, null);
    await flush();
    expect(settled).toBe(true);
    child.finish();
    await closing;
    expect(settled).toBe(true);
  });

  it('delivers terminal-before-exit without treating the terminal notification as child exit', async () => {
    await start();
    const terminal = {
      method: 'turn/completed',
      params: {
        threadId: 'thread',
        turn: { id: 'turn', items: [], status: 'completed' },
      },
    };
    child.send(terminal);
    expect(onNotification).toHaveBeenCalledWith(terminal);
    expect(child.stdin.writableEnded).toBe(false);
    child.emit('exit', 0, null);
    expect(child.stdin.writableEnded).toBe(true);
    child.finish();
    await runtime.close();
  });

  it('aborts active generations and refuses pre-aborted starts', async () => {
    const controller = new AbortController();
    const starting = runtime.start(controller.signal);
    child.send({ id: 1, result: initializeResult });
    await starting;
    controller.abort();
    expect(child.stdin.writableEnded).toBe(true);
    const other = new CodexAppServerProcess(spawner, executable, profile, {
      onNotification,
      onRequest,
    });
    await expect(other.start(controller.signal)).rejects.toThrow(
      'initialization failed',
    );
    expect(spawner.spawnProcess).toHaveBeenCalledTimes(1);
  });
});
