import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  ClaudeRpcService,
  type ConfigurationSurfaceId,
  type MotionStyleName,
  ThemeService,
  type ThemeName,
  VSCodeService,
} from '@ptah-extension/core';
import { ShellMoreMenuComponent } from './shell-more-menu.component';

describe('ShellMoreMenuComponent', () => {
  const appStateStub = {
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    thothFirstRunDismissed: signal(true),
    dismissThothFirstRun: jest.fn(),
    setCurrentView: jest.fn(),
  };

  let currentTheme: ReturnType<typeof signal<ThemeName>>;

  afterEach(() => {
    TestBed.resetTestingModule();
    appStateStub.setCurrentView.mockReset();
  });

  function setup(opts?: {
    showGit?: boolean;
    setupAttentionCount?: number;
    setupRunningCount?: number;
  }) {
    currentTheme = signal<ThemeName>('anubis');
    const accent = signal<'gold' | 'rose' | 'moonstone'>('gold');
    const scene = signal<Parameters<ThemeService['setScene']>[0]>('pyramid');
    const motionStyle = signal<MotionStyleName>('rise');

    TestBed.configureTestingModule({
      imports: [ShellMoreMenuComponent],
      providers: [
        { provide: AppStateManager, useValue: appStateStub },
        { provide: VSCodeService, useValue: { isElectron: true } },
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: ThemeService,
          useValue: {
            currentTheme: currentTheme.asReadonly(),
            accent: accent.asReadonly(),
            setTheme: jest.fn((name: ThemeName) => currentTheme.set(name)),
            glassEffects: signal(true).asReadonly(),
            setGlassEffects: jest.fn(),
            setAccent: jest.fn(),
            setScene: jest.fn(),
            scene: scene.asReadonly(),
            motionStyle: motionStyle.asReadonly(),
            setMotionStyle: jest.fn(),
          },
        },
      ],
    });

    const fixture = TestBed.createComponent(ShellMoreMenuComponent);
    if (opts?.showGit !== undefined) {
      fixture.componentRef.setInput('showGit', opts.showGit);
    }
    if (opts?.setupAttentionCount !== undefined) {
      fixture.componentRef.setInput(
        'setupAttentionCount',
        opts.setupAttentionCount,
      );
    }
    if (opts?.setupRunningCount !== undefined) {
      fixture.componentRef.setInput(
        'setupRunningCount',
        opts.setupRunningCount,
      );
    }
    fixture.detectChanges();
    return {
      fixture,
      el: fixture.nativeElement as HTMLElement,
    };
  }

  function trigger(el: HTMLElement): HTMLButtonElement | null {
    return el.querySelector<HTMLButtonElement>(
      '[data-testid="compact-more-menu-button"]',
    );
  }

  /**
   * jsdom does not implement popover="auto" / popovertarget natively; wire the real
   * ThemeToggleComponent trigger and panel to simulate native top-layer toggle and
   * unprevented Escape light-dismissal.
   */
  function wireJsdomPopover(
    menu: HTMLElement,
    detectChanges: () => void,
  ): {
    themeTrigger: HTMLButtonElement;
    themePanel: HTMLElement;
    showSpy: jest.Mock;
    hideSpy: jest.Mock;
  } {
    const themeTrigger = menu.querySelector<HTMLButtonElement>(
      '[aria-label="Change theme"]',
    );
    const themePanel = menu.querySelector<HTMLElement>(
      '[popover][role="dialog"]',
    );
    if (!themeTrigger || !themePanel) {
      throw new Error(
        'Expected real ThemeToggleComponent trigger and popover panel',
      );
    }
    let open = false;
    const dispatchToggle = (newState: 'open' | 'closed'): void => {
      const ev = new Event('beforetoggle');
      Object.defineProperty(ev, 'newState', { value: newState });
      themePanel.dispatchEvent(ev);
      detectChanges();
    };
    const showSpy = jest.fn(() => {
      if (open) return;
      open = true;
      dispatchToggle('open');
    });
    const hideSpy = jest.fn(() => {
      if (!open) return;
      open = false;
      dispatchToggle('closed');
    });
    themePanel.showPopover = showSpy;
    themePanel.hidePopover = hideSpy;
    themeTrigger.addEventListener('click', () => {
      if (open) hideSpy();
      else showSpy();
    });
    themePanel.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented && open) {
        hideSpy();
      }
    });
    return { themeTrigger, themePanel, showSpy, hideSpy };
  }

  it('renders a 44x44 labelled More actions button closed by default', () => {
    const { el } = setup();
    const btn = trigger(el);
    expect(btn).not.toBeNull();
    expect(btn?.getAttribute('aria-label')).toBe('More actions');
    expect(btn?.getAttribute('aria-expanded')).toBe('false');
    expect(btn?.classList.contains('min-w-[44px]')).toBe(true);
    expect(btn?.classList.contains('min-h-[44px]')).toBe(true);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('opens menu with global config actions, real theme toggle menuitem, and Git when showGit is true', () => {
    const { fixture, el } = setup({
      showGit: true,
      setupAttentionCount: 2,
      setupRunningCount: 1,
    });
    const gitSpy = jest.fn();
    const setupSpy = jest.fn();
    fixture.componentInstance.gitClicked.subscribe(gitSpy);
    fixture.componentInstance.setupOpen.subscribe(setupSpy);

    trigger(el)?.click();
    fixture.detectChanges();

    expect(trigger(el)?.getAttribute('aria-expanded')).toBe('true');
    const menu = document.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(
      menu?.querySelector('[data-test="config-menu-item-thoth"]'),
    ).not.toBeNull();
    expect(
      menu?.querySelector('[data-test="config-menu-item-marketplace"]'),
    ).not.toBeNull();
    expect(
      menu?.querySelector('[data-test="config-menu-item-setup-hub"]'),
    ).not.toBeNull();
    expect(
      menu?.querySelector('[data-test="config-menu-item-settings"]'),
    ).not.toBeNull();

    const themeBtn = menu?.querySelector<HTMLButtonElement>(
      '[aria-label="Change theme"]',
    );
    expect(themeBtn).not.toBeNull();
    expect(themeBtn?.getAttribute('role')).toBe('menuitem');

    const gitItem = menu?.querySelector<HTMLButtonElement>(
      '[data-testid="more-menu-git"]',
    );
    expect(gitItem).not.toBeNull();
    expect(gitItem?.classList.contains('min-h-[48px]')).toBe(true);

    gitItem?.click();
    fixture.detectChanges();
    expect(gitSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('hides Git row when showGit is false and delegates Setup', () => {
    const { fixture, el } = setup({ showGit: false });
    const setupSpy = jest.fn();
    fixture.componentInstance.setupOpen.subscribe(setupSpy);

    trigger(el)?.click();
    fixture.detectChanges();

    const menu = document.querySelector('[role="menu"]');
    expect(menu?.querySelector('[data-testid="more-menu-git"]')).toBeNull();

    menu
      ?.querySelector<HTMLButtonElement>(
        '[data-test="config-menu-item-setup-hub"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(setupSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });

  it('navigates across real ThemeTrigger with ArrowDown/ArrowUp without opening Theme picker (with and without Git)', () => {
    for (const showGit of [true, false]) {
      const { fixture, el } = setup({ showGit });
      const btn = trigger(el);
      expect(btn).not.toBeNull();

      btn?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      fixture.detectChanges();
      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      expect(menu).not.toBeNull();
      if (!menu) continue;

      const { themeTrigger, showSpy } = wireJsdomPopover(menu, () =>
        fixture.detectChanges(),
      );
      const thoth = menu.querySelector<HTMLButtonElement>(
        '[data-test="config-menu-item-thoth"]',
      );
      const settings = menu.querySelector<HTMLButtonElement>(
        '[data-test="config-menu-item-settings"]',
      );
      const gitItem = menu.querySelector<HTMLButtonElement>(
        '[data-testid="more-menu-git"]',
      );

      expect(document.activeElement).toBe(thoth);
      expect(thoth?.tabIndex).toBe(0);
      expect(themeTrigger.tabIndex).toBe(-1);

      // Move to Settings -> ArrowDown to Theme -> ArrowDown past Theme
      settings?.focus();
      settings?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      expect(document.activeElement).toBe(themeTrigger);
      expect(themeTrigger.tabIndex).toBe(0);
      expect(thoth?.tabIndex).toBe(-1);

      themeTrigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
      );
      fixture.detectChanges();

      expect(showSpy).not.toHaveBeenCalled();
      expect(themeTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('.dropdown-open')).toBeNull();
      expect(document.activeElement).toBe(showGit ? gitItem : thoth);

      // ArrowUp back onto Theme also does not open the picker
      (document.activeElement as HTMLElement)?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      fixture.detectChanges();
      expect(showSpy).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(themeTrigger);

      // End/Home and ArrowUp on closed trigger
      themeTrigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
      expect(document.activeElement).toBe(showGit ? gitItem : themeTrigger);

      (document.activeElement as HTMLElement)?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
      expect(document.activeElement).toBe(thoth);

      thoth?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      fixture.detectChanges();
      expect(document.querySelector('[role="menu"]')).toBeNull();

      btn?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }),
      );
      fixture.detectChanges();
      const reopened = document.querySelector<HTMLElement>('[role="menu"]');
      const expectedLast = showGit
        ? reopened?.querySelector('[data-testid="more-menu-git"]')
        : reopened?.querySelector('[aria-label="Change theme"]');
      expect(document.activeElement).toBe(expectedLast);

      TestBed.resetTestingModule();
    }
  });

  it('closes More without trapping focus on Tab/Shift+Tab and returns focus to More trigger on Escape', () => {
    const { fixture, el } = setup({ showGit: true });
    document.body.appendChild(el);
    try {
      const btn = trigger(el);
      expect(btn).not.toBeNull();

      btn?.click();
      fixture.detectChanges();

      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      expect(menu).not.toBeNull();
      const overlayPanel = menu?.closest('.popover-panel');
      // CdkTrapFocus disabled on More menu so Tab is not trapped inside
      expect(
        overlayPanel?.previousElementSibling?.hasAttribute('tabindex'),
      ).toBe(false);

      const thoth = menu?.querySelector<HTMLButtonElement>(
        '[data-test="config-menu-item-thoth"]',
      );
      const tabEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        bubbles: true,
        cancelable: true,
      });
      thoth?.dispatchEvent(tabEvent);
      expect(tabEvent.defaultPrevented).toBe(false);
      // Focus is moved to the trigger synchronously before browser Tab traversal runs
      expect(document.activeElement).toBe(btn);
      fixture.detectChanges();
      expect(document.querySelector('[role="menu"]')).toBeNull();

      // Re-open and test Shift+Tab
      btn?.click();
      fixture.detectChanges();
      const reopenedMenu = document.querySelector<HTMLElement>('[role="menu"]');
      const gitItem = reopenedMenu?.querySelector<HTMLButtonElement>(
        '[data-testid="more-menu-git"]',
      );
      const shiftTabEvent = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      gitItem?.dispatchEvent(shiftTabEvent);
      expect(shiftTabEvent.defaultPrevented).toBe(false);
      expect(document.activeElement).toBe(btn);
      fixture.detectChanges();
      expect(document.querySelector('[role="menu"]')).toBeNull();

      // Re-open and test Escape closes menu and returns focus to More trigger
      btn?.click();
      fixture.detectChanges();
      document
        .querySelector('[data-test="config-menu-item-thoth"]')
        ?.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      fixture.detectChanges();
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(btn);
    } finally {
      el.remove();
    }
  });

  it('first Escape closes the real Theme picker, refocuses its trigger, and keeps More open; second Escape closes More', () => {
    const { fixture, el } = setup({ showGit: true });
    document.body.appendChild(el);
    try {
      const btn = trigger(el);
      btn?.click();
      fixture.detectChanges();

      const menu = document.querySelector<HTMLElement>('[role="menu"]');
      expect(menu).not.toBeNull();
      if (!menu) return;

      const { themeTrigger, themePanel, hideSpy } = wireJsdomPopover(menu, () =>
        fixture.detectChanges(),
      );

      themeTrigger.click();
      fixture.detectChanges();
      expect(themeTrigger.getAttribute('aria-expanded')).toBe('true');
      expect(menu.querySelector('.dropdown-open')).not.toBeNull();

      const tile = themePanel.querySelector<HTMLButtonElement>(
        'button[data-theme="anubis"]',
      );
      expect(tile).not.toBeNull();
      tile?.focus();

      // First Escape: Theme picker closes, focus returns to Theme trigger, More remains open
      tile?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();

      expect(hideSpy).toHaveBeenCalledTimes(1);
      expect(themeTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(menu.querySelector('.dropdown-open')).toBeNull();
      expect(document.activeElement).toBe(themeTrigger);
      expect(document.querySelector('[role="menu"]')).not.toBeNull();

      // Second Escape: More menu closes and focus returns to More trigger
      themeTrigger.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      fixture.detectChanges();

      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(btn);
    } finally {
      el.remove();
    }
  });
});
