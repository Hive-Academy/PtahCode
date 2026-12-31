import {
  Component,
  computed,
  input,
  output,
  provideZonelessChangeDetection,
  signal,
  type WritableSignal,
} from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ArtifactStore,
  ComposerAttachmentsService,
  DisplayDockState,
  PanelResizeService,
  ResizeHandleComponent,
  type ChatFile,
  type ComposerImage,
} from '@ptah-extension/chat';
import {
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { sessionContextCue } from '@ptah-extension/chat-ui';
import { CommandCenterVoiceService } from '../voice/command-center-voice.service';
import {
  AppStateManager,
  NOTIFICATION_FOCUS_ROUTER,
  SURFACE_ACTIVE,
  VSCodeService,
} from '@ptah-extension/core';
import type { ArtifactRecord, SessionStatsEntry } from '@ptah-extension/shared';
import {
  CommandCenterStore,
  type CommandWorkNode,
} from '../model/command-center.store';
import type { ProjectionResult } from '../model/work-projection';
import { CommandSceneComponent } from '../scene/command-scene.component';
import { CommandSceneRenderer } from '../scene/command-scene-renderer';
import { SpriteCache } from '../scene/sprite-cache';
import { CommandOverlayComponent } from './command-overlay.component';
import { CommandPendingInputComponent } from './command-pending-input.component';
import { CommandCenterStartComponent } from './command-center-start.component';
import { VoiceOutputControlsComponent } from '@ptah-extension/live-voice';
import { CommandDockComponent } from './command-dock.component';
import { CommandWorkListComponent } from './command-work-list.component';
import { CommandCenterPageComponent } from './command-center-page.component';
import { CommandCenterPageController } from './command-center-page.controller';
import { CommandSessionStatsComponent } from './command-session-stats.component';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import {
  LivePanelStubComponent,
  RAIL_STUB_OVERRIDE,
  RailDisplayStubComponent,
  agentMonitorStub,
  agentMonitorStubProvider,
  railStubProviders,
} from './command-rail.testing';

@Component({ selector: 'ptah-command-scene', standalone: true, template: '' })
class SceneStubComponent {
  public readonly setOverlayLabels = jest.fn();
  public readonly setCardAnchor = jest.fn();
  public readonly layout = signal({
    nodes: [],
    overflowCompleted: 0,
    overflowOther: 0,
    overflowChip: null,
  });
  public readonly projection = input.required<ProjectionResult>();
  public readonly plateHoverId = input<string | null>(null);
  public readonly focusedId = input<string | null>(null);
  public readonly pinnedId = input<string | null>(null);
  public readonly selectedId = input<string | null>(null);
  public readonly theme = input('dark');
  public readonly voiceState = input('idle');
  public readonly inputLevel = input(0);
  public readonly outputLevel = input(0);
  public readonly reservedBottom = input(62);
  public readonly reservedTop = input(72);
  public readonly selection = output<string>();
  public readonly hoveredNodeId = output<string | null>();
  public readonly canvasUnavailable = output<boolean>();
}

/** The work list lives behind the rail's Work tab; Live is the default tab. */
function openWorkTab(
  fixture: ComponentFixture<CommandCenterPageComponent>,
): void {
  fixture.componentInstance.activeTab.set('work');
  fixture.detectChanges();
}

describe('CommandCenterPageComponent', () => {
  const nodes: ProjectionResult['nodes'] = [
    {
      id: 'root:session',
      kind: 'root',
      parentId: null,
      label: 'Root',
      providerId: null,
      state: 'running',
    },
    {
      id: 'child:one',
      kind: 'child',
      parentId: 'root:session',
      label: 'Child',
      providerId: null,
      state: 'running',
    },
  ];
  const projection = signal<ProjectionResult>({ nodes, edges: [] });
  type LiveContext = NonNullable<Parameters<typeof sessionContextCue>[0]>;
  const otherWorkspaceTabIds = new Set<string>();
  const tabs = signal<
    {
      id: string;
      liveModelStats?: LiveContext | null;
      sessionStats?: SessionStatsEntry | null;
    }[]
  >([]);
  let backgroundTabs: ReturnType<typeof tabs> = [];
  const backgroundTabsRevision = signal(0);
  const stats: SessionStatsEntry = {
    sessionId: 'root',
    model: null,
    totalCost: 0.2,
    tokens: { input: 10, output: 2, cacheRead: 0, cacheCreation: 0 },
    tokenCount: 12,
    messageCount: 3,
    status: 'ok',
  };
  const verifiedContext = (percent: number): LiveContext => ({
    model: 'claude',
    contextKnown: true,
    contextCapacity: {
      tokens: 200_000,
      source: 'sdk-native',
      providerId: null,
      model: 'claude',
    },
    contextUsed: percent * 2_000,
    contextWindow: 200_000,
    contextPercent: percent,
  });
  const hoveredNodeId = signal<string | null>(null);
  const canvasUnavailable = signal(false);
  const now = signal(1_000);
  const recordWriteFailure = signal<{
    workspacePath: string;
    record: 'lastSession';
  } | null>(null);
  const store = new CommandCenterStore();
  const monitor = agentMonitorStub();
  const releaseAttachmentsProvider = jest.fn();
  const controller = {
    store,
    projection,
    hoveredNodeId,
    canvasUnavailable,
    now,
    recordWriteFailure,
    turnAbortable: signal(false),
    stopAvailable: signal(false),
    shownSessionStatus: computed(() => store.sessionStatus()),
    darkMode: signal(true),
    toggleTheme: jest.fn(),
    ordinaryQuestion: signal(null),
    ordinaryChoices: signal<readonly string[]>([]),
    coordinator: {
      newCommandCenter: jest.fn(),
      openStart: jest.fn(async (): Promise<string | null> => null),
      sendStatusTurn: jest.fn(),
      setAttachmentsProvider: jest.fn(() => releaseAttachmentsProvider),
      sessions: signal([]),
      listStatus: signal('ready'),
      showAll: signal(false),
      choosing: signal(false),
      currentTabId: signal<string | null>(null),
      currentSessionId: signal(null),
      recordedSessionId: signal(null),
      chooseSession: jest.fn(),
      chooseCurrentTab: jest.fn(),
      refreshSessions: jest.fn(),
    },
    tabs: {
      activeWorkspacePath: '/workspace',
      tabs,
      backgroundTabsRevision,
      isTabStreaming: () => false,
      findTabByIdAcrossWorkspaces: (id: string) => {
        const tab =
          tabs().find((candidate) => candidate.id === id) ??
          backgroundTabs.find((candidate) => candidate.id === id);
        return tab
          ? { tab, workspacePath: store.workspace() }
          : otherWorkspaceTabIds.has(id)
            ? { tab: { id }, workspacePath: '/other-workspace' }
            : null;
      },
    },
    open: jest.fn(async (): Promise<string | null> => 'root-tab'),
    answerOrdinaryQuestion: jest.fn(),
    answerPermission: jest.fn(),
    startVoice: jest.fn(),
    stopWork: jest.fn(async () => true),
    endVoice: jest.fn(async () => undefined),
    selectedSessionId: signal<string | null>(null),
    liveDurationMs: signal<number | null>(null),
    shownInput: signal<{ kind: 'question' | 'approval' } | null>(null),
    voice: {
      exit: jest.fn(),
      finishDraft: jest.fn(async (): Promise<string | null> => 'sent'),
      cancelDraft: jest.fn(),
      editDraft: jest.fn(),
      undoCancel: jest.fn(),
      retryClip: jest.fn(async () => undefined),
      removeClip: jest.fn(),
      startPtt: jest.fn(async () => true),
      releasePtt: jest.fn(async () => undefined),
      pauseListening: jest.fn(async () => undefined),
      setMicMode: jest.fn(async () => true),
      toggleOutputPause: jest.fn(),
      interruptSpeech: jest.fn(),
      toggleOutputMute: jest.fn(),
    },
    retrySpeech: jest.fn(),
    interruptSpeech: jest.fn(),
    openVoiceSettings: jest.fn(),
    sendCommand: jest.fn(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    monitor.agentList.set([]);
    monitor.subagentMap.set(new Map());
    store.setSession('root-tab', null, '/workspace');
    tabs.set([]);
    backgroundTabs = [];
    backgroundTabsRevision.set(0);
    otherWorkspaceTabIds.clear();
    controller.coordinator.currentTabId.set(null);
    projection.set({ nodes, edges: [] });
    controller.sendCommand.mockResolvedValue(true);
    hoveredNodeId.set(null);
    canvasUnavailable.set(false);
    now.set(1_000);
    store.setPendingInput(null);
    store.setVoiceError(null);
    store.setVoiceActive(false);
    store.setMicMode('tap');
    store.setMicState('idle');
    store.setSendError(null);
    store.setVoiceOutputState('silent');
    store.setToast(null);
    recordWriteFailure.set(null);
    store.setProjection('root:session', nodes, []);
    store.select(null);
    store.clearCaption();
    store.setProvider({
      transcription: false,
      synthesis: false,
      stt: null,
      tts: null,
    });
    TestBed.configureTestingModule({
      imports: [CommandCenterPageComponent],
      providers: [
        {
          provide: CommandCenterVoiceService,
          useValue: { active: store.voiceActive },
        },
        {
          provide: TabManagerService,
          useValue: { commandCenterRecordWriteFailure: recordWriteFailure },
        },
        ...railStubProviders(),
        agentMonitorStubProvider(monitor),
      ],
    });
    TestBed.overrideComponent(CommandCenterPageComponent, {
      remove: {
        imports: [CommandSceneComponent, ...RAIL_STUB_OVERRIDE.remove],
        providers: [CommandCenterPageController],
      },
      add: {
        imports: [SceneStubComponent, ...RAIL_STUB_OVERRIDE.add],
        providers: [
          { provide: CommandCenterPageController, useValue: controller },
          { provide: CommandCenterStore, useValue: store },
        ],
      },
    });
  });

  it('keeps the current mic mode on active re-entry', () => {
    TestBed.overrideProvider(AppStateManager, {
      useValue: {
        commandCenterMicMode: () => 'hands-free',
      },
    });
    store.setVoiceActive(true);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    expect(controller.voice.setMicMode).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('cancels an outstanding pointer talk hold when the page leaves', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    store.setMicState('ptt-held');
    fixture.destroy();
    expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(1);
  });

  it('releases the attachments provider registration when the page leaves', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    expect(controller.coordinator.setAttachmentsProvider).toHaveBeenCalledTimes(
      1,
    );
    const provider = (
      controller.coordinator.setAttachmentsProvider as jest.Mock
    ).mock.calls[0][0] as {
      snapshot: () => {
        attachments?: {
          files: readonly ChatFile[];
          images: readonly ComposerImage[];
        };
      };
      restoreAttachments: (
        files: readonly ChatFile[],
        images: readonly ComposerImage[],
      ) => void;
    };
    const dockDebug = fixture.debugElement.query(
      By.directive(CommandDockComponent),
    );
    const attachments = dockDebug.injector.get(ComposerAttachmentsService);
    const file: ChatFile = {
      path: '/repo/note.md',
      name: 'note.md',
      size: 8,
      type: 'text',
      isLarge: false,
      tokenEstimate: 2,
    };
    const image: ComposerImage = {
      id: 'img-page',
      data: 'abc',
      mediaType: 'image/png',
      dataUrl: 'data:image/png;base64,abc',
      name: 'page.png',
    };
    provider.restoreAttachments([file], [image]);
    expect(attachments.files()).toEqual([file]);
    expect(attachments.images()).toEqual([image]);
    expect(provider.snapshot().attachments).toEqual({
      files: [file],
      images: [image],
    });
    expect(releaseAttachmentsProvider).not.toHaveBeenCalled();
    fixture.destroy();
    expect(releaseAttachmentsProvider).toHaveBeenCalledTimes(1);
  });

  it('shows verified context from the marked root tab only', () => {
    tabs.set([
      { id: 'other-tab', liveModelStats: verifiedContext(91) },
      { id: 'root-tab', liveModelStats: verifiedContext(42) },
    ]);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'header [data-ptah-badge]:last-of-type',
    ) as HTMLElement;
    expect(chip.textContent).toContain('Context 42%');
    expect(chip.textContent).not.toContain('91%');
    expect(chip.classList.contains('text-state-need')).toBe(false);
    fixture.destroy();
  });

  it('scopes the rail width and resize handle to this page', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const resize = fixture.debugElement.query(
      By.directive(ResizeHandleComponent),
    );
    const service = fixture.debugElement.injector.get(PanelResizeService);
    expect(service).toBe(fixture.componentInstance.panelResize);
    expect(service).not.toBe(TestBed.inject(PanelResizeService));
    expect(resize).not.toBeNull();
    expect(resize.componentInstance.container()).toBe(
      fixture.nativeElement.querySelector('.deck'),
    );
    service.setCustomWidth(500, 1000);
    fixture.detectChanges();
    expect(
      (
        fixture.nativeElement.querySelector('.deck') as HTMLElement
      ).style.getPropertyValue('--rail-width'),
    ).toBe('500px');
    service.resetWidth();
    fixture.detectChanges();
    expect(
      (
        fixture.nativeElement.querySelector('.deck') as HTMLElement
      ).style.getPropertyValue('--rail-width'),
    ).toBe('');
    fixture.destroy();
  });

  it('uses the root snapshot for the stage strip and exact child tab for shared details', () => {
    tabs.set([
      { id: 'root-tab', sessionStats: stats },
      {
        id: 'child-tab',
        sessionStats: {
          ...stats,
          sessionId: 'child',
          messageCount: 7,
          tokenCount: 30,
        },
      },
      { id: 'unrelated', sessionStats: { ...stats, messageCount: 99 } },
    ]);
    projection.set({
      nodes: [
        nodes[0],
        { ...nodes[1], tabId: 'child-tab', task: '<b>Work</b>' },
      ],
      edges: [],
    });
    store.select('child:one');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const strip = fixture.debugElement.query(
      By.directive(CommandSessionStatsComponent),
    ).componentInstance as CommandSessionStatsComponent;
    expect(strip.snapshot()?.sessionId).toBe('root');
    const header = fixture.nativeElement.querySelector(
      'ptah-command-rail-header header[aria-label="Selected work"]',
    ) as HTMLElement;
    expect(header.textContent).toContain('Child session');
    expect(header.textContent).toContain('<b>Work</b>');
    expect(header.querySelector('b')).toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-command-node-detail'),
    ).toBeNull();
    fixture.componentInstance.activeTab.set('stats');
    fixture.detectChanges();
    const grid = fixture.nativeElement.querySelector(
      'ptah-command-node-stats',
    ) as HTMLElement;
    expect(grid.textContent).toContain('Messages');
    expect(grid.textContent).toContain('7');
    expect(grid.textContent).not.toContain('99');
    expect(fixture.componentInstance.nodeStats().rows).toContainEqual(
      expect.objectContaining({ label: 'Tokens', value: '30' }),
    );
    fixture.destroy();
  });

  it('keeps the provisional marker and omits unloaded zero child messages', () => {
    tabs.set([
      { id: 'root-tab', sessionStats: stats },
      {
        id: 'child-tab',
        sessionStats: {
          ...stats,
          sessionId: 'child',
          provisional: true,
          messageCount: 0,
          tokenCount: 12_345,
          totalCost: 0.012345678,
        },
      },
    ]);
    projection.set({
      nodes: [nodes[0], { ...nodes[1], tabId: 'child-tab' }],
      edges: [],
    });
    store.select('child:one');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    fixture.componentInstance.activeTab.set('stats');
    fixture.detectChanges();
    const grid = fixture.nativeElement.querySelector(
      'ptah-command-node-stats',
    ) as HTMLElement;
    expect(grid.textContent).toContain('~12.3k');
    expect(grid.textContent).toContain('~$0.01');
    expect(grid.textContent).not.toContain('Messages');
    fixture.destroy();
  });

  it('shows unknown context without a zero or warning', () => {
    tabs.set([
      {
        id: 'root-tab',
        liveModelStats: {
          ...verifiedContext(0),
          contextCapacity: undefined,
        },
      },
    ]);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'header [data-ptah-badge]:last-of-type',
    ) as HTMLElement;
    expect(chip.textContent).toContain('Context unknown');
    expect(chip.textContent).not.toContain('0%');
    expect(chip.textContent).not.toContain('Warning');
    fixture.destroy();
  });

  it('keeps the context chip and stage counts out of the start view', () => {
    tabs.set([{ id: 'root-tab', liveModelStats: verifiedContext(42) }]);
    store.setSession(null, null, '/workspace');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-command-center-start'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('header')?.textContent,
    ).not.toContain('Context');
    expect(fixture.nativeElement.querySelector('.stage')).toBeNull();
    fixture.destroy();
  });

  it('passes the controller clock to the start view', () => {
    store.setSession(null, null, '/workspace');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const start = fixture.debugElement.query(
      By.directive(CommandCenterStartComponent),
    ).componentInstance as CommandCenterStartComponent;
    expect(start.now()).toBe(1_000);
    now.set(31_000);
    fixture.detectChanges();
    expect(start.now()).toBe(31_000);
    fixture.destroy();
  });

  it('passes the current tab snapshot to the start row without borrowing another tab', () => {
    store.setSession(null, null, '/workspace');
    tabs.set([{ id: 'other-tab', sessionStats: stats }, { id: 'current-tab' }]);
    controller.coordinator.currentTabId.set('current-tab');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const start = fixture.debugElement.query(
      By.directive(CommandCenterStartComponent),
    ).componentInstance as CommandCenterStartComponent;
    expect(start.currentStats()).toBeNull();
    tabs.set([
      { id: 'other-tab', sessionStats: stats },
      {
        id: 'current-tab',
        sessionStats: { ...stats, sessionId: 'current', totalCost: 0.4 },
      },
    ]);
    fixture.detectChanges();
    expect(start.currentStats()?.sessionId).toBe('current');
    expect(start.currentStats()?.totalCost).toBe(0.4);
    controller.coordinator.currentTabId.set(null);
    fixture.detectChanges();
    expect(start.currentStats()).toBeNull();
    fixture.destroy();
  });

  it('renders and refreshes stats for a current tab in a background workspace', () => {
    store.setSession(null, null, '/workspace');
    controller.coordinator.currentTabId.set('background-tab');
    backgroundTabs = [{ id: 'background-tab', sessionStats: stats }];
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const start = fixture.debugElement.query(
      By.directive(CommandCenterStartComponent),
    ).componentInstance as CommandCenterStartComponent;
    expect(start.currentStats()?.messageCount).toBe(3);

    backgroundTabs = [
      { id: 'background-tab', sessionStats: { ...stats, messageCount: 8 } },
    ];
    backgroundTabsRevision.update((revision) => revision + 1);
    fixture.detectChanges();
    expect(start.currentStats()?.messageCount).toBe(8);
    fixture.destroy();
  });

  it('uses background root and child stats with the F2 context percentage', () => {
    backgroundTabs = [
      {
        id: 'root-tab',
        sessionStats: stats,
        liveModelStats: verifiedContext(65),
      },
      { id: 'child-tab', sessionStats: { ...stats, messageCount: 7 } },
    ];
    projection.set({
      nodes: [nodes[0], { ...nodes[1], tabId: 'child-tab' }],
      edges: [],
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.rootStats()?.sessionId).toBe('root');
    expect(fixture.componentInstance.childStats()['child:one']?.messages).toBe(
      7,
    );
    expect(fixture.componentInstance.contextCue().percent).toBe(65);
    expect(
      fixture.nativeElement.querySelector('header')?.textContent,
    ).toContain('Context 65%');
    fixture.destroy();
  });

  it('shows the Ptah voice controls only while Ptah speaks', () => {
    store.setVoiceOutputState('speaking');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    expect(
      fixture.debugElement.query(By.directive(VoiceOutputControlsComponent)),
    ).not.toBeNull();
    expect(
      host.querySelector('ptah-command-dock [data-output-mute]'),
    ).not.toBeNull();
    store.setVoiceOutputState('silent');
    fixture.detectChanges();
    expect(
      host.querySelector('ptah-command-dock [data-output-mute]'),
    ).toBeNull();
    fixture.destroy();
  });

  it('shows End voice only while a voice session is active and wires it to endVoice', () => {
    store.setVoiceActive(true);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const endVoice = host.querySelector(
      'ptah-command-dock [data-testid="dock-end-voice"]',
    ) as HTMLButtonElement;
    expect(endVoice).not.toBeNull();
    endVoice.click();
    expect(controller.endVoice).toHaveBeenCalledTimes(1);
    store.setVoiceActive(false);
    fixture.detectChanges();
    expect(
      host.querySelector('ptah-command-dock [data-testid="dock-end-voice"]'),
    ).toBeNull();
    fixture.destroy();
  });

  it('passes the controller clock to the overlay and work list', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    openWorkTab(fixture);
    const overlay = fixture.debugElement.query(
      By.directive(CommandOverlayComponent),
    ).componentInstance as CommandOverlayComponent;
    const list = fixture.debugElement.query(
      By.directive(CommandWorkListComponent),
    ).componentInstance as CommandWorkListComponent;
    expect(overlay.now()).toBe(1_000);
    expect(list.now()).toBe(1_000);
    now.set(31_000);
    fixture.detectChanges();
    expect(overlay.now()).toBe(31_000);
    expect(list.now()).toBe(31_000);
    fixture.destroy();
  });

  it('passes scene overflow counts to the work list and clears them without a scene', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    openWorkTab(fixture);
    const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
      .componentInstance as SceneStubComponent;
    const list = fixture.debugElement.query(
      By.directive(CommandWorkListComponent),
    ).componentInstance as CommandWorkListComponent;
    expect(list.overflowCompleted()).toBe(0);
    expect(list.overflowOther()).toBe(0);
    scene.layout.set({
      nodes: [],
      overflowCompleted: 3,
      overflowOther: 2,
      overflowChip: null,
    });
    fixture.detectChanges();
    expect(list.overflowCompleted()).toBe(3);
    expect(list.overflowOther()).toBe(2);
    scene.canvasUnavailable.emit(true);
    fixture.detectChanges();
    expect(list.overflowCompleted()).toBe(0);
    expect(list.overflowOther()).toBe(0);
    fixture.destroy();
  });

  it.each([69, 70])('warns at 70 percent, checking %i percent', (percent) => {
    tabs.set([{ id: 'root-tab', liveModelStats: verifiedContext(percent) }]);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'header [data-ptah-badge]:last-of-type',
    ) as HTMLElement;
    expect(chip.textContent).toContain(`Context ${percent}%`);
    expect(chip.textContent?.includes('Warning')).toBe(percent === 70);
    expect(chip.getAttribute('data-tone')).toBe(
      percent === 70 ? 'warn' : 'neutral',
    );
    fixture.destroy();
  });

  it('counts running and awaiting-input nodes, not starting ones, in the scene caption', () => {
    projection.set({
      nodes: [
        nodes[0],
        { ...nodes[1], state: 'starting' },
        { ...nodes[1], id: 'child:two', state: 'awaiting input' },
        { ...nodes[1], id: 'child:three', state: 'running' },
      ],
      edges: [],
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const caption = fixture.nativeElement.querySelector(
      '.stage .stats-band .stage-caption p:nth-child(2)',
    ) as HTMLElement;
    expect(caption.textContent).toContain('4 nodes');
    expect(caption.textContent).toContain('1 running');
    expect(caption.textContent).toContain('1 waiting');
    projection.set({ nodes: [{ ...nodes[0], state: 'completed' }], edges: [] });
    fixture.detectChanges();
    expect(caption.textContent).toContain('1 nodes');
    expect(caption.textContent).not.toContain('running');
    expect(caption.textContent).not.toContain('waiting');
    fixture.destroy();
  });

  it('routes every dock send through the shared finish path and focuses the draft after a failed send', async () => {
    controller.voice.finishDraft.mockResolvedValueOnce('failed');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const dock = fixture.debugElement.query(By.directive(CommandDockComponent))
      .componentInstance as CommandDockComponent;
    dock.submitDraft.emit();
    await fixture.whenStable();
    expect(controller.voice.finishDraft).toHaveBeenCalledTimes(1);
    expect(store.toast()).toEqual({
      message: "Couldn't send your draft. It's still here.",
      tone: 'error',
    });
    // focusDraft opens the collapsed typing field, then focuses it after the next render.
    fixture.detectChanges();
    await fixture.whenStable();
    expect(dock.typing()).toBe(true);
    expect(document.activeElement).toBe(
      fixture.nativeElement.querySelector('ptah-voice-draft-composer textarea'),
    );
    dock.finish.emit();
    dock.retrySend.emit();
    await fixture.whenStable();
    expect(controller.voice.finishDraft).toHaveBeenCalledTimes(3);
    expect(controller.sendCommand).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('wires each Microphone and Ptah voice intent without ever stopping work', async () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const dock = fixture.debugElement.query(By.directive(CommandDockComponent))
      .componentInstance as CommandDockComponent;
    const clip = { generation: 0, seq: 1 };
    dock.start.emit();
    dock.cancelDraft.emit();
    dock.pttStart.emit();
    dock.pttEnd.emit();
    dock.pttCancel.emit();
    dock.pauseListening.emit();
    dock.modeChange.emit('hands-free');
    dock.togglePause.emit();
    dock.skip.emit();
    dock.toggleMute.emit();
    dock.endVoice.emit();
    dock.draftEdit.emit('Edited');
    dock.retryClip.emit(clip);
    dock.removeClip.emit(clip);
    await fixture.whenStable();
    expect(controller.startVoice).toHaveBeenCalledTimes(1);
    expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(2);
    expect(controller.voice.startPtt).toHaveBeenCalledTimes(1);
    expect(controller.voice.releasePtt).toHaveBeenCalledTimes(1);
    expect(controller.voice.pauseListening).toHaveBeenCalledTimes(1);
    expect(controller.voice.setMicMode).toHaveBeenCalledWith('hands-free');
    expect(controller.voice.toggleOutputPause).toHaveBeenCalledTimes(1);
    expect(controller.voice.interruptSpeech).toHaveBeenCalledTimes(1);
    expect(controller.voice.toggleOutputMute).toHaveBeenCalledTimes(1);
    expect(controller.endVoice).toHaveBeenCalledTimes(1);
    expect(controller.voice.editDraft).toHaveBeenCalledWith('Edited');
    expect(controller.voice.retryClip).toHaveBeenCalledWith(clip);
    expect(controller.voice.removeClip).toHaveBeenCalledWith(clip);
    expect(controller.stopWork).not.toHaveBeenCalled();
    dock.stopWork.emit();
    await fixture.whenStable();
    expect(controller.stopWork).toHaveBeenCalledTimes(1);
    expect(store.toast()).toEqual({ message: 'Work stopped.', tone: 'info' });
    fixture.destroy();
  });

  it('keeps the failure toast when Stop work did not abort (CodeRabbit 4813752557)', async () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const dock = fixture.debugElement.query(By.directive(CommandDockComponent))
      .componentInstance as CommandDockComponent;
    store.setToast({ message: 'Could not stop the session.', tone: 'error' });
    controller.stopWork.mockResolvedValueOnce(false);
    dock.stopWork.emit();
    await fixture.whenStable();
    expect(controller.stopWork).toHaveBeenCalledTimes(1);
    expect(store.toast()).toEqual({
      message: 'Could not stop the session.',
      tone: 'error',
    });
    fixture.destroy();
  });

  it('handles the page keyboard map on the host and has no Stop work shortcut', async () => {
    // Voice is set up, so the orb (and Ctrl/Cmd+Shift+Space) starts talking.
    store.setProvider({
      transcription: true,
      synthesis: true,
      stt: null,
      tts: null,
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const press = (
      type: 'keydown' | 'keyup',
      init: KeyboardEventInit,
      target: Element = host,
    ) => {
      const event = new KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      return event;
    };
    const textarea = host.querySelector(
      'ptah-voice-draft-composer textarea',
    ) as HTMLElement;
    press(
      'keydown',
      { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true },
      textarea,
    );
    expect(controller.startVoice).toHaveBeenCalledTimes(1);
    press(
      'keydown',
      { key: 'M', code: 'KeyM', ctrlKey: true, shiftKey: true },
      textarea,
    );
    expect(controller.voice.toggleOutputMute).toHaveBeenCalledTimes(1);
    store.setMicState('narrating');
    // Spec §5: while listening, Esc from the typing field still reaches the page and cancels.
    fixture.detectChanges();
    press('keydown', { key: 'Escape', code: 'Escape' }, textarea);
    expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(1);
    store.setMicState('idle');
    fixture.detectChanges();
    store.setMicMode('ptt');
    press('keydown', { key: ' ', code: 'Space' }, textarea);
    expect(controller.voice.startPtt).not.toHaveBeenCalled();
    const down = press('keydown', { key: ' ', code: 'Space' });
    expect(down.defaultPrevented).toBe(true);
    expect(controller.voice.startPtt).toHaveBeenCalledTimes(1);
    press('keyup', { key: 'Enter', code: 'Enter' });
    expect(controller.voice.releasePtt).not.toHaveBeenCalled();
    press('keyup', { key: ' ', code: 'Space' });
    expect(controller.voice.releasePtt).toHaveBeenCalledTimes(1);
    for (const code of ['KeyX', 'Backspace', 'Delete', 'KeyQ', 'Period'])
      press('keydown', { key: code, code, ctrlKey: true, shiftKey: true });
    expect(controller.stopWork).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('Ctrl/Cmd+Shift+Space runs the orb tap action of the shown state (DH-02)', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const shortcut = () =>
      host.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: ' ',
          code: 'Space',
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    store.setSendError('failed');
    fixture.detectChanges();
    shortcut();
    expect(controller.voice.finishDraft).toHaveBeenCalledTimes(1);
    expect(controller.startVoice).not.toHaveBeenCalled();
    store.setSendError(null);
    store.setProvider({
      transcription: false,
      synthesis: true,
      stt: null,
      tts: null,
    });
    fixture.detectChanges();
    shortcut();
    expect(controller.openVoiceSettings).toHaveBeenCalledTimes(1);
    expect(controller.startVoice).not.toHaveBeenCalled();
    fixture.destroy();
  });

  it('starts and releases two consecutive keyboard holds', () => {
    store.setMicMode('ptt');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    for (const count of [1, 2]) {
      for (const type of ['keydown', 'keyup']) {
        host.dispatchEvent(
          new KeyboardEvent(type, {
            key: ' ',
            code: 'Space',
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      expect(controller.voice.startPtt).toHaveBeenCalledTimes(count);
      expect(controller.voice.releasePtt).toHaveBeenCalledTimes(count);
    }
    fixture.destroy();
  });

  it('accepts the next orb hold after a start that failed', async () => {
    store.setMicMode('ptt');
    controller.voice.startPtt.mockResolvedValueOnce(false);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const dock = fixture.debugElement.query(By.directive(CommandDockComponent))
      .componentInstance as CommandDockComponent;
    dock.pttStart.emit();
    await Promise.resolve();
    await Promise.resolve();
    // The orb cleared its hold without an end event: the page must not keep it.
    dock.pttStart.emit();
    expect(controller.voice.startPtt).toHaveBeenCalledTimes(2);
    fixture.destroy();
  });

  it('keeps the orb hold when an overlapping keyboard shortcut is released', () => {
    store.setMicMode('ptt');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const dock = fixture.debugElement.query(By.directive(CommandDockComponent))
      .componentInstance as CommandDockComponent;
    const host = fixture.nativeElement as HTMLElement;
    dock.pttStart.emit();
    for (const type of ['keydown', 'keyup']) {
      host.dispatchEvent(
        new KeyboardEvent(type, {
          key: ' ',
          code: 'Space',
          bubbles: true,
          cancelable: true,
        }),
      );
    }
    expect(controller.voice.startPtt).toHaveBeenCalledTimes(1);
    expect(controller.voice.releasePtt).not.toHaveBeenCalled();
    dock.pttEnd.emit();
    expect(controller.voice.releasePtt).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it.each([
    ['window blur', () => window.dispatchEvent(new Event('blur'))],
    [
      'hidden document',
      () => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: 'hidden',
        });
        document.dispatchEvent(new Event('visibilitychange'));
        delete (document as { visibilityState?: unknown }).visibilityState;
      },
    ],
  ] as const)(
    'cancels a keyboard push-to-talk hold without sending on %s (PtahReview 4813966816)',
    (_label, lose) => {
      store.setMicMode('ptt');
      // Voice is set up, so Ctrl/Cmd+Shift+Space holds to talk like the orb.
      store.setProvider({
        transcription: true,
        synthesis: true,
        stt: null,
        tts: null,
      });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      const press = (type: 'keydown' | 'keyup', init: KeyboardEventInit) =>
        host.dispatchEvent(
          new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
        );
      for (const hold of [
        { key: ' ', code: 'Space' },
        { key: ' ', code: 'Space', ctrlKey: true, shiftKey: true },
      ]) {
        jest.clearAllMocks();
        press('keydown', hold);
        expect(controller.voice.startPtt).toHaveBeenCalledTimes(1);
        lose();
        expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(1);
        // The lost keyup can no longer release (send) anything.
        press('keyup', hold);
        expect(controller.voice.releasePtt).not.toHaveBeenCalled();
        expect(controller.voice.finishDraft).not.toHaveBeenCalled();
      }
      // Without a hold, blur does nothing.
      lose();
      expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(1);
      fixture.destroy();
    },
  );

  it('cancels a keyboard hold when focus leaves the page host, not when it moves inside', () => {
    store.setMicMode('ptt');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const host = fixture.nativeElement as HTMLElement;
    const outside = document.createElement('button');
    document.body.append(outside);
    host.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: ' ',
        code: 'Space',
        bubbles: true,
        cancelable: true,
      }),
    );
    const inside = host.querySelector('button') as HTMLElement;
    host.dispatchEvent(new FocusEvent('focusout', { relatedTarget: inside }));
    expect(controller.voice.cancelDraft).not.toHaveBeenCalled();
    host.dispatchEvent(new FocusEvent('focusout', { relatedTarget: outside }));
    expect(controller.voice.cancelDraft).toHaveBeenCalledTimes(1);
    outside.remove();
    fixture.destroy();
  });

  it('binds the selected session ID, live duration and mic-open caption state', () => {
    controller.selectedSessionId.set('sdk-session-7');
    controller.liveDurationMs.set(65_000);
    store.setMicState('ptt-held');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const header = fixture.debugElement.query(
      By.css('ptah-command-center-header'),
    ).componentInstance as { sessionId: () => string | null };
    const stats = fixture.debugElement.query(
      By.directive(CommandSessionStatsComponent),
    ).componentInstance as CommandSessionStatsComponent;
    const caption = fixture.debugElement.query(
      By.css('ptah-voice-caption-strip'),
    ).componentInstance as { micOpen: () => boolean };
    expect(header.sessionId()).toBe('sdk-session-7');
    expect(stats.liveDurationMs()).toBe(65_000);
    expect(caption.micOpen()).toBe(true);
    const host = fixture.nativeElement as HTMLElement;
    expect(
      host.querySelector(
        'ptah-command-dock .dock-caption > ptah-voice-caption-strip',
      ),
    ).not.toBeNull();
    expect(
      host.querySelector('.stage-column ptah-voice-caption-strip'),
    ).toBeNull();
    const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
      .componentInstance as SceneStubComponent;
    expect(scene.reservedBottom()).toBe(16);
    controller.selectedSessionId.set(null);
    controller.liveDurationMs.set(null);
    fixture.destroy();
  });

  it('offers Undo on the discarded-draft toast', () => {
    store.setToast({
      message: 'Draft discarded.',
      tone: 'info',
      action: 'undo',
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const undo = [
      ...fixture.nativeElement.querySelectorAll('.page-toast button'),
    ].find(
      (button: HTMLButtonElement) => button.textContent?.trim() === 'Undo',
    ) as HTMLButtonElement;
    undo.click();
    expect(controller.voice.undoCancel).toHaveBeenCalledTimes(1);
    store.setToast(null);
    fixture.destroy();
  });

  it('stacks a fixed header, the tab bar and one scroll region in the rail', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const styles = readFileSync(
      join(__dirname, 'command-center-page.component.css'),
      'utf8',
    );
    const rule = (selector: string) =>
      styles
        .match(
          new RegExp(
            `^${selector.replace(/[.>]/g, '\\$&')}\\s*\\{([^}]*)\\}`,
            'm',
          ),
        )?.[1]
        ?.replace(/\s+/g, ' ');
    const rail = rule('.rail');
    const scroll = rule('.rail-scroll');
    const notices = rule('.rail-notices');
    const liveScroller = rule('.rail-scroll.live > .live-panel');
    const noticeLiveScroller = rule(
      '.rail-scroll.live > .rail-notices.has-notice ~ .live-panel',
    );
    const narrow = styles
      .split('@container (max-width: 720px)')[1]
      .replace(/\s+/g, ' ');
    expect(rail).toContain('flex-direction: column');
    expect(rail).toContain('overflow: hidden');
    expect(rule('.rail-header')).toContain('flex: none');
    expect(rule('.rail-header')).toContain('block-size: 7.5rem');
    expect(rule('.rail-tabs')).toContain('flex: none');
    expect(rule('.rail-tabs')).toContain('block-size: 2.5rem');
    expect(scroll).toContain('flex: 1 1 auto');
    expect(scroll).toContain('min-height: 0');
    expect(scroll).toContain('overflow-y: auto');
    expect(scroll).toContain('overscroll-behavior: contain');
    expect(notices).toContain('max-block-size: 100%');
    expect(notices).toContain('overflow-y: auto');
    expect(liveScroller).toContain('flex: 1 1 0%');
    expect(liveScroller).toContain('min-block-size: 8rem');
    expect(noticeLiveScroller).toContain('min-block-size: 0');
    // Live: the bound view's own scroller is the only one (TASK_2026_2493).
    expect(rule('.rail-scroll.live')).toContain('overflow: hidden');
    expect(rule('.rail-scroll.live')).not.toContain('overflow-y: auto');
    // The Work list has no frame or scroller of its own any more.
    expect(styles).not.toContain('.work-list-region');
    expect(styles).not.toContain('.rail-head ');
    expect(narrow).toContain(
      '.layout { display: flex; flex: none; flex-direction: column; }',
    );
    expect(styles).toContain('@media (max-height: 720px)');
    expect(styles).toContain('@media (max-height: 650px)');
    expect(narrow).toContain(
      '.stage-column, .dock, .rail { flex: none; width: 100%; }',
    );
    expect(narrow).toContain('.stage { min-height: 500px; }');
    expect(narrow).toContain(
      '.rail-scroll { flex: none; max-block-size: 32rem; }',
    );
    expect(narrow).toContain('.rail-scroll.live { block-size: 28rem; }');
    const host: HTMLElement = fixture.nativeElement;
    const aside = host.querySelector('aside.rail') as HTMLElement;
    expect(
      [...aside.children].map((child) => child.classList[0] ?? child.tagName),
    ).toEqual([
      'rail-resize-handle',
      'rail-header',
      'rail-tabs',
      'rail-scroll',
    ]);
    expect(
      host.querySelector('.rail-scroll ptah-command-work-list'),
    ).toBeNull();
    fixture.componentInstance.activeTab.set('work');
    fixture.detectChanges();
    const list = host.querySelector('ptah-command-work-list') as HTMLElement;
    expect(list.parentElement?.getAttribute('role')).toBe('tabpanel');
    expect(list.closest('.rail-scroll')).not.toBeNull();
    fixture.destroy();
  });

  it('keeps the approved deck structure and responsive band sizes', () => {
    const css = readFileSync(
      join(__dirname, 'command-center-page.component.css'),
      'utf8',
    ).replace(/\s+/g, ' ');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const layout = fixture.nativeElement.querySelector(
      '.layout',
    ) as HTMLElement;
    expect([...layout.children].map((child) => child.className)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('stage-column'),
        expect.stringContaining('dock'),
        expect.stringContaining('rail'),
      ]),
    );
    expect(css).toContain("grid-template-areas: 'stage rail' 'dock rail'");
    // Same default widths as the chat stats sidebar; a dragged width overrides them.
    expect(css).toContain('min(var(--rail-width, 360px), 75%)');
    expect(css).toContain('min(var(--rail-width, 440px), 75%)');
    expect(css).toContain('min(var(--rail-width, 540px), 75%)');
    expect(css).toContain('padding: 16px');
    expect(css).toContain('column-gap: 12px');
    expect(css).toContain('row-gap: 10px');
    expect(css).toContain('flex: 1 1 auto; min-height: 0');
    expect(css).toContain('grid-template-rows: minmax(600px, 1fr) auto');
    expect(css).toContain('grid-template-rows: minmax(570px, 1fr) auto');
    expect(css).toContain('grid-template-rows: minmax(500px, 1fr) auto');
    expect(css).not.toContain('100vh');
    expect(css).toContain('@container (min-width: 1100px)');
    expect(css).toContain('height: 72px');
    expect(css).toContain('@container (max-width: 1000px)');
    // Container tiers match the chat sidebar widths; a dragged width applies in every band.
    expect(css).toContain('@container (min-width: 1280px) { .layout');
    expect(css).toContain('@container (min-width: 1536px) { .layout');
    expect(css).toContain(
      '@container (max-width: 1000px) { .layout { grid-template-columns: minmax(0, 1fr) min(var(--rail-width, 300px), 75%);',
    );
    // A drag cannot change the stacked layout, so its handle is hidden there.
    expect(css.split('@container (max-width: 720px)')[1]).toContain(
      '.rail-resize-handle { display: none; }',
    );
    expect(css).toContain('570px');
    expect(css).toContain('@container (max-width: 720px)');
    expect(css).toContain('flex-direction: column');
    expect(css).toContain('@container (max-width: 480px)');
    expect(css).toContain('height: 154px');
    expect(css).toContain('min-height: 500px');
    expect(css).toContain('height: clamp(120px, 24dvh, 210px)');
    expect(css).toContain('.rail-tabs { block-size: 44px; overflow-x: auto');
    expect(css).toContain(
      "ptah-command-rail-tabs [role='tab'] { min-height: 44px",
    );
    expect(css).toContain('.stage { height: 64px; }');
    // Short landscape keeps every metric, including the live duration, as one scrolling row.
    expect(css).toMatch(
      /\.stage-stats \{[^}]*flex: 1 1 0;[^}]*min-width: 0;[^}]*overflow-x: auto/,
    );
    expect(css).toMatch(/\.stage-stats > div \{[^}]*flex-wrap: nowrap/);
    expect(css).not.toMatch(/\.stage-stats \{[^}]*display: none/);
    // The action strip stays beside the title and scrolls, so it never wraps to its own row.
    expect(css).toMatch(
      /ptah-command-center-header header > div:nth-child\(2\) \{[^}]*flex: 1 1 0;[^}]*min-width: 0;[^}]*overflow-x: auto/,
    );
    fixture.destroy();
  });

  it('measures the opaque stats band border box and releases its observer', async () => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      'ResizeObserver',
    );
    let notify: ResizeObserverCallback | undefined;
    const observe = jest.fn();
    const disconnect = jest.fn();
    class BandObserver {
      private isBand = false;
      public constructor(private readonly callback: ResizeObserverCallback) {}
      public observe = (target: Element) => {
        if (target.classList.contains('stats-band')) {
          this.isBand = true;
          notify = this.callback;
          observe(target);
        }
      };
      public disconnect = () => {
        if (this.isBand) disconnect();
      };
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: BandObserver,
    });
    try {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
        .componentInstance as SceneStubComponent;
      expect(observe).toHaveBeenCalledTimes(1);
      const band = fixture.nativeElement.querySelector(
        '.stats-band',
      ) as HTMLElement;
      notify?.(
        [
          {
            target: band,
            borderBoxSize: [{ blockSize: 144, inlineSize: 300 }],
            contentRect: new DOMRect(0, 0, 300, 111),
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver,
      );
      fixture.detectChanges();
      expect(scene.reservedTop()).toBe(144);
      fixture.destroy();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      if (original)
        Object.defineProperty(globalThis, 'ResizeObserver', original);
      else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
  });

  it('observes a recreated stats band with the same observer', async () => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      'ResizeObserver',
    );
    let notify: ResizeObserverCallback | undefined;
    const observe = jest.fn();
    const unobserve = jest.fn();
    const disconnect = jest.fn();
    const bandObservers = new Set<BandObserver>();
    class BandObserver {
      private isBand = false;
      public constructor(private readonly callback: ResizeObserverCallback) {}
      public observe = (target: Element) => {
        observe(target);
        if (target.classList.contains('stats-band')) {
          this.isBand = true;
          bandObservers.add(this);
          notify = this.callback;
        }
      };
      public unobserve = unobserve;
      public disconnect = () => {
        if (this.isBand) disconnect();
      };
    }
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: BandObserver,
    });
    try {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      const firstBand = fixture.nativeElement.querySelector(
        '.stats-band',
      ) as HTMLElement;
      expect(observe).toHaveBeenCalledWith(firstBand);
      notify?.(
        [
          {
            target: firstBand,
            borderBoxSize: [{ blockSize: 144, inlineSize: 300 }],
            contentRect: new DOMRect(0, 0, 300, 111),
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver,
      );
      fixture.detectChanges();
      expect(fixture.componentInstance.statsBandHeight()).toBe(144);
      store.setSession(null, null, '/workspace');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(unobserve).toHaveBeenCalledWith(firstBand);
      store.setSession('root-tab', null, '/workspace');
      fixture.detectChanges();
      await fixture.whenStable();
      const nextBand = fixture.nativeElement.querySelector(
        '.stats-band',
      ) as HTMLElement;
      expect(nextBand).not.toBe(firstBand);
      expect(observe).toHaveBeenCalledWith(nextBand);
      expect(bandObservers.size).toBe(1);
      notify?.(
        [
          {
            target: nextBand,
            borderBoxSize: [{ blockSize: 72, inlineSize: 300 }],
            contentRect: new DOMRect(0, 0, 300, 39),
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver,
      );
      fixture.detectChanges();
      const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
        .componentInstance as SceneStubComponent;
      expect(scene.reservedTop()).toBe(72);
      fixture.destroy();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      if (original)
        Object.defineProperty(globalThis, 'ResizeObserver', original);
      else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
  });

  it('renders without ResizeObserver support', () => {
    const original = Object.getOwnPropertyDescriptor(
      globalThis,
      'ResizeObserver',
    );
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: undefined,
    });
    try {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
        .componentInstance as SceneStubComponent;
      expect(scene.reservedTop()).toBe(72);
      fixture.destroy();
    } finally {
      if (original)
        Object.defineProperty(globalThis, 'ResizeObserver', original);
      else Reflect.deleteProperty(globalThis, 'ResizeObserver');
    }
  });

  it('scrolls a newly pending card into view once per identity', async () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector(
      'ptah-command-pending-input',
    ) as HTMLElement;
    const scrollIntoView = jest.fn();
    card.scrollIntoView = scrollIntoView;
    store.setPendingInput({
      id: 'question-1',
      kind: 'question',
      title: 'Choose',
      description: 'Pick an option',
    });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    const cue = fixture.nativeElement.querySelector(
      '.pending-cue',
    ) as HTMLButtonElement;
    expect(cue.textContent).toContain('Question waiting');
    cue.click();
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: 'start' });
    fixture.destroy();
  });

  it('keeps microphone denial recovery in the page header with one live status', () => {
    store.setVoiceError({ kind: 'mic-denied', message: 'Microphone blocked' });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const header = fixture.nativeElement.querySelector('header') as HTMLElement;
    const recovery = [...header.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Open Voice settings'),
    ) as HTMLButtonElement;
    expect(header.textContent).toContain('Microphone access blocked');
    expect(recovery).toBeDefined();
    expect(recovery.parentElement?.hasAttribute('role')).toBe(false);
    recovery.click();
    expect(controller.openVoiceSettings).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('shows both voice models, status and opens settings from the chip', () => {
    store.setProvider({
      transcription: true,
      synthesis: false,
      stt: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'whisper-base',
        ready: true,
        status: 'Ready',
      },
      tts: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'af_heart',
        ready: false,
        status: 'Not downloaded',
      },
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'header button[title]',
    ) as HTMLButtonElement;
    expect(chip.textContent).toContain('Local · whisper-base / af_heart');
    expect(chip.getAttribute('aria-label')).toContain(
      'speech-to-text Local whisper-base, ready; text-to-speech Local af_heart, not downloaded',
    );
    expect(chip.querySelector('.bg-warning')).not.toBeNull();
    chip.click();
    expect(controller.openVoiceSettings).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('names both providers when speech directions differ', () => {
    store.setProvider({
      transcription: true,
      synthesis: true,
      stt: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'whisper-base',
        ready: true,
        status: 'Ready',
      },
      tts: {
        providerId: 'elevenlabs',
        providerLabel: 'ElevenLabs',
        modelLabel: 'ElevenLabs voice',
        ready: true,
        status: 'Ready',
      },
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector(
      'header button[title]',
    ) as HTMLButtonElement;
    expect(chip.textContent).toContain('Local STT · ElevenLabs TTS');
    expect(chip.getAttribute('aria-label')).toContain(
      'text-to-speech ElevenLabs ElevenLabs voice, ready',
    );
    expect(chip.querySelector('.bg-success')).not.toBeNull();
    fixture.destroy();
  });

  it('passes scene hoveredNodeId to the overlay input', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
      .componentInstance as SceneStubComponent;
    scene.hoveredNodeId.emit('child:one');
    fixture.detectChanges();
    const overlay = fixture.debugElement.query(
      By.directive(CommandOverlayComponent),
    ).componentInstance as CommandOverlayComponent;
    expect(overlay.hoveredNodeId()).toBe('child:one');
    fixture.destroy();
  });

  it('places the controls in a dock and shows a selected-node summary', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    openWorkTab(fixture);
    expect(fixture.nativeElement.className).toContain('overflow-y-auto');
    expect(fixture.nativeElement.className).toContain('min-h-0');
    const dock = fixture.nativeElement.querySelector(
      '[aria-label="Command dock"]',
    ) as HTMLElement;
    expect(dock.className).toContain('dock');
    expect(dock.parentElement?.parentElement?.className).toContain('layout');
    const rail = fixture.nativeElement.querySelector('.rail') as HTMLElement;
    expect(
      dock.compareDocumentPosition(rail) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The Work panel has rows, so its rows (not the panel) are the tab stop.
    expect(
      rail.querySelector('#command-rail-panel-work')?.hasAttribute('tabindex'),
    ).toBe(false);
    expect(rail.querySelector('[aria-label="Delegated work list"]')).toBeNull();
    expect(dock.querySelector('ptah-voice-mic-controls')).not.toBeNull();
    expect(dock.querySelector('ptah-voice-output-controls')).not.toBeNull();
    expect(dock.querySelector('ptah-voice-draft-composer')).not.toBeNull();
    expect(dock.querySelector('ptah-command-session-controls')).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('[aria-label="Selected work"]')
        ?.textContent,
    ).toContain('Root');
    const settings = [
      ...fixture.nativeElement.querySelectorAll('header button'),
    ].find((button: HTMLButtonElement) =>
      button.textContent?.includes('Voice settings'),
    ) as HTMLButtonElement;
    settings.click();
    expect(controller.openVoiceSettings).toHaveBeenCalledTimes(1);
    fixture.destroy();
  });

  it('shows dismissible toasts outside the dock and expires only non-error tones', () => {
    jest.useFakeTimers();
    try {
      store.setToast({ tone: 'info', message: 'Ready' });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const infoAlert = fixture.nativeElement.querySelector(
        '.alert',
      ) as HTMLElement;
      expect(infoAlert.textContent).toContain('Ready');
      expect(infoAlert.className).toContain('bg-base-100');
      expect(infoAlert.className).toContain('text-base-content');
      // The toast floats outside the dock flow so it never shifts the input.
      expect(infoAlert.closest('[aria-label="Command dock"]')).toBeNull();
      expect(infoAlert.className).toContain('absolute');
      expect(infoAlert.closest('.stage-column')).toBeNull();
      expect(infoAlert.closest('header')).toBeNull();
      jest.advanceTimersByTime(5000);
      fixture.detectChanges();
      expect(store.toast()).toBeNull();
      store.setToast({
        tone: 'error',
        message: 'Retry needed',
        action: 'retry-speech',
      });
      fixture.detectChanges();
      jest.advanceTimersByTime(5000);
      fixture.detectChanges();
      expect(store.toast()?.message).toBe('Retry needed');
      const errorAlert = fixture.nativeElement.querySelector(
        '.alert',
      ) as HTMLElement;
      expect(errorAlert.className).toContain('border-l-error');
      expect(
        errorAlert.querySelector('[aria-hidden="true"]')?.className,
      ).toContain('text-error');
      const retry = [
        ...fixture.nativeElement.querySelectorAll('.alert button'),
      ].find((button: HTMLButtonElement) =>
        button.textContent?.includes('Retry speech'),
      ) as HTMLButtonElement;
      retry.click();
      expect(controller.retrySpeech).toHaveBeenCalledTimes(1);
      (
        fixture.nativeElement.querySelector(
          '[aria-label="Dismiss notification"]',
        ) as HTMLButtonElement
      ).click();
      expect(store.toast()).toBeNull();
      fixture.destroy();
    } finally {
      store.setToast(null);
      jest.useRealTimers();
    }
  });

  it('wires plate hover, focus and pin to the scene and clears the pin on neighbour selection', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
      .componentInstance as SceneStubComponent;
    const overlay = fixture.debugElement.query(
      By.directive(CommandOverlayComponent),
    ).componentInstance as CommandOverlayComponent;
    overlay.plateHover.emit('child:one');
    overlay.plateFocus.emit('root:session');
    overlay.pin('root:session');
    fixture.detectChanges();
    expect(scene.plateHoverId()).toBe('child:one');
    expect(scene.focusedId()).toBe('root:session');
    expect(scene.pinnedId()).toBe('root:session');
    scene.selection.emit('child:one');
    expect(overlay.pinnedNodeId()).toBeNull();
    fixture.detectChanges();
    expect(scene.pinnedId()).toBeNull();
    expect(scene.selectedId()).toBe('child:one');
    fixture.destroy();
  });

  it('selects a pinned node and unpins when a work list row is selected', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    openWorkTab(fixture);
    const overlay = fixture.debugElement.query(
      By.directive(CommandOverlayComponent),
    ).componentInstance as CommandOverlayComponent;
    overlay.pin('root:session');
    fixture.detectChanges();
    expect(store.selectedId()).toBe('root:session');
    expect(overlay.pinnedNodeId()).toBe('root:session');
    const list = fixture.debugElement.query(
      By.directive(CommandWorkListComponent),
    ).componentInstance as CommandWorkListComponent;
    list.selection.emit('child:one');
    fixture.detectChanges();
    expect(store.selectedId()).toBe('child:one');
    expect(overlay.pinnedNodeId()).toBeNull();
    fixture.destroy();
  });

  it('keeps the work list and text controls in list-only mode', () => {
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    openWorkTab(fixture);
    const scene = fixture.debugElement.query(By.directive(SceneStubComponent))
      .componentInstance as SceneStubComponent;
    scene.canvasUnavailable.emit(true);
    fixture.detectChanges();
    expect(
      fixture.debugElement.query(By.directive(SceneStubComponent)),
    ).toBeNull();
    expect(
      fixture.debugElement.query(By.directive(CommandWorkListComponent)),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-command-session-controls'),
    ).not.toBeNull();
    fixture.destroy();
  });

  it('renders a safe record-write-failure notice', () => {
    recordWriteFailure.set({
      workspacePath: '<img src=x onerror=alert(1)>',
      record: 'lastSession',
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const notice = fixture.nativeElement.querySelector(
      'aside ptah-alert[data-testid="record-write-failure"] [role="status"]',
    ) as HTMLElement | null;
    expect(notice?.classList.contains('alert-warning')).toBe(true);
    expect(notice?.textContent).toContain(
      'The session pointer could not be saved',
    );
    expect(notice?.innerHTML).not.toContain('<img');
    fixture.destroy();
  });

  it('routes approval card decisions to permission response only', () => {
    store.setPendingInput({
      id: 'permission-1',
      kind: 'approval',
      title: 'Write permission',
      description: 'Edit a file',
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const card = fixture.debugElement.query(
      By.directive(CommandPendingInputComponent),
    ).componentInstance as CommandPendingInputComponent;
    card.response.emit({ id: 'permission-1', answer: 'Approve' });
    card.response.emit({ id: 'permission-1', answer: 'Deny' });
    expect(controller.answerPermission).toHaveBeenNthCalledWith(
      1,
      'permission-1',
      'Approve',
    );
    expect(controller.answerPermission).toHaveBeenNthCalledWith(
      2,
      'permission-1',
      'Deny',
    );
    expect(controller.answerOrdinaryQuestion).not.toHaveBeenCalled();
    fixture.destroy();
    store.setPendingInput(null);
  });

  it('preserves voice on destroy and leaves no overlay card or pending timer', () => {
    jest.useFakeTimers();
    try {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const overlay = fixture.debugElement.query(
        By.directive(CommandOverlayComponent),
      ).componentInstance as CommandOverlayComponent;
      overlay.pin('root:session');
      fixture.detectChanges();
      expect(overlay.pinnedNodeId()).toBe('root:session');
      const timersBeforeDestroy = jest.getTimerCount();
      fixture.destroy();
      expect(controller.voice.exit).not.toHaveBeenCalled();
      expect(overlay.pinnedNodeId()).toBeNull();
      expect(overlay.activeNodeId()).toBeNull();
      expect(jest.getTimerCount()).toBeLessThanOrEqual(timersBeforeDestroy);
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes a rejected ordinary answer result back to the pending card', () => {
    store.setPendingInput({
      id: 'q-reject',
      kind: 'question',
      title: 'Choice',
      description: 'Choose',
    });
    controller.answerOrdinaryQuestion
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    const card = fixture.debugElement.query(
      By.directive(CommandPendingInputComponent),
    ).componentInstance as CommandPendingInputComponent;
    card.respond('q-reject', 'yes');
    fixture.detectChanges();
    expect(card.rejectedId()).toBe('q-reject');
    expect(card.respondedIds().has('q-reject')).toBe(false);
    card.respond('q-reject', 'Decline');
    fixture.detectChanges();
    expect(card.respondedIds().has('q-reject')).toBe(true);
    expect(controller.answerOrdinaryQuestion).toHaveBeenCalledTimes(2);
    fixture.destroy();
    store.setPendingInput(null);
  });

  it('reopens for an explicit Status click before sending', async () => {
    store.setSession('old-tab', 'old-session', '/other');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    controller.open.mockImplementationOnce(async () => {
      store.setSession('root-tab', 'session', '/workspace');
      return 'root-tab';
    });
    await fixture.componentInstance.requestStatus();
    expect(controller.open).toHaveBeenCalled();
    expect(controller.coordinator.sendStatusTurn).toHaveBeenCalledWith(
      'Status',
    );
    fixture.destroy();
  });

  it('shows an error toast on the start view', () => {
    store.setSession(null, null, '/workspace');
    store.setToast({
      message: 'Could not restore the Command Center session.',
      tone: 'error',
    });
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-command-center-start'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('.page-toast[role="alert"]')
        ?.textContent,
    ).toContain('Could not restore the Command Center session.');
    fixture.destroy();
  });

  it('creates a new session for Status from the start view', async () => {
    store.setSession(null, null, '/workspace');
    const fixture = TestBed.createComponent(CommandCenterPageComponent);
    fixture.detectChanges();
    controller.open.mockResolvedValueOnce(null);
    controller.coordinator.newCommandCenter.mockImplementationOnce(() => {
      store.setSession('root-tab', null, '/workspace');
      return 'root-tab';
    });
    await fixture.componentInstance.requestStatus();
    expect(controller.coordinator.newCommandCenter).toHaveBeenCalled();
    expect(controller.coordinator.sendStatusTurn).toHaveBeenCalledWith(
      'Status',
    );
    fixture.destroy();
  });

  describe('rail tabs and stage caption', () => {
    const liveTarget = (
      fixture: ComponentFixture<CommandCenterPageComponent>,
    ): string | null | undefined =>
      (
        fixture.nativeElement.querySelector(
          '[data-testid="live-target"]',
        ) as HTMLElement | null
      )?.textContent?.trim();

    it('opens on the Live tab for the root tab and drops the hint', () => {
      tabs.set([{ id: 'root-tab' }]);
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const tabsEl = [
        ...fixture.nativeElement.querySelectorAll('[role="tab"]'),
      ] as HTMLElement[];
      // The label span only: Work carries its agent count badge (dock/header spec §2.2).
      expect(
        tabsEl.map((tab) => tab.querySelector('span')?.textContent?.trim()),
      ).toEqual(['Live', 'Work', 'Stats', 'Display']);
      expect(tabsEl[0].getAttribute('aria-selected')).toBe('true');
      expect(liveTarget(fixture)).toBe('root-tab');
      expect(
        fixture.nativeElement.querySelector('ptah-command-work-list'),
      ).toBeNull();
      expect(fixture.nativeElement.textContent).not.toContain(
        'Select a sphere for status',
      );
      expect(
        fixture.nativeElement
          .querySelector('aside.rail')
          ?.getAttribute('data-glass-surface'),
      ).toBe('chrome');
      fixture.destroy();
    });

    it('keeps pending input in the notices slot under the tabs on every tab', () => {
      store.setPendingInput({
        id: 'q-1',
        kind: 'question',
        title: 'Pick one',
        description: 'Which file?',
      });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      for (const key of ['live', 'work'] as const) {
        fixture.componentInstance.activeTab.set(key);
        fixture.detectChanges();
        const host: HTMLElement = fixture.nativeElement;
        const pending = host.querySelector(
          'ptah-command-pending-input',
        ) as HTMLElement;
        const notices = pending.parentElement as HTMLElement;
        expect(notices.classList).toContain('rail-notices');
        expect(notices.classList).toContain('has-notice');
        expect(notices.parentElement?.classList).toContain('rail-scroll');
        expect(notices.parentElement?.firstElementChild).toBe(notices);
        expect(
          host.querySelector(
            'ptah-command-rail-header ptah-command-pending-input',
          ),
        ).toBeNull();
        const tablist = host.querySelector('[role="tablist"]') as HTMLElement;
        expect(
          tablist.compareDocumentPosition(pending) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBeTruthy();
      }
      fixture.destroy();
    });

    it('focuses the Command Center session in chat from the Pi approval Open in chat button', () => {
      const focus = jest
        .fn()
        .mockResolvedValue({ success: true, outcome: 'focused' });
      TestBed.overrideProvider(NOTIFICATION_FOCUS_ROUTER, {
        useValue: { focus },
      });
      store.setSession('root-tab', 'root-session', '/workspace/demo');
      store.setPendingInput({
        id: 'pi-write-1',
        kind: 'approval',
        title: 'file permission',
        description: 'write',
        requiresChatReview: true,
      });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const pending = fixture.nativeElement.querySelector(
        'ptah-command-pending-input',
      ) as HTMLElement;
      expect(pending.className).toContain('flex');
      expect(pending.className).toContain('min-h-0');
      recordWriteFailure.set({
        workspacePath: '/workspace/demo',
        record: 'lastSession',
      });
      fixture.detectChanges();
      const writeAlert = fixture.nativeElement.querySelector(
        '[data-testid="record-write-failure"]',
      ) as HTMLElement | null;
      expect(writeAlert?.className).toContain('shrink-0');
      recordWriteFailure.set(null);
      const openButton = pending.querySelector<HTMLButtonElement>(
        '[data-testid="pending-open-in-chat"]',
      );
      expect(openButton?.textContent?.trim()).toBe('Open in chat');
      expect(
        Array.from(pending.querySelectorAll('button'), (btn) =>
          btn.textContent?.trim(),
        ),
      ).toEqual(['Deny', 'Open in chat']);
      openButton?.click();
      expect(focus).toHaveBeenCalledWith({
        workspacePath: '/workspace/demo',
        tabId: 'root-tab',
        sessionId: 'root-session',
      });
      fixture.destroy();
    });

    it('uses an empty workspacePath when the found tab has null workspacePath instead of falling back to store workspace', () => {
      const focus = jest
        .fn()
        .mockResolvedValue({ success: true, outcome: 'focused' });
      TestBed.overrideProvider(NOTIFICATION_FOCUS_ROUTER, {
        useValue: { focus },
      });
      const lookupSpy = jest
        .spyOn(controller.tabs, 'findTabByIdAcrossWorkspaces')
        .mockReturnValue({
          tab: { id: 'root-tab', claudeSessionId: 'root-session' } as never,
          workspacePath: null,
        });
      store.setSession('root-tab', 'root-session', '/workspace/demo');
      store.setPendingInput({
        id: 'pi-write-null-ws',
        kind: 'approval',
        title: 'file permission',
        description: 'write',
        requiresChatReview: true,
      });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const openButton = fixture.nativeElement.querySelector(
        '[data-testid="pending-open-in-chat"]',
      ) as HTMLButtonElement | null;
      openButton?.click();
      expect(focus).toHaveBeenCalledWith({
        workspacePath: '',
        tabId: 'root-tab',
        sessionId: 'root-session',
      });
      lookupSpy.mockRestore();
      fixture.destroy();
    });

    it('binds each node to its own view and never to a parent transcript', () => {
      const withAgents: CommandWorkNode[] = [
        ...nodes,
        {
          id: 'child:live',
          kind: 'child',
          parentId: 'root:session',
          label: 'Live child',
          providerId: null,
          state: 'running',
          tabId: 'child-tab',
        },
        {
          id: 'sdk:root-session:a1',
          kind: 'agent',
          agentKind: 'sdk',
          parentId: 'root:session',
          label: 'Researcher',
          providerId: null,
          state: 'running',
          agentId: 'a1',
          parentSessionId: 'root-session',
        },
        {
          id: 'sdk:root-session:a2',
          kind: 'agent',
          agentKind: 'sdk',
          parentId: 'root:session',
          label: 'Explore',
          providerId: null,
          state: 'queued',
          agentId: 'a2',
          parentSessionId: 'root-session',
          task: 'Map the repo.',
        },
        {
          id: 'cli:lane-1',
          kind: 'agent',
          agentKind: 'cli',
          parentId: 'root:session',
          label: 'Codex',
          providerId: null,
          state: 'running',
          agentId: 'lane-1',
        },
      ];
      projection.set({ nodes: withAgents, edges: [] });
      store.setProjection('root:session', withAgents, []);
      tabs.set([{ id: 'root-tab' }, { id: 'child-tab' }]);
      monitor.subagentMap.set(
        new Map([
          [
            'tool-a1',
            {
              parentToolUseId: 'tool-a1',
              agentId: 'a1',
              parentSessionId: 'root-session',
            } as unknown as SubagentRecord,
          ],
          [
            'tool-other',
            {
              parentToolUseId: 'tool-other',
              agentId: 'a2',
              parentSessionId: 'other-session',
            } as unknown as SubagentRecord,
          ],
        ]),
      );
      monitor.agentList.set([
        { agentId: 'lane-1', startedAt: 0 } as unknown as MonitoredAgent,
      ]);
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const page = fixture.componentInstance;
      expect(liveTarget(fixture)).toBe('root-tab');
      page.activeTab.set('stats');
      store.select('child:live');
      fixture.detectChanges();
      // Selecting a node keeps the active tab.
      expect(page.activeTab()).toBe('stats');
      page.activeTab.set('live');
      fixture.detectChanges();
      expect(liveTarget(fixture)).toBe('child-tab');
      store.select('sdk:root-session:a1');
      fixture.detectChanges();
      expect(liveTarget(fixture)).toBe('subagent:sdk:root-session:a1');
      expect(page.railDockTabId()).toBeNull();
      // Same agent id under another session is not this node's record.
      store.select('sdk:root-session:a2');
      fixture.detectChanges();
      expect(page.railBinding()).toEqual({
        kind: 'none',
        nodeId: 'sdk:root-session:a2',
        reason: 'not-started',
        summary: 'Map the repo.',
        label: 'Explore',
      });
      store.select('cli:lane-1');
      fixture.detectChanges();
      expect(liveTarget(fixture)).toBe('lane:cli:lane-1');
      store.select('child:one');
      fixture.detectChanges();
      expect(page.railBinding()).toMatchObject({
        kind: 'none',
        reason: 'ended',
      });
      fixture.destroy();
    });

    it('treats a child whose tab is no longer open as having no session data', () => {
      const withChild: CommandWorkNode[] = [
        ...nodes,
        {
          id: 'child:closed',
          kind: 'child',
          parentId: 'root:session',
          label: 'Finished child',
          providerId: null,
          state: 'completed',
          tabId: 'closed-tab',
          task: 'Wrote the report.',
        },
      ];
      projection.set({ nodes: withChild, edges: [] });
      store.setProjection('root:session', withChild, []);
      tabs.set([{ id: 'root-tab' }]);
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      store.select('child:closed');
      fixture.detectChanges();
      expect(fixture.componentInstance.railBinding()).toEqual({
        kind: 'none',
        nodeId: 'child:closed',
        reason: 'ended',
        summary: 'Wrote the report.',
        label: 'Finished child',
      });
      fixture.componentInstance.activeTab.set('stats');
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(
        '#command-rail-panel-stats',
      ) as HTMLElement;
      expect(panel.textContent).toContain('No session data for this agent.');
      expect(panel.textContent).not.toContain(
        'Stats appear after the first turn.',
      );
      fixture.destroy();
    });

    it('shows orchestrator rebinds the root and focuses the Live tab', async () => {
      tabs.set([{ id: 'root-tab' }]);
      store.select('child:one');
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      fixture.componentInstance.activeTab.set('display');
      fixture.detectChanges();
      const live = fixture.debugElement.query(
        By.directive(LivePanelStubComponent),
      ).componentInstance as LivePanelStubComponent;
      live.showOrchestrator.emit();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(store.selectedId()).toBe('root:session');
      expect(fixture.componentInstance.activeTab()).toBe('live');
      expect(document.activeElement?.id).toBe('command-rail-tab-live');
      fixture.destroy();
    });

    it('gives a panel a tab stop only when it holds no focusable content', () => {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const expected = { live: '0', work: null, stats: '0', display: '0' };
      for (const key of ['live', 'work', 'stats', 'display'] as const) {
        fixture.componentInstance.activeTab.set(key);
        fixture.detectChanges();
        const panel = fixture.nativeElement.querySelector(
          `#command-rail-panel-${key}`,
        ) as HTMLElement;
        expect(panel.getAttribute('tabindex')).toBe(expected[key]);
        const panels = [
          ...fixture.nativeElement.querySelectorAll('[role="tabpanel"]'),
        ] as HTMLElement[];
        for (const each of panels)
          expect(each.getAttribute('aria-labelledby')).toBeTruthy();
        const controlled = [
          ...fixture.nativeElement.querySelectorAll(
            '[role="tab"][aria-controls]',
          ),
        ] as HTMLElement[];
        for (const tab of controlled) {
          expect(
            fixture.nativeElement.querySelector(
              '#' + tab.getAttribute('aria-controls'),
            ),
          ).not.toBeNull();
        }
      }
      tabs.set([{ id: 'root-tab' }]);
      fixture.componentInstance.activeTab.set('live');
      fixture.detectChanges();
      expect(
        fixture.nativeElement
          .querySelector('#command-rail-panel-live')
          .hasAttribute('tabindex'),
      ).toBe(false);
      fixture.destroy();
    });

    it('gives the Display panel no tab stop while it shows the worker state (RR-03)', () => {
      const withWorker: CommandWorkNode[] = [
        ...nodes,
        {
          id: 'sdk:root-session:w1',
          kind: 'agent',
          agentKind: 'sdk',
          parentId: 'root:session',
          label: 'Explore',
          providerId: null,
          state: 'queued',
          agentId: 'w1',
          parentSessionId: 'root-session',
        },
      ];
      projection.set({ nodes: withWorker, edges: [] });
      store.setProjection('root:session', withWorker, []);
      tabs.set([{ id: 'root-tab' }]);
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.componentInstance.activeTab.set('display');
      fixture.detectChanges();
      const panel = (): HTMLElement =>
        fixture.nativeElement.querySelector('#command-rail-panel-display');
      // Root with no displays: the panel itself is the tab stop.
      expect(panel().getAttribute('tabindex')).toBe('0');
      // Worker (not started): "Show orchestrator" is the tab stop.
      store.select('sdk:root-session:w1');
      fixture.detectChanges();
      expect(fixture.componentInstance.railBinding()).toMatchObject({
        kind: 'none',
        reason: 'not-started',
      });
      expect(panel().hasAttribute('tabindex')).toBe(false);
      // An ended child has no action there, so the panel keeps its tab stop.
      store.select('child:one');
      fixture.detectChanges();
      expect(panel().getAttribute('tabindex')).toBe('0');
      fixture.destroy();
    });

    it('resets the rail scroll and focuses the request from "Go to the request" (RR-04)', () => {
      tabs.set([{ id: 'root-tab' }]);
      store.setPendingInput({
        id: 'q-1',
        kind: 'question',
        title: 'Pick one',
        description: 'Which file?',
      });
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      // Live with a bound tab: the short-rail fallback scrolls `.rail-scroll` too.
      expect(fixture.componentInstance.liveScroll()).toBe(true);
      const region = fixture.nativeElement.querySelector(
        '.rail-scroll',
      ) as HTMLElement;
      Object.defineProperty(region, 'scrollTop', {
        value: 240,
        writable: true,
        configurable: true,
      });
      const card = fixture.nativeElement.querySelector(
        'ptah-command-pending-input',
      ) as HTMLElement;
      const scrollIntoView = jest.fn();
      card.scrollIntoView = scrollIntoView;
      fixture.componentInstance.goToRequest();
      expect(region.scrollTop).toBe(0);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' });
      fixture.destroy();
    });

    it('selects the agent a session card asks for', () => {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      fixture.componentInstance.openLane('one');
      expect(store.selectedId()).toBe('child:one');
      fixture.componentInstance.openLane('missing');
      expect(store.selectedId()).toBe('child:one');
      fixture.destroy();
    });

    it('shows the stats empty state, then the stats summary for the live tab', () => {
      tabs.set([{ id: 'root-tab' }]);
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      fixture.componentInstance.activeTab.set('stats');
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(
        '#command-rail-panel-stats',
      ) as HTMLElement;
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(
        'command-rail-tab-stats',
      );
      expect(panel.textContent).toContain('Stats appear after the first turn.');
      const empty = panel.querySelector(
        '[data-testid="stats-empty"]',
      ) as HTMLElement;
      expect(empty.querySelector('ptah-state-panel')).not.toBeNull();
      expect(
        empty.querySelector(
          '[data-density="compact"] [data-testid="state-panel-icon"]',
        ),
      ).not.toBeNull();
      tabs.set([
        {
          id: 'root-tab',
          sessionStats: {
            sessionId: 'root',
            model: null,
            totalCost: 0.5,
            tokens: { input: 1, output: 1, cacheRead: 0, cacheCreation: 0 },
            tokenCount: 2,
            messageCount: 1,
            agentSessionCount: 0,
            durationMs: 1000,
            status: 'ok',
          },
        },
      ]);
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('ptah-session-stats-summary'),
      ).not.toBeNull();
      const heading = panel.querySelector(
        'ptah-section-header h3#command-rail-session-stats',
      );
      expect(heading?.textContent).toContain('This session');
      fixture.destroy();
    });

    it('shows only spoken or heard words in the dock caption, never a node hint (VR-05)', () => {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const strip = (): HTMLElement | null =>
        fixture.nativeElement.querySelector('[data-testid="caption-strip"]');
      expect(strip()).toBeNull();
      hoveredNodeId.set('child:one');
      store.select('child:one');
      fixture.detectChanges();
      expect(strip()).toBeNull();
      store.setCaption('agent', 'Two agents are running.');
      fixture.detectChanges();
      expect(strip()?.textContent).toContain('Two agents are running.');
      expect(strip()?.getAttribute('aria-hidden')).toBe('true');
      store.clearCaption('fade');
      fixture.detectChanges();
      expect(strip()?.classList).toContain('leaving');
      expect(strip()?.textContent).toContain('Two agents are running.');
      fixture.destroy();
    });

    it('moves to the Work tab before focusing a row from the overlay', () => {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      fixture.componentInstance.focusWorkRow('child:one');
      expect(fixture.componentInstance.activeTab()).toBe('work');
      fixture.detectChanges();
      expect(
        fixture.nativeElement.querySelector('ptah-command-work-list'),
      ).not.toBeNull();
      fixture.destroy();
    });
  });

  describe('shared display dock (Electron)', () => {
    beforeEach(() => {
      TestBed.overrideProvider(VSCodeService, {
        useValue: {
          isElectron: true,
          isAvailableRemotely: () => true,
          config: () => ({}),
          getState: jest.fn().mockReturnValue(null),
          setState: jest.fn(),
        },
      });
      tabs.set([{ id: 'root-tab' }, { id: 'child-tab' }]);
    });

    const mountPage = () => {
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const live = fixture.debugElement.query(
        By.directive(LivePanelStubComponent),
      ).componentInstance as LivePanelStubComponent;
      const dock = live.displayDock() as DisplayDockState;
      const settle = () => {
        fixture.detectChanges();
        fixture.detectChanges();
      };
      const displayTab = () =>
        fixture.nativeElement.querySelector(
          '[data-testid="rail-tab-display"]',
        ) as HTMLElement;
      return { fixture, live, dock, settle, displayTab };
    };
    /** An artifact published for a tab (its card key is `artifact:<id>`). */
    const publish = (tabId: string, id: string) => {
      const records = TestBed.inject(ArtifactStore).records as WritableSignal<
        Readonly<Record<string, readonly ArtifactRecord[]>>
      >;
      records.update((all) => ({
        ...all,
        [tabId]: [
          ...(all[tabId] ?? []),
          {
            id,
            title: id,
            createdAt: '2026-01-01T00:00:00Z',
            revision: 1,
          } as ArtifactRecord,
        ],
      }));
    };

    it('keeps the Live embed content-visible while the Display tab shows its dock', () => {
      const { fixture, live, dock, settle } = mountPage();
      expect(dock).toBeInstanceOf(DisplayDockState);
      expect(live.visible()).toBe(true);
      fixture.componentInstance.activeTab.set('display');
      settle();
      expect(live.visible()).toBe(true);
      const livePanel = fixture.nativeElement.querySelector(
        '#command-rail-panel-live',
      ) as HTMLElement;
      expect(livePanel.hidden).toBe(true);
      fixture.componentInstance.activeTab.set('work');
      settle();
      expect(live.visible()).toBe(false);
      fixture.destroy();
    });

    it('switches to the Display tab on a chip open, not on an auto-open', () => {
      const { fixture, dock, settle } = mountPage();
      dock.requestAutoOpen('root-tab', 'turn-1', 'surface-a');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('live');
      dock.openArtifact('root-tab', 'artifact-1');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('display');
      fixture.componentInstance.activeTab.set('live');
      settle();
      dock.openSurface('root-tab', 'surface-a');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('display');
      fixture.componentInstance.activeTab.set('live');
      settle();
      dock.requestFullscreenArtifact('root-tab', 'artifact-1');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('display');
      fixture.destroy();
    });

    it('badges displays published while another tab is active until Display is shown', () => {
      const { fixture, dock, settle, displayTab } = mountPage();
      const open = jest.spyOn(dock, 'open');
      publish('root-tab', 'surface-a');
      settle();
      publish('root-tab', 'surface-b');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('live');
      expect(
        displayTab().querySelector('.tab-badge')?.textContent?.trim(),
      ).toBe('2');
      expect(displayTab().getAttribute('aria-label')).toBe('Display, 2 new');
      fixture.componentInstance.activeTab.set('display');
      settle();
      // D15: on Electron the Display tab never opens the window by itself.
      expect(open).not.toHaveBeenCalled();
      expect(displayTab().querySelector('.tab-badge')).toBeNull();
      expect(displayTab().getAttribute('aria-label')).toBeNull();
      const display = fixture.debugElement.query(
        By.directive(RailDisplayStubComponent),
      ).componentInstance as RailDisplayStubComponent;
      // The cards keep their "New" chips during the visit.
      expect(display.seenKeys().size).toBe(0);
      expect(display.tabId()).toBe('root-tab');
      expect(display.bindingKind()).toBe('tab');
      publish('root-tab', 'surface-c');
      settle();
      expect(displayTab().querySelector('.tab-badge')).toBeNull();
      fixture.componentInstance.activeTab.set('live');
      settle();
      publish('root-tab', 'surface-d');
      settle();
      expect(
        displayTab().querySelector('.tab-badge')?.textContent?.trim(),
      ).toBe('1');
      fixture.destroy();
    });

    it('keeps per-tab counts and the window binding while a worker is selected', () => {
      const withWorker: CommandWorkNode[] = [
        ...nodes,
        {
          id: 'sdk:root-session:w1',
          kind: 'agent',
          agentKind: 'sdk',
          parentId: 'root:session',
          label: 'Explore',
          providerId: null,
          state: 'running',
          agentId: 'w1',
          parentSessionId: 'root-session',
        },
      ];
      projection.set({ nodes: withWorker, edges: [] });
      store.setProjection('root:session', withWorker, []);
      const { fixture, dock, settle, displayTab } = mountPage();
      const page = fixture.componentInstance;
      publish('root-tab', 'surface-a');
      publish('root-tab', 'surface-b');
      settle();
      expect(
        displayTab().querySelector('.tab-badge')?.textContent?.trim(),
      ).toBe('2');
      store.select('sdk:root-session:w1');
      settle();
      expect(page.railDockTabId()).toBeNull();
      expect(page.windowDockTabId()).toBe('root-tab');
      expect(displayTab().querySelector('.tab-badge')).toBeNull();
      // A user open while a worker is bound does not force its empty Display into view.
      dock.openArtifact('root-tab', 'artifact-1');
      settle();
      expect(page.activeTab()).toBe('live');
      // Published (or caught up) while the worker is bound: counted on reselect.
      publish('root-tab', 'surface-c');
      settle();
      store.select('root:session');
      settle();
      expect(
        displayTab().querySelector('.tab-badge')?.textContent?.trim(),
      ).toBe('3');
      fixture.destroy();
    });

    it('reports 0 on the first sighting of a tab and seeds its seen keys', () => {
      const withChild: CommandWorkNode[] = [
        nodes[0],
        { ...nodes[1], tabId: 'child-tab' },
      ];
      projection.set({ nodes: withChild, edges: [] });
      store.setProjection('root:session', withChild, []);
      const { fixture, settle, displayTab } = mountPage();
      publish('child-tab', 'surface-a');
      settle();
      store.select('child:one');
      settle();
      expect(fixture.componentInstance.railDockTabId()).toBe('child-tab');
      expect(displayTab().querySelector('.tab-badge')).toBeNull();
      fixture.componentInstance.activeTab.set('display');
      settle();
      const display = fixture.debugElement.query(
        By.directive(RailDisplayStubComponent),
      ).componentInstance as RailDisplayStubComponent;
      expect(display.seenKeys().size).toBe(1);
      fixture.destroy();
    });

    const displayStub = (
      fixture: ComponentFixture<CommandCenterPageComponent>,
    ): RailDisplayStubComponent =>
      fixture.debugElement.query(By.directive(RailDisplayStubComponent))
        .componentInstance as RailDisplayStubComponent;

    it('ends a Display visit left by selecting a worker, so no stale "New" chips (RR-01)', () => {
      const withWorker: CommandWorkNode[] = [
        ...nodes,
        {
          id: 'sdk:root-session:w1',
          kind: 'agent',
          agentKind: 'sdk',
          parentId: 'root:session',
          label: 'Explore',
          providerId: null,
          state: 'running',
          agentId: 'w1',
          parentSessionId: 'root-session',
        },
      ];
      projection.set({ nodes: withWorker, edges: [] });
      store.setProjection('root:session', withWorker, []);
      const { fixture, settle, displayTab } = mountPage();
      publish('root-tab', 'surface-a');
      publish('root-tab', 'surface-b');
      settle();
      fixture.componentInstance.activeTab.set('display');
      settle();
      expect(displayStub(fixture).seenKeys().size).toBe(0);
      store.select('sdk:root-session:w1');
      settle();
      store.select('root:session');
      settle();
      expect(fixture.componentInstance.activeTab()).toBe('display');
      expect(displayStub(fixture).seenKeys().size).toBe(2);
      // Only what was published after the visit is new.
      store.select('sdk:root-session:w1');
      settle();
      publish('root-tab', 'surface-c');
      settle();
      store.select('root:session');
      settle();
      expect(displayStub(fixture).seenKeys().size).toBe(2);
      expect(displayTab().querySelector('.tab-badge')).toBeNull();
      fixture.destroy();
    });

    it('ends a Display visit left by selecting a child, so no stale "New" chips (RR-01)', () => {
      const withChild: CommandWorkNode[] = [
        nodes[0],
        { ...nodes[1], tabId: 'child-tab' },
      ];
      projection.set({ nodes: withChild, edges: [] });
      store.setProjection('root:session', withChild, []);
      const { fixture, settle } = mountPage();
      publish('root-tab', 'surface-a');
      settle();
      fixture.componentInstance.activeTab.set('display');
      settle();
      expect(displayStub(fixture).seenKeys().size).toBe(0);
      store.select('child:one');
      settle();
      expect(fixture.componentInstance.railDockTabId()).toBe('child-tab');
      store.select('root:session');
      settle();
      expect(displayStub(fixture).tabId()).toBe('root-tab');
      expect(displayStub(fixture).seenKeys().has('artifact:surface-a')).toBe(
        true,
      );
      fixture.destroy();
    });

    it('moves the Display window off a closed tab to the open root, else none (RR-02)', () => {
      const withChild: CommandWorkNode[] = [
        nodes[0],
        { ...nodes[1], tabId: 'child-tab' },
      ];
      projection.set({ nodes: withChild, edges: [] });
      store.setProjection('root:session', withChild, []);
      const { fixture, settle } = mountPage();
      const page = fixture.componentInstance;
      expect(page.windowDockTabId()).toBe('root-tab');
      store.select('child:one');
      settle();
      expect(page.windowDockTabId()).toBe('child-tab');
      tabs.set([{ id: 'root-tab' }]);
      settle();
      expect(page.railBinding()).toMatchObject({
        kind: 'none',
        reason: 'ended',
      });
      expect(page.windowDockTabId()).toBe('root-tab');
      tabs.set([]);
      settle();
      expect(page.windowDockTabId()).toBeNull();
      fixture.destroy();
    });

    it('forgets the dock state of a closed chat tab', () => {
      const { fixture, dock, settle } = mountPage();
      const forget = jest.spyOn(dock, 'forgetTab');
      tabs.set([{ id: 'root-tab' }]);
      settle();
      expect(forget).toHaveBeenCalledTimes(1);
      expect(forget).toHaveBeenCalledWith('child-tab');
      fixture.destroy();
    });

    it('keeps the dock state of a tab still open in another workspace', () => {
      const { fixture, dock, settle } = mountPage();
      const forget = jest.spyOn(dock, 'forgetTab');
      otherWorkspaceTabIds.add('child-tab');
      tabs.set([{ id: 'root-tab' }]);
      settle();
      expect(forget).not.toHaveBeenCalled();
      otherWorkspaceTabIds.clear();
      fixture.destroy();
    });
  });
});

describe('CommandCenterPageComponent new Electron session', () => {
  it('supplies the canvas with the provisional root when starting and replacing a session', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
        {
          provide: MODEL_REFRESH_CONTROL,
          useValue: { refreshModels: jest.fn(async () => undefined) },
        },
        ArtifactStore,
        TabManagerService,
      ],
    });
    const electron = jest
      .spyOn(VSCodeService.prototype, 'isElectron', 'get')
      .mockReturnValue(true);
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = jest.fn().mockReturnValue({
      matches: false,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    });
    // jsdom has no layout. Give the scene enough space for the reserved root.
    const stageWidth = jest
      .spyOn(Element.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: Element) {
        return this.matches('[aria-label="Command Center scene"]') ? 900 : 0;
      });
    const stageHeight = jest
      .spyOn(Element.prototype, 'clientHeight', 'get')
      .mockImplementation(function (this: Element) {
        return this.matches('[aria-label="Command Center scene"]') ? 560 : 0;
      });
    const context = Object.assign({} as CanvasRenderingContext2D, {
      setTransform: jest.fn(),
      clearRect: jest.fn(),
      setLineDash: jest.fn(),
      drawImage: jest.fn(),
      beginPath: jest.fn(),
      arc: jest.fn(),
      fill: jest.fn(),
      stroke: jest.fn(),
    });
    const getContext = jest
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context);
    const snapshot = jest.spyOn(CommandSceneRenderer.prototype, 'setSnapshot');
    const createSprite = jest
      .spyOn(SpriteCache.prototype, 'get')
      .mockImplementation(() => document.createElement('canvas'));
    const createHalo = jest
      .spyOn(SpriteCache.prototype, 'getVoiceHalo')
      .mockImplementation(() => document.createElement('canvas'));
    try {
      const tabManager = TestBed.inject(TabManagerService);
      tabManager.switchWorkspace('/new-command-center-test');
      const fixture = TestBed.createComponent(CommandCenterPageComponent);
      fixture.detectChanges();
      const host: HTMLElement = fixture.nativeElement;
      const startButton = Array.from(host.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'New session',
      );
      expect(startButton).toBeDefined();
      startButton?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const firstId = fixture.componentInstance.page.store.markedTabId();
      expect(firstId).toBeTruthy();
      expect(host.querySelector('canvas')).not.toBeNull();
      expect(snapshot.mock.lastCall?.[0].layout.nodes[0]?.node.id).toBe(
        `root:${firstId}`,
      );
      const closeButton = host.querySelector<HTMLButtonElement>(
        'ptah-command-dock [data-testid="dock-close-session"]',
      );
      expect(closeButton).not.toBeNull();
      closeButton?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const nextButton = Array.from(host.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'New session',
      );
      expect(nextButton).toBeDefined();
      nextButton?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      const nextId = fixture.componentInstance.page.store.markedTabId();
      expect(nextId).toBeTruthy();
      expect(nextId).not.toBe(firstId);
      expect(snapshot.mock.lastCall?.[0].layout.nodes[0]?.node.id).toBe(
        `root:${nextId}`,
      );
      fixture.destroy();
    } finally {
      electron.mockRestore();
      window.matchMedia = originalMatchMedia;
      stageWidth.mockRestore();
      stageHeight.mockRestore();
      getContext.mockRestore();
      snapshot.mockRestore();
      createSprite.mockRestore();
      createHalo.mockRestore();
    }
  });
});
