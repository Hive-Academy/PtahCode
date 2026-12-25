import { TestBed } from '@angular/core/testing';
import { type ViewType } from '@ptah-extension/core';
import { NavigationDrawerSurfacesComponent } from './navigation-drawer-surfaces.component';

describe('NavigationDrawerSurfacesComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  function render(opts?: {
    hasWorkspaceFolders?: boolean;
    currentView?: ViewType;
    pendingApprovals?: number;
  }) {
    TestBed.configureTestingModule({
      imports: [NavigationDrawerSurfacesComponent],
    });
    const fixture = TestBed.createComponent(NavigationDrawerSurfacesComponent);
    if (opts?.hasWorkspaceFolders !== undefined) {
      fixture.componentRef.setInput(
        'hasWorkspaceFolders',
        opts.hasWorkspaceFolders,
      );
    }
    if (opts?.currentView !== undefined) {
      fixture.componentRef.setInput('currentView', opts.currentView);
    }
    if (opts?.pendingApprovals !== undefined) {
      fixture.componentRef.setInput('pendingApprovals', opts.pendingApprovals);
    }
    fixture.detectChanges();
    return {
      fixture,
      el: fixture.nativeElement as HTMLElement,
    };
  }

  it('renders all 8 surface tiles in a 4-column grid when folders are open', () => {
    const { el } = render({ hasWorkspaceFolders: true, currentView: 'tasks' });
    const grid = el.querySelector('[data-testid="nav-surfaces-grid"]');
    expect(grid?.classList.contains('grid-cols-4')).toBe(true);

    const tiles = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[data-testid^="nav-surface-"]'),
    );
    expect(tiles.map((t) => t.getAttribute('data-testid'))).toEqual([
      'nav-surface-chat',
      'nav-surface-command-center',
      'nav-surface-tasks',
      'nav-surface-review-runs',
      'nav-surface-apps',
      'nav-surface-bots',
      'nav-surface-machines',
      'nav-surface-analytics',
    ]);
    expect(tiles.every((t) => t.classList.contains('min-h-[56px]'))).toBe(true);

    const active = el.querySelector('[data-testid="nav-surface-tasks"]');
    expect(active?.getAttribute('aria-current')).toBe('page');
  });

  it('renders only Bots and Machines when no folder is open (D12)', () => {
    const { el } = render({ hasWorkspaceFolders: false, currentView: 'bots' });
    const tiles = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[data-testid^="nav-surface-"]'),
    );
    expect(tiles.map((t) => t.getAttribute('data-testid'))).toEqual([
      'nav-surface-bots',
      'nav-surface-machines',
    ]);
  });

  it('shows the pending approvals badge and label on the Machines tile', () => {
    const { el } = render({ pendingApprovals: 3 });
    const machines = el.querySelector<HTMLButtonElement>(
      '[data-testid="nav-surface-machines"]',
    );
    expect(machines?.getAttribute('aria-label')).toBe(
      'Machines, 3 approvals waiting',
    );
    const badge = machines?.querySelector(
      '[data-testid="drawer-machines-approvals"]',
    );
    expect(badge?.textContent?.trim()).toBe('3');
    expect(badge?.getAttribute('aria-hidden')).toBe('true');
  });

  it('emits surfaceSelected when a tile is clicked', () => {
    const { fixture, el } = render({ hasWorkspaceFolders: true });
    const selected = jest.fn<void, [ViewType]>();
    fixture.componentInstance.surfaceSelected.subscribe(selected);

    el.querySelector<HTMLButtonElement>(
      '[data-testid="nav-surface-review-runs"]',
    )?.click();
    expect(selected).toHaveBeenCalledWith('review-runs');
  });
});
