/**
 * GitStatusService — switch-freshness specs (F2, TASK_2026_154).
 *
 * Focus: `switchWorkspace` should NOT re-fetch `git:info` when the restored
 * cache entry was fetched within the freshness window; it MUST still fetch when
 * the entry is missing or stale. Watcher pushes and the initial listen fetch
 * are unaffected.
 *
 * `rpcCall` is mocked at the module boundary; VSCodeService is a minimal stub.
 */

import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { VSCodeService } from '@ptah-extension/core';
import { GIT_ROOT_MISSING_MESSAGE, MESSAGE_TYPES } from '@ptah-extension/shared';
import type { GitInfoResult } from '@ptah-extension/shared';
import { GitStatusService } from './git-status.service';

const mockRpcCall = jest.fn();
jest.mock('@ptah-extension/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    '@ptah-extension/core',
  );
  return {
    ...actual,
    rpcCall: (...args: unknown[]) => mockRpcCall(...args),
  };
});

function makeVscodeStub() {
  const _config = signal({
    isVSCode: false,
    theme: 'dark',
    workspaceRoot: '/ws/a',
    workspaceName: 'a',
    extensionUri: '',
    baseUri: '',
    iconUri: '',
    userIconUri: '',
    panelId: '',
    isElectron: true,
  });
  return {
    config: _config.asReadonly(),
    isConnected: signal(false).asReadonly(),
    getState: jest.fn().mockReturnValue(null),
    setState: jest.fn(),
    postMessage: jest.fn(),
    messages$: { pipe: jest.fn() },
    handleMessage: jest.fn(),
    handledMessageTypes: [],
  };
}

function gitInfo(overrides: Partial<GitInfoResult> = {}): GitInfoResult {
  return {
    branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
    files: [{ path: 'a.ts', status: 'M', staged: false, isDirectory: false }],
    isGitRepo: true,
    ...overrides,
  } as GitInfoResult;
}

function rpcOk(data: GitInfoResult) {
  return { success: true, data };
}

describe('GitStatusService.switchWorkspace freshness (F2)', () => {
  let service: GitStatusService;

  beforeEach(() => {
    mockRpcCall.mockReset();
    TestBed.configureTestingModule({
      providers: [
        GitStatusService,
        { provide: VSCodeService, useValue: makeVscodeStub() },
      ],
    });
    service = TestBed.inject(GitStatusService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('fetches git:info on first switch to an uncached workspace', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
      workspaceRoot: '/ws/a',
    }, 75_000);
  });

  it('skips the eager fetch when switching back within the freshness window', async () => {
    // Populate /ws/a with freshly fetched data.
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();
    expect(mockRpcCall).toHaveBeenCalledTimes(1);

    // Switch to B (uncached → fetch), then back to A (fresh → skip).
    mockRpcCall.mockClear();
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo({ isGitRepo: true })));
    service.switchWorkspace('/ws/b');
    await Promise.resolve();
    await Promise.resolve();
    expect(mockRpcCall).toHaveBeenCalledTimes(1); // B fetched

    mockRpcCall.mockClear();
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    // A was fetched < 5s ago → no redundant fetch.
    expect(mockRpcCall).not.toHaveBeenCalled();

    // Cached signals are restored.
    expect(service.isGitRepo()).toBe(true);
    expect(service.branchName()).toBe('main');
  });

  it('fetches again when the cached entry is stale (older than the TTL)', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();

    // Move to B.
    service.switchWorkspace('/ws/b');
    await Promise.resolve();
    await Promise.resolve();

    // Simulate time passing beyond the freshness TTL (5s).
    const realNow = Date.now;
    const advanced = realNow() + 6_000;
    jest.spyOn(Date, 'now').mockReturnValue(advanced);

    mockRpcCall.mockClear();
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
      workspaceRoot: '/ws/a',
    }, 75_000);

    (Date.now as jest.Mock).mockRestore();
  });

  it('a git:status-update push refreshes the fresh cache so switch-back still skips', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.startListening(); // active = null until switch; fires initial fetch
    await Promise.resolve();

    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();

    // A push for /ws/a keeps it fresh. Routed exactly as
    // MessageRouterService would deliver it — no raw window event.
    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: {
        ...gitInfo({ isGitRepo: true }),
        workspaceRoot: '/ws/a',
      },
    });
    await Promise.resolve();

    service.switchWorkspace('/ws/b');
    await Promise.resolve();
    await Promise.resolve();
    mockRpcCall.mockClear();

    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    expect(mockRpcCall).not.toHaveBeenCalled();

    service.stopListening();
  });
});

// ============================================================================

describe('GitStatusService git:info result handling (TASK_2026_437)', () => {
  let service: GitStatusService;

  async function flush(): Promise<void> {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  }

  beforeEach(() => {
    mockRpcCall.mockReset();
    TestBed.configureTestingModule({
      providers: [
        GitStatusService,
        { provide: VSCodeService, useValue: makeVscodeStub() },
      ],
    });
    service = TestBed.inject(GitStatusService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it('sets statusUnavailable from the git:info RPC and clears it on a later result without the flag', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ files: [], statusUnavailable: 'output-too-large' })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.statusUnavailable()).toBe('output-too-large');
    expect(service.isStatusUnavailable()).toBe(true);

    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.startListening(); // eager git:info fetch for /ws/a
    await flush();
    expect(service.isStatusUnavailable()).toBe(false);
    expect(service.changedFileCount()).toBe(1);
  });

  it('restores the flag per workspace from the cache on switch', async () => {
    mockRpcCall.mockResolvedValueOnce(
      rpcOk(gitInfo({ files: [], statusUnavailable: 'output-too-large' })),
    );
    service.switchWorkspace('/ws/a');
    await flush();

    mockRpcCall.mockResolvedValueOnce(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/b');
    expect(service.isStatusUnavailable()).toBe(false); // uncached reset
    await flush();
    expect(service.isStatusUnavailable()).toBe(false);

    service.switchWorkspace('/ws/a'); // fresh cache → no fetch
    expect(service.isStatusUnavailable()).toBe(true);
  });

  it('applies a result whose branch name is empty (detached / unborn HEAD)', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(
        gitInfo({
          branch: { branch: '', upstream: null, ahead: 0, behind: 0 },
        }),
      ),
    );
    service.switchWorkspace('/ws/a');
    await flush();

    expect(service.isGitRepo()).toBe(true);
    expect(service.branchName()).toBe('');
    expect(service.changedFileCount()).toBe(1);
  });

  it('publishes the operation in progress and clears it on a result without one (TASK_2026_576 Batch 54)', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(
        gitInfo({
          operation: { kind: 'rebase', conflictedPaths: ['src/a.ts'] },
        }),
      ),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.operation()).toEqual({
      kind: 'rebase',
      conflictedPaths: ['src/a.ts'],
    });

    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    await service.refresh();
    expect(service.operation()).toBeNull();
  });

  it('keeps the operation when a later read is unavailable (stale)', async () => {
    mockRpcCall.mockResolvedValueOnce(
      rpcOk(gitInfo({ operation: { kind: 'merge', conflictedPaths: [] } })),
    );
    service.switchWorkspace('/ws/a');
    await flush();

    mockRpcCall.mockResolvedValueOnce(
      rpcOk(gitInfo({ files: [], statusUnavailable: 'timeout' })),
    );
    await service.refresh();

    expect(service.staleReason()).toBe('timeout');
    expect(service.operation()).toEqual({ kind: 'merge', conflictedPaths: [] });
  });

  it.each([
    ['an unknown kind', { kind: 'revert', conflictedPaths: [] }],
    ['a non-object', 'rebase'],
  ])('reads %s as no operation', async (_label, operation) => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ operation } as unknown as Partial<GitInfoResult>)),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.operation()).toBeNull();
  });

  it('drops non-string conflicted paths', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(
        gitInfo({
          operation: {
            kind: 'merge',
            conflictedPaths: ['a.ts', 3, ''],
          },
        } as unknown as Partial<GitInfoResult>),
      ),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.operation()).toEqual({
      kind: 'merge',
      conflictedPaths: ['a.ts'],
    });
  });

  it('still drops a result missing branch or files', async () => {
    mockRpcCall.mockResolvedValue({
      success: true,
      data: { files: [], isGitRepo: true },
    });
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.isGitRepo()).toBe(false);

    mockRpcCall.mockResolvedValue({
      success: true,
      data: {
        branch: { branch: 'main', upstream: null, ahead: 0, behind: 0 },
        isGitRepo: true,
      },
    });
    service.startListening();
    await flush();
    expect(service.isGitRepo()).toBe(false);
    expect(service.isLoading()).toBe(false);
  });

  it('keeps refresh best-effort and clears loading when git:info rejects', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await flush();
    mockRpcCall.mockRejectedValueOnce(new Error('transport down'));

    await expect(service.refresh()).resolves.toBeUndefined();

    expect(service.isLoading()).toBe(false);
  });

  it('clears loading when a refresh becomes stale after a workspace switch', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await flush();
    let finish: (value: unknown) => void = () => undefined;
    mockRpcCall.mockImplementationOnce(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const pending = service.refresh();
    service.switchWorkspace('/ws/b');
    finish(rpcOk(gitInfo()));

    await pending;

    expect(service.isLoading()).toBe(false);
  });

  it('does not clear isLoading when a stale fetch settles while a newer fetch is pending', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await flush();

    let finishFetchA: (value: unknown) => void = () => undefined;
    let finishFetchB: (value: unknown) => void = () => undefined;

    mockRpcCall
      .mockImplementationOnce(
        () => new Promise((resolve) => (finishFetchA = resolve)),
      )
      .mockImplementationOnce(
        () => new Promise((resolve) => (finishFetchB = resolve)),
      );

    const pendingA = service.refresh();
    service.switchWorkspace('/ws/b');

    expect(service.isLoading()).toBe(true);

    finishFetchA(rpcOk(gitInfo()));
    await pendingA;

    expect(service.isLoading()).toBe(true);

    finishFetchB(rpcOk(gitInfo()));
    await flush();

    expect(service.isLoading()).toBe(false);
  });

  it('keeps the newer response when two same-workspace fetches settle out of order', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await flush();

    let finishOlder: (value: unknown) => void = () => undefined;
    mockRpcCall.mockImplementationOnce(
      () => new Promise((resolve) => (finishOlder = resolve)),
    );
    const older = service.refresh();

    mockRpcCall.mockResolvedValueOnce(
      rpcOk(
        gitInfo({
          branch: { branch: 'newer', upstream: null, ahead: 0, behind: 0 },
        }),
      ),
    );
    await service.refresh();
    expect(service.branchName()).toBe('newer');

    finishOlder(
      rpcOk(
        gitInfo({
          branch: { branch: 'older', upstream: null, ahead: 0, behind: 0 },
        }),
      ),
    );
    await older;

    expect(service.branchName()).toBe('newer');
  });

  it('does not stay loading when a switch back to a fresh workspace leaves another fetch pending', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/a');
    await flush();

    mockRpcCall.mockImplementationOnce(() => new Promise(() => undefined));
    service.switchWorkspace('/ws/b');
    expect(service.isLoading()).toBe(true);

    service.switchWorkspace('/ws/a');

    expect(service.isLoading()).toBe(false);
  });
});

// ============================================================================

describe('GitStatusService keeps last good data when status is unavailable (TASK_2026_576 RC3)', () => {
  let service: GitStatusService;

  const GOOD_FILES = [
    { path: 'kept.ts', status: 'M', staged: true, isDirectory: false },
    { path: 'other.ts', status: 'A', staged: false, isDirectory: false },
  ] as GitInfoResult['files'];
  const GOOD_BRANCH = {
    branch: 'feature/kept',
    upstream: 'origin/feature/kept',
    ahead: 1,
    behind: 0,
  };

  async function flush(): Promise<void> {
    for (let i = 0; i < 3; i++) await Promise.resolve();
  }

  function unavailable(
    reason: NonNullable<GitInfoResult['statusUnavailable']>,
  ): GitInfoResult {
    return gitInfo({
      branch: { branch: '', upstream: null, ahead: 0, behind: 0 },
      files: [],
      statusUnavailable: reason,
    });
  }

  function push(data: GitInfoResult, workspaceRoot: string): void {
    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: { ...data, workspaceRoot },
    });
  }

  beforeEach(() => {
    mockRpcCall.mockReset();
    TestBed.configureTestingModule({
      providers: [
        GitStatusService,
        { provide: VSCodeService, useValue: makeVscodeStub() },
      ],
    });
    service = TestBed.inject(GitStatusService);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it.each(['timeout', 'error', 'locked', 'output-too-large'] as const)(
    'keeps the previous files, branch and repo flag on a %s result and marks them stale',
    async (reason) => {
      mockRpcCall.mockResolvedValue(
        rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
      );
      service.switchWorkspace('/ws/a');
      await flush();
      expect(service.isStale()).toBe(false);

      mockRpcCall.mockResolvedValue(rpcOk(unavailable(reason)));
      await service.refresh();

      expect(service.files()).toEqual(GOOD_FILES);
      expect(service.branch()).toEqual(GOOD_BRANCH);
      expect(service.isGitRepo()).toBe(true);
      expect(service.statusUnavailable()).toBe(reason);
      expect(service.staleReason()).toBe(reason);
      expect(service.isStale()).toBe(true);
    },
  );

  it('keeps the last good data across repeated failures and clears stale on the next good result', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
    );
    service.switchWorkspace('/ws/a');
    await flush();

    mockRpcCall.mockResolvedValue(rpcOk(unavailable('timeout')));
    await service.refresh();
    mockRpcCall.mockResolvedValue(rpcOk(unavailable('locked')));
    await service.refresh();

    expect(service.files()).toEqual(GOOD_FILES);
    expect(service.staleReason()).toBe('locked');

    mockRpcCall.mockResolvedValue(rpcOk(gitInfo({ files: [] })));
    await service.refresh();

    expect(service.files()).toEqual([]);
    expect(service.branchName()).toBe('main');
    expect(service.statusUnavailable()).toBeNull();
    expect(service.staleReason()).toBeNull();
    expect(service.isStale()).toBe(false);
  });

  it('shows the unavailable result as is when no previous good entry exists', async () => {
    mockRpcCall.mockResolvedValue(rpcOk(unavailable('timeout')));
    service.switchWorkspace('/ws/a');
    await flush();

    expect(service.files()).toEqual([]);
    expect(service.isGitRepo()).toBe(true);
    expect(service.statusUnavailable()).toBe('timeout');
    expect(service.staleReason()).toBeNull();
    expect(service.isStale()).toBe(false);
  });

  it('does not keep a previous "not a repository" result as last good data', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ isGitRepo: false, files: [] })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    expect(service.isGitRepo()).toBe(false);

    mockRpcCall.mockResolvedValue(rpcOk(unavailable('error')));
    await service.refresh();

    // A status failure is never shown as "not a repository".
    expect(service.isGitRepo()).toBe(true);
    expect(service.statusUnavailable()).toBe('error');
    expect(service.isStale()).toBe(false);
  });

  it('keeps last good data for a background workspace from its own cache only', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/b');
    await flush();
    service.startListening();
    await flush();

    // Background /ws/a fails: its own cached data is kept, /ws/b is untouched.
    push(unavailable('locked'), '/ws/a');
    expect(service.branchName()).toBe('main');
    expect(service.isStale()).toBe(false);

    service.switchWorkspace('/ws/a'); // fresh cache → no fetch
    expect(service.files()).toEqual(GOOD_FILES);
    expect(service.branch()).toEqual(GOOD_BRANCH);
    expect(service.staleReason()).toBe('locked');
  });

  it("never keeps another workspace's data for a workspace with no previous entry", async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    service.startListening();
    await flush();

    // A failed result for never-seen /ws/c while /ws/a is active.
    push(unavailable('timeout'), '/ws/c');
    expect(service.files()).toEqual(GOOD_FILES);
    expect(service.isStale()).toBe(false);

    service.switchWorkspace('/ws/c'); // fresh cache → no fetch
    expect(service.files()).toEqual([]);
    expect(service.statusUnavailable()).toBe('timeout');
    expect(service.staleReason()).toBeNull();
  });

  it('restores the stale marker per workspace on switch', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    mockRpcCall.mockResolvedValue(rpcOk(unavailable('timeout')));
    await service.refresh();
    expect(service.isStale()).toBe(true);

    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    service.switchWorkspace('/ws/b');
    expect(service.isStale()).toBe(false); // uncached reset
    await flush();
    expect(service.isStale()).toBe(false);

    service.switchWorkspace('/ws/a'); // fresh cache → no fetch
    expect(service.staleReason()).toBe('timeout');
    expect(service.files()).toEqual(GOOD_FILES);
  });

  it('clears the stale marker when the active workspace state is removed', async () => {
    mockRpcCall.mockResolvedValue(
      rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
    );
    service.switchWorkspace('/ws/a');
    await flush();
    mockRpcCall.mockResolvedValue(rpcOk(unavailable('error')));
    await service.refresh();

    service.removeWorkspaceState('/ws/a');

    expect(service.isStale()).toBe(false);
    expect(service.files()).toEqual([]);
  });

  describe('when the git:info read itself fails', () => {
    async function loadGood(): Promise<void> {
      mockRpcCall.mockResolvedValue(
        rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })),
      );
      service.switchWorkspace('/ws/a');
      await flush();
    }

    function expectKeptAndStale(reason: string): void {
      expect(service.files()).toEqual(GOOD_FILES);
      expect(service.branch()).toEqual(GOOD_BRANCH);
      expect(service.isGitRepo()).toBe(true);
      expect(service.statusUnavailable()).toBe(reason);
      expect(service.staleReason()).toBe(reason);
      expect(service.isStale()).toBe(true);
      expect(service.isLoading()).toBe(false);
    }

    it('keeps the last list and marks it stale with "timeout" on an RPC timeout', async () => {
      await loadGood();
      // rpcCall resolves its own timeout rather than rejecting.
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });

      await service.refresh();

      expectKeptAndStale('timeout');
    });

    it('skips the automatic re-fetch on switching back while the timeout backoff holds, but still lets Retry through (#1602)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });
      await service.refresh();
      expectKeptAndStale('timeout');

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();

      // Switching back to the timed-out root right away must not spawn
      // another `git:info` read — only an idle host can answer any faster,
      // and another read right now would just queue behind the same stall.
      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBe('timeout');

      // Retry is an explicit user action, not an automatic switch, so it
      // always attempts — backoff or not.
      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      await service.refresh();
      expect(mockRpcCall).toHaveBeenCalledTimes(1);
      expect(service.statusUnavailable()).toBeNull();
    });

    it('re-fetches on switching back once the timeout backoff window has passed (#1602)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });
      await service.refresh();
      expectKeptAndStale('timeout');

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();

      const realNow = Date.now;
      const advanced = realNow() + GitStatusService.TIMEOUT_BACKOFF_MS + 1;
      jest.spyOn(Date, 'now').mockReturnValue(advanced);
      try {
        mockRpcCall.mockClear();
        mockRpcCall.mockResolvedValue(rpcOk(gitInfo({ files: [] })));

        service.switchWorkspace('/ws/a');
        await flush();

        expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
          workspaceRoot: '/ws/a',
        }, 75_000);
        expect(service.statusUnavailable()).toBeNull();
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
    });

    it('marks a root the backend refused as "root-unavailable", not a generic error (S2)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'This worktree is no longer available.',
      });

      await service.refresh();

      expectKeptAndStale('root-unavailable');
    });

    it('marks a missing root as "root-unavailable" and suppresses the next read for it (PR #1012 F2)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: GIT_ROOT_MISSING_MESSAGE,
      });

      await service.refresh();

      expectKeptAndStale('root-unavailable');

      // The refused root is not read again while the backoff window holds.
      mockRpcCall.mockClear();
      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      await service.refresh();

      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBe('root-unavailable');
    });

    it('lets the Retry refresh path read again once the backoff window has passed (PR #1012 F2)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: GIT_ROOT_MISSING_MESSAGE,
      });

      await service.refresh();

      expectKeptAndStale('root-unavailable');

      // Retry reaches this service as `refresh()` (the review shell's Retry
      // and the attention notice action). Past the refusal window the root
      // is read again.
      const realNow = Date.now;
      const advanced = realNow() + GitStatusService.UNAVAILABLE_ROOT_BACKOFF_MS + 1;
      jest.spyOn(Date, 'now').mockReturnValue(advanced);
      try {
        mockRpcCall.mockClear();
        mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));

        await service.refresh();

        expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
          workspaceRoot: '/ws/a',
        }, 75_000);
        expect(service.statusUnavailable()).toBeNull();
        expect(service.staleReason()).toBeNull();
        expect(service.isStale()).toBe(false);
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
    });

    it('applies a matching git:status-update push while the backoff holds (PR #1012 F2)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: GIT_ROOT_MISSING_MESSAGE,
      });

      await service.refresh();

      expectKeptAndStale('root-unavailable');

      service.startListening(); // the refused root is not fetched again
      mockRpcCall.mockClear();

      // A watcher push for the same root carries a read that already
      // succeeded on the host side; it applies without any fetch.
      service.handleMessage({
        type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
        payload: { ...gitInfo(), workspaceRoot: '/ws/a' },
      });

      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBeNull();
      expect(service.staleReason()).toBeNull();
      expect(service.branchName()).toBe('main');
      expect(service.changedFileCount()).toBe(1);
    });

    it('keeps the last list and marks it stale with "error" on a transport failure', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({ success: false, error: 'disconnected' });

      await service.refresh();

      expectKeptAndStale('error');
    });

    it('keeps the last list and marks it stale with "error" when git:info throws', async () => {
      await loadGood();
      mockRpcCall.mockRejectedValue(new Error('transport down'));

      await service.refresh();

      expectKeptAndStale('error');
    });

    it.each([
      ['no data', { success: true }],
      [
        'no files',
        { success: true, data: { branch: GOOD_BRANCH, isGitRepo: true } },
      ],
      ['no branch', { success: true, data: { files: [], isGitRepo: true } }],
    ])(
      'keeps the last list and marks it stale with "error" on a malformed payload (%s)',
      async (_label, response) => {
        await loadGood();
        mockRpcCall.mockResolvedValue(response);

        await service.refresh();

        expectKeptAndStale('error');
      },
    );

    it('invents no repository and no stale mark when there is no last good data', async () => {
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });
      service.switchWorkspace('/ws/a');
      await flush();

      expect(service.isGitRepo()).toBe(false);
      expect(service.files()).toEqual([]);
      expect(service.statusUnavailable()).toBeNull();
      expect(service.isStale()).toBe(false);

      mockRpcCall.mockRejectedValue(new Error('transport down'));
      await service.refresh();

      expect(service.isGitRepo()).toBe(false);
      expect(service.isStale()).toBe(false);
      expect(service.isLoading()).toBe(false);
    });

    it('clears the stale mark when the next read succeeds', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });
      await service.refresh();
      expect(service.isStale()).toBe(true);

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      await service.refresh();

      expect(service.isStale()).toBe(false);
      expect(service.staleReason()).toBeNull();
      expect(service.statusUnavailable()).toBeNull();
      expect(service.branchName()).toBe('main');
      expect(service.changedFileCount()).toBe(1);
    });

    it('does not re-trust failed-read data as fresh on switch back', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({ success: false, error: 'disconnected' });
      await service.refresh();

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      mockRpcCall.mockClear();

      service.switchWorkspace('/ws/a');
      expect(service.staleReason()).toBe('error'); // restored from cache
      expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
        workspaceRoot: '/ws/a',
      }, 75_000);
    });

    it('discards a failure for a workspace the user has left', async () => {
      await loadGood();
      let finishA: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishA = resolve)),
      );
      const pendingA = service.refresh();

      mockRpcCall.mockResolvedValue(
        rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'b-main' } })),
      );
      service.switchWorkspace('/ws/b');
      await flush();

      finishA({ success: false, error: 'RPC timeout: git:info' });
      await pendingA;

      // /ws/b is untouched ...
      expect(service.branchName()).toBe('b-main');
      expect(service.isStale()).toBe(false);
      expect(service.statusUnavailable()).toBeNull();
      // ... and switching back inside the timeout backoff, which skips the
      // re-read, shows /ws/a's kept data as stale rather than as current
      // (#1602).
      const realNow = Date.now;
      jest.spyOn(Date, 'now').mockReturnValue(realNow() + 6_000);
      try {
        service.switchWorkspace('/ws/a');
        expectKeptAndStale('timeout');
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
    });

    it('still backs off a root whose timeout resolves only after the user switched away (#1602)', async () => {
      await loadGood();
      let finishA: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishA = resolve)),
      );
      const pendingA = service.refresh();

      mockRpcCall.mockResolvedValue(
        rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'b-main' } })),
      );
      service.switchWorkspace('/ws/b');
      await flush();

      // A's own read times out only now, well after the user left it — the
      // cache/signals are correctly discarded (see the previous test), but
      // the root itself must still be remembered as having just timed out.
      finishA({ success: false, error: 'RPC timeout: git:info' });
      await pendingA;

      // Past the cache-freshness window but still inside the timeout
      // backoff: switching back to A must not spawn another `git:info`
      // read, or it would immediately re-hammer the same stalled host that
      // produced the late timeout in the first place.
      const realNow = Date.now;
      jest.spyOn(Date, 'now').mockReturnValue(realNow() + 6_000);
      try {
        mockRpcCall.mockClear();
        service.switchWorkspace('/ws/a');
        expect(mockRpcCall).not.toHaveBeenCalled();
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
    });

    it('shows a never-read root whose timeout resolved after switch-away as unavailable, not "not a Git repository" (#1602)', async () => {
      let finishA: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishA = resolve)),
      );
      service.switchWorkspace('/ws/a');

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();

      finishA({ success: false, error: 'RPC timeout: git:info' });
      await flush();

      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.isGitRepo()).toBe(false);
      expect(service.statusUnavailable()).toBe('timeout');
      expect(service.staleReason()).toBeNull();
      expect(service.isLoading()).toBe(false);
    });

    it('replaces a saved no-data timeout marker with a later failure, and a good Retry clears it (#1602)', async () => {
      let finishA: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishA = resolve)),
      );
      service.switchWorkspace('/ws/a');
      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      finishA({ success: false, error: 'RPC timeout: git:info' });
      await flush();
      service.switchWorkspace('/ws/a');
      expect(service.statusUnavailable()).toBe('timeout');
      service.switchWorkspace('/ws/b');

      const realNow = Date.now;
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(realNow() + GitStatusService.TIMEOUT_BACKOFF_MS + 1_000);
      try {
        mockRpcCall.mockClear();
        mockRpcCall.mockResolvedValue({ success: false, error: 'boom' });
        service.switchWorkspace('/ws/a');
        await flush();
        expect(mockRpcCall).toHaveBeenCalledTimes(1);
        expect(service.isGitRepo()).toBe(false);
        expect(service.statusUnavailable()).toBe('error');
        expect(service.staleReason()).toBeNull();

        mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
        await service.refresh();
        expect(service.statusUnavailable()).toBeNull();
        expect(service.isGitRepo()).toBe(true);
      } finally {
        (Date.now as jest.Mock).mockRestore();
      }
    });

    it.each(['retry', 'watcher push'] as const)(
      'ignores an older read that times out after a newer healthy %s (#1602)',
      async (newer) => {
        await loadGood();
        service.startListening();
        await flush();
        let finishOlder: (value: unknown) => void = () => undefined;
        mockRpcCall.mockImplementationOnce(
          () => new Promise((resolve) => (finishOlder = resolve)),
        );
        const older = service.refresh();
        const healthy = gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES });
        if (newer === 'retry') {
          mockRpcCall.mockResolvedValueOnce(rpcOk(healthy));
          await service.refresh();
        } else {
          push(healthy, '/ws/a');
        }
        finishOlder({ success: false, error: 'RPC timeout: git:info' });
        await older;
        expect(service.statusUnavailable()).toBeNull();

        mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
        service.switchWorkspace('/ws/b');
        await flush();
        const realNow = Date.now;
        // Past the 5 s cache freshness, inside the 30 s timeout backoff.
        jest.spyOn(Date, 'now').mockReturnValue(realNow() + 6_000);
        try {
          mockRpcCall.mockClear();
          mockRpcCall.mockResolvedValue(rpcOk(healthy));
          service.switchWorkspace('/ws/a');
          expect(service.statusUnavailable()).toBeNull();
          expect(service.files()).toEqual(GOOD_FILES);
          expect(mockRpcCall).toHaveBeenCalledTimes(1);
        } finally {
          (Date.now as jest.Mock).mockRestore();
        }
      },
    );

    it('keeps a healthy Retry that resolves after an older unavailable watcher push arrived (#1602)', async () => {
      await loadGood();
      service.startListening();
      await flush();
      let finishRetry: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishRetry = resolve)),
      );
      const retry = service.refresh();
      push(unavailable('timeout'), '/ws/a');
      expect(service.statusUnavailable()).toBe('timeout');

      finishRetry(rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })));
      await retry;
      expect(service.statusUnavailable()).toBeNull();
      expect(service.files()).toEqual(GOOD_FILES);
    });

    it('ends the outage of a root whose healthy Retry resolves after the user switched away (#1602)', async () => {
      await loadGood();
      const timeout = { success: false, error: 'RPC timeout: git:info' };
      mockRpcCall.mockResolvedValue(timeout);
      await service.refresh();
      const first = service.outageId();
      expect(first).not.toBeNull();

      let finishRetry: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishRetry = resolve)),
      );
      const retry = service.refresh();
      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      finishRetry(rpcOk(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES })));
      await retry;

      mockRpcCall.mockResolvedValue(timeout);
      service.switchWorkspace('/ws/a');
      await flush();
      await service.refresh();
      expect(service.statusUnavailable()).toBe('timeout');
      expect(service.outageId()).not.toBeNull();
      expect(service.outageId()).not.toBe(first);
    });

    it('keeps the outage id for an unchanged outage and advances it when an inactive root recovers and fails again (#1602)', async () => {
      await loadGood();
      expect(service.outageId()).toBeNull();
      mockRpcCall.mockResolvedValue({
        success: false,
        error: 'RPC timeout: git:info',
      });
      await service.refresh();
      const first = service.outageId();
      expect(first).not.toBeNull();

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      expect(service.outageId()).toBeNull();
      service.switchWorkspace('/ws/a');
      expect(service.outageId()).toBe(first);

      service.switchWorkspace('/ws/b');
      service.startListening();
      await flush();
      push(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES }), '/ws/a');
      push(unavailable('timeout'), '/ws/a');
      service.switchWorkspace('/ws/a');
      expect(service.statusUnavailable()).toBe('timeout');
      expect(service.outageId()).not.toBeNull();
      expect(service.outageId()).not.toBe(first);
    });

    it('discards a thrown failure superseded by a newer same-workspace read', async () => {
      await loadGood();
      let failOlder: (reason: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((_resolve, reject) => (failOlder = reject)),
      );
      const older = service.refresh();

      mockRpcCall.mockResolvedValueOnce(rpcOk(gitInfo()));
      await service.refresh();

      failOlder(new Error('transport down'));
      await older;

      expect(service.isStale()).toBe(false);
      expect(service.branchName()).toBe('main');
    });

    it('does not let an older structured failure overwrite a newer watcher failure of an inactive root (#1602)', async () => {
      await loadGood();
      let finishOlder: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishOlder = resolve)),
      );
      const older = service.refresh();

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      service.startListening();
      await flush();
      push(unavailable('locked'), '/ws/a');

      finishOlder(rpcOk(unavailable('output-too-large')));
      await older;

      // The watcher push stamped A's cache fresh, so this restores it as is.
      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBe('locked');
    });

    it('applies a healthy Retry that resolves after the user switched away and back inside the timeout backoff (#1602)', async () => {
      await loadGood();
      mockRpcCall.mockResolvedValue({ success: false, error: 'RPC timeout: git:info' });
      await service.refresh();
      expect(service.statusUnavailable()).toBe('timeout');

      let finishRetry: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishRetry = resolve)),
      );
      const retry = service.refresh();
      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();

      finishRetry(
        rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'recovered' }, files: GOOD_FILES })),
      );
      await retry;

      expect(service.statusUnavailable()).toBeNull();
      expect(service.outageId()).toBeNull();
      expect(service.branchName()).toBe('recovered');
      expect(service.isStale()).toBe(false);
    });

    it('keeps a newer timeout of an inactive root when an older RPC fails with another reason (#1617)', async () => {
      await loadGood();
      service.startListening();
      await flush();
      let finishOlder: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishOlder = resolve)),
      );
      const older = service.refresh();

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();
      // The newer observation of A is an unavailable watcher push.
      push(unavailable('timeout'), '/ws/a');

      // The older RPC answers with a different structured failure.
      finishOlder(rpcOk(unavailable('output-too-large')));
      await older;

      // Neither A's cached reason nor its timeout backoff may be replaced
      // by the older read: switching back inside the backoff neither
      // re-reads nor shows the older reason.
      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBe('timeout');
    });

    it.each(['watcher push', 'newer read'] as const)(
      'keeps the backoff of a newer timeout (%s) when an older read fails differently (#1602)',
      async (newer) => {
        await loadGood();
        service.startListening();
        await flush();
        let failOlder: (value: unknown) => void = () => undefined;
        mockRpcCall.mockImplementationOnce(
          () => new Promise((resolve) => (failOlder = resolve)),
        );
        const older = service.refresh();
        if (newer === 'watcher push') {
          push(unavailable('timeout'), '/ws/a');
        } else {
          mockRpcCall.mockResolvedValueOnce({
            success: false,
            error: 'RPC timeout: git:info',
          });
          await service.refresh();
        }
        expect(service.statusUnavailable()).toBe('timeout');

        failOlder({ success: false, error: 'boom' });
        await older;
        expect(service.statusUnavailable()).toBe('timeout');

        mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
        service.switchWorkspace('/ws/b');
        await flush();
        const realNow = Date.now;
        // Past the 5 s cache freshness, inside the 30 s timeout backoff.
        jest.spyOn(Date, 'now').mockReturnValue(realNow() + 6_000);
        try {
          mockRpcCall.mockClear();
          service.switchWorkspace('/ws/a');
          expect(mockRpcCall).not.toHaveBeenCalled();
          expect(service.statusUnavailable()).toBe('timeout');
        } finally {
          (Date.now as jest.Mock).mockRestore();
        }
      },
    );

    it.each([
      [
        'healthy result',
        'resolve',
        rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'before-removal' } })),
      ],
      ['timeout', 'resolve', { success: false, error: 'RPC timeout: git:info' }],
      ['rejected RPC', 'reject', new Error('transport down')],
    ] as const)(
      'discards a %s of a read pending when its workspace was removed, so reopening reads again',
      async (_label, settle, outcome) => {
        await loadGood();
        let finishOlder: (value: unknown) => void = () => undefined;
        let failOlder: (reason: unknown) => void = () => undefined;
        mockRpcCall.mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              finishOlder = resolve;
              failOlder = reject;
            }),
        );
        const older = service.refresh();
        service.removeWorkspaceState('/ws/a');

        if (settle === 'reject') failOlder(outcome);
        else finishOlder(outcome);
        await older;

        mockRpcCall.mockClear();
        mockRpcCall.mockResolvedValue(
          rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'reopened' } })),
        );
        service.switchWorkspace('/ws/a');
        expect(mockRpcCall).toHaveBeenCalledTimes(1);
        await flush();
        expect(service.branchName()).toBe('reopened');
        expect(service.statusUnavailable()).toBeNull();
      },
    );

    it('drops a pre-removal read that settles after reopening while the new read still owns loading', async () => {
      await loadGood();
      let finishOlder: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishOlder = resolve)),
      );
      const older = service.refresh();
      service.removeWorkspaceState('/ws/a');

      let finishNewer: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishNewer = resolve)),
      );
      service.switchWorkspace('/ws/a');
      expect(service.isLoading()).toBe(true);

      finishOlder(
        rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'before-removal' } })),
      );
      await older;
      expect(service.isLoading()).toBe(true);
      expect(service.branchName()).not.toBe('before-removal');

      finishNewer(rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'reopened' } })));
      await flush();
      expect(service.branchName()).toBe('reopened');
      expect(service.isLoading()).toBe(false);
    });

    it('keeps per-root read records only while a read is in flight', async () => {
      const rootReads = (): Map<string, unknown> =>
        (service as unknown as { rootReads: Map<string, unknown> }).rootReads;
      await loadGood();
      expect(rootReads().size).toBe(0);

      service.startListening();
      await flush();
      push(gitInfo({ branch: GOOD_BRANCH, files: GOOD_FILES }), '/ws/a');
      push(unavailable('timeout'), '/ws/a');
      expect(rootReads().size).toBe(0);

      let finishPending: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishPending = resolve)),
      );
      const pending = service.refresh();
      expect(rootReads().size).toBe(1);
      service.removeWorkspaceState('/ws/a');
      expect(rootReads().size).toBe(0);

      finishPending(rpcOk(gitInfo()));
      await pending;
      expect(rootReads().size).toBe(0);
    });

    it.each([
      ['a healthy result', rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'new' } }))],
      ['a timeout', { success: false, error: 'RPC timeout: git:info' }],
    ] as const)(
      'keeps the newer read (%s) of an inactive root when an older healthy read settles after it',
      async (label, newerOutcome) => {
        await loadGood();
        let finishOlder: (value: unknown) => void = () => undefined;
        mockRpcCall.mockImplementationOnce(
          () => new Promise((resolve) => (finishOlder = resolve)),
        );
        const older = service.refresh();
        let finishNewer: (value: unknown) => void = () => undefined;
        mockRpcCall.mockImplementationOnce(
          () => new Promise((resolve) => (finishNewer = resolve)),
        );
        const newer = service.refresh();

        mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
        service.switchWorkspace('/ws/b');
        await flush();

        finishNewer(newerOutcome);
        await newer;
        finishOlder(rpcOk(gitInfo({ branch: { ...GOOD_BRANCH, branch: 'old' } })));
        await older;

        if (label === 'a healthy result') {
          mockRpcCall.mockClear();
          service.switchWorkspace('/ws/a');
          expect(mockRpcCall).not.toHaveBeenCalled();
          expect(service.branchName()).toBe('new');
          return;
        }
        const realNow = Date.now;
        // Past the 5 s cache freshness, inside the 30 s timeout backoff.
        jest.spyOn(Date, 'now').mockReturnValue(realNow() + 6_000);
        try {
          mockRpcCall.mockClear();
          service.switchWorkspace('/ws/a');
          expect(mockRpcCall).not.toHaveBeenCalled();
          expect(service.statusUnavailable()).toBe('timeout');
        } finally {
          (Date.now as jest.Mock).mockRestore();
        }
      },
    );

    it('keeps the cached healthy snapshot when an unfenced structured failure settles for an inactive root', async () => {
      await loadGood();
      let finishPending: (value: unknown) => void = () => undefined;
      mockRpcCall.mockImplementationOnce(
        () => new Promise((resolve) => (finishPending = resolve)),
      );
      const pending = service.refresh();

      mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
      service.switchWorkspace('/ws/b');
      await flush();

      finishPending(rpcOk(unavailable('locked')));
      await pending;

      mockRpcCall.mockClear();
      service.switchWorkspace('/ws/a');
      expect(mockRpcCall).not.toHaveBeenCalled();
      expect(service.statusUnavailable()).toBeNull();
      expect(service.branch()).toEqual(GOOD_BRANCH);
    });
  });
});

// ============================================================================

describe('GitStatusService as a MessageHandler (C1)', () => {
  let service: GitStatusService;

  beforeEach(() => {
    mockRpcCall.mockReset();
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    TestBed.configureTestingModule({
      providers: [
        GitStatusService,
        { provide: VSCodeService, useValue: makeVscodeStub() },
      ],
    });
    service = TestBed.inject(GitStatusService);
  });

  it('declares exactly the shared GIT_STATUS_UPDATE type (C1 AC4)', () => {
    expect(service.handledMessageTypes).toEqual([
      MESSAGE_TYPES.GIT_STATUS_UPDATE,
    ]);
    // The literal the Electron watcher broadcasts — byte-identical (C1 AC2).
    expect(MESSAGE_TYPES.GIT_STATUS_UPDATE).toBe('git:status-update');
  });

  it('registers NO global message listener on startListening (C1 AC1)', () => {
    const addSpy = jest.spyOn(window, 'addEventListener');

    service.switchWorkspace('/ws/a');
    service.startListening();

    expect(
      addSpy.mock.calls.filter(([type]) => type === 'message'),
    ).toHaveLength(0);

    addSpy.mockRestore();
  });

  it('applies a routed push to the active workspace', async () => {
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();
    service.startListening();

    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: {
        branch: { branch: 'feature/x', upstream: null, ahead: 2, behind: 0 },
        files: [],
        isGitRepo: true,
        workspaceRoot: '/ws/a',
      },
    });

    expect(service.branchName()).toBe('feature/x');
    expect(service.changedFileCount()).toBe(0);
  });

  it('ignores a push that arrives before startListening', async () => {
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();

    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: {
        branch: {
          branch: 'never-applied',
          upstream: null,
          ahead: 0,
          behind: 0,
        },
        files: [],
        isGitRepo: true,
        workspaceRoot: '/ws/a',
      },
    });

    expect(service.branchName()).not.toBe('never-applied');
  });

  it('ignores a push after stopListening and leaves no timer pending (C1 AC3)', async () => {
    jest.useFakeTimers();
    try {
      service.switchWorkspace('/ws/a');
      await Promise.resolve();
      await Promise.resolve();
      service.startListening();
      service.stopListening();

      service.handleMessage({
        type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
        payload: {
          branch: {
            branch: 'after-stop',
            upstream: null,
            ahead: 0,
            behind: 0,
          },
          files: [],
          isGitRepo: true,
          workspaceRoot: '/ws/a',
        },
      });

      expect(service.branchName()).not.toBe('after-stop');
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sets statusUnavailable from a push and clears it on the next push without the flag (TASK_2026_437)', async () => {
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();
    service.startListening();
    await Promise.resolve();
    await Promise.resolve();
    expect(service.isStatusUnavailable()).toBe(false);

    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: {
        ...gitInfo({ files: [], statusUnavailable: 'output-too-large' }),
        workspaceRoot: '/ws/a',
      },
    });
    expect(service.statusUnavailable()).toBe('output-too-large');
    expect(service.isStatusUnavailable()).toBe(true);

    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: { ...gitInfo(), workspaceRoot: '/ws/a' },
    });
    expect(service.statusUnavailable()).toBeNull();
    expect(service.isStatusUnavailable()).toBe(false);
  });

  it('ignores a payload-less message without throwing', () => {
    service.switchWorkspace('/ws/a');
    service.startListening();

    expect(() =>
      service.handleMessage({ type: MESSAGE_TYPES.GIT_STATUS_UPDATE }),
    ).not.toThrow();
  });
});

describe('GitStatusService per-root isolation (TASK_2026_855)', () => {
  let service: GitStatusService;

  const push = (root: string, branch: string): void =>
    service.handleMessage({
      type: MESSAGE_TYPES.GIT_STATUS_UPDATE,
      payload: {
        ...gitInfo({
          branch: { branch, upstream: null, ahead: 0, behind: 0 },
        }),
        workspaceRoot: root,
      },
    });

  beforeEach(async () => {
    mockRpcCall.mockReset();
    mockRpcCall.mockResolvedValue(rpcOk(gitInfo()));
    TestBed.configureTestingModule({
      providers: [
        GitStatusService,
        { provide: VSCodeService, useValue: makeVscodeStub() },
      ],
    });
    service = TestBed.inject(GitStatusService);
    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    await Promise.resolve();
    service.startListening();
    mockRpcCall.mockClear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it("lands a push for root B only in B's cache while A is active", async () => {
    push('/ws/b', 'feature/b');

    expect(service.branchName()).toBe('main');

    service.switchWorkspace('/ws/b');
    await Promise.resolve();
    // B was cached fresh by its push: no fetch, and B's own data shows.
    expect(mockRpcCall).not.toHaveBeenCalled();
    expect(service.branchName()).toBe('feature/b');
  });

  it('treats backslash/forward-slash and case spellings of one root as one key', async () => {
    service.switchWorkspace('C:\\Repo\\wt');
    await Promise.resolve();
    await Promise.resolve();

    push('c:/repo/wt/', 'session/wt');
    expect(service.branchName()).toBe('session/wt');

    // Switching to another spelling of the active root is a no-op.
    mockRpcCall.mockClear();
    service.switchWorkspace('c:/REPO/wt');
    expect(mockRpcCall).not.toHaveBeenCalled();
    expect(service.activeWorkspacePath()).toBe('C:\\Repo\\wt');
  });

  it('evicts the least recently updated root beyond the cap and never the active one', async () => {
    const cap = GitStatusService.MAX_CACHED_ROOTS;
    // The active /ws/a is the oldest entry; cap + 1 background roots follow.
    for (let i = 0; i <= cap; i++) push(`/root/${i}`, `b${i}`);

    service.switchWorkspace(`/root/${cap}`);
    await Promise.resolve();
    expect(mockRpcCall).not.toHaveBeenCalled();

    service.switchWorkspace('/ws/a');
    await Promise.resolve();
    expect(mockRpcCall).not.toHaveBeenCalled();
    expect(service.branchName()).toBe('main');

    service.switchWorkspace('/root/0');
    await Promise.resolve();
    expect(mockRpcCall).toHaveBeenCalledWith(expect.anything(), 'git:info', {
      workspaceRoot: '/root/0',
    }, 75_000);
  });
});
