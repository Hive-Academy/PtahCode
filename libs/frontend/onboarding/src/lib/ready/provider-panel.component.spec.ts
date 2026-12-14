import { OverlayContainer } from '@angular/cdk/overlay';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { CliSetupService, CodexSignInService } from '@ptah-extension/core';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import { signal } from '@angular/core';
import { CONNECTION_OPTIONS, connectionOption } from './connection-options';
import { ProviderPanelComponent } from './provider-panel.component';
import type { ProviderKind, ProviderReadinessView } from './provider-readiness.derive';

const base: ProviderReadinessView = { provider: 'openai-codex', state: 'signed-out', errorCause: null,
  failedFact: null, path: '/usr/bin/codex', version: '1.0', source: 'installed' };
const missing = (provider: ProviderKind): ProviderReadinessView =>
  ({ ...base, provider, state: 'missing', path: null, version: null, source: null });

/** The guide's host service; the guide's own spec covers install and watch behaviour. */
const cliSetup = () => ({
  available: true,
  installState: () => signal(null),
  signInWatch: () => signal('idle'),
  refreshState: jest.fn().mockResolvedValue(undefined),
  install: jest.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }),
  cancel: jest.fn().mockResolvedValue(false),
  openSignIn: jest.fn().mockResolvedValue({ ok: true }),
  watchSignIn: jest.fn(),
  stopWatch: jest.fn(),
});

function create(view: ProviderReadinessView, role: 'main' | 'information' | 'neutral' = 'main', signInCheck?: () => Promise<boolean>): ComponentFixture<ProviderPanelComponent> {
  const fixture = TestBed.configureTestingModule({ imports: [ProviderPanelComponent], providers: [
    provideRouter([]),
    { provide: CliSetupService, useValue: cliSetup() },
    { provide: CodexSignInService, useValue: { state: signal(null), nothingSeen: signal(false) } },
    { provide: OnboardingAnnouncerService, useValue: { announce: jest.fn() } },
  ] }).createComponent(ProviderPanelComponent);
  fixture.componentRef.setInput('option', connectionOption(view.provider));
  fixture.componentRef.setInput('view', view);
  fixture.componentRef.setInput('role', role);
  fixture.componentRef.setInput('platform', 'linux');
  if (signInCheck) fixture.componentRef.setInput('signInCheck', signInCheck);
  fixture.detectChanges();
  return fixture;
}
const overlay = (): HTMLElement =>
  TestBed.inject(OverlayContainer).getContainerElement();
const dialog = (_element: HTMLElement) =>
  overlay().querySelector<HTMLElement>('cdk-dialog-container');
const openInstall = (fixture: ComponentFixture<ProviderPanelComponent>) => {
  (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="ready-install-open"]')?.click();
  fixture.detectChanges();
};

const toggle = (fixture: ComponentFixture<ProviderPanelComponent>) => {
  (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="ready-panel-toggle"]')?.click();
  fixture.detectChanges();
};
const details = (fixture: ComponentFixture<ProviderPanelComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector('[data-testid="ready-panel-details"]');
const factLabels = (fixture: ComponentFixture<ProviderPanelComponent>) =>
  [...(fixture.nativeElement as HTMLElement).querySelectorAll('[data-testid="ready-panel-facts"] li')]
    .map((li) => `${li.getAttribute('data-fact')}:${li.textContent?.trim()}`);

describe('ProviderPanelComponent', () => {
  afterEach(() => TestBed.resetTestingModule());

  describe('compact card', () => {
    it('a ready card starts compact, with the logo and the facts as icons', () => {
      const fixture = create({ ...base, state: 'ready' });
      const element: HTMLElement = fixture.nativeElement;
      expect(details(fixture)).toBeNull();
      expect(element.querySelector('[data-testid="connection-option-mark"] svg')).not.toBeNull();
      expect(factLabels(fixture)).toEqual(['installed:Installed', 'version:1.0', 'signed-in:Signed in']);
      expect(element.querySelectorAll('[data-testid="ready-panel-facts"] lucide-angular')).toHaveLength(3);
    });

    it('opens and closes from the toggle, and says so to assistive technology', () => {
      const fixture = create({ ...base, state: 'ready' });
      const button = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="ready-panel-toggle"]');
      expect(button?.getAttribute('aria-expanded')).toBe('false');
      expect(button?.getAttribute('aria-label')).toBe('Details for Codex');
      toggle(fixture);
      expect(button?.getAttribute('aria-expanded')).toBe('true');
      expect(details(fixture)?.id).toBe(button?.getAttribute('aria-controls'));
      expect(details(fixture)?.textContent).toContain('/usr/bin/codex');
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="ready-panel-facts"]')).toBeNull();
      toggle(fixture);
      expect(details(fixture)).toBeNull();
    });

    it('opens from a click anywhere on the header', () => {
      const fixture = create({ ...base, state: 'ready' });
      (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[data-testid="connection-option-name"]')?.click();
      fixture.detectChanges();
      expect(details(fixture)).not.toBeNull();
    });

    it.each([
      ['main', 'signed-out', true],
      ['main', 'missing', true],
      ['main', 'ready', false],
      ['neutral', 'error', true],
      ['neutral', 'missing', false],
      ['information', 'signed-out', false],
      ['information', 'missing', false],
    ] as const)('a %s card that is %s starts open: %s', (role, state, open) => {
      const view = state === 'missing' ? missing('openai-codex') : { ...base, state };
      expect(details(create(view, role)) !== null).toBe(open);
    });

    it('a card the user closed opens again when it starts to need action', () => {
      const fixture = create({ ...base, state: 'ready' });
      toggle(fixture);
      toggle(fixture);
      expect(details(fixture)).toBeNull();
      fixture.componentRef.setInput('view', base);
      fixture.detectChanges();
      expect(details(fixture)?.querySelector('[data-testid="ready-sign-in-block"]')).not.toBeNull();
    });

    it('keeps the user\'s choice while the card\'s need for action is unchanged', () => {
      const fixture = create(base);
      toggle(fixture);
      expect(details(fixture)).toBeNull();
      fixture.componentRef.setInput('view', { ...base, state: 'stale' });
      fixture.detectChanges();
      expect(details(fixture)).toBeNull();
    });

    it('names the facts list after the provider and omits it while checking', () => {
      const ready = create({ ...base, state: 'ready' });
      expect((ready.nativeElement as HTMLElement).querySelector('[data-testid="ready-panel-facts"]')?.getAttribute('aria-label')).toBe('Summary of Codex');
      TestBed.resetTestingModule();
      const checking = create({ ...base, state: 'checking' });
      expect((checking.nativeElement as HTMLElement).querySelector('[data-testid="ready-panel-facts"]')).toBeNull();
    });

    it('"How to install" opens the dialog without opening the card', () => {
      const fixture = create(missing('copilot-cli'), 'information');
      openInstall(fixture);
      expect(dialog(fixture.nativeElement)).not.toBeNull();
      expect(details(fixture)).toBeNull();
    });

    it.each([
      ['a missing provider', missing('kimi-cli'), ['installed:Not installed']],
      ['a signed-out provider', base, ['installed:Installed', 'version:1.0', 'signed-in:Not signed in']],
      ['a bundled copy', { ...base, state: 'ready', source: 'bundled' }, ['installed:Bundled', 'version:1.0', 'signed-in:Signed in']],
      ['sign-in deferred to ACP', { ...base, provider: 'antigravity-cli', state: 'unverified', path: null, authenticationCheckedOnOpen: true }, ['installed:Installed', 'version:1.0', 'signed-in:Sign-in not verified']],
      ['a failed check', { ...base, state: 'error', path: null, version: null, source: null }, ['installed:Install unknown', 'signed-in:Sign-in unknown']],
      ['a failed binary check with an old path', { ...base, state: 'error', failedFact: 'binary' }, ['installed:Install unknown', 'version:1.0', 'signed-in:Sign-in unknown']],
      ['a running check', { ...base, state: 'checking' }, []],
    ] as const)('shows the facts of %s', (_label, view, expected) => {
      expect(factLabels(create(view as ProviderReadinessView, 'information'))).toEqual(expected);
    });
  });

  it.each(CONNECTION_OPTIONS.map((option) => [option.name, option.id] as const))(
    '%s card shows the descriptor name, description and the Main connection badge',
    (_name, provider) => {
      const option = connectionOption(provider);
      const element: HTMLElement = create({ ...base, provider, state: 'ready' }).nativeElement;
      const name = element.querySelector('[data-testid="connection-option-name"]');
      expect(name?.textContent?.trim()).toBe(option.name);
      expect(name?.getAttribute('role')).toBe('heading');
      expect(name?.getAttribute('aria-level')).toBe('2');
      expect(element.querySelector('[data-testid="connection-option-description"]')?.textContent?.trim()).toBe(option.description);
      expect(element.querySelector('[data-testid="connection-option-role"]')?.textContent?.trim()).toBe('Main connection');
      expect(element.querySelector(`[data-testid="${option.panelTestId}"]`)).not.toBeNull();
    },
  );

  it('offers "How to install" next to the Not installed status, with the guide in a closed dialog', () => {
    const fixture = create(missing('claude-cli'));
    const element: HTMLElement = fixture.nativeElement;
    const header = element.querySelector('header');
    expect(header?.querySelector('[data-testid="ready-panel-status"]')?.textContent).toContain('Not installed');
    const trigger = header?.querySelector<HTMLButtonElement>('[data-testid="ready-install-open"]');
    expect(trigger?.textContent).toContain('How to install');
    expect(trigger?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(dialog(element)).toBeNull();
  });

  it.each(['ready', 'signed-out'] as const)('offers no install dialog when the provider is %s', (state) => {
    const element: HTMLElement = create({ ...base, provider: 'claude-cli', state }).nativeElement;
    expect(element.querySelector('[data-testid="ready-install-open"]')).toBeNull();
    expect(element.querySelector('[data-testid="ready-install-block"]')).toBeNull();
  });

  it('offers no install dialog for a bundled Codex', () => {
    const element: HTMLElement = create({ ...missing('openai-codex'), source: 'bundled' }).nativeElement;
    expect(element.querySelector('[data-testid="ready-install-open"]')).toBeNull();
  });

  it.each(CONNECTION_OPTIONS.map((option) => [option.name, option.id] as const))(
    'opens the labelled %s install dialog with tabs, copy rows and the docs link',
    (_name, provider) => {
      const option = connectionOption(provider);
      const fixture = create(missing(provider));
      openInstall(fixture);
      const element: HTMLElement = fixture.nativeElement;
      const modal = dialog(element);
      expect(modal).not.toBeNull();
      const titleId = modal?.getAttribute('aria-labelledby');
      expect(titleId).toBe(`install-${provider}-title`);
      expect(modal?.querySelector(`#${titleId}`)?.textContent?.trim()).toBe(option.install.title);
      const tabs = modal?.querySelectorAll('[role="tab"]');
      expect([...(tabs ?? [])].map((tab) => tab.textContent?.trim())).toEqual(option.install.tabs.map((tab) => tab.label));
      const firstTab = option.install.tabs[0].id;
      expect(modal?.querySelectorAll('ptah-command-copy-row')).toHaveLength(
        option.install.commands.filter((row) => row.tab === firstTab).length);
      const docs = modal?.querySelector<HTMLAnchorElement>('[data-testid="ready-docs-link"]');
      expect(docs?.href).toBe(option.install.docsUrl);
      expect(docs?.rel).toContain('noopener');
      expect(modal?.textContent).toContain('restart Ptah');
    },
  );

  it.each(CONNECTION_OPTIONS.map((option) => [option.name, option.id] as const))(
    'renders only the selected %s install tab panel',
    (_name, provider) => {
      const option = connectionOption(provider);
      const fixture = create(missing(provider));
      openInstall(fixture);
      const modal = dialog(fixture.nativeElement as HTMLElement);
      const tabs = [...(modal?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
      for (const [index, tab] of option.install.tabs.entries()) {
        tabs[index].click();
        fixture.detectChanges();
        const panels = [...(modal?.querySelectorAll<HTMLElement>('[role="tabpanel"]') ?? [])];
        expect(panels.map((panel) => panel.dataset['testid'])).toEqual([`ready-os-panel-${tab.id}`]);
        expect(panels[0].getAttribute('aria-labelledby')).toBe(tabs[index].id);
        expect(tabs[index].getAttribute('aria-controls')).toBe(panels[0].id);
        expect([...panels[0].querySelectorAll('[data-testid="command-copy-code"]')].map((code) => code.textContent))
          .toEqual(option.install.commands.filter((row) => row.tab === tab.id).map((row) => row.command));
      }
    },
  );

  it('puts the status chip and How to install on their own row below the title', () => {
    const element: HTMLElement = create(missing('claude-cli')).nativeElement;
    const header = element.querySelector('header');
    const row = header?.querySelector('[data-testid="ready-panel-status-row"]');
    expect(header?.firstElementChild?.firstElementChild?.tagName.toLowerCase()).toBe('ptah-connection-option-heading');
    expect(row?.querySelector('[data-testid="ready-panel-status"]')).not.toBeNull();
    expect(row?.querySelector('[data-testid="ready-install-open"]')).not.toBeNull();
    expect(header?.querySelector('ptah-connection-option-heading [data-testid="ready-panel-status"]')).toBeNull();
  });

  it.each([
    ['Close', (el: HTMLElement) => dialog(el)?.querySelector<HTMLButtonElement>('[data-testid="install-guide-close"]')?.click()],
    ['Escape', (el: HTMLElement) => dialog(el)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))],
    ['the backdrop', (_el: HTMLElement) => overlay().querySelector<HTMLElement>('.cdk-overlay-backdrop')?.click()],
  ] as const)('closes the install dialog through %s', (_how, act) => {
    const fixture = create(missing('claude-cli'));
    openInstall(fixture);
    const element: HTMLElement = fixture.nativeElement;
    expect(dialog(element)).not.toBeNull();
    act(element);
    fixture.detectChanges();
    expect(dialog(element)).toBeNull();
  });

  it('Re-check in the install dialog closes it and asks the page to re-read', () => {
    const fixture = create(missing('openai-codex'));
    const recheck = jest.fn();
    fixture.componentInstance.recheck.subscribe(recheck);
    openInstall(fixture);
    const element: HTMLElement = fixture.nativeElement;
    dialog(element)?.querySelector<HTMLButtonElement>('[data-testid="install-guide-recheck"]')?.click();
    fixture.detectChanges();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(dialog(element)).toBeNull();
  });

  it.each(CONNECTION_OPTIONS.map((option) => [option.name, option.id] as const))(
    '(parity row 25) %s install tabs wrap in both directions and move focus',
    (_name, provider) => {
      const fixture = create(missing(provider));
      openInstall(fixture);
      const element: HTMLElement = fixture.nativeElement;
      const tablist = dialog(element)?.querySelector<HTMLElement>(`[role="tablist"][aria-label="${connectionOption(provider).install.tablistLabel}"]`);
      expect(tablist).not.toBeNull();
      const tabs = [...(tablist?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])];
      expect(tabs.length).toBeGreaterThan(1);
      const first = tabs[0];
      const last = tabs[tabs.length - 1];

      last.focus();
      last.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      fixture.detectChanges();
      expect(first.getAttribute('aria-selected')).toBe('true');
      expect(first.tabIndex).toBe(0);
      expect(document.activeElement).toBe(first);

      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      fixture.detectChanges();
      expect(last.getAttribute('aria-selected')).toBe('true');
      expect(last.tabIndex).toBe(0);
      expect(document.activeElement).toBe(last);
    },
  );

  it('shows signed-out Codex help and keeps information help closed', () => {
    const fixture = create(base, 'information');
    const element: HTMLElement = fixture.nativeElement;
    expect(element.querySelector('details')).toBeNull();
    toggle(fixture);
    expect(element.querySelector('details')?.open).toBe(false);
    expect(element.textContent).toContain('Not signed in');
    expect(element.querySelector('[data-testid="connection-option-role"]')?.textContent?.trim()).toBe('Not your main connection');
  });
  it('hides Codex sign-in for unreadable home data', () => {
    const element: HTMLElement = create({ ...base, state: 'error', errorCause: 'home', failedFact: 'sign-in' }).nativeElement;
    expect(element.querySelector('ptah-codex-sign-in-block')).toBeNull();
  });

  describe('guided setup (TASK_2026_2421)', () => {
    const guide = (element: HTMLElement) => element.querySelector('ptah-cli-setup-guide');
    const service = () => TestBed.inject(CliSetupService) as unknown as ReturnType<typeof cliSetup>;

    it.each(CONNECTION_OPTIONS.map((option) => [option.name, option.id] as const))(
      '%s missing embeds the guide with Install for me, the manual commands and keeps How to install',
      (_name, provider) => {
        const element: HTMLElement = create(missing(provider)).nativeElement;
        const block = element.querySelector('[data-testid="ready-install-guide"]');
        expect(guide(element)).not.toBeNull();
        expect(block?.querySelector('[data-testid="cli-setup-install"]')?.textContent).toContain('Install for me');
        expect(block?.querySelector('[data-testid="cli-setup-manual"] ptah-copy-text-button')).not.toBeNull();
        expect(element.querySelector('[data-testid="ready-install-open"]')).not.toBeNull();
      },
    );

    it('bundled Codex shows no install guide', () => {
      const element: HTMLElement = create({ ...missing('openai-codex'), source: 'bundled' }).nativeElement;
      expect(guide(element)).toBeNull();
    });

    it.each(['claude-cli', 'antigravity-cli', 'copilot-cli', 'kimi-cli'] as const)(
      '%s signed-out shows Sign in, the next steps and keeps the copyable start command',
      async (provider) => {
        const check = jest.fn().mockResolvedValue(true);
        const fixture = create({ ...base, provider, path: null }, 'main', check);
        const element: HTMLElement = fixture.nativeElement;
        const block = element.querySelector<HTMLElement>('[data-testid="ready-sign-in-block"]');
        expect(block?.querySelector('[data-testid="cli-setup-next-steps"]')?.textContent).toContain('close the terminal');
        expect(block?.querySelector('ptah-command-copy-row')).not.toBeNull();
        block?.querySelector<HTMLButtonElement>('[data-testid="cli-setup-sign-in"]')?.click();
        await fixture.whenStable();
        expect(service().openSignIn).toHaveBeenCalledWith(provider);
        expect(service().watchSignIn).toHaveBeenCalledWith(provider, check);
      },
    );

    it('Codex signed-out keeps the in-app sign-in primary and offers the terminal as secondary', () => {
      const element: HTMLElement = create(base).nativeElement;
      const block = element.querySelector('[data-testid="ready-sign-in-block"]');
      expect(block?.querySelector('ptah-codex-sign-in-block')).not.toBeNull();
      expect(block?.querySelector('[data-testid="cli-setup-sign-in"]')?.textContent?.trim()).toBe('Use a terminal instead');
    });

    it('a guide recheck asks the page to re-check', () => {
      const fixture = create(missing('kimi-cli'));
      const emitted = jest.fn();
      fixture.componentInstance.recheck.subscribe(emitted);
      service().install.mockResolvedValue({ ok: false, reason: 'already-installed' });
      (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('[data-testid="cli-setup-install"]')?.click();
      return fixture.whenStable().then(() => expect(emitted).toHaveBeenCalledTimes(1));
    });
  });

  describe('per-card Re-check in the "could not check" block', () => {
    const errorView = (provider: ProviderKind): ProviderReadinessView => ({
      ...base, provider, state: 'error', errorCause: 'local', failedFact: 'binary',
      path: null, version: null, source: null,
    });
    const recheckButton = (fixture: ComponentFixture<ProviderPanelComponent>) =>
      (fixture.nativeElement as HTMLElement)
        .querySelector<HTMLButtonElement>('[data-testid="ready-error-block"] [data-testid="ready-error-recheck"]');

    it.each(['copilot-cli', 'claude-cli', 'openai-codex'] as const)(
      '%s error block has its own Re-check that asks for that provider only',
      (provider) => {
        const fixture = create(errorView(provider));
        const one = jest.fn();
        const all = jest.fn();
        fixture.componentInstance.recheckProvider.subscribe(one);
        fixture.componentInstance.recheck.subscribe(all);
        const button = recheckButton(fixture);
        expect(button?.textContent?.trim()).toBe('Re-check');
        expect(button?.getAttribute('aria-label')).toBe(`Re-check ${connectionOption(provider).name}`);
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
      fixture.componentRef.setInput('view', { ...base, provider: 'kimi-cli', state: 'ready' });
      fixture.detectChanges();
      TestBed.tick();
      expect(root.querySelector('[data-testid="ready-error-block"]')).toBeNull();
      expect(document.activeElement).toBe(root.querySelector('[data-testid="connection-option-name"]'));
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
      expect((fixture.nativeElement as HTMLElement).querySelector('[data-testid="ready-error-recheck"]')).toBeNull();
    });
  });
});
