import {
  afterEveryRender,
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  effect,
  inject,
  Injector,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import {
  ArtifactStore,
  DisplayDockState,
  DisplayWindowSync,
  PanelResizeService,
  ResizeHandleComponent,
} from '@ptah-extension/chat';
import {
  AppStateManager,
  NOTIFICATION_FOCUS_ROUTER,
  VSCodeService,
} from '@ptah-extension/core';
import {
  sessionContextCue,
  SessionStatsSummaryComponent,
} from '@ptah-extension/chat-ui';
import { AgentMonitorStore } from '@ptah-extension/chat-streaming';
import type { CommandMicMode } from '../model/command-center.store';
import { CommandCenterVoiceService } from '../voice/command-center-voice.service';
import { CommandSceneComponent } from '../scene/command-scene.component';
import { CommandOverlayComponent } from './command-overlay.component';
import { CommandPendingInputComponent } from './command-pending-input.component';
import { CommandDockComponent } from './command-dock.component';
import { CommandCenterHeaderComponent } from './command-center-header.component';
import { CommandWorkListComponent } from './command-work-list.component';
import { CommandCenterPageController } from './command-center-page.controller';
import { CommandCenterStartComponent } from './command-center-start.component';
import type { CommandChildStats } from './command-node-detail.component';
import { CommandRailHeaderComponent } from './command-rail-header.component';
import {
  CommandNodeStatsComponent,
  type CommandNodeStatsVm,
} from './command-node-stats.component';
import {
  childStatsOf,
  childStatsRows,
  laneStatsRows,
  railHeaderMetrics,
  subagentStatsRows,
} from './command-rail-stats-rows';
import { RailSeenDisplays } from './rail-seen-displays';
import { CommandSessionStatsComponent } from './command-session-stats.component';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahSectionHeaderComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { ChartColumn } from 'lucide-angular';
import {
  type DockKeyAction,
  isBackgroundSpace,
  isMicOpen,
  resolveDockKeydown,
  VoiceCaptionStripComponent,
} from '@ptah-extension/live-voice';
import {
  CommandRailTabsComponent,
  railPanelId,
  railTabId,
  type CommandRailTab,
} from './command-rail-tabs.component';
import {
  CommandLivePanelComponent,
  type CommandRailBinding,
} from './command-live-panel.component';
import {
  railPanelTabindex,
  resolveRailBinding,
  resolveWindowDockTabId,
} from './command-rail-binding';
import {
  CommandRailDisplayComponent,
  railDisplayKeys,
} from './command-rail-display.component';
import {
  isUserDisplayOpen,
  type DisplayDockView,
} from './command-rail-display-cue';

@Component({
  selector: 'ptah-command-center-page',
  standalone: true,
  host: {
    class: 'flex h-full min-h-0 flex-col overflow-x-hidden overflow-y-auto',
    '(focusin)': 'activateDisplaySource()',
    '(pointerdown)': 'activateDisplaySource()',
    '(keydown)': 'onKeydown($event)',
    '(keyup)': 'onKeyup($event)',
    '(focusout)': 'onFocusOut($event)',
    '(window:blur)': 'abandonTalkHold()',
    '(document:visibilitychange)': 'onVisibilityChange()',
  },
  imports: [
    CommandSceneComponent,
    CommandOverlayComponent,
    CommandPendingInputComponent,
    CommandDockComponent,
    CommandCenterHeaderComponent,
    CommandWorkListComponent,
    CommandCenterStartComponent,
    CommandRailHeaderComponent,
    CommandNodeStatsComponent,
    CommandSessionStatsComponent,
    VoiceCaptionStripComponent,
    CommandRailTabsComponent,
    CommandLivePanelComponent,
    CommandRailDisplayComponent,
    SessionStatsSummaryComponent,
    ResizeHandleComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahAlertComponent,
    PtahSectionHeaderComponent,
    PtahStatePanelComponent,
  ],
  providers: [CommandCenterPageController, PanelResizeService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './command-center-page.component.html',
  styleUrl: './command-center-page.component.css',
})
export class CommandCenterPageComponent {
  public readonly panelResize = inject(PanelResizeService);
  private readonly displayFocusVersion = signal(0);

  public activateDisplaySource(): void {
    this.displayFocusVersion.update((value) => value + 1);
  }
  public readonly page = inject(CommandCenterPageController);
  private tabById(id: string | null) {
    this.page.tabs.backgroundTabsRevision();
    return id
      ? (this.page.tabs.findTabByIdAcrossWorkspaces(id)?.tab ?? null)
      : null;
  }
  protected readonly commandTab = computed(() =>
    this.tabById(this.page.store.markedTabId()),
  );
  protected readonly handsOnDisabled = computed(() => {
    const tab = this.commandTab();
    return (
      !tab ||
      this.page.shownSessionStatus() === 'starting' ||
      this.page.shownSessionStatus() === 'running' ||
      tab.status === 'resuming' ||
      tab.status === 'switching' ||
      this.page.tabs.isTabStreaming(tab.id)
    );
  });

  protected setHandsOn(enabled: boolean): void {
    const tab = this.commandTab();
    if (tab && !this.handsOnDisabled()) {
      this.page.tabs.setCommandCenterHandsOn(tab.id, enabled);
    }
  }

  public readonly currentStats = computed(
    () =>
      this.tabById(this.page.coordinator.currentTabId())?.sessionStats ?? null,
  );
  public readonly rootStats = computed(
    () => this.commandTab()?.sessionStats ?? null,
  );
  public readonly childStats = computed<Record<string, CommandChildStats>>(
    () => {
      const result: Record<string, CommandChildStats> = {};
      for (const node of this.page.projection().nodes) {
        if (!node.tabId || node.kind === 'root') continue;
        const snapshot = this.tabById(node.tabId)?.sessionStats ?? null;
        if (snapshot) result[node.id] = childStatsOf(snapshot);
      }
      return result;
    },
  );
  public readonly contextCue = computed(() => {
    const rootId = this.page.store.markedTabId();
    const root = this.tabById(rootId);
    return sessionContextCue(root?.liveModelStats ?? null);
  });
  public readonly contextWarning = computed(
    () => this.contextCue().known && (this.contextCue().percent ?? 0) >= 70,
  );
  /** Every node the orchestrator delegated (one walk shared by the header and the stage counts). */
  public readonly delegatedNodes = computed(() =>
    this.page.projection().nodes.filter((node) => node.kind !== 'root'),
  );
  public readonly stageCounts = computed(() => {
    let running = 0;
    let waiting = 0;
    for (const node of this.delegatedNodes()) {
      if (node.state === 'running') running++;
      if (node.state === 'awaiting input') waiting++;
    }
    return { running, waiting };
  });
  public readonly voiceChipReady = computed(
    () =>
      this.page.store.provider().transcription &&
      this.page.store.provider().synthesis,
  );
  public readonly voiceChipText = computed(() => {
    const { stt, tts } = this.page.store.provider();
    if (!stt || !tts) return 'Voice unavailable';
    return stt.providerId === tts.providerId
      ? `${stt.providerLabel} · ${stt.modelLabel} / ${tts.modelLabel}`
      : `${stt.providerLabel} STT · ${tts.providerLabel} TTS · ${stt.modelLabel} / ${tts.modelLabel}`;
  });
  public readonly voiceChipAriaLabel = computed(() => {
    const { stt, tts } = this.page.store.provider();
    if (!stt || !tts) return 'Voice unavailable. Open voice settings';
    return `Voice: speech-to-text ${stt.providerLabel} ${stt.modelLabel}, ${stt.status.toLowerCase()}; text-to-speech ${tts.providerLabel} ${tts.modelLabel}, ${tts.status.toLowerCase()}. Open voice settings`;
  });
  public readonly answerResult = signal<{
    id: string;
    accepted: boolean;
  } | null>(null);
  public readonly selectedNode = computed(() => {
    const nodes = this.page.projection().nodes;
    return (
      nodes.find((node) => node.id === this.page.store.selectedId()) ??
      nodes.find((node) => node.kind === 'root') ??
      null
    );
  });

  public readonly activeTab = signal<CommandRailTab>('live');
  protected readonly tabId = railTabId;
  protected readonly panelId = railPanelId;
  private readonly artifactStore = inject(ArtifactStore);
  /** Electron shell panes are already chrome cards; nested chrome would double the glass. */
  protected readonly isElectron = inject(VSCodeService).isElectron;
  /**
   * One display dock for the page (Electron only, like ChatView's own): the
   * Live embed's transcript feeds it and the rail's Display tab shows it.
   */
  protected readonly displayDock: DisplayDockState | null = this.isElectron
    ? new DisplayDockState()
    : null;
  private readonly displayWindow = this.isElectron
    ? inject(DisplayWindowSync)
    : null;

  private readonly monitor = inject(AgentMonitorStore);

  /**
   * What the rail is bound to (rail spec §3): the selected node's own view,
   * never a parent's transcript. Root and open child tabs stream their tab;
   * SDK subagents and CLI lanes their own monitor record, matched by the
   * node's stable keys; anything else is an explicit empty state.
   */
  /** Chat tabs open in the active workspace. */
  private readonly openTabIds = computed<ReadonlySet<string>>(
    () => new Set(this.page.tabs.tabs().map((tab) => tab.id)),
  );
  public readonly railBinding = computed<CommandRailBinding>(() =>
    resolveRailBinding(this.selectedNode(), {
      openTabIds: this.openTabIds(),
      rootTabId: this.page.store.markedTabId(),
      agents: this.monitor.agents(),
      subagents: this.monitor.subagents(),
    }),
  );

  /** The tab whose dock the Display tab lists and counts; null while a worker is bound. */
  public readonly railDockTabId = computed<string | null>(() => {
    const binding = this.railBinding();
    return binding.kind === 'tab' ? binding.tabId : null;
  });

  /**
   * The detached Display window's tab: the last bound tab while it is still
   * open, so selecting a worker never blanks a window showing the
   * orchestrator's displays; a closed tab falls back to the open root tab.
   */
  public readonly windowDockTabId = linkedSignal({
    source: () => ({
      dockTabId: this.railDockTabId(),
      openTabIds: this.openTabIds(),
      rootTabId: this.page.store.markedTabId(),
    }),
    computation: (next, previous?: { value: string | null }) =>
      resolveWindowDockTabId(next, previous?.value ?? null),
  });

  public readonly liveTab = computed(() => {
    const id = this.railDockTabId();
    return id
      ? (this.page.tabs.tabs().find((tab) => tab.id === id) ?? null)
      : null;
  });

  /** The Stats tab "This node" grid for the bound node (rail spec §4 Stats). */
  public readonly nodeStats = computed<CommandNodeStatsVm>(() => {
    const binding = this.railBinding();
    const node = this.selectedNode();
    switch (binding.kind) {
      case 'subagent':
        return { kind: 'subagent', rows: subagentStatsRows(binding.record) };
      case 'lane':
        return {
          kind: 'lane',
          rows: laneStatsRows(binding.agent, this.page.now()),
        };
      case 'tab':
        return {
          kind: 'child',
          rows: childStatsRows(this.childStats()[binding.nodeId] ?? null),
        };
      case 'none':
        if (binding.reason === 'no-session') return { kind: 'empty', rows: [] };
        if (node?.kind === 'child')
          return {
            kind: 'child',
            rows: childStatsRows(this.childStats()[node.id] ?? null),
          };
        return {
          kind: node?.agentKind === 'cli' ? 'lane' : 'subagent',
          rows: [],
        };
    }
  });

  /** The rail header's stat badges (dock/header spec §2.2) for the selected node. */
  public readonly headerMetrics = computed(() => railHeaderMetrics(this));

  /** Root and child tabs show the session summary; a child also gets its own grid above it. */
  public readonly showNodeStats = computed(() => {
    const binding = this.railBinding();
    return binding.kind !== 'tab' || this.selectedNode()?.kind === 'child';
  });

  /**
   * The Live embed stays content-visible under the Display tab: its
   * transcript is what feeds the dock that tab shows. The panel itself is
   * still hidden there.
   */
  public readonly liveContentVisible = computed(
    () => this.activeTab() === 'live' || this.activeTab() === 'display',
  );

  /** Per-tab seen display keys and unseen counts (rail spec §3 inv. 5). */
  private readonly seenDisplays = new RailSeenDisplays();
  public readonly railSeenKeys = computed<ReadonlySet<string>>(
    () =>
      this.seenDisplays.shown().get(this.railDockTabId() ?? '') ??
      new Set<string>(),
  );
  /** How many cards the bound tab's Display index lists (for the panel tab stop). */
  private readonly railDisplayKeyList = computed<readonly string[]>(() => {
    const tabId = this.railDockTabId();
    if (!tabId) return [];
    return railDisplayKeys(
      this.displayDock?.tab(tabId) ?? { surfaces: [], files: [] },
      this.artifactStore.records()[tabId] ?? [],
    );
  });
  /**
   * The Display tab's badge. With a dock: the bound tab's unseen displays.
   * Without one (VS Code): the bound tab's artifact count.
   */
  public readonly displayCount = computed(() => {
    const id = this.railDockTabId();
    if (!id) return 0;
    if (this.displayDock) return this.seenDisplays.unseen().get(id) ?? 0;
    return this.artifactStore.records()[id]?.length ?? 0;
  });
  public readonly displayCountUnit = this.displayDock ? 'new' : 'items';
  private lastDockView: DisplayDockView | null = null;
  private knownTabIds: ReadonlySet<string> = new Set();

  /** Icon of the Stats empty state; each rail tab's empty state is icon + `ptah-state-panel`. */
  protected readonly statsEmptyIcon = ChartColumn;

  /** Each panel's `tabindex` (rail spec §6), from `railPanelTabindex`. */
  public readonly panelTabindex = computed(() =>
    railPanelTabindex(
      this.railBinding(),
      this.delegatedNodes().length > 0,
      this.railDisplayKeyList().length > 0,
    ),
  );

  public readonly noneReason = computed(() => {
    const binding = this.railBinding();
    return binding.kind === 'none' ? binding.reason : null;
  });

  /** The Live scroller fills the region; an empty state scrolls like any panel. */
  public readonly liveScroll = computed(
    () => this.activeTab() === 'live' && this.railBinding().kind !== 'none',
  );

  public readonly hasNotice = computed(
    () => !!this.page.recordWriteFailure() || !!this.page.store.pendingInput(),
  );

  /** "Show orchestrator": bind the root, then put focus on the Live tab (rail spec §6). */
  public showOrchestrator(): void {
    const root =
      this.page.projection().nodes.find((node) => node.kind === 'root') ?? null;
    this.page.store.select(root?.id ?? null);
    this.activeTab.set('live');
    afterNextRender(
      () =>
        this.host.nativeElement
          .querySelector<HTMLElement>(`[id="${railTabId('live')}"]`)
          ?.focus(),
      { injector: this.injector },
    );
  }

  /** A session card asked for an agent: select the sphere whose id or tab carries that key. */
  public openLane(key: string): void {
    const node = this.page
      .projection()
      .nodes.find(
        (item) =>
          item.id === key || item.tabId === key || item.id.endsWith(`:${key}`),
      );
    if (node) this.page.store.select(node.id);
  }

  public dismissToast(): void {
    this.page.store.setToast(null);
  }

  public answerPendingInput(response: { id: string; answer: string }): void {
    const accepted =
      this.page.store.pendingInput()?.kind === 'approval'
        ? this.page.answerPermission(response.id, response.answer)
        : this.page.answerOrdinaryQuestion(response.id, response.answer);
    this.answerResult.set({ id: response.id, accepted });
  }

  /** Focuses the marked Command Center session in Chat so the user can review full tool inputs. */
  public openPendingInChat(): void {
    const tabId = this.page.store.markedTabId();
    const lookup = tabId
      ? this.page.tabs.findTabByIdAcrossWorkspaces?.(tabId)
      : null;
    const sessionId =
      lookup?.tab.claudeSessionId ??
      this.page.selectedSessionId() ??
      this.page.store.sessionId() ??
      '';
    const workspacePath = lookup
      ? (lookup.workspacePath ?? '')
      : (this.page.store.workspace() ?? '');
    if (this.focusRouter && (tabId || sessionId)) {
      void this.focusRouter
        .focus({
          workspacePath,
          ...(tabId ? { tabId } : {}),
          sessionId,
        })
        .then((result) => {
          if (!result.success) {
            this.page.store.setToast({
              message: 'Could not open this session in chat.',
              tone: 'error',
            });
          }
        })
        .catch(() => {
          this.page.store.setToast({
            message: 'Could not open this session in chat.',
            tone: 'error',
          });
        });
      return;
    }
    this.appState?.setCurrentView('chat');
    if (tabId) {
      void this.appState?.requestCanvasTab?.(
        tabId,
        lookup?.workspacePath ?? null,
        undefined,
        true,
      );
    }
  }
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  private readonly scene = viewChild<CommandSceneComponent>('scene');
  protected readonly overflow = computed(() => ({
    completed: this.scene()?.layout().overflowCompleted ?? 0,
    other: this.scene()?.layout().overflowOther ?? 0,
  }));
  private readonly dock = viewChild(CommandDockComponent);
  private readonly statsBand = viewChild<ElementRef<HTMLElement>>('statsBand');
  public readonly statsBandHeight = signal(72);
  private bandObserver: ResizeObserver | null = null;
  private observedBand: HTMLElement | null = null;
  private readonly appState = inject(AppStateManager, { optional: true });
  private readonly focusRouter = inject(NOTIFICATION_FOCUS_ROUTER, {
    optional: true,
  });
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private talkSource: 'key' | 'orb' | null = null;
  /** Rises with each accepted press, so the end of an older start cannot clear a newer hold. */
  private talkHold = 0;
  /** Key code that started a keyboard push-to-talk hold; its keyup sends. */
  private heldTalkKey: string | null = null;
  /** Delegated agents currently running (the Stop work confirm detail and the status line). */
  public readonly runningAgents = computed(() => this.stageCounts().running);
  public readonly hasDraft = computed(() => {
    const draft = this.page.store.draft();
    return draft.text.trim() !== '' || draft.pendingClips > 0;
  });
  /** The caption strip holds agent sentences while the mic is capturing (design §4). */
  public readonly micOpen = computed(() =>
    isMicOpen(this.page.store.micState(), this.page.store.micMode()),
  );
  /** A supported ordinary question is pending: the draft answers it instead of sending. */
  public readonly answersQuestion = computed(
    () =>
      this.page.shownInput()?.kind === 'question' &&
      !!this.page.ordinaryQuestion(),
  );
  public readonly plateHoverId = signal<string | null>(null);
  public readonly plateFocusId = signal<string | null>(null);
  public readonly compactLabelIds = computed(
    () =>
      this.scene()
        ?.layout()
        .nodes.filter((node) => node.compact && node.labelRect !== null)
        .map((node) => node.node.id) ?? [],
  );
  public readonly visibleLabelIds = computed(
    () =>
      this.scene()
        ?.layout()
        .nodes.filter((node) => node.labelRect !== null)
        .map((node) => node.node.id) ?? [],
  );
  private readonly overlay = viewChild(CommandOverlayComponent);
  private readonly workList = viewChild(CommandWorkListComponent);
  private readonly railScroll =
    viewChild<ElementRef<HTMLElement>>('railScroll');
  private readonly pendingCard = viewChild<string, ElementRef<HTMLElement>>(
    'pendingCard',
    { read: ElementRef },
  );
  private lastPendingKey: string | null = null;
  private measuredProjection: ReturnType<
    CommandCenterPageController['projection']
  > | null = null;
  private measuredAnchorId: string | null = null;

  /**
   * Done, Enter, Send, Send now and Retry send all finish the draft through the
   * voice loop's one completion path (it routes through `submitDraft` and
   * clears the draft only on an accepted send). Never aborts running work.
   */
  public async finishDraft(): Promise<void> {
    const result = await this.page.voice.finishDraft();
    if (result === 'failed') {
      if (this.page.store.toast()?.tone !== 'error')
        this.page.store.setToast({
          message: "Couldn't send your draft. It's still here.",
          tone: 'error',
        });
      this.dock()?.focusDraft();
    } else if (result === 'refused') {
      this.dock()?.focusDraft();
    }
  }

  public startMic(): void {
    void this.page.startVoice();
  }

  public cancelDraft(): void {
    this.talkSource = null;
    this.heldTalkKey = null;
    this.page.voice.cancelDraft();
  }

  public startTalk(source: 'key' | 'orb' = 'orb'): void {
    if (this.talkSource !== null) return;
    this.talkSource = source;
    const hold = ++this.talkHold;
    void this.page.voice.startPtt().then((started) => {
      // A start that failed leaves no hold: the next press must be able to start.
      // An older start must not clear a newer hold.
      if (started || this.talkHold !== hold) return;
      this.talkSource = null;
      this.heldTalkKey = null;
    });
  }

  public releaseTalk(source: 'key' | 'orb' = 'orb'): void {
    if (source !== this.talkSource) return;
    this.talkSource = null;
    this.heldTalkKey = null;
    void this.page.voice.releasePtt();
  }

  /** A mode change the loop accepted is remembered for the next session. */
  public async changeMicMode(mode: CommandMicMode): Promise<void> {
    if (await this.page.voice.setMicMode(mode))
      this.appState?.setCommandCenterMicMode(mode);
  }

  /** Confirmed Stop work: the only dock path to `chat:abort`. */
  public async stopWork(): Promise<void> {
    // A failed or retargeted abort keeps the coordinator's error toast.
    if (await this.page.stopWork())
      this.page.store.setToast({ message: 'Work stopped.', tone: 'info' });
  }

  /**
   * Confirmed Close session: stops the voice loop, detaches this session and
   * returns to the start page. `openStart` already does exactly that; it
   * deletes nothing and never touches a running child session.
   */
  public closeSession(): void {
    void this.page.coordinator.openStart();
  }

  /** "Go to the request": scroll to the pending card and focus its first control. */
  public goToRequest(): void {
    const card = this.pendingCard()?.nativeElement;
    if (!card) return;
    this.revealPendingCard('start');
    card
      .querySelector<HTMLElement>(
        'textarea, input, select, button:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      ?.focus();
  }

  /** Page-host keyboard map (design-spec §3); Stop work has no shortcut. */
  public onKeydown(event: KeyboardEvent): void {
    const ctx = {
      micMode: this.page.store.micMode(),
      micState: this.page.store.micState(),
      voiceOutputState: this.page.store.voiceOutputState(),
      hasDraft: this.hasDraft(),
      orbAction: this.dock()?.orb().action ?? null,
      host: this.host.nativeElement,
    };
    const action = resolveDockKeydown(event, ctx);
    if (!action) {
      // A held Space on the background must not scroll the page while talking.
      if (isBackgroundSpace(event, ctx)) event.preventDefault();
      return;
    }
    event.preventDefault();
    if (action === 'pttStart' && this.talkSource === null)
      this.heldTalkKey = event.code;
    this.runKeyAction(action);
  }

  /** Releases a keyboard push-to-talk hold on the keyup of the key that started it. */
  public onKeyup(event: KeyboardEvent): void {
    if (this.heldTalkKey === null || event.code !== this.heldTalkKey) return;
    event.preventDefault();
    this.releaseTalk('key');
  }

  /**
   * Losing the page cancels either source’s hold without sending.
   */
  public abandonTalkHold(): void {
    if (this.talkSource !== null) this.cancelDraft();
  }

  public onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget;
    if (next instanceof Node && this.host.nativeElement.contains(next)) return;
    this.abandonTalkHold();
  }

  public onVisibilityChange(): void {
    if (document.visibilityState === 'hidden') this.abandonTalkHold();
  }

  private runKeyAction(action: DockKeyAction): void {
    const voice = this.page.voice;
    switch (action) {
      case 'cancelDraft':
        return this.cancelDraft();
      case 'pttStart':
        return this.startTalk('key');
      case 'pttEnd':
        return this.releaseTalk('key');
      case 'togglePause':
        return voice.toggleOutputPause();
      case 'skip':
        return voice.interruptSpeech();
      case 'toggleMute':
        return voice.toggleOutputMute();
      case 'openTyping':
        return this.dock()?.openTyping();
      case 'requestStatus':
        void this.requestStatus();
        return;
      // Orb tap actions: the dock emits them exactly as a tap would.
      default:
        return this.dock()?.runOrbAction(action);
    }
  }

  public async requestStatus(): Promise<void> {
    try {
      if (
        this.page.store.workspace() !== this.page.tabs.activeWorkspacePath ||
        !this.page.store.markedTabId()
      ) {
        if (
          !(await this.page.open()) &&
          !this.page.coordinator.newCommandCenter()
        )
          return;
      }
      if (this.page.store.workspace() !== this.page.tabs.activeWorkspacePath)
        return;
      await this.page.coordinator.sendStatusTurn('Status');
    } catch {
      this.page.store.setSessionStatus('error');
      this.page.store.setToast({
        message: 'Could not open the Command Center session.',
        tone: 'error',
      });
    }
  }

  public constructor() {
    effect((onCleanup) => {
      const dock = this.dock();
      if (!dock) return;
      const releaseAttachmentsProvider =
        this.page.coordinator.setAttachmentsProvider({
          snapshot: () => dock.attachmentsSnapshot(),
          restoreAttachments: (files, images) =>
            dock.restoreAttachments(files, images),
        });
      onCleanup(() => releaseAttachmentsProvider?.());
    });
    // The saved endpoint and send-wait settings are followed by
    // CommandCenterVoiceService instead of here, since that service is
    // root-scoped and survives navigation away from this page while voice
    // mode stays active; this page is destroyed and re-created on every visit.
    const savedMode = this.appState?.commandCenterMicMode();
    if (
      !inject(CommandCenterVoiceService).active() &&
      savedMode &&
      savedMode !== this.page.store.micMode()
    )
      void this.page.voice.setMicMode(savedMode);
    effect((onCleanup) => {
      const toast = this.page.store.toast();
      if (!toast || toast.tone === 'error') return;
      const timeout = setTimeout(() => {
        if (this.page.store.toast() === toast) this.dismissToast();
      }, 5000);
      onCleanup(() => clearTimeout(timeout));
    });
    void this.page.open().catch(() => {
      this.page.store.setSessionStatus('error');
      this.page.store.setToast({
        message: 'Could not open the Command Center session.',
        tone: 'error',
      });
    });
    this.destroyRef.onDestroy(() => {
      this.bandObserver?.disconnect();
      this.overlay()?.closeCard();
      if (this.talkSource !== null || this.page.store.micState() === 'ptt-held')
        this.cancelDraft();
      else void this.page.voice.releasePtt();
    });
    afterEveryRender(() => {
      this.observeStatsBand();
      this.measureOverlay();
      this.scrollToNewPendingCard();
    });
    if (this.displayDock) {
      this.wireDisplayDock(this.displayDock);
      const unbind = this.displayWindow?.bindSource({
        tabId: this.windowDockTabId,
        dock: this.displayDock,
        focusVersion: this.displayFocusVersion,
      });
      if (unbind) this.destroyRef.onDestroy(unbind);
    }
  }

  /**
   * The rail's side of the shared dock: a user open in the Live transcript
   * shows the Display tab (only while a tab is bound), unseen displays are
   * counted per tab, and a closed chat tab's dock state is released. On
   * Electron the Display tab never opens the window by itself (D15): a card
   * or "Open Display window" does.
   */
  private wireDisplayDock(dock: DisplayDockState): void {
    effect(() => {
      const tabId = this.windowDockTabId();
      const next: DisplayDockView | null = tabId
        ? {
            tabId,
            state: dock.tab(tabId),
            fullscreenArtifactId: dock.fullscreenArtifact(tabId),
          }
        : null;
      const previous = this.lastDockView;
      this.lastDockView = next;
      if (
        previous &&
        next &&
        isUserDisplayOpen(previous, next) &&
        this.railDockTabId() !== null
      ) {
        untracked(() => this.activeTab.set('display'));
      }
    });
    // Runs with a null tab too, so a Display visit ended by selecting a worker is flushed.
    effect(() => {
      const tabId = this.railDockTabId();
      const keys = this.railDisplayKeyList();
      const viewing = this.activeTab() === 'display';
      untracked(() => this.seenDisplays.sync(tabId, keys, viewing));
    });
    effect(() => {
      const ids = new Set<string>(this.page.tabs.tabs().map((tab) => tab.id));
      const closed = [...this.knownTabIds].filter((id) => !ids.has(id));
      this.knownTabIds = ids;
      // tabs() lists only the active workspace; a tab open elsewhere keeps its state.
      untracked(() => {
        const gone = closed.filter(
          (id) => !this.page.tabs.findTabByIdAcrossWorkspaces(id),
        );
        gone.forEach((id) => dock.forgetTab(id));
        if (gone.length > 0) this.seenDisplays.forget(gone);
      });
    });
  }

  private observeStatsBand(): void {
    const band = this.statsBand()?.nativeElement ?? null;
    if (band === this.observedBand || typeof ResizeObserver === 'undefined')
      return;
    if (!this.bandObserver) {
      this.bandObserver = new ResizeObserver((entries) => {
        const entry = entries.find(
          (candidate) => candidate.target === this.observedBand,
        );
        if (!entry) return;
        const height =
          entry.borderBoxSize?.[0]?.blockSize ??
          (entry.target instanceof HTMLElement
            ? entry.target.getBoundingClientRect().height
            : 0);
        if (height > 0 && Number.isFinite(height))
          this.statsBandHeight.set(height);
      });
    }
    if (this.observedBand) this.bandObserver.unobserve(this.observedBand);
    this.observedBand = band;
    if (band) this.bandObserver.observe(band);
  }

  private scrollToNewPendingCard(): void {
    const key = this.page.store.pendingInput()?.id ?? null;
    if (key === this.lastPendingKey) return;
    this.lastPendingKey = key;
    if (key) this.revealPendingCard('nearest');
  }

  public jumpToPendingCard(): void {
    this.revealPendingCard('start');
  }

  /**
   * The pending card sits in `.rail-notices` at the top of `.rail-scroll`:
   * the region goes back to its top (Live scrolls too on a short rail), then
   * the card is scrolled into view inside its own bounded slot.
   */
  private revealPendingCard(block: ScrollLogicalPosition): void {
    const card = this.pendingCard()?.nativeElement;
    if (!card) return;
    const region = this.railScroll()?.nativeElement;
    if (region) region.scrollTop = 0;
    card.scrollIntoView?.({ block });
  }

  private measureOverlay(): void {
    const scene = this.scene();
    const overlay = this.overlay();
    if (!scene || !overlay) return;
    const projection = this.page.projection();
    if (projection !== this.measuredProjection) {
      this.measuredProjection = projection;
      scene.setOverlayLabels(overlay.getOverlayLabels());
    }
    const activeId = overlay.activeNodeId();
    if (activeId !== this.measuredAnchorId) {
      this.measuredAnchorId = activeId;
      scene.setCardAnchor(overlay.getCardAnchor(), activeId);
    }
  }

  /** The overlay's "show in list" moves to the Work tab first, then focuses the row once it renders. */
  public focusWorkRow(id: string): void {
    if (this.activeTab() !== 'work') {
      this.activeTab.set('work');
      afterNextRender(() => this.focusWorkRow(id), {
        injector: this.injector,
      });
      return;
    }
    const list = this.workList();
    const index =
      list?.projection().nodes.findIndex((node) => node.id === id) ?? -1;
    if (index < 0) return;
    list?.focusRow(index);
  }
}
