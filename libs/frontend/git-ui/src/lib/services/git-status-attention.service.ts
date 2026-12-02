import {
  type EnvironmentProviders,
  Injectable,
  effect,
  inject,
  makeEnvironmentProviders,
  provideEnvironmentInitializer,
  untracked,
} from '@angular/core';
import {
  attentionConditionKey,
  ElectronLayoutService,
  NOTICE_ACTION_HANDLER,
  NotificationService,
  type AttentionActionOutcome,
  type NoticeActionHandler,
} from '@ptah-extension/core';
import { GitStatusService } from './git-status.service';
import { statusUnavailableNoticeTitle } from './git-status-unavailable-label';

const CONDITION = 'git-status-unavailable';
const RETRY = 'retry';
const MAX_PRESENTED_OUTAGES = 32;

/** Keeps the workspace's git warning live independently of the review shell. */
@Injectable({ providedIn: 'root' })
export class GitStatusAttentionService implements NoticeActionHandler {
  private readonly gitStatus = inject(GitStatusService);
  private readonly layout = inject(ElectronLayoutService);
  private readonly notifications = inject(NotificationService);
  private previousKey: string | null = null;
  /**
   * Per notice key, the outage (`GitStatusService.outageId`) whose snackbar
   * was eligible to show, i.e. listed in `snackbars` after publication.
   * Switching away resolves the notice, so switching back re-creates it; for
   * the same outage it must not toast again on every switch back.
   */
  private readonly presentedOutages = new Map<string, number>();

  constructor() {
    // The review shell owns the git push gate (it closes with the dock);
    // this service only observes the status it reads.

    effect(() => {
      const path = this.gitStatus.activeWorkspacePath();
      const reason = this.gitStatus.statusUnavailable();
      const outage = this.gitStatus.outageId();
      const visible = this.layout.editorPanelVisible();
      const key = path ? attentionConditionKey(path, CONDITION) : null;

      untracked(() => {
        const switched = this.previousKey !== key;
        if (this.previousKey && switched) {
          this.notifications.resolve(this.previousKey, undefined, 'git');
        }
        this.previousKey = key;
        if (!key || !path) return;
        if (!reason) {
          this.presentedOutages.delete(key);
          this.notifications.resolve(key, undefined, 'git');
          return;
        }
        const alreadyPresented =
          switched && outage !== null && this.presentedOutages.get(key) === outage;

        // Apply suppression before publication so a visible dock never has
        // an active snackbar, even during a synchronous notification update.
        this.notifications.setSnackbarSuppressed(key, visible, 'inline');
        this.notifications.upsert({
          key,
          generation: 1,
          source: 'git',
          kind: 'warning',
          severity: 'warning',
          workspacePath: path,
          workspaceName: path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) ?? path,
          title: statusUnavailableNoticeTitle(reason),
          actions: [{ id: RETRY, label: 'Retry' }],
          actionable: true,
          soundEligible: false,
          // Each outage gets its own presentation: a new one re-arms a
          // snackbar that expired or was dismissed for the previous outage.
          presentationKey: outage === null ? undefined : `outage-${outage}`,
        });
        if (alreadyPresented) {
          this.notifications.dismissPresentation(key);
        } else if (
          outage !== null &&
          this.notifications.snackbars().some((item) => item.key === key)
        ) {
          this.rememberPresented(key, outage);
        }
      });
    });
  }

  private rememberPresented(key: string, outage: number): void {
    this.presentedOutages.delete(key);
    this.presentedOutages.set(key, outage);
    const oldest = this.presentedOutages.keys().next().value;
    if (this.presentedOutages.size > MAX_PRESENTED_OUTAGES && oldest !== undefined) {
      this.presentedOutages.delete(oldest);
    }
  }

  canHandle(key: string, actionId: string): boolean {
    const path = this.gitStatus.activeWorkspacePath();
    return actionId === RETRY && !!path && key === attentionConditionKey(path, CONDITION);
  }

  async run(key: string, generation: number, actionId: string): Promise<AttentionActionOutcome> {
    if (!this.canHandle(key, actionId) || generation !== 1 || !this.gitStatus.statusUnavailable()) {
      return { kind: 'unavailable', reason: 'Git status retry is no longer available.' };
    }
    try {
      await this.gitStatus.refresh();
    } catch {
      return { kind: 'unavailable', reason: 'Git status could not be refreshed.' };
    }
    return this.gitStatus.statusUnavailable()
      ? { kind: 'unavailable', reason: 'Git status remains unavailable.' }
      : { kind: 'completed' };
  }
}

/** Starts git attention at app initialization and registers its Retry action. */
export function provideGitStatusAttention(): EnvironmentProviders {
  return makeEnvironmentProviders([
    provideEnvironmentInitializer(() => inject(GitStatusAttentionService)),
    { provide: NOTICE_ACTION_HANDLER, useExisting: GitStatusAttentionService, multi: true },
  ]);
}
