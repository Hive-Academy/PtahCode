import { Injector, runInInjectionContext } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ChatStore,
  PROJECT_PAGE_HOST_AVAILABLE,
  TabManagerService,
} from '@ptah-extension/chat';
import { AgentMonitorStore } from '@ptah-extension/chat-streaming';
import { PlanLimitsStore } from '@ptah-extension/core';
import { injectCanvasInspectorDockState } from './canvas-inspector-dock.component';

/** The inspector's default open state for a wide board, per workflow and host. */
function dockOpenFor(workflow: string | undefined, pageHost: boolean): boolean {
  const tab = { id: 'a', title: 'A', viewMode: 'full', workflow };
  TestBed.configureTestingModule({
    providers: [
      { provide: PROJECT_PAGE_HOST_AVAILABLE, useValue: () => pageHost },
      {
        provide: TabManagerService,
        useValue: { onTabClosed: () => () => undefined },
      },
      { provide: ChatStore, useValue: {} },
      { provide: PlanLimitsStore, useValue: { snapshot: () => null } },
      {
        provide: AgentMonitorStore,
        useValue: { agentsOwnedBySession: () => [] },
      },
    ],
  });
  const state = runInInjectionContext(TestBed.inject(Injector), () =>
    injectCanvasInspectorDockState({
      focusedId: () => 'a',
      focusedTab: () => tab as never,
      width: () => 1400,
      leftRailWidth: () => 0,
      splitDisplayed: () => false,
    }),
  );
  return state.dockOpen();
}

describe('injectCanvasInspectorDockState default open', () => {
  afterEach(() => TestBed.resetTestingModule());

  it('starts closed for a New Project tab when the host mounts the project page', () => {
    expect(dockOpenFor('harness-new-project', true)).toBe(false);
  });

  it('opens by default for a New Project tab in a host without the project page', () => {
    expect(dockOpenFor('harness-new-project', false)).toBe(true);
  });

  it('opens by default for another workflow', () => {
    expect(dockOpenFor('harness-configure', true)).toBe(true);
  });
});
