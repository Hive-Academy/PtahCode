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
import type {
  GithubCliInstallState,
  GithubReadiness,
  GithubSetupPush,
  GithubSignInState,
} from '@ptah-extension/shared';
import { BrandMarkComponent, PtahButtonDirective } from '@ptah-extension/ui';
import { StepActionDirective, findStepControl } from '../ready/step-actions';
import {
  Copy,
  Download,
  ExternalLink,
  LogIn,
  LucideAngularModule,
  RefreshCw,
} from 'lucide-angular';

export type GithubSetupAction =
  | 'cancel-check'
  | 'install'
  | 'cancel-install'
  | 'retry-stop-install'
  | 'sign-in'
  | 'cancel-sign-in'
  | 'retry-stop-sign-in'
  | 'open-github'
  | 'copy-code'
  | 'check'
  | 'get-git'
  | 'get-cli'
  | 'sign-out'
  | 'toggle-manual'
  | 'copy-posix'
  | 'copy-powershell';
interface SetupView {
  readonly message: string;
  readonly actions: readonly {
    readonly label: string;
    readonly action: GithubSetupAction;
    /** Accessible name when the label alone does not name the work. */
    readonly name?: string;
  }[];
  readonly busy?: boolean;
  readonly hint?: boolean;
  readonly error?: boolean;
}

/** The host refuses these while another install, sign-in or operation runs. */
const BLOCKED_WHILE_BUSY: ReadonlySet<GithubSetupAction> = new Set([
  'install',
  'sign-in',
  'sign-out',
]);

const CHECK_AGAIN = { label: 'Check again', action: 'check' } as const;
const CANCEL_SIGN_IN = {
  label: 'Cancel',
  action: 'cancel-sign-in',
  name: 'Cancel GitHub sign-in',
} as const;
const NOT_CHECKED =
  'Ptah could not check GitHub. This does not mean you are signed out.';
const NO_AUTO_INSTALL =
  'Automatic installation is not available on this computer.';

@Component({
  selector: 'ptah-github-setup-panel',
  standalone: true,
  imports: [
    BrandMarkComponent,
    LucideAngularModule,
    PtahButtonDirective,
    StepActionDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section
      class="ptah-card"
      data-glass-surface="content"
      [attr.aria-labelledby]="headingId"
    >
      <h2 [id]="headingId" tabindex="-1">
        <ptah-brand-mark brandSlug="github" label="GitHub" size="sm" />
        {{ title() }}
      </h2>
      <!-- Git and GitHub CLI change in one readiness reply, so one region says both. -->
      <p
        class="sr-only"
        data-testid="github-setup-live"
        [attr.role]="alerting() ? 'alert' : 'status'"
      >
        {{ announcement() }}
      </p>
      @if (refusal(); as text) {
        <p class="warn" role="alert">{{ text }}</p>
      }
      @if (readiness(); as ready) {
        @if (ready.git.state !== 'ready') {
          <div class="git">
            <p [class.warn]="ready.git.state === 'check-failed'">
              {{ gitMessage() }}
            </p>
            <div class="actions">
              @if (ready.git.state !== 'check-failed') {
                <button
                  *ptahStepAction="
                    view().actions.length ? 'secondary' : 'primary'
                  "
                  ptahButton
                  type="button"
                  data-action="get-git"
                  [variant]="view().actions.length ? 'secondary' : 'primary'"
                  [attr.aria-label]="gitAction() + ' for ' + title()"
                  (click)="action.emit('get-git')"
                >
                  {{ gitAction() }}
                </button>
              }
              <button
                *ptahStepAction="'secondary'"
                ptahButton
                variant="ghost"
                type="button"
                [attr.aria-label]="'Check Git again for ' + title()"
                (click)="action.emit('check')"
              >
                Check again
              </button>
            </div>
          </div>
        }
      }
      <p
        [class.status]="view().busy || view().hint"
        [class.warn]="view().error"
      >
        {{ view().message }}
      </p>
      @if (view().busy) {
        <div
          class="progress"
          role="progressbar"
          [attr.aria-label]="view().message"
        >
          <span></span>
        </div>
      }
      @if (visiblePrompt(); as code) {
        <div class="inset">
          <p>Enter this code on GitHub.</p>
          <p
            class="code"
            [attr.aria-label]="'Code ' + code.userCode.split('').join(' ')"
          >
            {{ code.userCode }}
          </p>
          <code>https://github.com/login/device</code>
          <button
            ptahButton
            type="button"
            [attr.aria-label]="'Copy GitHub sign-in code for ' + title()"
            (click)="action.emit('copy-code')"
          >
            <lucide-angular [img]="copyIcon" aria-hidden="true" /> Copy
          </button>
        </div>
      }
      @if (offersSignIn() || (manualOpen() && showManual())) {
        <p class="storage">{{ storageNotice() }}</p>
      }
      @if (account(); as signedIn) {
        <p
          class="storage"
          [class.status]="signedIn.storage === 'system'"
          [class.warn]="signedIn.storage !== 'system'"
        >
          {{ signedInStorage() }}
        </p>
        @if (signedIn.storage !== 'system') {
          <button
            *ptahStepAction="'secondary'"
            ptahButton
            variant="ghost"
            type="button"
            data-action="sign-out"
            [busy]="busy()"
            [attr.aria-label]="'Sign out of GitHub for ' + title()"
            (click)="action.emit('sign-out')"
          >
            Sign out
          </button>
        }
      }
      <div class="actions">
        @for (item of view().actions; track item.action; let first = $first) {
          <button
            *ptahStepAction="first ? 'primary' : 'secondary'"
            ptahButton
            type="button"
            [attr.data-action]="item.action"
            [variant]="first && !view().busy ? 'primary' : 'ghost'"
            [busy]="busy() && blockedWhileBusy.has(item.action)"
            [attr.aria-label]="(item.name ?? item.label) + ' for ' + title()"
            (click)="action.emit(item.action)"
          >
            @if (actionIcon(item.action); as icon) {
              <lucide-angular [img]="icon" aria-hidden="true" />
            }
            {{ item.label }}
          </button>
        }
      </div>
      @if (showManual()) {
        <button
          ptahButton
          variant="link"
          type="button"
          [attr.aria-expanded]="manualOpen()"
          [attr.aria-controls]="manualId"
          [attr.aria-label]="'Do it myself for ' + title()"
          (click)="action.emit('toggle-manual')"
        >
          Do it myself
        </button>
        @if (manualOpen()) {
          <div class="inset" [id]="manualId">
            <p>
              @if (manual().link; as link) {
                <button
                  ptahButton
                  variant="link"
                  noPadding
                  type="button"
                  [attr.aria-label]="
                    link + ' GitHub CLI yourself for ' + title()
                  "
                  (click)="action.emit('get-cli')"
                >
                  {{ link }} GitHub CLI
                </button>
              }
              {{ manual().text }}
            </p>
            @if (readiness()?.cli?.manualSignIn; as commands) {
              @if (commands.posix; as command) {
                <div class="command">
                  <span class="shell-name">POSIX shell</span
                  ><code>{{ command }}</code
                  ><button
                    ptahButton
                    type="button"
                    [attr.aria-label]="
                      'Copy POSIX GitHub sign-in command for ' + title()
                    "
                    (click)="action.emit('copy-posix')"
                  >
                    Copy
                  </button>
                </div>
              }
              @if (commands.powershell; as command) {
                <div class="command">
                  <span class="shell-name">PowerShell</span
                  ><code>{{ command }}</code
                  ><button
                    ptahButton
                    type="button"
                    [attr.aria-label]="
                      'Copy PowerShell GitHub sign-in command for ' + title()
                    "
                    (click)="action.emit('copy-powershell')"
                  >
                    Copy
                  </button>
                </div>
              }
            }
            <button
              ptahButton
              variant="ghost"
              type="button"
              [attr.aria-label]="
                'Check GitHub again after manual setup for ' + title()
              "
              (click)="action.emit('check')"
            >
              Check again
            </button>
          </div>
        }
      }
    </section>
  `,
  styles: `
    lucide-angular {
      width: var(--ptah-icon-sm);
      height: var(--ptah-icon-sm);
    }
    :host {
      display: block;
      min-width: 0;
    }
    section,
    .git,
    .inset {
      display: grid;
      gap: var(--ptah-space-3);
      padding: var(--ptah-space-4);
    }
    h2,
    p {
      margin: 0;
      font-size: var(--ptah-text-body-size);
      line-height: var(--ptah-text-body-leading);
      overflow-wrap: anywhere;
    }
    h2 {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-2);
      font-weight: 600;
    }
    .actions:empty {
      display: none;
    }
    .actions,
    .command {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ptah-space-2);
    }
    .inset {
      background: oklch(var(--b2));
      border: 1px solid oklch(var(--b3));
      border-radius: var(--ptah-radius-control);
    }
    code {
      min-width: 0;
      font-family: var(--ptah-font-mono);
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .command code {
      flex: 1;
    }
    .status,
    .shell-name {
      font-size: var(--ptah-text-label-size);
      line-height: var(--ptah-text-label-leading);
    }
    .code {
      font-family: var(--ptah-font-mono);
      font-size: var(--ptah-text-page-title-size);
      line-height: var(--ptah-text-page-title-leading);
      font-weight: 600;
      letter-spacing: 0.12em;
    }
    .warn {
      color: var(--ptah-state-warn);
    }
    .progress {
      overflow: hidden;
      height: var(--ptah-space-1);
      background: oklch(var(--b3));
      border-radius: var(--ptah-radius-pill);
    }
    .progress span {
      display: block;
      width: 40%;
      height: 100%;
      background: oklch(var(--p));
      animation: progress 1.4s ease-in-out infinite alternate;
    }
    @keyframes progress {
      from {
        transform: translateX(0);
      }
      to {
        transform: translateX(150%);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .progress span {
        animation: none;
      }
    }
  `,
})
export class GithubSetupPanelComponent {
  private static nextId = 0;
  protected readonly headingId = `github-setup-${GithubSetupPanelComponent.nextId++}`;
  protected readonly manualId = `${this.headingId}-manual`;
  public readonly title = input('GitHub setup');
  public readonly readiness = input<GithubReadiness | null>(null);
  public readonly install = input<GithubCliInstallState | null>(null);
  public readonly signIn = input<GithubSignInState | null>(null);
  public readonly prompt = input<GithubSetupPush['prompt']>();
  public readonly browserFailed = input(false);
  public readonly manualOpen = input(false);
  public readonly signInStorage = input<'system' | 'plain-text' | 'unknown'>(
    'unknown',
  );
  /** `GithubSetupState.busy`: actions that the host would refuse keep the focus but do not start. */
  public readonly busy = input(false);
  /** Text for a request that the host refused. The parent clears it. */
  public readonly refusal = input<string | null>(null);
  public readonly action = output<GithubSetupAction>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  protected readonly blockedWhileBusy = BLOCKED_WHILE_BUSY;
  protected readonly copyIcon = Copy;
  protected actionIcon(action: GithubSetupAction) {
    switch (action) {
      case 'install':
        return Download;
      case 'sign-in':
        return LogIn;
      case 'open-github':
        return ExternalLink;
      case 'check':
      case 'retry-stop-install':
      case 'retry-stop-sign-in':
        return RefreshCw;
      default:
        return null;
    }
  }

  protected readonly account = computed(() => {
    const ready = this.readiness();
    return ready?.cli.state === 'ready' && ready.account.state === 'signed-in'
      ? ready.account
      : null;
  });
  protected readonly signedInStorage = computed(
    () =>
      ({
        system: 'Saved in your system credential store',
        'plain-text': 'GitHub CLI saved your sign-in in a plain text file.',
        unknown: "Couldn't verify where GitHub CLI saved your sign-in.",
      })[this.account()?.storage ?? 'unknown'],
  );
  protected readonly storageNotice = computed(
    () =>
      ({
        system:
          'GitHub CLI will save your sign-in in your system credential store.',
        'plain-text':
          'GitHub CLI will save your sign-in in a plain text file. Continue only if you accept this.',
        unknown:
          'GitHub CLI saves your sign-in in your system credential store when available. Otherwise it may save it in a plain text file. Continue only if you accept this.',
      })[this.signInStorage()],
  );
  protected readonly gitMessage = computed(
    () =>
      ({
        ready: '',
        missing:
          'Git is not installed. You need it to clone or create. Opening a folder works without it.',
        'too-old':
          'Your Git is too old. You need it to clone or create. Opening a folder works without it.',
        'check-failed':
          'Ptah could not check Git. Opening a folder works without it.',
      })[this.readiness()?.git.state ?? 'ready'],
  );
  protected readonly gitAction = computed(() =>
    this.readiness()?.git.state === 'too-old' ? 'Update Git' : 'Get Git',
  );
  protected readonly visiblePrompt = computed(() => {
    const signIn = this.signIn();
    const prompt = this.prompt();
    return signIn?.state === 'waiting' && prompt?.attemptId === signIn.attemptId
      ? prompt
      : undefined;
  });
  protected readonly offersSignIn = computed(() =>
    this.view().actions.some((item) => item.action === 'sign-in'),
  );
  /** Not while Ptah's own work runs, except when the browser did not open. */
  protected readonly showManual = computed(() => {
    if (this.view().busy || this.account()) return false;
    if (this.install()?.state === 'stop-failed') return false;
    const signIn = this.signIn()?.state;
    return (
      signIn !== 'stop-failed' && (signIn !== 'waiting' || this.browserFailed())
    );
  });
  protected readonly manual = computed<{
    readonly link?: 'Install' | 'Update';
    readonly text: string;
  }>(() => {
    const cli = this.readiness()?.cli;
    if (cli?.state === 'missing')
      return {
        link: 'Install',
        text: 'yourself, then check again to get the sign-in command.',
      };
    if (cli?.state === 'too-old')
      return {
        link: 'Update',
        text: 'yourself, then check again to get the sign-in command.',
      };
    if (!cli?.manualSignIn)
      return {
        text: 'Check again to get the sign-in command for your GitHub CLI.',
      };
    return {
      text:
        cli.origin === 'ptah'
          ? 'Ptah uses its own copy of GitHub CLI. Sign in with it:'
          : 'Sign in with your GitHub CLI:',
    };
  });
  private readonly unsafeStorage = computed(() => {
    const account = this.account();
    return account !== null && account.storage !== 'system';
  });
  protected readonly alerting = computed(
    () =>
      this.view().error === true ||
      this.unsafeStorage() ||
      this.readiness()?.git.state === 'check-failed',
  );
  protected readonly announcement = computed(() =>
    [
      this.gitMessage(),
      this.view().message,
      this.unsafeStorage() ? this.signedInStorage() : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
  /**
   * The host keeps the last ended install and sign-in after a new check, so a
   * proven readiness fact comes before them. Running work comes before both.
   */
  protected readonly view = computed<SetupView>(() => {
    const install = this.install();
    if (
      install?.state === 'running' ||
      install?.state === 'cancelling' ||
      install?.state === 'stop-failed'
    )
      return this.installView(install);
    const signIn = this.signIn();
    if (
      signIn &&
      [
        'starting',
        'waiting',
        'verifying',
        'cancelling',
        'stop-failed',
      ].includes(signIn.state)
    )
      return this.signInView(signIn);

    const ready = this.readiness();
    if (this.account())
      return {
        message: `Signed in as ${this.account()?.login}`,
        hint: true,
        actions: [],
      };
    if (install?.state === 'failed' && ready?.cli.state !== 'ready')
      return this.installView(install);
    const cliProvenUnusable =
      ready?.cli.state === 'missing' || ready?.cli.state === 'too-old';
    if (
      signIn &&
      !cliProvenUnusable &&
      signIn.state !== 'signed-in' &&
      signIn.state !== 'cancelled'
    )
      return this.signInView(signIn);

    if (!ready)
      return {
        message: 'Checking Git and GitHub CLI...',
        busy: true,
        actions: [
          {
            label: 'Cancel',
            action: 'cancel-check',
            name: 'Cancel the GitHub check',
          },
        ],
      };
    if (ready.cli.state === 'missing')
      return ready.cli.installSupported
        ? {
            message:
              'GitHub CLI is not installed. Ptah installs it for your user only.',
            actions: [{ label: 'Install GitHub CLI', action: 'install' }],
          }
        : {
            message: `GitHub CLI is not installed. ${NO_AUTO_INSTALL}`,
            actions: [CHECK_AGAIN],
          };
    if (ready.cli.state === 'too-old')
      return ready.cli.installSupported
        ? {
            message:
              'Your GitHub CLI is too old. Ptah can add a newer copy and keep yours.',
            actions: [
              { label: 'Update GitHub CLI', action: 'install' },
              CHECK_AGAIN,
            ],
          }
        : {
            message: `Your GitHub CLI is too old. ${NO_AUTO_INSTALL}`,
            actions: [CHECK_AGAIN],
          };
    if (ready.cli.state === 'ready' && ready.account.state === 'signed-out')
      return {
        message: 'Sign in to see your repositories.',
        actions: [{ label: 'Sign in to GitHub', action: 'sign-in' }],
      };
    return { message: NOT_CHECKED, error: true, actions: [CHECK_AGAIN] };
  });

  /** Moves the focus to the panel heading after the next render. */
  public focusHeading(): void {
    this.focusAfterRender('h2');
  }

  /** Moves the focus to this action, else to the first one, else to the heading. */
  public focusAction(action?: GithubSetupAction): void {
    this.focusAfterRender(
      ...(action ? [`[data-action="${action}"]`] : []),
      '.actions [data-action]',
      '[data-action]',
      'h2',
    );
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

  private installView(install: GithubCliInstallState): SetupView {
    if (install.state === 'running')
      return {
        message: 'Installing GitHub CLI...',
        busy: true,
        actions: [
          {
            label: 'Cancel',
            action: 'cancel-install',
            name: 'Cancel installing GitHub CLI',
          },
        ],
      };
    if (install.state === 'cancelling')
      return {
        message: 'Stopping GitHub CLI installation...',
        busy: true,
        actions: [],
      };
    if (install.state === 'stop-failed')
      return {
        message: 'Ptah could not stop it. Work may still be running.',
        error: true,
        actions: [{ label: 'Try to stop again', action: 'retry-stop-install' }],
      };
    const errors: Record<
      NonNullable<GithubCliInstallState['error']>,
      string
    > = {
      download: 'The download failed.',
      integrity:
        'The download failed its integrity check. Nothing was installed.',
      extract: 'GitHub CLI could not be extracted.',
      'policy-blocked': 'Installation was blocked by a system policy.',
      network: 'The network interrupted the download.',
      'not-found-after-install': 'GitHub CLI was installed but not found.',
      'unsupported-platform': NO_AUTO_INSTALL,
    };
    const canRetry =
      install.error !== 'unsupported-platform' &&
      this.readiness()?.cli.installSupported !== false;
    return {
      message: install.error
        ? errors[install.error]
        : 'GitHub CLI could not be installed.',
      error: true,
      actions: canRetry
        ? [{ label: 'Retry', action: 'install' }]
        : [CHECK_AGAIN],
    };
  }

  private signInView(signIn: GithubSignInState): SetupView {
    if (signIn.state === 'starting' || signIn.state === 'verifying')
      return {
        message:
          signIn.state === 'starting'
            ? 'Starting GitHub sign-in...'
            : 'Verifying GitHub sign-in...',
        busy: true,
        actions: [CANCEL_SIGN_IN],
      };
    if (signIn.state === 'cancelling')
      return { message: 'Stopping GitHub sign-in...', busy: true, actions: [] };
    if (signIn.state === 'stop-failed')
      return {
        message: 'Ptah could not stop it. Work may still be running.',
        error: true,
        actions: [{ label: 'Try to stop again', action: 'retry-stop-sign-in' }],
      };
    if (signIn.state === 'waiting')
      return {
        hint: !this.browserFailed(),
        message: this.browserFailed()
          ? "Couldn't open your browser. Open this address yourself, or sign in in a terminal."
          : 'Waiting for your approval...',
        actions: [
          ...(this.visiblePrompt()
            ? [
                {
                  label: this.browserFailed()
                    ? 'Open GitHub again'
                    : 'Open GitHub',
                  action: 'open-github',
                } as const,
              ]
            : []),
          CANCEL_SIGN_IN,
        ],
      };
    if (signIn.state === 'expired' || signIn.state === 'denied')
      return {
        message:
          signIn.state === 'expired'
            ? 'The code expired. You are not signed in.'
            : 'GitHub did not approve the sign-in. You are not signed in.',
        error: true,
        actions: [{ label: 'Get a new code', action: 'sign-in' }],
      };
    const signInAgain = {
      label: 'Sign in to GitHub',
      action: 'sign-in',
    } as const;
    // A later check can prove "signed out", so the usual sentence would be false here.
    if (this.readiness()?.account.state === 'signed-out')
      return {
        message:
          'Ptah could not confirm the sign-in. Check again or sign in again.',
        error: true,
        actions: [signInAgain, CHECK_AGAIN],
      };
    return {
      message: NOT_CHECKED,
      error: true,
      actions: [CHECK_AGAIN, signInAgain],
    };
  }
}
