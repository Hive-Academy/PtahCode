import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { NgTemplateOutlet } from '@angular/common';
import {
  CLAUDE_CODE_SETUP_DOCS_URL,
  CLAUDE_CODE_SIGN_IN_COMMAND,
  CODEX_SETUP_DOCS_URL,
  codexTerminalLoginCommand,
  onboardingReadyTarget,
} from '@ptah-extension/core';
import {
  CliSetupGuideComponent,
  CodexSignInBlockComponent,
} from '@ptah-extension/chat';
import {
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  Clock,
  Download,
  ExternalLink,
  Info,
  ListChecks,
  Loader,
  LogIn,
  LucideAngularModule,
  Package,
  PackageCheck,
  PackageX,
  RefreshCw,
  Tag,
  User,
  UserCheck,
  UserX,
  type LucideIconData,
} from 'lucide-angular';
import { CommandCopyRowComponent } from './command-copy-row.component';
import { ConnectionOptionHeadingComponent } from './connection-option-heading.component';
import type { ConnectionOption, ConnectionRole } from './connection-options';
import { InstallGuideModalComponent } from './install-guide-modal.component';
import type {
  ProviderReadinessView,
  ProviderReadinessState,
} from './provider-readiness.derive';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { isCliSetupPlatform } from '@ptah-extension/shared';

const CHIP: Record<
  ProviderReadinessState,
  { label: string; icon: LucideIconData; tone: string }
> = {
  checking: { label: 'Checking', icon: Loader, tone: 'text-state-run' },
  slow: { label: 'Taking longer', icon: Clock, tone: 'text-state-run' },
  ready: { label: 'Ready', icon: CircleCheck, tone: 'text-state-done' },
  unverified: { label: 'Not verified', icon: LogIn, tone: 'text-state-need' },
  missing: { label: 'Not installed', icon: Download, tone: 'text-state-need' },
  'signed-out': {
    label: 'Not signed in',
    icon: LogIn,
    tone: 'text-state-need',
  },
  stale: { label: 'Sign in again', icon: LogIn, tone: 'text-state-need' },
  error: {
    label: 'Could not check',
    icon: CircleAlert,
    tone: 'text-state-err',
  },
};

/** One at-a-glance fact on the compact card. */
export interface PanelFact {
  readonly id: 'installed' | 'version' | 'signed-in';
  readonly icon: LucideIconData;
  readonly label: string;
  /** True when the fact is good news; it is drawn in the "done" colour. */
  readonly ok: boolean;
}

let nextPanelId = 0;

/**
 * The compact card's facts. None while the check runs: the status chip
 * already says "Checking", and a guess here would be wrong.
 */
export function panelFacts(view: ProviderReadinessView): readonly PanelFact[] {
  if (view.state === 'checking' || view.state === 'slow') return [];
  const facts: PanelFact[] = [];
  if (view.state === 'missing') {
    facts.push({
      id: 'installed',
      icon: PackageX,
      label: 'Not installed',
      ok: false,
    });
    return facts;
  }
  // A failed binary check may still carry a path from an older read; that is
  // not evidence the provider is installed now.
  const installed =
    view.failedFact !== 'binary' &&
    (view.path !== null || view.source !== null);
  facts.push({
    id: 'installed',
    icon: installed ? PackageCheck : Package,
    label: installed
      ? view.source === 'bundled'
        ? 'Bundled'
        : 'Installed'
      : 'Install unknown',
    ok: installed,
  });
  if (view.version) {
    facts.push({ id: 'version', icon: Tag, label: view.version, ok: false });
  }
  if (view.authenticationCheckedOnOpen) {
    facts.push({
      id: 'signed-in',
      icon: User,
      label: 'Sign-in not verified',
      ok: false,
    });
  } else if (view.state === 'ready') {
    facts.push({
      id: 'signed-in',
      icon: UserCheck,
      label: 'Signed in',
      ok: true,
    });
  } else if (view.state === 'signed-out' || view.state === 'stale') {
    facts.push({
      id: 'signed-in',
      icon: UserX,
      label: 'Not signed in',
      ok: false,
    });
  } else {
    facts.push({
      id: 'signed-in',
      icon: User,
      label: 'Sign-in unknown',
      ok: false,
    });
  }
  return facts;
}

@Component({
  selector: 'ptah-provider-panel',
  standalone: true,
  imports: [
    RouterLink,
    NgTemplateOutlet,
    LucideAngularModule,
    CommandCopyRowComponent,
    CliSetupGuideComponent,
    CodexSignInBlockComponent,
    ConnectionOptionHeadingComponent,
    InstallGuideModalComponent,
    PtahButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <section
      [class]="surface()"
      [attr.data-testid]="option().panelTestId"
      [attr.data-state]="view().state"
      [attr.data-expanded]="expanded()"
      [attr.aria-busy]="view().state === 'checking' || view().state === 'slow'"
    >
      <header
        class="flex cursor-pointer flex-col gap-3"
        data-testid="ready-panel-header"
        (click)="toggle()"
      >
        <div class="flex items-start gap-[var(--ptah-gap-controls)]">
          <ptah-connection-option-heading
            [option]="option()"
            [connectionRole]="role()"
            [headingLevel]="2"
          />
          <button
            type="button"
            class="grid size-8 flex-none place-items-center rounded-lg text-base-content-muted hover:bg-base-300 hover:text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
            [attr.aria-expanded]="expanded()"
            [attr.aria-controls]="detailsId"
            [attr.aria-label]="'Details for ' + name()"
            data-testid="ready-panel-toggle"
          >
            <lucide-angular
              [img]="icons.chevron"
              class="size-4 transition-transform motion-reduce:transition-none"
              [class.rotate-180]="expanded()"
              aria-hidden="true"
            />
          </button>
        </div>
        <div
          class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)]"
          data-testid="ready-panel-status-row"
        >
          <span
            class="inline-flex items-center gap-1.5 rounded-full border border-base-300 px-2.5 py-0.5 text-xs font-medium"
            [class]="
              role() === 'information' && view().state !== 'ready'
                ? 'text-base-content-muted border-dashed'
                : chip().tone
            "
            data-glass-surface="tile"
            data-testid="ready-panel-status"
          >
            <lucide-angular
              [img]="
                role() === 'information' && view().state !== 'ready'
                  ? view().state === 'error'
                    ? icons.info
                    : icons.minus
                  : chip().icon
              "
              class="size-4"
              aria-hidden="true"
            />{{ chip().label }}
          </span>
          @if (installVisible()) {
            <button
              ptahButton
              [variant]="role() === 'information' ? 'ghost' : 'outline'"
              type="button"
              aria-haspopup="dialog"
              data-testid="ready-install-open"
              (click)="$event.stopPropagation(); installOpen.set(true)"
            >
              <lucide-angular
                [img]="icons.install"
                class="size-4"
                aria-hidden="true"
              />How to install
            </button>
          }
          @if (!expanded() && facts().length > 0) {
            <ul
              class="contents"
              [attr.aria-label]="'Summary of ' + name()"
              data-testid="ready-panel-facts"
            >
              @for (fact of facts(); track fact.id) {
                <li
                  class="inline-flex min-w-0 items-center gap-1 text-xs"
                  [class]="fact.ok ? 'text-state-done' : 'text-base-content-muted'"
                  [attr.data-fact]="fact.id"
                >
                  <lucide-angular
                    [img]="fact.icon"
                    class="size-4 flex-none"
                    aria-hidden="true"
                  /><span class="truncate" [class.font-mono]="fact.id === 'version'">{{
                    fact.label
                  }}</span>
                </li>
              }
            </ul>
          }
        </div>
      </header>
      @if (expanded()) {
      <div [id]="detailsId" data-testid="ready-panel-details">
      <dl
        class="mt-4 grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-sm max-[480px]:grid-cols-1 max-[480px]:gap-y-1"
      >
        <dt class="text-base-content-muted">Installed</dt>
        <dd class="min-w-0 [overflow-wrap:anywhere]">
          @if (view().state === 'checking' || view().state === 'slow') {
            <span
              class="skeleton inline-block h-3.5 w-40"
              aria-hidden="true"
            ></span
            ><span class="sr-only">Checking</span>
          } @else if (view().state === 'missing') {
            No <span class="font-mono">{{ commandName() }}</span> command was
            found.
          } @else if (view().path && view().source === 'bundled') {
            <span class="font-mono">Ptah bundled copy: {{ view().path }}</span
            ><br />Yes. Ptah's bundled copy is used.
          } @else if (view().path) {
            <span class="font-mono">{{ view().path }}</span>
          } @else if (view().source === 'installed') {
            Yes. <span class="font-mono">{{ commandName() }}</span> is on your
            PATH.
          } @else {
            Unknown
          }
        </dd>
        <dt class="text-base-content-muted">Version</dt>
        <dd>
          @if (view().state === 'checking' || view().state === 'slow') {
            <span
              class="skeleton inline-block h-3.5 w-16"
              aria-hidden="true"
            ></span>
          } @else {
            <span class="font-mono">{{
              view().version ?? 'Not available'
            }}</span>
          }
        </dd>
        <dt class="text-base-content-muted">Signed in</dt>
        <dd>{{ signedInText() }}</dd>
      </dl>
      @if (helpVisible()) {
        @if (role() === 'information') {
          <details class="mt-5 border-t border-base-300 pt-4">
            <summary class="cursor-pointer text-sm">
              Help with {{ name() }}
            </summary>
            <ng-container [ngTemplateOutlet]="help" />
          </details>
        } @else {
          <ng-container [ngTemplateOutlet]="help" />
        }
      }
      </div>
      }
      <ng-template #help>
        @if (view().state === 'missing') {
          <div
            class="mt-5 border-t border-base-300 pt-4"
            data-testid="ready-install-guide"
          >
            <h3 class="font-semibold">Install {{ name() }}</h3>
            <ptah-cli-setup-guide
              [platform]="setupPlatform()"
              class="mt-2 block"
              [providerId]="view().provider"
              phase="missing"
              (recheck)="recheck.emit()"
            />
          </div>
        } @else if (view().provider === 'claude-cli') {
          @switch (view().state) {
            @case ('signed-out') {
              <div
                class="mt-5 border-t border-base-300 pt-4"
                data-testid="ready-sign-in-block"
              >
                <h3 class="font-semibold">Sign in to Claude Code</h3>
                <ptah-cli-setup-guide
                  [platform]="setupPlatform()"
                  class="mt-2 block"
                  providerId="claude-cli"
                  phase="signed-out"
                  [signInCheck]="signInCheck()"
                  (recheck)="recheck.emit()"
                />
                <p class="mt-3 text-sm text-base-content-muted">
                  Prefer to do it yourself? Run this in a terminal and follow
                  the browser prompts. Then press Re-check.
                </p>
                <ptah-command-copy-row
                  class="mt-1"
                  [command]="signInCommand"
                  copyLabel="Copy sign-in command"
                />
                <p class="mt-4 text-sm text-base-content-muted">
                  Prefer a separate Claude account for Ptah?
                  <a
                    class="link"
                    [routerLink]="accountsLink.commands"
                    [queryParams]="accountsLink.queryParams"
                    data-testid="ready-named-account-link"
                    >Add a named account in Providers</a
                  >. The check above still reads your main Claude Code login.
                </p>
              </div>
            }
            @case ('error') {
              <div
                class="mt-5 border-t border-base-300 pt-4"
                data-testid="ready-error-block"
              >
                <h3 class="font-semibold">Ptah could not read Claude Code</h3>
                <p class="mt-1 text-sm text-base-content-muted">
                  @if (view().errorCause === 'timeout') {
                    The check timed out.
                  }
                  This is not the same as being signed out. Press Re-check. If
                  it keeps failing, run
                  <span class="font-mono">claude doctor</span>
                  in a terminal.
                </p>
                <ng-container [ngTemplateOutlet]="recheckButton" />
                <details class="mt-3 text-sm">
                  <summary class="cursor-pointer">
                    Install or sign in by hand
                  </summary>
                  <p class="mt-2 text-base-content-muted">
                    Install guide and sign-in steps are in the official docs.
                  </p>
                  <a
                    ptahButton
                    variant="ghost"
                    class="mt-1"
                    [href]="docsUrl"
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="ready-docs-link"
                  >
                    Open the official install guide
                    <lucide-angular
                      [img]="icons.externalLink"
                      class="size-4"
                      aria-hidden="true"
                    />
                  </a>
                </details>
              </div>
            }
          }
        } @else if (view().provider !== 'openai-codex') {
          @if (view().state === 'signed-out') {
            <div
              class="mt-5 border-t border-base-300 pt-4"
              data-testid="ready-sign-in-block"
            >
              <h3 class="font-semibold">Sign in to {{ name() }}</h3>
              <ptah-cli-setup-guide
                [platform]="setupPlatform()"
                class="mt-2 block"
                [providerId]="view().provider"
                phase="signed-out"
                [signInCheck]="signInCheck()"
                (recheck)="recheck.emit()"
              />
              <p class="mt-3 text-sm text-base-content-muted">
                Prefer to do it yourself? Run this once in a terminal and follow
                the prompts. Then press Re-check.
              </p>
              <ptah-command-copy-row
                class="mt-1"
                [command]="commandName()"
                [copyLabel]="'Copy ' + name() + ' sign-in command'"
              />
            </div>
          } @else if (view().state === 'error') {
            <div
              class="mt-5 border-t border-base-300 pt-4"
              data-testid="ready-error-block"
            >
              <h3 class="font-semibold">Ptah could not check {{ name() }}</h3>
              <p class="text-sm text-base-content-muted">
                This is not the same as being signed out. Press Re-check.
              </p>
              <ng-container [ngTemplateOutlet]="recheckButton" />
            </div>
          }
        } @else {
          @if (showCodexSignIn()) {
            <div
              class="mt-5 border-t border-base-300 pt-4"
              data-testid="ready-sign-in-block"
            >
              <h3 class="font-semibold">
                {{
                  view().state === 'stale'
                    ? 'Sign in to Codex again'
                    : 'Sign in to Codex'
                }}
              </h3>
              <ptah-codex-sign-in-block
                layout="panel"
                [connectionRole]="role() === 'main' ? 'chosen' : 'information'"
                [terminalCommand]="terminalCommand()"
                [bundledNote]="view().source === 'bundled'"
                [executablePath]="view().path"
              />
              <ptah-cli-setup-guide
                [platform]="setupPlatform()"
                class="mt-3 block"
                providerId="openai-codex"
                phase="signed-out"
                [signInCheck]="signInCheck()"
                (recheck)="recheck.emit()"
              />
            </div>
          } @else if (view().state === 'error') {
            <div
              class="mt-5 border-t border-base-300 pt-4"
              data-testid="ready-error-block"
            >
              <h3 class="font-semibold">
                {{
                  view().errorCause === 'home'
                    ? 'Ptah could not read the Codex home folder'
                    : 'Ptah could not check Codex'
                }}
              </h3>
              <p class="text-sm text-base-content-muted">
                This is not the same as being signed out. Press Re-check.
              </p>
              <ng-container [ngTemplateOutlet]="recheckButton" />
              <a
                class="link text-sm"
                [href]="codexDocsUrl"
                target="_blank"
                rel="noopener noreferrer"
                >Open the official Codex guide</a
              >
            </div>
          }
        }
      </ng-template>
      <ng-template #recheckButton>
        <div class="mt-3">
          <button
            ptahButton
            variant="outline"
            type="button"
            data-testid="ready-error-recheck"
            [attr.aria-label]="(rechecking() ? 'Checking ' : 'Re-check ') + name()"
            [attr.aria-disabled]="rechecking() ? 'true' : null"
            (click)="onRecheckProvider()"
          >
            <lucide-angular
              [img]="icons.refresh"
              class="size-4"
              aria-hidden="true"
            />{{ rechecking() ? 'Checking...' : 'Re-check' }}
          </button>
        </div>
      </ng-template>
      @if (installVisible()) {
        <ptah-install-guide-modal
          [option]="option()"
          [open]="installOpen()"
          (closed)="installOpen.set(false)"
          (recheck)="onInstallRecheck()"
        />
      }
    </section>
  `,
})
export class ProviderPanelComponent {
  readonly option = input.required<ConnectionOption>();
  readonly view = input.required<ProviderReadinessView>();
  readonly role = input.required<ConnectionRole>();
  readonly platform = input.required<string>();
  /**
   * The card sits inside another card (the main-connection radio card), which
   * draws the border, the background and the padding.
   */
  readonly embedded = input(false);
  protected readonly surface = computed(() =>
    this.embedded()
      ? ''
      : this.role() === 'main'
        ? 'rounded-[22px] border p-4 border-primary bg-base-200'
        : 'rounded-[22px] border p-4 border-base-300 bg-base-100',
  );
  /**
   * Re-reads this provider and resolves true once it is signed in; the CLI
   * setup guide polls it after "Sign in" opens a terminal.
   */
  readonly signInCheck = input<(() => Promise<boolean>) | undefined>(undefined);
  /**
   * Re-check was pressed inside the install dialog, or the setup guide
   * finished an install or saw the sign-in complete.
   */
  readonly recheck = output<void>();
  /** A Re-check is running; the card's own Re-check button shows it is busy. */
  readonly rechecking = input(false);
  /** The card's own Re-check (in its "could not check" block) was pressed. */
  readonly recheckProvider = output<void>();
  protected readonly icons = {
    refresh: RefreshCw,
    externalLink: ExternalLink,
    info: Info,
    minus: CircleMinus,
    install: ListChecks,
    chevron: ChevronDown,
  } as const;
  /** Id of the details region the toggle button controls. */
  protected readonly detailsId = `ready-panel-details-${++nextPanelId}`;
  /**
   * The user's own choice, with the automatic state it was made under. It
   * stops applying once that automatic state changes, so a main card the user
   * closed while it was ready opens again when it later needs a sign-in.
   */
  private readonly userChoice = signal<{
    readonly open: boolean;
    readonly auto: boolean;
  } | null>(null);
  /**
   * The card opens by itself only when its help asks the user to act: on the
   * main connection, or (before a main connection is chosen) on a provider
   * that is installed but cannot be used. A missing provider stays compact
   * there, because its header already offers "How to install".
   */
  private readonly opensByItself = computed(() => {
    if (!this.helpVisible()) return false;
    const role = this.role();
    if (role === 'main') return true;
    return role === 'neutral' && this.view().state !== 'missing';
  });
  /** The details below the header are shown. */
  protected readonly expanded = computed(() => {
    const auto = this.opensByItself();
    const choice = this.userChoice();
    return choice !== null && choice.auto === auto ? choice.open : auto;
  });
  /** Installed, version and sign-in at a glance, for the compact card. */
  protected readonly facts = computed(() => panelFacts(this.view()));
  protected toggle(): void {
    this.userChoice.set({
      open: !this.expanded(),
      auto: this.opensByItself(),
    });
  }
  protected readonly chip = computed(() => CHIP[this.view().state]);
  /** The host OS for the setup guide; undefined lets the guide read it itself. */
  protected readonly setupPlatform = computed(() => {
    const platform = this.platform();
    return isCliSetupPlatform(platform) ? platform : undefined;
  });
  protected readonly name = computed(() => this.option().name);
  protected readonly commandName = computed(() => this.option().commandName);
  /** The install dialog is open. */
  protected readonly installOpen = signal(false);
  /** The provider is not installed, so "How to install" is offered. */
  protected readonly installVisible = computed(
    () => this.view().state === 'missing' && this.view().source !== 'bundled',
  );
  protected readonly docsUrl = CLAUDE_CODE_SETUP_DOCS_URL;
  protected readonly signInCommand = CLAUDE_CODE_SIGN_IN_COMMAND;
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
  protected readonly codexDocsUrl = CODEX_SETUP_DOCS_URL;
  protected readonly terminalCommand = computed(() => {
    const view = this.view();
    return view.path && view.source
      ? codexTerminalLoginCommand(
          { path: view.path, source: view.source },
          this.platform(),
        )
      : null;
  });
  protected readonly showCodexSignIn = computed(
    () =>
      (this.view().state === 'signed-out' || this.view().state === 'stale') &&
      this.view().errorCause !== 'home' &&
      this.view().errorCause !== 'unreadable',
  );
  protected readonly helpVisible = computed(
    () =>
      this.installVisible() ||
      this.view().state === 'signed-out' ||
      this.view().state === 'stale' ||
      this.view().state === 'error',
  );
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
    this.recheckProvider.emit();
  }

  /** The user pressed this card's Re-check and its outcome is not known yet. */
  private focusAfterRecheck = false;
  private sawRechecking = false;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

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
  /** Close the dialog first, so focus returns to its opener, then re-read. */
  protected onInstallRecheck(): void {
    this.installOpen.set(false);
    this.recheck.emit();
  }
}
