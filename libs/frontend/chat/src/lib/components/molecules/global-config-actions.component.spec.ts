import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
} from '@ptah-extension/core';
import { GlobalConfigActionsComponent } from './global-config-actions.component';

describe('GlobalConfigActionsComponent', () => {
  let fixture: ComponentFixture<GlobalConfigActionsComponent>;
  const ids: ConfigurationSurfaceId[] = [
    'thoth',
    'marketplace',
    'onboarding',
    'settings',
  ];
  const testIds = ['thoth', 'marketplace', 'setup-hub', 'settings'];
  const appState = {
    openConfigurationSurface: signal<ConfigurationSurfaceId | null>(null),
    thothFirstRunDismissed: signal(false),
    dismissThothFirstRun: jest.fn(),
    setCurrentView: jest.fn<void, [ConfigurationSurfaceId]>(),
  };

  function buttons(): HTMLButtonElement[] {
    return Array.from(
      (
        fixture.nativeElement as HTMLElement
      ).querySelectorAll<HTMLButtonElement>('[data-test^="config-menu-item-"]'),
    );
  }

  beforeEach(async () => {
    appState.openConfigurationSurface.set(null);
    appState.thothFirstRunDismissed.set(false);
    appState.setCurrentView.mockReset();
    appState.dismissThothFirstRun.mockReset().mockImplementation(() => {
      appState.thothFirstRunDismissed.set(true);
    });
    await TestBed.configureTestingModule({
      imports: [GlobalConfigActionsComponent],
      providers: [{ provide: AppStateManager, useValue: appState }],
    }).compileComponents();
    fixture = TestBed.createComponent(GlobalConfigActionsComponent);
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  describe('Setup run hints and delegation', () => {
    const setup = () => buttons()[ids.indexOf('onboarding')];

    it('shows no hints by default and keeps the plain Setup label', () => {
      const host = fixture.nativeElement as HTMLElement;
      expect(
        host.querySelector('[data-testid="setup-tab-attention"]'),
      ).toBeNull();
      expect(
        host.querySelector('[data-testid="setup-tab-running"]'),
      ).toBeNull();
      expect(setup().getAttribute('aria-label')).toBe('Setup');
    });

    it('renders the attention badge, running dot and label on the Setup button only', () => {
      fixture.componentRef.setInput('setupAttentionCount', 3);
      fixture.componentRef.setInput('setupRunningCount', 1);
      fixture.componentRef.setInput(
        'setupLabel',
        'Setup: 3 runs need attention',
      );
      fixture.detectChanges();
      const badge = setup().querySelector(
        '[data-testid="setup-tab-attention"]',
      );
      expect(badge?.textContent?.trim()).toBe('3');
      expect(badge?.getAttribute('aria-hidden')).toBe('true');
      expect(
        setup().querySelector('[data-testid="setup-tab-running"]'),
      ).not.toBeNull();
      expect(setup().getAttribute('aria-label')).toBe(
        'Setup: 3 runs need attention',
      );
      const others = buttons().filter((b) => b !== setup());
      expect(
        others.every(
          (b) =>
            b.querySelector(
              '[data-testid="setup-tab-attention"], [data-testid="setup-tab-running"]',
            ) === null,
        ),
      ).toBe(true);
    });

    it('emits setupOpen instead of a view switch while delegateSetup is on', () => {
      const opened = jest.fn();
      fixture.componentInstance.setupOpen.subscribe(opened);
      fixture.componentRef.setInput('delegateSetup', true);
      fixture.detectChanges();
      setup().click();
      expect(opened).toHaveBeenCalledTimes(1);
      expect(appState.setCurrentView).not.toHaveBeenCalled();

      buttons()[ids.indexOf('settings')].click();
      expect(opened).toHaveBeenCalledTimes(1);
      expect(appState.setCurrentView).toHaveBeenCalledWith('settings');
    });
  });

  it('always renders Thoth, Marketplace, Setup and Settings as labelled icon buttons, without a dropdown', () => {
    expect(buttons().map((b) => b.getAttribute('aria-label'))).toEqual([
      'Thoth',
      'Marketplace',
      'Setup',
      'Settings',
    ]);
    expect(buttons().map((b) => b.getAttribute('data-test'))).toEqual(
      testIds.map((id) => `config-menu-item-${id}`),
    );
    expect(buttons().every((b) => b.type === 'button')).toBe(true);
    expect(buttons().every((b) => b.textContent?.trim() === '')).toBe(true);
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-test="config-menu-trigger"]',
      ),
    ).toBeNull();
  });

  it('marks the Setup button current while the onboarding surface is open', () => {
    const setup = () => buttons()[ids.indexOf('onboarding')];
    expect(setup().getAttribute('data-test')).toBe(
      'config-menu-item-setup-hub',
    );
    setup().click();
    expect(appState.setCurrentView).toHaveBeenCalledWith('onboarding');
    appState.openConfigurationSurface.set('onboarding');
    fixture.detectChanges();
    expect(setup().getAttribute('aria-current')).toBe('page');
  });

  it.each(ids)('navigates to %s on click', (id) => {
    buttons()[ids.indexOf(id)].click();
    expect(appState.setCurrentView).toHaveBeenCalledTimes(1);
    expect(appState.setCurrentView).toHaveBeenCalledWith(id);
    if (id !== 'thoth') {
      expect(appState.dismissThothFirstRun).not.toHaveBeenCalled();
    }
  });

  it('dismisses the Thoth hint once and before setCurrentView', () => {
    buttons()[0].click();
    expect(appState.dismissThothFirstRun).toHaveBeenCalledTimes(1);
    expect(
      appState.dismissThothFirstRun.mock.invocationCallOrder[0],
    ).toBeLessThan(appState.setCurrentView.mock.invocationCallOrder[0]);
    buttons()[0].click();
    expect(appState.dismissThothFirstRun).toHaveBeenCalledTimes(1);
    expect(appState.setCurrentView).toHaveBeenCalledTimes(2);
  });

  it('updates aria-current from the settled surface signal', () => {
    for (const surface of [null, ...ids, null]) {
      appState.openConfigurationSurface.set(surface);
      fixture.detectChanges();
      buttons().forEach((button, index) => {
        const isCurrent = ids[index] === surface;
        expect(button.getAttribute('aria-current')).toBe(
          isCurrent ? 'page' : null,
        );
      });
    }
  });

  describe('menu presentation', () => {
    it('renders 48px menuitem rows with visible labels, badges, and emits itemSelected', () => {
      const selected = jest.fn();
      fixture.componentInstance.itemSelected.subscribe(selected);
      fixture.componentRef.setInput('presentation', 'menu');
      fixture.componentRef.setInput('setupAttentionCount', 2);
      fixture.componentRef.setInput('setupRunningCount', 1);
      fixture.componentRef.setInput(
        'setupLabel',
        'Setup: 2 runs need attention',
      );
      fixture.detectChanges();

      const items = buttons();
      expect(items).toHaveLength(4);
      expect(items.every((b) => b.getAttribute('role') === 'menuitem')).toBe(
        true,
      );
      expect(items.every((b) => b.classList.contains('min-h-[48px]'))).toBe(
        true,
      );
      expect(items.map((b) => b.textContent?.trim())).toEqual([
        'Thoth',
        'Marketplace',
        expect.stringContaining('Setup'),
        'Settings',
      ]);

      const setup = items[ids.indexOf('onboarding')];
      expect(
        setup
          .querySelector('[data-testid="setup-tab-attention"]')
          ?.textContent?.trim(),
      ).toBe('2');
      expect(
        setup.querySelector('[data-testid="setup-tab-running"]'),
      ).not.toBeNull();
      expect(setup.getAttribute('aria-label')).toBe(
        'Setup: 2 runs need attention',
      );

      items[ids.indexOf('settings')].click();
      expect(appState.setCurrentView).toHaveBeenCalledWith('settings');
      expect(selected).toHaveBeenCalledWith('settings');
    });
  });
});
