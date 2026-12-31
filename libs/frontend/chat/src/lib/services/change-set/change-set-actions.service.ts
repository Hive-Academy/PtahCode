import { Injectable, Injector, inject } from '@angular/core';
import {
  ElectronLayoutService,
  LayoutBreakpointService,
  VSCodeService,
  rpcCall,
} from '@ptah-extension/core';
import type {
  CommandExecuteResponse,
  TurnChangeSet,
  TurnChangeSetFile,
} from '@ptah-extension/shared';
import { ChangeSetStore } from './change-set.store';

interface OpenFileOptions {
  readonly workspaceRoot?: string;
  readonly documentPath?: string;
  readonly requireRegisteredTaskRoot?: true;
  readonly column?: number;
}

/**
 * The part of git-ui's `ReviewNavigationService` these actions call. Declared
 * structurally so this file never names git-ui outside the dynamic import.
 */
interface ReviewNavigation {
  openChangeSet(request: {
    workspaceRoot: string;
    files: readonly { path: string; origPath?: string }[];
    ownerSessionId?: string;
  }): void;
  openFile(path: string, line?: number, options?: OpenFileOptions): void;
  selectComparison(kind: 'worktree'): void;
}

const LOG_PREFIX = '[ChangeSetActions]';
const COMMAND_TIMEOUT_MS = 30_000;

/** The VS Code commands registered by `apps/ptah-extension-vscode/src/commands/review-commands.ts`. */
export const REVIEW_COMMANDS = {
  openChanges: 'ptah.review.openChanges',
  openDiff: 'ptah.review.openDiff',
  openMerge: 'ptah.review.openMerge',
  openScm: 'ptah.review.openScm',
} as const;

/**
 * A compact request that the user left behind while the git chunk loaded. It is
 * a cancellation, not a failure, so callers must not report it to the user.
 */
export class StaleReviewRequestError extends Error {
  override readonly name = 'StaleReviewRequestError';
}

export interface CompactGitOpenOptions {
  readonly opener?: HTMLElement | null;
  readonly returnToDetailsTrigger?: boolean;
  /**
   * Asked once more after the git chunk loaded. Return false when the caller
   * went away meanwhile (for example the details sheet closed or switched lane).
   */
  readonly isCurrent?: () => boolean;
}

export interface CompactGitHandler {
  readonly isOpen: () => boolean;
  readonly open: (options?: CompactGitOpenOptions) => boolean;
  readonly close: () => void;
  /** Changes when a pending request becomes stale (Back, navigation, leaving compact mode). */
  readonly epoch?: () => number;
}

/**
 * Coordinates compact-viewport review requests with the shell's full-screen
 * Git sheet without mutating desktop `ElectronLayoutService` state.
 */
@Injectable({ providedIn: 'root' })
export class CompactGitBridge {
  private handler: CompactGitHandler | null = null;

  register(handler: CompactGitHandler): () => void {
    this.handler = handler;
    return () => {
      if (this.handler === handler) {
        this.handler = null;
      }
    };
  }

  get hasHandler(): boolean {
    return this.handler !== null;
  }

  isOpen(): boolean {
    return this.handler?.isOpen() ?? false;
  }

  open(options?: CompactGitOpenOptions): boolean {
    return this.handler?.open(options) ?? false;
  }

  /** Value that changes when a pending open request becomes stale. */
  get epoch(): number {
    return this.handler?.epoch?.() ?? 0;
  }

  close(): void {
    this.handler?.close();
  }
}

/**
 * Opens what a change-set surface asks for (the turn summary chip, the
 * Display panel, the inspector git section), in the host's own review surface
 * (TASK_2026_576, Component 20).
 *
 * - VS Code: `command:execute` with the `ptah.review.*` commands, which open
 *   the native changes, diff, merge and Source Control views. The command
 *   re-validates every argument against the open workspace folders.
 * - Electron: the dock is revealed and pointed through git-ui's
 *   `ReviewNavigationService`: Review opens the Changes tab narrowed to the
 *   turn's files (drafts go to the turn's session), a file opens in the spot
 *   editor rooted at the change set's own working directory, and Source
 *   Control shows the working-tree comparison.
 *
 * Every method rejects with a user-facing `Error` on failure, so the card's
 * container can show it inline, and with {@link StaleReviewRequestError} when
 * the user left a pending compact request behind. `@ptah-extension/git-ui` is imported
 * dynamically for the same reason the file-link router does it: the dock
 * must stay out of the eager chat chunk.
 */
@Injectable({ providedIn: 'root' })
export class ChangeSetActionsService {
  private readonly vscode = inject(VSCodeService);
  private readonly layout = inject(ElectronLayoutService);
  private readonly store = inject(ChangeSetStore);
  private readonly injector = inject(Injector);
  private readonly breakpoints = inject(LayoutBreakpointService, {
    optional: true,
  });
  private readonly compactGit = inject(CompactGitBridge, { optional: true });

  /** Review every file of the change set. */
  async review(
    changeSet: TurnChangeSet,
    opener?: HTMLElement | null,
    isCurrent?: () => boolean,
  ): Promise<void> {
    if (this.vscode.isElectron) {
      await this.openInDock(
        'Could not open the review.',
        (navigation) =>
          navigation.openChangeSet({
            workspaceRoot: changeSet.workspaceRoot,
            files: changeSet.files.map((file) =>
              file.origPath
                ? { path: file.path, origPath: file.origPath }
                : { path: file.path },
            ),
            ownerSessionId: changeSet.sessionId,
          }),
        { opener, isCurrent },
      );
      return;
    }
    await this.executeCommand(REVIEW_COMMANDS.openChanges, {
      workspaceRoot: changeSet.workspaceRoot,
      files: changeSet.files.map(toCommandFile),
    });
  }

  /**
   * Open one file of the change set: its merge editor when the store's marks
   * say it is conflicted, its diff against HEAD otherwise. The marks follow
   * the current status and fall back to the recorded `U` only when no
   * trustworthy status exists, so a conflict resolved since the turn opens
   * its diff.
   */
  async openFile(
    changeSet: TurnChangeSet,
    path: string,
    opener?: HTMLElement | null,
    isCurrent?: () => boolean,
  ): Promise<void> {
    const file = changeSet.files.find((entry) => entry.path === path);
    if (!file) throw new Error(`${path} is not part of this change set.`);

    if (this.vscode.isElectron) {
      await this.openInDock(
        `Could not open ${file.path}.`,
        (navigation) =>
          navigation.openFile(file.path, undefined, {
            workspaceRoot: changeSet.workspaceRoot,
          }),
        { opener, isCurrent },
      );
      return;
    }
    const conflicted = this.store.marksFor(changeSet).conflicted.has(file.path);
    await this.executeCommand(
      conflicted ? REVIEW_COMMANDS.openMerge : REVIEW_COMMANDS.openDiff,
      { workspaceRoot: changeSet.workspaceRoot, ...toCommandFile(file) },
    );
  }

  /**
   * Open any file read-only in the review surface: the in-app viewer of a
   * client that has no Display window.
   */
  async openLinkedFile(
    file: OpenFileOptions & { readonly path: string; readonly line?: number },
    opener?: HTMLElement | null,
  ): Promise<void> {
    const { path, line, ...options } = file;
    await this.openInDock(
      file.requireRegisteredTaskRoot
        ? 'Could not open the task document.'
        : `Could not open ${path}.`,
      (navigation) => navigation.openFile(path, line, options),
      { opener },
    );
  }

  /** Open the host's source-control view. */
  async openScm(options?: CompactGitOpenOptions): Promise<void> {
    if (this.vscode.isElectron) {
      await this.openInDock(
        'Could not open the review.',
        (navigation) => navigation.selectComparison('worktree'),
        options,
      );
      return;
    }
    await this.executeCommand(REVIEW_COMMANDS.openScm);
  }

  /** Whether the current viewport opens Git in an overlay (compact sheet or medium drawer). */
  private isOverlayBreakpoint(): boolean {
    return (
      this.breakpoints?.isBelowExpanded?.() ??
      this.breakpoints?.isCompact() ??
      false
    );
  }

  /**
   * Reveal the dock first and synchronously (it starts the shell's lazy dock
   * load, so the dock chunk and git-ui fetch in parallel), then point the
   * review shell with `navigate`. On failure the reveal is undone when the
   * dock was hidden before, as in `FileLinkRouterService`, and the rejection
   * carries `failureText`.
   */
  private async openInDock(
    failureText: string,
    navigate: (navigation: ReviewNavigation) => void,
    compactOptions?: CompactGitOpenOptions,
  ): Promise<void> {
    if (this.isOverlayBreakpoint()) {
      const compactGit = this.compactGit;
      if (!compactGit?.hasHandler) {
        throw new Error(failureText);
      }
      const epoch = compactGit.epoch;
      // Compact and medium use different surfaces: crossing between them makes the request stale.
      const startedBreakpoint = this.breakpoints?.breakpoint();
      let navigation: ReviewNavigation;
      try {
        const git = await import('@ptah-extension/git-ui');
        navigation = this.injector.get(git.ReviewNavigationService);
      } catch (error: unknown) {
        throwCompactOpenFailure(failureText, error);
      }
      // The user may have gone Back, changed view or left the overlay breakpoint while
      // the chunk loaded: such a request is stale and must not open or navigate.
      const isStale = () =>
        !this.isOverlayBreakpoint() ||
        this.breakpoints?.breakpoint() !== startedBreakpoint ||
        compactGit.epoch !== epoch ||
        compactOptions?.isCurrent?.() === false;
      if (isStale()) throw new StaleReviewRequestError(failureText);
      const wasOpen = compactGit.isOpen();
      if (!compactGit.open(compactOptions)) {
        // The shell moves the epoch when it refuses because the user is leaving.
        throw isStale()
          ? new StaleReviewRequestError(failureText)
          : new Error(failureText);
      }
      try {
        navigate(navigation);
      } catch (error: unknown) {
        if (!wasOpen) compactGit.close();
        throwCompactOpenFailure(failureText, error);
      }
      return;
    }
    const dockWasVisible = this.layout.editorPanelVisible();
    this.layout.setEditorPanelVisible(true);
    try {
      const git = await import('@ptah-extension/git-ui');
      navigate(this.injector.get(git.ReviewNavigationService));
    } catch (error: unknown) {
      if (!dockWasVisible) this.layout.setEditorPanelVisible(false);
      console.error(`${LOG_PREFIX} Failed to open the review dock`, error);
      throw new Error(failureText, { cause: error });
    }
  }

  private async executeCommand(
    command: string,
    argument?: Record<string, unknown>,
  ): Promise<void> {
    const result = await rpcCall<CommandExecuteResponse>(
      this.vscode,
      'command:execute',
      { command, args: argument ? [argument] : [] },
      COMMAND_TIMEOUT_MS,
    );
    // Success is asserted, never assumed (see `FileLinkRouterService`, L-8).
    if (result.success && result.data?.success === true) return;
    const reason =
      result.data?.error ?? result.error ?? 'The review could not be opened.';
    console.error(`${LOG_PREFIX} ${command} failed: ${reason}`);
    throw new Error(reason);
  }
}

/** Log a compact review open failure and wrap it for the caller. */
function throwCompactOpenFailure(failureText: string, error: unknown): never {
  console.error(`${LOG_PREFIX} Failed to open the compact review`, error);
  throw new Error(failureText, { cause: error });
}

/** Only the fields the command validates; `origPath` only for a rename. */
function toCommandFile(
  file: TurnChangeSetFile,
): Pick<TurnChangeSetFile, 'path' | 'origPath' | 'status'> {
  return file.origPath
    ? { path: file.path, origPath: file.origPath, status: file.status }
    : { path: file.path, status: file.status };
}

/** Shown when the Display panel's summary has no change set to act on. */
export const NO_CHANGE_SET_TEXT =
  'This turn has no recorded file changes to open.';
/** Shown when a review action fails without its own message. */
export const ACTION_FAILED_TEXT = 'The review action failed.';

/**
 * The Display panel's change-set rule, shared by the in-window sidebar and the
 * detached Display window: run `action` on the shown summary's change set, or
 * report why it could not run. A missing change set is reported synchronously
 * (before the first await), so a caller sees the error in the same tick.
 */
export async function runDisplayChangeSetAction(
  changeSet: TurnChangeSet | null,
  action: (changeSet: TurnChangeSet) => Promise<void>,
  onFailure: (message: string) => void,
): Promise<void> {
  if (changeSet === null) {
    onFailure(NO_CHANGE_SET_TEXT);
    return;
  }
  try {
    await action(changeSet);
  } catch (error) {
    onFailure(
      error instanceof Error && error.message
        ? error.message
        : ACTION_FAILED_TEXT,
    );
  }
}
