/**
 * CodexRuntime.open `beforeSpawn`: the check that the caller wants to hold at
 * the moment the App Server process spawns, after the runtime's own awaits.
 * The spawner here never returns a child, so no process or protocol is faked.
 */
import { realpathSync } from 'node:fs';
import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { CodexRuntime } from './codex-runtime';
import type { CodexRuntimeOptions } from './codex-context';
import type { CodexExecutionProfile } from './codex-runtime.types';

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

function setup(order: string[]) {
  const spawnProcess = jest.fn((): SpawnedProcessHandle => {
    order.push('spawn');
    throw new Error('no process in this test');
  });
  const options: CodexRuntimeOptions = {
    spawner: { spawnProcess },
    selectionSnapshot: {
      selectForOpen: jest.fn(async () => {
        order.push('select');
        return {
          selected: {
            path: realpathSync(process.execPath),
            version: '0.165.0',
            source: 'installed' as const,
            reason: 'Using installed Codex 0.165.0.',
          },
        };
      }),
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

describe('CodexRuntime.open beforeSpawn', () => {
  it('runs after executable selection and right before the process spawns', async () => {
    const order: string[] = [];
    const { runtime } = setup(order);
    await expect(
      runtime.open(profile, undefined, undefined, undefined, {
        beforeSpawn: () => {
          order.push('before');
        },
      }),
    ).rejects.toBeDefined();
    expect(order).toEqual(['select', 'before', 'spawn']);
    await runtime.close();
  });

  it('spawns no process when beforeSpawn refuses', async () => {
    const order: string[] = [];
    const { runtime, spawnProcess } = setup(order);
    await expect(
      runtime.open(profile, undefined, undefined, undefined, {
        beforeSpawn: () => {
          throw new Error('refused at spawn');
        },
      }),
    ).rejects.toBeDefined();
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(order).toEqual(['select']);
    await runtime.close();
  });

  it('spawns as before when no beforeSpawn is given', async () => {
    const order: string[] = [];
    const { runtime } = setup(order);
    await expect(runtime.open(profile)).rejects.toBeDefined();
    expect(order).toEqual(['select', 'spawn']);
    await runtime.close();
  });
});
