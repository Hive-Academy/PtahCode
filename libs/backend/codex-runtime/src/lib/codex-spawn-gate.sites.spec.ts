/**
 * Every Codex App Server site spawns through the host gate: the account
 * probe, the login client, the usage client of the registration, and the
 * history read. With a refusing check the spawner is never called, and the
 * refusal reaches the caller with its own code. The spawner never returns a
 * child, so no process or protocol is faked.
 */
import { container } from 'tsyringe';
import { realpathSync } from 'node:fs';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import {
  CodexAccountLoginClient,
  CodexAccountProbe,
  CodexAccountUsageClient,
  CodexRuntime,
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
  isCodexSpawnRefusal,
  registerCodexRuntime,
  type CodexExecutionProfile,
  type CodexRuntimeRegistrationPorts,
} from '../index';
import { buildCodexAccountProbeProfile } from './codex-account-probe';
import { CodexAppServerProcess } from './codex-app-server-process';
import type { CodexRuntimeOptions } from './codex-context';
import type { CodexThreadIdentity } from './codex-runtime.types';

/** The refusal of the desktop grant guard has this shape. */
class GrantRefusal extends Error {
  readonly errorCode = 'DESKTOP_GRANT_ACTIVE';
}

const home = process.platform === 'win32' ? 'C:\\home\\codex' : '/home/codex';
const executable = {
  path: realpathSync(process.execPath),
  version: '0.165.0',
  source: 'installed' as const,
  reason: 'Using installed Codex 0.165.0.',
};
const profile: CodexExecutionProfile = {
  contextId: 'chat',
  consumer: 'chat',
  normalizedHome: home,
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
const identity = {
  contextId: profile.contextId,
  normalizedHome: home,
  workspaceId: profile.workspaceId,
  providerId: 'codex',
  threadId: 'thread-1',
  processGeneration: 1,
  profileFingerprint: profile.profileFingerprint,
} as CodexThreadIdentity;
const handlers = {
  onNotification: jest.fn(),
  onRequest: jest.fn(async () => undefined),
};

function logger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function spawner() {
  const spawnProcess = jest.fn((): SpawnedProcessHandle => {
    throw new Error('no process in this test');
  });
  return { spawnProcess, spawner: { spawnProcess } };
}

describe('Codex spawn gate sites', () => {
  let refusal: GrantRefusal | undefined;
  let release: () => void = () => undefined;
  const refuse = (): void => {
    release();
    release = bindCodexSpawnGate(() => {
      refusal = new GrantRefusal('desktop grant active');
      throw refusal;
    });
  };
  const allow = (): void => {
    release();
    release = bindCodexSpawnGate(() => undefined);
  };
  afterEach(() => {
    release();
    release = () => undefined;
    refusal = undefined;
  });

  it('marks only the error that the bound check threw', () => {
    refuse();
    let thrown: unknown;
    try {
      assertCodexSpawnAllowed();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(refusal);
    expect(isCodexSpawnRefusal(thrown)).toBe(true);
    expect(isCodexSpawnRefusal(new GrantRefusal('other'))).toBe(false);
    expect(isCodexSpawnRefusal('text')).toBe(false);
  });

  describe('account probe', () => {
    const probe = (spawn: ReturnType<typeof spawner>) =>
      CodexAccountProbe.forHost({
        spawner: spawn.spawner,
        executable: async () => executable,
        profileForHome: buildCodexAccountProbeProfile,
        logger: logger(),
      }).probe(home, { refresh: true });

    it('never spawns while the check refuses, and reports the refusal as its own', async () => {
      const spawn = spawner();
      refuse();
      const result = await probe(spawn);
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
      expect(result).toMatchObject({ status: 'unavailable', stage: 'start' });
      expect(result).toHaveProperty('refusal', refusal);
    });

    it('does not report a refusal for another start failure', async () => {
      const spawn = spawner();
      allow();
      const result = await probe(spawn);
      expect(result).toMatchObject({ status: 'unavailable', stage: 'start' });
      expect(result).not.toHaveProperty('refusal');
    });

    it('spawns when the check passes', async () => {
      const spawn = spawner();
      allow();
      await probe(spawn);
      expect(spawn.spawnProcess).toHaveBeenCalledTimes(1);
    });
  });

  describe('login client', () => {
    const login = (spawn: ReturnType<typeof spawner>) =>
      CodexAccountLoginClient.forHost({
        spawner: spawn.spawner,
        executable: async () => executable,
        logger: logger(),
      }).loginWithApiKey(home, 'invented-key');

    it('never spawns while the check refuses', async () => {
      const spawn = spawner();
      refuse();
      await expect(login(spawn)).resolves.toMatchObject({ ok: false });
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
    });

    it('spawns when the check passes', async () => {
      const spawn = spawner();
      allow();
      await expect(login(spawn)).resolves.toMatchObject({ ok: false });
      expect(spawn.spawnProcess).toHaveBeenCalledTimes(1);
    });
  });

  describe('usage client of the registration', () => {
    async function start(spawn: ReturnType<typeof spawner>) {
      const scope = container.createChildContainer();
      const original = CodexAccountUsageClient.fromProfiles;
      let create:
        Parameters<typeof CodexAccountUsageClient.fromProfiles>[2] | undefined;
      const spy = jest
        .spyOn(CodexAccountUsageClient, 'fromProfiles')
        .mockImplementation((auth, profileForHome, factory, now) => {
          create = factory;
          return original(auth, profileForHome, factory, now);
        });
      const ports: CodexRuntimeRegistrationPorts = {
        spawner: spawn.spawner,
        selectionSnapshot: {
          selectForOpen: jest.fn(async () => ({ selected: executable })),
          current: jest.fn(() => undefined),
          markUnsupported: jest.fn(),
          activateFallback: jest.fn(async () => {
            throw new Error('No fallback');
          }),
        },
        store: { persist: jest.fn(), markInactive: jest.fn(), read: jest.fn() },
        sink: { request: jest.fn() },
        clock: { now: jest.fn(() => 1), setTimeout: jest.fn() },
        logger: logger(),
        usage: {
          auth: {
            isAuthenticated: jest.fn(),
            getUsageEligibility: jest.fn(),
            watch: jest.fn(),
          },
          profileForHome: jest.fn(() => ({ ...profile, consumer: 'usage' })),
        },
      };
      try {
        registerCodexRuntime(scope, ports);
        const client = scope.resolve(CodexAccountUsageClient);
        const child = create?.({ ...profile, consumer: 'usage' }, handlers);
        expect(child).toBeInstanceOf(CodexAppServerProcess);
        const result = await child?.start().then(
          () => undefined,
          (error: unknown) => error,
        );
        await child?.close();
        await client?.close();
        return result;
      } finally {
        spy.mockRestore();
        await scope.dispose();
      }
    }

    it('never spawns while the check refuses, and keeps the refusal', async () => {
      const spawn = spawner();
      refuse();
      const error = await start(spawn);
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
      expect(error).toBe(refusal);
    });

    it('spawns when the check passes', async () => {
      const spawn = spawner();
      allow();
      await start(spawn);
      expect(spawn.spawnProcess).toHaveBeenCalledTimes(1);
    });
  });

  describe('refusal code', () => {
    it('reaches the caller of a Codex (API) process, not an unsupported-provider error', async () => {
      const spawn = spawner();
      refuse();
      const process = new CodexAppServerProcess(
        spawn.spawner,
        { ...executable, version: '0.177.3' },
        { ...profile, providerId: 'codex-api' },
        handlers,
        logger(),
        undefined,
        undefined,
        {
          revision: 1,
          materializeEnv: () => ({ PTAH_CODEX_API_KEY: 'invented' }),
        },
      );
      const error: unknown = await process.start().then(
        () => undefined,
        (failure: unknown) => failure,
      );
      await process.close();
      expect(error).toBe(refusal);
      expect(error).toMatchObject({ errorCode: 'DESKTOP_GRANT_ACTIVE' });
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
    });

    it('reaches the caller of a history read, not a process failure', async () => {
      const spawn = spawner();
      refuse();
      const options: CodexRuntimeOptions = {
        spawner: spawn.spawner,
        selectionSnapshot: {
          selectForOpen: jest.fn(async () => ({ selected: executable })),
          current: jest.fn(() => undefined),
          markUnsupported: jest.fn(),
          activateFallback: jest.fn(async () => {
            throw new Error('No fallback');
          }),
        },
        store: {
          persist: jest.fn(async () => undefined),
          markInactive: jest.fn(async () => undefined),
          read: async () => undefined,
        },
        sink: { request: jest.fn(async () => 'decline' as const) },
        clock: {
          now: Date.now,
          setTimeout: (callback, delay) => {
            const timer = setTimeout(callback, delay);
            return { dispose: () => clearTimeout(timer) };
          },
        },
        logger: logger(),
      };
      const runtime = new CodexRuntime(options);
      const error: unknown = await runtime.readHistory(profile, identity).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      await runtime.close();
      expect(error).toBe(refusal);
      expect(error).toMatchObject({ errorCode: 'DESKTOP_GRANT_ACTIVE' });
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
    });

    it('reaches the caller of a context open', async () => {
      const spawn = spawner();
      refuse();
      const runtime = new CodexRuntime({
        spawner: spawn.spawner,
        selectionSnapshot: {
          selectForOpen: jest.fn(async () => ({ selected: executable })),
          current: jest.fn(() => undefined),
          markUnsupported: jest.fn(),
          activateFallback: jest.fn(async () => {
            throw new Error('No fallback');
          }),
        },
        store: {
          persist: jest.fn(async () => undefined),
          markInactive: jest.fn(async () => undefined),
          read: async () => undefined,
        },
        sink: { request: jest.fn(async () => 'decline' as const) },
        clock: {
          now: Date.now,
          setTimeout: (callback, delay) => {
            const timer = setTimeout(callback, delay);
            return { dispose: () => clearTimeout(timer) };
          },
        },
        logger: logger(),
      });
      const error: unknown = await runtime.open(profile).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      await runtime.close();
      expect(error).toBe(refusal);
      expect(spawn.spawnProcess).not.toHaveBeenCalled();
    });
  });
});
