import type { SessionId } from '@ptah-extension/shared';
import {
  CARRY_OVER_CHANGED_FILES_MAX,
  CARRY_OVER_GIT_FACTS_TIMEOUT_MS,
  readCarryOverHostFacts,
} from './chat-carry-over-host-facts';

const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const FOLDER = '/work/app';

function sources(getGitInfo?: () => Promise<unknown>, queryWorkspace?: () => unknown) {
  return {
    git: getGitInfo && ({ getGitInfo: jest.fn(getGitInfo) } as never),
    organization: queryWorkspace && ({ queryWorkspace: jest.fn(queryWorkspace) } as never),
    onFailure: jest.fn(),
  };
}
const info = (paths: string[], extra = {}) => ({
  isGitRepo: true,
  branch: { branch: 'feat/x', upstream: null, ahead: 0, behind: 0 },
  files: paths.map((path) => ({ path })),
  ...extra,
});
const read = (from: ReturnType<typeof sources>) =>
  readCarryOverHostFacts(from, SESSION_ID, FOLDER);

describe('readCarryOverHostFacts', () => {
  it('reads the branch, the changed files once each, and the primary task', async () => {
    const paths = Array.from({ length: 30 }, (_, i) => `f${i}.ts`);
    await expect(read(sources(
      async () => info([...paths, 'f0.ts']),
      () => new Map([[SESSION_ID, { tasks: [
        { taskId: 'TASK_1', role: 'related' },
        { taskId: 'TASK_2', role: 'primary' },
      ] }]]),
    ))).resolves.toEqual({
      folder: FOLDER,
      branch: 'feat/x',
      changedFiles: { total: 30, paths: paths.slice(0, CARRY_OVER_CHANGED_FILES_MAX) },
      linkedTask: 'TASK_2',
    });
  });

  it.each([
    ['no sources', sources()],
    ['a folder outside git', sources(async () => info([], { isGitRepo: false }), () => new Map())],
    ['an unreadable status', sources(async () => info([], { statusUnavailable: 'timeout' }))],
  ])('has only the folder with %s', async (_label, from) => {
    await expect(read(from)).resolves.toEqual({ folder: FOLDER });
    expect(from.onFailure).not.toHaveBeenCalled();
  });

  it('reports failing sources and still resolves', async () => {
    const from = sources(
      () => Promise.reject(new Error('git')),
      () => { throw new Error('db'); },
    );
    await expect(read(from)).resolves.toEqual({ folder: FOLDER });
    expect(from.onFailure.mock.calls.map(([fact]) => fact)).toEqual(['linked task', 'git facts']);
  });

  it('does not wait for a hanging git', async () => {
    jest.useFakeTimers();
    try {
      const from = sources(() => new Promise(() => undefined));
      const pending = read(from);
      await jest.advanceTimersByTimeAsync(CARRY_OVER_GIT_FACTS_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ folder: FOLDER });
      expect(from.onFailure).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
