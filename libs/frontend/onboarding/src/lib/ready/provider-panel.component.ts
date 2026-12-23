import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  DestroyRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { CommandCopyRowComponent } from './command-copy-row.component';
import { RouterLink } from '@angular/router';
import {
  CliSetupService,
  CodexSignInService,
  codexTerminalLoginCommand,
  onboardingReadyTarget,
} from '@ptah-extension/core';
import { CodexSignInBlockComponent } from '@ptah-extension/chat';
import {
  CliSetupActionComponent,
  CliSetupGuideComponent,
  type CliSetupGuidePhase,
  CliInstallStateStore,
} from '@ptah-extension/chat/settings-embed';
import { isCliSetupPlatform } from '@ptah-extension/shared';
import { ProviderMarkComponent, PtahButtonDirective } from '@ptah-extension/ui';
import {
  Check,
  ChevronDown,
  CircleCheck,
  CircleDashed,
  Loader,
  LogIn,
  TriangleAlert,
  LucideAngularModule,
} from 'lucide-angular';
import type { ConnectionOption, ConnectionRole } from './connection-options';
import type { ProviderReadinessView } from './provider-readiness.derive';

let nextPanelId = 0;
@Component({
  selector: 'ptah-provider-panel',
  standalone: true,
  imports: [
    CommandCopyRowComponent,
    RouterLink,
    LucideAngularModule,
    ProviderMarkComponent,
    PtahButtonDirective,
    CliSetupActionComponent,
    CliSetupGuideComponent,
    CodexSignInBlockComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: [
    `
      :host {
        container: provider-panel / inline-size;
      }
      .panel-name {
        flex: 1 1 10rem;
      }
      .panel-state {
        flex: none;
      }
      /* Under the name, before the widest state, action and Details stop fitting beside it. */
      @container provider-panel (max-width: 36rem) {
        .panel-name {
          flex-basis: calc(100% - 3.5rem);
        }
      }
      /* The state takes a line that only Details fits on, so Details stays beside an action. */
      @container provider-panel (max-width: 23.5rem) {
        .panel-state {
          flex: 1 0 calc(100% - 3.75rem);
        }
      }
      .secondary-action {
        --ptah-btn-primary-bg: var(--ptah-btn-secondary-bg);
        --ptah-btn-primary-bg-hover: var(--ptah-btn-secondary-bg-hover);
        --ptah-btn-primary-bg-active: var(--ptah-btn-secondary-bg-active);
        --ptah-btn-primary-fg: var(--ptah-btn-secondary-fg);
      }
    `,
  ],
  template: `
    <section
      [attr.data-testid]="option().panelTestId"
      [attr.data-state]="view().state"
      [attr.data-expanded]="expanded()"
      [attr.aria-busy]="checking()"
      (focusin)="onPanelFocusIn($event)"
    >
      <header
        class="flex flex-wrap items-center gap-2"
        data-testid="ready-panel-header"
      >
        <ptah-provider-mark
          [providerId]="option().id"
          fallback="Terminal"
          data-testid="connection-option-mark"
        />
        <div class="panel-name min-w-0 [overflow-wrap:anywhere]">
          <label
            [attr.for]="'connect-radio-' + option().id"
            class="cursor-pointer text-sm font-semibold leading-5"
            data-testid="connection-option-name"
            >{{ name() }}</label
          >
          @if (role() === 'main') {
            <span class="ml-1 inline-flex items-center gap-1 text-xs"
              ><lucide-angular
                [img]="checkIcon"
                class="size-3"
                aria-hidden="true"
              />Main</span
            >
          }
          <p class="text-xs leading-4 text-base-content-muted">
            {{ option().description }}
          </p>
        </div>
        <span class="panel-state">
          <span
            class="inline-flex items-center gap-1 rounded-full border border-base-300 bg-[var(--glass-scrim-text)] px-2 text-xs leading-4"
            [class.text-state-done]="chip() === 'Ready'"
            [class.text-state-need]="needsCheck() || phase() === 'signed-out'"
            [class.text-state-err]="failedInstall()"
            data-testid="ready-panel-status"
          >
            <lucide-angular
              [img]="chipIcon()"
              class="size-3"
              aria-hidden="true"
            />{{ chip() }}
          </span>
        </span>
        @if (codexRunning() && !watching()) {
          <button
            ptahButton
            type="button"
            variant="outline"
            aria-label="Cancel signing in to Codex"
            (click)="codex.cancel()"
          >
            Cancel
          </button>
        } @else if (phase(); as actionPhase) {
          <ptah-cli-setup-action
            [manualLabel]="manualLabel()"
            class="contents [&>p]:order-1 [&>p]:basis-full [&>progress]:order-2 [&>[role=log]]:order-3 [&>button[aria-controls]]:order-2"
            [class.secondary-action]="!primary()"
            [providerId]="option().id"
            [phase]="actionPhase"
            [primary]="primary()"
            [platform]="setupPlatform()"
            [signInCheck]="signInCheck()"
            [checking]="rechecking()"
            (inAppSignIn)="codex.start()"
            (recheck)="recheck.emit()"
            (manualRecheck)="recheck.emit()"
            (refused)="onActionRefused()"
          />
        } @else if (needsCheck()) {
          <button
            ptahButton
            variant="outline"
            type="button"
            data-testid="ready-error-recheck"
            [attr.aria-label]="'Check ' + name() + ' again'"
            [attr.aria-disabled]="rechecking()"
            (click)="onRecheckProvider()"
          >
            {{ rechecking() ? 'Checking...' : 'Check again' }}
          </button>
        }
        <button
          ptahButton
          variant="ghost"
          type="button"
          [attr.aria-expanded]="expanded()"
          [attr.aria-controls]="detailsId"
          [attr.aria-label]="'Details for ' + name()"
          title="Details"
          data-testid="ready-panel-toggle"
          (click)="expanded.set(!expanded())"
        >
          <lucide-angular
            [img]="chevron"
            class="size-4"
            [class.rotate-180]="expanded()"
            aria-hidden="true"
          />
        </button>
      </header>
      @if (
        option().id === 'openai-codex' &&
        view().state !== 'ready' &&
        !watching() &&
        (codex.state() || codex.pendingSwitch() || codex.signInIssue())
      ) {
        <ptah-codex-sign-in-block
          layout="compact"
          [connectionRole]="role() === 'main' ? 'chosen' : 'information'"
          [terminalCommand]="terminalCommand()"
          [bundledNote]="view().source === 'bundled'"
          [executablePath]="view().path"
        />
      }
      @if (codexRunning() && !watching()) {
        <div class="mt-2 text-sm">
          <button
            type="button"
            class="link inline-flex min-h-6 items-center"
            [disabled]="openingTerminal()"
            (click)="openCodexTerminal()"
          >
            Use a terminal instead
          </button>
          @if (terminalFailed()) {
            <p role="status">
              Could not open the terminal. Run the command yourself.
            </p>
          }
          @if (terminalCommand(); as command) {
            <ptah-command-copy-row
              [command]="command"
              copyLabel="Copy Codex sign-in command"
            />
          }
          @if (view().source === 'bundled') {
            <p>
              Ptah's bundled copy is used. A plain codex login command needs
              Codex installed.
            </p>
          }
        </div>
      }
      @if (expanded()) {
        <div [id]="detailsId" data-testid="ready-panel-details">
          <dl
            class="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm leading-5"
          >
            <dt>Installed</dt>
            <dd class="break-all">
              {{
                checking()
                  ? 'Checking'
                  : unknownFacts()
                    ? 'Not known'
                    : view().state === 'missing'
                      ? 'No'
                      : view().path || (view().source ? 'Yes' : 'Not known')
              }}
            </dd>
            <dt>Version</dt>
            <dd class="font-mono">
              {{
                checking()
                  ? 'Checking'
                  : unknownFacts()
                    ? 'Not known'
                    : view().version || 'None'
              }}{{
                !unknownFacts() && view().source === 'bundled'
                  ? ' (Ptah bundled copy)'
                  : ''
              }}
            </dd>
            <dt>Signed in</dt>
            <dd>{{ signedInText() }}</dd>
          </dl>
          @if (
            view().state === 'stale' &&
            option().id === 'openai-codex' &&
            !codexRunning() &&
            !codex.state()
          ) {
            <button
              ptahButton
              variant="outline"
              type="button"
              (click)="codex.start()"
            >
              Sign in to Codex again
            </button>
          }
          @if (view().state === 'signed-out' && option().id === 'claude-cli') {
            <p class="mt-2 text-sm">
              Sign in to Claude Code in your terminal to use your ambient
              account.
            </p>
          }
          <div class="mt-2 flex flex-wrap gap-3 text-xs">
            @if (!failedInstall()) {
              <button
                type="button"
                class="link inline-flex min-h-6 items-center"
                [attr.aria-expanded]="manual()"
                [attr.aria-controls]="manualId"
                (click)="toggleManual.emit()"
              >
                Do it myself
              </button>
            }
            @if (!needsCheck() && !watching()) {
              <button
                type="button"
                class="link inline-flex min-h-6 items-center"
                [attr.aria-disabled]="rechecking()"
                (click)="onRecheckProvider()"
              >
                {{ rechecking() ? 'Checking...' : 'Check again' }}
              </button>
            }
            @if (view().provider === 'claude-cli') {
              <a
                class="link inline-flex min-h-6 items-center"
                [routerLink]="accountsLink.commands"
                [queryParams]="accountsLink.queryParams"
                data-testid="ready-named-account-link"
                >Add a named account</a
              >
            }
          </div>
        </div>
      }
      @if (failedInstall()) {
        <button
          type="button"
          class="link inline-flex min-h-6 items-center text-xs"
          [attr.aria-expanded]="manual()"
          [attr.aria-controls]="manualId"
          (click)="toggleManual.emit()"
        >
          Do it myself
        </button>
      }
      @if (manual() && (expanded() || failedInstall())) {
        <ptah-cli-setup-guide
          class="mt-2 block"
          [id]="manualId"
          mode="manual"
          [headingLevel]="2"
          [besideAction]="phase() === 'missing' && !codexRunning()"
          [phase]="phase() ?? 'ready'"
          [providerId]="option().id"
          [platform]="setupPlatform()"
        />
      }
    </section>
  `,
})
export class ProviderPanelComponent {
  public readonly option = input.required<ConnectionOption>();
  public readonly view = input.required<ProviderReadinessView>();
  public readonly role = input.required<ConnectionRole>();
  public readonly platform = input.required<string>();
  public readonly primary = input(false);
  public readonly signInCheck = input<(() => Promise<boolean>) | undefined>();
  public readonly manual = input(false);
  public readonly toggleManual = output<void>();
  public readonly recheck = output<void>();
  public readonly rechecking = input(false);
  public readonly recheckProvider = output<void>();
  public readonly settledFocus = output<void>();
  protected readonly codex = inject(CodexSignInService);
  private readonly setup = inject(CliSetupService);
  private readonly stops = inject(CliInstallStateStore);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly openingTerminal = signal(false);
  protected readonly terminalFailed = signal(false);
  protected async openCodexTerminal(): Promise<void> {
    if (this.openingTerminal()) return;
    this.openingTerminal.set(true);
    this.terminalFailed.set(false);
    try {
      const result = await this.setup.openSignIn('openai-codex');
      if (this.destroyRef.destroyed) return;
      if (!result.ok) {
        this.terminalFailed.set(true);
        return;
      }
      const check = this.signInCheck();
      if (check) this.setup.watchSignIn('openai-codex', check);
      await this.codex.cancel();
    } finally {
      this.openingTerminal.set(false);
    }
  }
  protected readonly expanded = signal(false);
  protected readonly detailsId = 'ready-panel-details-' + ++nextPanelId;
  protected readonly manualId = this.detailsId + '-manual';
  protected readonly chevron = ChevronDown;
  protected readonly checkIcon = Check;
  protected readonly codexRunning = computed(
    () =>
      this.option().id === 'openai-codex' &&
      ['starting', 'running', 'awaiting-user'].includes(
        this.codex.state()?.status ?? '',
      ),
  );
  protected readonly chipIcon = computed(() => {
    switch (this.chip()) {
      case 'Ready':
        return CircleCheck;
      case 'Not installed':
        return CircleDashed;
      case 'Needs sign-in':
        return LogIn;
      case 'Checking':
      case 'Waiting for sign-in':
      case 'Installing':
      case 'Stopping':
        return Loader;
      default:
        return TriangleAlert;
    }
  });
  protected readonly name = computed(() => this.option().name);
  protected readonly setupPlatform = computed(() => {
    const os = this.platform();
    return isCliSetupPlatform(os) ? os : undefined;
  });
  private readonly run = computed(() =>
    this.setup.installState(this.option().id)(),
  );
  private readonly stop = computed(() => {
    const run = this.run();
    return run?.status === 'running' ? this.stops.stateOf(run.runId) : null;
  });
  private readonly uncertainStop = computed(() => {
    const run = this.run();
    if (!run) return false;
    if (run.status === 'running') return this.stop() === 'unconfirmed';
    if (run.errorCode !== 'kill-failed') return false;
    const state = this.view().state;
    if (
      state === 'ready' ||
      state === 'signed-out' ||
      state === 'unverified'
    ) {
      return false;
    }
    return !this.stops.isKillFailedChecked(run.runId);
  });
  protected readonly watching = computed(
    () => this.setup.signInWatch(this.option().id)() === 'watching',
  );
  protected readonly checking = computed(() =>
    ['checking', 'slow'].includes(this.view().state),
  );
  protected readonly needsCheck = computed(() =>
    ['error', 'stale', 'unverified'].includes(this.view().state),
  );
  protected readonly unknownFacts = computed(
    () => this.needsCheck() || this.uncertainStop(),
  );
  /** The control that opens the commands is in Details until an install fails. */
  protected readonly manualLabel = computed(() =>
    this.failedInstall() || this.expanded()
      ? 'Do it myself'
      : 'Do it myself in Details',
  );
  protected readonly failedInstall = computed(
    () =>
      this.phase() === 'missing' &&
      ['failed', 'timeout'].includes(this.run()?.status ?? ''),
  );
  protected readonly phase = computed<CliSetupGuidePhase | null>(() => {
    if (
      this.run()?.status === 'running' ||
      (this.view().state === 'missing' && this.view().source !== 'bundled')
    )
      return 'missing';
    if (this.view().state === 'signed-out' || this.watching())
      return 'signed-out';
    return null;
  });
  protected readonly chip = computed(() => {
    const run = this.run();
    if (this.phase() === 'missing') {
      if (this.uncertainStop()) return 'May still be running';
      if (this.stop() === 'stopping') return 'Stopping';
      if (run?.status === 'running') return 'Installing';
      if (this.failedInstall()) return 'Install failed';
    }
    if (this.watching() || this.codexRunning()) return 'Waiting for sign-in';
    return {
      checking: 'Checking',
      slow: 'Checking',
      missing: 'Not installed',
      ready: 'Ready',
      stale: 'Not verified',
      unverified: 'Not verified',
      'signed-out': 'Needs sign-in',
      error: 'Could not check',
    }[this.view().state];
  });
  protected readonly accountsLink = {
    commands: [
      '/onboarding',
      ...onboardingReadyTarget('settings', 'providers', 'claude-accounts')
        .subPath,
    ],
    queryParams: onboardingReadyTarget(
      'settings',
      'providers',
      'claude-accounts',
    ).queryParams,
  };
  protected readonly terminalCommand = computed(() => {
    const view = this.view();
    return view.path && view.source
      ? codexTerminalLoginCommand(
          { path: view.path, source: view.source },
          this.platform(),
        )
      : null;
  });
  protected readonly signedInText = computed(() => {
    const v = this.view(),
      name = this.name();
    if (v.state === 'checking' || v.state === 'slow') return 'Checking';
    if (v.authenticationCheckedOnOpen)
      return 'Sign-in not verified. ACP checks it when a session opens.';
    if (v.state === 'ready')
      return v.provider === 'claude-cli'
        ? 'Yes. Your Claude account is connected.'
        : `Yes. ${name} is signed in.`;
    if (v.state === 'missing') return `Install ${name} first.`;
    if (v.state === 'signed-out') return `No. Sign in to use ${name}.`;
    if (v.state === 'stale')
      return 'Your Codex sign-in has expired. Sign in again.';
    if (v.errorCause === 'home')
      return 'Ptah could not read the Codex home folder, so no sign-in was found. This is not the same as being signed out.';
    if (v.errorCause === 'unreadable' && v.provider === 'openai-codex')
      return 'Ptah could not read the Codex sign-in data.';
    if (v.failedFact === 'sign-in')
      return v.errorCause === 'timeout'
        ? `${name} did not answer the sign-in check in time. Your sign-in could not be read.`
        : `Ptah could not read your ${name} sign-in.`;
    return v.errorCause === 'timeout'
      ? `${name} did not answer in time. Your sign-in could not be read.`
      : `Ptah could not ask this computer about ${name}.`;
  });
  /** Re-check only this provider; ignored while a Re-check is running. */
  protected onRecheckProvider(): void {
    if (this.rechecking()) return;
    this.focusAfterRecheck = true;
    this.sawRechecking = false;
    if (this.uncertainStop()) {
      void this.refreshThenRecheck();
      return;
    }
    this.recheckProvider.emit();
  }

  private async refreshThenRecheck(): Promise<void> {
    await this.setup.refreshState(this.option().id);
    if (!this.destroyRef.destroyed) this.recheckProvider.emit();
  }

  /** The user pressed this card's Re-check and its outcome is not known yet. */
  private focusAfterRecheck = false;
  private sawRechecking = false;
  private actionOwnedFocus = false;
  private prevPhase: CliSetupGuidePhase | null = null;
  private prevCodexRunning = false;
  private prevChecking = false;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  protected onPanelFocusIn(event: FocusEvent): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const inAction =
      Boolean(target.closest('ptah-cli-setup-action')) &&
      !target.closest('button[aria-controls]');
    const inCodexCancel = Boolean(
      target.closest('button[aria-label="Cancel signing in to Codex"]'),
    );
    this.actionOwnedFocus = inAction || inCodexCancel;
  }

  protected onActionRefused(): void {
    if (!this.actionOwnedFocus) return;
    this.actionOwnedFocus = false;
    this.scheduleSettledFocus(false);
  }

  private readonly settleActionFocus = effect(() => {
    const checking = this.checking();
    const phase = this.phase();
    const codexRunning = this.codexRunning();
    if (checking) {
      this.prevChecking = true;
      return;
    }
    const settled =
      (this.prevPhase !== null && phase === null) ||
      (this.prevCodexRunning && !codexRunning && phase === null);
    const checkEndedWithPhase = this.prevChecking && phase !== null;
    this.prevChecking = false;
    this.prevPhase = phase;
    this.prevCodexRunning = codexRunning;
    if ((!settled && !checkEndedWithPhase) || !this.actionOwnedFocus) return;
    this.actionOwnedFocus = false;
    this.scheduleSettledFocus(phase !== null);
  });

  private scheduleSettledFocus(preferActionButton: boolean): void {
    afterNextRender(
      () => {
        const doc = this.host.nativeElement.ownerDocument;
        const active = doc.activeElement;
        if (active && active !== doc.body) return;
        if (preferActionButton && this.phase() !== null) {
          const actionButton =
            this.host.nativeElement.querySelector<HTMLButtonElement>(
              'ptah-cli-setup-action button:not([aria-controls])',
            );
          if (actionButton) {
            actionButton.focus();
            return;
          }
        }
        this.settledFocus.emit();
      },
      { injector: this.injector },
    );
  }

  /**
   * The error block, and the Re-check button inside it, leave the DOM once the
   * Re-check succeeds, which would drop keyboard focus onto <body>. Move it to
   * the card's heading instead. Nothing happens while the block is still shown.
   */
  private readonly restoreFocus = effect(() => {
    const busy = this.rechecking();
    const state = this.view().state;
    if (!this.focusAfterRecheck) return;
    if (busy) this.sawRechecking = true;
    if (state === 'error') {
      if (this.sawRechecking && !busy) this.focusAfterRecheck = false;
      return;
    }
    this.focusAfterRecheck = false;
    afterNextRender(
      () => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        const heading = this.host.nativeElement.querySelector<HTMLElement>(
          '[data-testid="connection-option-name"]',
        );
        // The heading lives in the shared option-heading component, so it is
        // made programmatically focusable here rather than in its template.
        heading?.setAttribute('tabindex', '-1');
        heading?.focus();
      },
      { injector: this.injector },
    );
  });
}
