/**
 * `GitTaskFolderVisibility` — the cross-checkout union reader (TASK_2026_403).
 *
 * Two things make this suite worth reading before changing the service.
 *
 * **No test spawns a real git process.** The exec is a constructor-injected
 * function reference, so every branch below is driven by a fake that returns
 * the exit codes and stdout git would. A suite that shelled out would pass on
 * the author's machine, be slow everywhere, and be untestable for the branch
 * that matters most — "there is no git here".
 *
 * **The contract under test is mostly about what must NOT happen.** The port
 * promises never to throw: an unreachable source contributes nothing. "Returned
 * nothing" and "threw" are indistinguishable to a test that only checks the
 * happy path, so each of the five failure branches is driven separately and
 * each asserts a RESOLVED value.
 */
import 'reflect-metadata';
import * as realFs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { container as rootContainer } from 'tsyringe';
import {
  FileType,
  PLATFORM_TOKENS,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  knownWorktreeOwner,
  TOKENS,
  worktreeRemovalEpoch,
} from '@ptah-extension/vscode-core';
import type { DegradationReporter, Logger } from '@ptah-extension/vscode-core';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { canonicalPath, pathIdentity } from './canonical-path';
import {
  NoOpTaskFolderVisibility,
  TASK_FOLDER_VISIBILITY_TOKEN,
} from './task-folder-visibility.port';
import { registerTaskSpecsServices } from './di/register';
import {
  FETCH_TIMEOUT_MS,
  GitTaskFolderVisibility,
  SDK_PROCESS_SPAWNER_TOKEN,
  VISIBILITY_EXEC_GIT_TOKEN,
  VISIBILITY_CACHE_TTL_MS,
  specDirsFromWorktreeList,
  specFolderNamesFromLsTree,
  type ExecGitFn,
} from './git-task-folder-visibility.service';

const ROOT = normalizeWorkspaceRoot('D:/repos/ptah');
const SIBLING = 'D:/repos/ptah-worktrees/feature';

jest.mock('@ptah-extension/vscode-core', () => ({
  ...jest.requireActual('@ptah-extension/vscode-core'),
  knownWorktreeOwner: jest.fn(),
  worktreeRemovalEpoch: jest.fn(() => 0),
}));

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

/** `git worktree list --porcelain` as git actually prints it on Windows. */
const WORKTREE_LIST = [
  `worktree ${ROOT.split(path.sep).join('/')}`,
  'HEAD 1111111111111111111111111111111111111111',
  'branch refs/heads/main',
  '',
  `worktree ${SIBLING}`,
  'HEAD 2222222222222222222222222222222222222222',
  'branch refs/heads/feature',
  '',
].join('\n');
const MAIN_ONLY_WORKTREE_LIST = WORKTREE_LIST.split('\n').slice(0, 3).join('\n');

/** `git ls-tree --name-only -z` output — NUL-separated, trailing NUL included. */
const LS_TREE = [
  '.ptah/specs/TASK_2026_401_11aa',
  '.ptah/specs/TASK_2026_402_22bb',
  '.ptah/specs/registry.md',
  '',
].join('\0');

type Outcome = { stdout?: string; stderr?: string; exitCode?: number } | Error;

interface ExecCall {
  args: string[];
  cwd: string;
  timeoutMs: number | undefined;
  queueDeadline: number | undefined;
  spawner: IProcessSpawner | undefined;
}

/**
 * A fake `execGit` keyed on the subcommand, plus the call log.
 *
 * Keying on `args[0]` rather than call order is deliberate: the fetch branch
 * must be able to fail WITHOUT changing what `ls-tree` sees, and an
 * order-keyed fake would silently shift the mapping when a step is skipped.
 */
function fakeExec(outcomes: Partial<Record<string, Outcome>>) {
  const calls: ExecCall[] = [];
  const exec: ExecGitFn = async (args, cwd, options) => {
    calls.push({
      args,
      cwd,
      timeoutMs: options?.timeoutMs,
      queueDeadline: options?.queueDeadline,
      spawner: options?.spawner,
    });
    const outcome = outcomes[args[0]] ?? { exitCode: 0 };
    if (outcome instanceof Error) throw outcome;
    return {
      stdout: outcome.stdout ?? '',
      stderr: outcome.stderr ?? '',
      exitCode: outcome.exitCode ?? 0,
    };
  };
  return { exec, calls, subcommands: () => calls.map((c) => c.args[0]) };
}

function makeService(
  outcomes: Partial<Record<string, Outcome>>,
  options: {
    siblingEntries?: Array<{ name: string; type: FileType }>;
    readDirectoryThrows?: boolean;
    spawner?: IProcessSpawner | null;
  } = {},
) {
  const fs = createMockFileSystemProvider();
  const siblingSpecs = path.join(SIBLING, '.ptah', 'specs');
  const entries = options.siblingEntries ?? [
    { name: 'TASK_2026_310_c0de', type: FileType.Directory },
    { name: 'registry.md', type: FileType.File },
  ];

  const backlinks = new Map<string, string>();
  fs.readFile.mockImplementation(async file => {
    const backlink = backlinks.get(file);
    if (backlink) return backlink;
    if (path.basename(file) !== '.git') throw new Error('No such Git file');
    const admin = path.join(ROOT, '.git', 'worktrees', path.basename(path.dirname(file)));
    // Git writes a host-absolute backlink. The Windows-style listing fixture
    // is a relative path on POSIX, so resolve it before writing the backlink.
    backlinks.set(path.join(admin, 'gitdir'), path.resolve(file));
    return `gitdir: ${admin}`;
  });

  fs.exists.mockImplementation(async (target: string) =>
    target === siblingSpecs ? true : false,
  );
  fs.readDirectory.mockImplementation(async (target: string) => {
    if (options.readDirectoryThrows) throw new Error('ENOENT: worktree gone');
    return target === siblingSpecs ? entries : [];
  });

  const { exec, calls, subcommands } = fakeExec(outcomes);
  const degradation = { report: jest.fn() };
  const logger = makeLogger();
  const service = new GitTaskFolderVisibility(
    fs,
    logger,
    options.spawner ?? null,
    degradation as unknown as DegradationReporter,
    exec,
  );
  return { service, fs, calls, subcommands, degradation, siblingSpecs, logger };
}

describe('verifyTaskRootRegistration', () => {
  let base: string;

  beforeEach(() => {
    base = realFs.realpathSync(realFs.mkdtempSync(path.join(os.tmpdir(), 'task-registration-')));
    jest.mocked(knownWorktreeOwner).mockImplementation(jest.requireActual('@ptah-extension/vscode-core').knownWorktreeOwner);
    jest.mocked(worktreeRemovalEpoch).mockReturnValue(0);
  });

  afterEach(() => realFs.rmSync(base, { recursive: true, force: true }));

  function repository() {
    const main = path.join(base, 'main');
    const common = path.join(main, '.git');
    const a = path.join(main, 'nested-worktree');
    const b = path.join(base, 'sibling');
    const adminDirs = new Map<string, string>([[pathIdentity(main), common]]);
    for (const [name, checkout] of [['a', a], ['b', b]]) {
      const admin = path.join(common, 'worktrees', name);
      const marker = path.join(checkout, '.git');
      realFs.mkdirSync(admin, { recursive: true });
      realFs.mkdirSync(checkout, { recursive: true });
      realFs.writeFileSync(marker, `gitdir: ${admin}\n`);
      realFs.writeFileSync(path.join(admin, 'gitdir'), `${marker}\n`);
      adminDirs.set(pathIdentity(checkout), admin);
    }
    const listing = [main, a, b].map((root, i) =>
      `worktree ${root}\0HEAD ${'1'.repeat(40)}\0branch refs/heads/branch-${i}\0\0`,
    ).join('');
    const gitList = jest.fn(async () => listing);
    const exec: ExecGitFn = async ([command], root) => {
      if (command === 'worktree') return { stdout: await gitList(), stderr: '', exitCode: 0 };
      const admin = adminDirs.get(pathIdentity(root));
      return admin
        ? { stdout: `${admin}\n${common}\n`, stderr: '', exitCode: 0 }
        : { stdout: '', stderr: '', exitCode: 128 };
    };
    const fs = createMockFileSystemProvider();
    const service = new GitTaskFolderVisibility(fs, makeLogger(), null, null, exec);
    return { main, common, a, b, gitList, fs, service };
  }

  it('uses one checkout identity for a junction alias and the real path', async () => {
    const { a, gitList, main, service } = repository();
    const alias = path.join(base, 'alias');
    realFs.symlinkSync(a, alias, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(service.verifyTaskRootRegistration(alias, [main, a])).resolves.toBe('registered');
    expect(gitList).toHaveBeenCalledTimes(1);
  });

  it('matches case-only Windows spellings of a registered checkout', async () => {
    if (process.platform !== 'win32') return;
    const { a, main, service } = repository();
    await expect(service.verifyTaskRootRegistration(a.toUpperCase(), [main, a])).resolves.toBe('registered');
  });

  it('admits an ordinary descendant and rejects a recreated nested worktree still open in the layout', async () => {
    const { a, main, service } = repository();
    const ordinary = path.join(main, 'app');
    realFs.mkdirSync(ordinary);
    await expect(service.verifyTaskRootRegistration(ordinary, [main])).resolves.toBe('ordinary');
    await expect(service.verifyTaskRootRegistration(a, [main, a])).resolves.toBe('registered');
    realFs.rmSync(a, { recursive: true });
    realFs.mkdirSync(a);
    await expect(service.verifyTaskRootRegistration(a, [main, a])).resolves.toBe('removed');
  });

  it('uses Git panel provenance for a worktree the task inventory never saw', async () => {
    const { a, main, gitList, service } = repository();
    jest.mocked(knownWorktreeOwner).mockImplementation(candidate =>
      candidate === pathIdentity(a) ? main : undefined,
    );
    realFs.rmSync(path.join(a, '.git'));
    await expect(service.verifyTaskRootRegistration(a, [main, a])).resolves.toBe('removed');
    expect(gitList).not.toHaveBeenCalled();
  });

  it('rejects a replacement when Git emitted the old registration', async () => {
    const { a, fs, gitList, main, service } = repository();
    const snapshot = await gitList();
    gitList.mockImplementationOnce(async () => {
      realFs.renameSync(a, path.join(base, 'old-worktree'));
      realFs.mkdirSync(a);
      return snapshot;
    });
    await expect(service.verifyTaskRootRegistration(a, [main, a])).resolves.toBe('removed');
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });

  it('shares overlapping registration scans across open folders and fences the removal epoch', async () => {
    const { a, b, fs, gitList, main, service } = repository();
    const roots = [main, a, b];
    const snapshot = await gitList();
    gitList.mockClear();
    let release = () => { /* replaced when Git starts */ };
    gitList.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve(snapshot);
    }));

    // Hold Git until both callers reach the repository's shared listing.
    type RegistrationReader = { readRegistration(...args: string[]): Promise<ReadonlySet<string>> };
    const reader = service as unknown as RegistrationReader;
    const original = reader.readRegistration.bind(service);
    let bothStarted = () => { /* replaced by the promise executor */ };
    const started = new Promise<void>(resolve => { bothStarted = resolve; });
    const read = jest.spyOn(reader, 'readRegistration').mockImplementation((...args) => {
      const result = original(...args);
      if (read.mock.calls.length === 2) bothStarted();
      return result;
    });
    const first = service.verifyTaskRootRegistration(a, roots);
    const second = service.verifyTaskRootRegistration(b, roots);
    await started;
    expect(gitList).toHaveBeenCalledTimes(1);
    jest.mocked(worktreeRemovalEpoch).mockReturnValue(1);
    const current = service.verifyTaskRootRegistration(a, roots);
    try {
      await expect(current).resolves.toBe('registered');
    } finally {
      release();
    }
    await expect(Promise.all([first, second])).resolves.toEqual(['removed', 'removed']);
    expect(gitList).toHaveBeenCalledTimes(2);
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// The two pure parsers
// ---------------------------------------------------------------------------

describe('specFolderNamesFromLsTree', () => {
  it('splits on NUL and keeps only the TASK_ basenames', () => {
    expect(specFolderNamesFromLsTree(LS_TREE)).toEqual([
      'TASK_2026_401_11aa',
      'TASK_2026_402_22bb',
    ]);
  });

  it('is empty for empty output rather than yielding one empty name', () => {
    expect(specFolderNamesFromLsTree('')).toEqual([]);
    expect(specFolderNamesFromLsTree('\0\0')).toEqual([]);
  });

  it('does not split on newlines — a name may legally contain one', () => {
    // `-z` exists precisely so a path is unambiguous. A newline-splitting
    // parser would turn one folder into two bogus names.
    expect(specFolderNamesFromLsTree('.ptah/specs/TASK_2026_1\nodd\0')).toEqual([
      'TASK_2026_1\nodd',
    ]);
  });
});

describe('specDirsFromWorktreeList', () => {
  it('maps every worktree path to its .ptah/specs directory', () => {
    expect(specDirsFromWorktreeList(WORKTREE_LIST)).toEqual([
      path.join(ROOT, '.ptah', 'specs'),
      path.join(SIBLING, '.ptah', 'specs'),
    ]);
  });

  it('handles bare and detached blocks without inventing or dropping entries', () => {
    const output = [
      'worktree D:/repos/ptah.git',
      'bare',
      '',
      'worktree D:/repos/ptah-worktrees/detached',
      'HEAD 3333333333333333333333333333333333333333',
      'detached',
      '',
    ].join('\n');

    expect(specDirsFromWorktreeList(output)).toEqual([
      path.join('D:/repos/ptah.git', '.ptah', 'specs'),
      path.join('D:/repos/ptah-worktrees/detached', '.ptah', 'specs'),
    ]);
  });

  it('deduplicates, and is empty for empty output', () => {
    const twice = `${WORKTREE_LIST}\nworktree ${SIBLING}\n`;
    expect(specDirsFromWorktreeList(twice)).toHaveLength(2);
    expect(specDirsFromWorktreeList('')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The happy path
// ---------------------------------------------------------------------------

describe('GitTaskFolderVisibility — all three steps succeed', () => {
  it('logs one timing line after fetch and ls-tree', async () => {
    const { service, logger } = makeService({
      worktree: { stdout: WORKTREE_LIST }, fetch: {}, 'ls-tree': { stdout: LS_TREE },
    });
    await service.listBeyondWorkspace(ROOT);
    const calls = [
      ...jest.mocked(logger.debug).mock.calls,
      ...jest.mocked(logger.info).mock.calls,
      ...jest.mocked(logger.warn).mock.calls,
    ];
    const timings = calls.filter(([message]) => message === '[task-specs] visibility timing');
    expect(timings).toHaveLength(1);
    expect(timings[0][1]).toEqual(expect.objectContaining({
      gitDiscoveryMs: expect.any(Number), siblingScanMs: expect.any(Number),
      fetchMs: expect.any(Number), lsTreeMs: expect.any(Number),
      totalMs: expect.any(Number), siblings: 2, folders: 3, scanConcurrency: 8,
    }));
  });
  it('still returns the folders when the timing log throws', async () => {
    const { service, logger } = makeService({
      worktree: { stdout: WORKTREE_LIST }, fetch: {}, 'ls-tree': { stdout: LS_TREE },
    });
    const fail = (): never => { throw new Error('output channel closed'); };
    jest.mocked(logger.debug).mockImplementation(fail);
    jest.mocked(logger.info).mockImplementation(fail);
    jest.mocked(logger.warn).mockImplementation(fail);
    await expect(service.listBeyondWorkspace(ROOT)).resolves.toHaveLength(3);
  });
  it('unions the sibling worktree and origin/main, and never returns its own specs dir twice', async () => {
    const { service, subcommands } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      fetch: {},
      'ls-tree': { stdout: LS_TREE },
    });

    const names = await service.listBeyondWorkspace(ROOT);

    expect([...names].sort()).toEqual([
      'TASK_2026_310_c0de',
      'TASK_2026_401_11aa',
      'TASK_2026_402_22bb',
    ]);
    // Exactly three spawns: list, fetch, ls-tree. No more.
    expect(subcommands()).toEqual(['worktree', 'fetch', 'ls-tree']);
  });

  it('reads each worktree at most once and skips this checkout\u2019s own specs dir', async () => {
    const { service, fs, siblingSpecs } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.listBeyondWorkspace(ROOT);

    const scanned = fs.readDirectory.mock.calls.map(([target]) => target);
    expect(scanned).toEqual([siblingSpecs]);
    expect(scanned).not.toContain(path.join(ROOT, '.ptah', 'specs'));
  });

  it('gives the network step its own shorter budget', async () => {
    const { service, calls } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.listBeyondWorkspace(ROOT);

    const byName = new Map(calls.map((c) => [c.args[0], c]));
    expect(byName.get('worktree')?.timeoutMs).toBe(DEFAULT_GIT_TIMEOUT_MS);
    expect(byName.get('ls-tree')?.timeoutMs).toBe(DEFAULT_GIT_TIMEOUT_MS);
    // The fetch is the only step that touches the network and the only one
    // that can hang on a credential prompt.
    expect(byName.get('fetch')?.timeoutMs).toBe(FETCH_TIMEOUT_MS);
    expect(FETCH_TIMEOUT_MS).toBeLessThan(DEFAULT_GIT_TIMEOUT_MS);
  });

  it('forwards the off-thread spawner to every git call when one is bound', async () => {
    const spawner = { spawnProcess: jest.fn() } as unknown as IProcessSpawner;
    const { service, calls } = makeService(
      { worktree: { stdout: WORKTREE_LIST }, 'ls-tree': { stdout: LS_TREE } },
      { spawner },
    );

    await service.listBeyondWorkspace(ROOT);

    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.spawner).toBe(spawner);
  });

  it('passes no spawner when none is bound, leaving execGit\u2019s inline path', async () => {
    const { service, calls } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.listBeyondWorkspace(ROOT);

    for (const call of calls) expect(call.spawner).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// The five failure branches — NONE of them throws
// ---------------------------------------------------------------------------

describe('GitTaskFolderVisibility — every failure degrades, none throws', () => {
  it('no git at all: resolves empty AND skips the remote steps', async () => {
    const { service, subcommands, degradation } = makeService({
      worktree: new Error('spawn git ENOENT'),
    });

    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([]);
    // A directory that is not a repository cannot have `origin/main` either,
    // so the fetch and the ls-tree are pointless spawns, not fallbacks.
    expect(subcommands()).toEqual(['worktree']);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({
        source: 'workspace',
        code: 'task-visibility.worktree-list-failed',
        severity: 'degraded',
      }),
    );
  });

  it('worktree list exits non-zero: same outcome as a throw', async () => {
    const { service, subcommands, degradation } = makeService({
      worktree: { exitCode: 128, stderr: 'not a git repository' },
    });

    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([]);
    expect(subcommands()).toEqual(['worktree']);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'task-visibility.worktree-list-failed' }),
    );
  });

  it('fetch fails: CONTINUES to ls-tree and still returns the remote folders', async () => {
    const { service, subcommands, degradation } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      fetch: new Error('could not read Username: terminal prompts disabled'),
      'ls-tree': { stdout: LS_TREE },
    });

    const names = await service.listBeyondWorkspace(ROOT);

    // A stale remote view is strictly better than none — this is the whole
    // reason the fetch is unchecked rather than a gate.
    expect(names).toContain('TASK_2026_401_11aa');
    expect(subcommands()).toEqual(['worktree', 'fetch', 'ls-tree']);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'task-visibility.fetch-failed' }),
    );
  });

  it('ls-tree fails: the worktree half survives on its own', async () => {
    const { service, degradation } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { exitCode: 128, stderr: 'Not a valid object name origin/main' },
    });

    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([
      'TASK_2026_310_c0de',
    ]);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'task-visibility.ls-tree-failed' }),
    );
  });

  it('a worktree read that throws costs only that worktree', async () => {
    const { service, degradation } = makeService(
      {
        worktree: { stdout: WORKTREE_LIST },
        'ls-tree': { stdout: LS_TREE },
      },
      { readDirectoryThrows: true },
    );

    // The remote half is untouched by a filesystem failure in the local half.
    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([
      'TASK_2026_401_11aa',
      'TASK_2026_402_22bb',
    ]);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'task-visibility.worktree-scan-failed' }),
    );
  });

  it('reports every code as a string literal, never an interpolated one', async () => {
    const { service, degradation } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      fetch: new Error('offline'),
      'ls-tree': new Error('no ref'),
    });

    await service.listBeyondWorkspace(ROOT);

    // An interpolated code mints a fresh bucket per failure and makes the
    // per-boot tally meaningless. The closed set is the assertion.
    const codes = degradation.report.mock.calls.map(
      (call) => (call[0] as { code: string }).code,
    );
    for (const code of codes) {
      expect([
        'task-visibility.worktree-list-failed',
        'task-visibility.fetch-failed',
        'task-visibility.ls-tree-failed',
        'task-visibility.worktree-scan-failed',
      ]).toContain(code);
    }
  });

  it('works with no degradation reporter bound at all', async () => {
    const fs = createMockFileSystemProvider();
    fs.exists.mockResolvedValue(false);
    const { exec } = fakeExec({ worktree: new Error('spawn git ENOENT') });
    const service = new GitTaskFolderVisibility(
      fs,
      makeLogger(),
      null,
      null,
      exec,
    );

    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Caching
// ---------------------------------------------------------------------------

describe('GitTaskFolderVisibility — the 60 s cache', () => {
  afterEach(() => jest.useRealTimers());

  it('spawns nothing on a second call inside the TTL', async () => {
    const { service, calls } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    const first = await service.listBeyondWorkspace(ROOT);
    const second = await service.listBeyondWorkspace(ROOT);

    expect(second).toEqual(first);
    expect(calls).toHaveLength(3);
  });

  it('re-reads once the TTL has passed', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-09T00:00:00.000Z'));
    const { service, calls } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.listBeyondWorkspace(ROOT);
    jest.setSystemTime(Date.now() + VISIBILITY_CACHE_TTL_MS + 1);
    await service.listBeyondWorkspace(ROOT);

    expect(calls).toHaveLength(6);
  });

  it('keys the cache per workspace root', async () => {
    const { service, calls } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.listBeyondWorkspace(ROOT);
    await service.listBeyondWorkspace('D:/repos/other');

    expect(calls).toHaveLength(6);
    expect(calls[3].cwd).toBe(normalizeWorkspaceRoot('D:/repos/other'));
  });
});

// ---------------------------------------------------------------------------
describe('concurrent visibility scans', () => {
  const worktrees = (count: number): string => [
    `worktree ${ROOT.split(path.sep).join('/')}`,
    '',
    ...Array.from({ length: count }, (_, i) => [`worktree D:/repos/sibling-${i}`, '']).flat(),
  ].join('\n');

  it('overlaps sibling reads without exceeding eight in flight', async () => {
    const { service, fs } = makeService({ worktree: { stdout: worktrees(12) } });
    fs.exists.mockResolvedValue(true);
    let active = 0;
    let peak = 0;
    let serial = 0;
    const release: Array<() => void> = [];
    fs.readDirectory.mockImplementation(() => new Promise((resolve) => {
      active++;
      peak = Math.max(peak, active);
      const name = `TASK_${serial++}`;
      release.push(() => {
        active--;
        resolve([{ name, type: FileType.Directory }]);
      });
    }));
    const scan = service.listBeyondWorkspace(ROOT);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(peak).toBe(8);
    while (release.length > 0) {
      release.splice(0).forEach((finish) => finish());
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
    await expect(scan).resolves.toHaveLength(12);
    expect(peak).toBe(8);
  });

  it('isolates a failed sibling while a slow sibling completes', async () => {
    const { service, fs, degradation } = makeService({ worktree: { stdout: worktrees(3) } });
    fs.exists.mockResolvedValue(true);
    let releaseSlow: (() => void) | undefined;
    fs.readDirectory.mockImplementation((target: string) => {
      if (target.includes('sibling-0')) throw new Error('unreadable');
      if (target.includes('sibling-1')) return new Promise((resolve) => {
        releaseSlow = () => resolve([{ name: 'TASK_SLOW', type: FileType.Directory }]);
      });
      return Promise.resolve([{ name: 'TASK_FAST', type: FileType.Directory }]);
    });
    const scan = service.listBeyondWorkspace(ROOT);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(releaseSlow).toBeDefined();
    expect(fs.readDirectory.mock.calls.some(([target]) => target.includes('sibling-2'))).toBe(true);
    releaseSlow?.();
    await expect(scan).resolves.toEqual(['TASK_SLOW', 'TASK_FAST']);
    expect(degradation.report).toHaveBeenCalledWith(expect.objectContaining({
      code: 'task-visibility.worktree-scan-failed',
    }));
  });

  it('shares an in-flight scan and then serves the TTL cache', async () => {
    const { service, fs, subcommands } = makeService({ worktree: { stdout: WORKTREE_LIST } });
    let release: (() => void) | undefined;
    fs.readDirectory.mockImplementation(() => new Promise((resolve) => {
      release = () => resolve([{ name: 'TASK_SHARED', type: FileType.Directory }]);
    }));
    const first = service.listBeyondWorkspace(ROOT);
    const second = service.listBeyondWorkspace(ROOT);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(subcommands().filter((command) => command === 'worktree')).toHaveLength(1);
    release?.();
    expect(await second).toEqual(await first);
    expect(await service.listBeyondWorkspace(ROOT)).toEqual(await first);
    expect(subcommands().filter((command) => command === 'worktree')).toHaveLength(1);
  });

  it('includes remote names while a sibling is slow and orders ls-tree after fetch', async () => {
    const fs = createMockFileSystemProvider();
    fs.exists.mockResolvedValue(true);
    let releaseSibling: (() => void) | undefined;
    fs.readDirectory.mockImplementation(() => new Promise((resolve) => {
      releaseSibling = () => resolve([{ name: 'TASK_SIBLING', type: FileType.Directory }]);
    }));
    const commands: string[] = [];
    let releaseFetch: (() => void) | undefined;
    const exec: ExecGitFn = async (args) => {
      commands.push(args[0]);
      if (args[0] === 'worktree') return { exitCode: 0, stdout: WORKTREE_LIST, stderr: '' };
      if (args[0] === 'fetch') return new Promise((resolve) => {
        releaseFetch = () => resolve({ exitCode: 0, stdout: '', stderr: '' });
      });
      return { exitCode: 0, stdout: LS_TREE, stderr: '' };
    };
    const service = new GitTaskFolderVisibility(fs, makeLogger(), null, null, exec);
    const scan = service.listBeyondWorkspace(ROOT);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(commands).toEqual(['worktree', 'fetch']);
    expect(releaseSibling).toBeDefined();
    releaseFetch?.();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(commands).toEqual(['worktree', 'fetch', 'ls-tree']);
    releaseSibling?.();
    expect(await scan).toEqual(expect.arrayContaining([
      'TASK_SIBLING', 'TASK_2026_401_11aa', 'TASK_2026_402_22bb',
    ]));
  });

  it('removes a rejected in-flight scan before retrying', async () => {
    const { service, logger, subcommands } = makeService({
      worktree: new Error('git unavailable'),
    });
    jest.mocked(logger.warn).mockImplementationOnce(() => { throw new Error('logger closed'); });
    const first = service.listBeyondWorkspace(ROOT);
    const second = service.listBeyondWorkspace(ROOT);
    await expect(first).rejects.toThrow('logger closed');
    await expect(second).rejects.toThrow('logger closed');
    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([]);
    expect(subcommands().filter((command) => command === 'worktree')).toHaveLength(2);
  });
});

// The mirrored symbol and the DI binding (R-8)
// ---------------------------------------------------------------------------

describe('GitTaskFolderVisibility — DI wiring', () => {
  /**
   * The one assertion that catches a typo in the mirrored token.
   *
   * `SDK_TOKENS.SDK_PROCESS_SPAWNER` is `Symbol.for('SdkProcessSpawner')` in
   * `agent-sdk`, which this lib must not import. A mismatched description does
   * NOT fail loudly — the optional injection resolves `null` and every git call
   * silently runs `CreateProcessW` on the Electron main thread again.
   */
  it('mirrors SdkProcessSpawner character for character', () => {
    expect(SDK_PROCESS_SPAWNER_TOKEN.description).toBe('SdkProcessSpawner');
    expect(SDK_PROCESS_SPAWNER_TOKEN).toBe(Symbol.for('SdkProcessSpawner'));
  });

  it('resolves from a container carrying only the logger and the file system', () => {
    const container = rootContainer.createChildContainer();
    container.register(TOKENS.LOGGER, { useValue: makeLogger() });
    container.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, {
      useValue: createMockFileSystemProvider(),
    });

    registerTaskSpecsServices(container, makeLogger());

    // No spawner, no degradation reporter — both optional, and their absence
    // is the VS Code and CLI configuration, not an error. The git execution
    // seam itself is always registered by this composition root.
    expect(container.isRegistered(VISIBILITY_EXEC_GIT_TOKEN)).toBe(true);
    expect(container.resolve(VISIBILITY_EXEC_GIT_TOKEN)).toBeInstanceOf(
      Function,
    );
    const resolved = container.resolve(TASK_FOLDER_VISIBILITY_TOKEN);
    expect(resolved).toBeInstanceOf(GitTaskFolderVisibility);
    // Singleton: the writer and any future consumer share one cache.
    expect(container.resolve(TASK_FOLDER_VISIBILITY_TOKEN)).toBe(resolved);
  });

  it('takes the bound spawner when the host registers the mirrored token', () => {
    const container = rootContainer.createChildContainer();
    const spawner = { spawnProcess: jest.fn() };
    container.register(TOKENS.LOGGER, { useValue: makeLogger() });
    container.register(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, {
      useValue: createMockFileSystemProvider(),
    });
    container.register(SDK_PROCESS_SPAWNER_TOKEN, { useValue: spawner });

    registerTaskSpecsServices(container, makeLogger());

    const resolved = container.resolve<GitTaskFolderVisibility>(
      TASK_FOLDER_VISIBILITY_TOKEN,
    );
    expect(
      (resolved as unknown as { spawner: unknown }).spawner,
    ).toBe(spawner);
  });
});


describe('GitTaskFolderVisibility create deadlines', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const options = () => ({
    requestId: 'visibility-trace',
    preClaimDeadlineMs: Date.now() + 100,
  });

  it('forwards queue and execution budgets, traces the refresh and reuses it while warm', async () => {
    const { service, calls, logger } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });
    const budget = options();
    const names = await service.listBeyondWorkspace(ROOT, budget);
    expect(names).toContain('TASK_2026_401_11aa');
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect(call).toMatchObject({ queueDeadline: budget.preClaimDeadlineMs, timeoutMs: 100 });
    }
    for (const event of ['start', 'end']) {
      expect(logger.info).toHaveBeenCalledWith(
        '[task-specs] task create phase',
        expect.objectContaining({
          requestId: budget.requestId,
          phase: 'gitDiscovery',
          event,
          deadlineMs: budget.preClaimDeadlineMs,
        }),
      );
    }
    expect(await service.listBeyondWorkspace(ROOT, options())).toEqual(names);
    expect(calls).toHaveLength(3);
  });

  it('names a stalled Git discovery phase', async () => {
    const service = new GitTaskFolderVisibility(
      createMockFileSystemProvider(), makeLogger(), null, null,
      () => new Promise(() => undefined),
    );
    const pending = expect(service.listBeyondWorkspace(ROOT, options()))
      .rejects.toMatchObject({ code: 'TASK_CREATE_TIMEOUT', phase: 'gitDiscovery' });
    await jest.runAllTimersAsync();
    await pending;
  });

  it('reads the existing tracking ref when a cold-cache fetch exceeds its budget', async () => {
    const service = new GitTaskFolderVisibility(
      createMockFileSystemProvider(), makeLogger(), null, null,
      ([command]) => command === 'fetch'
        ? new Promise(() => undefined)
        : Promise.resolve({
            exitCode: 0, stderr: '',
            stdout: command === 'worktree' ? WORKTREE_LIST : LS_TREE,
          }),
    );
    const pending = service.listBeyondWorkspace(ROOT, {
      ...options(),
      preClaimDeadlineMs: Date.now() + FETCH_TIMEOUT_MS + 100,
    });
    await jest.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    await expect(pending).resolves.toContain('TASK_2026_401_11aa');
  });

  it('returns a typed failure when the fetch exhausts the overall deadline', async () => {
    const service = new GitTaskFolderVisibility(
      createMockFileSystemProvider(), makeLogger(), null, null,
      ([command]) => command === 'fetch'
        ? new Promise(() => undefined)
        : Promise.resolve({ exitCode: 0, stderr: '', stdout: WORKTREE_LIST }),
    );
    const pending = expect(service.listBeyondWorkspace(ROOT, options()))
      .rejects.toMatchObject({ code: 'TASK_CREATE_TIMEOUT', phase: 'gitFetch' });
    await jest.runAllTimersAsync();
    await pending;
  });

  it('names a stalled sibling read and does not cache a partial snapshot', async () => {
    const { service, fs, calls } = makeService({ worktree: { stdout: WORKTREE_LIST } });
    fs.readDirectory.mockImplementationOnce(() => new Promise(() => undefined));
    const pending = expect(service.listBeyondWorkspace(ROOT, options()))
      .rejects.toMatchObject({ code: 'TASK_CREATE_TIMEOUT', phase: 'siblingScan' });
    await jest.runAllTimersAsync();
    await pending;

    await expect(service.listBeyondWorkspace(ROOT, options()))
      .resolves.toContain('TASK_2026_310_c0de');
    expect(calls.filter(({ args }) => args[0] === 'worktree')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// describeWorktrees — the local-only worktree half (TASK_2026_2412 Comp 15A)
// ---------------------------------------------------------------------------

describe('GitTaskFolderVisibility.describeWorktrees', () => {
  afterEach(() => jest.useRealTimers());

  it('lists the other worktrees with their task folders and never touches the network', async () => {
    const { service, subcommands } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    const result = await service.describeWorktrees(ROOT);

    expect(result).toEqual({
      listed: true,
      worktrees: [
        {
          path: SIBLING,
          branch: 'feature',
          isMain: false,
          folderNames: ['TASK_2026_310_c0de'],
        },
      ],
    });
    expect(subcommands()).toEqual(['worktree']);
    expect(subcommands()).not.toContain('fetch');
    expect(subcommands()).not.toContain('ls-tree');
  });

  it('skips the task directory of a replaced checkout during a forced inventory', async () => {
    const { service, fs, subcommands } = makeService({ worktree: { stdout: WORKTREE_LIST } });
    fs.readFile.mockRejectedValue(new Error('linked Git marker was removed'));
    const [first, second] = await Promise.all([
      service.describeWorktrees(ROOT, { refresh: true }),
      service.describeWorktrees(ROOT, { refresh: true }),
    ]);
    expect(first).toBe(second);
    expect(first.worktrees[0]).toMatchObject({ folderNames: [], unreadable: true });
    expect(fs.readDirectory).not.toHaveBeenCalled();
    expect(subcommands()).toEqual(['worktree']);
  });

  it('skips the task directory when the Git backlink points to a different checkout', async () => {
    const { service, fs } = makeService({ worktree: { stdout: WORKTREE_LIST } });
    const admin = path.join(ROOT, '.git', 'worktrees', 'feature');
    fs.readFile
      .mockResolvedValueOnce(`gitdir: ${admin}\n`)
      .mockResolvedValueOnce(path.join(ROOT, '.git'));

    const result = await service.describeWorktrees(ROOT);

    expect(result.worktrees[0]).toMatchObject({ folderNames: [], unreadable: true });
    expect(fs.readFile).toHaveBeenCalledWith(path.join(admin, 'gitdir'));
    expect(fs.readDirectory).not.toHaveBeenCalled();
  });

  it('keeps the main worktree, flagged isMain, when called from a linked worktree', async () => {
    const { service } = makeService({ worktree: { stdout: WORKTREE_LIST } });

    const result = await service.describeWorktrees(SIBLING);

    expect(result.listed).toBe(true);
    expect(result.worktrees).toEqual([
      expect.objectContaining({ branch: 'main', isMain: true, folderNames: [] }),
    ]);
  });

  it('reports a detached HEAD as a null branch', async () => {
    const detached = WORKTREE_LIST.replace('branch refs/heads/feature', 'detached');
    const { service } = makeService({ worktree: { stdout: detached } });

    const result = await service.describeWorktrees(ROOT);

    expect(result.worktrees[0].branch).toBeNull();
  });

  it('answers listed: false, and reports the failure, when git cannot list worktrees', async () => {
    const { service, degradation, subcommands } = makeService({
      worktree: new Error('spawn git ENOENT'),
    });

    await expect(service.describeWorktrees(ROOT)).resolves.toEqual({
      listed: false,
      worktrees: [],
    });
    expect(subcommands()).toEqual(['worktree']);
    expect(degradation.report).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'task-visibility.worktree-list-failed' }),
    );
  });

  it('answers listed: false on a non-zero exit too', async () => {
    const { service } = makeService({
      worktree: { exitCode: 128, stderr: 'fatal: not a git repository' },
    });

    await expect(service.describeWorktrees(ROOT)).resolves.toEqual({
      listed: false,
      worktrees: [],
    });
  });

  it('isolates an unreadable worktree to an empty folder list', async () => {
    const { service } = makeService(
      { worktree: { stdout: WORKTREE_LIST } },
      { readDirectoryThrows: true },
    );

    const result = await service.describeWorktrees(ROOT);

    expect(result.listed).toBe(true);
    // PR #1697 review: the failure is kept so the resolver never reads the
    // empty list as "the folder is not there".
    expect(result.worktrees[0]).toEqual(
      expect.objectContaining({ path: SIBLING, folderNames: [], unreadable: true }),
    );
  });

  it.each(['ENOENT', 'ENOTDIR', 'FileNotFound', 'FileNotADirectory'])(
    'marks nothing unreadable when the specs directory is confirmed absent (%s)',
    async (code) => {
      const { service, fs, degradation } = makeService({ worktree: { stdout: WORKTREE_LIST } });
      fs.readDirectory.mockRejectedValue(Object.assign(new Error('absent'), { code }));

      const result = await service.describeWorktrees(ROOT);

      expect(result.worktrees[0].folderNames).toEqual([]);
      expect(result.worktrees[0].unreadable).toBeUndefined();
      expect(degradation.report).not.toHaveBeenCalled();
    },
  );

  // PR #1703 review: `exists()` answers `false` for an access failure too, so
  // an ancestor that denies traversal must surface as unreadable, not empty.
  it.each(['EACCES', 'EPERM'])(
    'keeps an access failure (%s) as unreadable evidence without consulting exists()',
    async (code) => {
      const { service, fs, degradation } = makeService({ worktree: { stdout: WORKTREE_LIST } });
      fs.exists.mockResolvedValue(false);
      fs.readDirectory.mockRejectedValue(Object.assign(new Error('denied'), { code }));

      const result = await service.describeWorktrees(ROOT);

      expect(result.worktrees[0]).toEqual(
        expect.objectContaining({ path: SIBLING, folderNames: [], unreadable: true }),
      );
      expect(fs.exists).not.toHaveBeenCalled();
      expect(degradation.report).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'task-visibility.worktree-scan-failed' }),
      );
    },
  );

  it('keeps the allocation path best-effort: an access failure contributes no names', async () => {
    const { service, fs } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: '' },
    });
    fs.readDirectory.mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));

    await expect(service.listBeyondWorkspace(ROOT)).resolves.toEqual([]);
  });

  // PR #1703 review: the open checkout is excluded by canonical identity. Opened
  // through a junction/symlink, git lists the real path, which is not another
  // worktree.
  describe('with an aliased open checkout', () => {
    let tmp: string;
    let real: string;
    let alias: string;
    beforeEach(() => {
      tmp = realFs.mkdtempSync(path.join(os.tmpdir(), 'ptah-visibility-'));
      real = path.join(tmp, 'repo');
      alias = path.join(tmp, 'alias');
      realFs.mkdirSync(real);
      realFs.symlinkSync(real, alias, process.platform === 'win32' ? 'junction' : 'dir');
    });
    afterEach(() => {
      // Unlink the alias first so the recursive removal never follows it.
      realFs.unlinkSync(alias);
      realFs.rmSync(tmp, { recursive: true, force: true });
    });

    it('does not report the open checkout as another worktree', async () => {
      const listing = [
        `worktree ${real.split(path.sep).join('/')}`,
        'HEAD 1111111111111111111111111111111111111111',
        'branch refs/heads/main',
        '',
        `worktree ${SIBLING}`,
        'HEAD 2222222222222222222222222222222222222222',
        'branch refs/heads/feature',
        '',
      ].join('\n');
      const { service } = makeService({ worktree: { stdout: listing } });

      const result = await service.describeWorktrees(alias);

      expect(result.worktrees.map((w) => w.path)).toEqual([SIBLING]);
    });

    it('coalesces cold registration lookups without reading specs and reuses a cached match', async () => {
      const listing = [
        `worktree ${ROOT}`,
        'HEAD 1111111111111111111111111111111111111111',
        'branch refs/heads/main',
        '',
        `worktree ${real.split(path.sep).join('/')}`,
        'HEAD 2222222222222222222222222222222222222222',
        'branch refs/heads/feature',
        '',
      ].join('\n');
      const worktree = { stdout: listing };
      const { service, fs, subcommands } = makeService({ worktree });
      const target = await canonicalPath(alias);
      if (target === null) throw new Error('Expected the fixture alias to resolve');

      const matches = await Promise.all([
        service.findWorktreeRegistration(ROOT, target),
        service.findWorktreeRegistration(ROOT, target),
      ]);

      for (const match of matches) expect(match).toMatchObject({ branch: 'feature' });
      expect(subcommands()).toEqual(['worktree']);
      expect(fs.readDirectory).not.toHaveBeenCalled();

      await service.describeWorktrees(ROOT);
      await expect(service.findWorktreeRegistration(ROOT, target)).resolves.toMatchObject({
        branch: 'feature',
      });
      expect(subcommands()).toEqual(['worktree', 'worktree']);

      const refreshOnly = path.join(real, 'refresh-only').split(path.sep).join('/');
      expect(knownWorktreeOwner(refreshOnly)).toBeUndefined();
      worktree.stdout = [
        listing.replace('refs/heads/feature', 'refs/heads/next'),
        '',
        `worktree ${refreshOnly}`,
        'HEAD 3333333333333333333333333333333333333333',
        'branch refs/heads/refresh-only',
        '',
      ].join('\n');
      fs.readDirectory.mockClear();
      const refreshed = await Promise.all([
        service.findWorktreeRegistration(ROOT, target, { refresh: true }),
        service.findWorktreeRegistration(ROOT, target, { refresh: true }),
      ]);
      for (const match of refreshed) expect(match).toMatchObject({ branch: 'next' });
      expect(knownWorktreeOwner(refreshOnly)).toBe(ROOT);
      expect(subcommands()).toEqual(['worktree', 'worktree', 'worktree']);
      expect(fs.readDirectory).not.toHaveBeenCalled();
    });
  });

  // PR #1697 review: an older scan that finishes last must not replace the
  // cache a newer refresh already published.
  it('keeps a completed refresh when an older overlapping scan finishes later', async () => {
    const { service, fs } = makeService({ worktree: { stdout: WORKTREE_LIST } });
    let releaseOld: (entries: Array<{ name: string; type: FileType }>) => void = () => undefined;
    let started!: () => void;
    const firstRead = new Promise<void>(resolve => { started = resolve; });
    fs.readDirectory
      .mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; started(); }))
      .mockImplementationOnce(async () => [{ name: 'TASK_NEW', type: FileType.Directory }]);

    const older = service.describeWorktrees(ROOT);
    await firstRead;
    const newer = await service.describeWorktrees(ROOT, { refresh: true });
    releaseOld([{ name: 'TASK_OLD', type: FileType.Directory }]);
    await older;

    expect(newer.worktrees[0].folderNames).toEqual(['TASK_NEW']);
    const cached = await service.describeWorktrees(ROOT);
    expect(cached.worktrees[0].folderNames).toEqual(['TASK_NEW']);
  });

  it('serves the cache inside the TTL and re-reads after it', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-09-09T00:00:00.000Z'));
    const { service, subcommands } = makeService({ worktree: { stdout: WORKTREE_LIST } });

    const first = await service.describeWorktrees(ROOT);
    const second = await service.describeWorktrees(ROOT);
    expect(second).toEqual({ ...first, fromCache: true });
    expect(subcommands()).toEqual(['worktree']);

    jest.setSystemTime(Date.now() + VISIBILITY_CACHE_TTL_MS + 1);
    await service.describeWorktrees(ROOT);
    expect(subcommands()).toEqual(['worktree', 'worktree']);
  });

  it('bypasses a fresh cache once with refresh: true and stores the new answer', async () => {
    const { service, subcommands } = makeService({ worktree: { stdout: WORKTREE_LIST } });

    await service.describeWorktrees(ROOT);
    await service.describeWorktrees(ROOT, { refresh: true });
    await service.describeWorktrees(ROOT);

    expect(subcommands()).toEqual(['worktree', 'worktree']);
  });

  it('shares one in-flight scan between concurrent callers', async () => {
    const { service, subcommands } = makeService({ worktree: { stdout: WORKTREE_LIST } });

    const [a, b] = await Promise.all([
      service.describeWorktrees(ROOT),
      service.describeWorktrees(ROOT),
    ]);

    expect(a).toBe(b);
    expect(subcommands()).toEqual(['worktree']);
  });

  it('shares one fresh scan across concurrent requests from the same name-only notice', async () => {
    const outcomes = { worktree: { stdout: WORKTREE_LIST } };
    const { service, fs, subcommands } = makeService(outcomes);
    const cached = await service.describeWorktrees(ROOT);
    expect(cached.worktrees).toHaveLength(1);
    fs.readDirectory.mockClear();
    const remaining = 'D:/repos/ptah-worktrees/remaining';
    outcomes.worktree.stdout = WORKTREE_LIST.replace(SIBLING, remaining);

    const requests = Array.from({ length: 8 }, () =>
      service.describeWorktrees(ROOT, { refreshGeneration: 'name-only-removal' }),
    );
    const results = await Promise.all(requests);

    expect(results[0].worktrees.map(({ path }) => path)).toEqual([remaining]);
    for (const result of results) expect(result).toBe(results[0]);
    expect(subcommands()).toEqual(['worktree', 'worktree']);
    expect(fs.readDirectory).toHaveBeenCalledTimes(1);

    await service.describeWorktrees(ROOT, { refreshGeneration: 'name-only-removal' });
    expect(subcommands()).toEqual(['worktree', 'worktree', 'worktree']);
  });

  it('starts a new scan after a newer removal even while the previous generation is reading', async () => {
    const outcomes = { worktree: { stdout: WORKTREE_LIST } };
    const { service, fs, subcommands } = makeService(outcomes);
    let releaseOld: (entries: Array<{ name: string; type: FileType }>) => void = () => undefined;
    let signalReading: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      signalReading = () => resolve();
    });
    fs.readDirectory.mockImplementationOnce(() => new Promise((resolve) => {
      releaseOld = resolve;
      signalReading();
    }));

    const older = service.describeWorktrees(ROOT, { refreshGeneration: 'first-removal' });
    await reading;
    outcomes.worktree.stdout = MAIN_ONLY_WORKTREE_LIST;

    const newer = service.describeWorktrees(ROOT, { refreshGeneration: 'second-removal' });
    try {
      expect(subcommands()).toEqual(['worktree', 'worktree']);
      await expect(newer).resolves.toEqual({ listed: true, worktrees: [] });
    } finally {
      releaseOld([{ name: 'TASK_OLD', type: FileType.Directory }]);
    }

    await expect(older).resolves.toMatchObject({
      worktrees: [{ path: SIBLING, folderNames: ['TASK_OLD'] }],
    });
    await expect(service.describeWorktrees(ROOT)).resolves.toEqual({ ...await newer, fromCache: true });
  });

  it('keeps its cache apart from listBeyondWorkspace, whose behaviour is unchanged', async () => {
    const { service, subcommands } = makeService({
      worktree: { stdout: WORKTREE_LIST },
      'ls-tree': { stdout: LS_TREE },
    });

    await service.describeWorktrees(ROOT);
    const names = await service.listBeyondWorkspace(ROOT);

    expect([...names].sort()).toEqual([
      'TASK_2026_310_c0de',
      'TASK_2026_401_11aa',
      'TASK_2026_402_22bb',
    ]);
    expect(subcommands()).toEqual(['worktree', 'worktree', 'fetch', 'ls-tree']);
  });

  it('the no-op port answers listed: false', async () => {
    await expect(new NoOpTaskFolderVisibility().describeWorktrees()).resolves.toEqual({
      listed: false,
      worktrees: [],
    });
  });
});
