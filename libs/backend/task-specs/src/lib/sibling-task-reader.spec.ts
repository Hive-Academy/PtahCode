import * as fsPromises from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'path';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import type { TaskSpecSummary } from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { SiblingTaskReader } from './sibling-task-reader';
import type {
  ITaskFolderVisibility,
  WorktreeTaskFolderEntry,
  WorktreeTaskFolders,
} from './task-folder-visibility.port';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const OPEN = normalizeWorkspaceRoot('d:/tmp/sib-open');
const WT_A = normalizeWorkspaceRoot('d:/tmp/sib-wt-a');
const WT_B = normalizeWorkspaceRoot('d:/tmp/sib-wt-b');
const WT_HYGIENE = normalizeWorkspaceRoot('d:/tmp/sib-wt-hygiene');

function carrier(root: string, folder: string): string {
  return path.join(root, '.ptah', 'specs', folder, 'task.md');
}

function validTask(title: string, status = 'in_progress'): string {
  return `---\nstatus: ${status}\ntitle: ${title}\n---\nbody`;
}

function worktree(
  wtPath: string,
  branch: string | null,
  folderNames: string[],
): WorktreeTaskFolderEntry {
  return { path: wtPath, branch, isMain: false, folderNames };
}

function openTask(id: string): TaskSpecSummary {
  return {
    id,
    folderName: id,
    status: 'backlog',
    type: null,
    title: id,
    dependsOn: [],
    labels: [],
    duplicates: [],
    relatesTo: [],
    created: null,
    updated: null,
    frontmatterValid: true,
    validationIssues: [],
  };
}

function build(
  described: WorktreeTaskFolders | (() => WorktreeTaskFolders),
  fs: IFileSystemProvider = createMockFileSystemProvider(),
) {
  const describeWorktrees = jest.fn(async () =>
    typeof described === 'function' ? described() : described,
  );
  const visibility: ITaskFolderVisibility = {
    listBeyondWorkspace: jest.fn().mockResolvedValue([]),
    describeWorktrees,
  };
  const logger = makeLogger();
  return {
    reader: new SiblingTaskReader(visibility, fs, logger),
    describeWorktrees,
    logger,
    fs,
  };
}

describe('SiblingTaskReader', () => {
  it('0f.1: a folder only a sibling holds becomes a row with its worktree path and branch', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_900'), validTask('Only in A'));
    const { reader, describeWorktrees } = build(
      { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_2026_900'])] },
      fs,
    );

    const view = await reader.read(OPEN, [openTask('TASK_2026_001')]);

    expect(describeWorktrees).toHaveBeenCalledWith(OPEN);
    expect(view.siblings).toHaveLength(1);
    expect(view.siblings[0]).toMatchObject({
      id: 'TASK_2026_900',
      title: 'Only in A',
      status: 'in_progress',
      worktree: { path: WT_A, branch: 'feat/a' },
    });
    expect(view.siblings[0].siblingCopies).toBeUndefined();
    expect(view.tasks).toEqual([openTask('TASK_2026_001')]);
  });

  it('0f.2: an id the open root also holds stays one open row with siblingCopies', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_001'), validTask('Copy in A'));
    const { reader } = build(
      {
        listed: true,
        worktrees: [
          worktree(WT_A, 'feat/a', ['TASK_2026_001']),
          worktree(WT_B, null, ['task_2026_001']),
        ],
      },
      fs,
    );

    const view = await reader.read(OPEN, [openTask('TASK_2026_001'), openTask('TASK_2026_002')]);

    expect(view.siblings).toEqual([]);
    expect(view.tasks[0]).toMatchObject({
      id: 'TASK_2026_001',
      title: 'TASK_2026_001',
      siblingCopies: [
        { path: WT_A, branch: 'feat/a' },
        { path: WT_B, branch: null },
      ],
    });
    expect(view.tasks[1].siblingCopies).toBeUndefined();
  });

  it('a folder the open root holds but could not parse gets no sibling row', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_005'), validTask('A'));
    const { reader } = build(
      { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_2026_005'])] },
      fs,
    );

    const view = await reader.read(OPEN, [], ['TASK_2026_005']);

    expect(view.siblings).toEqual([]);
  });

  it('PI-5: worktrees on a chore/task-hygiene- branch contribute no rows and no copies', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_HYGIENE, 'TASK_2026_901'), validTask('Hygiene'));
    const { reader } = build(
      {
        listed: true,
        worktrees: [
          worktree(WT_HYGIENE, 'chore/task-hygiene-20261201-0900', [
            'TASK_2026_901',
            'TASK_2026_001',
          ]),
        ],
      },
      fs,
    );

    const view = await reader.read(OPEN, [openTask('TASK_2026_001')]);

    expect(view.siblings).toEqual([]);
    expect(view.tasks[0].siblingCopies).toBeUndefined();
  });

  it('0f.5: a removed worktree, a missing carrier or an unparseable one contributes nothing', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_902'), 'not frontmatter at all');
    await fs.writeFile(carrier(WT_A, 'TASK_2026_903'), validTask('Good'));
    const { reader, logger } = build(
      {
        listed: true,
        worktrees: [
          worktree(WT_A, 'feat/a', ['TASK_2026_902', 'TASK_2026_903']),
          // Removed from disk since git listed it: no carrier exists.
          worktree(WT_B, 'feat/gone', ['TASK_2026_904']),
        ],
      },
      fs,
    );

    const view = await reader.read(OPEN, []);

    expect(view.siblings.map((row) => row.id)).toEqual(['TASK_2026_903']);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('0f.5: a worktree that disappears from the git list disappears from the next read', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_905'), validTask('A'));
    let listed: WorktreeTaskFolders = {
      listed: true,
      worktrees: [worktree(WT_A, 'feat/a', ['TASK_2026_905'])],
    };
    const { reader } = build(() => listed, fs);

    expect((await reader.read(OPEN, [])).siblings).toHaveLength(1);
    listed = { listed: true, worktrees: [] };
    expect((await reader.read(OPEN, [])).siblings).toEqual([]);
  });

  it('returns no siblings and the open rows unchanged when git cannot list worktrees', async () => {
    const { reader } = build({ listed: false, worktrees: [] });
    const open = [openTask('TASK_2026_001')];

    const view = await reader.read(OPEN, open);

    expect(view).toEqual({ tasks: open, siblings: [] });
  });

  it('0f.4: each read parses the sibling carrier fresh, so a change in the worktree shows', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_906'), validTask('A', 'in_progress'));
    const { reader, describeWorktrees } = build(
      { listed: true, worktrees: [worktree(WT_A, 'feat/a', ['TASK_2026_906'])] },
      fs,
    );

    expect((await reader.read(OPEN, [])).siblings[0].status).toBe('in_progress');
    await fs.writeFile(carrier(WT_A, 'TASK_2026_906'), validTask('A', 'in_review'));
    expect((await reader.read(OPEN, [])).siblings[0].status).toBe('in_review');
    // The folder list comes from the port each time, whose cache TTL bounds staleness.
    expect(describeWorktrees).toHaveBeenCalledTimes(2);
  });

  it('a folder in several siblings is one row owned by the first that parses; the rest are copies', async () => {
    const fs = createMockFileSystemProvider();
    await fs.writeFile(carrier(WT_A, 'TASK_2026_907'), 'broken');
    await fs.writeFile(carrier(WT_B, 'TASK_2026_907'), validTask('From B'));
    const { reader } = build(
      {
        listed: true,
        worktrees: [
          worktree(WT_A, 'feat/a', ['TASK_2026_907']),
          worktree(WT_B, 'feat/b', ['TASK_2026_907']),
        ],
      },
      fs,
    );

    const view = await reader.read(OPEN, []);

    expect(view.siblings).toHaveLength(1);
    expect(view.siblings[0]).toMatchObject({
      title: 'From B',
      worktree: { path: WT_B, branch: 'feat/b' },
      siblingCopies: [{ path: WT_A, branch: 'feat/a' }],
    });
  });

  it('reads at most eight sibling carriers at once and keeps the listed order', async () => {
    const base = createMockFileSystemProvider();
    const ids = Array.from({ length: 30 }, (_, i) => `TASK_2026_${String(500 + i)}`);
    for (const id of ids) await base.writeFile(carrier(WT_A, id), validTask(id));
    let inFlight = 0;
    let peak = 0;
    const fs = Object.assign(Object.create(base) as IFileSystemProvider, {
      readFile: async (file: string) => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise<void>((resolve) => setImmediate(resolve));
        try {
          return await base.readFile(file);
        } finally {
          inFlight--;
        }
      },
    });
    const { reader } = build(
      { listed: true, worktrees: [worktree(WT_A, 'feat/a', ids)] },
      fs,
    );

    const view = await reader.read(OPEN, []);

    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
    expect(view.siblings.map((row) => row.id)).toEqual(ids);
  });

  function makeRealFsAdapter(): IFileSystemProvider {
    return {
      readFile: (target: string) => fsPromises.readFile(target, 'utf8'),
      realpath: (target: string) => fsPromises.realpath(target),
    } as unknown as IFileSystemProvider;
  }

  it('skips an external symlinked task.md and never surfaces its fields', async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'ptah-sib-escape-'));
    try {
      const checkout = path.join(base, 'checkout');
      const taskFolder = path.join(checkout, '.ptah', 'specs', 'TASK_2026_920');
      const outside = path.join(base, 'outside');
      const outsideCarrier = path.join(outside, 'secret-task.md');
      const linkedCarrier = path.join(taskFolder, 'task.md');
      await fsPromises.mkdir(taskFolder, { recursive: true });
      await fsPromises.mkdir(outside, { recursive: true });
      await fsPromises.writeFile(outsideCarrier, validTask('Secret External'), 'utf8');

      try {
        await fsPromises.symlink(outsideCarrier, linkedCarrier, 'file');
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES') return;
        throw error;
      }

      const realFs = makeRealFsAdapter();
      const readSpy = jest.spyOn(realFs, 'readFile');
      const { reader, logger } = build(
        { listed: true, worktrees: [worktree(checkout, 'feat/escape', ['TASK_2026_920'])] },
        realFs,
      );

      const view = await reader.read(OPEN, []);

      expect(view.siblings).toEqual([]);
      expect(readSpy).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
    } finally {
      await fsPromises.rm(base, { recursive: true, force: true });
    }
  });

  it('skips a sibling carrier when realpath redirects specs, folder, or carrier outside the checkout', async () => {
    const folderName = 'TASK_2026_921';
    const specs = path.join(WT_A, '.ptah', 'specs');
    const folder = path.join(specs, folderName);
    const carrierPath = path.join(folder, 'task.md');
    const outside = path.resolve(WT_A, '..', 'outside-sibling');

    for (const escapedTarget of [specs, folder, carrierPath]) {
      const fs = createMockFileSystemProvider();
      await fs.writeFile(carrierPath, validTask('Should Not Surface'));
      const readSpy = jest.spyOn(fs, 'readFile');
      jest.spyOn(fs, 'realpath').mockImplementation(async (target) =>
        target === escapedTarget
          ? escapedTarget === carrierPath
            ? path.join(outside, 'task.md')
            : outside
          : target,
      );
      const { reader, logger } = build(
        { listed: true, worktrees: [worktree(WT_A, 'feat/a', [folderName])] },
        fs,
      );

      const view = await reader.read(OPEN, []);

      expect(view.siblings).toEqual([]);
      expect(readSpy).not.toHaveBeenCalled();
      expect(logger.warn).toHaveBeenCalled();
    }
  });

  it('reads a contained carrier directly and under a symlinked or junction checkout alias from its canonical path', async () => {
    const base = await fsPromises.mkdtemp(path.join(os.tmpdir(), 'ptah-sib-contain-'));
    try {
      const checkout = path.join(base, 'checkout');
      const alias = path.join(base, 'checkout-alias');
      const taskFolder = path.join(checkout, '.ptah', 'specs', 'TASK_2026_922');
      const carrierPath = path.join(taskFolder, 'task.md');
      await fsPromises.mkdir(taskFolder, { recursive: true });
      await fsPromises.writeFile(carrierPath, validTask('Contained Task', 'in_review'), 'utf8');

      const canonicalCarrier = await fsPromises.realpath(carrierPath);

      // Direct contained checkout read.
      const directFs = makeRealFsAdapter();
      const directReadSpy = jest.spyOn(directFs, 'readFile');
      const direct = build(
        { listed: true, worktrees: [worktree(checkout, 'feat/direct', ['TASK_2026_922'])] },
        directFs,
      );
      const directView = await direct.reader.read(OPEN, []);
      expect(directView.siblings).toHaveLength(1);
      expect(directView.siblings[0]).toMatchObject({
        id: 'TASK_2026_922',
        title: 'Contained Task',
        status: 'in_review',
        worktree: { path: normalizeWorkspaceRoot(checkout), branch: 'feat/direct' },
      });
      expect(directReadSpy).toHaveBeenCalledWith(canonicalCarrier);

      // Symlinked / junction checkout alias whose carrier stays contained.
      try {
        await fsPromises.symlink(
          checkout,
          alias,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch (error: unknown) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'EPERM' || code === 'EACCES') return;
        throw error;
      }

      const aliasFs = makeRealFsAdapter();
      const aliasReadSpy = jest.spyOn(aliasFs, 'readFile');
      const aliased = build(
        { listed: true, worktrees: [worktree(alias, 'feat/alias', ['TASK_2026_922'])] },
        aliasFs,
      );
      const aliasView = await aliased.reader.read(OPEN, []);
      expect(aliasView.siblings).toHaveLength(1);
      expect(aliasView.siblings[0]).toMatchObject({
        id: 'TASK_2026_922',
        title: 'Contained Task',
        status: 'in_review',
        worktree: { path: normalizeWorkspaceRoot(alias), branch: 'feat/alias' },
      });
      expect(aliasReadSpy).toHaveBeenCalledWith(canonicalCarrier);
    } finally {
      await fsPromises.rm(base, { recursive: true, force: true });
    }
  });
});
