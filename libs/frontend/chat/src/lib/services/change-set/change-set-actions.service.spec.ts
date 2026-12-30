/**
 * `ChangeSetActionsService` — VS Code command names and arguments, and the
 * Electron dock path (TASK_2026_576, Component 20).
 *
 * `git-ui` and `rpcCall` are mocked at their module boundaries, the same way
 * `file-link-router.service.spec.ts` does it.
 */
import { TestBed } from '@angular/core/testing';
import {
  ElectronLayoutService,
  LAYOUT_BREAKPOINT_QUERIES,
  VSCodeService,
} from '@ptah-extension/core';
import type { TurnChangeSet } from '@ptah-extension/shared';
import {
  ChangeSetActionsService,
  CompactGitBridge,
  REVIEW_COMMANDS,
  StaleReviewRequestError,
} from './change-set-actions.service';
import { ChangeSetStore, type ChangeSetMarks } from './change-set.store';

let pendingGitUiImport: Promise<unknown> | null = null;
const mockOpenChangeSet = jest.fn();
const mockOpenFile = jest.fn();
const mockSelectComparison = jest.fn();
jest.mock('@ptah-extension/git-ui', () => {
  class ReviewNavigationService {
    openChangeSet = mockOpenChangeSet;
    openFile = mockOpenFile;
    selectComparison = mockSelectComparison;
  }
  const moduleExports = { __esModule: true, ReviewNavigationService };
  const moduleMock = { ...moduleExports };
  Object.defineProperty(moduleMock, 'then', {
    configurable: true,
    get() {
      const pending = pendingGitUiImport;
      if (!pending) return undefined;
      return (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) => pending.then(() => moduleExports).then(onFulfilled, onRejected);
    },
  });
  return moduleMock;
});

const mockRpcCall = jest.fn();
jest.mock('@ptah-extension/core', () => {
  const actual = jest.requireActual<Record<string, unknown>>(
    '@ptah-extension/core',
  );
  return { ...actual, rpcCall: (...args: unknown[]) => mockRpcCall(...args) };
});

const gitUi = jest.requireMock<{
  ReviewNavigationService: new () => unknown;
}>('@ptah-extension/git-ui');

const CHANGE_SET: TurnChangeSet = {
  sessionId: 's1',
  workspaceRoot: 'D:/repo',
  turnStartedAt: 1,
  turnEndedAt: 2,
  files: [
    { path: 'src/a.ts', status: 'M', additions: 1, deletions: 1 },
    {
      path: 'src/new-name.ts',
      origPath: 'src/old-name.ts',
      status: 'R',
      additions: 0,
      deletions: 0,
    },
    { path: 'src/conflict.ts', status: 'U', additions: null, deletions: null },
  ],
  truncatedCount: 0,
  totals: { files: 3, additions: 1, deletions: 1 },
  countsUnavailable: false,
};

const NO_MARKS: ChangeSetMarks = {
  reconciled: new Set(),
  conflicted: new Set(),
};

describe('ChangeSetActionsService', () => {
  let isElectron: boolean;
  let marks: ChangeSetMarks;
  let setEditorPanelVisible: jest.Mock;
  let editorPanelVisible: jest.Mock;
  let error: jest.SpyInstance;

  function create(): ChangeSetActionsService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        gitUi.ReviewNavigationService,
        {
          provide: VSCodeService,
          useValue: {
            get isElectron() {
              return isElectron;
            },
          },
        },
        {
          provide: ElectronLayoutService,
          useValue: { setEditorPanelVisible, editorPanelVisible },
        },
        { provide: ChangeSetStore, useValue: { marksFor: () => marks } },
      ],
    });
    return TestBed.inject(ChangeSetActionsService);
  }

  function commandCall(): unknown {
    return mockRpcCall.mock.calls[0]?.[2];
  }

  beforeEach(() => {
    jest.clearAllMocks();
    pendingGitUiImport = null;
    mockOpenChangeSet.mockReset();
    mockOpenFile.mockReset();
    mockSelectComparison.mockReset();
    error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    isElectron = false;
    marks = NO_MARKS;
    setEditorPanelVisible = jest.fn();
    editorPanelVisible = jest.fn(() => false);
    mockRpcCall.mockResolvedValue({ success: true, data: { success: true } });
  });

  afterEach(() => error.mockRestore());

  describe('VS Code', () => {
    it('reviews the whole set with ptah.review.openChanges', async () => {
      await create().review(CHANGE_SET);

      expect(mockRpcCall).toHaveBeenCalledWith(
        expect.anything(),
        'command:execute',
        {
          command: REVIEW_COMMANDS.openChanges,
          args: [
            {
              workspaceRoot: 'D:/repo',
              files: [
                { path: 'src/a.ts', status: 'M' },
                {
                  path: 'src/new-name.ts',
                  origPath: 'src/old-name.ts',
                  status: 'R',
                },
                { path: 'src/conflict.ts', status: 'U' },
              ],
            },
          ],
        },
        30_000,
      );
    });

    it('opens a file with ptah.review.openDiff, passing the rename source', async () => {
      await create().openFile(CHANGE_SET, 'src/new-name.ts');

      expect(commandCall()).toEqual({
        command: REVIEW_COMMANDS.openDiff,
        args: [
          {
            workspaceRoot: 'D:/repo',
            path: 'src/new-name.ts',
            origPath: 'src/old-name.ts',
            status: 'R',
          },
        ],
      });
    });

    it('opens a recorded U file with ptah.review.openMerge while the store marks it conflicted', async () => {
      // The store's fallback when no trustworthy status exists.
      marks = {
        reconciled: new Set(),
        conflicted: new Set(['src/conflict.ts']),
      };

      await create().openFile(CHANGE_SET, 'src/conflict.ts');

      expect(commandCall()).toEqual({
        command: REVIEW_COMMANDS.openMerge,
        args: [
          { workspaceRoot: 'D:/repo', path: 'src/conflict.ts', status: 'U' },
        ],
      });
    });

    it('opens a file the current status reports conflicted with openMerge', async () => {
      marks = { reconciled: new Set(), conflicted: new Set(['src/a.ts']) };

      await create().openFile(CHANGE_SET, 'src/a.ts');

      expect(commandCall()).toEqual(
        expect.objectContaining({ command: REVIEW_COMMANDS.openMerge }),
      );
    });

    it('opens the diff of a recorded U file whose conflict the current status no longer reports', async () => {
      marks = {
        reconciled: new Set(['src/conflict.ts']),
        conflicted: new Set(),
      };

      await create().openFile(CHANGE_SET, 'src/conflict.ts');

      expect(commandCall()).toEqual(
        expect.objectContaining({ command: REVIEW_COMMANDS.openDiff }),
      );
    });

    it('opens Source Control with ptah.review.openScm', async () => {
      await create().openScm();

      expect(commandCall()).toEqual({
        command: REVIEW_COMMANDS.openScm,
        args: [],
      });
    });

    it('rejects with the host reason when the command fails', async () => {
      mockRpcCall.mockResolvedValue({
        success: true,
        data: { success: false, error: 'Path is outside the workspace.' },
      });

      await expect(create().review(CHANGE_SET)).rejects.toThrow(
        'Path is outside the workspace.',
      );
    });

    it('rejects when the transport returns no result', async () => {
      mockRpcCall.mockResolvedValue({ success: true, data: undefined });

      await expect(create().openScm()).rejects.toThrow(
        'The review could not be opened.',
      );
    });

    it('rejects a path that is not in the set without calling the host', async () => {
      await expect(
        create().openFile(CHANGE_SET, 'elsewhere.ts'),
      ).rejects.toThrow('elsewhere.ts is not part of this change set.');
      expect(mockRpcCall).not.toHaveBeenCalled();
    });
  });

  describe('Electron', () => {
    beforeEach(() => {
      isElectron = true;
    });

    it('reveals the dock on the Changes tab narrowed to the turn, drafts owned by its session', async () => {
      await create().review(CHANGE_SET);

      expect(setEditorPanelVisible).toHaveBeenCalledWith(true);
      expect(mockOpenChangeSet).toHaveBeenCalledWith({
        workspaceRoot: 'D:/repo',
        files: [
          { path: 'src/a.ts' },
          { path: 'src/new-name.ts', origPath: 'src/old-name.ts' },
          { path: 'src/conflict.ts' },
        ],
        ownerSessionId: 's1',
      });
      expect(mockOpenFile).not.toHaveBeenCalled();
      expect(mockRpcCall).not.toHaveBeenCalled();
    });

    it('opens one file in the spot editor rooted at the set working directory', async () => {
      await create().openFile(CHANGE_SET, 'src/a.ts');

      expect(setEditorPanelVisible).toHaveBeenCalledWith(true);
      expect(mockOpenFile).toHaveBeenCalledWith('src/a.ts', undefined, {
        workspaceRoot: 'D:/repo',
      });
      expect(mockRpcCall).not.toHaveBeenCalled();
    });

    it('opens a linked file read-only in the review surface', async () => {
      await create().openLinkedFile(
        {
          path: 'src/a.ts',
          line: 7,
          column: undefined,
          workspaceRoot: 'D:/repo',
          documentPath: undefined,
        },
        null,
      );

      expect(setEditorPanelVisible).toHaveBeenCalledWith(true);
      expect(mockOpenFile).toHaveBeenCalledWith(
        'src/a.ts',
        7,
        expect.objectContaining({ workspaceRoot: 'D:/repo' }),
      );
    });

    it('opens Source Control as the working-tree comparison', async () => {
      await create().openScm();

      expect(setEditorPanelVisible).toHaveBeenCalledWith(true);
      expect(mockSelectComparison).toHaveBeenCalledWith('worktree');
      expect(mockRpcCall).not.toHaveBeenCalled();
    });

    it('hides a dock it revealed when the open fails', async () => {
      mockOpenFile.mockImplementation(() => {
        throw new Error('boom');
      });

      await expect(create().openFile(CHANGE_SET, 'src/a.ts')).rejects.toThrow(
        'Could not open src/a.ts.',
      );
      expect(setEditorPanelVisible).toHaveBeenLastCalledWith(false);
    });

    it('leaves an already visible dock visible when the review fails', async () => {
      editorPanelVisible.mockReturnValue(true);
      mockOpenChangeSet.mockImplementation(() => {
        throw new Error('boom');
      });

      await expect(create().review(CHANGE_SET)).rejects.toThrow(
        'Could not open the review.',
      );
      expect(setEditorPanelVisible).not.toHaveBeenCalledWith(false);
    });

    function deferGitUiImport() {
      let resolve!: () => void;
      let reject!: (reason: unknown) => void;
      pendingGitUiImport = new Promise<void>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return {
        resolve: () => {
          pendingGitUiImport = null;
          resolve();
        },
        reject: (reason: unknown) => {
          pendingGitUiImport = null;
          reject(reason);
        },
      };
    }

    function useBreakpoint(bp: 'compact' | 'medium'): () => void {
      const prevMatchMedia = window.matchMedia;
      Object.defineProperty(window, 'matchMedia', {
        value: jest.fn((query: string) => ({
          matches: query === LAYOUT_BREAKPOINT_QUERIES[bp],
          media: query,
          addEventListener: jest.fn(),
          removeEventListener: jest.fn(),
        })),
        configurable: true,
      });
      return () => {
        Object.defineProperty(window, 'matchMedia', {
          value: prevMatchMedia,
          configurable: true,
        });
      };
    }

    function useCompactBreakpoint(): () => void {
      return useBreakpoint('compact');
    }

    it('routes openScm, review and openFile to CompactGitBridge in compact without mutating desktop editorPanelVisible', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const opener = document.createElement('button');
        const secondOpener = document.createElement('button');
        let compactOpen = false;
        let activeOpener: HTMLElement | null | undefined;
        let openTransitions = 0;
        const openCompact = jest.fn(
          (options?: {
            opener?: HTMLElement | null;
            returnToDetailsTrigger?: boolean;
          }) => {
            if (compactOpen) return true;
            compactOpen = true;
            openTransitions += 1;
            activeOpener = options?.opener;
            return true;
          },
        );
        const closeCompact = jest.fn(() => {
          compactOpen = false;
          activeOpener = null;
        });
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => compactOpen,
          open: openCompact,
          close: closeCompact,
        });

        await service.openScm({ returnToDetailsTrigger: true });

        expect(openCompact).toHaveBeenCalledTimes(1);
        expect(openCompact).toHaveBeenLastCalledWith({
          returnToDetailsTrigger: true,
        });
        expect(mockSelectComparison).toHaveBeenCalledWith('worktree');
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        // A second open request while the compact sheet is already open calls
        // open() which returns true without replacing the original opener.
        await service.review(CHANGE_SET, secondOpener);
        expect(openCompact).toHaveBeenCalledTimes(2);
        expect(openTransitions).toBe(1);
        expect(activeOpener).toBeUndefined();
        expect(mockOpenChangeSet).toHaveBeenCalledTimes(1);
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        compactOpen = false;
        await service.openFile(CHANGE_SET, 'src/a.ts', opener);
        expect(openCompact).toHaveBeenCalledTimes(3);
        expect(openCompact).toHaveBeenLastCalledWith({ opener });
        expect(activeOpener).toBe(opener);
        expect(mockOpenFile).toHaveBeenCalledWith('src/a.ts', undefined, {
          workspaceRoot: 'D:/repo',
        });
        expect(closeCompact).not.toHaveBeenCalled();
        expect(setEditorPanelVisible).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it.each([
      ['a cancellation when the shell moves the epoch', 1, true],
      ['a failure when the epoch stays', 0, false],
    ])('reports a refused compact open as %s', async (_, step, stale) => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const service = create();
        let epoch = 0;
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => false,
          open: () => {
            epoch += step;
            return false;
          },
          close: jest.fn(),
          epoch: () => epoch,
        });
        const error: unknown = await service.openScm().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect(error instanceof StaleReviewRequestError).toBe(stale);
        expect(mockSelectComparison).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it('refuses when compact handler is missing or returns false without navigating', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const service = create();
        await expect(service.openScm()).rejects.toThrow(
          'Could not open the review.',
        );
        expect(mockSelectComparison).not.toHaveBeenCalled();
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        const closeCompact = jest.fn();
        const bridge = TestBed.inject(CompactGitBridge);
        bridge.register({
          isOpen: () => false,
          open: () => false,
          close: closeCompact,
        });
        await expect(service.openScm()).rejects.toThrow(
          'Could not open the review.',
        );
        expect(mockSelectComparison).not.toHaveBeenCalled();
        expect(closeCompact).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it.each([
      ['closes the sheet it opened', false, 1],
      ['keeps a sheet that was already open', true, 0],
    ])('%s when the compact navigation throws', async (_, wasOpen, closes) => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const service = create();
        const closeCompact = jest.fn();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => wasOpen,
          open: () => true,
          close: closeCompact,
        });
        mockOpenChangeSet.mockImplementation(() => {
          throw new Error('bad change set');
        });
        await expect(service.review(CHANGE_SET)).rejects.toThrow(
          'Could not open the review.',
        );
        expect(closeCompact).toHaveBeenCalledTimes(closes);
      } finally {
        restoreMatchMedia();
      }
    });

    it('rejects pending compact review and file requests whose transcript went off screen', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const deferred = deferGitUiImport();
        let current = true;
        const openCompact = jest.fn(() => true);
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => false,
          open: openCompact,
          close: jest.fn(),
          epoch: () => 0,
        });
        const isCurrent = () => current;
        const pending = Promise.allSettled([
          service.review(CHANGE_SET, null, isCurrent),
          service.openFile(CHANGE_SET, 'src/a.ts', null, isCurrent),
        ]);
        await Promise.resolve();
        current = false;
        deferred.resolve();

        for (const result of await pending)
          expect(result).toMatchObject({
            status: 'rejected',
            reason: expect.any(StaleReviewRequestError),
          });
        expect(openCompact).not.toHaveBeenCalled();
        expect(mockOpenChangeSet).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it('rejects without opening the compact sheet when the git-ui import fails', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const deferred = deferGitUiImport();
        const openCompact = jest.fn(() => true);
        const closeCompact = jest.fn();
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => false,
          open: openCompact,
          close: closeCompact,
        });

        const promise = service.openScm({ returnToDetailsTrigger: true });
        await Promise.resolve();
        expect(openCompact).not.toHaveBeenCalled();

        const chunkError = new Error('chunk load failed');
        deferred.reject(chunkError);

        await expect(promise).rejects.toMatchObject({
          message: 'Could not open the review.',
          cause: chunkError,
        });
        expect(openCompact).not.toHaveBeenCalled();
        expect(closeCompact).not.toHaveBeenCalled();
        expect(mockSelectComparison).not.toHaveBeenCalled();
        expect(setEditorPanelVisible).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it('rejects a pending compact request that became stale while the git-ui import was loading', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const deferred = deferGitUiImport();
        let epoch = 0;
        const openCompact = jest.fn(() => true);
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => false,
          open: openCompact,
          close: jest.fn(),
          epoch: () => epoch,
        });

        const promise = service.openScm({ returnToDetailsTrigger: true });
        await Promise.resolve();
        // Back, a surface change or leaving compact mode bumps the epoch.
        epoch += 1;
        deferred.resolve();

        await expect(promise).rejects.toBeInstanceOf(StaleReviewRequestError);
        expect(openCompact).not.toHaveBeenCalled();
        expect(mockSelectComparison).not.toHaveBeenCalled();
        expect(setEditorPanelVisible).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it('rejects a pending compact request whose caller went away while the import was loading', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const deferred = deferGitUiImport();
        let current = true;
        const openCompact = jest.fn(() => true);
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => false,
          open: openCompact,
          close: jest.fn(),
          epoch: () => 0,
        });

        const promise = service.openScm({
          returnToDetailsTrigger: true,
          isCurrent: () => current,
        });
        await Promise.resolve();
        // Details closed or switched lane while the chunk loaded.
        current = false;
        deferred.resolve();

        await expect(promise).rejects.toBeInstanceOf(StaleReviewRequestError);
        expect(openCompact).not.toHaveBeenCalled();
        expect(mockSelectComparison).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });

    it('handles overlapping compact requests during a pending import without opening twice or leaving a failed sheet', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const firstOpener = document.createElement('button');
        const secondOpener = document.createElement('button');
        let compactOpen = false;
        let openTransitions = 0;
        let keptOpener: HTMLElement | null | undefined;
        const openCompact = jest.fn(
          (options?: {
            opener?: HTMLElement | null;
            returnToDetailsTrigger?: boolean;
          }) => {
            if (compactOpen) return true;
            compactOpen = true;
            openTransitions += 1;
            keptOpener = options?.opener;
            return true;
          },
        );
        const closeCompact = jest.fn(() => {
          compactOpen = false;
        });
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => compactOpen,
          open: openCompact,
          close: closeCompact,
        });

        const firstImport = deferGitUiImport();
        const firstReq = service.review(CHANGE_SET, firstOpener);
        const secondReq = service.openFile(
          CHANGE_SET,
          'src/a.ts',
          secondOpener,
        );
        await Promise.resolve();
        expect(openCompact).not.toHaveBeenCalled();

        firstImport.resolve();
        await Promise.all([firstReq, secondReq]);

        expect(compactOpen).toBe(true);
        expect(openTransitions).toBe(1);
        expect(keptOpener).toBe(firstOpener);
        expect(mockOpenChangeSet).toHaveBeenCalledTimes(1);
        expect(mockOpenFile).toHaveBeenCalledTimes(1);

        // Now simulate overlapping requests when the pending import rejects.
        compactOpen = false;
        openCompact.mockClear();
        const failedImport = deferGitUiImport();
        const failFirst = service.openScm({ returnToDetailsTrigger: true });
        const failSecond = service.review(CHANGE_SET, secondOpener);
        await Promise.resolve();
        expect(openCompact).not.toHaveBeenCalled();

        failedImport.reject(new Error('network down'));
        await expect(failFirst).rejects.toThrow('Could not open the review.');
        await expect(failSecond).rejects.toThrow('Could not open the review.');
        expect(openCompact).not.toHaveBeenCalled();
        expect(closeCompact).not.toHaveBeenCalled();
        expect(compactOpen).toBe(false);
      } finally {
        restoreMatchMedia();
      }
    });

    it('resolves the returned promise only after the compact sheet is open and navigation runs', async () => {
      const restoreMatchMedia = useCompactBreakpoint();
      try {
        const events: string[] = [];
        let compactOpen = false;
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => compactOpen,
          open: () => {
            compactOpen = true;
            events.push('open');
            return true;
          },
          close: () => {
            compactOpen = false;
          },
        });
        mockSelectComparison.mockImplementation(() => {
          expect(compactOpen).toBe(true);
          events.push('navigate');
        });

        const deferred = deferGitUiImport();
        let resolved = false;
        const promise = service
          .openScm({ returnToDetailsTrigger: true })
          .then(() => {
            expect(compactOpen).toBe(true);
            resolved = true;
            events.push('resolved');
          });

        await Promise.resolve();
        await Promise.resolve();
        expect(resolved).toBe(false);
        expect(compactOpen).toBe(false);
        expect(events).toEqual([]);

        deferred.resolve();
        await promise;

        expect(resolved).toBe(true);
        expect(events).toEqual(['open', 'navigate', 'resolved']);
      } finally {
        restoreMatchMedia();
      }
    });

    it('routes openScm, review and openFile to CompactGitBridge in medium without mutating desktop editorPanelVisible, and enforces epoch', async () => {
      const restoreMatchMedia = useBreakpoint('medium');
      try {
        const opener = document.createElement('button');
        let mediumOpen = false;
        let epoch = 0;
        const openOverlay = jest.fn(
          (options?: {
            opener?: HTMLElement | null;
            returnToDetailsTrigger?: boolean;
          }) => {
            if (mediumOpen) return true;
            mediumOpen = true;
            return options !== undefined;
          },
        );
        const service = create();
        TestBed.inject(CompactGitBridge).register({
          isOpen: () => mediumOpen,
          open: openOverlay,
          close: () => {
            mediumOpen = false;
          },
          epoch: () => epoch,
        });

        await service.openScm({ returnToDetailsTrigger: true });
        expect(openOverlay).toHaveBeenCalledTimes(1);
        expect(mockSelectComparison).toHaveBeenCalledWith('worktree');
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        mediumOpen = false;
        await service.review(CHANGE_SET, opener);
        expect(mockOpenChangeSet).toHaveBeenCalledTimes(1);
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        mediumOpen = false;
        await service.openFile(CHANGE_SET, 'src/a.ts', opener);
        expect(mockOpenFile).toHaveBeenCalledWith('src/a.ts', undefined, {
          workspaceRoot: 'D:/repo',
        });
        expect(setEditorPanelVisible).not.toHaveBeenCalled();

        // Stale epoch while import is pending in medium must reject and not open.
        mediumOpen = false;
        openOverlay.mockClear();
        mockSelectComparison.mockClear();
        const deferred = deferGitUiImport();
        const stalePromise = service.openScm();
        await Promise.resolve();
        epoch += 1;
        deferred.resolve();

        await expect(stalePromise).rejects.toThrow(
          'Could not open the review.',
        );
        expect(openOverlay).not.toHaveBeenCalled();
        expect(mockSelectComparison).not.toHaveBeenCalled();
        expect(setEditorPanelVisible).not.toHaveBeenCalled();
      } finally {
        restoreMatchMedia();
      }
    });
  });
});
