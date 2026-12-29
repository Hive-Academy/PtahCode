import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router, type CanActivateFn } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AppStateManager, type PendingSettingsTab } from '@ptah-extension/core';
import { readyLinkGuard } from './ready-link.guard';

@Component({ standalone: true, template: '' })
class PageStub {}

describe('readyLinkGuard', () => {
  let appState: AppStateManager;
  let requestSettingsTab: jest.SpyInstance<
    void,
    Parameters<AppStateManager['requestSettingsTab']>
  >;
  let cancelSettingsTabRequest: jest.SpyInstance<void, [PendingSettingsTab]>;
  const pending = () => appState.pendingSettingsTab();
  const returnTo = () => appState.settingsReturn();
  let settingsGuard: CanActivateFn;
  let guardRuns: number;
  let router: Router;

  async function setup() {
    guardRuns = 0;
    settingsGuard = () => true;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'start', component: PageStub },
          { path: 'other', component: PageStub },
          {
            path: 'onboarding/ready/settings',
            component: PageStub,
            canActivate: [
              (route, state) => {
                guardRuns++;
                return readyLinkGuard(route, state);
              },
            ],
            runGuardsAndResolvers: 'paramsOrQueryParamsChange',
          },
          {
            path: 'settings',
            component: PageStub,
            canActivate: [(route, state) => settingsGuard(route, state)],
          },
        ]),
      ],
    });
    // The real request state: identity and retention are its logic.
    appState = TestBed.inject(AppStateManager);
    requestSettingsTab = jest.spyOn(appState, 'requestSettingsTab');
    cancelSettingsTabRequest = jest.spyOn(appState, 'cancelSettingsTabRequest');
    await RouterTestingHarness.create('/start');
    router = TestBed.inject(Router);
  }

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.clearAllMocks();
  });

  it.each([
    '',
    '?area=unknown',
    '?area=cli',
    '?area=cli&open=claude-accounts',
    '?area=cli&area=cli',
    '?open=claude-accounts&open=claude-accounts',
  ])(
    'keeps CLI tools in place without redirecting or creating a request: %s',
    async (query) => {
      await setup();
      expect(
        await router.navigateByUrl('/onboarding/ready/settings' + query),
      ).toBe(true);
      expect(router.url).toBe('/onboarding/ready/settings' + query);
      expect(guardRuns).toBe(1);
      expect(requestSettingsTab).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['?area=providers', false],
    ['?open=claude-accounts', true],
    ['?area=unknown&open=claude-accounts', true],
    ['?area=providers&open=claude-accounts', true],
    ['?area=providers&open=claude-accounts&open=claude-accounts', false],
  ])(
    'replaces the URL and retains one pending Settings request: %s',
    async (query, drawer) => {
      await setup();
      const replace = jest.spyOn(TestBed.inject(Location), 'replaceState');
      await router.navigateByUrl('/onboarding/ready/settings' + query);
      expect(router.url).toBe('/settings');
      expect(replace).toHaveBeenCalledWith('/settings', '', expect.anything());
      expect(requestSettingsTab).toHaveBeenCalledTimes(1);
      expect(pending()).toEqual({
        tab: 'providers',
        ...(drawer ? { drawer: 'claude-accounts' } : {}),
      });
      expect(returnTo()).toEqual({ step: 'cli', focusKey: 'cli-tools' });
      expect(cancelSettingsTabRequest).not.toHaveBeenCalled();
    },
  );

  it('cleans up when the Settings redirect is skipped at the current URL', async () => {
    await setup();
    await router.navigateByUrl('/settings');
    expect(
      await router.navigateByUrl('/onboarding/ready/settings?area=providers'),
    ).toBe(false);
    expect(pending()).toBeNull();
    expect(returnTo()).toBeNull();
    expect(cancelSettingsTabRequest).toHaveBeenCalledWith(
      requestSettingsTab.mock.calls[0][0],
    );
  });

  it('keeps the request when the host is not connected yet', async () => {
    await setup();
    appState.setConnected(false);
    await router.navigateByUrl('/onboarding/ready/settings?area=providers');
    expect(router.url).toBe('/settings');
    expect(pending()).toEqual({ tab: 'providers' });
    expect(returnTo()).toEqual({ step: 'cli', focusKey: 'cli-tools' });
  });

  it('redirects on a query-only change when the spec route opts into rerunning guards', async () => {
    await setup();
    await router.navigateByUrl('/onboarding/ready/settings?area=cli');
    await router.navigateByUrl('/onboarding/ready/settings?area=unknown');
    expect(guardRuns).toBe(2);
    await router.navigateByUrl('/onboarding/ready/settings?area=providers');
    expect(guardRuns).toBe(3);
    expect(router.url).toBe('/settings');
    expect(requestSettingsTab).toHaveBeenCalledTimes(1);
  });

  it.each(['cancelled', 'failed'])(
    'removes its request after a %s destination navigation',
    async (result) => {
      await setup();
      settingsGuard = () => {
        if (result === 'failed')
          throw new Error('synthetic navigation failure');
        return false;
      };
      const navigation = router.navigateByUrl(
        '/onboarding/ready/settings?area=providers',
      );
      if (result === 'failed')
        await expect(navigation).rejects.toThrow(
          'synthetic navigation failure',
        );
      else expect(await navigation).toBe(false);
      expect(pending()).toBeNull();
      expect(returnTo()).toBeNull();
      expect(cancelSettingsTabRequest).toHaveBeenCalledTimes(1);
      expect(cancelSettingsTabRequest).toHaveBeenCalledWith(
        requestSettingsTab.mock.calls[0][0],
      );
    },
  );

  it('leaves another caller’s equal but newer request intact when its navigation fails', async () => {
    await setup();
    // Same content as the guard's request: only identity can tell them apart.
    const newer: PendingSettingsTab = { tab: 'providers' };
    settingsGuard = () => {
      appState.requestSettingsTab(newer, {
        step: 'connect',
        focusKey: 'newer',
      });
      return false;
    };
    await router.navigateByUrl('/onboarding/ready/settings?area=providers');
    expect(pending()).toBe(newer);
    expect(returnTo()?.step).toBe('connect');
    expect(cancelSettingsTabRequest).toHaveBeenCalledWith(
      requestSettingsTab.mock.calls[0][0],
    );
  });

  it.each(['/other', '/onboarding/ready/settings?area=cli'])(
    'cancels a superseded request when the next navigation writes none: %s',
    async (next) => {
      await setup();
      let entered!: () => void;
      const waiting = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let release!: (value: boolean) => void;
      settingsGuard = () => {
        entered();
        return new Promise<boolean>((resolve) => {
          release = resolve;
        });
      };
      const first = router.navigateByUrl(
        '/onboarding/ready/settings?area=providers',
      );
      await waiting;
      expect(await router.navigateByUrl(next)).toBe(true);
      release(true);
      expect(await first).toBe(false);
      expect(router.url).toBe(next);
      expect(requestSettingsTab).toHaveBeenCalledTimes(1);
      expect(pending()).toBeNull();
      expect(returnTo()).toBeNull();
    },
  );

  it('handles two fast navigations without clearing the second request', async () => {
    await setup();
    let entered!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: (value: boolean) => void;
    settingsGuard = () => {
      entered();
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    };
    const first = router.navigateByUrl(
      '/onboarding/ready/settings?area=providers',
    );
    await waiting;
    settingsGuard = () => true;
    const second = router.navigateByUrl(
      '/onboarding/ready/settings?open=claude-accounts',
    );
    await second;
    release(false);
    expect(await first).toBe(false);
    expect(pending()).toBe(requestSettingsTab.mock.calls[1][0]);
    expect(pending()?.drawer).toBe('claude-accounts');
    expect(router.url).toBe('/settings');
  });
});
