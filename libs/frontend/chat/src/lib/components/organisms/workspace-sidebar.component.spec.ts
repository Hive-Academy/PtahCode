import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { ElectronLayoutService, VSCodeService } from '@ptah-extension/core';
import { SessionLivenessRegistry } from '@ptah-extension/chat-state';
import { WorkspaceSidebarComponent } from './workspace-sidebar.component';
import { McpServersCardComponent } from '../molecules/mcp-servers-card.component';

@Component({ selector: 'ptah-mcp-servers-card', template: '' })
class McpCardStub {}

interface SetupOpts {
  folders?: Array<{ path: string; name: string }>;
  activeIndex?: number;
  addFolderAllowed?: boolean;
  switchError?: string | null;
  mode?: 'sidebar' | 'compact';
}

function setup(opts: SetupOpts = {}) {
  const workspaceFolders = signal(
    opts.folders ?? [
      { path: '/ws/alpha', name: 'alpha' },
      { path: '/ws/beta', name: 'beta' },
    ],
  );
  const activeWorkspaceIndex = signal(opts.activeIndex ?? 0);
  const workspaceSwitchError = signal<string | null>(opts.switchError ?? null);
  const switchWorkspace = jest.fn((index: number) => {
    if (opts.switchError === undefined) {
      activeWorkspaceIndex.set(index);
    }
  });
  const removeFolder = jest.fn().mockResolvedValue(true);
  const addFolder = jest.fn().mockResolvedValue('added');

  const isAvailableRemotely = jest.fn(
    (method: string) =>
      method !== 'workspace:addFolder' || (opts.addFolderAllowed ?? true),
  );

  TestBed.configureTestingModule({
    imports: [WorkspaceSidebarComponent],
    providers: [
      {
        provide: VSCodeService,
        useValue: {
          config: signal({ isDevInstance: false }),
          isAvailableRemotely,
        },
      },
      { provide: Router, useValue: { navigateByUrl: jest.fn() } },
      {
        provide: ElectronLayoutService,
        useValue: {
          workspaceFolders,
          activeWorkspaceIndex,
          workspaceSwitchError,
          switchWorkspace,
          removeFolder,
          addFolder,
        },
      },
      {
        provide: SessionLivenessRegistry,
        useValue: { liveWorkspaces: signal(new Set(['/ws/alpha'])) },
      },
    ],
  });
  TestBed.overrideComponent(WorkspaceSidebarComponent, {
    remove: { imports: [McpServersCardComponent] },
    add: { imports: [McpCardStub] },
  });

  const fixture = TestBed.createComponent(WorkspaceSidebarComponent);
  if (opts.mode) {
    fixture.componentRef.setInput('mode', opts.mode);
  }
  fixture.detectChanges();

  const el = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    el,
    switchWorkspace,
    removeFolder,
    addFolder,
    activeWorkspaceIndex,
    workspaceSwitchError,
    isAvailableRemotely,
  };
}

describe('WorkspaceSidebarComponent', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
  });

  it('renders workspace rows as native buttons (not clickable divs) in sidebar mode', () => {
    const { el, switchWorkspace } = setup({ mode: 'sidebar' });

    const rowButtons = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[data-testid="workspace-row-button"]'),
    );
    expect(rowButtons).toHaveLength(2);
    expect(rowButtons.every((b) => b.tagName === 'BUTTON')).toBe(true);
    expect(rowButtons.every((b) => b.type === 'button')).toBe(true);

    // No nested buttons inside a workspace row button
    expect(rowButtons[0].querySelector('button')).toBeNull();

    rowButtons[1].click();
    expect(switchWorkspace).toHaveBeenCalledWith(1);
  });

  it('renders 48px radio rows and a row menu for Remove in compact mode', () => {
    const { el, removeFolder, switchWorkspace } = setup({ mode: 'compact' });
    const selectedSpy = jest.fn();
    // Re-read via root component debug isn't needed if we check DOM + click
    const rows = Array.from(
      el.querySelectorAll<HTMLButtonElement>('[data-testid="workspace-row-button"]'),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.getAttribute('role') === 'radio')).toBe(true);
    expect(rows[0].getAttribute('aria-checked')).toBe('true');
    expect(rows[1].getAttribute('aria-checked')).toBe('false');
    expect(rows.every((r) => r.classList.contains('min-h-[48px]'))).toBe(true);

    // Remove is not shown inline as a hover-only button; it lives inside the row menu.
    expect(
      el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
    ).toBeNull();

    const menuTriggers = Array.from(
      el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      ),
    );
    expect(menuTriggers).toHaveLength(2);
    expect(menuTriggers[0].classList.contains('opacity-0')).toBe(false);
    expect(menuTriggers[0].getAttribute('aria-label')).toContain('alpha');

    menuTriggers[0].click();
    const fixtureEl = el;
    // Detect changes via clicking triggers angular CD? No, call detectChanges on TestBed? No, let's check after CD in a dedicated test or via click.
    void selectedSpy;
    void removeFolder;
    void switchWorkspace;
    void fixtureEl;
  });

  it('opens the row menu in compact mode and invokes removeFolder', () => {
    const { fixture, el, removeFolder } = setup({ mode: 'compact' });
    const triggers = el.querySelectorAll<HTMLButtonElement>(
      '[data-testid="workspace-row-menu-trigger"]',
    );
    triggers[1].click();
    fixture.detectChanges();

    const removeItem = el.querySelector<HTMLButtonElement>(
      '[data-testid="workspace-row-remove-menuitem"]',
    );
    expect(removeItem).not.toBeNull();
    expect(removeItem?.getAttribute('role')).toBe('menuitem');
    expect(removeItem?.textContent?.trim()).toBe('Remove workspace');

    removeItem?.click();
    fixture.detectChanges();
    expect(removeFolder).toHaveBeenCalledWith(1);
  });

  it('emits workspaceSelected when switching workspace in compact mode', () => {
    const { fixture, el, switchWorkspace } = setup({ mode: 'compact' });
    const selected = jest.fn();
    fixture.componentInstance.workspaceSelected.subscribe(selected);

    const rows = el.querySelectorAll<HTMLButtonElement>(
      '[data-testid="workspace-row-button"]',
    );
    rows[1].click();
    expect(switchWorkspace).toHaveBeenCalledWith(1);
    expect(selected).toHaveBeenCalledWith(1);
  });

  it('hides Add Folder when isAvailableRemotely("workspace:addFolder") is false', () => {
    const allowed = setup({ addFolderAllowed: true });
    expect(
      allowed.el.querySelector('[aria-label="Add workspace folder"]'),
    ).not.toBeNull();
    TestBed.resetTestingModule();

    const forbidden = setup({ addFolderAllowed: false });
    expect(
      forbidden.el.querySelector('[aria-label="Add workspace folder"]'),
    ).toBeNull();
  });

  it('displays the remote refusal message and keeps the active workspace', () => {
    const { el, activeWorkspaceIndex } = setup({
      mode: 'compact',
      activeIndex: 0,
      switchError: 'This workspace is unavailable remotely.',
    });

    const alert = el.querySelector('[data-testid="workspace-switch-error"]');
    expect(alert?.textContent?.trim()).toBe(
      'This workspace is unavailable remotely.',
    );
    expect(activeWorkspaceIndex()).toBe(0);
  });
});
