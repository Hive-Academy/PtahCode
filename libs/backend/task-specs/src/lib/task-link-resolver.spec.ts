/**
 * `TaskLinkResolver` — where a session's linked task folder lives
 * (TASK_2026_2412 Comp 18, acceptance 0f-S1.1, S1.2, S1.4, S1.5, S1.6, N2).
 *
 * Both collaborators are fakes: the open root's index answers with a fixed
 * task list, and the visibility port with a fixed worktree scan. Every vector
 * asserts the lookup value, because "not missing" and "resolved" differ.
 */
import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { container as rootContainer } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { TaskLinkResolver } from './task-link-resolver';
import { pathIdentity } from './canonical-path';
import {
  TASK_FOLDER_VISIBILITY_TOKEN,
  type ITaskFolderVisibility,
  type WorktreeTaskFolderEntry,
  type WorktreeTaskFolders,
} from './task-folder-visibility.port';
import type { TaskIndexService } from './task-index.service';
import { TASK_SPECS_TOKENS } from './di/tokens';

const MAIN = '/repo/main';
const WT_A = '/repo/worktrees/a';
const WT_B = '/repo/worktrees/b';
const HYGIENE = '/repo/worktrees/hygiene';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function worktree(
  path: string,
  branch: string | null,
  folderNames: string[],
): WorktreeTaskFolderEntry {
  return { path, branch, isMain: false, folderNames };
}

function makeResolver(options: {
  mainIds?: string[];
  excluded?: string[];
  indexThrows?: boolean;
  described?: WorktreeTaskFolders;
  verifyTaskRootRegistration?: ITaskFolderVisibility['verifyTaskRootRegistration'];
}) {
  const list = jest.fn(async () => {
    if (options.indexThrows) throw new Error('index offline');
    return {
      tasks: (options.mainIds ?? []).map((id) => ({ id }) as TaskSpecSummary),
      excluded: (options.excluded ?? []).map((folderName) => ({ folderName })),
    };
  });
  const describeWorktrees = jest.fn(
    async (): Promise<WorktreeTaskFolders> =>
      ({ fromCache: true, ...(options.described ?? { listed: true, worktrees: [] }) }),
  );
  const visibility: ITaskFolderVisibility = {
    listBeyondWorkspace: jest.fn(async () => []),
    describeWorktrees,
    verifyTaskRootRegistration: options.verifyTaskRootRegistration,
  };
  const logger = makeLogger();
  const resolver = new TaskLinkResolver(
    { list } as unknown as Pick<TaskIndexService, 'list'>,
    visibility,
    logger,
  );
  return { resolver, list, describeWorktrees, logger };
}

describe('TaskLinkResolver', () => {
  it('does not read local task IDs from a removed workspace listed as main', async () => {
    const verifyTaskRootRegistration = jest.fn().mockResolvedValue('removed');
    const { resolver, list, describeWorktrees } = makeResolver({
      mainIds: ['TASK_1'], verifyTaskRootRegistration,
    });
    const lookup = await resolver.resolve(MAIN, [{ taskId: 'TASK_1', sessionWorktreePath: MAIN }]);
    expect(lookup('TASK_1', MAIN)).toBeUndefined();
    expect(verifyTaskRootRegistration).toHaveBeenCalledWith(MAIN, [MAIN]);
    expect(list).not.toHaveBeenCalled();
    expect(describeWorktrees).not.toHaveBeenCalled();
  });

  it('reuses a fresh inventory for every link on the page', async () => {
    const { resolver, describeWorktrees } = makeResolver({
      described: {
        listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])], fromCache: false,
      },
    });
    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: WT_A },
      { taskId: 'TASK_2', sessionWorktreePath: WT_A },
    ]);
    expect(lookup('TASK_1', WT_A)).toMatchObject({ root: WT_A, resolvedFrom: 'worktree' });
    expect(lookup('TASK_2', WT_A)).toEqual({ missing: true, searchedWorktrees: 1 });
    expect(describeWorktrees).toHaveBeenCalledTimes(1);
  });

  it('publishes a canonical sibling root only while registration can be confirmed', async () => {
    const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'task-link-admission-')));
    try {
      const sibling = path.join(base, 'sibling');
      const alias = path.join(base, 'alias');
      mkdirSync(sibling);
      symlinkSync(sibling, alias, process.platform === 'win32' ? 'junction' : 'dir');
      let registered = true;
      const { resolver } = makeResolver({
        described: { listed: true, worktrees: [worktree(alias, 'feat/a', ['TASK_1'])] },
        verifyTaskRootRegistration: async candidate =>
          candidate === MAIN ? 'ordinary' : registered ? 'registered' : 'removed',
      });
      const links = [{ taskId: 'TASK_1', sessionWorktreePath: sibling }];
      const available = await resolver.resolve(MAIN, links, { refresh: true });
      expect(available('TASK_1', sibling)).toMatchObject({ root: pathIdentity(sibling) });
      registered = false;
      const removed = await resolver.resolve(MAIN, links, { refresh: true });
      expect(removed('TASK_1', sibling)).toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('S1.1: resolves a task that exists only in the session worktree', async () => {
    const { resolver } = makeResolver({
      mainIds: [],
      described: {
        listed: true,
        worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_1', WT_A)).toEqual({
      resolvedFrom: 'worktree',
      root: WT_A,
      branch: 'feat/a',
      searchedWorktrees: 1,
    });
  });

  // PR #1697 review: a session that ran in the open folder owns its copy.
  it('resolves to the open root when it is the session worktree and holds the task', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_1'],
      described: {
        listed: true,
        worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: MAIN },
    ]);

    expect(lookup('TASK_1', MAIN)).toEqual({
      resolvedFrom: 'main',
      root: MAIN,
      branch: null,
      searchedWorktrees: 1,
      otherWorktreeCount: 1,
      otherWorktrees: ['feat/a'],
    });
  });

  // PR #1697 review: an unreadable worktree was not searched.
  it('does not call a link missing when a worktree specs directory was unreadable', async () => {
    const { resolver } = makeResolver({
      mainIds: [],
      described: {
        listed: true,
        worktrees: [{ ...worktree(WT_A, 'feat/a', []), unreadable: true }],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_1', WT_A)).toBeUndefined();
  });

  it('prefers the session worktree over another worktree with the same folder', async () => {
    const { resolver } = makeResolver({
      described: {
        listed: true,
        worktrees: [
          worktree(WT_A, 'feat/a', ['TASK_1']),
          worktree(WT_B, 'feat/b', ['TASK_1']),
        ],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: WT_B },
    ]);

    expect(lookup('TASK_1', WT_B)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_B }),
    );
  });

  it('S1.2: finds the folder in another registered worktree when the session has none', async () => {
    const { resolver } = makeResolver({
      described: {
        listed: true,
        worktrees: [worktree(WT_A, 'feat/a', []), worktree(WT_B, 'feat/b', ['TASK_2'])],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_2', sessionWorktreePath: null },
      { taskId: 'TASK_2', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_2', null)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_B, branch: 'feat/b' }),
    );
    expect(lookup('TASK_2', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_B }),
    );
  });

  it('resolves from the open root when no worktree has the folder', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_3'],
      described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', [])] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_3', sessionWorktreePath: WT_A },
      { taskId: 'TASK_3', sessionWorktreePath: null },
      { taskId: 'TASK_3', sessionWorktreePath: MAIN },
    ]);

    const main = { resolvedFrom: 'main', root: MAIN, branch: null, searchedWorktrees: 1 };
    expect(lookup('TASK_3', WT_A)).toEqual(main);
    expect(lookup('TASK_3', null)).toEqual(main);
    expect(lookup('TASK_3', MAIN)).toEqual(main);
  });

  it('counts an excluded folder in the open root as present', async () => {
    const { resolver } = makeResolver({ excluded: ['TASK_BROKEN'] });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_BROKEN', sessionWorktreePath: null },
    ]);

    expect(lookup('TASK_BROKEN', null)).toEqual(
      expect.objectContaining({ resolvedFrom: 'main' }),
    );
  });

  it('S1.4: marks missing only when no candidate has the folder', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_OTHER'],
      described: {
        listed: true,
        worktrees: [worktree(WT_A, 'feat/a', ['TASK_X']), worktree(WT_B, 'feat/b', [])],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_GONE', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_GONE', WT_A)).toEqual({
      missing: true,
      searchedWorktrees: 2,
    });
  });

  it('S1.5: a removed session worktree resolves from main as main-worktree-removed', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_5'],
      described: { listed: true, worktrees: [worktree(WT_B, 'feat/b', [])] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_5', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_5', WT_A)).toEqual({
      resolvedFrom: 'main-worktree-removed',
      root: MAIN,
      branch: null,
      searchedWorktrees: 1,
    });
  });

  // PR #1703 review: a session worktree created after the cached listing is
  // not "removed"; one refresh finds it and its own copy answers.
  it('refreshes once before accepting main-worktree-removed for an unlisted session worktree', async () => {
    const { resolver, describeWorktrees } = makeResolver({ mainIds: ['TASK_5', 'TASK_6'] });
    describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_B, 'feat/b', [])] })
      .mockResolvedValueOnce({
        listed: true,
        worktrees: [worktree(WT_B, 'feat/b', []), worktree(WT_A, 'feat/a', ['TASK_5', 'TASK_6'])],
      });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_5', sessionWorktreePath: WT_A },
      { taskId: 'TASK_6', sessionWorktreePath: WT_A },
    ]);

    expect(describeWorktrees).toHaveBeenCalledTimes(2);
    expect(describeWorktrees).toHaveBeenNthCalledWith(2, MAIN, { refresh: true });
    expect(lookup('TASK_5', WT_A)).toEqual({
      resolvedFrom: 'worktree',
      root: WT_A,
      branch: 'feat/a',
      searchedWorktrees: 2,
    });
    expect(lookup('TASK_6', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_A }),
    );
  });

  it('keeps main first when the refreshed listing confirms the removal', async () => {
    const { resolver, describeWorktrees } = makeResolver({ mainIds: ['TASK_5'] });
    describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_B, 'feat/b', ['TASK_5'])] })
      .mockResolvedValueOnce({ listed: true, worktrees: [worktree(WT_B, 'feat/b', ['TASK_5'])] });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_5', sessionWorktreePath: WT_A },
    ]);

    expect(describeWorktrees).toHaveBeenCalledTimes(2);
    expect(lookup('TASK_5', WT_A)).toEqual({
      resolvedFrom: 'main-worktree-removed',
      root: MAIN,
      branch: null,
      searchedWorktrees: 1,
      otherWorktreeCount: 1,
      otherWorktrees: ['feat/b'],
    });
  });

  it('keeps main-worktree-removed when the refreshed listing fails', async () => {
    const { resolver, describeWorktrees } = makeResolver({ mainIds: ['TASK_5'] });
    describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_B, 'feat/b', [])] })
      .mockResolvedValueOnce({ listed: false, worktrees: [] });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_5', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_5', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'main-worktree-removed', root: MAIN }),
    );
  });

  it('S1.6: a failed worktree list falls back to main and never marks missing for it', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_6'],
      described: { listed: false, worktrees: [] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_6', sessionWorktreePath: WT_A },
      { taskId: 'TASK_ONLY_IN_WT', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_6', WT_A)).toEqual({
      resolvedFrom: 'main-worktrees-unchecked',
      root: MAIN,
      branch: null,
      searchedWorktrees: 0,
    });
    expect(lookup('TASK_ONLY_IN_WT', WT_A)).toBeUndefined();
  });

  it('N2: one task linked from a removed and a live worktree resolves per pair', async () => {
    const { resolver } = makeResolver({
      mainIds: ['TASK_N2'],
      described: { listed: true, worktrees: [worktree(WT_B, 'feat/b', ['TASK_N2'])] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_N2', sessionWorktreePath: WT_A },
      { taskId: 'TASK_N2', sessionWorktreePath: WT_B },
    ]);

    expect(lookup('TASK_N2', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'main-worktree-removed', root: MAIN }),
    );
    expect(lookup('TASK_N2', WT_B)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_B }),
    );
    // A pair that was never passed in stays unresolved.
    expect(lookup('TASK_N2', null)).toBeUndefined();
  });

  it('a removed session worktree still resolves from another worktree when main lacks the folder', async () => {
    const { resolver } = makeResolver({
      mainIds: [],
      described: { listed: true, worktrees: [worktree(WT_B, 'feat/b', ['TASK_R'])] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_R', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_R', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_B }),
    );
  });

  it('never answers from a task-hygiene worktree', async () => {
    const { resolver } = makeResolver({
      described: {
        listed: true,
        worktrees: [worktree(HYGIENE, 'chore/task-hygiene-2026-12-01', ['TASK_H'])],
      },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_H', sessionWorktreePath: HYGIENE },
    ]);

    expect(lookup('TASK_H', HYGIENE)).toEqual({
      missing: true,
      searchedWorktrees: 0,
    });
  });

  it('an unreadable index marks nothing missing but still searches worktrees', async () => {
    const { resolver, logger } = makeResolver({
      indexThrows: true,
      described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_W'])] },
    });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_W', sessionWorktreePath: WT_A },
      { taskId: 'TASK_UNKNOWN', sessionWorktreePath: WT_A },
    ]);

    expect(lookup('TASK_W', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree' }),
    );
    expect(lookup('TASK_UNKNOWN', WT_A)).toBeUndefined();
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('reads the index once and the worktrees at most twice for a 20-link page', async () => {
    const { resolver, list, describeWorktrees } = makeResolver({
      mainIds: ['TASK_0'],
      described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])] },
    });
    const links = Array.from({ length: 20 }, (_, i) => ({
      taskId: `TASK_${i % 5}`,
      sessionWorktreePath: i % 2 === 0 ? WT_A : null,
    }));

    const lookup = await resolver.resolve(MAIN, links);

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(MAIN);
    // TASK_2..TASK_4 are in no candidate: one refreshed listing for all of them.
    expect(describeWorktrees).toHaveBeenCalledTimes(2);
    expect(describeWorktrees).toHaveBeenNthCalledWith(1, MAIN);
    expect(describeWorktrees).toHaveBeenNthCalledWith(2, MAIN, { refresh: true });
    expect(lookup('TASK_3', WT_A)).toEqual({
      missing: true,
      searchedWorktrees: 1,
    });
  });

  it('revalidates a cached positive before returning the worktree root', async () => {
    const { resolver, describeWorktrees } = makeResolver({
      mainIds: ['TASK_0'],
      described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])] },
    });

    describeWorktrees.mockResolvedValueOnce({
      fromCache: true,
      listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])],
    }).mockResolvedValueOnce({ listed: true, worktrees: [] });
    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_1', sessionWorktreePath: WT_A },
    ]);
    expect(lookup('TASK_1', WT_A)).toEqual({ missing: true, searchedWorktrees: 0 });
    expect(describeWorktrees).toHaveBeenCalledTimes(2);
  });

  it('Finding 1: a folder created after the cached list resolves through one refresh', async () => {
    const { resolver, describeWorktrees } = makeResolver({ mainIds: [] });
    describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_A, 'feat/a', [])] })
      .mockResolvedValueOnce({
        listed: true,
        worktrees: [worktree(WT_A, 'feat/a', ['TASK_NEW', 'TASK_NEW2'])],
      });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_NEW', sessionWorktreePath: WT_A },
      { taskId: 'TASK_NEW2', sessionWorktreePath: WT_A },
      { taskId: 'TASK_GONE', sessionWorktreePath: WT_A },
    ]);

    expect(describeWorktrees).toHaveBeenCalledTimes(2);
    expect(describeWorktrees).toHaveBeenNthCalledWith(2, MAIN, { refresh: true });
    expect(lookup('TASK_NEW', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_A }),
    );
    expect(lookup('TASK_NEW2', WT_A)).toEqual(
      expect.objectContaining({ resolvedFrom: 'worktree', root: WT_A }),
    );
    expect(lookup('TASK_GONE', WT_A)).toEqual({
      missing: true,
      searchedWorktrees: 1,
    });
  });

  it('keeps the cached answer when the refreshed list fails', async () => {
    const { resolver, describeWorktrees } = makeResolver({ mainIds: [] });
    describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_A, 'feat/a', [])] })
      .mockResolvedValueOnce({ listed: false, worktrees: [] });

    const lookup = await resolver.resolve(MAIN, [
      { taskId: 'TASK_GONE', sessionWorktreePath: WT_A },
    ]);

    expect(describeWorktrees).toHaveBeenCalledTimes(2);
    expect(lookup('TASK_GONE', WT_A)).toEqual({
      missing: true,
      searchedWorktrees: 1,
    });
  });

  describe('path identity (Finding 2, 6c)', () => {
    // Every spelling of the session's own worktree must match git's entry:
    // a miss would classify the live worktree as removed (S1.5).
    const spellings: Array<[string, string]> = [
      ['a trailing slash', `${WT_A}/`],
      ...(process.platform === 'win32'
        ? ([
            ['backslashes', WT_A.replace(/\//g, '\\')],
            ['a different case', WT_A.toUpperCase()],
            ['backslashes, case and a trailing separator', `${WT_A.toUpperCase().replace(/\//g, '\\')}\\`],
          ] as Array<[string, string]>)
        : []),
    ];

    it.each(spellings)('matches the session worktree spelled with %s', async (_label, spelled) => {
      const { resolver } = makeResolver({
        mainIds: ['TASK_P'],
        described: {
          listed: true,
          worktrees: [worktree(WT_B, 'feat/b', ['TASK_P']), worktree(WT_A, 'feat/a', ['TASK_P'])],
        },
      });

      const lookup = await resolver.resolve(MAIN, [{ taskId: 'TASK_P', sessionWorktreePath: spelled }]);

      // Not "removed" (that would answer from main), and the own worktree
      // is preferred over WT_B, which git lists first.
      expect(lookup('TASK_P', spelled)).toEqual(
        expect.objectContaining({ resolvedFrom: 'worktree', root: WT_A }),
      );
    });

    describe('through the file system', () => {
      let base: string;
      let live: string;

      beforeAll(() => {
        base = mkdtempSync(path.join(tmpdir(), 'ptah-link-resolver-'));
        live = path.join(base, 'wt-live');
        mkdirSync(live);
      });

      afterAll(() => {
        rmSync(base, { recursive: true, force: true });
      });

      it('a session worktree spelled through a junction or symlink is the live worktree', async () => {
        const alias = path.join(base, 'alias');
        try {
          // 'junction' on Windows needs no admin rights; a dir symlink elsewhere.
          symlinkSync(live, alias, process.platform === 'win32' ? 'junction' : 'dir');
        } catch {
          // This host cannot create a directory link, so there is nothing to match.
          return;
        }
        const { resolver } = makeResolver({
          mainIds: ['TASK_L'],
          described: { listed: true, worktrees: [worktree(live, 'feat/live', ['TASK_L'])] },
        });

        const lookup = await resolver.resolve(MAIN, [{ taskId: 'TASK_L', sessionWorktreePath: alias }]);

        // Before Finding 2 this read as a removed worktree and answered from main.
        expect(lookup('TASK_L', alias)).toEqual(
          expect.objectContaining({ resolvedFrom: 'worktree', root: live }),
        );
      });
    });
  });

  it('touches nothing when there are no links', async () => {
    const { resolver, list, describeWorktrees } = makeResolver({});

    const lookup = await resolver.resolve(MAIN, []);

    expect(lookup('TASK_1', null)).toBeUndefined();
    expect(list).not.toHaveBeenCalled();
    expect(describeWorktrees).not.toHaveBeenCalled();
  });

  it('resolves from a container through its token', () => {
    const child = rootContainer.createChildContainer();
    child.registerInstance(TOKENS.LOGGER, makeLogger());
    child.registerInstance(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, { list: jest.fn() });
    child.registerInstance(TASK_FOLDER_VISIBILITY_TOKEN, {
      listBeyondWorkspace: jest.fn(),
      describeWorktrees: jest.fn(),
    });
    child.registerSingleton(TASK_SPECS_TOKENS.TASK_LINK_RESOLVER, TaskLinkResolver);

    expect(child.resolve(TASK_SPECS_TOKENS.TASK_LINK_RESOLVER)).toBeInstanceOf(
      TaskLinkResolver,
    );
  });

  describe('TASK_2026_2435: confirmed miss metadata, refresh option, and other worktrees', () => {
    const WT_C = '/repo/worktrees/detached-c';

    it('emits { missing: true, searchedWorktrees: 0 } when no eligible worktrees are registered', async () => {
      const { resolver } = makeResolver({
        mainIds: [],
        described: { listed: true, worktrees: [] },
      });

      const lookup = await resolver.resolve(MAIN, [
        { taskId: 'TASK_NONE', sessionWorktreePath: null },
      ]);

      expect(lookup('TASK_NONE', null)).toEqual({
        missing: true,
        searchedWorktrees: 0,
      });
    });

    it('emits { missing: true, searchedWorktrees: N } excluding hygiene worktrees from the count', async () => {
      const { resolver } = makeResolver({
        mainIds: [],
        described: {
          listed: true,
          worktrees: [
            worktree(WT_A, 'feat/a', []),
            worktree(HYGIENE, 'chore/task-hygiene-2026-12-09', ['TASK_GONE']),
            worktree(WT_B, 'feat/b', []),
          ],
        },
      });

      const lookup = await resolver.resolve(MAIN, [
        { taskId: 'TASK_GONE', sessionWorktreePath: WT_A },
      ]);

      expect(lookup('TASK_GONE', WT_A)).toEqual({
        missing: true,
        searchedWorktrees: 2,
      });
    });

    it('drops a cached missing verdict to undefined when the refresh finds an unreadable worktree', async () => {
      const { resolver, describeWorktrees } = makeResolver({ mainIds: [] });
      describeWorktrees
      .mockResolvedValueOnce({ fromCache: true, listed: true, worktrees: [worktree(WT_A, 'feat/a', [])] })
        .mockResolvedValueOnce({
          listed: true,
          worktrees: [{ ...worktree(WT_A, 'feat/a', []), unreadable: true }],
        });

      const lookup = await resolver.resolve(MAIN, [
        { taskId: 'TASK_MAYBE', sessionWorktreePath: WT_A },
      ]);

      expect(describeWorktrees).toHaveBeenCalledTimes(2);
      expect(lookup('TASK_MAYBE', WT_A)).toBeUndefined();
    });

    it('options.refresh: true forces a fresh scan on pass 1 without a redundant second refresh on miss', async () => {
      const { resolver, describeWorktrees } = makeResolver({
        mainIds: [],
        described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', [])] },
      });

      const lookup = await resolver.resolve(
        MAIN,
        [{ taskId: 'TASK_GONE', sessionWorktreePath: WT_A }],
        { refresh: true },
      );

      expect(describeWorktrees).toHaveBeenCalledTimes(1);
      expect(describeWorktrees).toHaveBeenCalledWith(MAIN, { refresh: true });
      expect(lookup('TASK_GONE', WT_A)).toEqual({
        missing: true,
        searchedWorktrees: 1,
      });
    });

    it('options.refresh: true forces a fresh scan for previously incomplete or positive links without a second pass', async () => {
      const { resolver, describeWorktrees } = makeResolver({ mainIds: ['TASK_MAIN'] });
      describeWorktrees
        // Call 1 (no refresh): incomplete scan leaves TASK_INCOMPLETE undefined.
        .mockResolvedValueOnce({ listed: false, worktrees: [] })
        // Call 2 (refresh: true): fresh scan resolves TASK_INCOMPLETE and confirms main-worktree-removed without retrying.
        .mockResolvedValueOnce({
          listed: true,
          worktrees: [worktree(WT_A, 'feat/a', ['TASK_INCOMPLETE'])],
        })
        // Call 3 (refresh: true): previously positive TASK_INCOMPLETE is now gone.
        .mockResolvedValueOnce({
          listed: true,
          worktrees: [worktree(WT_A, 'feat/a', [])],
        });

      const first = await resolver.resolve(MAIN, [
        { taskId: 'TASK_INCOMPLETE', sessionWorktreePath: WT_A },
      ]);
      expect(first('TASK_INCOMPLETE', WT_A)).toBeUndefined();

      const second = await resolver.resolve(
        MAIN,
        [
          { taskId: 'TASK_INCOMPLETE', sessionWorktreePath: WT_A },
          { taskId: 'TASK_MAIN', sessionWorktreePath: WT_B },
        ],
        { refresh: true },
      );
      expect(describeWorktrees).toHaveBeenCalledTimes(2);
      expect(describeWorktrees).toHaveBeenNthCalledWith(2, MAIN, { refresh: true });
      expect(second('TASK_INCOMPLETE', WT_A)).toEqual({
        resolvedFrom: 'worktree',
        root: WT_A,
        branch: 'feat/a',
        searchedWorktrees: 1,
      });
      expect(second('TASK_MAIN', WT_B)).toEqual({
        resolvedFrom: 'main-worktree-removed',
        root: MAIN,
        branch: null,
        searchedWorktrees: 1,
      });

      const third = await resolver.resolve(
        MAIN,
        [{ taskId: 'TASK_INCOMPLETE', sessionWorktreePath: WT_A }],
        { refresh: true },
      );
      expect(describeWorktrees).toHaveBeenCalledTimes(3);
      expect(describeWorktrees).toHaveBeenNthCalledWith(3, MAIN, { refresh: true });
      expect(third('TASK_INCOMPLETE', WT_A)).toEqual({
        missing: true,
        searchedWorktrees: 1,
      });
    });

    it('attaches otherWorktreeCount and otherWorktrees (including detached basename) excluding the displayed holder', async () => {
      const { resolver } = makeResolver({
        mainIds: [],
        described: {
          listed: true,
          worktrees: [
            worktree(WT_A, 'feat/a', ['TASK_DUP']),
            worktree(WT_B, 'feat/b', ['TASK_DUP']),
            worktree(WT_C, null, ['TASK_DUP']),
            worktree(HYGIENE, 'chore/task-hygiene-2026-12-09', ['TASK_DUP']),
          ],
        },
      });

      const lookup = await resolver.resolve(MAIN, [
        { taskId: 'TASK_DUP', sessionWorktreePath: WT_B },
      ]);

      expect(lookup('TASK_DUP', WT_B)).toEqual({
        resolvedFrom: 'worktree',
        root: WT_B,
        branch: 'feat/b',
        searchedWorktrees: 3,
        otherWorktreeCount: 2,
        otherWorktrees: ['feat/a', 'detached-c'],
      });
    });

    it('uses directory basename for Windows detached-HEAD worktree paths with trailing separator', async () => {
      const winDetached = 'C:\\repos\\worktrees\\wt-win-detached\\';
      const { resolver } = makeResolver({
        mainIds: [],
        described: {
          listed: true,
          worktrees: [
            worktree(WT_A, 'feat/a', ['TASK_WIN']),
            worktree(winDetached, null, ['TASK_WIN']),
          ],
        },
      });

      const lookup = await resolver.resolve(MAIN, [
        { taskId: 'TASK_WIN', sessionWorktreePath: WT_A },
      ]);

      expect(lookup('TASK_WIN', WT_A)).toEqual({
        resolvedFrom: 'worktree',
        root: WT_A,
        branch: 'feat/a',
        searchedWorktrees: 2,
        otherWorktreeCount: 1,
        otherWorktrees: ['wt-win-detached'],
      });
    });

    it('omits otherWorktreeCount and otherWorktrees when count is 0, anyUnreadable, or !listed', async () => {
      const unique = makeResolver({
        mainIds: [],
        described: {
          listed: true,
          worktrees: [worktree(WT_A, 'feat/a', ['TASK_1']), worktree(WT_B, 'feat/b', [])],
        },
      });
      const uniqueRes = (
        await unique.resolver.resolve(MAIN, [{ taskId: 'TASK_1', sessionWorktreePath: WT_A }])
      )('TASK_1', WT_A);
      expect(uniqueRes).toEqual({
        resolvedFrom: 'worktree',
        root: WT_A,
        branch: 'feat/a',
        searchedWorktrees: 2,
      });
      expect(uniqueRes).not.toHaveProperty('otherWorktreeCount');
      expect(uniqueRes).not.toHaveProperty('otherWorktrees');

      const partial = makeResolver({
        mainIds: [],
        described: {
          listed: true,
          worktrees: [
            worktree(WT_A, 'feat/a', ['TASK_1']),
            worktree(WT_B, 'feat/b', ['TASK_1']),
            { ...worktree(WT_C, 'feat/c', []), unreadable: true },
          ],
        },
      });
      const partialRes = (
        await partial.resolver.resolve(MAIN, [{ taskId: 'TASK_1', sessionWorktreePath: WT_A }])
      )('TASK_1', WT_A);
      expect(partialRes).toEqual({
        resolvedFrom: 'worktree',
        root: WT_A,
        branch: 'feat/a',
        searchedWorktrees: 3,
      });
      expect(partialRes).not.toHaveProperty('otherWorktreeCount');
      expect(partialRes).not.toHaveProperty('otherWorktrees');

      const unlisted = makeResolver({
        mainIds: ['TASK_1'],
        described: {
          listed: false,
          worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])],
        },
      });
      const unlistedRes = (
        await unlisted.resolver.resolve(MAIN, [{ taskId: 'TASK_1', sessionWorktreePath: MAIN }])
      )('TASK_1', MAIN);
      expect(unlistedRes).toEqual({
        resolvedFrom: 'main-worktrees-unchecked',
        root: MAIN,
        branch: null,
        searchedWorktrees: 1,
      });
      expect(unlistedRes).not.toHaveProperty('otherWorktreeCount');
      expect(unlistedRes).not.toHaveProperty('otherWorktrees');
    });

    it('deduplicates extra worktree copies by canonical path and excludes canonical aliases of the holder', async () => {
      const base = mkdtempSync(path.join(tmpdir(), 'ptah-link-dedup-'));
      try {
        const dirA = path.join(base, 'wt-a');
        const dirB = path.join(base, 'wt-b');
        const aliasA = path.join(base, 'alias-a');
        const aliasB = path.join(base, 'alias-b');
        mkdirSync(dirA);
        mkdirSync(dirB);
        let linked = true;
        try {
          const linkType = process.platform === 'win32' ? 'junction' : 'dir';
          symlinkSync(dirA, aliasA, linkType);
          symlinkSync(dirB, aliasB, linkType);
        } catch {
          // degradation-audit: optional-capability - skip symlink test on hosts without link rights.
          linked = false;
        }

        const { resolver } = makeResolver({
          mainIds: [],
          described: {
            listed: true,
            worktrees: linked
              ? [
                  worktree(dirA, 'feat/a', ['TASK_DEDUP']),
                  worktree(aliasA, 'feat/a-alias', ['TASK_DEDUP']),
                  worktree(dirB, 'feat/b', ['TASK_DEDUP']),
                  worktree(aliasB, 'feat/b-alias', ['TASK_DEDUP']),
                ]
              : [
                  worktree(dirA, 'feat/a', ['TASK_DEDUP']),
                  worktree(`${dirA}${path.sep}`, 'feat/a-trailing', ['TASK_DEDUP']),
                  worktree(dirB, 'feat/b', ['TASK_DEDUP']),
                  worktree(`${dirB}${path.sep}`, 'feat/b-trailing', ['TASK_DEDUP']),
                ],
          },
        });

        const lookup = await resolver.resolve(MAIN, [
          { taskId: 'TASK_DEDUP', sessionWorktreePath: dirA },
        ]);

        expect(lookup('TASK_DEDUP', dirA)).toEqual({
          resolvedFrom: 'worktree',
          root: dirA,
          branch: 'feat/a',
          searchedWorktrees: 4,
          otherWorktreeCount: 1,
          otherWorktrees: ['feat/b'],
        });
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    });
  });
});
