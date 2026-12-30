/**
 * U5 placement in the Electron shell (TASK_2026_2458 P1, plan 3.3 "Renderer"):
 *   - the shell hosts `<ptah-remote-access-toast />` exactly once, next to the notification
 *     snackbar, so the "New device paired" toast shows also while Settings is closed;
 *   - a remote (paired browser) client never renders it (R-P1-31).
 */
import { CUSTOM_ELEMENTS_SCHEMA, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { RouterOutlet, provideRouter } from '@angular/router';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
  ElectronLayoutService,
  SurfaceRouterService,
  VSCodeService,
} from '@ptah-extension/core';
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ElectronShellComponent } from './electron-shell.component';
import { ClosedTabSessionEnderService } from '../../services/closed-tab-session-ender.service';
import { RemoteAccessToastComponent } from '../../settings/advanced/remote-access/remote-access-toast.component';
import {
  RemoteAccessStore,
  type RemoteAccessToast,
} from '../../settings/advanced/remote-access/remote-access.store';

describe('ElectronShellComponent remote access toast (U5)', () => {
  let fixture: ComponentFixture<ElectronShellComponent>;
  const toast = signal<RemoteAccessToast | null>(null);

  async function mount(isRemoteClient: boolean): Promise<void> {
    await TestBed.configureTestingModule({
      imports: [ElectronShellComponent],
      providers: [
        { provide: ClosedTabSessionEnderService, useValue: {} },
        provideRouter([]),
        {
          provide: ElectronLayoutService,
          useValue: {
            hasWorkspaceFolders: signal(true),
            workspaceResolved: signal(true),
            pendingWorkspaceName: signal<string | null>(null),
            workspaceSidebarVisible: signal(false),
            workspaceSidebarWidth: signal(240),
            editorPanelVisible: signal(false),
            editorPanelWidth: signal(320),
          },
        },
        {
          provide: AppStateManager,
          useValue: {
            currentView: signal('chat'),
            openConfigurationSurface: signal<ConfigurationSurfaceId | null>(
              null,
            ),
            configurationSurfaceRemountTick: signal(0),
            thothFirstRunDismissed: signal(true),
            canSwitchViews: signal(true),
            setCurrentView: jest.fn(),
            dismissThothFirstRun: jest.fn(),
          },
        },
        {
          provide: SurfaceRouterService,
          useValue: {
            remountActiveSurface: jest.fn(),
            pendingSurface: jest.fn(() => null),
            navigateToSurface: jest.fn().mockResolvedValue('navigated'),
          },
        },
        {
          provide: MachinesStore,
          useValue: { pendingApprovalCount: signal(0) },
        },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: true,
            isRemoteClient,
            isAvailableRemotely: () => true,
            getPtahIconUri: () => 'icon.png',
            config: () => ({ platform: 'linux' }),
          },
        },
        {
          provide: RemoteAccessStore,
          useValue: { toast, dismissToast: jest.fn() },
        },
      ],
    })
      .overrideComponent(ElectronShellComponent, {
        set: {
          imports: [RouterOutlet, RemoteAccessToastComponent],
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(ElectronShellComponent);
    fixture.detectChanges();
  }

  afterEach(() => {
    fixture?.destroy();
    TestBed.resetTestingModule();
    toast.set(null);
  });

  it('declares the toast once, guarded, right after the notification snackbar', () => {
    const source = readFileSync(
      resolve(__dirname, 'electron-shell.component.ts'),
      'utf8',
    );
    expect(source.match(/<ptah-remote-access-toast\b/g)).toHaveLength(1);
    const snackbar = source.indexOf('<ptah-notification-snackbar');
    const guard = source.indexOf('@if (showRemoteAccessToast)');
    expect(snackbar).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(snackbar);
    expect(source.indexOf('<ptah-remote-access-toast')).toBeGreaterThan(guard);
  });

  it('renders the toast in the desktop window and shows the paired label', async () => {
    await mount(false);
    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelectorAll('ptah-remote-access-toast')).toHaveLength(
      1,
    );
    toast.set({ id: 1, message: 'New device paired: My phone' });
    fixture.detectChanges();
    expect(
      element
        .querySelector('[data-testid="remote-access-toast"]')
        ?.textContent?.trim(),
    ).toBe('New device paired: My phone');
  });

  it('never renders the toast in a remote client', async () => {
    await mount(true);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        'ptah-remote-access-toast',
      ),
    ).toBeNull();
  });
});
