import { Component, computed, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { jest } from '@jest/globals';
import type { PermissionRequest } from '@ptah-extension/shared';
import {
  ChatMessageHandler,
  ChatStore,
  MessageSenderService,
} from '@ptah-extension/chat';
import { StreamRouter } from '@ptah-extension/chat-routing';
import {
  CommandCenterRecordsService,
  CommandCenterSendLockService,
  ConversationRegistry,
  TabSessionBinding,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  ClaudeRpcService,
  ModelStateService,
  EffortStateService,
  PtahCliStateService,
  AuthStateService,
  SURFACE_ACTIVE,
} from '@ptah-extension/core';
import {
  SessionManager,
  StreamingHandlerService,
  AgentMonitorStore,
  QUEUED_STREAMING_STATE,
  type MonitoredAgent,
} from '@ptah-extension/chat-streaming';
import { CommandCenterPageComponent } from '../components/command-center-page.component';
import { CommandCenterProjectionSource } from '../components/command-center-projection.source';
import type {
  ProjectionInput,
  ProjectionResult,
} from '../model/work-projection';
import { CommandSceneComponent } from '../scene/command-scene.component';
import {
  RAIL_STUB_OVERRIDE,
  railStubProviders,
} from '../components/command-rail.testing';

@Component({
  selector: 'ptah-command-scene',
  standalone: true,
  template: '<canvas></canvas>',
})
export class SceneStubComponent {
  public readonly projection = input.required<ProjectionResult>();
  public readonly selectedId = input<string | null>(null);
  public readonly plateHoverId = input<string | null>(null);
  public readonly focusedId = input<string | null>(null);
  public readonly pinnedId = input<string | null>(null);
  public readonly theme = input('dark');
  public readonly voiceState = input('idle');
  public readonly inputLevel = input(0);
  public readonly outputLevel = input(0);
  public readonly reservedTop = input(72);
  public readonly reservedBottom = input(62);
  public readonly selection = output<string>();
  public readonly hoveredNodeId = output<string | null>();
  public readonly canvasUnavailable = output<boolean>();
  public readonly setOverlayLabels = jest.fn();
  public readonly setCardAnchor = jest.fn();
  public readonly layout = signal({
    // Integration tests exercise the work list; empty scene nodes keep the overlay hidden.
    nodes: [],
    overflowCompleted: 0,
    overflowOther: 0,
  });
}

/** The host's answer to the provider check: both engines are local and ready. */
export const LOCAL_PROVIDER_CONFIG_ANSWER = {
  success: true,
  data: {
    ok: true,
    config: {
      sttProvider: 'local',
      ttsProvider: 'local',
      local: { sttDownloaded: true, ttsDownloaded: true },
      elevenlabs: { apiKeyConfigured: false },
    },
  },
};

export function createHarness(
  options: { realProjectionSource?: boolean; realSender?: boolean } = {},
) {
  const tabs = signal([root]);
  const questions = signal<readonly Question[]>([]);
  const recordWriteFailure = signal(null);
  const pulses = signal<
    {
      tabId: string;
      seq: number;
      classification: 'success' | 'error';
      lastAssistantMessage?: string;
    }[]
  >([]);
  const lastTerminalPulseByTab = computed(
    () => new Map(pulses().map((pulse) => [pulse.tabId, pulse] as const)),
  );
  const visibleTabIds = signal<ReadonlySet<string>>(new Set());
  const holds = new Map<string, number>();
  const closed = new Set<Parameters<TabManagerService['onTabClosed']>[0]>();
  const tabService = {
    onTabClosed(listener: Parameters<TabManagerService['onTabClosed']>[0]) {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    activeWorkspacePath: '/repo',
    activeWorkspacePath$: signal<string | null>('/repo'),
    tabs,
    activeTabId: () => tabs()[0]?.id ?? null,
    visibleTabIds,
    streamingTabIds: jest.fn(() => new Set<string>()),
    removedWorkspace$: jest.fn(() => null),
    isTabStreaming: () => false,
    markResuming: jest.fn(),
    markLoaded: jest.fn(),
    markTabIdle: jest.fn(),
    markStreaming: jest.fn(),
    setCommandCenterRolePending: jest.fn(),
    setMessages: jest.fn((id: string, messages: unknown[]) =>
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === id
            ? { ...tab, messages: messages as typeof tab.messages }
            : tab,
        ),
      ),
    ),
    setCommandCenterHandsOn: (id: string, enabled: boolean) =>
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === id ? { ...tab, commandCenterHandsOn: enabled } : tab,
        ),
      ),
    createAbortController: () => new AbortController().signal,
    getAbortSignal: () => undefined,
    applyNewConversationStreaming: jest.fn(),
    markTabStreaming: jest.fn(),
    consumeFirstMessagePreamble: jest.fn(),
    appendUserMessageAndResetStreaming: jest.fn(),
    registerVisibleTab: jest.fn((id: string) => {
      holds.set(id, (holds.get(id) ?? 0) + 1);
      visibleTabIds.set(new Set(holds.keys()));
    }),
    unregisterVisibleTab: jest.fn((id: string) => {
      const count = holds.get(id) ?? 0;
      if (count > 1) holds.set(id, count - 1);
      else holds.delete(id);
      visibleTabIds.set(new Set(holds.keys()));
    }),
    terminalTurnPulses: pulses,
    lastTerminalPulseByTab,
    backgroundTabsRevision: signal(0),
    findTabByIdAcrossWorkspaces: (id: string) => {
      const tab = tabs().find((candidate) => candidate.id === id);
      return tab ? { tab, workspacePath: '/repo' } : null;
    },
    commandCenterRecordWriteFailure: recordWriteFailure,
    switchTab: jest.fn(),
    createCommandCenterTab: jest.fn(() => root.id),
    attachSession: jest.fn(),
    findTabBySessionId: jest.fn(() => null),
  };
  const records = {
    readActiveTabId: jest.fn(() => root.id),
    readLastSession: jest.fn(),
    readRunManifests: jest.fn((): object[] => []),
    readRunManifestRootIds: jest.fn((): string[] => []),
  };
  const agents = signal<MonitoredAgent[]>([]);
  const subagents = signal(new Map());
  const monitor = { agents, subagents };
  const rpc = {
    call: jest.fn(
      async (
        _method: string,
        _params: unknown,
      ): Promise<{
        success: boolean;
        data: unknown;
      }> => ({ success: true, data: null }),
    ),
  };
  const sender = {
    send: jest.fn(async (_content: string, _options?: object) => ({
      success: true,
    })),
  };
  const chat = {
    questionRequests: questions,
    permissionRequests: signal<readonly PermissionRequest[]>([]),
    sessions: signal([]),
    organizationAvailable: signal(false),
    switchSession: jest.fn(async () => undefined),
    handleQuestionResponse: jest.fn(),
    handlePermissionResponse: jest.fn(),
  };
  const projectionInput = signal<ProjectionInput>({
    rootTabId: root.id,
    rootSessionId: root.claudeSessionId,
    children: [],
    persistedChildren: [],
    agents: [],
  });
  // The chat layer holds back the state of a tab on another surface; this is its queue.
  const queuedRevision = signal(0);
  const queuedStates = new Map<string, unknown>();
  const queued = (tabId: string, state: unknown) => {
    queuedStates.set(tabId, state);
    queuedRevision.update((revision) => revision + 1);
  };
  TestBed.configureTestingModule({
    imports: [CommandCenterPageComponent],
    providers: [
      CommandCenterSendLockService,
      {
        provide: QUEUED_STREAMING_STATE,
        useValue: {
          queuedRevision,
          queuedState: (tabId: string) => queuedStates.get(tabId),
        },
      },
      ...(options.realProjectionSource
        ? []
        : [
            {
              provide: CommandCenterProjectionSource,
              useValue: { input: jest.fn(() => projectionInput()) },
            },
          ]),
      { provide: TabManagerService, useValue: tabService },
      { provide: CommandCenterRecordsService, useValue: records },
      { provide: ClaudeRpcService, useValue: rpc },
      ...(options.realSender
        ? [
            MessageSenderService,
            { provide: SURFACE_ACTIVE, useValue: signal(true) },
            { provide: StreamRouter, useValue: {} },
            {
              provide: SessionManager,
              useValue: {
                clearNodeMaps: jest.fn(),
                setSessionId: jest.fn(),
                setStatus: jest.fn(),
              },
            },
            {
              provide: StreamingHandlerService,
              useValue: {
                recordUserPromptBoundary: jest.fn(),
                removeUserPromptBoundary: jest.fn(),
              },
            },
            {
              provide: ModelStateService,
              useValue: {
                currentModel: () => 'model',
                availableModels: () => [],
              },
            },
            {
              provide: EffortStateService,
              useValue: { currentEffort: () => undefined },
            },
            {
              provide: PtahCliStateService,
              useValue: { selectedAgentId: () => null },
            },
            { provide: ConversationRegistry, useValue: {} },
            {
              provide: TabSessionBinding,
              useValue: { conversationFor: () => null },
            },
            { provide: AuthStateService, useValue: {} },
          ]
        : [{ provide: MessageSenderService, useValue: sender }]),
      { provide: ChatStore, useValue: chat },
      { provide: AgentMonitorStore, useValue: monitor },
      ...railStubProviders(),
    ],
  });
  TestBed.overrideComponent(CommandCenterPageComponent, {
    remove: {
      imports: [CommandSceneComponent, ...RAIL_STUB_OVERRIDE.remove],
    },
    add: {
      imports: [SceneStubComponent, ...RAIL_STUB_OVERRIDE.add],
    },
  });
  const fixture = TestBed.createComponent(CommandCenterPageComponent);
  if (options.realSender) TestBed.inject(ChatMessageHandler);
  fixture.detectChanges();
  return {
    fixture,
    tabService,
    closed,
    tabs,
    questions,
    sender,
    rpc,
    projectionInput,
    chat,
    records,
    monitor,
    pulses,
    queued,
  };
}

interface Question {
  id: string;
  tabId: string;
  questions: {
    question: string;
    header: string;
    options: [];
    multiSelect: false;
  }[];
}

const root = {
  id: '22222222-2222-4222-8222-222222222222',
  claudeSessionId: '11111111-1111-4111-8111-111111111111',
  messages: [{}],
  hasLiveSession: false,
  commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 },
};
