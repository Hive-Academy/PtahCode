import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { isCostlyDecision } from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  type PtahBadgeTone,
} from '@ptah-extension/ui';
import { DecisionViewComponent } from '../decisions/decision-view.component';
import { AnswersOutboxComponent } from '../decisions/answers-outbox.component';
import { WaitingPanelComponent } from '../decisions/waiting-panel.component';
import { DepthSwitchComponent } from '../depth/depth-switch.component';
import {
  ProjectSearchComponent,
  type ProjectSearchSelection,
} from '../depth/project-search.component';
import { TermButtonComponent } from '../depth/term-button.component';
import { ViewDepthService } from '../depth/view-depth.service';
import {
  CreateGateComponent,
  type CreateGateBlocker,
} from '../sections/create-gate.component';
import { EntitiesComponent } from '../sections/entities.component';
import { FeaturesComponent } from '../sections/features.component';
import { JourneysComponent } from '../sections/journeys.component';
import { RisksComponent } from '../sections/risks.component';
import { RoadmapComponent } from '../sections/roadmap.component';
import { SettledFactsComponent } from '../sections/settled-facts.component';
import { SystemMapComponent } from '../sections/system-map.component';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import {
  DashboardHeaderComponent,
  type PageSectionKey,
} from './dashboard-header.component';
import {
  ASK_FIX_SENTENCE,
  CATCH_UP_SENTENCE,
  ProjectBannersComponent,
} from './project-banners.component';
import { waitingCount } from './waiting-count';

/** The agent is "stalled" when it runs and nothing changed for this long. */
export const STALL_AFTER_MS = 4 * 60 * 1000;

/** A tab last touched before this moment was not launched in this run of the app. */
const APP_RUN_STARTED_AT = Date.now();

interface NavItem {
  key: PageSectionKey;
  label: string;
}

/**
 * The project page: header, status, banners, the dashboard cards, the
 * sections and the decision view. It reads the state file through
 * `ProjectStateStore` and shows it through the local outbox overlay. It never
 * sends a message: every action puts text in the chat box (`focusComposer`
 * asks the host to move focus there).
 *
 * Agent activity comes from the page's own tab. One timer, re-armed by an
 * effect, decides "stalled"; it is cleared when the page closes.
 */
@Component({
  selector: 'ptah-project-page',
  standalone: true,
  imports: [
    AnswersOutboxComponent,
    CreateGateComponent,
    DashboardHeaderComponent,
    DecisionViewComponent,
    DepthSwitchComponent,
    EntitiesComponent,
    FeaturesComponent,
    JourneysComponent,
    ProjectBannersComponent,
    ProjectSearchComponent,
    PtahBadgeDirective,
    RisksComponent,
    RoadmapComponent,
    SettledFactsComponent,
    SystemMapComponent,
    TermButtonComponent,
    WaitingPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './project-page.component.html',
  styleUrls: ['../sections/section-tokens.css', './project-page.component.css'],
})
export class ProjectPageComponent {
  public readonly tabId = input.required<string>();
  public readonly workspaceRoot = input.required<string>();
  /** Something was put in the chat box: the host should show it and focus it. */
  public readonly focusComposer = output<void>();

  private readonly store = inject(ProjectStateStore);
  private readonly outbox = inject(ProjectOutboxService);
  private readonly tabs = inject(TabManagerService);
  private readonly composer = inject(ComposerRestoreService);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly depth = inject(ViewDepthService).depth;

  private readonly map = viewChild(SystemMapComponent);
  private readonly settled = viewChild(SettledFactsComponent);
  private readonly decisionRegion =
    viewChild<ElementRef<HTMLElement>>('decisionRegion');

  protected readonly rootKey = computed(() =>
    this.store.rootKeyOf(this.workspaceRoot()),
  );
  protected readonly entry = computed(() => this.store.entry(this.rootKey())());
  private readonly viewSignal = computed(() => {
    const key = this.rootKey();
    // Loading the stored record writes a signal, which a computed may not do.
    return untracked(() => this.outbox.viewFor(key));
  });
  protected readonly view = computed(() => this.viewSignal()());
  protected readonly state = computed(() => this.entry().state);

  private readonly tab = computed(
    () => this.tabs.findTabByIdAcrossWorkspaces(this.tabId())?.tab ?? null,
  );
  protected readonly running = computed(() => {
    const status = this.tab()?.status;
    return status === 'streaming' || status === 'resuming';
  });

  // ---- agent activity ---------------------------------------------------
  private readonly retryAt = signal(0);
  private readonly now = signal(Date.now());
  private stallTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly baseline = computed(() =>
    Math.max(
      this.tab()?.lastActivityAt ?? 0,
      this.entry().updatedAtMs ?? 0,
      this.retryAt(),
    ),
  );
  private readonly stalledNow = computed(
    () => this.running() && this.now() - this.baseline() >= STALL_AFTER_MS,
  );
  private readonly stalledDismissedAt = signal<number | null>(null);
  protected readonly stalled = computed(
    () =>
      this.stalledNow() && this.stalledDismissedAt() !== this.baseline(),
  );
  private readonly resumedLatched = signal(false);
  private readonly resumedDismissed = signal(false);
  protected readonly resumed = computed(
    () => this.resumedLatched() && !this.resumedDismissed(),
  );

  protected readonly readFailed = computed(() => this.entry().error !== null);
  protected readonly invalid = computed(() =>
    this.entry().phase === 'invalid'
      ? { newerVersion: this.entry().newerVersion }
      : null,
  );

  // ---- what the page shows ---------------------------------------------
  protected readonly decisionId = signal<string | null>(null);
  protected readonly waiting = computed(() => waitingCount(this.view()));
  protected readonly reading = computed(
    () => this.entry().phase === 'missing' && this.running(),
  );
  protected readonly loading = computed(
    () =>
      this.state() === null &&
      this.entry().phase === 'unknown' &&
      this.entry().error === null,
  );

  protected readonly status = computed((): { word: string; tone: PtahBadgeTone } => {
    if (this.entry().rejection !== null) {
      return { word: 'Page not updated', tone: 'err' };
    }
    if (this.stalled()) return { word: 'Stalled', tone: 'err' };
    if (this.resumed()) return { word: 'Resumed', tone: 'info' };
    const view = this.view();
    if (view) {
      const costly = view.decisions.some(
        (v) =>
          v.waiting &&
          v.standing !== 'deferred' &&
          isCostlyDecision(v.decision),
      );
      if (costly) return { word: 'Waiting: costly decision', tone: 'warn' };
      if (this.waiting() > 0 || view.state.status === 'waiting') {
        return { word: 'Waiting for you', tone: 'warn' };
      }
      if (view.state.status === 'ready') return { word: 'Ready', tone: 'ok' };
    }
    return { word: 'Working', tone: 'info' };
  });

  protected readonly updatedLabel = computed(() => {
    const at = this.entry().updatedAtMs;
    return at === null ? null : new Date(at).toLocaleTimeString();
  });

  protected readonly terms = computed(() => this.state()?.terms ?? []);

  /** Sections in page order, only those the file has data for. */
  protected readonly present = computed(() => {
    const view = this.view();
    const state = view?.state;
    return {
      map: (state?.parts.length ?? 0) > 0,
      plan: (state?.roadmap.length ?? 0) > 0,
      risks: (state?.risks?.length ?? 0) > 0,
      journeys: (state?.journeys?.length ?? 0) > 0,
      data: (state?.entities?.length ?? 0) > 0,
      features: (state?.features?.length ?? 0) > 0,
      words: this.terms().length > 0,
    };
  });

  /** Only the first two collapsible sections start open when the pane is narrow. */
  protected readonly startOpen = computed(() => {
    const present = this.present();
    const order = ['map', 'plan', 'risks', 'journeys', 'data', 'features'] as const;
    const shown = order.filter((key) => present[key]);
    return Object.fromEntries(
      order.map((key) => [key, shown.indexOf(key) < 2]),
    ) as Record<(typeof order)[number], boolean>;
  });

  protected readonly nav = computed((): NavItem[] => {
    const present = this.present();
    const items: NavItem[] = [
      { key: 'overview', label: 'Overview' },
      { key: 'decisions', label: 'Decisions' },
    ];
    if (present.map) items.push({ key: 'map', label: 'Map' });
    if (present.plan) items.push({ key: 'plan', label: 'Plan' });
    if (present.risks) items.push({ key: 'risks', label: 'Risks' });
    if (present.journeys) items.push({ key: 'journeys', label: 'Journeys' });
    if (present.data) items.push({ key: 'data', label: 'Data' });
    if (present.features) items.push({ key: 'features', label: 'Options' });
    if (present.words) items.push({ key: 'words', label: 'Words' });
    return items;
  });

  private opener: HTMLElement | null = null;
  private firstLoadSeen = false;
  private composedBefore: ReadonlySet<string> | null = null;

  public constructor() {
    // Receive pushes for this tab; the message handler drops the rest.
    effect((onCleanup) => {
      onCleanup(this.store.registerPageTab(this.tabId()));
    });

    // Pull on open and whenever the folder changes; watch this tab's chat box.
    effect(() => {
      const root = this.workspaceRoot();
      const tabId = this.tabId();
      untracked(() => {
        this.outbox.bindTab(this.store.rootKeyOf(root), tabId);
        void this.store.refresh(root);
      });
    });

    // Pull when the turn ends.
    let wasRunning = false;
    effect(() => {
      const running = this.running();
      if (wasRunning && !running) this.pull();
      wasRunning = running;
    });

    // Pull when the window gets focus again. One listener, released on close.
    const onFocus = (): void => this.pull();
    window.addEventListener('focus', onFocus);
    this.destroyRef.onDestroy(() => window.removeEventListener('focus', onFocus));

    // One stall timer: re-armed when running or the last change moves.
    effect(() => {
      const running = this.running();
      const base = this.baseline();
      untracked(() => {
        this.clearStallTimer();
        if (!running) return;
        const wait = base + STALL_AFTER_MS - Date.now();
        if (wait <= 0) {
          this.now.set(Date.now());
          return;
        }
        this.stallTimer = setTimeout(() => {
          this.stallTimer = undefined;
          this.now.set(Date.now());
        }, wait);
      });
    });
    this.destroyRef.onDestroy(() => this.clearStallTimer());

    // "Resumed": the first good load of a tab this run of the app did not launch.
    effect(() => {
      const state = this.state();
      if (!state || this.firstLoadSeen) return;
      this.firstLoadSeen = true;
      untracked(() => {
        const launched = (this.tab()?.lastActivityAt ?? 0) >= APP_RUN_STARTED_AT;
        if (!launched && state.status !== 'ready') this.resumedLatched.set(true);
      });
    });

    // An answer reached the chat box by any path (choose, save, put back, "Put in chat box"): ask the host to show it.
    effect(() => {
      const view = this.view();
      // Text that was already in the chat box when the page loaded is not news.
      if (!view) return;
      const entries = view.decisions
        .map((v) => v.entry)
        .concat(view.questions.map((q) => q.entry))
        .concat(view.parts.map((p) => p.removalEntry));
      // One key per answer in the chat box. A put back changes `composedAt`, so it is a new key.
      const keys = new Set<string>();
      for (const entry of entries) {
        if (entry?.phase === 'in-composer') {
          keys.add(`${entry.id}@${entry.composedAt ?? 0}`);
        }
      }
      untracked(() => {
        const before = this.composedBefore;
        this.composedBefore = keys;
        if (before !== null && [...keys].some((key) => !before.has(key))) {
          this.focusComposer.emit();
        }
      });
    });
  }

  // ---- banner actions ---------------------------------------------------
  protected retry(): void {
    this.retryAt.set(Date.now());
    this.now.set(Date.now());
    this.pull();
  }

  protected askFix(): void {
    this.fillComposer(ASK_FIX_SENTENCE);
  }

  protected catchUp(): void {
    this.resumedDismissed.set(true);
    this.fillComposer(CATCH_UP_SENTENCE);
  }

  protected stopWaiting(): void {
    this.stalledDismissedAt.set(this.baseline());
  }

  protected dismissResumed(): void {
    this.resumedDismissed.set(true);
  }

  /** The fixed sentence goes in the chat box. It is never sent from here. */
  private fillComposer(sentence: string): void {
    this.composer.restore(this.tabId(), [sentence]);
    this.focusComposer.emit();
  }

  /** The create gate or "Learn more" put text in the chat box. */
  protected composerFilled(): void {
    this.focusComposer.emit();
  }

  /** The create gate named the first step that blocks it: show a blocking decision. */
  protected gateBlocker(blocker: CreateGateBlocker): void {
    if (blocker.kind === 'decision') this.openDecision(blocker.decisionId);
  }

  // ---- navigation -------------------------------------------------------
  protected openDecision(id: string): void {
    const active = document.activeElement;
    this.opener = active instanceof HTMLElement ? active : null;
    this.decisionId.set(id);
    afterNextRender(
      () => {
        const region = this.decisionRegion()?.nativeElement;
        region?.scrollIntoView?.({ block: 'start' });
        region?.focus();
      },
      { injector: this.injector },
    );
  }

  protected closeDecision(): void {
    this.decisionId.set(null);
    const opener = this.opener;
    this.opener = null;
    afterNextRender(
      () => {
        if (opener?.isConnected) opener.focus();
        else this.section('decisions')?.focus();
      },
      { injector: this.injector },
    );
  }

  protected scrollTo(key: PageSectionKey): void {
    if (this.decisionId() !== null) {
      this.decisionId.set(null);
      afterNextRender(() => this.reveal(key), { injector: this.injector });
      return;
    }
    this.reveal(key);
  }

  protected showPart(id: string): void {
    this.reveal('map');
    this.map()?.showPart(id);
  }

  protected onSearch(selection: ProjectSearchSelection): void {
    switch (selection.kind) {
      case 'decision':
        this.openDecision(selection.id);
        return;
      case 'part':
        if (this.decisionId() !== null) {
          this.decisionId.set(null);
          afterNextRender(() => this.showPart(selection.id), {
            injector: this.injector,
          });
        } else {
          this.showPart(selection.id);
        }
        return;
      case 'question': {
        const answered =
          this.view()?.questions.find((q) => q.question.id === selection.id)
            ?.question.answer !== null;
        if (answered) {
          this.showSettled(`question-${selection.id}`);
        } else {
          this.scrollTo('decisions');
        }
        return;
      }
      case 'term':
        this.scrollTo('words');
        return;
    }
  }

  private showSettled(rowKey: string): void {
    if (this.decisionId() !== null) {
      this.decisionId.set(null);
      afterNextRender(() => this.settled()?.openSection(rowKey), {
        injector: this.injector,
      });
      return;
    }
    this.settled()?.openSection(rowKey);
  }

  private reveal(key: PageSectionKey): void {
    const section = this.section(key);
    section?.scrollIntoView?.({ block: 'start' });
    section?.focus({ preventScroll: true });
  }

  private section(key: PageSectionKey): HTMLElement | null {
    return this.host.nativeElement.querySelector<HTMLElement>(
      `[data-section="${key}"]`,
    );
  }

  private pull(): void {
    void this.store.refresh(this.workspaceRoot());
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== undefined) clearTimeout(this.stallTimer);
    this.stallTimer = undefined;
  }
}
