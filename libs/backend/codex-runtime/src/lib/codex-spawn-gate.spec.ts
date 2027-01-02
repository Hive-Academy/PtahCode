/**
 * The host spawn gate: every process that CodexRuntime spawns (a context
 * open, which also serves a model catalog read, and a history read) runs the
 * bound check first, and a refusal spawns nothing. The spawner here never
 * returns a child, so no process or protocol is faked.
 */
import { realpathSync } from 'node:fs';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { CodexRuntime } from './codex-runtime';
import type { CodexRuntimeOptions } from './codex-context';
import {
  assertCodexSpawnAllowed,
  bindCodexSpawnGate,
} from './codex-spawn-gate';
import type {
  CodexExecutionProfile,
  CodexThreadIdentity,
} from './codex-runtime.types';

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

const identity: CodexThreadIdentity = {
  contextId: profile.contextId,
  normalizedHome: profile.normalizedHome,
  workspaceId: profile.workspaceId,
  providerId: 'codex',
  threadId: 'thread-1',
  processGeneration: 1,
  profileFingerprint: profile.profileFingerprint,
} as CodexThreadIdentity;

function setup() {
  const spawnProcess = jest.fn((): SpawnedProcessHandle => {
    throw new Error('no process in this test');
  });
  const options: CodexRuntimeOptions = {
    spawner: { spawnProcess },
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
    logger: {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    },
  };
  return { runtime: new CodexRuntime(options), spawnProcess };
}

describe('Codex spawn gate', () => {
  let release: () => void = () => undefined;
  afterEach(() => release());

  it('passes with no check bound, and a released check no longer runs', () => {
    expect(() => assertCodexSpawnAllowed()).not.toThrow();
    const check = jest.fn(() => {
      throw new Error('refused');
    });
    release = bindCodexSpawnGate(check);
    expect(() => assertCodexSpawnAllowed()).toThrow('refused');
    release();
    expect(() => assertCodexSpawnAllowed()).not.toThrow();
  });

  it('does not let a stale release unbind a newer check', () => {
    const staleRelease = bindCodexSpawnGate(() => undefined);
    release = bindCodexSpawnGate(() => {
      throw new Error('newer');
    });
    staleRelease();
    expect(() => assertCodexSpawnAllowed()).toThrow('newer');
  });

  it('refuses a context open (and so a catalog read) while the check refuses', async () => {
    const { runtime, spawnProcess } = setup();
    release = bindCodexSpawnGate(() => {
      throw new Error('refused');
    });
    await expect(runtime.open(profile)).rejects.toBeDefined();
    expect(spawnProcess).not.toHaveBeenCalled();
    await runtime.close();
  });

  it('refuses a history read while the check refuses', async () => {
    const { runtime, spawnProcess } = setup();
    release = bindCodexSpawnGate(() => {
      throw new Error('refused');
    });
    await expect(runtime.readHistory(profile, identity)).rejects.toBeDefined();
    expect(spawnProcess).not.toHaveBeenCalled();
    await runtime.close();
  });

  it('reaches the spawner for both reads when the check passes', async () => {
    const { runtime, spawnProcess } = setup();
    release = bindCodexSpawnGate(() => undefined);
    await expect(runtime.open(profile)).rejects.toBeDefined();
    await expect(runtime.readHistory(profile, identity)).rejects.toBeDefined();
    expect(spawnProcess).toHaveBeenCalledTimes(2);
    await runtime.close();
  });
});
