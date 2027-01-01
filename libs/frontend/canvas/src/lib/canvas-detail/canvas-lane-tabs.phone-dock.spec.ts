import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TabManagerService } from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  BackgroundAgentStore,
  PermissionHandlerService,
} from '@ptah-extension/chat-streaming';
import {
  LayoutBreakpointService,
  PhoneWidthService,
} from '@ptah-extension/core';
import { CanvasLaneTabsComponent } from './canvas-lane-tabs.component';

const TAB_ID = 'tab-owner';

function cliLane(index: number): object {
  return {
    agentId: `c${index}`,
    cli: `CLI ${index}`,
    parentSessionId: 'owner',
    status: 'running',
    permissionQueue: [],
    segments: [],
    startedAt: null,
    completedAt: null,
  };
}

/** The phone fold keys on the viewport (below 480 px), not on the compact layout or the dock's width. */
describe('CanvasLaneTabsComponent phone dock', () => {
  let originalResizeObserver: typeof ResizeObserver | undefined;
  let dockWidth = 0;
  const phone = signal(false);

  beforeEach(() => {
    originalResizeObserver = globalThis.ResizeObserver;
    class FixedWidthObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(): void {
        this.callback(
          [
            {
              borderBoxSize: [],
              contentBoxSize: [],
              contentRect: new DOMRect(0, 0, dockWidth, 38),
              devicePixelContentBoxSize: [],
              target: document.createElement('div'),
            },
          ],
          this as unknown as ResizeObserver,
        );
      }
      unobserve(): void {
        return;
      }
      disconnect(): void {
        return;
      }
    }
    globalThis.ResizeObserver = FixedWidthObserver as typeof ResizeObserver;
    TestBed.configureTestingModule({
      imports: [CanvasLaneTabsComponent],
      providers: [
        { provide: PhoneWidthService, useValue: { isPhone: phone } },
        // The compact layout (below 640 px) is on in both cases.
        {
          provide: LayoutBreakpointService,
          useValue: { isCompact: signal(true) },
        },
        {
          provide: AgentMonitorStore,
          useValue: {
            agents: signal([0, 1, 2, 3].map(cliLane)),
            subagents: signal(new Map()),
          },
        },
        { provide: BackgroundAgentStore, useValue: { agents: signal([]) } },
        {
          provide: TabManagerService,
          useValue: {
            findTabByIdAcrossWorkspaces: (id: string) =>
              id === TAB_ID
                ? {
                    tab: {
                      id: TAB_ID,
                      claudeSessionId: 'owner',
                      status: 'loaded',
                    },
                  }
                : undefined,
            findTabBySessionIdAcrossWorkspaces: () => undefined,
          },
        },
        {
          provide: PermissionHandlerService,
          useValue: {
            permissionRequests: signal([]),
            questionRequests: signal([]),
            targetTabsFor: () => [],
            questionTargetTabsFor: () => [],
            routingTargetRevision: signal(0),
          },
        },
      ],
    });
  });

  afterEach(() => {
    globalThis.ResizeObserver = originalResizeObserver as typeof ResizeObserver;
  });

  function mount(width: number): HTMLElement {
    dockWidth = width;
    const fixture = TestBed.createComponent(CanvasLaneTabsComponent);
    fixture.componentRef.setInput('tabId', TAB_ID);
    fixture.detectChanges();
    TestBed.tick();
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('does not fold a 450 px dock in a 500 px viewport, though the compact layout is on', () => {
    phone.set(false);
    const root = mount(450);
    expect(root.querySelectorAll('[role="tab"]').length).toBeGreaterThan(1);
    expect(root.querySelector('[aria-haspopup="menu"]')).toBeNull();
  });

  it('folds the dock into the agent in view and "+N" in a 390 px viewport', () => {
    phone.set(true);
    const root = mount(390);
    expect(root.querySelectorAll('[role="tab"]')).toHaveLength(1);
    const more = root.querySelector('[aria-haspopup="menu"]');
    expect(more?.getAttribute('aria-label')).toContain('4 more agents');
  });

  it('caps the selected agent pill below 360 px, so "+N" stays on the dock row', () => {
    phone.set(true);
    const root = mount(272);
    const selected = root.querySelector('[role="tab"][aria-selected="true"]');
    expect(selected).not.toBeNull();
    const classes = selected?.className ?? '';
    // 272 px dock (320 px viewport) minus orchestrator, gaps and "+N" leaves 184 px.
    expect(classes).toContain('max-w-[190px]');
    expect(classes).toContain('max-[359.98px]:max-w-[160px]');
  });
});
