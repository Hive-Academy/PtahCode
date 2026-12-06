/**
 * `TaskLinkResolver` — where a session's linked task folder lives
 * (TASK_2026_2412 Comp 18, acceptance 0f-S1.1, S1.2, S1.4, S1.5, S1.6, N2).
 *
 * Both collaborators are fakes: the open root's index answers with a fixed
 * task list, and the visibility port with a fixed worktree scan. Every vector
 * asserts the lookup value, because "not missing" and "resolved" differ.
 */
import 'reflect-metadata';
import { container as rootContainer } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { TaskLinkResolver } from './task-link-resolver';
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
      options.described ?? { listed: true, worktrees: [] },
  );
  const visibility: ITaskFolderVisibility = {
    listBeyondWorkspace: jest.fn(async () => []),
    describeWorktrees,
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

    expect(lookup('TASK_GONE', WT_A)).toBe('missing');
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

    expect(lookup('TASK_H', HYGIENE)).toBe('missing');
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

  it('reads the index and the worktrees once for a 20-link page', async () => {
    const { resolver, list, describeWorktrees } = makeResolver({
      mainIds: ['TASK_0'],
      described: { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_1'])] },
    });
    const links = Array.from({ length: 20 }, (_, i) => ({
      taskId: `TASK_${i % 5}`,
      sessionWorktreePath: i % 2 === 0 ? WT_A : null,
    }));

    await resolver.resolve(MAIN, links);

    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(MAIN);
    expect(describeWorktrees).toHaveBeenCalledTimes(1);
    expect(describeWorktrees).toHaveBeenCalledWith(MAIN);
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
});
