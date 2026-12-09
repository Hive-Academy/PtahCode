import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  type OnInit,
} from '@angular/core';
import { CliSetupService, VSCodeService } from '@ptah-extension/core';
import { CopyTextButtonComponent } from '@ptah-extension/chat-ui';
import {
  cliSetupEntry,
  isCliSetupPlatform,
  nativeInstallerFor,
  troubleshootingFor,
  type CliInstallStartFailure,
  type CliInstallState,
  type CliSetupPlatform,
  type CliSetupProviderId,
  type CliSignInFailure,
} from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';

/** Log lines shown before the user expands the output. */
const COLLAPSED_LINES = 8;

export type CliSetupGuidePhase = 'missing' | 'signed-out' | 'ready';

/**
 * Guided install and sign-in for one provider CLI (TASK_2026_2421).
 *
 * "Install for me" runs the CLI's official installer on the host and streams
 * its output; "Sign in" opens a terminal running the CLI's start command and
 * re-checks through the parent's `signInCheck`. The manual commands, the docs
 * link and the troubleshooting tips stay visible as the fallback. Output lines
 * are rendered with text interpolation only. Emits `recheck` after an install
 * succeeds or the sign-in watch sees the user signed in.
 */
/** Runs whose successful install was already re-checked; outlives a guide that a re-check remounts. */
const recheckedRuns = new Map<string, string>();

@Component({
  selector: 'ptah-cli-setup-guide',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective, CopyTextButtonComponent],
  template: `
    <section class="flex flex-col gap-[var(--ptah-space-3)] text-sm" data-testid="cli-setup-guide">
      <p class="text-base-content-muted" data-testid="cli-setup-account">
        {{ entry().accountRequirement }}
      </p>

      @if (phase() === 'missing') {
        @if (canInstall()) {
          <div class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]">
            <button
              ptahButton
              variant="primary"
              type="button"
              data-testid="cli-setup-install"
              [busy]="installing()"
              [disabled]="installing()"
              (click)="install()"
            >
              Install for me
            </button>
            @if (installing()) {
              <button
                ptahButton
                variant="ghost"
                type="button"
                data-testid="cli-setup-cancel"
                (click)="cancel()"
              >
                Cancel
              </button>
            }
          </div>
        }
        @if (installStatusText(); as text) {
          <p role="status" data-testid="cli-setup-install-status">{{ text }}</p>
        }
        @if (lines().length > 0) {
          <div
            class="rounded border border-base-300 bg-base-200 p-[var(--ptah-gap-controls)] font-mono text-xs [overflow-wrap:anywhere]"
            aria-live="polite"
            aria-label="Installer output"
            data-testid="cli-setup-log"
          >
            @for (line of visibleLines(); track $index) {
              <div [class.text-error]="line.stream === 'stderr'">{{ line.text }}</div>
            }
          </div>
          @if (lines().length > collapsedLines) {
            <button
              ptahButton
              variant="link"
              size="xs"
              type="button"
              class="self-start"
              data-testid="cli-setup-log-toggle"
              [attr.aria-expanded]="logExpanded()"
              (click)="logExpanded.set(!logExpanded())"
            >
              {{ logExpanded() ? 'Show less output' : 'Show all output' }}
            </button>
          }
        }
      }

      @if (phase() === 'signed-out' && service.available) {
        @if (terminalIsSecondary()) {
          <button
            ptahButton
            variant="link"
            size="xs"
            type="button"
            class="self-start"
            data-testid="cli-setup-sign-in"
            [disabled]="signInPending()"
            (click)="signIn()"
          >
            Use a terminal instead
          </button>
        } @else {
          <button
            ptahButton
            variant="primary"
            type="button"
            class="self-start"
            data-testid="cli-setup-sign-in"
            [busy]="signInPending()"
            [disabled]="signInPending()"
            (click)="signIn()"
          >
            Sign in
          </button>
        }
        @if (signInStatusText(); as text) {
          <p role="status" data-testid="cli-setup-sign-in-status">{{ text }}</p>
        }
        @if (!terminalIsSecondary() || signInOpened()) {
          <div>
            <p class="font-semibold">What happens next</p>
            <ol class="mt-[var(--ptah-gap-label)] list-decimal space-y-[var(--ptah-gap-label)] pl-[var(--ptah-space-6)]" data-testid="cli-setup-next-steps">
              @for (step of entry().signIn.nextSteps; track $index) {
                <li>{{ step }}</li>
              }
            </ol>
          </div>
        }
      }

      @if (phase() === 'missing') {
        <div data-testid="cli-setup-manual">
          <p class="font-semibold">
            {{ canInstall() ? 'Or install it yourself' : 'Install it yourself' }}
          </p>
          <p class="text-base-content-muted">
            Open a terminal, paste the command for your system and press Enter.
          </p>
          <ul class="mt-[var(--ptah-gap-label)] flex flex-col gap-[var(--ptah-gap-controls)]">
            @for (row of entry().manualCommands; track row.id) {
              <li class="rounded border border-base-300 p-[var(--ptah-gap-controls)]">
                <p class="text-xs text-base-content-muted">{{ row.label }}</p>
                <div class="flex items-center gap-[var(--ptah-gap-controls)]">
                  <code class="min-w-0 flex-1 break-all">{{ row.command }}</code>
                  <ptah-copy-text-button
                    [text]="row.command"
                    [label]="'Copy ' + row.label + ' command'"
                  />
                </div>
              </li>
            }
          </ul>
        </div>
      }

      @if (phase() !== 'ready') {
        <a
          class="link link-primary self-start"
          [href]="entry().docsUrl"
          target="_blank"
          rel="noopener noreferrer"
          data-testid="cli-setup-docs"
          >Open the official {{ entry().displayName }} guide</a
        >
        <details class="rounded border border-base-300 p-[var(--ptah-gap-controls)]" data-testid="cli-setup-troubleshooting">
          <summary class="cursor-pointer">Troubleshooting</summary>
          <ul class="mt-[var(--ptah-gap-label)] list-disc space-y-[var(--ptah-gap-label)] pl-[var(--ptah-space-6)]">
            @for (tip of tips(); track $index) {
              <li>{{ tip }}</li>
            }
          </ul>
        </details>
      }
    </section>
  `,
})
export class CliSetupGuideComponent implements OnInit {
  protected readonly service = inject(CliSetupService);
  private readonly vscode = inject(VSCodeService);

  readonly providerId = input.required<CliSetupProviderId>();
  readonly phase = input.required<CliSetupGuidePhase>();
  /** The host OS; defaults to the platform the Electron host reports. */
  readonly platform = input<CliSetupPlatform | null | undefined>(undefined);
  /** Resolves true once the user is signed in; enables the automatic re-check. */
  readonly signInCheck = input<(() => Promise<boolean>) | undefined>(undefined);
  readonly recheck = output<void>();

  protected readonly collapsedLines = COLLAPSED_LINES;
  protected readonly logExpanded = signal(false);
  private readonly startFailure = signal<CliInstallStartFailure | null>(null);
  private readonly signInFailure = signal<CliSignInFailure | null>(null);
  protected readonly signInOpened = signal(false);
  /** True while a terminal launch request is in flight; blocks a second launch. */
  protected readonly signInPending = signal(false);
  private watching = false;
  private destroyed = false;

  protected readonly entry = computed(() => cliSetupEntry(this.providerId()));
  private readonly resolvedPlatform = computed<CliSetupPlatform | null>(() => {
    const explicit = this.platform();
    if (explicit !== undefined) return explicit;
    const reported = this.vscode.config().platform;
    return isCliSetupPlatform(reported) ? reported : null;
  });
  protected readonly canInstall = computed(() => {
    const platform = this.resolvedPlatform();
    return (
      this.service.available &&
      platform !== null &&
      nativeInstallerFor(this.providerId(), platform) !== null
    );
  });
  protected readonly terminalIsSecondary = computed(
    () => this.entry().signIn.primary === 'in-app',
  );
  protected readonly tips = computed(() =>
    troubleshootingFor(this.providerId(), this.resolvedPlatform()),
  );

  private readonly state = computed<CliInstallState | null>(() =>
    this.service.installState(this.providerId())(),
  );
  private readonly watchStatus = computed(() =>
    this.service.signInWatch(this.providerId())(),
  );
  protected readonly installing = computed(() => this.state()?.status === 'running');
  protected readonly lines = computed(() => this.state()?.lines ?? []);
  protected readonly visibleLines = computed(() => {
    const lines = this.lines();
    return this.logExpanded() ? lines : lines.slice(-COLLAPSED_LINES);
  });

  protected readonly installStatusText = computed<string | null>(() => {
    const name = this.entry().displayName;
    const failure = this.startFailure();
    if (failure) return START_FAILURE_COPY[failure](name);
    const state = this.state();
    if (!state) return null;
    switch (state.status) {
      case 'running':
        return `Installing ${name}... This can take a few minutes.`;
      case 'succeeded':
        return `${name} is installed.`;
      case 'cancelled':
        return 'Install cancelled.';
      case 'timeout':
        return 'The installer took longer than 10 minutes, so Ptah stopped it. Try again, or use a command below.';
      case 'failed':
        if (state.errorCode === 'spawn-failed') {
          return 'Ptah could not start the installer. Use a command below instead.';
        }
        if (state.errorCode === 'kill-failed') {
          return 'Ptah could not stop the installer. It may still be running. Close it in Task Manager, Activity Monitor or your system monitor, then check again.';
        }
        if (state.errorCode === 'verification-incomplete') {
          return `The installer finished, but Ptah could not finish checking for ${this.entry().startCommand}. Wait a moment, then check again.`;
        }
        if (state.errorCode === 'not-found-after-install') {
          return `The installer finished, but Ptah cannot find ${this.entry().startCommand} yet. Restart Ptah, then check again.`;
        }
        return typeof state.exitCode === 'number'
          ? `The installer stopped with an error (exit code ${state.exitCode}). Try again, or use a command below.`
          : 'The installer stopped with an error. Try again, or use a command below.';
    }
  });

  protected readonly signInStatusText = computed<string | null>(() => {
    const failure = this.signInFailure();
    const name = this.entry().displayName;
    if (failure === 'not-installed') return `Ptah cannot find ${name} on this computer. Install it first.`;
    if (failure === 'no-terminal') return 'Ptah could not find a terminal app to open. Run the start command yourself.';
    if (failure === 'launch-failed') return 'Ptah could not open a terminal. Try again, or run the start command yourself.';
    switch (this.watchStatus()) {
      case 'watching':
        return 'Waiting for you to finish signing in in the terminal...';
      case 'signed-in':
        return `Signed in to ${name}.`;
      case 'timed-out':
        return 'Ptah stopped checking after 5 minutes. Press Sign in again or check again when you are done.';
      default:
        return this.signInOpened() ? 'A terminal window opened.' : null;
    }
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
      if (this.watching) this.service.stopWatch(this.providerId());
    });
    effect(() => {
      const state = this.state();
      if (state?.status !== 'succeeded' || state.runId === recheckedRuns.get(this.providerId())) return;
      recheckedRuns.set(this.providerId(), state.runId);
      untracked(() => this.recheck.emit());
    });
    effect(() => {
      if (this.watchStatus() !== 'signed-in' || !this.watching) return;
      this.watching = false;
      untracked(() => this.recheck.emit());
    });
  }

  ngOnInit(): void {
    if (this.phase() === 'missing') void this.service.refreshState(this.providerId());
  }

  protected async install(): Promise<void> {
    this.startFailure.set(null);
    this.logExpanded.set(false);
    const result = await this.service.install(this.providerId());
    if (result.ok) return;
    this.startFailure.set(result.reason);
    if (result.reason === 'already-installed') this.recheck.emit();
  }

  protected async cancel(): Promise<void> {
    await this.service.cancel(this.providerId());
  }

  protected async signIn(): Promise<void> {
    // Synchronous guard: a second click before the launch reply would open a
    // second terminal, and neither the host nor the launcher deduplicates.
    if (this.signInPending()) return;
    this.signInPending.set(true);
    this.signInFailure.set(null);
    const id = this.providerId();
    let result: Awaited<ReturnType<CliSetupService['openSignIn']>>;
    try {
      result = await this.service.openSignIn(id);
    } finally {
      this.signInPending.set(false);
    }
    // Closed while the launch was pending: the destroy hook saw no watch, so
    // starting one now would outlive this guide.
    if (this.destroyed) return;
    if (!result.ok) {
      this.signInFailure.set(result.reason);
      return;
    }
    this.signInOpened.set(true);
    const check = this.signInCheck();
    if (check) {
      this.watching = true;
      this.service.watchSignIn(id, check);
    }
  }
}

const START_FAILURE_COPY: Record<CliInstallStartFailure, (name: string) => string> = {
  'no-installer': (name) => `Ptah cannot install ${name} on this system. Use a command below.`,
  'already-running': () => 'An install is already running.',
  'already-installed': (name) => `${name} is already installed.`,
  unavailable: () => 'Install for me is not available right now. Use a command below.',
};
