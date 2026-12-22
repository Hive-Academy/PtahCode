import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import type { ProjectStateIssue } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import type { ProjectRejection } from '../state/project-state.store';

/** The one sentence "Ask Ptah to fix it" puts in the chat box. The page never sends it. */
export const ASK_FIX_SENTENCE =
  'The project page did not update. Please check the project file, fix it, and tell me when it is done.';

/** The one sentence "Catch me up" puts in the chat box. The page never sends it. */
export const CATCH_UP_SENTENCE =
  'I am back. Please catch me up on where the project stands and what you need from me.';

const MAX_ISSUES_SHOWN = 3;

/**
 * The notices above the page: Ptah looks stalled, the session was resumed,
 * the last change was refused, the file cannot be read. Stalled and resumed
 * are polite status messages; the failures are alerts. The component only
 * reports button presses: the page decides what each one does.
 */
@Component({
  selector: 'ptah-project-banners',
  standalone: true,
  imports: [PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (stalled()) {
      <div class="banner" role="status" data-testid="banner-stalled">
        <p class="banner-title np-item-title">Ptah has not changed the page for a while.</p>
        <p class="banner-text np-body">
          It may be stuck. Check again, ask Ptah to look at it, or stop waiting
          and keep the page as it is.
        </p>
        <div class="banner-actions">
          <button ptahButton type="button" size="sm" (click)="retry.emit()">
            Retry
          </button>
          <button ptahButton type="button" size="sm" (click)="askFix.emit()">
            Ask Ptah to fix it
          </button>
          <button
            ptahButton
            type="button"
            size="sm"
            variant="ghost"
            (click)="stop.emit()"
          >
            Stop and keep the page
          </button>
        </div>
      </div>
    }
    @if (resumed()) {
      <div class="banner" role="status" data-testid="banner-resumed">
        <p class="banner-title np-item-title">This project was resumed.</p>
        <p class="banner-text np-body">
          The page shows what was saved last. Ptah may have more to tell you.
        </p>
        <div class="banner-actions">
          <button ptahButton type="button" size="sm" (click)="catchUp.emit()">
            Catch me up
          </button>
          <button
            ptahButton
            type="button"
            size="sm"
            variant="ghost"
            (click)="dismissResumed.emit()"
          >
            Not now
          </button>
        </div>
      </div>
    }
    @if (rejection(); as rejected) {
      <div class="banner banner-error" role="alert" data-testid="banner-rejected">
        <p class="banner-title np-item-title">Page not updated</p>
        <p class="banner-text np-body">
          Ptah tried to change the page and the change was refused. The page
          shows the last good version.
        </p>
        @if (shownIssues(rejected.issues).length > 0) {
          <ul class="banner-issues np-meta">
            @for (issue of shownIssues(rejected.issues); track $index) {
              <li>{{ issue.message }}</li>
            }
          </ul>
        }
        <div class="banner-actions">
          <button ptahButton type="button" size="sm" (click)="retry.emit()">
            Retry
          </button>
          <button ptahButton type="button" size="sm" (click)="askFix.emit()">
            Ask Ptah to fix it
          </button>
        </div>
      </div>
    }
    @if (readFailed()) {
      <div class="banner banner-error" role="alert" data-testid="banner-read-failed">
        <p class="banner-title np-item-title">Could not read the project file</p>
        <p class="banner-text np-body">The page shows what it had before.</p>
        <div class="banner-actions">
          <button ptahButton type="button" size="sm" (click)="retry.emit()">
            Retry
          </button>
        </div>
      </div>
    }
    @if (invalid(); as problem) {
      <div class="banner banner-error" role="alert" data-testid="banner-invalid">
        <p class="banner-title np-item-title">
          {{ problem.newerVersion ? 'This project needs a newer Ptah' : 'The project file has a problem' }}
        </p>
        <p class="banner-text np-body">
          @if (problem.newerVersion) {
            It was written by a newer version of Ptah. Update Ptah to read it.
          } @else {
            The page shows the last good version.
          }
        </p>
        <div class="banner-actions">
          <button ptahButton type="button" size="sm" (click)="retry.emit()">
            Retry
          </button>
          @if (!problem.newerVersion) {
            <button ptahButton type="button" size="sm" (click)="askFix.emit()">
              Ask Ptah to fix it
            </button>
          }
        </div>
      </div>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: var(--np-space-group, 0.5rem);
    }
    .banner {
      display: grid;
      gap: 0.25rem;
      padding: var(--np-card-pad, 1rem);
      border: 1px solid oklch(var(--bc) / 0.2);
      border-radius: 0.75rem;
      background: oklch(var(--b2));
      color: oklch(var(--bc));
    }
    .banner-error {
      border-color: var(--state-ink-err, oklch(var(--er)));
    }
    .banner-title,
    .banner-text {
      margin: 0;
    }
    .banner-issues {
      margin: 0;
      padding-left: 1.1rem;
      overflow-wrap: anywhere;
    }
    .banner-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--np-space-group, 0.5rem);
    }
  `,
})
export class ProjectBannersComponent {
  public readonly stalled = input(false);
  public readonly resumed = input(false);
  /** The host refused the last change. */
  public readonly rejection = input<ProjectRejection | null>(null);
  /** The pull of the file failed. */
  public readonly readFailed = input(false);
  /** The file is there but not valid. */
  public readonly invalid = input<{ newerVersion: boolean } | null>(null);

  public readonly retry = output<void>();
  public readonly askFix = output<void>();
  public readonly catchUp = output<void>();
  /** "Stop and keep the page". */
  public readonly stop = output<void>();
  public readonly dismissResumed = output<void>();

  protected shownIssues(issues: ProjectStateIssue[]): ProjectStateIssue[] {
    return issues.slice(0, MAX_ISSUES_SHOWN);
  }
}
