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
  const switchWorkspace = jest.fn((index: number) => {
    activeWorkspaceIndex.set(index);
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
    workspaceFolders,
    switchWorkspace,
    removeFolder,
    addFolder,
    activeWorkspaceIndex,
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
      el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-button"]',
      ),
    );
    expect(rowButtons).toHaveLength(2);
    expect(rowButtons.every((b) => b.tagName === 'BUTTON')).toBe(true);
    expect(rowButtons.every((b) => b.type === 'button')).toBe(true);

    // No nested buttons inside a workspace row button
    expect(rowButtons[0].querySelector('button')).toBeNull();

    rowButtons[1].click();
    expect(switchWorkspace).toHaveBeenCalledWith(1);
  });

  it('renders 48px rows with aria-current (no radiogroup/radio) and a row menu for Remove in compact mode', () => {
    const { el } = setup({ mode: 'compact' });
    expect(el.querySelector('[role="radiogroup"]')).toBeNull();

    const rows = Array.from(
      el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-button"]',
      ),
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.getAttribute('role') === null)).toBe(true);
    expect(rows.every((r) => r.getAttribute('aria-checked') === null)).toBe(
      true,
    );
    expect(rows[0].getAttribute('aria-current')).toBe('true');
    expect(rows[1].getAttribute('aria-current')).toBeNull();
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
  });

  it('moves focus to the row menu item on open, closes on click outside menu+trigger, and returns focus to trigger on Escape', () => {
    const { fixture, el } = setup({ mode: 'compact' });
    document.body.appendChild(el);
    try {
      const triggers = el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      );
      triggers[1].focus();
      triggers[1].click();
      fixture.detectChanges();

      const removeItem = el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-remove-menuitem"]',
      );
      expect(removeItem).not.toBeNull();
      expect(document.activeElement).toBe(removeItem);

      // Escape closes and returns focus to the trigger while stopping propagation
      const parentEscSpy = jest.fn();
      document.body.addEventListener('keydown', parentEscSpy);
      removeItem?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      document.body.removeEventListener('keydown', parentEscSpy);

      expect(
        el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
      ).toBeNull();
      expect(document.activeElement).toBe(triggers[1]);
      expect(parentEscSpy).not.toHaveBeenCalled();

      // Re-open and click outside menu and trigger (even on another element inside sidebar)
      triggers[0].click();
      fixture.detectChanges();
      expect(
        el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
      ).not.toBeNull();

      el.querySelector<HTMLButtonElement>(
        '[aria-label="Add workspace folder"]',
      )?.click();
      fixture.detectChanges();
      expect(
        el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
      ).toBeNull();

      // Re-open and click outside sidebar host completely
      triggers[0].click();
      fixture.detectChanges();
      expect(
        el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
      ).not.toBeNull();

      document.body.click();
      fixture.detectChanges();
      expect(
        el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
      ).toBeNull();
    } finally {
      el.remove();
    }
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

  it('restores focus to the row menu trigger when removal fails and focuses a surviving target when removal succeeds', async () => {
    const { fixture, el, removeFolder, workspaceFolders } = setup({
      mode: 'compact',
    });
    document.body.appendChild(el);
    try {
      // Failure case: removeFolder resolves false -> focus returns to row trigger
      removeFolder.mockResolvedValueOnce(false);
      const triggers = () =>
        el.querySelectorAll<HTMLButtonElement>(
          '[data-testid="workspace-row-menu-trigger"]',
        );
      triggers()[1].click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-remove-menuitem"]',
      )?.click();
      await Promise.resolve();
      fixture.detectChanges();
      expect(document.activeElement).toBe(triggers()[1]);

      // Success case: removeFolder removes item 1 -> focus moves to surviving row 0
      removeFolder.mockImplementationOnce(async (index: number) => {
        workspaceFolders.update((list) => list.filter((_, i) => i !== index));
        return true;
      });
      triggers()[1].click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-remove-menuitem"]',
      )?.click();
      await Promise.resolve();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const remainingRows = el.querySelectorAll<HTMLButtonElement>(
        '[data-testid="workspace-row-button"]',
      );
      expect(remainingRows).toHaveLength(1);
      expect(document.activeElement).toBe(remainingRows[0]);
    } finally {
      el.remove();
    }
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

  it('ignores stale deferred removal (true, false, rejection) once another row menu opens', async () => {
    for (const outcome of [
      'resolve-true',
      'resolve-false',
      'reject',
    ] as const) {
      const { fixture, el, removeFolder, workspaceFolders } = setup({
        mode: 'compact',
      });
      document.body.appendChild(el);
      try {
        let resolveRemoval!: (value: boolean) => void;
        let rejectRemoval!: (reason: unknown) => void;
        removeFolder.mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve, reject) => {
              resolveRemoval = resolve;
              rejectRemoval = reject;
            }),
        );

        const triggers = () =>
          el.querySelectorAll<HTMLButtonElement>(
            '[data-testid="workspace-row-menu-trigger"]',
          );

        // Start removal on row A (index 0)
        triggers()[0].click();
        fixture.detectChanges();
        el.querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-remove-menuitem"]',
        )?.click();
        fixture.detectChanges();

        // While removal of A is pending, open row B's menu (index 1)
        triggers()[1].click();
        fixture.detectChanges();
        const menuItemB = el.querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-remove-menuitem"]',
        );
        expect(menuItemB).not.toBeNull();
        expect(document.activeElement).toBe(menuItemB);

        if (outcome === 'resolve-true') {
          workspaceFolders.set([{ path: '/ws/beta', name: 'beta' }]);
          resolveRemoval(true);
        } else if (outcome === 'resolve-false') {
          resolveRemoval(false);
        } else {
          rejectRemoval(new Error('RPC failed'));
        }
        await Promise.resolve();
        await Promise.resolve();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(
          el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
        ).toBe(menuItemB);
        expect(document.activeElement).toBe(menuItemB);
      } finally {
        el.remove();
        TestBed.resetTestingModule();
      }
    }
  });

  it('targets failure focus by folder path when workspace order shifts and handles destroy/last-workspace safely', async () => {
    const { fixture, el, removeFolder, workspaceFolders } = setup({
      mode: 'compact',
      folders: [
        { path: '/ws/alpha', name: 'alpha' },
        { path: '/ws/beta', name: 'beta' },
      ],
    });
    document.body.appendChild(el);
    try {
      let resolveRemoval!: (value: boolean) => void;
      removeFolder.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveRemoval = resolve;
          }),
      );

      const triggers = () =>
        el.querySelectorAll<HTMLButtonElement>(
          '[data-testid="workspace-row-menu-trigger"]',
        );
      triggers()[0].click();
      fixture.detectChanges();
      el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-remove-menuitem"]',
      )?.click();
      fixture.detectChanges();

      // Another workspace is prepended before removal resolves false: /ws/alpha moves from index 0 to index 1
      workspaceFolders.set([
        { path: '/ws/zero', name: 'zero' },
        { path: '/ws/alpha', name: 'alpha' },
        { path: '/ws/beta', name: 'beta' },
      ]);
      fixture.detectChanges();

      resolveRemoval(false);
      await Promise.resolve();
      fixture.detectChanges();

      const alphaTrigger = el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"][data-workspace-path="/ws/alpha"]',
      );
      expect(alphaTrigger).not.toBeNull();
      expect(document.activeElement).toBe(alphaTrigger);
    } finally {
      el.remove();
      TestBed.resetTestingModule();
    }

    // Removing the last workspace when Add Folder is unavailable completes safely
    const single = setup({
      mode: 'compact',
      folders: [{ path: '/ws/only', name: 'only' }],
      addFolderAllowed: false,
    });
    document.body.appendChild(single.el);
    try {
      single.removeFolder.mockImplementationOnce(async () => {
        single.workspaceFolders.set([]);
        return true;
      });
      single.el
        .querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-menu-trigger"]',
        )
        ?.click();
      single.fixture.detectChanges();
      single.el
        .querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-remove-menuitem"]',
        )
        ?.click();
      await Promise.resolve();
      single.fixture.detectChanges();
      await single.fixture.whenStable();
      single.fixture.detectChanges();
      expect(
        single.el.querySelectorAll('[data-testid="workspace-row-button"]'),
      ).toHaveLength(0);
    } finally {
      single.el.remove();
      TestBed.resetTestingModule();
    }

    // Destroying the component while removal is pending does not throw or schedule restoration
    const destroyedCase = setup({
      mode: 'compact',
      folders: [{ path: '/ws/only', name: 'only' }],
    });
    let resolveDestroyed!: (value: boolean) => void;
    destroyedCase.removeFolder.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveDestroyed = resolve;
        }),
    );
    destroyedCase.el
      .querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-menu-trigger"]',
      )
      ?.click();
    destroyedCase.fixture.detectChanges();
    destroyedCase.el
      .querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-remove-menuitem"]',
      )
      ?.click();
    destroyedCase.fixture.destroy();
    resolveDestroyed(true);
    await Promise.resolve();
  });

  it('preserves keyboard focus moved to another workspace trigger during deferred removal (true, false, rejection) and still recovers lost focus', async () => {
    for (const outcome of [
      'resolve-true',
      'resolve-false',
      'reject',
    ] as const) {
      const { fixture, el, removeFolder, workspaceFolders } = setup({
        mode: 'compact',
      });
      document.body.appendChild(el);
      try {
        let resolveRemoval!: (value: boolean) => void;
        let rejectRemoval!: (reason: unknown) => void;
        removeFolder.mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve, reject) => {
              resolveRemoval = resolve;
              rejectRemoval = reject;
            }),
        );

        const triggers = () =>
          el.querySelectorAll<HTMLButtonElement>(
            '[data-testid="workspace-row-menu-trigger"]',
          );

        // Start removal on row A (index 0)
        triggers()[0].click();
        fixture.detectChanges();
        el.querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-remove-menuitem"]',
        )?.click();
        fixture.detectChanges();

        // While removal of A is pending, Tab to row B's trigger without clicking/opening B's menu
        const triggerB = triggers()[1];
        triggerB.focus();
        expect(document.activeElement).toBe(triggerB);

        if (outcome === 'resolve-true') {
          workspaceFolders.set([{ path: '/ws/beta', name: 'beta' }]);
          resolveRemoval(true);
        } else if (outcome === 'resolve-false') {
          resolveRemoval(false);
        } else {
          rejectRemoval(new Error('RPC failed'));
        }
        await Promise.resolve();
        await Promise.resolve();
        fixture.detectChanges();
        await fixture.whenStable();
        fixture.detectChanges();

        expect(
          el.querySelector('[data-testid="workspace-row-remove-menuitem"]'),
        ).toBeNull();
        expect(document.activeElement).toBe(triggerB);
      } finally {
        el.remove();
        TestBed.resetTestingModule();
      }
    }

    // Lost/disconnected focus during deferred removal still recovers to surviving row on success
    const lostSuccess = setup({ mode: 'compact' });
    document.body.appendChild(lostSuccess.el);
    try {
      let resolveSuccess!: (value: boolean) => void;
      lostSuccess.removeFolder.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSuccess = resolve;
          }),
      );
      lostSuccess.el
        .querySelectorAll<HTMLButtonElement>(
          '[data-testid="workspace-row-menu-trigger"]',
        )[0]
        .click();
      lostSuccess.fixture.detectChanges();
      lostSuccess.el
        .querySelector<HTMLButtonElement>(
          '[data-testid="workspace-row-remove-menuitem"]',
        )
        ?.click();
      lostSuccess.fixture.detectChanges();

      const tempButton = document.createElement('button');
      document.body.appendChild(tempButton);
      tempButton.focus();
      tempButton.remove();

      lostSuccess.workspaceFolders.set([{ path: '/ws/beta', name: 'beta' }]);
      resolveSuccess(true);
      await Promise.resolve();
      lostSuccess.fixture.detectChanges();
      await lostSuccess.fixture.whenStable();
      lostSuccess.fixture.detectChanges();

      const survivingRow = lostSuccess.el.querySelector<HTMLButtonElement>(
        '[data-testid="workspace-row-button"]',
      );
      expect(survivingRow).not.toBeNull();
      expect(document.activeElement).toBe(survivingRow);
    } finally {
      lostSuccess.el.remove();
      TestBed.resetTestingModule();
    }
  });
});
