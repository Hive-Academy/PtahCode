import { NgTemplateOutlet } from '@angular/common';
import { Component, input, output, NO_ERRORS_SCHEMA } from '@angular/core';
import {
  type ComponentFixture,
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { INSPECTOR_TAB_WIDTH, TabManagerService } from '@ptah-extension/chat';
import { SplitHandleComponent } from '@ptah-extension/chat-ui';
import { LAYOUT_BREAKPOINT_QUERIES } from '@ptah-extension/core';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { CanvasInspectorDockComponent } from './canvas-inspector-dock.component';

@Component({
  selector: 'ptah-session-inspector',
  standalone: true,
  template: `@if (presentation() === 'rail') {
      <button
        data-inspector-expand
        aria-expanded="false"
        (click)="expandRequested.emit('agents')"
      >
        Expand
      </button>
      <button
        data-rail-control="cost"
        (click)="expandRequested.emit('session')"
      >
        Cost
      </button>
    } @else {
      <div
        [attr.role]="
          presentation() === 'sheet' && ownsModal() ? 'dialog' : null
        "
      >
        <button
          data-inspector-close
          aria-expanded="true"
          (click)="closeRequested.emit()"
        >
          Close
        </button>
        <ng-content select="[inspectorSection]" />
        <button data-agent-select (click)="agentSelected.emit('cli:picked')">
          Select agent
        </button>
        <button data-lane (click)="laneRequested.emit('agent-1')">
          Open lane
        </button>
        <button data-review-changes (click)="reviewRequested.emit()">
          Review changes
        </button>
      </div>
    }`,
})
class InspectorStub {
  readonly tabId = input.required<string>();
  readonly presentation = input('embedded');
  readonly ownsModal = input(true);
  readonly sessionTitle = input('');
  readonly sessionStatus = input('');
  readonly running = input(false);
  readonly workflow = input<string | null>(null);
  readonly branch = input<string | null>(null);
  readonly selectedAgentKey = input<string | null>();
  readonly focusSection = input<string | null>(null);
  readonly expandRequested = output<
    'session' | 'agents' | 'todos' | undefined
  >();
  readonly hasLaneSurface = input(false);
  readonly stats = input<unknown>(null);
  readonly limitSummary = input<unknown>();
  readonly laneRequested = output<string>();
  readonly agentSelected = output<string>();
  readonly reviewRequested = output<void>();
  readonly closeRequested = output<void>();
}

const DOCK_WIDTH_KEY = 'ptah.inspector-dock-width.v1';

describe('CanvasInspectorDockComponent', () => {
  beforeEach(() => localStorage.removeItem(DOCK_WIDTH_KEY));

  function mount() {
    TestBed.configureTestingModule({
      imports: [CanvasInspectorDockComponent],
      deferBlockBehavior: DeferBlockBehavior.Manual,
      providers: [
        {
          provide: TabManagerService,
          useValue: {
            onTabClosed: () => () => undefined,
            activeTabId: () => 'a',
            findTabByIdAcrossWorkspaces: () => ({
              tab: { title: 'Alpha', viewMode: 'full' },
            }),
          },
        },
        {
          provide: CanvasDetailService,
          useValue: {
            laneKeyFor: () => 'orchestrator',
            selectLaneFor: jest.fn(),
          },
        },
      ],
    });
    TestBed.overrideComponent(CanvasInspectorDockComponent, {
      set: {
        imports: [InspectorStub, NgTemplateOutlet, SplitHandleComponent],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
    const fixture = TestBed.createComponent(CanvasInspectorDockComponent);
    fixture.componentRef.setInput('root', fixture.nativeElement);
    fixture.componentRef.setInput('focusedId', 'a');
    fixture.componentRef.setInput('panelId', 'rail-left-lane-panel');
    fixture.componentRef.setInput('dockShown', true);
    fixture.componentRef.setInput('dockOpen', true);
    fixture.componentRef.setInput('availableWidth', 1096);
    fixture.detectChanges();
    return { fixture };
  }

  /** The compact rail is deferred too: complete every open block, then render. */
  async function completeDeferBlocks(
    fixture: ComponentFixture<CanvasInspectorDockComponent>,
  ) {
    for (const block of await fixture.getDeferBlocks()) {
      await block.render(DeferBlockState.Complete);
    }
    fixture.detectChanges();
  }

  function dockParts(host: HTMLElement) {
    return {
      tab: host.querySelector<HTMLButtonElement>('[data-inspector-expand]'),
      aside: host.querySelector<HTMLElement>('[data-inspector-dock]'),
      separator: host.querySelector<HTMLElement>('[role="separator"]'),
    };
  }

  it.each([900, 400])(
    'uses an overlay at %ipx and occupies only the compact rail',
    (width) => {
      const { fixture } = mount();
      fixture.componentRef.setInput('availableWidth', width - 384);
      fixture.detectChanges();
      expect(fixture.componentInstance.overlay()).toBe(true);
      expect(fixture.componentInstance.occupiedWidth()).toBe(56);
      const aside = dockParts(fixture.nativeElement).aside!;
      // Absolute inside the board, not fixed to the window: the app top bar must not cover it.
      expect(aside.classList.contains('absolute')).toBe(true);
      expect(aside.classList.contains('fixed')).toBe(false);
      expect(aside.classList.contains('max-w-full')).toBe(true);
      expect(dockParts(fixture.nativeElement).separator).toBeNull();
    },
  );

  it.each([
    [1200, true],
    [1264, false],
  ])(
    'uses the correct dock mode at %ipx with the md rail',
    (width, overlay) => {
      const { fixture } = mount();
      fixture.componentRef.setInput('availableWidth', width - 368);
      fixture.detectChanges();
      expect(fixture.componentInstance.overlay()).toBe(overlay);
    },
  );

  it('expands and selects the clicked rail agent', () => {
    const { fixture } = mount();
    fixture.componentInstance.closeDock();
    fixture.componentInstance.selectRailAgent('a', 'cli:chosen');
    expect(fixture.componentInstance.dockOpen()).toBe(true);
    expect(fixture.componentInstance.inspectorSection()).toBe('agents');
    expect(
      TestBed.inject(CanvasDetailService).selectLaneFor,
    ).toHaveBeenCalledWith('a', 'cli:chosen');
  });

  it.each(['near', 'at'] as const)(
    'forwards the %s plan limit to the compact rail',
    async (state) => {
      const { fixture } = mount();
      const limitSummary = {
        state,
        text: 'Plan limit',
        fullText: 'Weekly plan limit',
        extra: 0,
        source: 'session',
      };
      fixture.componentRef.setInput('stats', { limitSummary });
      fixture.componentInstance.closeDock();
      fixture.detectChanges();
      await completeDeferBlocks(fixture);
      const rail = fixture.debugElement.query(By.directive(InspectorStub))
        .componentInstance as InspectorStub;
      expect(rail.limitSummary()).toEqual(limitSummary);
    },
  );

  it('subtracts the compact 56px exactly once and never saves it as the dock preference', async () => {
    const { fixture } = mount();
    const component = fixture.componentInstance;
    component.dock.preview(400);
    component.dock.commit();
    fixture.detectChanges();
    component.closeDock();
    fixture.detectChanges();
    await completeDeferBlocks(fixture);
    expect(component.occupiedWidth()).toBe(INSPECTOR_TAB_WIDTH);
    expect(component.availableWidth() - component.occupiedWidth()).toBe(1040);
    expect(
      fixture.nativeElement.querySelector('[data-inspector-rail]').style.width,
    ).toBe('56px');
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('400');
    component.expandInspector();
    fixture.detectChanges();
    expect(component.availableWidth()).toBe(1096);
    expect(component.dock.maxWidth()).toBe(560);
    expect(component.occupiedWidth()).toBe(400);
    expect(component.availableWidth() - component.occupiedWidth()).toBe(696);
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('400px');
    expect(
      fixture.nativeElement.querySelector('[data-inspector-rail]'),
    ).toBeNull();
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('400');
  });

  it('restores focus to the details opener after dismissing the compact sheet', async () => {
    const { fixture } = mount();
    const host: HTMLElement = fixture.nativeElement;
    document.body.appendChild(host);
    try {
      fixture.componentRef.setInput('dockOpen', false);
      fixture.componentRef.setInput('compactSheet', true);
      fixture.detectChanges();
      const opener = document.createElement('button');
      opener.dataset['detailsTrigger'] = '';
      host.append(opener);
      opener.focus();
      fixture.componentInstance.toggleDetails();
      fixture.detectChanges();
      expect(host.querySelector('[data-inspector-rail]')).toBeNull();
      await completeDeferBlocks(fixture);
      expect(host.querySelector('[aria-modal="true"]')).not.toBeNull();
      host.querySelector<HTMLButtonElement>('[data-inspector-close]')?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement).toBe(opener);
    } finally {
      host.remove();
    }
  });

  it.each(['dock', 'sheet'])(
    'shows a skeleton without a lane strip while the deferred %s loads, and an agent pick selects its lane',
    async (presentation) => {
      const { fixture } = mount();
      if (presentation === 'sheet') {
        fixture.componentRef.setInput('dockShown', false);
        fixture.componentRef.setInput('compactSheet', true);
        fixture.componentRef.setInput('detailsOpen', true);
        fixture.detectChanges();
      }
      const host: HTMLElement = fixture.nativeElement;
      // `when` is already true on creation, so Angular skips @placeholder and
      // shows @loading while the inspector chunk downloads.
      // The docked view also holds the collapsed rail's block, which comes first.
      const blocks = await fixture.getDeferBlocks();
      expect(blocks).toHaveLength(presentation === 'dock' ? 2 : 1);
      const inspectorBlock = blocks[blocks.length - 1];
      await inspectorBlock.render(DeferBlockState.Loading);
      fixture.detectChanges();
      expect(host.querySelector('[data-inspector-skeleton]')).not.toBeNull();
      expect(host.querySelectorAll('ptah-canvas-lane-tabs')).toHaveLength(0);
      await inspectorBlock.render(DeferBlockState.Complete);
      fixture.detectChanges();
      expect(host.querySelector('[data-inspector-skeleton]')).toBeNull();
      // The AGENTS list replaced the expanded avatar strip.
      expect(host.querySelectorAll('ptah-canvas-lane-tabs')).toHaveLength(0);
      host.querySelector<HTMLButtonElement>('[data-agent-select]')?.click();
      fixture.detectChanges();
      expect(
        TestBed.inject(CanvasDetailService).selectLaneFor,
      ).toHaveBeenCalledWith('a', 'cli:picked');
      // A pick keeps the compact sheet open; only "Open thread" leaves it.
      if (presentation === 'sheet')
        expect(host.querySelector('[data-compact-sheet]')).not.toBeNull();
    },
  );

  it.each(['dock', 'sheet'])(
    'passes the displayed session running state to the %s inspector',
    async (presentation) => {
      const { fixture } = mount();
      if (presentation === 'sheet') {
        fixture.componentRef.setInput('dockShown', false);
        fixture.componentRef.setInput('compactSheet', true);
        fixture.componentRef.setInput('detailsOpen', true);
      }
      fixture.componentRef.setInput('state', 'running');
      fixture.detectChanges();
      await completeDeferBlocks(fixture);
      const inspector = fixture.debugElement.query(By.directive(InspectorStub))
        .componentInstance as InspectorStub;
      expect(inspector.running()).toBe(true);
      fixture.componentRef.setInput('state', 'idle');
      fixture.detectChanges();
      expect(inspector.running()).toBe(false);
    },
  );

  it('a key step persists the width, a remount restores it, and a narrow board clamps only the render', () => {
    let { fixture } = mount();
    dockParts(fixture.nativeElement).separator?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        bubbles: true,
        cancelable: true,
      }),
    );
    fixture.detectChanges();
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('352px');
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('352');
    fixture.destroy();
    TestBed.resetTestingModule();
    ({ fixture } = mount());
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('352px');
    fixture.componentRef.setInput('availableWidth', 704);
    fixture.detectChanges();
    // 704 px are shared by main content and dock; the 56 px rail is absent.
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('344px');
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('352');
    fixture.componentRef.setInput('availableWidth', 1096);
    fixture.detectChanges();
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('352px');
  });

  it('double-click resets to the default and forgets the width; Escape mid-drag keeps the stored width', () => {
    const { fixture } = mount();
    const parts = () => dockParts(fixture.nativeElement);
    parts().separator?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'ArrowLeft',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    fixture.detectChanges();
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('384');
    const down = new MouseEvent('pointerdown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 500,
    });
    Object.defineProperty(down, 'pointerId', { value: 1 });
    parts().separator?.dispatchEvent(down);
    fixture.detectChanges();
    document.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      }),
    );
    fixture.detectChanges();
    expect(parts().aside?.style.width).toBe('384px');
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBe('384');
    parts().separator?.dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    );
    fixture.detectChanges();
    expect(parts().aside?.style.width).toBe('336px');
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBeNull();
  });

  it.each(['Enter', ' ', 'Tab'])(
    'the docked aside never cancels a %p keydown of a button inside it (Enter/Space must still activate it)',
    async (key) => {
      const { fixture } = mount();
      await completeDeferBlocks(fixture);
      expect(fixture.componentInstance.overlay()).toBe(false);
      const button = fixture.nativeElement.querySelector(
        '[data-inspector-dock] [data-agent-select]',
      ) as HTMLButtonElement;
      const event = new KeyboardEvent('keydown', {
        key,
        bubbles: true,
        cancelable: true,
      });

      button.dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
    },
  );

  it('carries no session controls in the rail, the dock or the compact sheet', async () => {
    const { fixture } = mount();
    const host: HTMLElement = fixture.nativeElement;
    const sessionControls = () =>
      host.querySelectorAll(
        '[role="group"], [data-stop], [data-compact], [data-header-menu], ptah-send-to-messaging, ptah-canvas-focus-header',
      );
    await completeDeferBlocks(fixture);
    expect(
      host.querySelector('[data-inspector-dock] [data-inspector-close]'),
    ).not.toBeNull();
    expect(sessionControls()).toHaveLength(0);
    fixture.componentInstance.closeDock();
    fixture.detectChanges();
    await completeDeferBlocks(fixture);
    expect(
      host.querySelector('[data-inspector-rail] [data-inspector-expand]'),
    ).not.toBeNull();
    expect(sessionControls()).toHaveLength(0);
  });

  it('caps the grip so a drag keeps 560 px of chat and never flips to the overlay mid-drag', () => {
    const { fixture } = mount();
    const component = fixture.componentInstance;
    const separator = () => dockParts(fixture.nativeElement).separator;
    // 1096 px shared: the grip stops at 1096 - 560 = 536 px.
    expect(component.dockedMaxWidth()).toBe(536);
    expect(separator()?.getAttribute('aria-valuemax')).toBe('536');
    separator()?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'End',
        bubbles: true,
        cancelable: true,
      }),
    );
    fixture.detectChanges();
    expect(component.overlay()).toBe(false);
    expect(separator()).not.toBeNull();
    expect(dockParts(fixture.nativeElement).aside?.style.width).toBe('536px');
  });

  it('drops an uncommitted drag draft when a host resize flips the dock into the overlay', () => {
    const { fixture } = mount();
    const component = fixture.componentInstance;
    component.dock.preview(500);
    fixture.detectChanges();
    expect(component.dock.width()).toBe(500);
    fixture.componentRef.setInput('availableWidth', 700);
    fixture.detectChanges();
    expect(component.overlay()).toBe(true);
    fixture.componentRef.setInput('availableWidth', 1096);
    fixture.detectChanges();
    expect(component.dock.width()).toBe(336);
    expect(localStorage.getItem(DOCK_WIDTH_KEY)).toBeNull();
  });

  it('restores focus to the passed opener after close and Escape even when focus stayed on another input', async () => {
    const { fixture } = mount();
    const host: HTMLElement = fixture.nativeElement;
    document.body.appendChild(host);
    try {
      fixture.componentRef.setInput('dockOpen', false);
      fixture.componentRef.setInput('compactSheet', true);
      fixture.detectChanges();
      const composer = document.createElement('input');
      const opener = document.createElement('button');
      opener.dataset['detailsTrigger'] = '';
      host.append(composer, opener);

      // Simulate touch tap: focus stays on composer while opener is passed.
      composer.focus();
      expect(document.activeElement).toBe(composer);
      fixture.componentInstance.toggleDetails(opener);
      fixture.detectChanges();
      await completeDeferBlocks(fixture);
      expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
      expect(host.querySelectorAll('[aria-modal="true"]')).toHaveLength(1);
      expect(
        host.querySelector('[data-compact-sheet]')?.getAttribute('aria-label'),
      ).toBe('Session details');
      expect(
        host.querySelector('ptah-session-inspector [role="dialog"]'),
      ).toBeNull();

      host.querySelector<HTMLButtonElement>('[data-inspector-close]')?.click();
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement).toBe(opener);

      // Reopen with focus back on composer, then dismiss with Escape.
      composer.focus();
      fixture.componentInstance.toggleDetails(opener);
      fixture.detectChanges();
      await completeDeferBlocks(fixture);
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(document.activeElement).toBe(opener);
    } finally {
      host.remove();
    }
  });

  it('closes the compact sheet without restoring details focus when handing over to compact Git', async () => {
    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      value: jest.fn((query: string) => ({
        matches: query === LAYOUT_BREAKPOINT_QUERIES.compact,
        media: query,
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      })),
      configurable: true,
    });
    try {
      const { fixture } = mount();
      const host: HTMLElement = fixture.nativeElement;
      document.body.appendChild(host);
      try {
        const opener = document.createElement('button');
        opener.dataset['detailsTrigger'] = '';
        host.append(opener);
        const openerFocusSpy = jest.spyOn(opener, 'focus');

        fixture.componentRef.setInput('dockShown', false);
        fixture.componentRef.setInput('compactSheet', true);
        fixture.detectChanges();
        fixture.componentInstance.toggleDetails(opener);
        fixture.detectChanges();
        await completeDeferBlocks(fixture);

        expect(fixture.componentInstance.detailsOpen()).toBe(true);
        host.querySelector<HTMLButtonElement>('[data-review-changes]')?.click();
        fixture.detectChanges();
        await fixture.whenStable();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));

        expect(fixture.componentInstance.detailsOpen()).toBe(false);
        expect(host.querySelector('[data-compact-sheet]')).toBeNull();
        expect(openerFocusSpy).not.toHaveBeenCalled();
      } finally {
        host.remove();
      }
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        value: prevMatchMedia,
        configurable: true,
      });
    }
  });

  it('keeps the inspector rail on a narrow desktop board until the details sheet opens', async () => {
    const { fixture } = mount();
    fixture.componentRef.setInput('dockOpen', false);
    fixture.componentRef.setInput('compactSheet', true);
    fixture.detectChanges();
    await completeDeferBlocks(fixture);

    expect(
      fixture.nativeElement.querySelector('[data-inspector-rail]'),
    ).not.toBeNull();
    expect(fixture.componentInstance.occupiedWidth()).toBe(INSPECTOR_TAB_WIDTH);

    fixture.componentInstance.expandInspector('agents');
    fixture.detectChanges();
    await completeDeferBlocks(fixture);

    expect(
      fixture.nativeElement.querySelector('[data-compact-sheet]'),
    ).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-inspector-rail]'),
    ).toBeNull();

    fixture.componentInstance.closeCompactSheet();
    fixture.detectChanges();
    await completeDeferBlocks(fixture);

    expect(
      fixture.nativeElement.querySelector('[data-compact-sheet]'),
    ).toBeNull();
    expect(
      fixture.nativeElement.querySelector('[data-inspector-rail]'),
    ).not.toBeNull();
  });
});
