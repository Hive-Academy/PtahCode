import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
} from '@angular/core';
import type { GitAccessState } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { StepActionDirective, findStepControl } from '../ready/step-actions';

export type GitAccessAction = 'allow' | 'decline' | 'check' | 'copy';

@Component({
  selector: 'ptah-git-access-panel',
  standalone: true,
  imports: [PtahButtonDirective, StepActionDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section [attr.aria-labelledby]="headingId">
      <h2 class="sr-only" [id]="headingId" tabindex="-1">
        Git access for {{ repository() }}
      </h2>
      <p class="context sr-only">
        <span>{{ repository() }}</span> in
        <code [title]="path()">{{ path() }}</code>
      </p>
      <!-- The one live region: each state changes this text, also when only the question shows. -->
      <p
        role="status"
        class="message"
        tabindex="-1"
        [class.sr-only]="state() === 'needs-setup'"
        [class.status]="small()"
      >
        {{ message() }}
      </p>
      @if (refusal(); as text) {
        <p class="warn" role="alert">{{ text }}</p>
      }
      @if (showsCommand() && manualCommand()) {
        <div class="command">
          <code>{{ manualCommand() }}</code>
          <button
            ptahButton
            type="button"
            [attr.aria-label]="'Copy the Git setup command for ' + repository()"
            (click)="action.emit('copy')"
          >
            Copy
          </button>
        </div>
      }
      @if (asks()) {
        <div class="question" role="group" [attr.aria-labelledby]="questionId">
          <h3 [id]="questionId" tabindex="-1">
            Let Git use your GitHub sign-in?
          </h3>
          <p>
            Git needs it to fetch and push. Allow changes your Git settings for
            github.com and gist.github.com for this user and keeps other
            credential helpers.
          </p>
          <div class="actions">
            <button
              *ptahStepAction="'primary'"
              ptahButton
              variant="primary"
              type="button"
              [busy]="busy()"
              [attr.aria-label]="'Allow Git access for ' + repository()"
              (click)="action.emit('allow')"
            >
              Allow
            </button>
            <button
              *ptahStepAction="'secondary'"
              ptahButton
              variant="ghost"
              type="button"
              [busy]="busy()"
              [attr.aria-label]="'Not now for ' + repository()"
              (click)="action.emit('decline')"
            >
              Not now
            </button>
          </div>
        </div>
      }
      @if (
        state() === 'declined' ||
        state() === 'foreign-helper' ||
        state() === 'inconclusive' ||
        state() === 'setup-incomplete' ||
        state() === 'not-checked'
      ) {
        <button
          *ptahStepAction="'secondary'"
          ptahButton
          variant="ghost"
          type="button"
          data-action="check"
          [busy]="busy()"
          [attr.aria-label]="'Check Git access again for ' + repository()"
          (click)="action.emit('check')"
        >
          Check again
        </button>
      }
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    section,
    .question {
      display: grid;
      gap: var(--ptah-space-3);
    }
    .question {
      padding: var(--ptah-space-4);
    }
    h2,
    h3,
    p {
      margin: 0;
      font-size: var(--ptah-text-body-size);
      line-height: var(--ptah-text-body-leading);
    }
    h2,
    h3 {
      font-weight: 600;
    }
    .status,
    .context {
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
    }
    .warn {
      color: var(--ptah-state-warn);
    }
    .question {
      background: oklch(var(--b2));
      border: 1px solid oklch(var(--b3));
      border-radius: var(--ptah-radius-control);
    }
    .actions:empty {
      display: none;
    }
    .actions,
    .command {
      display: flex;
      align-items: start;
      flex-wrap: wrap;
      gap: var(--ptah-space-2);
    }
    code {
      min-width: 0;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
      font-family: var(--ptah-font-mono);
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
    }
    .command code {
      flex: 1;
    }
    .context {
      overflow-wrap: anywhere;
    }
  `,
})
export class GitAccessPanelComponent {
  private static nextId = 0;
  protected readonly headingId = `git-access-${GitAccessPanelComponent.nextId++}`;
  protected readonly questionId = `${this.headingId}-question`;
  public readonly state = input.required<GitAccessState>();
  public readonly repository = input.required<string>();
  public readonly path = input.required<string>();
  public readonly manualCommand = input<string>();
  /** An answer or a check runs: the buttons keep the focus but do not start. */
  public readonly busy = input(false);
  /** Text for an answer or a check that the host refused. The parent clears it. */
  public readonly refusal = input<string | null>(null);
  public readonly action = output<GitAccessAction>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected readonly small = computed(() =>
    ['not-checked', 'checking', 'verified', 'read-only'].includes(this.state()),
  );
  protected readonly asks = computed(
    () => this.state() === 'needs-setup' || this.state() === 'setup-failed',
  );
  protected readonly showsCommand = computed(() =>
    ['declined', 'setup-failed', 'setup-incomplete'].includes(this.state()),
  );
  protected readonly message = computed(() => {
    const texts: Record<GitAccessState, string> = {
      'not-checked': 'Git access is not settled.',
      checking: 'Checking Git access...',
      verified: 'Git can fetch and push.',
      'read-only': 'Git can fetch. You have read-only access.',
      empty: 'Empty repository. Git worktrees need a first commit.',
      'needs-setup': 'Let Git use your GitHub sign-in?',
      'setup-failed': `Ptah could not change your Git settings. Nothing was changed. ${this.manualCommand() ? 'Try again, or run this command yourself:' : 'Try again.'}`,
      'setup-incomplete': `Your Git settings may have changed, but Git still cannot use your GitHub sign-in. ${this.manualCommand() ? 'To set it up yourself:' : 'Check again.'}`,
      declined: this.manualCommand()
        ? 'Git settings were not changed. To set it up yourself:'
        : 'Git settings were not changed.',
      'foreign-helper':
        'Git settings were not changed. Set up Git access yourself, then check again.',
      inconclusive: 'Ptah could not check push access.',
    };
    return texts[this.state()];
  });

  /** Moves the focus to the question, or to the result text when there is no question. */
  public focusResult(): void {
    this.focusAfterRender('h3', '.message');
  }

  /** Moves the focus to Check again, or to the result when this state has no such button. */
  public focusCheck(): void {
    this.focusAfterRender('[data-action="check"]', 'h3', '.message');
  }

  private focusAfterRender(...selectors: readonly string[]): void {
    afterNextRender(
      () => {
        for (const selector of selectors) {
          const target = findStepControl(this.host.nativeElement, selector);
          if (target) return target.focus();
        }
      },
      { injector: this.injector },
    );
  }
}
