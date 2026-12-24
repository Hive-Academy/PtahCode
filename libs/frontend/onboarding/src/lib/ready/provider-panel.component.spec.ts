import { Clipboard } from '@angular/cdk/clipboard';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  CliSetupService,
  CodexSignInService,
  VSCodeService,
} from '@ptah-extension/core';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { signal } from '@angular/core';
import type { CliInstallState } from '@ptah-extension/shared';
import { CONNECTION_OPTIONS, connectionOption } from './connection-options';
import { ProviderPanelComponent } from './provider-panel.component';
import type {
  ProviderKind,
  ProviderReadinessView,
} from './provider-readiness.derive';

const base: ProviderReadinessView = {
  provider: 'openai-codex',
  state: 'signed-out',
  errorCause: null,
  failedFact: null,
  path: '/usr/bin/codex',
  version: '1.0',
  source: 'installed',
};
const missing = (provider: ProviderKind): ProviderReadinessView => ({
  ...base,
  provider,
  state: 'missing',
  path: null,
  version: null,
  source: null,
});

/** The guide's host service; the guide's own spec covers install and watch behaviour. */
const cliSetup = (
  installRun = signal<CliInstallState | null>(null),
) => ({
  available: true,
  installState: () => installRun,
  signInWatch: () => signal('idle'),
  refreshState: jest.fn().mockResolvedValue(undefined),
  install: jest.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }),
  cancel: jest.fn().mockResolvedValue(false),
  openSignIn: jest.fn().mockResolvedValue({ ok: true }),
  watchSignIn: jest.fn(),
  stopWatch: jest.fn(),
});

function create(
  view: ProviderReadinessView,
  role: 'main' | 'information' | 'neutral' = 'main',
  signInCheck?: () => Promise<boolean>,
  installRun = signal<CliInstallState | null>(null),
): ComponentFixture<ProviderPanelComponent> {
  const fixture = TestBed.configureTestingModule({
    imports: [ProviderPanelComponent],
    providers: [
      provideRouter([]),
      {
        provide: Clipboard,
        useValue: { copy: jest.fn().mockReturnValue(false) },
      },
      {
        provide: VSCodeService,
        useValue: { config: signal({ platform: 'linux' }) },
      },
      { provide: CliSetupService, useValue: cliSetup(installRun) },
      {
        provide: CodexSignInService,
        useValue: {
          state: signal(null),
          pendingSwitch: signal(null),
          signInIssue: signal(null),
          nothingSeen: signal(false),
        },
      },
      {
        provide: OnboardingAnnouncerService,
        useValue: { announce: jest.fn() },
      },
    ],
  }).createComponent(ProviderPanelComponent);
  fixture.componentRef.setInput('option', connectionOption(view.provider));
  fixture.componentRef.setInput('view', view);
  fixture.componentRef.setInput('role', role);
  fixture.componentRef.setInput('platform', 'linux');
  if (signInCheck) fixture.componentRef.setInput('signInCheck', signInCheck);
  fixture.detectChanges();
  return fixture;
}
const toggle = (fixture: ComponentFixture<ProviderPanelComponent>) => {
  (fixture.nativeElement as HTMLElement)
    .querySelector<HTMLButtonElement>('[data-testid="ready-panel-toggle"]')
    ?.click();
  fixture.detectChanges();
};
const details = (fixture: ComponentFixture<ProviderPanelComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector(
    '[data-testid="ready-panel-details"]',
  );
describe('ProviderPanelComponent', () => {
  it('opens and closes from the toggle, and says so to assistive technology', () => {
    const fixture = create({ ...base, state: 'ready' });
    const button = (
      fixture.nativeElement as HTMLElement
    ).querySelector<HTMLButtonElement>('[data-testid="ready-panel-toggle"]');
    expect(button?.getAttribute('aria-expanded')).toBe('false');
    expect(button?.getAttribute('aria-label')).toBe('Details for Codex');
    toggle(fixture);
    expect(button?.getAttribute('aria-expanded')).toBe('true');
    expect(details(fixture)?.id).toBe(button?.getAttribute('aria-controls'));
    expect(details(fixture)?.textContent).toContain('/usr/bin/codex');
    expect(
      (fixture.nativeElement as HTMLElement).querySelector(
        '[data-testid="ready-panel-facts"]',
      ),
    ).toBeNull();
    toggle(fixture);
    expect(details(fixture)).toBeNull();
  });

  it.each(CONNECTION_OPTIONS)(
    'renders exactly one manual guide for $name and keeps its command selectable on copy denial',
    async (option) => {
      const fixture = create(missing(option.id));
      const root: HTMLElement = fixture.nativeElement;
      expect(details(fixture)).toBeNull();
      toggle(fixture);
      const disclosure = Array.from(root.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Do it myself',
      );
      fixture.componentInstance.toggleManual.subscribe(() =>
        fixture.componentRef.setInput('manual', true),
      );
      disclosure?.click();
      fixture.detectChanges();
      const guide = root.querySelector('ptah-cli-setup-guide');
      expect(root.querySelectorAll('ptah-cli-setup-guide')).toHaveLength(1);
      expect(guide?.querySelector('a')?.href).toMatch(/^https:/);
      const code = guide?.querySelector('code');
      expect(code?.textContent?.trim()).toBeTruthy();
      guide
        ?.querySelector<HTMLButtonElement>('button[aria-label^="Copy"]')
        ?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(guide?.querySelector('[role="status"]')?.textContent).toMatch(
        /select/i,
      );
      expect(code?.isConnected).toBe(true);
    },
  );
  describe('per-card Re-check in the "could not check" block', () => {
    const errorView = (provider: ProviderKind): ProviderReadinessView => ({
      ...base,
      provider,
      state: 'error',
      errorCause: 'local',
      failedFact: 'binary',
      path: null,
      version: null,
      source: null,
    });
    const recheckButton = (fixture: ComponentFixture<ProviderPanelComponent>) =>
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>(
        '[data-testid="ready-error-recheck"]',
      );

    it.each(['copilot-cli', 'claude-cli', 'openai-codex'] as const)(
      '%s error block has its own Re-check that asks for that provider only',
      (provider) => {
        const fixture = create(errorView(provider));
        const one = jest.fn();
        const all = jest.fn();
        fixture.componentInstance.recheckProvider.subscribe(one);
        fixture.componentInstance.recheck.subscribe(all);
        const button = recheckButton(fixture);
        expect(button?.textContent?.trim()).toBe('Check again');
        expect(button?.getAttribute('aria-label')).toBe(
          `Check ${connectionOption(provider).name} again`,
        );
        button?.click();
        expect(one).toHaveBeenCalledTimes(1);
        expect(all).not.toHaveBeenCalled();
      },
    );

    it('shows busy feedback and ignores presses while a Re-check runs', () => {
      const fixture = create(errorView('kimi-cli'));
      const one = jest.fn();
      fixture.componentInstance.recheckProvider.subscribe(one);
      fixture.componentRef.setInput('rechecking', true);
      fixture.detectChanges();
      const button = recheckButton(fixture);
      expect(button?.textContent?.trim()).toBe('Checking...');
      expect(button?.getAttribute('aria-disabled')).toBe('true');
      button?.click();
      expect(one).not.toHaveBeenCalled();
    });

    it('moves focus to the card heading when a successful Re-check removes the error block', () => {
      const fixture = create(errorView('kimi-cli'));
      const root = fixture.nativeElement as HTMLElement;
      document.body.appendChild(root);
      recheckButton(fixture)?.focus();
      recheckButton(fixture)?.click();
      fixture.componentRef.setInput('view', {
        ...base,
        provider: 'kimi-cli',
        state: 'ready',
      });
      fixture.detectChanges();
      TestBed.tick();
      expect(
        root.querySelector('[data-testid="ready-error-block"]'),
      ).toBeNull();
      expect(document.activeElement).toBe(
        root.querySelector('[data-testid="connection-option-name"]'),
      );
      root.remove();
    });

    it('keeps focus on the Re-check button while the error block is still shown', () => {
      const fixture = create(errorView('kimi-cli'));
      const root = fixture.nativeElement as HTMLElement;
      document.body.appendChild(root);
      recheckButton(fixture)?.focus();
      recheckButton(fixture)?.click();
      fixture.componentRef.setInput('rechecking', true);
      fixture.detectChanges();
      fixture.componentRef.setInput('rechecking', false);
      fixture.detectChanges();
      TestBed.tick();
      expect(document.activeElement).toBe(recheckButton(fixture));
      root.remove();
    });

    it('is absent outside the error state', () => {
      const fixture = create({ ...base, provider: 'kimi-cli', state: 'ready' });
      expect(
        (fixture.nativeElement as HTMLElement).querySelector(
          '[data-testid="ready-error-recheck"]',
        ),
      ).toBeNull();
    });

    it('lets ready win over a finished kill-failed run in chip, action and Details', () => {
      const run = signal<CliInstallState | null>({
        providerId: 'claude-cli',
        runId: 'kill-fail-done',
        status: 'failed',
        errorCode: 'kill-failed',
        startedAt: 1,
        lines: [],
      });
      const fixture = create(
        {
          ...base,
          provider: 'claude-cli',
          state: 'ready',
          path: '/usr/bin/claude',
          version: '2.0',
          source: 'installed',
        },
        'main',
        undefined,
        run,
      );
      const root = fixture.nativeElement as HTMLElement;
      expect(
        root.querySelector('[data-testid="ready-panel-status"]')?.textContent,
      ).toContain('Ready');
      expect(root.querySelector('ptah-cli-setup-action')).toBeNull();
      toggle(fixture);
      expect(details(fixture)?.textContent).toContain('/usr/bin/claude');
      expect(details(fixture)?.textContent).toContain('2.0');
      expect(details(fixture)?.textContent).not.toContain('Not known');
    });
  });

  it('shows one installer log and an h2 manual view after a failed install', () => {
    const run = signal<CliInstallState | null>({
      providerId: 'claude-cli',
      runId: 'failed-run',
      status: 'failed',
      exitCode: 1,
      startedAt: 1,
      lines: [{ stream: 'stderr', text: 'no network' }],
    });
    const fixture = create(missing('claude-cli'), 'main', undefined, run);
    fixture.componentRef.setInput('manual', true);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelectorAll('[role="log"]')).toHaveLength(1);
    expect(
      root.querySelector('ptah-cli-setup-guide h2')?.textContent?.trim(),
    ).toBe('Do it myself');
    expect(root.querySelector('h3')).toBeNull();
    expect(root.textContent).toContain('choose Do it myself.');
    expect(root.textContent).not.toContain('Windows CMD');
  });

  it('names the place of the manual commands when an install does not start', async () => {
    const fixture = create(missing('claude-cli'));
    const root = fixture.nativeElement as HTMLElement;
    Array.from(root.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Install')
      ?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const status = () =>
      root.querySelector('ptah-cli-setup-action [role="status"]')?.textContent;
    expect(status()).toBe(
      'Ptah could not start the install. To install it yourself, choose Do it myself in Details.',
    );
    toggle(fixture);
    expect(status()).toContain('choose Do it myself.');
  });

  it('keeps the state, the action and Details as separate items after the name', () => {
    const fixture = create(missing('claude-cli'));
    const header = (fixture.nativeElement as HTMLElement).querySelector(
      '[data-testid="ready-panel-header"]',
    );
    const order = Array.from(header?.children ?? [], (item) =>
      item.classList.contains('panel-name')
        ? 'name'
        : item.classList.contains('panel-state')
          ? 'state'
          : item.localName,
    );
    expect(order).toEqual([
      'ptah-provider-mark',
      'name',
      'state',
      'ptah-cli-setup-action',
      'button',
    ]);
  });
});
