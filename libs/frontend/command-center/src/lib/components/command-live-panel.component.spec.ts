import { Component, input } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  AgentCardComponent,
  SessionEmbedComponent,
  SubagentLaneComponent,
  type SessionCardActions,
  type SessionStartGuard,
  type SessionStopHandler,
  DisplayDockState,
} from '@ptah-extension/chat';
import type {
  MonitoredAgent,
  SubagentRecord,
} from '@ptah-extension/chat-streaming';
import {
  CommandLivePanelComponent,
  LIVE_START_BLOCK_REASON,
  type CommandRailBinding,
} from './command-live-panel.component';

@Component({ selector: 'ptah-session-embed', standalone: true, template: '' })
class SessionEmbedStubComponent {
  public readonly tabId = input.required<string>();
  public readonly chrome = input('full');
  public readonly contentVisible = input(true);
  public readonly focused = input(true);
  public readonly startGuard = input<SessionStartGuard | null>(null);
  public readonly cardActions = input<SessionCardActions | null>(null);
  public readonly retainRailTranscript = input(false);
  public readonly readOnly = input(false);
  public readonly stopHandler = input<SessionStopHandler | null>(null);
  public readonly displayDock = input<DisplayDockState | null>(null);
}

@Component({ selector: 'ptah-subagent-lane', standalone: true, template: '' })
class SubagentLaneStubComponent {
  public readonly record = input.required<SubagentRecord>();
  public readonly sessionId = input<string | null>(null);
  public readonly presentation = input<'card' | 'flat'>('card');
  public readonly showStats = input(true);
  public readonly readOnly = input(false);
}

@Component({ selector: 'ptah-agent-card', standalone: true, template: '' })
class AgentCardStubComponent {
  public readonly agent = input.required<MonitoredAgent>();
  public readonly presentation = input<'card' | 'flat'>('card');
  public readonly showStats = input(true);
}

const RECORD = {
  parentToolUseId: 'tool-1',
  agentId: 'a1',
  parentSessionId: 'sess-1',
} as unknown as SubagentRecord;
const lane = (overrides: Partial<MonitoredAgent> = {}): MonitoredAgent =>
  ({
    agentId: 'cli-1',
    status: 'running',
    stdout: 'working on it',
    stderr: '',
    segments: [],
    streamEvents: [],
    ...overrides,
  }) as unknown as MonitoredAgent;
const AGENT = lane();

const tab = (tabId = 'root-tab', nodeId = 'root'): CommandRailBinding => ({
  kind: 'tab',
  nodeId,
  tabId,
});

describe('CommandLivePanelComponent', () => {
  let fixture: ComponentFixture<CommandLivePanelComponent>;

  const render = (binding: CommandRailBinding, hasSession = true): void => {
    fixture.componentRef.setInput('binding', binding);
    fixture.componentRef.setInput('hasSession', hasSession);
    fixture.detectChanges();
  };
  const find = <T>(type: new (...args: never[]) => T): T | null =>
    fixture.debugElement.query(
      (node) => node.componentInstance instanceof type,
    )?.componentInstance ?? null;
  const embed = (): SessionEmbedStubComponent | null =>
    find(SessionEmbedStubComponent);
  const embedWrapper = (): HTMLElement | null =>
    fixture.nativeElement.querySelector('[data-testid="live-embed"]');
  const el = (testId: string): HTMLElement | null =>
    fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);
  const text = (): string => fixture.nativeElement.textContent as string;
  /** The empty state's "Show orchestrator" action inside the shared state panel. */
  const showOrchestratorButton = (): HTMLButtonElement | null =>
    el('live-empty-state')?.querySelector('button') ?? null;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [CommandLivePanelComponent] });
    TestBed.overrideComponent(CommandLivePanelComponent, {
      remove: {
        imports: [
          SessionEmbedComponent,
          SubagentLaneComponent,
          AgentCardComponent,
        ],
      },
      add: {
        imports: [
          SessionEmbedStubComponent,
          SubagentLaneStubComponent,
          AgentCardStubComponent,
        ],
      },
    });
    fixture = TestBed.createComponent(CommandLivePanelComponent);
  });

  describe('tab binding', () => {
    it('embeds the tab read-only with rail chrome, retained like Canvas', () => {
      render(tab());
      const stub = embed();
      expect(stub?.tabId()).toBe('root-tab');
      expect(stub?.chrome()).toBe('rail');
      expect(stub?.retainRailTranscript()).toBe(true);
      expect(stub?.startGuard()?.()).toBe(LIVE_START_BLOCK_REASON);
      expect(stub?.readOnly()).toBe(true);
      expect(stub?.stopHandler()?.('root-tab')).toBe('handled');
      expect(stub?.contentVisible()).toBe(true);
      expect(embedWrapper()?.hidden).toBe(false);
    });

    it('renders no status line; the rail header owns status', () => {
      render(tab());
      expect(el('live-status')).toBeNull();
      expect(
        fixture.nativeElement.querySelector('[aria-live], [role="status"]'),
      ).toBeNull();
    });

    it('forwards the page display dock to the embed', () => {
      const dock = new DisplayDockState();
      fixture.componentRef.setInput('displayDock', dock);
      render(tab());
      expect(embed()?.displayDock()).toBe(dock);
    });

    it('hides the embed content while another rail tab covers it', () => {
      render(tab());
      fixture.componentRef.setInput('visible', false);
      fixture.detectChanges();
      expect(embed()?.contentVisible()).toBe(false);
    });

    it('relays card actions as outputs', () => {
      const lanes: string[] = [];
      let sessions = 0;
      fixture.componentInstance.openLane.subscribe((key) => lanes.push(key));
      fixture.componentInstance.openSession.subscribe(() => sessions++);
      render(tab());
      embed()?.cardActions()?.openLane('agent-1');
      embed()?.cardActions()?.openSession();
      expect(lanes).toEqual(['agent-1']);
      expect(sessions).toBe(1);
    });

    it('remounts the embed when the bound tab changes', () => {
      render(tab());
      const first = embed();
      render(tab('child-tab', 'child:1'));
      expect(embed()).not.toBe(first);
      expect(embed()?.tabId()).toBe('child-tab');
    });
  });

  describe('subagent binding', () => {
    it("renders the subagent's own flat, read-only lane and hides the root transcript", () => {
      render({ kind: 'subagent', nodeId: 'sdk:sess-1:a1', record: RECORD });
      const lane = find(SubagentLaneStubComponent);
      expect(lane?.record()).toBe(RECORD);
      expect(lane?.readOnly()).toBe(true);
      expect(lane?.presentation()).toBe('flat');
      expect(lane?.showStats()).toBe(false);
      expect(lane?.sessionId()).toBe('sess-1');
      expect(embed()).toBeNull();
    });

    it('keeps the orchestrator embed mounted but hidden while a worker is bound', () => {
      render(tab());
      const root = embed();
      render({ kind: 'subagent', nodeId: 'sdk:sess-1:a1', record: RECORD });
      expect(embed()).toBe(root);
      expect(embed()?.contentVisible()).toBe(false);
      expect(embed()?.focused()).toBe(false);
      expect(embedWrapper()?.hidden).toBe(true);
      render(tab());
      expect(embed()).toBe(root);
      expect(embed()?.contentVisible()).toBe(true);
      expect(embedWrapper()?.hidden).toBe(false);
    });
  });

  describe('lane binding', () => {
    it('renders the flat agent card inside the lane scroller', () => {
      render({ kind: 'lane', nodeId: 'cli:cli-1', agent: AGENT });
      const scroller = el('live-lane');
      expect(scroller?.classList.contains('lane-scroll')).toBe(true);
      const card = scroller?.querySelector('ptah-agent-card');
      expect(card).not.toBeNull();
      const stub = find(AgentCardStubComponent);
      expect(stub?.agent()).toBe(AGENT);
      expect(stub?.presentation()).toBe('flat');
      expect(stub?.showStats()).toBe(false);
      expect(find(SubagentLaneStubComponent)).toBeNull();
      expect(embed()).toBeNull();
      expect(el('live-lane-empty')).toBeNull();
    });

    it('shows the compact empty state instead of a blank card when a lane has no output (VR-04)', () => {
      render({ kind: 'lane', nodeId: 'cli:a', agent: lane({ stdout: '' }) });
      expect(find(AgentCardStubComponent)).toBeNull();
      const empty = el('live-lane-empty');
      expect(empty?.tagName.toLowerCase()).toBe('ptah-state-panel');
      expect(empty?.textContent).toContain('No output yet.');
      render({ kind: 'lane', nodeId: 'cli:b', agent: lane({ stdout: '', status: 'failed' }) });
      expect(el('live-lane-empty')?.textContent).toContain('No output was captured. The agent failed.');
      render({ kind: 'lane', nodeId: 'cli:c', agent: lane({ stdout: '', status: 'completed' }) });
      expect(el('live-lane-empty')?.textContent).toContain('The agent finished.');
    });

    it('remounts per node without identity tracking, so no NG0956 warning (CE-01)', () => {
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        render(tab());
        for (const id of ['a', 'b', 'c', 'd']) {
          render({ kind: 'lane', nodeId: `cli:${id}`, agent: lane({ agentId: id }) });
          render({ kind: 'subagent', nodeId: `sdk:sess-1:${id}`, record: RECORD });
          render(tab(`tab-${id}`, `child:${id}`));
        }
        const card = (): AgentCardStubComponent | null => find(AgentCardStubComponent);
        render({ kind: 'lane', nodeId: 'cli:x', agent: lane({ agentId: 'x' }) });
        const first = card();
        render({ kind: 'lane', nodeId: 'cli:y', agent: lane({ agentId: 'y' }) });
        expect(card()).not.toBe(first);
        expect(warn.mock.calls.flat().join(' ')).not.toContain('NG0956');
      } finally {
        warn.mockRestore();
      }
    });
  });

  describe('none binding', () => {
    it('explains a worker with no conversation, shows its brief and offers Show orchestrator', () => {
      const shown: number[] = [];
      fixture.componentInstance.showOrchestrator.subscribe(() =>
        shown.push(1),
      );
      render({
        kind: 'none',
        nodeId: 'sdk:sess-1:a1',
        reason: 'not-started',
        summary: 'Compare Grok and Kimi on the routing benchmark.',
        label: 'Explore',
      });
      expect(el('live-empty')?.getAttribute('data-reason')).toBe(
        'not-started',
      );
      expect(text()).toContain('Explore has no conversation yet.');
      expect(el('live-brief')?.textContent).toContain(
        'Compare Grok and Kimi on the routing benchmark.',
      );
      expect(embed()).toBeNull();
      const button = showOrchestratorButton() as HTMLButtonElement;
      expect(button.textContent?.trim()).toBe('Show orchestrator');
      expect(
        button.querySelector('[data-testid="state-panel-action-icon"]'),
      ).not.toBeNull();
      button.click();
      expect(shown).toHaveLength(1);
    });

    it('uses the shared compact state panel with an icon, like the other rail tabs', () => {
      render({
        kind: 'none',
        nodeId: 'child:1',
        reason: 'ended',
        summary: 'Wrote the report.',
      });
      const panel = el('live-empty-state') as HTMLElement;
      expect(panel.tagName.toLowerCase()).toBe('ptah-state-panel');
      expect(
        panel.querySelector('[data-density="compact"] [data-testid="state-panel-icon"]'),
      ).not.toBeNull();
      expect(panel.textContent).toContain(
        'No transcript in this window. This session is not open here.',
      );
      const heading = el('live-brief')?.querySelector(
        'ptah-section-header[data-size="group"] h3#live-brief-title',
      );
      expect(heading?.textContent?.trim()).toBe('Task');
      // No hand-rolled card around the brief.
      expect(el('live-brief')?.className).not.toMatch(
        /(^|\s)(border|rounded-xl|bg-base-200)(\s|$)/,
      );
    });

    it('never falls back to the root transcript for an empty worker', () => {
      render(tab());
      render({
        kind: 'none',
        nodeId: 'cli:x',
        reason: 'not-started',
        summary: null,
      });
      expect(embedWrapper()?.hidden).toBe(true);
      expect(embed()?.contentVisible()).toBe(false);
      expect(text()).toContain('This agent has no conversation yet.');
      expect(el('live-brief')).toBeNull();
    });

    it('says an unopened child has no transcript in this window', () => {
      render({
        kind: 'none',
        nodeId: 'child:1',
        reason: 'ended',
        summary: 'Wrote the report.',
      });
      expect(text()).toContain('No transcript in this window.');
      expect(el('live-brief')?.textContent).toContain('Wrote the report.');
      expect(showOrchestratorButton()).not.toBeNull();
    });

    it('asks for a first command before there is a session, with no Show orchestrator', () => {
      render(
        { kind: 'none', nodeId: null, reason: 'no-session', summary: null },
        false,
      );
      expect(text()).toContain('Start a command to see live agent output.');
      expect(showOrchestratorButton()).toBeNull();
      expect(embed()).toBeNull();
    });

    it('drops the retained transcript once the session is gone', () => {
      render(tab());
      render(
        { kind: 'none', nodeId: null, reason: 'no-session', summary: null },
        false,
      );
      expect(embed()).toBeNull();
    });

    it("releases a child's embed when that child's own tab closes (RR-05)", () => {
      render(tab('child-tab', 'child:1'));
      expect(embed()?.tabId()).toBe('child-tab');
      render({
        kind: 'none',
        nodeId: 'child:1',
        reason: 'ended',
        summary: null,
      });
      expect(embed()).toBeNull();
      expect(embedWrapper()).toBeNull();
    });

    it('keeps the root embed when an already-ended child is selected from the root', () => {
      render(tab());
      const root = embed();
      render({
        kind: 'none',
        nodeId: 'child:old',
        reason: 'ended',
        summary: null,
      });
      expect(embed()).toBe(root);
      expect(embed()?.tabId()).toBe('root-tab');
      expect(embedWrapper()?.hidden).toBe(true);
      render(tab());
      expect(embed()).toBe(root);
    });

    it('clamps a long brief with a Show more toggle', () => {
      render({
        kind: 'none',
        nodeId: 'child:1',
        reason: 'ended',
        summary: 'x'.repeat(400),
      });
      const brief = el('live-brief') as HTMLElement;
      const body = brief.querySelector('p') as HTMLElement;
      const toggle = brief.querySelector('button') as HTMLButtonElement;
      expect(body.classList.contains('line-clamp-3')).toBe(true);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      toggle.click();
      fixture.detectChanges();
      expect(body.classList.contains('line-clamp-3')).toBe(false);
      expect(toggle.textContent?.trim()).toBe('Show less');
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
    });
  });
});
