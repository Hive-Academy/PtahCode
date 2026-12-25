import { Component, Input, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
} from '@ptah-extension/core';
import { ThemeToggleComponent } from '@ptah-extension/chat-ui';
import { ShellMoreMenuComponent } from './shell-more-menu.component';

@Component({
  selector: 'ptah-theme-toggle',
  standalone: true,
  template: '<button type="button" data-testid="theme-toggle-stub">Theme</button>',
})
class ThemeToggleStubComponent {
  @Input() dummy?: unknown;
}

describe('ShellMoreMenuComponent', () => {
  const appStateStub = {
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    thothFirstRunDismissed: signal(true),
    dismissThothFirstRun: jest.fn(),
    setCurrentView: jest.fn(),
  };

  afterEach(() => {
    TestBed.resetTestingModule();
    appStateStub.setCurrentView.mockReset();
  });

  function setup(opts?: {
    showGit?: boolean;
    setupAttentionCount?: number;
    setupRunningCount?: number;
  }) {
    TestBed.configureTestingModule({
      imports: [ShellMoreMenuComponent],
      providers: [{ provide: AppStateManager, useValue: appStateStub }],
    });
    TestBed.overrideComponent(ShellMoreMenuComponent, {
      remove: { imports: [ThemeToggleComponent] },
      add: { imports: [ThemeToggleStubComponent] },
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

  it('opens menu with global config actions, theme toggle, and Git when showGit is true', () => {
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
    const menu = document.querySelector('[role="menu"]');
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
    expect(
      menu?.querySelector('[data-testid="theme-toggle-stub"]'),
    ).not.toBeNull();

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
      ?.querySelector<HTMLButtonElement>('[data-test="config-menu-item-setup-hub"]')
      ?.click();
    fixture.detectChanges();
    expect(setupSpy).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});
