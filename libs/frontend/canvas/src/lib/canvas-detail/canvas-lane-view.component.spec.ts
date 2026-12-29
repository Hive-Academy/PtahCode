import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Component, NO_ERRORS_SCHEMA, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideMarkdown } from 'ngx-markdown';
import {
  AgentCardComponent,
  AgentPermissionResponder,
  ChatStore,
  RAIL_MIN_CONTENT_WIDTH,
  SESSION_FOCUSED,
  SESSION_VISIBLE,
  SessionEmbedComponent,
  SubagentLaneComponent,
  TabManagerService,
  toLanePermissionRequest,
} from '@ptah-extension/chat';
import {
  PermissionRequestCardComponent,
  QuestionCardComponent,
} from '@ptah-extension/chat-ui';
import type { AgentPermissionRequest } from '@ptah-extension/shared';
import {
  AgentMonitorStore,
  ExecutionTreeBuilderService,
  BackgroundAgentStore,
  PermissionHandlerService,
  SubagentExecutionStore,
} from '@ptah-extension/chat-streaming';
import { CanvasLaneViewComponent } from './canvas-lane-view.component';
import {
  ClaudeRpcService,
  EffortStateService,
  FILE_LINK_OPENER,
  ModelStateService,
  SURFACE_ACTIVE,
} from '@ptah-extension/core';
import { CanvasDetailService } from './canvas-detail.service';
import { CanvasDetailTranscriptComponent } from './canvas-detail-transcript.component';
import { CanvasStore } from '../canvas.store';

@Component({
  selector: 'ptah-test-chat-view',
  standalone: true,
  template:
    '<button type="button" class="opener">Open agent</button><textarea aria-label="Draft"></textarea>',
})
class ChatViewStubComponent {}

describe('CanvasLaneViewComponent', () => {
  const agents = signal<any[]>([]);
  const subagents = signal(new Map<string, any>());
  const background = signal<any[]>([]);
  const permissionRequests = signal<any[]>([]);
  const questionRequests = signal<any[]>([]);
  const routingTargetRevision = signal(0);
  const questionTargetTabsFor = jest.fn((): readonly string[] => []);
  const isQuestionClaimedByWorkflow = jest.fn(() => false);
  const stopAgent = jest.fn().mockResolvedValue(undefined);
  const backgroundAgent = jest.fn().mockResolvedValue(undefined);
  const sendMessageToAgent = jest.fn().mockResolvedValue(true);
  const getPermissionForTool = jest.fn();
  const handlePermissionResponse = jest.fn();
  const toggleAgentExpanded = jest.fn();
  const respondLane = jest.fn((..._args: unknown[]) => true);
  const permissionBelongsToAgent = jest.fn(() => true);
  const handleQuestionResponse = jest.fn();
  const respondSession = jest.fn();
  const findTabByIdAcrossWorkspaces = jest.fn(() => null);
  const treeFor = jest.fn(() => []);
  const entries = signal(new Map());
  const retain = jest.fn();
  const release = jest.fn();
  const syncRecord = jest.fn();
  const ensureHistory = jest.fn().mockResolvedValue(undefined);
  const selectLaneFor = jest.fn();

  beforeEach(() => {
    agents.set([]);
    subagents.set(new Map());
    background.set([]);
    permissionRequests.set([]);
    questionRequests.set([]);
    routingTargetRevision.set(0);
    questionTargetTabsFor.mockReset().mockReturnValue([]);
    isQuestionClaimedByWorkflow.mockReset().mockReturnValue(false);
    stopAgent.mockClear();
    backgroundAgent.mockClear();
    sendMessageToAgent.mockClear();
    getPermissionForTool.mockReset();
    handlePermissionResponse.mockClear();
    toggleAgentExpanded.mockClear();
    respondLane.mockClear();
    permissionBelongsToAgent.mockReset().mockReturnValue(true);
    handleQuestionResponse.mockClear();
    respondSession.mockClear();
    findTabByIdAcrossWorkspaces.mockClear();
    treeFor.mockClear();
    retain.mockClear();
    release.mockClear();
    syncRecord.mockClear();
    ensureHistory.mockClear();
    entries.set(new Map());
    selectLaneFor.mockClear();
    TestBed.configureTestingModule({
      imports: [CanvasLaneViewComponent],
      providers: [
        provideMarkdown(),
        {
          provide: AgentMonitorStore,
          useValue: {
            agents,
            subagents,
            stopAgent,
            toggleAgentExpanded,
            subagentRpcError: signal(null),
            tick: signal(0),
            backgroundAgent,
            sendMessageToAgent,
            permissionBelongsToAgent,
          },
        },
        {
          provide: BackgroundAgentStore,
          useValue: {
            agents: background,
            isBackgroundAgent: jest.fn(() => false),
          },
        },
        {
          provide: PermissionHandlerService,
          useValue: { permissionRequests, questionRequests },
        },
        {
          provide: AgentPermissionResponder,
          useValue: { respondLane, respondSession },
        },
        { provide: ClaudeRpcService, useValue: {} },
        {
          provide: EffortStateService,
          useValue: { isLoaded: signal(false), currentEffort: signal(null) },
        },
        {
          provide: ModelStateService,
          useValue: { isLoaded: signal(false), currentModel: signal(null) },
        },
        {
          provide: ChatStore,
          useValue: { getPermissionForTool, handlePermissionResponse, questionRequests, handleQuestionResponse,
            routingTargetRevision, questionTargetTabsFor, isQuestionClaimedByWorkflow },
        },
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces,
            visibleTabIds: signal<ReadonlySet<string>>(new Set()),
            registerVisibleTab: jest.fn(),
            unregisterVisibleTab: jest.fn(),
            tabs: signal([]),
          },
        },
        {
          provide: ExecutionTreeBuilderService,
          useValue: { buildTree: () => [] },
        },
        {
          provide: SubagentExecutionStore,
          useValue: {
            entries,
            treeFor,
            retain,
            release,
            syncRecord,
            ensureHistory,
            refreshLiveHistory: jest.fn(),
            revisionFor: () => 0,
            entryFor: (key: string) => entries().get(key),
          },
        },
        { provide: CanvasDetailService, useValue: { selectLaneFor } },
        { provide: CanvasStore, useValue: { startBlockReason: jest.fn() } },
        { provide: SURFACE_ACTIVE, useValue: signal(true) },
        { provide: FILE_LINK_OPENER, useValue: { open: jest.fn() } },
      ],
    });
    TestBed.overrideComponent(CanvasLaneViewComponent, {
      set: {
        imports: [AgentCardComponent, NgTemplateOutlet],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    TestBed.overrideComponent(AgentCardComponent, {
      set: { template: '<span>CLI card</span>', imports: [], schemas: [NO_ERRORS_SCHEMA] },
    });
  });

  it('shows pending questions in a subagent lane only for its session', () => {
    subagents.set(new Map([['sub', { parentToolUseId: 'sub', parentSessionId: 'owner' }]]));
    questionRequests.set([
      { id: 'owned', sessionId: 'owner', questions: [] },
      { id: 'other', sessionId: 'elsewhere', questions: [] },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:sub');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('ptah-question-card')).toHaveLength(1);
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('ptah-question-card')).toHaveLength(0);
  });

  it('keeps pending questions in a capped area of their own that scrolls (PR 1512 review)', () => {
    subagents.set(new Map([['sub', { parentToolUseId: 'sub', parentSessionId: 'owner' }]]));
    questionRequests.set([{ id: 'owned', sessionId: 'owner', questions: [] }]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:sub');
    fixture.detectChanges();
    const area = fixture.nativeElement.querySelector('[data-testid="lane-pending-questions"]') as HTMLElement;
    expect(area.classList).toContain('overflow-y-auto');
    expect(area.classList).toContain('max-h-[45%]');
    expect(area.classList).toContain('shrink-0');
    expect(area.querySelectorAll('ptah-question-card')).toHaveLength(1);
  });

  it('uses late router targets and excludes workflow claims in a subagent lane', () => {
    subagents.set(new Map([['sub', { parentToolUseId: 'sub', parentSessionId: 'owner' }]]));
    questionRequests.set([{ id: 'routed', sessionId: 'stale', questions: [] }]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:sub');
    fixture.detectChanges();
    expect(fixture.componentInstance.pendingQuestions()).toEqual([]);
    questionTargetTabsFor.mockReturnValue(['tab']);
    routingTargetRevision.update(value => value + 1);
    expect(fixture.componentInstance.pendingQuestions().map(request => request.id)).toEqual(['routed']);
    questionTargetTabsFor.mockReturnValue([]);
    isQuestionClaimedByWorkflow.mockReturnValue(true);
    routingTargetRevision.update(value => value + 1);
    expect(fixture.componentInstance.pendingQuestions()).toEqual([]);
  });

  it('renders one card, expands it once, and destroys it on lane switch', () => {
    agents.set([
      {
        agentId: 'a',
        parentSessionId: 'owner',
        cli: 'Codex',
        expanded: false,
        permissionQueue: [],
      },
      {
        agentId: 'b',
        parentSessionId: 'owner',
        cli: 'Claude',
        expanded: true,
        permissionQueue: [],
      },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll('ptah-agent-card'),
    ).toHaveLength(1);
    const previousCard = fixture.nativeElement.querySelector('ptah-agent-card');
    expect(toggleAgentExpanded).toHaveBeenCalledWith('a');
    fixture.componentRef.setInput('laneKey', 'cli:b');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelectorAll('ptah-agent-card'),
    ).toHaveLength(1);
    expect(fixture.nativeElement.querySelector('ptah-agent-card')).not.toBe(
      previousCard,
    );
    expect(toggleAgentExpanded).not.toHaveBeenCalledWith('b');
  });

  it('renders the continue input under a CLI lane, but not under a sub-agent lane', () => {
    agents.set([
      {
        agentId: 'a',
        parentSessionId: 'owner',
        cli: 'Codex',
        status: 'completed',
        cliSessionId: 'cli-1',
        expanded: true,
        permissionQueue: [],
      },
    ]);
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            status: 'completed',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    const card = fixture.nativeElement.querySelector('ptah-agent-card');
    const input = fixture.nativeElement.querySelector(
      'ptah-agent-continue-input',
    );
    expect(input).not.toBeNull();
    expect(fixture.nativeElement.querySelectorAll('ptah-agent-continue-input')).toHaveLength(1);
    // The main chat shell (TASK_2026_717 D3): the chrome panel, the session
    // layout, and the composer in the centered column.
    const cliPanel = card?.closest('[data-testid="lane-panel"]');
    expect(cliPanel?.getAttribute('data-glass-surface')).toBe('chrome');
    // The panel does not scroll; the transcript region does, and the composer
    // sits below it, so transcript rows never pass under the composer (B1).
    expect(cliPanel?.classList.contains('overflow-y-auto')).toBe(false);
    // The panel fills the lane block (flex-1, not h-full plus padding) and clips.
    expect(cliPanel?.classList.contains('flex-1')).toBe(true);
    expect(cliPanel?.classList.contains('h-full')).toBe(false);
    expect(cliPanel?.classList.contains('overflow-hidden')).toBe(true);
    const layout = cliPanel?.firstElementChild;
    expect(layout?.tagName).toBe('PTAH-CHAT-SESSION-LAYOUT');
    const scroller = card?.parentElement;
    expect(scroller?.hasAttribute('sessionTranscript')).toBe(true);
    expect(scroller?.classList.contains('overflow-y-auto')).toBe(true);
    expect(scroller?.parentElement).toBe(layout);
    const composerSlot = input?.parentElement;
    expect(composerSlot?.hasAttribute('sessionComposer')).toBe(true);
    expect(composerSlot?.parentElement).toBe(layout);
    expect(scroller?.contains(input)).toBe(false);
    expect(scroller?.classList.contains('compact:min-w-0')).toBe(true);
    expect(scroller?.classList.contains('flex-1')).toBe(true);
    expect(composerSlot?.classList.contains('compact:w-full')).toBe(true);
    expect(
      composerSlot?.classList.contains(
        'compact:pb-[env(safe-area-inset-bottom,0px)]',
      ),
    ).toBe(true);
    expect(
      composerSlot?.classList.contains(
        'compact:[&_textarea]:!max-h-[clamp(60px,20dvh,96px)]',
      ),
    ).toBe(true);
    for (const utility of [
      'compact:[&_.ptah-composer-toolbar]:flex-wrap',
      'compact:[&_.ptah-composer-toolbar-end]:ml-auto',
      "compact:[&_[role='group']]:h-auto",
    ]) {
      expect(composerSlot?.classList.contains(utility)).toBe(true);
    }
    expect(input?.classList.contains('mx-auto')).toBe(true);
    expect(input?.classList.contains('w-[calc(100cqw-1.5rem)]')).toBe(true);
    expect(input?.classList.contains('sticky')).toBe(false);
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-agent-continue-input'),
    ).toBeNull();
    const subLane = fixture.nativeElement.querySelector('ptah-subagent-lane');
    expect(subLane?.parentElement?.tagName).toBe('PTAH-CHAT-SESSION-LAYOUT');
    // M4: the sub-agent lane panel does not scroll either; the lane scrolls
    // its own transcript and keeps its composer below it.
    expect(subLane?.parentElement?.classList.contains('!flex-none')).toBe(false);
    expect(subLane?.parentElement?.classList.contains('min-h-full')).toBe(false);
    expect(subLane?.classList.contains('min-h-0')).toBe(true);
    expect(subLane?.classList.contains('flex-1')).toBe(true);
    expect(
      subLane?.closest('[data-testid="lane-panel"]')?.classList.contains('overflow-y-auto'),
    ).toBe(false);
    expect(
      subLane
        ?.closest('[data-testid="lane-panel"]')
        ?.getAttribute('data-glass-surface'),
    ).toBe('chrome');
  });

  it('keeps the lane subtree for unrelated input changes and replaces it on lane switch', () => {
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    const lane = fixture.nativeElement.querySelector('.rail-lane-enter');
    expect(lane).not.toBeNull();

    fixture.componentRef.setInput('paneFocused', false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rail-lane-enter')).toBe(lane);

    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.rail-lane-enter')).not.toBe(
      lane,
    );
  });

  it('bounds only the orchestrator host and keeps other lane hosts scrollable', () => {
    agents.set([
      {
        agentId: 'a',
        parentSessionId: 'owner',
        permissionQueue: [],
        expanded: true,
      },
    ]);
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            agentId: 'sub',
            status: 'running',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const panel = host.querySelector('[role="tabpanel"]') as HTMLElement;
    const transcript = panel.querySelector('ptah-canvas-detail-transcript')
      ?.parentElement as HTMLElement;
    expect(host.classList).toContain('overflow-hidden');
    expect(host.classList).not.toContain('overflow-auto');
    expect(panel.classList).toContain('flex');
    expect(panel.classList).toContain('flex-col');
    expect(transcript.classList).toContain('min-h-0');
    expect(transcript.classList).toContain('flex-1');
    // The empty lane block must not take the transcript's height.
    expect(panel.querySelector('.rail-lane-enter')?.classList).toContain(
      'hidden',
    );

    for (const key of ['cli:a', 'sub:task-tool', 'bg:task-tool']) {
      fixture.componentRef.setInput('laneKey', key);
      fixture.detectChanges();
      // One scroll container: the host never scrolls for a lane either, so
      // the panel cannot grow a second, outer scrollbar.
      expect(host.classList).toContain('overflow-hidden');
      expect(host.classList).not.toContain('overflow-auto');
      expect(panel.classList).toContain('flex');
      const block = panel.querySelector('.rail-lane-enter') as HTMLElement;
      expect(block.classList).toContain('flex-1');
      expect(block.classList).toContain('min-h-0');
      expect(block.classList).not.toContain('h-full');
      expect(transcript.classList).toContain('hidden');
      expect(panel.querySelector('.rail-lane-enter')?.classList).not.toContain(
        'hidden',
      );
    }
    subagents.set(new Map());
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedKind()).toBe('orchestrator');
    expect(host.classList).toContain('overflow-hidden');
    expect(host.classList).not.toContain('overflow-auto');
    expect(panel.classList).toContain('flex');
    expect(transcript.classList).not.toContain('hidden');
  });

  it('does not reopen a CLI lane after its user collapses it', () => {
    const agent = {
      agentId: 'a',
      parentSessionId: 'owner',
      cli: 'Codex',
      expanded: false,
      permissionQueue: [],
    };
    agents.set([agent]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(toggleAgentExpanded).toHaveBeenCalledTimes(1);
    agents.set([{ ...agent, expanded: true }]);
    fixture.detectChanges();
    agents.set([{ ...agent, expanded: false }]);
    fixture.detectChanges();
    expect(toggleAgentExpanded).toHaveBeenCalledTimes(1);
  });

  it('expands the same CLI lane again after switching away and re-selecting it', () => {
    const agent = {
      agentId: 'a',
      parentSessionId: 'owner',
      cli: 'Codex',
      expanded: false,
      permissionQueue: [],
    };
    agents.set([agent]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(toggleAgentExpanded).toHaveBeenCalledTimes(1);
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(toggleAgentExpanded).toHaveBeenCalledTimes(2);
  });

  /** Render the lane prompts with main chat's real permission and question cards. */
  function useRealPromptCards(): void {
    TestBed.overrideComponent(CanvasLaneViewComponent, {
      set: {
        imports: [
          AgentCardComponent,
          NgTemplateOutlet,
          PermissionRequestCardComponent,
          QuestionCardComponent,
        ],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
  }

  function lanePermission(
    agentId: string,
    overrides: Partial<AgentPermissionRequest> = {},
  ): AgentPermissionRequest {
    return {
      requestId: 'r',
      agentId,
      parentSessionId: 'owner',
      laneGeneration: '2026-11-24T10:00:00.000Z',
      kind: 'write',
      toolName: 'Write',
      toolArgs: '{"file_path":"src/a.ts"}',
      description: 'Write src/a.ts',
      timestamp: 1,
      timeoutAt: 0,
      ...overrides,
    };
  }

  it('answers a CLI lane approval through the main chat card and the owner responder', () => {
    useRealPromptCards();
    agents.set([
      {
        agentId: 'a',
        parentSessionId: 'owner',
        cli: 'codex',
        displayName: 'Codex lane',
        expanded: true,
        permissionQueue: [lanePermission('a')],
      },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    const cards = fixture.nativeElement.querySelectorAll(
      'ptah-permission-request-card',
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Codex lane');
    expect(
      fixture.nativeElement.querySelector('[data-testid="lane-prompts"]')
        .textContent,
    ).toContain('Waiting for you');
    (
      cards[0].querySelector(
        '[aria-label="Allow this request once"]',
      ) as HTMLButtonElement
    ).click();
    expect(respondLane).toHaveBeenCalledWith(
      'a',
      'r',
      'allow',
      undefined,
      undefined,
      expect.any(Function),
    );
  });

  it('renders a Copilot-origin lane approval with the same card (Req 5.7)', () => {
    useRealPromptCards();
    const copilotRequest = lanePermission('cp', {
      requestId: 'copilot-r',
      kind: 'shell',
      toolName: 'shell',
      toolArgs: '{"command":"npm test"}',
      description: 'Run npm test',
    });
    agents.set([
      {
        agentId: 'cp',
        parentSessionId: 'owner',
        cli: 'copilot',
        displayName: 'Copilot',
        expanded: true,
        permissionQueue: [copilotRequest],
      },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:cp');
    fixture.detectChanges();
    const card = fixture.debugElement.query(
      By.directive(PermissionRequestCardComponent),
    );
    expect(card).not.toBeNull();
    const instance = card.componentInstance as PermissionRequestCardComponent;
    expect(instance.request()).toEqual(toLanePermissionRequest(copilotRequest));
    expect(instance.laneLabel()).toBe('Copilot');
    (
      card.nativeElement.querySelector(
        '[aria-label="Deny this request and stop execution"]',
      ) as HTMLButtonElement
    ).click();
    expect(respondLane).toHaveBeenCalledWith(
      'cp',
      'copilot-r',
      'deny',
      undefined,
      undefined,
      expect.any(Function),
    );
  });

  it('shows a lane question only in the lane that asked it', () => {
    useRealPromptCards();
    agents.set([
      { agentId: 'a', parentSessionId: 'owner', cli: 'codex', expanded: true, permissionQueue: [] },
      { agentId: 'b', parentSessionId: 'owner', cli: 'gemini', expanded: true, permissionQueue: [] },
    ]);
    subagents.set(new Map([['sub', { parentToolUseId: 'sub', parentSessionId: 'owner' }]]));
    // Routed to this tab, so only the lane filter keeps it out of other lanes.
    questionTargetTabsFor.mockReturnValue(['tab']);
    questionRequests.set([
      {
        id: 'qa',
        toolName: 'AskUserQuestion',
        agentId: 'a',
        sessionId: 'owner',
        timestamp: 1,
        timeoutAt: 0,
        questions: [
          {
            question: 'Which file?',
            header: 'File',
            multiSelect: false,
            options: [
              { label: 'a.ts', description: '' },
              { label: 'b.ts', description: '' },
            ],
          },
        ],
      },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:b');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('ptah-question-card')).toHaveLength(0);
    expect(fixture.nativeElement.textContent).not.toContain('Which file?');

    fixture.componentRef.setInput('laneKey', 'sub:sub');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelectorAll('ptah-question-card')).toHaveLength(0);

    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    const cards = fixture.nativeElement.querySelectorAll('ptah-question-card');
    expect(cards).toHaveLength(1);
    expect(cards[0].textContent).toContain('Which file?');
  });

  it('does not show a foreign or unresolved agent', () => {
    agents.set([
      {
        agentId: 'a',
        parentSessionId: 'other',
        cli: 'Codex',
        expanded: true,
        permissionQueue: [],
      },
    ]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'cli:a');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('ptah-agent-card')).toBeNull();
  });

  it('leaves sub-agent permissions to the inline bubble without requesting a transcript', () => {
    const sub = {
      parentToolUseId: 'task-tool',
      parentSessionId: 'owner',
      agentId: 'sub',
      status: 'running',
    };
    subagents.set(new Map([['task-tool', sub]]));
    const request = {
      id: 'permission',
      toolName: 'Write',
      agentToolCallId: 'task-tool',
      sessionId: 'owner',
    };
    permissionRequests.set([request]);
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('[aria-label="Permission request"]'),
    ).toBeNull();
    expect(respondSession).not.toHaveBeenCalled();
    subagents.set(new Map([['task-tool', { ...sub, progress: 1 }]]));
    fixture.detectChanges();
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
  });

  describe('back() focus target', () => {
    async function backTo(markup: string): Promise<HTMLElement> {
      const fixture = TestBed.createComponent(CanvasLaneViewComponent);
      fixture.componentRef.setInput('tabId', 'tab');
      fixture.componentRef.setInput('sessionId', 'owner');
      fixture.componentRef.setInput('laneKey', 'orchestrator');
      fixture.detectChanges();
      const transcript = fixture.nativeElement.querySelector(
        'ptah-canvas-detail-transcript',
      ) as HTMLElement;
      // The real transcript host is focusable (`tabindex="-1"`); this spec renders a stub.
      transcript.tabIndex = -1;
      transcript.innerHTML = markup;
      fixture.componentInstance.back();
      fixture.detectChanges();
      await fixture.whenStable();
      return document.activeElement as HTMLElement;
    }

    it('focuses the chat box of a plain transcript', async () => {
      const focused = await backTo('<textarea id="chat"></textarea>');
      expect(focused.id).toBe('chat');
    });

    it('skips the fields of the project page and focuses the chat box', async () => {
      const focused = await backTo(
        '<ptah-project-page-host>' +
          '<ptah-project-page><textarea id="answer"></textarea>' +
          '<div contenteditable="true" id="edit"></div></ptah-project-page>' +
          '<ptah-session-embed><textarea id="chat"></textarea></ptah-session-embed>' +
          '</ptah-project-page-host>',
      );
      expect(focused.id).toBe('chat');
    });

    it('focuses the transcript itself when only page fields exist', async () => {
      const focused = await backTo(
        '<ptah-project-page-host><ptah-project-page><textarea id="answer"></textarea></ptah-project-page></ptah-project-page-host>',
      );
      expect(focused.id).not.toBe('answer');
      expect(focused.tagName.toLowerCase()).toBe('ptah-canvas-detail-transcript');
    });
  });

  it('opens the store-backed lane and returns to the orchestrator on Escape', () => {
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            agentId: 'sub',
            status: 'completed',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-subagent-lane'),
    ).not.toBeNull();
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
    fixture.nativeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(selectLaneFor).toHaveBeenCalledWith('tab', 'orchestrator');
  });

  it('opens a backgrounded agent through the same store-backed lane', () => {
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            agentId: 'sub',
            status: 'background',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'bg:task-tool');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-subagent-lane'),
    ).not.toBeNull();
  });

  it('keeps the same sub-agent lane open when its record becomes backgrounded', () => {
    const sub = {
      parentToolUseId: 'task-tool',
      parentSessionId: 'owner',
      agentId: 'sub',
      status: 'running',
    };
    subagents.set(new Map([['task-tool', sub]]));
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    subagents.set(new Map([['task-tool', { ...sub, status: 'background' }]]));
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedKind()).toBe('subagent');
    expect(
      fixture.nativeElement.querySelector('ptah-subagent-lane'),
    ).not.toBeNull();
  });

  it('keeps the migrated background lane open and labels it with the background tab', () => {
    const sub = {
      parentToolUseId: 'task-tool',
      parentSessionId: 'owner',
      agentId: 'sub',
      status: 'running',
    };
    subagents.set(new Map([['task-tool', sub]]));
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    subagents.set(new Map([['task-tool', { ...sub, status: 'background' }]]));
    fixture.componentRef.setInput('laneKey', 'bg:task-tool');
    fixture.detectChanges();
    expect(fixture.componentInstance.selectedKind()).toBe('background');
    expect(
      fixture.nativeElement
        .querySelector('[role="tabpanel"]')
        ?.getAttribute('aria-labelledby'),
    ).toBe('canvas-lane-panel-tab-bg:task-tool');
  });

  it('opens a nested subagent by its lane key without walking the main tree', () => {
    subagents.set(
      new Map([
        [
          'nested',
          {
            parentToolUseId: 'nested',
            parentSessionId: 'owner',
            agentId: 'child',
            status: 'running',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:nested');
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector('ptah-subagent-lane'),
    ).not.toBeNull();
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
  });

  it('keeps one transcript and draft while covering it, and focuses the lane then restores the opener', async () => {
    TestBed.overrideComponent(CanvasLaneViewComponent, {
      set: {
        imports: [
          AgentCardComponent,
          NgTemplateOutlet,
          CanvasDetailTranscriptComponent,
        ],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    TestBed.overrideComponent(SessionEmbedComponent, {
      set: {
        template: '<ptah-test-chat-view />',
        imports: [ChatViewStubComponent],
      },
    });
    const sub = {
      parentToolUseId: 'task-tool',
      parentSessionId: 'owner',
      agentId: 'sub',
      status: 'running',
    };
    subagents.set(new Map([['task-tool', sub]]));
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.detectChanges();
    const transcript = fixture.debugElement.query(
      By.directive(CanvasDetailTranscriptComponent),
    );
    fixture.componentRef.setInput('paneFocused', false);
    fixture.componentRef.setInput('splitDisplayed', true);
    fixture.detectChanges();
    expect(
      transcript.componentInstance.childInjector.get(SESSION_VISIBLE)(),
    ).toBe(true);
    expect(
      transcript.componentInstance.childInjector.get(SESSION_FOCUSED)(),
    ).toBe(false);
    expect(
      transcript.componentInstance.childInjector.get(RAIL_MIN_CONTENT_WIDTH)(),
    ).toBe(360);
    fixture.componentRef.setInput('paneFocused', true);
    fixture.detectChanges();
    const chatView = fixture.debugElement.query(
      By.directive(ChatViewStubComponent),
    ).componentInstance;
    const opener = fixture.nativeElement.querySelector(
      '.opener',
    ) as HTMLButtonElement;
    const draft = fixture.nativeElement.querySelector(
      'textarea',
    ) as HTMLTextAreaElement;
    draft.value = 'keep this draft';
    opener.focus();
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      fixture.debugElement.query(By.directive(CanvasDetailTranscriptComponent))
        .componentInstance,
    ).toBe(transcript.componentInstance);
    expect(
      fixture.debugElement.query(By.directive(ChatViewStubComponent))
        .componentInstance,
    ).toBe(chatView);
    expect(
      transcript.componentInstance.childInjector.get(SESSION_VISIBLE)(),
    ).toBe(false);
    expect(
      transcript.componentInstance.childInjector.get(SESSION_FOCUSED)(),
    ).toBe(false);
    expect(
      transcript.componentInstance.childInjector.get(SURFACE_ACTIVE)(),
    ).toBe(false);
    const panel = fixture.nativeElement.querySelector(
      '[role="tabpanel"]',
    ) as HTMLElement;
    expect(document.activeElement).toBe(panel);
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    expect(fixture.nativeElement.querySelector('textarea')).toBe(draft);
    expect(
      fixture.debugElement.query(By.directive(ChatViewStubComponent))
        .componentInstance,
    ).toBe(chatView);
    expect(draft.value).toBe('keep this draft');
    expect(
      transcript.componentInstance.childInjector.get(SESSION_VISIBLE)(),
    ).toBe(true);
    expect(selectLaneFor).toHaveBeenCalledWith('tab', 'orchestrator');
    selectLaneFor.mockClear();
    opener.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(selectLaneFor).not.toHaveBeenCalled();
    opener.focus();
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    await fixture.whenStable();
    const editor = document.createElement('textarea');
    fixture.nativeElement.appendChild(editor);
    editor.focus();
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(selectLaneFor).not.toHaveBeenCalled();
    editor.remove();
    panel.focus();
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    expect(selectLaneFor).toHaveBeenCalledWith('tab', 'orchestrator');
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(opener);
    opener.remove();
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    await fixture.whenStable();
    panel.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.componentRef.setInput('laneKey', 'orchestrator');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(draft);
  });

  it('keeps focus outside the lane view when a lane opens from the tab strip', async () => {
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            status: 'running',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.detectChanges();
    const tab = document.createElement('button');
    document.body.appendChild(tab);
    try {
      tab.focus();
      fixture.componentRef.setInput('laneKey', 'sub:task-tool');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(tab);
      expect(
        fixture.nativeElement.querySelector(
          '[aria-label="Back to conversation"]',
        ),
      ).toBeNull();
      expect(
        fixture.nativeElement
          .querySelector('[role="tabpanel"]')
          ?.getAttribute('tabindex'),
      ).toBe('-1');
    } finally {
      tab.remove();
    }
  });

  it('does not move focus when tabId swaps to an already open lane', async () => {
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            status: 'running',
          },
        ],
      ]),
    );
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'first');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.detectChanges();
    const focused = document.createElement('button');
    fixture.nativeElement.appendChild(focused);
    focused.focus();
    fixture.componentRef.setInput('tabId', 'second');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(focused);
  });

  it('does not request a frame or add a focus fade when tabId changes', () => {
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'first');
    fixture.detectChanges();
    const originalRequestFrame = globalThis.requestAnimationFrame;
    const requestFrame = jest.spyOn(globalThis, 'requestAnimationFrame');
    const frameStacks: string[] = [];
    requestFrame.mockImplementation((callback) => {
      frameStacks.push(new Error().stack ?? '');
      return originalRequestFrame(callback);
    });
    try {
      fixture.componentRef.setInput('tabId', 'second');
      fixture.detectChanges();
      expect(
        frameStacks.filter((stack) =>
          stack.includes('canvas-lane-view.component.ts'),
        ),
      ).toEqual([]);
      const panel = fixture.nativeElement.querySelector(
        '[role="tabpanel"]',
      ) as HTMLElement;
      expect(panel.classList).toContain('h-full');
      expect(panel.classList).toContain('min-h-0');
      expect(panel.classList).toContain('flex');
      expect(panel.classList).not.toContain('focus-fade');
    } finally {
      requestFrame.mockRestore();
    }
  });

  it('does not move focus on first mount with a lane already open', async () => {
    subagents.set(
      new Map([
        [
          'task-tool',
          {
            parentToolUseId: 'task-tool',
            parentSessionId: 'owner',
            status: 'running',
          },
        ],
      ]),
    );
    const focused = document.createElement('button');
    document.body.appendChild(focused);
    try {
      focused.focus();
      const fixture = TestBed.createComponent(CanvasLaneViewComponent);
      fixture.componentRef.setInput('tabId', 'tab');
      fixture.componentRef.setInput('sessionId', 'owner');
      fixture.componentRef.setInput('laneKey', 'sub:task-tool');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(document.activeElement).toBe(focused);
    } finally {
      focused.remove();
    }
  });

  it('passes permission actions through the store-backed lane', () => {
    TestBed.overrideComponent(CanvasLaneViewComponent, {
      set: {
        imports: [AgentCardComponent, NgTemplateOutlet, SubagentLaneComponent],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    const sub = {
      parentToolUseId: 'task-tool',
      parentSessionId: 'owner',
      agentId: 'sub',
      taskId: 'task-1',
      status: 'running',
    };
    subagents.set(new Map([['task-tool', sub]]));
    const fixture = TestBed.createComponent(CanvasLaneViewComponent);
    fixture.componentRef.setInput('tabId', 'tab');
    fixture.componentRef.setInput('sessionId', 'owner');
    fixture.componentRef.setInput('laneKey', 'sub:task-tool');
    fixture.detectChanges();
    const lane = fixture.debugElement.query(By.directive(SubagentLaneComponent))
      .componentInstance as SubagentLaneComponent;
    getPermissionForTool.mockReturnValue(null);
    expect(lane.getPermissionForTool()?.('tool-1')).toBeNull();
    expect(getPermissionForTool).toHaveBeenCalledWith('tool-1');
    lane.permissionResponded.emit({ id: 'permission-1', decision: 'allow' });
    expect(handlePermissionResponse).toHaveBeenCalledWith({
      id: 'permission-1',
      decision: 'allow',
    });
    expect(findTabByIdAcrossWorkspaces).not.toHaveBeenCalled();
  });
});

describe('canvas lane passive usage', () => {
  it('hides stats on CLI and subagent mounts while retaining the lane components', () => {
    const source = readFileSync(
      join(__dirname, 'canvas-lane-view.component.ts'),
      'utf8',
    );
    for (const tag of ['ptah-agent-card', 'ptah-subagent-lane']) {
      expect(source).toMatch(new RegExp(`<${tag}\\s+\\[showStats\\]="false"`));
    }
  });
});
