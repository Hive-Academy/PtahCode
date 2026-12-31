import { TemplatePortal } from '@angular/cdk/portal';
import { DOCUMENT } from '@angular/common';
import {
  Component,
  TemplateRef,
  ViewContainerRef,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import {
  AppStateManager,
  ElectronLayoutService,
  NavigationDrawerService,
  RetainedViewDirective,
  VSCodeService,
  type ViewType,
} from '@ptah-extension/core';
import { SessionLivenessRegistry } from '@ptah-extension/chat-state';
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import { McpServersCardComponent } from '../../molecules/mcp-servers-card.component';
import { WorkspaceSidebarComponent } from '../../organisms/workspace-sidebar.component';
import { NavigationDrawerComponent } from './navigation-drawer.component';

@Component({ selector: 'ptah-mcp-servers-card', template: '' })
class McpCardStub {}

describe('NavigationDrawerComponent', () => {
  const layoutStub = {
    workspaceFolders: signal([
      { path: '/ws/one', name: 'one' },
      { path: '/ws/two', name: 'two' },
    ]),
    activeWorkspaceIndex: signal(0),
    activeWorkspace: signal({ path: '/ws/one', name: 'one' }),
    hasWorkspaceFolders: signal(true),
    workspaceSwitchError: signal<string | null>(null),
    clearWorkspaceSwitchError: jest.fn(() =>
      layoutStub.workspaceSwitchError.set(null),
    ),
    switchWorkspace: jest.fn(),
    removeFolder: jest.fn(),
    addFolder: jest.fn(),
  };

  const appStateStub = {
    currentView: signal<ViewType>('chat'),
    setCurrentView: jest.fn(),
  };

  const machinesStub = {
    pendingApprovalCount: signal(0),
  };

  const livenessStub = {
    liveWorkspaces: signal(new Set<string>(['/ws/one'])),
  };

  afterEach(() => {
    layoutStub.hasWorkspaceFolders.set(true);
    layoutStub.workspaceSwitchError.set(null);
    layoutStub.clearWorkspaceSwitchError.mockClear();
    layoutStub.switchWorkspace.mockReset();
    appStateStub.currentView.set('chat');
    appStateStub.setCurrentView.mockReset();
    machinesStub.pendingApprovalCount.set(0);
    TestBed.resetTestingModule();
  });

  function setup(showSurfaces = true) {
    TestBed.configureTestingModule({
      imports: [NavigationDrawerComponent],
      providers: [
        NavigationDrawerService,
        { provide: ElectronLayoutService, useValue: layoutStub },
        { provide: AppStateManager, useValue: appStateStub },
        { provide: MachinesStore, useValue: machinesStub },
        { provide: SessionLivenessRegistry, useValue: livenessStub },
        {
          provide: VSCodeService,
          useValue: {
            config: signal({ isDevInstance: false }),
            isAvailableRemotely: () => true,
          },
        },
        { provide: Router, useValue: { navigateByUrl: jest.fn() } },
      ],
    });
    TestBed.overrideComponent(WorkspaceSidebarComponent, {
      remove: { imports: [McpServersCardComponent] },
      add: { imports: [McpCardStub] },
    });

    const fixture = TestBed.createComponent(NavigationDrawerComponent);
    fixture.componentRef.setInput('showSurfaces', showSurfaces);
    fixture.detectChanges();

    const drawerService = TestBed.inject(NavigationDrawerService);
    const doc = TestBed.inject(DOCUMENT);
    const opener = doc.createElement('button');
    opener.textContent = 'Menu';
    doc.body.appendChild(opener);
    opener.focus();

    return { fixture, drawerService, opener };
  }

  it('opens on the left with min(88vw, 360px) width, session placeholder, and surfaces grid', () => {
    const { fixture, drawerService, opener } = setup();

    expect(
      document.querySelector('[data-testid="native-drawer-panel"]'),
    ).toBeNull();

    drawerService.open(opener);
    fixture.detectChanges();

    const panel = document.querySelector<HTMLElement>(
      '[data-testid="native-drawer-panel"]',
    );
    expect(panel).not.toBeNull();
    expect(
      fixture.nativeElement.querySelector('ptah-native-drawer')?.id ?? '',
    ).toBe('');
    expect(panel?.querySelector('#ptah-navigation-drawer')).not.toBeNull();
    expect(panel?.classList.contains('ptah-drawer-panel-left')).toBe(true);
    expect(panel?.className).toContain('w-[min(88vw,360px)]');
    expect(panel?.classList.contains('ptah-nav-drawer-safe')).toBe(true);

    expect(
      panel
        ?.querySelector('[data-testid="drawer-sessions-placeholder"]')
        ?.textContent?.trim(),
    ).toBe('No sessions to display');
    expect(
      panel?.querySelector('[data-testid="nav-surfaces-grid"]'),
    ).not.toBeNull();

    drawerService.close();
    fixture.detectChanges();
    opener.remove();
  });

  it('closes on Escape, backdrop click, and returns focus to opener', () => {
    const { fixture, drawerService, opener } = setup();
    const focusSpy = jest.spyOn(opener, 'focus');

    drawerService.open(opener);
    fixture.detectChanges();
    expect(drawerService.isOpen()).toBe(true);

    // Escape closes
    const panel = document.querySelector<HTMLElement>(
      '[data-testid="native-drawer-panel"]',
    );
    const container = panel?.closest('cdk-dialog-container');
    container?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    fixture.detectChanges();
    expect(drawerService.isOpen()).toBe(false);
    expect(focusSpy).toHaveBeenCalled();

    // Backdrop click closes
    drawerService.open(opener);
    fixture.detectChanges();
    expect(drawerService.isOpen()).toBe(true);
    document.querySelector<HTMLElement>('.cdk-overlay-backdrop')?.click();
    fixture.detectChanges();
    expect(drawerService.isOpen()).toBe(false);

    opener.remove();
  });

  it('expands workspace switcher in place and closes drawer on workspace or surface selection', () => {
    const { fixture, drawerService, opener } = setup();
    const focusSpy = jest.spyOn(opener, 'focus');

    drawerService.open(opener);
    fixture.detectChanges();

    const switcher = document.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-workspace-switcher"]',
    );
    expect(switcher?.getAttribute('aria-expanded')).toBe('false');
    switcher?.click();
    fixture.detectChanges();
    expect(switcher?.getAttribute('aria-expanded')).toBe('true');

    const rows = document.querySelectorAll<HTMLButtonElement>(
      '[data-testid="workspace-row-button"]',
    );
    expect(rows).toHaveLength(2);
    rows[1].click();
    fixture.detectChanges();
    expect(layoutStub.switchWorkspace).toHaveBeenCalledWith(1);
    expect(drawerService.isOpen()).toBe(false);
    expect(focusSpy).toHaveBeenCalled();

    // Re-open and select a surface
    drawerService.open(opener);
    fixture.detectChanges();
    const selectedSpy = jest.fn();
    fixture.componentInstance.surfaceSelected.subscribe(selectedSpy);

    document
      .querySelector<HTMLButtonElement>('[data-testid="nav-surface-tasks"]')
      ?.click();
    fixture.detectChanges();

    expect(selectedSpy).toHaveBeenCalledWith('tasks');
    expect(drawerService.isOpen()).toBe(false);
    opener.remove();
  });

  it('renders a registered session-list portal even while its source host is detached by *ptahRetainWhile, and returns focus on close', () => {
    @Component({
      standalone: true,
      imports: [RetainedViewDirective],
      template: `
        <div *ptahRetainWhile="active()">
          <ng-template #sessionPortal>
            <div data-testid="portal-session-list">
              <button
                type="button"
                data-testid="portal-session-row"
                aria-current="true"
                (click)="selectSession()"
              >
                {{ sessionLabel() }}
              </button>
            </div>
          </ng-template>
        </div>
      `,
    })
    class RetainedPortalHostComponent {
      private readonly drawer = inject(NavigationDrawerService);
      private readonly vcr = inject(ViewContainerRef);
      readonly active = signal(true);
      readonly sessionLabel = signal('Session Alpha');
      private readonly tpl =
        viewChild.required<TemplateRef<unknown>>('sessionPortal');

      register(): TemplatePortal<unknown> {
        const portal = new TemplatePortal(this.tpl(), this.vcr);
        this.drawer.registerSessionListPortal(portal);
        return portal;
      }

      selectSession(): void {
        this.drawer.close();
      }
    }

    const { fixture, drawerService, opener } = setup();
    const portalHostFixture = TestBed.createComponent(
      RetainedPortalHostComponent,
    );
    portalHostFixture.detectChanges();
    portalHostFixture.componentInstance.register();
    fixture.detectChanges();

    // Detach the retained canvas row (simulating navigating away from Chat).
    portalHostFixture.componentInstance.active.set(false);
    portalHostFixture.detectChanges();

    const focusSpy = jest.spyOn(opener, 'focus');
    drawerService.open(opener);
    fixture.detectChanges();

    const panel = document.querySelector<HTMLElement>(
      '[data-testid="native-drawer-panel"]',
    );
    expect(
      panel?.querySelector('[data-testid="drawer-sessions-placeholder"]'),
    ).toBeNull();
    const row = panel?.querySelector<HTMLButtonElement>(
      '[data-testid="portal-session-row"]',
    );
    expect(row?.textContent?.trim()).toBe('Session Alpha');

    // Signal updates keep propagating into the portal even while retained host is detached.
    portalHostFixture.componentInstance.sessionLabel.set('Session Beta');
    fixture.detectChanges();
    expect(row?.textContent?.trim()).toBe('Session Beta');

    // Selecting a session closes the drawer and returns focus to the opener.
    row?.click();
    fixture.detectChanges();
    expect(drawerService.isOpen()).toBe(false);
    expect(focusSpy).toHaveBeenCalled();

    portalHostFixture.destroy();
    opener.remove();
  });

  it('shows and dismisses the refused workspace switch error alert in the drawer', () => {
    const { fixture, drawerService, opener } = setup();

    layoutStub.workspaceSwitchError.set(
      'This workspace is unavailable remotely.',
    );
    drawerService.open(opener);
    fixture.detectChanges();

    const alert = document.querySelector<HTMLElement>(
      '[data-testid="drawer-workspace-switch-error"]',
    );
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain(
      'This workspace is unavailable remotely.',
    );

    const dismiss = document.querySelector<HTMLButtonElement>(
      '[data-testid="drawer-workspace-switch-error-dismiss"]',
    );
    expect(dismiss?.className).toContain('min-h-[44px]');
    expect(dismiss?.className).toContain('min-w-[44px]');
    dismiss?.click();
    fixture.detectChanges();

    expect(layoutStub.clearWorkspaceSwitchError).toHaveBeenCalled();
    expect(
      document.querySelector('[data-testid="drawer-workspace-switch-error"]'),
    ).toBeNull();

    drawerService.close();
    fixture.detectChanges();
    opener.remove();
  });

  it('omits the surfaces grid when showSurfaces is false while keeping workspaces and sessions', () => {
    const { fixture, drawerService, opener } = setup();
    fixture.componentRef.setInput('showSurfaces', false);
    drawerService.open(opener);
    fixture.detectChanges();

    expect(
      document.querySelector('[data-testid="nav-surfaces-grid"]'),
    ).toBeNull();
    expect(
      document.querySelector('[data-testid="drawer-workspace-switcher"]'),
    ).not.toBeNull();
    expect(
      document.querySelector('[data-testid="drawer-sessions-placeholder"]'),
    ).not.toBeNull();

    drawerService.close();
    fixture.detectChanges();
    opener.remove();
  });
});
