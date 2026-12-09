import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  viewChild,
} from '@angular/core';
import { Router } from '@angular/router';
import {
  CodexSignInService,
  VSCodeService,
  onboardingReadyTarget,
} from '@ptah-extension/core';
import { LucideAngularModule, PlugZap, RefreshCw } from 'lucide-angular';
import { OnboardingFlagService } from '../first-run/onboarding-flag.service';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { ConnectionChoiceComponent } from './connection-choice.component';
import {
  CONNECTION_OPTION_LIST,
  connectionColumns,
  connectionRole,
} from './connection-options';
import { ConnectionChoiceStore } from './connection-choice.store';
import { ProviderPanelComponent } from './provider-panel.component';
import type {
  ProviderKind,
  ProviderReadinessView,
} from './provider-readiness.derive';
import { ProviderReadinessStore } from './provider-readiness.store';
import { ReadyStripComponent } from './ready-strip.component';
import { readyStripSettingsWord } from './ready-strip-state';
import { PtahButtonDirective } from '@ptah-extension/ui';

@Component({
  selector: 'ptah-ready-connection-step',
  standalone: true,
  imports: [
    LucideAngularModule,
    ConnectionChoiceComponent,
    ProviderPanelComponent,
    ReadyStripComponent,
    PtahButtonDirective,
  ],
  providers: [ConnectionChoiceStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', 'data-testid': 'ready-connection-step' },
  template: `
    <section aria-labelledby="ready-connection-title">
      <ptah-ready-strip
        class="mb-5"
        [current]="1"
        [connection]="store.chosen()"
        [settings]="settingsWord()"
      />
      <div class="flex items-center gap-[var(--ptah-gap-heading)]">
        <span
          class="grid size-11 flex-none place-items-center rounded-xl border border-base-300 bg-base-200 max-[480px]:size-[38px]"
          data-glass-surface="tile"
          aria-hidden="true"
        >
          <lucide-angular
            [img]="icons.plug"
            class="size-[1.35rem]"
            aria-hidden="true"
          />
        </span>
        <h1
          id="ready-connection-title"
          tabindex="-1"
          class="text-[1.7rem] font-semibold leading-tight tracking-tight outline-none max-[720px]:text-[1.35rem]"
        >
          Main connection
        </h1>
      </div>
      <p
        class="mt-2 max-w-[72ch] text-base-content-muted"
        data-testid="ready-connection-intro"
      >
        Ptah uses your main connection for chat and agents. Pick
        {{ optionNames() }}, and make sure it is installed and signed in. The
        others are optional, and you can change this later in Providers. If you
        skip this step, you can fix it later.
      </p>
      <ptah-connection-choice class="mt-5" />
      <div
        class="mt-5 items-stretch gap-[var(--ptah-gap-field)] grid grid-cols-1 lg:grid-cols-[repeat(var(--connection-cols),minmax(0,1fr))]"
        [style.--connection-cols]="columns()"
        data-testid="ready-provider-panels"
      >
        @for (panel of panels(); track panel.option.id) {
          <ptah-provider-panel
            [option]="panel.option"
            [view]="panel.view"
            [role]="panel.role"
            [platform]="platform"
            [signInCheck]="panel.signInCheck"
            [rechecking]="store.rechecking()"
            (recheck)="recheck()"
            (recheckProvider)="recheckProvider(panel.option.id, panel.option.name)"
          />
        }
      </div>
      @if (!chosenReady()) {
        <p class="mt-5 text-sm text-base-content-muted">
          You can continue without it. A warning stays on the next screens until
          {{
            store.chosen().provider ? store.chosen().name : 'a connection'
          }}
          is ready.
        </p>
      }
      <div class="mt-5 flex flex-wrap items-center justify-between gap-[var(--ptah-gap-heading)]">
        <div class="flex items-center gap-[var(--ptah-gap-controls)]">
          <button
            type="button"
            ptahButton
            [variant]="chosenReady() || choice.changed() ? 'ghost' : 'outline'"
            [attr.aria-disabled]="store.rechecking() ? 'true' : null"
            (click)="recheck()"
          >
            <lucide-angular
              [img]="icons.refresh"
              class="size-4"
              aria-hidden="true"
            />{{ store.rechecking() ? 'Checking...' : 'Re-check' }}
          </button>
          @if (mountReading()) {
            <span class="text-sm text-base-content-muted"
              >Checking your computer...</span
            >
          }
        </div>
        @if (chosenReady()) {
          <button
            #continueButton
            type="button"
            ptahButton
            [variant]="choice.changed() ? 'ghost' : 'primary'"
            (click)="continue()"
          >
            Continue
          </button>
        } @else {
          <button
            ptahButton
            variant="ghost"
            type="button"
            data-testid="ready-continue-anyway"
            (click)="continueAnyway()"
          >
            Continue anyway
          </button>
        }
      </div>
    </section>
  `,
})
export class ReadyConnectionStepPage {
  protected readonly store = inject(ProviderReadinessStore);
  protected readonly choice = inject(ConnectionChoiceStore);
  private readonly flags = inject(OnboardingFlagService);
  private readonly router = inject(Router);
  private readonly announcer = inject(OnboardingAnnouncerService);
  private readonly signIn = inject(CodexSignInService);
  private readonly injector = inject(Injector);
  private readonly continueButton =
    viewChild<ElementRef<HTMLButtonElement>>('continueButton');
  protected readonly icons = { plug: PlugZap, refresh: RefreshCw } as const;
  protected readonly platform = inject(VSCodeService).config().platform ?? '';
  protected readonly settingsWord = computed(() =>
    readyStripSettingsWord(this.flags.flag().ready, false),
  );
  protected readonly chosenReady = computed(() => {
    const readiness = this.store.chosen().readiness;
    // ACP checks sign-in at session open, including after onboarding.
    return readiness?.state === 'ready' || readiness?.authenticationCheckedOnOpen === true;
  });
  private readonly options = inject(CONNECTION_OPTION_LIST);
  /** One grid column per option, up to three. */
  protected readonly columns = computed(() =>
    connectionColumns(this.options().length),
  );
  /** "Claude Code or Codex", from the option list. */
  protected readonly optionNames = computed(() =>
    joinOr(this.options().map((option) => option.name)),
  );
  /** One detail card per option, in list order. */
  protected readonly panels = computed(() => {
    const main = this.store.chosen().provider;
    return this.options().map((option) => ({
      option,
      view: this.store.readiness(option.id),
      role: connectionRole(main, option.id),
      signInCheck: this.signInCheck(option.id),
    }));
  });
  private readonly signInChecks = new Map<ProviderKind, () => Promise<boolean>>();
  protected readonly mountReading = computed(() =>
    this.panels().some((panel) => panel.view.state === 'checking'),
  );
  private focusWhenReady = false;
  private previousSignInStatus: string | null = null;

  constructor() {
    effect(() => {
      const status = this.signIn.state()?.status ?? null;
      if (status === 'succeeded' && this.previousSignInStatus !== 'succeeded') {
        this.focusWhenReady = true;
        void this.store.recheckCodex();
      }
      this.previousSignInStatus = status;
    });
    effect(() => {
      if (this.focusWhenReady && this.chosenReady()) {
        this.focusWhenReady = false;
        this.focusContinue();
      }
    });
    void this.store.refresh('mount');
  }

  protected async recheck(): Promise<void> {
    if (this.store.rechecking()) return;
    this.focusWhenReady = !this.chosenReady();
    await this.store.refresh('recheck');
    for (const panel of this.panels())
      this.announce(panel.option.name, panel.view);
    if (this.focusWhenReady && this.chosenReady()) {
      this.focusWhenReady = false;
      this.focusContinue();
    } else this.focusWhenReady = false;
  }

  /** A card's own Re-check: re-reads that provider only, then reports it. */
  protected async recheckProvider(kind: ProviderKind, name: string): Promise<void> {
    if (this.store.rechecking()) return;
    await this.store.recheckProvider(kind);
    this.announce(name, this.store.readiness(kind));
  }

  /** The guide's sign-in watch check for one card: re-reads that provider only. */
  private signInCheck(kind: ProviderKind): () => Promise<boolean> {
    let check = this.signInChecks.get(kind);
    if (!check) {
      check = () => this.store.recheckProvider(kind, { silent: true });
      this.signInChecks.set(kind, check);
    }
    return check;
  }

  private announce(name: string, view: ProviderReadinessView): void {
    const message =
      view.state === 'ready'
        ? `${name} is ready.`
        : view.state === 'unverified'
          ? `${name} sign-in has not been verified.`
          : view.state === 'missing'
            ? `${name} is still not installed.`
            : view.state === 'signed-out' || view.state === 'stale'
              ? `${name} is still not signed in.`
              : `Ptah still could not check ${name}.`;
    this.announcer.announce(message);
  }

  private focusContinue(): void {
    afterNextRender(() => this.continueButton()?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  protected continue(): void {
    if (!this.chosenReady()) return;
    this.flags.markReady('connectionAt');
    this.toSettings();
  }

  protected continueAnyway(): void {
    this.flags.markReady('skippedAt');
    this.toSettings();
  }

  private toSettings(): void {
    void this.router.navigate([
      '/onboarding',
      ...onboardingReadyTarget('settings').subPath,
    ]);
  }
}

/** "A", "A or B", "A, B or C". */
function joinOr(names: readonly string[]): string {
  return names.length < 2
    ? (names[0] ?? '')
    : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
}
