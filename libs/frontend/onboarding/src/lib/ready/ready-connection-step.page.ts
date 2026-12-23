import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';

import {
  CodexSignInService,
  VSCodeService,
  CliSetupService,
} from '@ptah-extension/core';
import { CliInstallStateStore } from '@ptah-extension/chat/settings-embed';
import { LucideAngularModule, RefreshCw } from 'lucide-angular';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { ConnectionChoiceComponent } from './connection-choice.component';
import {
  CONNECTION_OPTION_LIST,
  connectionOption,
  connectionRole,
  type ConnectionOption,
} from './connection-options';
import { ConnectionChoiceStore } from './connection-choice.store';
import { ProviderPanelComponent } from './provider-panel.component';
import type {
  ProviderKind,
  ProviderReadinessView,
} from './provider-readiness.derive';
import { ProviderReadinessStore } from './provider-readiness.store';
import { ReadyStepFrameComponent } from './ready-step-frame.component';
import type { ConnectionLiveState } from './setup-strip.component';
import { PtahButtonDirective } from '@ptah-extension/ui';

@Component({
  selector: 'ptah-ready-connection-step',
  standalone: true,
  imports: [
    LucideAngularModule,
    ConnectionChoiceComponent,
    ProviderPanelComponent,
    ReadyStepFrameComponent,
    PtahButtonDirective,
  ],
  providers: [ConnectionChoiceStore],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block', 'data-testid': 'ready-connection-step' },
  template: `
    <ptah-ready-step-frame
      step="connect"
      heading="Connect your AI"
      lead="Pick one main connection for chat and agents."
      [connectionName]="connectionName()"
      [connectionState]="liveState()"
      [canContinue]="chosenReady()"
      [reason]="reason()"
    >
      <button
        headingAction
        ptahButton
        variant="ghost"
        type="button"
        title="Check all"
        aria-label="Check all connections again"
        [attr.aria-disabled]="recheckBusy() || store.rechecking()"
        (click)="recheck()"
      >
        <lucide-angular [img]="refreshIcon" class="size-4" aria-hidden="true" />
      </button>
      <ptah-connection-choice>
        <ng-template #card let-option>
          @let panel = panelOf(option);
          <ptah-provider-panel
            [option]="panel.option"
            [view]="panel.view"
            [role]="panel.role"
            [primary]="panel.role === 'main' && !choice.changed()"
            [manual]="manual()[panel.option.id] === true"
            (toggleManual)="toggleManual(panel.option.id)"
            [platform]="platform"
            [signInCheck]="panel.signInCheck"
            [rechecking]="store.rechecking()"
            (recheck)="recheckProvider(panel.option.id, panel.option.name)"
            (recheckProvider)="
              recheckProvider(panel.option.id, panel.option.name)
            "
            (settledFocus)="onPanelSettledFocus(panel.option.id)"
          />
        </ng-template>
      </ptah-connection-choice>
    </ptah-ready-step-frame>
  `,
})
export class ReadyConnectionStepPage {
  protected readonly store = inject(ProviderReadinessStore);
  protected readonly choice = inject(ConnectionChoiceStore);
  private readonly announcer = inject(OnboardingAnnouncerService);
  private readonly signIn = inject(CodexSignInService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly setup = inject(CliSetupService);
  private readonly stops = inject(CliInstallStateStore);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly refreshIcon = RefreshCw;
  protected readonly platform = inject(VSCodeService).config().platform ?? '';
  protected readonly manual = signal<Partial<Record<ProviderKind, boolean>>>(
    {},
  );
  protected toggleManual(id: ProviderKind): void {
    this.manual.update((open) => ({ ...open, [id]: !open[id] }));
  }
  /** The name on the option's row, so the strip and the bar name it alike. */
  protected readonly connectionName = computed(() => {
    const { provider, name } = this.store.chosen();
    return provider ? connectionOption(provider).name : name;
  });
  protected readonly liveState = computed<ConnectionLiveState>(() => {
    const { provider, readiness, selection } = this.store.chosen();
    if (!provider || !readiness) {
      if (selection.kind === 'loading') return 'Checking';
      if (selection.kind === 'other') return 'Set in Providers';
      return 'Could not read';
    }
    const run = this.setup.installState(provider)();
    if (run?.status === 'running') {
      const stop = this.stops.stateOf(run.runId);
      if (stop === 'unconfirmed') return 'Check install';
      return stop === 'stopping' ? 'Stopping' : 'Installing';
    }
    const installedState =
      readiness.state === 'ready' ||
      readiness.state === 'signed-out' ||
      readiness.state === 'unverified';
    if (
      run?.errorCode === 'kill-failed' &&
      !installedState &&
      !this.stops.isKillFailedChecked(run.runId)
    ) {
      return 'Check install';
    }
    if (
      this.setup.signInWatch(provider)() === 'watching' ||
      (provider === 'openai-codex' &&
        ['starting', 'running', 'awaiting-user'].includes(
          this.signIn.state()?.status ?? '',
        ))
    )
      return 'Signing in';
    switch (readiness.state) {
      case 'ready':
        return 'Ready';
      case 'missing':
        return 'Needs install';
      case 'signed-out':
        return 'Needs sign-in';
      case 'error':
        return 'Could not check';
      case 'stale':
      case 'unverified':
        return 'Not verified';
      default:
        return 'Checking';
    }
  });
  protected readonly chosenReady = computed(() => {
    if (this.choice.changed()) return false;
    const state = this.liveState();
    return (
      state === 'Ready' ||
      (state === 'Not verified' &&
        this.store.chosen().readiness?.authenticationCheckedOnOpen === true)
    );
  });
  protected readonly reason = computed(() => {
    if (this.choice.changed()) return 'Confirm or cancel your choice.';
    const chosen = this.store.chosen();
    if (chosen.provider) return this.connectionName() + ' is not ready yet.';
    if (chosen.selection.kind === 'other') {
      return `You can manage ${chosen.name} in Providers.`;
    }
    return '';
  });
  private readonly options = inject(CONNECTION_OPTION_LIST);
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
  /** The detail card of one option, for the choice's card template. */
  protected panelOf(option: ConnectionOption) {
    const panel = this.panels().find((entry) => entry.option.id === option.id);
    if (!panel) throw new Error(`No panel for ${option.id}`);
    return panel;
  }
  private readonly signInChecks = new Map<
    ProviderKind,
    () => Promise<boolean>
  >();
  private readonly queuedRechecks = new Map<ProviderKind, string>();
  private readonly recheckBusy = signal(false);
  private focusWhenReady = false;
  private focusFromCodex = false;
  private previousSignInStatus: string | null = null;

  public constructor() {
    this.destroyRef.onDestroy(() => this.queuedRechecks.clear());
    effect(() => {
      if (
        !this.destroyRef.destroyed &&
        !this.recheckBusy() &&
        !this.store.rechecking() &&
        this.queuedRechecks.size > 0
      ) {
        untracked(() => void this.drainNextQueuedRecheck());
      }
    });
    effect(() => {
      const status = this.signIn.state()?.status ?? null;
      if (status === 'succeeded' && this.previousSignInStatus !== 'succeeded') {
        this.focusWhenReady = true;
        this.focusFromCodex = true;
        void this.store.recheckCodex();
      }
      this.previousSignInStatus = status;
    });
    effect(() => {
      if (this.focusWhenReady && this.chosenReady()) {
        const fromCodex = this.focusFromCodex;
        this.focusWhenReady = false;
        this.focusFromCodex = false;
        this.focusContinue(fromCodex);
      }
    });
    void this.store.refresh('mount');
  }

  protected async recheck(): Promise<void> {
    if (this.recheckBusy() || this.store.rechecking()) return;
    this.recheckBusy.set(true);
    this.focusWhenReady = !this.chosenReady();
    this.focusFromCodex = false;
    try {
      await Promise.all(
        this.panels().map((panel) => {
          const run = this.setup.installState(panel.option.id)();
          return run?.status === 'running' || run?.errorCode === 'kill-failed'
            ? this.setup.refreshState(panel.option.id)
            : Promise.resolve();
        }),
      );
      if (this.destroyRef.destroyed) return;
      await this.store.refresh('recheck');
      if (this.destroyRef.destroyed) return;
      for (const panel of this.panels()) {
        this.recordKillFailedIfMissing(panel.option.id, panel.view);
        this.announce(panel.option.name, panel.view);
      }
      if (this.focusWhenReady && this.chosenReady()) {
        this.focusWhenReady = false;
        this.focusContinue(false);
      } else this.focusWhenReady = false;
    } finally {
      this.recheckBusy.set(false);
    }
    if (!this.destroyRef.destroyed) {
      await this.drainNextQueuedRecheck();
    }
  }

  /** A card's own Re-check: re-reads that provider only, then reports it. */
  protected async recheckProvider(
    kind: ProviderKind,
    name: string,
  ): Promise<void> {
    if (this.recheckBusy() || this.store.rechecking()) {
      this.queuedRechecks.set(kind, name);
      return;
    }
    await this.runProviderRecheck(kind, name);
  }

  private async drainNextQueuedRecheck(): Promise<void> {
    if (
      this.destroyRef.destroyed ||
      this.recheckBusy() ||
      this.store.rechecking()
    ) {
      return;
    }
    const first = this.queuedRechecks.entries().next();
    if (first.done) return;
    const [kind, name] = first.value;
    this.queuedRechecks.delete(kind);
    await this.runProviderRecheck(kind, name);
  }

  private async runProviderRecheck(
    kind: ProviderKind,
    name: string,
  ): Promise<void> {
    this.recheckBusy.set(true);
    try {
      let next: [ProviderKind, string] | undefined = [kind, name];
      while (next) {
        const [currentKind, currentName] = next;
        await this.store.recheckProvider(currentKind);
        if (this.destroyRef.destroyed) return;
        const view = this.store.readiness(currentKind);
        this.recordKillFailedIfMissing(currentKind, view);
        this.announce(currentName, view);
        const first = this.queuedRechecks.entries().next();
        if (first.done) {
          next = undefined;
        } else {
          next = first.value;
          this.queuedRechecks.delete(next[0]);
        }
      }
    } finally {
      this.recheckBusy.set(false);
    }
  }

  private recordKillFailedIfMissing(
    kind: ProviderKind,
    view: ProviderReadinessView,
  ): void {
    const run = this.setup.installState(kind)();
    if (
      view.state === 'missing' &&
      run &&
      run.status !== 'running' &&
      run.errorCode === 'kill-failed'
    ) {
      this.stops.markKillFailedChecked(run.runId);
    }
  }

  protected onPanelSettledFocus(kind: ProviderKind): void {
    afterNextRender(
      () => {
        const doc = this.host.nativeElement.ownerDocument;
        const active = doc.activeElement;
        if (active && active !== doc.body) return;
        if (this.chosenReady() && this.store.chosen().provider === kind) {
          this.host.nativeElement
            .querySelector<HTMLButtonElement>('footer button[variant="primary"]')
            ?.focus();
          return;
        }
        this.host.nativeElement
          .querySelector<HTMLInputElement>(`#connect-radio-${kind}`)
          ?.focus();
      },
      { injector: this.injector },
    );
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

  private focusContinue(fromBackgroundCodex = false): void {
    afterNextRender(
      () => {
        const doc = this.host.nativeElement.ownerDocument;
        const active = doc.activeElement;
        if (
          fromBackgroundCodex &&
          active &&
          active !== doc.body &&
          !active.closest('[data-testid="ready-codex-panel"]')
        ) {
          return;
        }
        this.host.nativeElement
          .querySelector<HTMLButtonElement>('footer button[variant="primary"]')
          ?.focus();
      },
      {
        injector: this.injector,
      },
    );
  }
}
