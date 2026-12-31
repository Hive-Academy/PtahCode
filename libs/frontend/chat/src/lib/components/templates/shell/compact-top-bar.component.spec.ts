import { Component, input, output, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppStateManager, NavigationDrawerService } from '@ptah-extension/core';
import { NotificationCenterComponent } from '@ptah-extension/notification-center';
import { CommandCenterVoiceIndicatorComponent } from '../command-center-voice-indicator.component';
import { ShellMoreMenuComponent } from './shell-more-menu.component';
import { CompactTopBarComponent } from './compact-top-bar.component';

@Component({
  selector: 'ptah-command-center-voice-indicator',
  standalone: true,
  template: '<span data-testid="voice-indicator-stub"></span>',
})
class VoiceStubComponent {}

@Component({
  selector: 'ptah-notification-center',
  standalone: true,
  template:
    '<button type="button" data-testid="notification-center-bell">Bell</button>',
})
class NotificationCenterStubComponent {
  readonly compact = input(false);
  readonly panelOpen = signal(false);
  openPanel = jest.fn();
}

@Component({
  selector: 'ptah-shell-more-menu',
  standalone: true,
  template:
    '<button type="button" data-testid="compact-more-menu-button">More</button>',
})
class MoreMenuStubComponent {
  readonly showGit = input(false);
  readonly setupAttentionCount = input(0);
  readonly setupRunningCount = input(0);
  readonly setupLabel = input('Setup');
  readonly setupOpen = output<void>();
  readonly gitClicked = output<void>();
}

describe('CompactTopBarComponent', () => {
  const drawerOpen = signal(false);
  const openDrawer = jest.fn((opener?: HTMLElement | null) => {
    void opener;
    drawerOpen.set(true);
  });

  const appStateStub = {
    openConfigurationSurface: signal(null),
    thothFirstRunDismissed: signal(true),
    dismissThothFirstRun: jest.fn(),
    setCurrentView: jest.fn(),
  };

  afterEach(() => {
    drawerOpen.set(false);
    openDrawer.mockClear();
    TestBed.resetTestingModule();
  });

  function setup(opts?: {
    title?: string;
    subtitle?: string | null;
    subtitleShort?: string | null;
    showBack?: boolean;
    titleOpensDrawer?: boolean;
  }) {
    TestBed.configureTestingModule({
      imports: [CompactTopBarComponent],
      providers: [
        {
          provide: NavigationDrawerService,
          useValue: {
            isOpen: drawerOpen,
            open: openDrawer,
          },
        },
        { provide: AppStateManager, useValue: appStateStub },
      ],
    });
    TestBed.overrideComponent(CompactTopBarComponent, {
      remove: {
        imports: [
          CommandCenterVoiceIndicatorComponent,
          NotificationCenterComponent,
          ShellMoreMenuComponent,
        ],
      },
      add: {
        imports: [
          VoiceStubComponent,
          NotificationCenterStubComponent,
          MoreMenuStubComponent,
        ],
      },
    });

    const fixture = TestBed.createComponent(CompactTopBarComponent);
    if (opts?.title !== undefined) {
      fixture.componentRef.setInput('title', opts.title);
    }
    if (opts?.subtitle !== undefined) {
      fixture.componentRef.setInput('subtitle', opts.subtitle);
    }
    if (opts?.subtitleShort !== undefined) {
      fixture.componentRef.setInput('subtitleShort', opts.subtitleShort);
    }
    if (opts?.showBack !== undefined) {
      fixture.componentRef.setInput('showBack', opts.showBack);
    }
    if (opts?.titleOpensDrawer !== undefined) {
      fixture.componentRef.setInput('titleOpensDrawer', opts.titleOpensDrawer);
    }
    fixture.detectChanges();
    return {
      fixture,
      el: fixture.nativeElement as HTMLElement,
    };
  }

  it('renders a 48px bar with menu button (44x44), heading, voice, bell, and More menu', () => {
    const { fixture, el } = setup({
      title: 'Chat',
      subtitle: 'ptah-code',
      titleOpensDrawer: true,
    });

    const bar = el.querySelector('[data-testid="compact-top-bar"]');
    expect(bar?.classList.contains('min-h-[48px]')).toBe(true);

    const menuBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="compact-nav-menu-button"]',
    );
    expect(menuBtn).not.toBeNull();
    expect(menuBtn?.getAttribute('aria-label')).toBe('Open navigation');
    expect(menuBtn?.getAttribute('aria-expanded')).toBe('false');
    expect(menuBtn?.getAttribute('aria-controls')).toBeNull();
    expect(menuBtn?.classList.contains('min-w-[44px]')).toBe(true);
    expect(menuBtn?.classList.contains('min-h-[44px]')).toBe(true);

    expect(el.querySelector('h1')?.textContent).toContain('Chat');
    expect(el.textContent).toContain('ptah-code');
    expect(
      el.querySelector('[data-testid="voice-indicator-stub"]'),
    ).not.toBeNull();
    expect(
      el.querySelector('[data-testid="notification-center-bell"]'),
    ).not.toBeNull();
    expect(
      el.querySelector('[data-testid="compact-more-menu-button"]'),
    ).not.toBeNull();

    menuBtn?.click();
    fixture.detectChanges();
    expect(openDrawer).toHaveBeenCalledWith(menuBtn);
    expect(menuBtn?.getAttribute('aria-expanded')).toBe('true');
    expect(menuBtn?.getAttribute('aria-controls')).toBe(
      'ptah-navigation-drawer',
    );
  });

  it('carries a phone-size row and the short subtitle the caller gives', () => {
    const { el } = setup({
      title: 'Front desk 4',
      subtitle: 'PtahCode - Claude (subscription)',
      subtitleShort: 'PtahCode - Claude',
      titleOpensDrawer: true,
    });

    const bar = el.querySelector('[data-testid="compact-top-bar"]');
    expect(bar?.classList.contains('max-[479.98px]:min-h-10')).toBe(true);
    const menuBtn = el.querySelector('[data-testid="compact-nav-menu-button"]');
    expect(menuBtn?.classList.contains('max-[479.98px]:!min-h-10')).toBe(true);

    const full = el.querySelector('.max-\\[479\\.98px\\]\\:hidden');
    expect(full?.textContent).toBe('PtahCode - Claude (subscription)');
    const short = el.querySelector(
      '[aria-hidden="true"] > .hidden.max-\\[479\\.98px\\]\\:inline',
    );
    expect(short?.textContent).toBe('PtahCode - Claude');
  });

  it('shows the full subtitle on a phone when no short form is given', () => {
    const { el } = setup({
      title: 'Front desk 4',
      subtitle: 'client (production) - Claude (subscription)',
      titleOpensDrawer: true,
    });

    const short = el.querySelector(
      '[aria-hidden="true"] > .hidden.max-\\[479\\.98px\\]\\:inline',
    );
    expect(short?.textContent).toBe(
      'client (production) - Claude (subscription)',
    );
  });

  it('keeps the full subtitle for screen readers on the plain heading', () => {
    const { el } = setup({
      title: 'Front desk 4',
      subtitle: 'PtahCode - Claude (subscription)',
      titleOpensDrawer: false,
    });

    const heading = el.querySelector('h1')!;
    const readable = heading.querySelector<HTMLElement>(
      '[data-testid="compact-top-bar-subtitle"]',
    );
    expect(readable?.classList.contains('sr-only')).toBe(true);
    expect(readable?.textContent).toBe('PtahCode - Claude (subscription)');
    // Every other copy of the subtitle is hidden from the accessibility tree.
    const exposed = [...heading.querySelectorAll('span')].filter(
      (span) =>
        span !== readable &&
        span.textContent?.includes('PtahCode') &&
        !span.closest('[aria-hidden="true"]'),
    );
    expect(exposed).toHaveLength(0);
  });

  it('opens the drawer when tapping the Chat title', () => {
    const { el } = setup({
      title: 'Chat',
      titleOpensDrawer: true,
    });
    const titleBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="compact-top-bar-title-button"]',
    );
    const menuBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="compact-nav-menu-button"]',
    );
    expect(titleBtn).not.toBeNull();
    expect(titleBtn?.classList.contains('min-h-[44px]')).toBe(true);

    titleBtn?.click();
    expect(openDrawer).toHaveBeenCalledWith(menuBtn);
  });

  it('renders Back button instead of Menu button when showBack is true', () => {
    const { fixture, el } = setup({
      title: 'Settings',
      showBack: true,
    });
    const backSpy = jest.fn();
    fixture.componentInstance.backClicked.subscribe(backSpy);

    expect(
      el.querySelector('[data-testid="compact-nav-menu-button"]'),
    ).toBeNull();
    const backBtn = el.querySelector<HTMLButtonElement>(
      '[data-test="config-back-to-welcome"]',
    );
    expect(backBtn).not.toBeNull();
    expect(backBtn?.getAttribute('aria-label')).toBe('Back to welcome');
    expect(backBtn?.classList.contains('min-w-[44px]')).toBe(true);
    expect(backBtn?.classList.contains('min-h-[44px]')).toBe(true);

    backBtn?.click();
    expect(backSpy).toHaveBeenCalledTimes(1);
  });
});
