import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injectable,
  Injector,
  afterNextRender,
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
import {
  cliSetupEntry,
  isCliSetupPlatform,
  nativeInstallerFor,
  type CliInstallStartFailure,
  type CliInstallState,
  type CliSetupPlatform,
  type CliSetupProviderId,
  type CliSignInFailure,
} from '@ptah-extension/shared';
import {
  Download,
  FileText,
  LogIn,
  LucideAngularModule,
  RefreshCw,
} from 'lucide-angular';
import { PtahButtonDirective } from '@ptah-extension/ui';

/** Log lines shown before the user expands the output. */
const COLLAPSED_LINES = 8;

export type CliSetupGuidePhase = 'missing' | 'signed-out' | 'ready';

let nextActionId = 0;
/** Runs whose successful install was already re-checked; outlives a guide that a re-check remounts. */
const recheckedRuns = new Map<string, string>();

/**
 * Shared install control state across hosts: cancel/stop states and completed
 * `kill-failed` re-checks by run ID, plus host `no-installer` refusals by provider ID.
 */
@Injectable({ providedIn: 'root' })
export class CliInstallStateStore {
  private readonly stops = signal<
    Readonly<Record<string, 'stopping' | 'unconfirmed'>>
  >({});
  private readonly killFailedChecked = signal<ReadonlySet<string>>(new Set());
  private readonly refusedProviders = signal<ReadonlySet<CliSetupProviderId>>(
    new Set(),
  );

  stateOf(runId: string | undefined): 'stopping' | 'unconfirmed' | null {
    return runId === undefined ? null : (this.stops()[runId] ?? null);
  }

  set(runId: string, state: 'stopping' | 'unconfirmed'): void {
    this.stops.update((all) => ({ ...all, [runId]: state }));
  }

  isKillFailedChecked(runId: string | undefined): boolean {
    return runId !== undefined && this.killFailedChecked().has(runId);
  }

  markKillFailedChecked(runId: string): void {
    this.killFailedChecked.update((all) => new Set([...all, runId]));
  }

  isRefused(id: CliSetupProviderId): boolean {
    return this.refusedProviders().has(id);
  }

  markRefused(id: CliSetupProviderId): void {
    this.refusedProviders.update((all) => new Set([...all, id]));
  }
}

@Component({
  selector: 'ptah-cli-setup-action',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective, LucideAngularModule],
  host: { '(focusin)': 'onFocusIn($event)' },
  template: `
    @if (service.available && !legacy() && phase() === 'missing') {
        @let run = state();
        @if (rowControl(); as control) {
          <button
            ptahButton
            size="sm"
            type="button"
            shape="pill"
            [variant]="
              primary() && control !== 'Cancel' ? 'primary' : 'secondary'
            "
            [busy]="starting() || checkingAgain()"
            [attr.aria-label]="controlName()"
            (click)="activate(control, run)"
          >
            @if (control !== 'Cancel') {
              <lucide-angular
                [img]="control === 'Install' ? downloadIcon : refreshIcon"
                class="size-3.5"
                aria-hidden="true"
              />
            }
            {{ control }}
          </button>
        }
        <p
          role="status"
          aria-live="polite"
          class="text-sm empty:sr-only"
          [textContent]="rowStatus()"
        ></p>
        @if (installing() && !uncertain()) {
          <progress
            class="progress progress-primary w-full motion-reduce:animate-none"
            [attr.aria-label]="'Installing ' + entry().displayName"
          ></progress>
        }
        @if (installing() || retry()) {
          <button
            ptahButton
            variant="link"
            size="xs"
            type="button"
            class="text-xs"
            [attr.aria-label]="'Installer details for ' + entry().displayName"
            [attr.aria-controls]="detailsId"
            [attr.aria-expanded]="logExpanded()"
            (click)="logExpanded.set(!logExpanded())"
          >
            <lucide-angular
              [img]="logIcon"
              class="size-3.5"
              aria-hidden="true"
            />{{ logExpanded() ? 'Hide details' : 'Show details' }}
          </button>
          <div
            [id]="detailsId"
            [hidden]="!logExpanded()"
            role="log"
            aria-live="off"
            [attr.aria-label]="'Installer output for ' + entry().displayName"
            class="font-mono text-xs break-all"
          >
            @for (line of lines(); track $index) {
              <div>{{ line.text }}</div>
            }
          </div>
        }
    }
    @if (service.available && legacy() && phase() === 'missing') {
        @if (canInstall()) {
          <div
            class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]"
          >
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
            @if (runningState(); as run) {
              <button
                ptahButton
                variant="ghost"
                type="button"
                data-testid="cli-setup-cancel"
                (click)="cancelRun(run)"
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
              <div [class.text-error]="line.stream === 'stderr'">
                {{ line.text }}
              </div>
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

    @if (phase() === 'signed-out') {
      @if (!legacy() && watchStatus() === 'watching' && service.available) {
        <button
          ptahButton
          size="sm"
          type="button"
          [attr.aria-label]="'Cancel signing in to ' + entry().displayName"
          (click)="service.stopWatch(providerId())"
        >
          Cancel
        </button>
        <button
          ptahButton
          variant="link"
          size="xs"
          type="button"
          (click)="recheck.emit()"
        >
          Check again
        </button>
      } @else if (!legacy() && terminalIsSecondary()) {
        <button
          ptahButton
          variant="primary"
          type="button"
          data-testid="cli-setup-sign-in"
          [attr.aria-label]="'Sign in to ' + entry().displayName"
          (click)="inAppSignIn.emit()"
        >
          <lucide-angular
            [img]="loginIcon"
            class="size-3.5"
            aria-hidden="true"
          />
          Sign in
        </button>
      } @else if (service.available) {
        @if (legacy() && terminalIsSecondary()) {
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
            [class.self-start]="legacy()"
            data-testid="cli-setup-sign-in"
            [busy]="signInPending()"
            [disabled]="signInPending()"
            [attr.aria-label]="'Sign in to ' + entry().displayName"
            (click)="signIn()"
          >
            @if (!legacy()) {
              <lucide-angular
                [img]="loginIcon"
                class="size-3.5"
                aria-hidden="true"
              />
            }
            Sign in
          </button>
        }
      }
      @if (service.available) {
        @if (signInStatusText(); as text) {
          <p role="status" data-testid="cli-setup-sign-in-status">{{ text }}</p>
        }
        @if (legacy() && (!terminalIsSecondary() || signInOpened())) {
          <div>
            <p class="font-semibold">What happens next</p>
            <ol
              class="mt-[var(--ptah-gap-label)] list-decimal space-y-[var(--ptah-gap-label)] pl-[var(--ptah-space-6)]"
              data-testid="cli-setup-next-steps"
            >
              @for (step of entry().signIn.nextSteps; track $index) {
                <li>{{ step }}</li>
              }
            </ol>
          </div>
        }
      }
    }
  `,
})
export class CliSetupActionComponent implements OnInit {
  protected readonly service = inject(CliSetupService);
  private readonly vscode = inject(VSCodeService);
  private readonly store = inject(CliInstallStateStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  readonly providerId = input.required<CliSetupProviderId>();
  readonly phase = input.required<CliSetupGuidePhase>();
  /** The host OS; defaults to the platform the Electron host reports. */
  readonly platform = input<CliSetupPlatform | null | undefined>(undefined);
  /** Resolves true once the user is signed in; enables the automatic re-check. */
  readonly signInCheck = input<(() => Promise<boolean>) | undefined>(undefined);
  /** Parent check-in-flight state when hosted in Connect or Lanes. */
  readonly checking = input<boolean | undefined>(undefined);
  readonly recheck = output<void>();
  readonly manualRecheck = output<void>();

  readonly legacy = input(false);
  readonly primary = input(true);
  /** The control of this host that opens the manual commands. */
  readonly manualLabel = input('Do it myself');
  readonly inAppSignIn = output<void>();
  readonly refused = output<void>();
  protected readonly detailsId = 'cli-install-details-' + nextActionId++;
  protected readonly downloadIcon = Download;
  protected readonly refreshIcon = RefreshCw;
  protected readonly logIcon = FileText;
  protected readonly loginIcon = LogIn;
  protected readonly starting = signal(false);
  protected readonly checkingAgain = signal(false);
  private ownsFocus = false;
  private failureStateSnapshot: CliInstallState | null = null;
  private readonly stop = computed(() =>
    this.store.stateOf(this.state()?.runId),
  );
  protected readonly uncertain = computed(() => {
    const run = this.state();
    if (!run) return false;
    if (run.status === 'running') return this.stop() === 'unconfirmed';
    return (
      run.errorCode === 'kill-failed' &&
      !this.store.isKillFailedChecked(run.runId)
    );
  });
  protected readonly retry = computed(
    () =>
      !!this.startFailure() ||
      ['failed', 'timeout'].includes(this.state()?.status ?? ''),
  );
  protected readonly rowControl = computed(() => {
    if (!this.canInstall()) return null;
    if (this.uncertain()) return 'Check again';
    const run = this.state();
    if (run?.status === 'running')
      return this.stop() === 'stopping' ? null : 'Cancel';
    if (run?.status === 'succeeded') return 'Check again';
    return this.retry() ? 'Retry' : 'Install';
  });
  protected readonly controlName = computed(() => {
    const name = this.entry().displayName;
    switch (this.rowControl()) {
      case 'Cancel':
        return 'Cancel installing ' + name;
      case 'Retry':
        return 'Retry installing ' + name;
      case 'Check again':
        return 'Check ' + name + ' again';
      default:
        return 'Install ' + name;
    }
  });
  protected onFocusIn(event: FocusEvent): void {
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest('button') &&
      !target.closest('button[aria-controls]')
    ) {
      this.ownsFocus = true;
    }
  }
  private captureActionFocus(): void {
    const doc = this.host.nativeElement.ownerDocument;
    const active = doc.activeElement;
    if (
      active &&
      this.host.nativeElement.contains(active) &&
      !active.closest('button[aria-controls]')
    ) {
      this.ownsFocus = true;
    }
  }
  protected activate(control: string, run: CliInstallState | null): void {
    if (control !== this.rowControl()) return;
    this.captureActionFocus();
    if (control === 'Check again') void this.checkAgain();
    else if (control === 'Cancel' && run) void this.cancelRun(run);
    else void this.install();
  }
  protected readonly rowStatus = computed(() => {
    if (this.uncertain())
      return 'Ptah could not stop the installer. It may still be running. Close it in your system monitor, then check again.';
    if (this.installing())
      return this.stop() === 'stopping'
        ? 'Stopping'
        : 'Installing. This can take a few minutes.';
    return this.installStatusText();
  });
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
      (this.legacy() || !this.store.isRefused(this.providerId())) &&
      platform !== null &&
      nativeInstallerFor(this.providerId(), platform) !== null
    );
  });
  protected readonly terminalIsSecondary = computed(
    () => this.entry().signIn.primary === 'in-app',
  );
  protected readonly state = computed<CliInstallState | null>(() =>
    this.service.installState(this.providerId())(),
  );
  protected readonly watchStatus = computed(() =>
    this.service.signInWatch(this.providerId())(),
  );
  protected readonly installing = computed(
    () => this.state()?.status === 'running',
  );
  protected readonly lines = computed(() => this.state()?.lines ?? []);
  protected readonly visibleLines = computed(() => {
    const lines = this.lines();
    return this.logExpanded() ? lines : lines.slice(-COLLAPSED_LINES);
  });

  /** The full guide shows the commands under this action; other hosts open them with a control. */
  private readonly manualHint = computed(() =>
    this.legacy() ? 'use a command below' : `choose ${this.manualLabel()}`,
  );
  protected readonly installStatusText = computed<string | null>(() => {
    const name = this.entry().displayName;
    const failure = this.startFailure();
    if (failure) return START_FAILURE_COPY[failure](name, this.manualHint());
    if (!this.legacy() && this.store.isRefused(this.providerId())) {
      return START_FAILURE_COPY['no-installer'](name, this.manualHint());
    }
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
        return `The installer took longer than 10 minutes, so Ptah stopped it. Try again, or ${this.manualHint()}.`;
      case 'failed':
        if (state.errorCode === 'spawn-failed') {
          return `Ptah could not start the installer. To install it yourself, ${this.manualHint()}.`;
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
          ? `The installer stopped with an error (exit code ${state.exitCode}). Try again, or ${this.manualHint()}.`
          : `The installer stopped with an error. Try again, or ${this.manualHint()}.`;
    }
  });

  protected readonly signInStatusText = computed<string | null>(() => {
    const failure = this.signInFailure();
    const name = this.entry().displayName;
    if (failure === 'not-installed')
      return `Ptah cannot find ${name} on this computer. Install it first.`;
    if (failure === 'no-terminal')
      return 'Ptah could not find a terminal app to open. Run the start command yourself.';
    if (failure === 'launch-failed')
      return 'Ptah could not open a terminal. Try again, or run the start command yourself.';
    switch (this.watchStatus()) {
      case 'watching':
        if (!this.legacy()) return 'Finish signing in in the terminal window.';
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
      if (
        (state?.status !== 'succeeded' &&
          (this.legacy() || state?.status !== 'cancelled')) ||
        state.runId === recheckedRuns.get(this.providerId())
      )
        return;
      recheckedRuns.set(this.providerId(), state.runId);
      untracked(() => this.recheck.emit());
    });
    effect(() => {
      const current = this.state();
      if (
        untracked(() => this.startFailure()) !== null &&
        current !== this.failureStateSnapshot
      ) {
        this.startFailure.set(null);
      }
    });
    effect(() => {
      if (this.watchStatus() !== 'signed-in' || !this.watching) return;
      this.watching = false;
      untracked(() => this.recheck.emit());
    });
    effect(() => {
      const control = this.rowControl();
      const phase = this.phase();
      this.state();
      this.stop();
      if (
        this.legacy() ||
        !this.ownsFocus ||
        (phase === 'missing' && control === null)
      ) {
        return;
      }
      afterNextRender(
        () => {
          const doc = this.host.nativeElement.ownerDocument;
          const active = doc.activeElement;
          if (
            active &&
            active !== doc.body &&
            !this.host.nativeElement.contains(active)
          ) {
            this.ownsFocus = false;
            return;
          }
          if (!this.ownsFocus) return;
          if (!active || active === doc.body) {
            const target =
              this.host.nativeElement.querySelector<HTMLButtonElement>(
                'button:not([aria-controls])',
              );
            if (target) {
              this.ownsFocus = false;
              target.focus();
            }
          }
        },
        { injector: this.injector },
      );
    });
  }

  ngOnInit(): void {
    void this.service.refreshState(this.providerId());
  }

  private async checkAgain(): Promise<void> {
    if (this.checkingAgain()) return;
    this.checkingAgain.set(true);
    try {
      await this.service.refreshState(this.providerId());
      if (this.destroyed) return;
      const run = this.state();
      if (
        run &&
        (run.status === 'succeeded' ||
          (!this.legacy() && run.status === 'cancelled'))
      ) {
        recheckedRuns.set(this.providerId(), run.runId);
      }
      this.manualRecheck.emit();
      if (this.checking() === undefined) {
        const after = this.state();
        if (
          after &&
          after.status !== 'running' &&
          after.errorCode === 'kill-failed' &&
          this.phase() === 'missing'
        ) {
          this.store.markKillFailedChecked(after.runId);
        }
      }
    } finally {
      this.checkingAgain.set(false);
    }
  }

  protected async install(): Promise<void> {
    if (
      this.starting() ||
      !this.canInstall() ||
      this.installing() ||
      (!this.legacy() && this.uncertain())
    )
      return;
    const prior = this.state();
    this.starting.set(true);
    this.startFailure.set(null);
    this.logExpanded.set(false);
    const result = await this.service.install(this.providerId());
    this.starting.set(false);
    if (result.ok) return;
    if (result.reason === 'no-installer') {
      this.ownsFocus = false;
      this.store.markRefused(this.providerId());
      this.refused.emit();
    }
    // The user pressed Install, so an earlier automatic check of a run must not hide this one.
    if (result.reason === 'already-installed') {
      if (this.legacy()) this.recheck.emit();
      else this.manualRecheck.emit();
    }
    if (this.state() === prior) {
      this.failureStateSnapshot = prior;
      this.startFailure.set(result.reason);
    }
  }

  protected async cancelRun(run: CliInstallState): Promise<void> {
    if (
      run.providerId !== this.providerId() ||
      run.runId !== this.state()?.runId ||
      this.state()?.status !== 'running' ||
      (this.legacy() ? this.stop() === 'stopping' : this.stop() !== null)
    )
      return;
    this.captureActionFocus();
    this.store.set(run.runId, 'stopping');
    if (!(await this.service.cancel(run.providerId)))
      this.store.set(run.runId, 'unconfirmed');
  }

  protected readonly runningState = computed(() =>
    this.installing() ? this.state() : null,
  );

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

const START_FAILURE_COPY: Record<
  CliInstallStartFailure,
  (name: string, manualHint: string) => string
> = {
  'no-installer': (name, manualHint) =>
    `Ptah cannot install ${name} on this system. To install it yourself, ${manualHint}.`,
  'already-running': () => 'An install is already running.',
  'already-installed': (name) => `${name} is already installed.`,
  unavailable: (_name, manualHint) =>
    `Ptah could not start the install. To install it yourself, ${manualHint}.`,
};
