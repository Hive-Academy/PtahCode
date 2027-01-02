import type { SessionId } from '@ptah-extension/shared';
import {
  CARRY_OVER_ACTIVITY_TIMEOUT_MS,
  CARRY_OVER_CHANGED_FILES_MAX,
  CARRY_OVER_GIT_FACTS_TIMEOUT_MS,
  readCarryOverHostFacts,
} from './chat-carry-over-host-facts';

const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const FOLDER = '/work/app';

function sources(
  getGitInfo?: () => Promise<unknown>,
  queryWorkspace?: () => unknown,
) {
  return {
    git: getGitInfo && ({ getGitInfo: jest.fn(getGitInfo) } as never),
    organization:
      queryWorkspace && ({ queryWorkspace: jest.fn(queryWorkspace) } as never),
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
    await expect(
      read(
        sources(
          async () => info([...paths, 'f0.ts']),
          () =>
            new Map([
              [
                SESSION_ID,
                {
                  tasks: [
                    { taskId: 'TASK_1', role: 'related' },
                    { taskId: 'TASK_2', role: 'primary' },
                  ],
                },
              ],
            ]),
        ),
      ),
    ).resolves.toEqual({
      folder: FOLDER,
      branch: 'feat/x',
      changedFiles: {
        total: 30,
        paths: paths.slice(0, CARRY_OVER_CHANGED_FILES_MAX),
      },
      linkedTask: 'TASK_2',
    });
  });

  it.each([
    ['no sources', sources()],
    [
      'a folder outside git',
      sources(
        async () => info([], { isGitRepo: false }),
        () => new Map(),
      ),
    ],
    [
      'an unreadable status',
      sources(async () => info([], { statusUnavailable: 'timeout' })),
    ],
  ])('has only the folder with %s', async (_label, from) => {
    await expect(read(from)).resolves.toEqual({ folder: FOLDER });
    expect(from.onFailure).not.toHaveBeenCalled();
  });

  it('reports failing sources and still resolves', async () => {
    const from = sources(
      () => Promise.reject(new Error('git')),
      () => {
        throw new Error('db');
      },
    );
    await expect(read(from)).resolves.toEqual({ folder: FOLDER });
    expect(from.onFailure.mock.calls.map(([fact]) => fact)).toEqual([
      'linked task',
      'git facts',
    ]);
  });

  describe('activity', () => {
    const NOW = Date.UTC(2027, 0, 1, 21, 21);
    const OLD = NOW - 82 * 60_000;
    const chat = (sessionId: string, lastActiveAt: number) => ({
      sessionId,
      lastActiveAt,
    });
    function activity(
      get: () => Promise<unknown>,
      getForWorkspace: () => Promise<unknown> = async () => [],
    ) {
      const sessions = {
        get: jest.fn(get),
        getForWorkspace: jest.fn(getForWorkspace),
      };
      return { sessions, from: { ...sources(), sessions: sessions as never } };
    }

    beforeEach(() => jest.useFakeTimers({ now: NOW }));
    afterEach(() => jest.useRealTimers());

    it('counts the chats that worked after the old one, delegated ones included', async () => {
      const { sessions, from } = activity(
        async () => chat(SESSION_ID, OLD),
        async () => [
          chat('successor', NOW - 60_000),
          chat('other', OLD + 1),
          chat(SESSION_ID, NOW),
          chat('same time', OLD),
          chat('older', OLD - 1),
          chat('broken', Number.NaN),
          { ...chat('bot', NOW), sessionKind: 'bot' },
          { ...chat('old bot', NOW), botId: 'b1' },
        ],
      );
      await expect(read(from)).resolves.toEqual({
        folder: FOLDER,
        activity: {
          readAt: NOW,
          lastActiveAt: OLD,
          newerChats: { total: 2, lastActiveAt: NOW - 60_000 },
        },
      });
      // A handoff successor can be stored as a child.
      expect(sessions.getForWorkspace).toHaveBeenCalledWith(FOLDER, true);
    });

    it('has only the age when no other chat worked since', async () => {
      const { from } = activity(async () => chat(SESSION_ID, OLD));
      await expect(read(from)).resolves.toEqual({
        folder: FOLDER,
        activity: { readAt: NOW, lastActiveAt: OLD },
      });
    });

    it.each([
      ['no record', null],
      ['no time', { sessionId: SESSION_ID }],
      ['a time that is no date', chat(SESSION_ID, 9e15)],
    ])('leaves the fact out with %s', async (_label, record) => {
      const { sessions, from } = activity(async () => record);
      await expect(read(from)).resolves.toEqual({ folder: FOLDER });
      expect(sessions.getForWorkspace).not.toHaveBeenCalled();
    });

    it('keeps the age and says the rest is unknown when the chat list fails or hangs', async () => {
      const failing = activity(
        async () => chat(SESSION_ID, OLD),
        () => Promise.reject(new Error('db')),
      ).from;
      const aged = {
        folder: FOLDER,
        activity: { readAt: NOW, lastActiveAt: OLD, newerChats: 'unknown' },
      };
      await expect(read(failing)).resolves.toEqual(aged);
      expect(failing.onFailure).toHaveBeenCalledWith(
        'chat activity',
        expect.any(Error),
      );

      const hanging = activity(
        async () => chat(SESSION_ID, OLD),
        () => new Promise(() => undefined),
      ).from;
      const pending = read(hanging);
      await jest.advanceTimersByTimeAsync(CARRY_OVER_ACTIVITY_TIMEOUT_MS);
      await expect(pending).resolves.toEqual(aged);
    });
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
