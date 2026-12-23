import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runWorkerCommand, type CommandIo } from './dispatch';
import type { WorkerPaths } from '@ptah-extension/worker-runtime';

const paths: WorkerPaths = {
  directory: '/tmp/worker-host-test',
  workspaces: '/tmp/worker-host-test/workspaces',
  tokens: '/tmp/worker-host-test/tokens',
  adminKey: '/tmp/worker-host-test/admin',
  endpoint: '/tmp/worker-host-test/endpoint',
  events: '/tmp/worker-host-test/events',
};

jest.mock('./commands/admin-client', () => ({
  adminCall: jest.fn(async () => ({ ready: true })),
}));
jest.mock('./commands/grants', () => ({
  grantsCommand: jest.fn(async () => []),
}));

jest.mock('@ptah-extension/platform-core', () => {
  const state = { id: '' };
  return {
    ...jest.requireActual<typeof import('@ptah-extension/platform-core')>(
      '@ptah-extension/platform-core',
    ),
    KernelSessionDriverLock: class {
      async acquire(id: string) {
        state.id = id;
        return { ok: true, nonce: 'n' };
      }
      async dispose() {
        return undefined;
      }
    },
    listLocalDriverLocks: jest.fn(async () => [
      { ok: true, locks: [{ sessionId: state.id }] },
    ]),
    requestRelease: jest.fn(async () => 'released'),
  };
});

function output(): { io: CommandIo; stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
      isTty: false,
      confirm: async () => false,
    },
    stdout,
    stderr,
  };
}

describe('worker command dispatch', () => {
  beforeAll(async () => {
    await import('@ptah-extension/platform-core');
    await import('@ptah-extension/worker-runtime');
  }, 180_000);

  it.each([
    ['status', ['status', '--json'], { ready: true }],
    [
      'workspace add',
      ['workspace', 'add', '/tmp/project', '--json'],
      { ready: true },
    ],
    [
      'workspace remove',
      ['workspace', 'remove', '/tmp/project', '--json'],
      { ready: true },
    ],
    ['grants', ['grants', '--json'], []],
    ['grants add', ['grants', 'add', 'token-1', 'workspace-1', '--json'], []],
    ['grants revoke', ['grants', 'revoke', 'token-1', '--json'], []],
  ])('%s emits one JSON line', async (_name, args, expected) => {
    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(args as string[], io, paths)).toBe(0);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0])).toEqual(expected);
    expect(stderr).toEqual([]);
  });

  it('lists registered workspaces as a bare JSON array without calling admin', async () => {
    const { adminCall } = await import('./commands/admin-client');
    jest.mocked(adminCall).mockClear();
    const directory = await mkdtemp(join(tmpdir(), 'worker-host-dispatch-'));
    try {
      const registryPaths = {
        ...paths,
        directory,
        workspaces: join(directory, 'workspaces'),
      };
      const workspaces = [
        {
          workspaceId: 'ws_0123456789ab',
          name: 'project',
          path: '/tmp/project',
        },
      ];
      await writeFile(registryPaths.workspaces, JSON.stringify(workspaces));

      const { io, stdout, stderr } = output();
      const exitCode = await runWorkerCommand(
        ['workspace', 'list', '--json'],
        io,
        registryPaths,
      );
      expect(stderr).toEqual([]);
      expect(exitCode).toBe(0);
      expect(stdout).toHaveLength(1);
      expect(JSON.parse(stdout[0])).toEqual(workspaces);
      expect(adminCall).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    {
      name: 'repeated workspace IDs and explicit TTL',
      args: [
        '--workspace',
        'ws_0123456789ab',
        '--workspace',
        'ws_abcdef012345',
        '--ttl',
        '600',
      ],
      input: {
        ttlSeconds: 600,
        workspaces: ['ws_0123456789ab', 'ws_abcdef012345'],
      },
    },
    {
      name: 'a standalone workspace path and default TTL',
      args: ['--workspace', '/tmp/project with spaces'],
      input: { ttlSeconds: 300, workspaces: ['/tmp/project with spaces'] },
    },
    {
      name: 'no workspace selection and default TTL',
      args: [],
      input: { ttlSeconds: 300 },
    },
  ])('passes $name to pairing', async ({ args, input }) => {
    const { adminCall } = await import('./commands/admin-client');
    const pairing = { code: 'PAIR', expiresAt: 1_000_000, workspaces: [] };
    jest.mocked(adminCall).mockClear().mockResolvedValueOnce(pairing);
    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(['pair', ...args, '--json'], io, paths)).toBe(
      0,
    );
    expect(adminCall).toHaveBeenCalledTimes(1);
    expect(adminCall).toHaveBeenCalledWith(paths, 'admin.pairing.open', input);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0])).toEqual(pairing);
    expect(stderr).toEqual([]);
  });

  it('emits one JSON line for a successful lock self-test', async () => {
    const { io, stdout, stderr } = output();
    expect(
      await runWorkerCommand(['locks', '--self-test', '--json'], io, undefined),
    ).toBe(0);
    expect(stdout).toHaveLength(1);
    expect(JSON.parse(stdout[0])).toEqual({ ok: true });
    expect(stderr).toEqual([]);
  });

  it('emits one JSON line for locks listing and release', async () => {
    const listed = output();
    expect(await runWorkerCommand(['locks', '--json'], listed.io)).toBe(0);
    expect(listed.stdout).toHaveLength(1);
    expect(JSON.parse(listed.stdout[0])).toEqual([
      { ok: true, locks: [{ sessionId: expect.any(String) }] },
    ]);
    expect(listed.stderr).toEqual([]);

    const released = output();
    expect(
      await runWorkerCommand(
        ['locks', 'release', 'session-1', '--yes', '--json'],
        released.io,
      ),
    ).toBe(0);
    expect(released.stdout).toHaveLength(1);
    expect(JSON.parse(released.stdout[0])).toEqual({
      sessionId: 'session-1',
      result: 'released',
    });
    expect(released.stderr).toEqual([]);
  });

  it('refuses non-TTY release without --yes, with only stderr output', async () => {
    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(['locks', 'release', 'session-1'], io)).toBe(
      1,
    );
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([expect.stringContaining('--yes')]);
  });

  it('reports an in-use lock release as a failure', async () => {
    const { requestRelease } = await import('@ptah-extension/platform-core');
    jest.mocked(requestRelease).mockResolvedValueOnce('in-use');
    const { io, stdout, stderr } = output();
    expect(
      await runWorkerCommand(['locks', 'release', 'session-1', '--yes'], io),
    ).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual(['Lock release in-use']);
  });

  it('passes grants revoke its token ID and refuses extra arguments', async () => {
    const { grantsCommand } = await import('./commands/grants');
    expect(
      await runWorkerCommand(
        ['grants', 'revoke', 'token-1'],
        output().io,
        paths,
      ),
    ).toBe(0);
    expect(grantsCommand).toHaveBeenLastCalledWith(paths, 'revoke', 'token-1');
    const { io, stdout, stderr } = output();
    expect(
      await runWorkerCommand(
        ['grants', 'revoke', 'a', 'b', '--json'],
        io,
        paths,
      ),
    ).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual(['Usage: grants revoke <tokenId> [--json]']);
  });

  it('returns non-zero for an invalid command', async () => {
    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(['invalid'], io)).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toHaveLength(1);
  });

  it('reports a stopped service on stderr with a non-zero exit', async () => {
    const { adminCall } = await import('./commands/admin-client');
    jest
      .mocked(adminCall)
      .mockRejectedValueOnce(new Error('worker service is not running'));
    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(['status', '--json'], io, paths)).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual(['worker service is not running']);
  });

  it.each([
    [
      'locks release --force',
      ['locks', 'release', 'session-1', '--yes', '--force'],
      '--force',
    ],
    ['status --work', ['status', '--work', 'w1'], '--work'],
    [
      'grants revoke --generation',
      ['grants', 'revoke', 'token-1', '--generation', '1'],
      '--generation',
    ],
    ['pair --force', ['pair', '--force'], '--force'],
    ['workspace list --work', ['workspace', 'list', '--work', 'w1'], '--work'],
  ])('rejects work-only flag on %s', async (_label, args, flag) => {
    const { adminCall } = await import('./commands/admin-client');
    const { grantsCommand } = await import('./commands/grants');
    const { requestRelease } = await import('@ptah-extension/platform-core');
    jest.mocked(adminCall).mockClear();
    jest.mocked(grantsCommand).mockClear();
    jest.mocked(requestRelease).mockClear();

    const { io, stdout, stderr } = output();
    expect(await runWorkerCommand(args as string[], io, paths)).toBe(1);
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([expect.stringContaining(flag)]);
    expect(adminCall).not.toHaveBeenCalled();
    expect(grantsCommand).not.toHaveBeenCalled();
    expect(requestRelease).not.toHaveBeenCalled();
  });

  it('dispatches serve without remoteEngine', async () => {
    const serveModule = await import('./commands/serve');
    const serveSpy = jest
      .spyOn(serveModule, 'serveCommand')
      .mockResolvedValueOnce(undefined);
    try {
      const { io, stdout, stderr } = output();
      expect(
        await runWorkerCommand(
          ['serve', '--port', '41874', '--max-active-turns', '2'],
          io,
          paths,
        ),
      ).toBe(0);
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([]);
      expect(serveSpy).toHaveBeenCalledTimes(1);
      const passed = serveSpy.mock.calls[0][0];
      expect(passed).toMatchObject({
        paths,
        port: 41874,
        maxActiveTurns: 2,
      });
      expect(passed.remoteEngine).toBeUndefined();
    } finally {
      serveSpy.mockRestore();
    }
  });
});
