import { CliSetupActionComponent } from '@ptah-extension/chat/settings-embed';
import { signal, type WritableSignal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import {
  AuthStateService,
  CliSetupService,
  CodexSignInService,
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  OnboardingFlagService,
  type OnboardingFlag,
} from '../first-run/onboarding-flag.service';
import { OnboardingAnnouncerService } from '../shell/onboarding-announcer.service';
import type {
  ChosenConnectionView,
  ProviderKind,
  ProviderReadinessState,
  ProviderReadinessView,
  SelectionView,
} from './provider-readiness.derive';
import { ProviderReadinessStore } from './provider-readiness.store';
import { ReadyConnectionStepPage } from './ready-connection-step.page';
import { CONNECTION_OPTIONS, connectionOption } from './connection-options';
import type {
  CliInstallState,
  ProviderSessionAuthStatus,
} from '@ptah-extension/shared';

/** One host state shared by every setup action in the fixture. */
function cliSetupStub() {
  const run = signal<CliInstallState | null>(null);
  const runs = new Map<ProviderKind, WritableSignal<CliInstallState | null>>([
    ['claude-cli', run],
  ]);
  return {
    run,
    runs,
    available: true,
    signInAvailable: true,
    installState: (id: ProviderKind) => {
      let s = runs.get(id);
      if (!s) {
        s = signal<CliInstallState | null>(null);
        runs.set(id, s);
      }
      return s;
    },
    signInWatch: () => signal('idle'),
    refreshState: jest.fn().mockResolvedValue(undefined),
    install: jest.fn().mockResolvedValue({ ok: false, reason: 'unavailable' }),
    cancel: jest.fn().mockResolvedValue(false),
    openSignIn: jest.fn().mockResolvedValue({ ok: true }),
    watchSignIn: jest.fn(),
    stopWatch: jest.fn(),
  };
}

const view = (
  provider: ProviderReadinessView['provider'],
  state: ProviderReadinessState,
): ProviderReadinessView => ({
  provider,
  state,
  errorCause: null,
  failedFact: null,
  path:
    state === 'ready' || state === 'signed-out'
      ? `/usr/bin/${provider === 'claude-cli' ? 'claude' : 'codex'}`
      : null,
  version: state === 'ready' || state === 'signed-out' ? '1.0' : null,
  source: 'installed',
});

describe('ReadyConnectionStepPage parity rows 20–38', () => {
  let fixture: ComponentFixture<ReadyConnectionStepPage>;
  let claude: WritableSignal<ProviderReadinessView>;
  let codex: WritableSignal<ProviderReadinessView>;
  let selection: WritableSignal<SelectionView>;
  let rechecking: WritableSignal<boolean>;
  let signIn: WritableSignal<{
    status: 'succeeded' | 'failed' | 'cancelled';
  } | null>;
  let refresh: jest.Mock<Promise<void>, ['mount' | 'recheck']>;
  let recheckCodex: jest.Mock<Promise<void>, []>;
  let markStep: jest.Mock;
  let service: ReturnType<typeof cliSetupStub>;
  let announce: jest.Mock<void, [string]>;
  let navigate: jest.SpyInstance;

  let antigravity: WritableSignal<ProviderReadinessView>;
  let copilot: WritableSignal<ProviderReadinessView>;
  let kimi: WritableSignal<ProviderReadinessView>;
  let recheckProvider: jest.Mock<
    Promise<boolean>,
    [ProviderKind, { silent?: boolean }?]
  >;
  let sessionRows: WritableSignal<{ antigravity?: ProviderSessionAuthStatus }>;
  function render(
    claudeState: ProviderReadinessState = 'checking',
    codexState: ProviderReadinessState = 'checking',
    chosen: SelectionView = { kind: 'claude-cli' },
    rows: { antigravity?: ProviderSessionAuthStatus } = {},
  ): HTMLElement {
    antigravity = signal({
      ...view('antigravity-cli', 'signed-out'),
      path: null,
    });
    copilot = signal({ ...view('copilot-cli', 'ready'), path: null });
    kimi = signal({ ...view('kimi-cli', 'ready'), path: null });
    recheckProvider = jest
      .fn<Promise<boolean>, [ProviderKind, { silent?: boolean }?]>()
      .mockResolvedValue(false);
    const views: Record<ProviderKind, () => ProviderReadinessView> = {
      'claude-cli': () => claude(),
      'openai-codex': () => codex(),
      'antigravity-cli': () => antigravity(),
      'copilot-cli': () => copilot(),
      'kimi-cli': () => kimi(),
    };
    sessionRows = signal(rows);
    claude = signal(view('claude-cli', claudeState));
    codex = signal(view('openai-codex', codexState));
    selection = signal(chosen);
    rechecking = signal(false);
    signIn = signal(null);
    refresh = jest
      .fn<Promise<void>, ['mount' | 'recheck']>()
      .mockResolvedValue(undefined);
    recheckCodex = jest.fn<Promise<void>, []>().mockResolvedValue(undefined);
    markStep = jest.fn();
    service = cliSetupStub();
    announce = jest.fn<void, [string]>();
    const chosenView = (): ChosenConnectionView => {
      const selected = selection();
      if (selected.kind in views) {
        const kind = selected.kind as ProviderKind;
        return {
          selection: selected,
          provider: kind,
          // The host name differs from the name on the row.
          name: connectionOption(kind).name + ' (subscription)',
          readiness: views[kind](),
        };
      }
      return {
        selection: selected,
        provider: null,
        name: selected.kind === 'other' ? selected.name : 'Connection',
        readiness: null,
      };
    };
    TestBed.configureTestingModule({
      imports: [ReadyConnectionStepPage],
      providers: [
        provideRouter([]),
        {
          provide: ProviderReadinessStore,
          useValue: {
            claude,
            codex,
            antigravity,
            copilot,
            kimi,
            readiness: (kind: ProviderKind) => views[kind](),
            recheckProvider,
            selection,
            chosen: chosenView,
            rechecking,
            refresh,
            recheckCodex,
            available: true,
          },
        },
        { provide: CliSetupService, useValue: service },
        {
          provide: OnboardingFlagService,
          useValue: { flag: signal<OnboardingFlag>({}), markStep },
        },
        { provide: OnboardingAnnouncerService, useValue: { announce } },
        {
          provide: CodexSignInService,
          useValue: {
            state: signIn,
            pendingSwitch: signal(null),
            signInIssue: signal(null),
            nothingSeen: signal(false),
            refreshFailed: signal(false),
          },
        },
        {
          provide: VSCodeService,
          useValue: { isElectron: true, config: signal({ platform: 'linux' }) },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: {
            reviewContext: signal(null),
            open: jest.fn(),
            commit: signal({ status: 'idle' }),
          },
        },
        {
          provide: AuthStateService,
          useValue: {
            refreshAuthStatus: jest.fn(),
            providerSessionStatus: sessionRows,
          },
        },
      ],
    });
    navigate = jest
      .spyOn(TestBed.inject(Router), 'navigateByUrl')
      .mockResolvedValue(false);
    fixture = TestBed.createComponent(ReadyConnectionStepPage);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const panel = (el: HTMLElement, provider: 'claude' | 'codex') =>
    el.querySelector<HTMLElement>(`[data-testid="ready-${provider}-panel"]`);
  /** Open a compact card, as a click on its header toggle does. */
  const expand = (
    el: HTMLElement,
    provider: 'claude' | 'codex' | 'antigravity' | 'copilot' | 'kimi',
  ) => {
    el.querySelector<HTMLElement>(
      `[data-testid="ready-${provider}-panel"] [data-testid="ready-panel-toggle"]`,
    )?.click();
    fixture.detectChanges();
  };
  const button = (el: HTMLElement | null, label: string) =>
    [...(el?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find(
      (b) => b.textContent?.trim() === label,
    );
  afterEach(() => TestBed.resetTestingModule());

  it('row 20: mount reads host cache once for both providers', () => {
    render();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith('mount');
  });
  it('renders the approved heading and current steps', () => {
    const el = render();
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Connect your AI');
    expect(el.textContent).toContain(
      'Pick one main connection for chat and agents.',
    );
    expect(el.querySelector('a[href*="project"]')).not.toBeNull();
  });
  it('row 23: each provider has a status chip', () => {
    const el = render('ready', 'missing');
    expect(panel(el, 'claude')?.textContent).toContain('Ready');
    expect(panel(el, 'codex')?.textContent).toContain('Not installed');
  });
  it('row 24: each provider keeps installed, version and signed-in facts', () => {
    const el = render('ready', 'ready');
    for (const name of ['claude', 'codex'] as const) {
      expand(el, name);
      expect(panel(el, name)?.textContent).toContain('Installed');
      expect(panel(el, name)?.textContent).toContain('Version');
      expect(panel(el, name)?.textContent).toContain('Signed in');
    }
  });
  it('gives no credit after failed Continue and retains Skip', async () => {
    const el = render('ready');
    button(el, 'Continue')?.click();
    await fixture.whenStable();
    expect(navigate).toHaveBeenCalledWith('/onboarding/ready/project');
    expect(markStep).not.toHaveBeenCalled();
    expect(button(el, 'Skip')).toBeDefined();
  });

  it('starts once on the closed row and shares failed cancellation with another consumer and a returned page', async () => {
    let el = render('missing');
    const peer = TestBed.createComponent(CliSetupActionComponent);
    peer.componentRef.setInput('providerId', 'claude-cli');
    peer.componentRef.setInput('phase', 'missing');
    peer.detectChanges();
    expect(
      panel(el, 'claude')?.querySelector('[data-testid="ready-panel-details"]'),
    ).toBeNull();
    const snapshot: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'fixture-run',
      startedAt: 1,
      status: 'running',
      lines: [],
    };
    service.install.mockImplementation(async () => {
      service.run.set(snapshot);
      return { ok: true, state: snapshot };
    });
    button(panel(el, 'claude'), 'Install')?.click();
    await fixture.whenStable();
    peer.detectChanges();
    fixture.detectChanges();
    expect(service.install).toHaveBeenCalledTimes(1);
    expect(button(peer.nativeElement, 'Cancel')).toBeDefined();
    let finishCancel: (ok: boolean) => void = () => {
      throw new Error('Expected a pending cancellation');
    };
    service.cancel.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishCancel = resolve;
        }),
    );
    button(peer.nativeElement, 'Cancel')?.click();
    peer.detectChanges();
    fixture.detectChanges();
    for (const root of [el, peer.nativeElement as HTMLElement]) {
      expect(root.textContent).toContain('Stopping');
      expect(button(root, 'Cancel')).toBeUndefined();
    }
    const strip = () => el.querySelector('ptah-setup-strip')?.textContent;
    expect(strip()).toContain('Stopping');
    expect(el.textContent).not.toContain('Installing');
    finishCancel(false);
    await fixture.whenStable();
    peer.detectChanges();
    fixture.detectChanges();
    expect(service.cancel).toHaveBeenCalledTimes(1);
    for (const root of [el, peer.nativeElement as HTMLElement])
      expect(root.textContent).toContain('may still be running');
    expect(strip()).toContain('Check install');
    expect(panel(el, 'claude')?.textContent).toContain('May still be running');
    expect(el.textContent).not.toContain('Installing');
    fixture.destroy();
    fixture = TestBed.createComponent(ReadyConnectionStepPage);
    fixture.detectChanges();
    el = fixture.nativeElement;
    expect(panel(el, 'claude')?.textContent).toContain('may still be running');
    expect(strip()).toContain('Check install');
    expect(button(panel(el, 'claude'), 'Check again')).toBeDefined();
    expect(service.install).toHaveBeenCalledTimes(1);
    peer.destroy();
  });
  it.each([
    ['Claude', 'claude-cli'],
    ['Codex', 'openai-codex'],
  ] as const)(
    '(parity row 39) Re-check focuses Continue when chosen %s becomes ready',
    async (_name, provider) => {
      const el = render('missing', 'missing', { kind: provider });
      const recheckButton = el.querySelector<HTMLButtonElement>(
        '[aria-label="Check all connections again"]',
      );
      expect(recheckButton).toBeDefined();
      expect(button(el, 'Continue')).toBeUndefined();
      refresh.mockImplementation(async (reason) => {
        if (reason === 'recheck') {
          if (provider === 'claude-cli')
            claude.set(view('claude-cli', 'ready'));
          else codex.set(view('openai-codex', 'ready'));
        }
      });
      recheckButton?.focus();
      recheckButton?.click();
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      const continueButton = button(el, 'Continue');
      expect(continueButton).toBeDefined();
      expect(document.activeElement).toBe(continueButton);
    },
  );

  it('(parity row 39) Re-check keeps focus when the chosen provider stays unready', async () => {
    const el = render('missing');
    const recheckButton = el.querySelector<HTMLButtonElement>(
      '[aria-label="Check all connections again"]',
    );
    expect(recheckButton).toBeDefined();
    recheckButton?.focus();
    recheckButton?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(button(el, 'Continue')).toBeUndefined();
    expect(document.activeElement).toBe(recheckButton);
  });
  it('Codex sign-in success starts a Codex recheck', async () => {
    render('missing', 'signed-out', { kind: 'openai-codex' });
    signIn.set({ status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(recheckCodex).toHaveBeenCalledTimes(1);
  });
  it('builds one detail card per option, in list order', () => {
    const el = render('ready', 'missing');
    expect(
      [
        ...el.querySelectorAll(
          '[data-testid="connection-choice-cards"] [data-testid$="-panel"]',
        ),
      ].map((node) => node.getAttribute('data-testid')),
    ).toEqual(CONNECTION_OPTIONS.map((option) => option.panelTestId));
  });
  it('shows each option once: one card holds the radio, the name and the details', () => {
    const el = render('ready', 'ready');
    const cards = [
      ...el.querySelectorAll<HTMLElement>(
        '[data-testid="connection-choice-card"]',
      ),
    ];
    expect(cards.map((card) => card.getAttribute('data-option'))).toEqual(
      CONNECTION_OPTIONS.map((option) => option.id),
    );
    for (const [index, option] of CONNECTION_OPTIONS.entries()) {
      const card = cards[index];
      expect(card.querySelectorAll('input[type="radio"]')).toHaveLength(1);
      expect(
        card.querySelector<HTMLInputElement>('input[type="radio"]')?.value,
      ).toBe(option.id);
      expect(card.querySelector('label')?.textContent?.trim()).toBe(
        option.name,
      );
      expect(
        [
          ...card.querySelectorAll('[data-testid="connection-option-name"]'),
        ].map((node) => node.textContent?.trim()),
      ).toEqual([option.name]);
      expect(
        card.querySelector(`[data-testid="${option.panelTestId}"]`),
      ).not.toBeNull();
    }
    expect(
      el.querySelectorAll('[data-testid="connection-option-name"]'),
    ).toHaveLength(CONNECTION_OPTIONS.length);
  });
  it('keeps the radio outside the card header, so opening a card does not choose it', () => {
    const el = render('ready', 'ready');
    expect(
      el.querySelector(
        '[data-testid="ready-panel-header"] input[type="radio"]',
      ),
    ).toBeNull();
    expand(el, 'kimi');
    expect(
      el.querySelector(
        '[data-testid="ready-kimi-panel"] [data-testid="ready-panel-details"]',
      ),
    ).not.toBeNull();
    expect(
      el.querySelector<HTMLInputElement>('input[value="kimi-cli"]')?.checked,
    ).toBe(false);
  });
  it('offers a card and a radio for every catalog CLI provider, with or without a host row', () => {
    const el = render('ready', 'ready');
    for (const id of ['antigravity', 'copilot', 'kimi']) {
      expect(
        el.querySelector(`[data-testid="ready-${id}-panel"]`),
      ).not.toBeNull();
      expect(el.querySelector(`input[value="${id}-cli"]`)).not.toBeNull();
    }
  });
  it('the guide re-check of a signed-out Kimi card polls only Kimi', async () => {
    const el = render('ready', 'ready');
    kimi.set({ ...view('kimi-cli', 'signed-out'), path: null });
    fixture.detectChanges();
    expand(el, 'kimi');
    el.querySelector<HTMLElement>(
      '[data-testid="ready-kimi-panel"] [data-testid="cli-setup-sign-in"]',
    )?.click();
    await fixture.whenStable();
    expect(service.openSignIn).toHaveBeenCalledWith('kimi-cli');
    const check = service.watchSignIn.mock
      .calls[0]?.[1] as () => Promise<boolean>;
    await check();
    expect(recheckProvider).toHaveBeenCalledWith('kimi-cli', { silent: true });
  });
  it('credits a terminal sign-in only after the chosen session verifies', async () => {
    const el = render('signed-out', 'missing');
    panel(el, 'claude')
      ?.querySelector<HTMLElement>('[data-testid="cli-setup-sign-in"]')
      ?.click();
    await fixture.whenStable();
    expect(service.openSignIn).toHaveBeenCalledWith('claude-cli');
    expect(button(el, 'Continue')).toBeUndefined();
    expect(markStep).not.toHaveBeenCalled();
    const check = service.watchSignIn.mock
      .calls[0]?.[1] as () => Promise<boolean>;
    await expect(check()).resolves.toBe(false);
    claude.set(view('claude-cli', 'ready'));
    fixture.detectChanges();
    expect(button(el, 'Continue')).toBeDefined();
  });
  it('shows Antigravity as unverified when sign-in is deferred to ACP', () => {
    const el = render(
      'ready',
      'ready',
      { kind: 'claude-cli' },
      {
        antigravity: {
          installed: true,
          authenticated: false,
          authenticationCheckedOnOpen: true,
          signInHint: 'run agy',
        },
      },
    );
    antigravity.set({
      ...view('antigravity-cli', 'unverified'),
      authenticationCheckedOnOpen: true,
    });
    fixture.detectChanges();
    expand(el, 'antigravity');
    const card = el.querySelector('[data-testid="ready-antigravity-panel"]');
    expect(
      card?.querySelector('[data-testid="ready-panel-status"]')?.textContent,
    ).toContain('Not verified');
    expect(card?.textContent).toContain('Sign-in not verified.');
    expect(card?.textContent).not.toContain('Antigravity is signed in');
  });
  it("a card's own Re-check re-reads only that provider and announces it", async () => {
    const el = render('ready', 'ready');
    kimi.set({
      ...view('kimi-cli', 'error'),
      errorCause: 'local',
      failedFact: 'binary',
      path: null,
      source: null,
    });
    fixture.detectChanges();
    expand(el, 'kimi');
    recheckProvider.mockImplementation(async () => {
      kimi.set({ ...view('kimi-cli', 'ready'), path: null });
      return true;
    });
    el.querySelector<HTMLElement>('[data-testid="ready-kimi-panel"]')
      ?.querySelector<HTMLButtonElement>('[data-testid="ready-error-recheck"]')
      ?.click();
    await fixture.whenStable();
    expect(recheckProvider).toHaveBeenCalledTimes(1);
    expect(recheckProvider).toHaveBeenCalledWith('kimi-cli');
    expect(refresh).not.toHaveBeenCalledWith('recheck');
    expect(announce).toHaveBeenCalledWith('Kimi Code is ready.');
  });
  it("a card's own Re-check does nothing while a Re-check runs", () => {
    const el = render('ready', 'ready');
    kimi.set({
      ...view('kimi-cli', 'error'),
      errorCause: 'local',
      failedFact: 'binary',
      path: null,
      source: null,
    });
    rechecking.set(true);
    fixture.detectChanges();
    expand(el, 'kimi');
    const card = el.querySelector<HTMLElement>(
      '[data-testid="ready-kimi-panel"]',
    );
    const own = card?.querySelector<HTMLButtonElement>(
      '[data-testid="ready-error-recheck"]',
    );
    expect(own?.textContent?.trim()).toBe('Checking...');
    own?.click();
    expect(recheckProvider).not.toHaveBeenCalled();
  });
  it('failed or cancelled Codex sign-in keeps the Re-check path', () => {
    const el = render('ready', 'signed-out', { kind: 'openai-codex' });
    signIn.set({ status: 'failed' });
    fixture.detectChanges();
    expect(
      el.querySelector<HTMLButtonElement>(
        '[aria-label="Check all connections again"]',
      ),
    ).toBeDefined();
    signIn.set({ status: 'cancelled' });
    fixture.detectChanges();
    expect(button(el, 'Skip')).toBeDefined();
  });

  it('S1: allows Continue for saved Antigravity with authenticationCheckedOnOpen while keeping Not verified in the strip', () => {
    const el = render('ready', 'ready', { kind: 'antigravity-cli' });
    antigravity.set({
      ...view('antigravity-cli', 'unverified'),
      path: '/usr/bin/agy',
      version: '1.0',
      authenticationCheckedOnOpen: true,
    });
    fixture.detectChanges();
    expect(el.querySelector('ptah-setup-strip')?.textContent).toContain(
      'Antigravity: Not verified',
    );
    expect(button(el, 'Continue')).toBeDefined();
  });

  it('S2: offers Retry after Check again refreshes a finished kill-failed run and still finds the tool missing, and lets ready win', async () => {
    const el = render('missing');
    const failedRun: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'kill-fail-1',
      status: 'running',
      startedAt: 1,
      lines: [],
    };
    service.run.set(failedRun);
    service.cancel.mockResolvedValueOnce(false);
    fixture.detectChanges();
    button(panel(el, 'claude'), 'Cancel')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    // Sequence A: Check again calls refreshState then recheckProvider, then offers Retry when still missing.
    const order: string[] = [];
    service.refreshState.mockImplementationOnce(async () => {
      order.push('refreshState');
      service.run.set({
        ...failedRun,
        status: 'failed',
        errorCode: 'kill-failed',
      });
    });
    recheckProvider.mockImplementationOnce(async () => {
      order.push('recheckProvider');
      return false;
    });
    button(panel(el, 'claude'), 'Check again')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(order).toEqual(['refreshState', 'recheckProvider']);
    expect(button(panel(el, 'claude'), 'Retry')).toBeDefined();
    expect(panel(el, 'claude')?.textContent).toContain('Install failed');
    expect(el.querySelector('ptah-setup-strip')?.textContent).toContain(
      'Needs install',
    );

    // Sequence B: ready wins over a finished kill-failed run in row, chip, strip, Continue and Details.
    TestBed.resetTestingModule();
    const el2 = render('missing', 'ready', { kind: 'claude-cli' });
    service.run.set({
      ...failedRun,
      runId: 'kill-fail-2',
      status: 'failed',
      errorCode: 'kill-failed',
    });
    fixture.detectChanges();
    expect(el2.querySelector('ptah-setup-strip')?.textContent).toContain(
      'Check install',
    );
    expect(button(el2, 'Continue')).toBeUndefined();
    recheckProvider.mockImplementationOnce(async () => {
      claude.set(view('claude-cli', 'ready'));
      return true;
    });
    button(panel(el2, 'claude'), 'Check again')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(panel(el2, 'claude')?.textContent).toContain('Ready');
    expect(el2.querySelector('ptah-setup-strip')?.textContent).toContain(
      'Claude Code: Ready',
    );
    expect(button(el2, 'Continue')).toBeDefined();
    expand(el2, 'claude');
    expect(panel(el2, 'claude')?.textContent).toContain('/usr/bin/claude');
    expect(panel(el2, 'claude')?.textContent).not.toContain('Not known');
  });

  it('S3: queues a second provider recheck while another provider check is running', async () => {
    const el = render('missing', 'missing', { kind: 'openai-codex' });
    let finishClaude: (ok: boolean) => void = () => undefined;
    recheckProvider
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            rechecking.set(true);
            finishClaude = (ok) => {
              rechecking.set(false);
              resolve(ok);
            };
          }),
      )
      .mockImplementationOnce(async () => {
        codex.set(view('openai-codex', 'ready'));
        return true;
      });

    service.run.set({
      providerId: 'claude-cli',
      runId: 'c-1',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await Promise.resolve();
    expect(recheckProvider).toHaveBeenCalledWith('claude-cli');

    service.installState('openai-codex').set({
      providerId: 'openai-codex',
      runId: 'x-1',
      status: 'succeeded',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    await Promise.resolve();

    finishClaude(true);
    await fixture.whenStable();
    fixture.detectChanges();
    expect(recheckProvider).toHaveBeenCalledWith('openai-codex');
    expect(button(el, 'Continue')).toBeDefined();
  });

  it('S5: shows Set in Providers with a neutral icon and reason text for other saved connections', () => {
    const el = render('ready', 'ready', {
      kind: 'other',
      name: 'Anthropic API key',
    });
    const strip = el.querySelector('ptah-setup-strip');
    expect(strip?.textContent).toContain('Anthropic API key: Set in Providers');
    expect(strip?.querySelector('li.need')).toBeNull();
    expect(button(el, 'Continue')).toBeUndefined();
    expect(el.querySelector('footer')?.textContent).toContain(
      'You can manage Anthropic API key in Providers.',
    );
  });

  it('S7: moves focus from a settled install action to Continue when saved and ready, to radio otherwise, and never steals focus', async () => {
    const el = render('missing', 'ready', { kind: 'claude-cli' });
    document.body.appendChild(el);
    const snapshot: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'focus-run-1',
      status: 'running',
      startedAt: 1,
      lines: [],
    };
    service.install.mockImplementationOnce(async () => {
      service.run.set(snapshot);
      return { ok: true, state: snapshot };
    });
    const installBtn = button(panel(el, 'claude'), 'Install');
    installBtn?.focus();
    installBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    recheckProvider.mockImplementationOnce(async () => {
      claude.set(view('claude-cli', 'ready'));
      return true;
    });
    service.run.set({ ...snapshot, status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button(el, 'Continue'));

    // Non-main connection moves focus to its radio instead of Continue.
    service.installState('copilot-cli').set(null);
    copilot.set({ ...view('copilot-cli', 'missing'), path: null });
    fixture.detectChanges();
    const copilotPanel = el.querySelector<HTMLElement>(
      '[data-testid="ready-copilot-panel"]',
    );
    const copilotInstall = button(copilotPanel ?? null, 'Install');
    const copilotSnapshot: CliInstallState = {
      providerId: 'copilot-cli',
      runId: 'focus-run-2',
      status: 'running',
      startedAt: 2,
      lines: [],
    };
    service.install.mockImplementationOnce(async () => {
      service.installState('copilot-cli').set(copilotSnapshot);
      return { ok: true, state: copilotSnapshot };
    });
    copilotInstall?.focus();
    copilotInstall?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    recheckProvider.mockImplementationOnce(async () => {
      copilot.set({ ...view('copilot-cli', 'ready'), path: null });
      return true;
    });
    service
      .installState('copilot-cli')
      .set({ ...copilotSnapshot, status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      el.querySelector('input[value="copilot-cli"]'),
    );

    // Moving focus to another control before install finishes prevents focus stealing.
    service.installState('kimi-cli').set(null);
    kimi.set({ ...view('kimi-cli', 'missing'), path: null });
    fixture.detectChanges();
    const kimiPanel = el.querySelector<HTMLElement>(
      '[data-testid="ready-kimi-panel"]',
    );
    const kimiInstall = button(kimiPanel ?? null, 'Install');
    const kimiSnapshot: CliInstallState = {
      providerId: 'kimi-cli',
      runId: 'focus-run-3',
      status: 'running',
      startedAt: 3,
      lines: [],
    };
    service.install.mockImplementationOnce(async () => {
      service.installState('kimi-cli').set(kimiSnapshot);
      return { ok: true, state: kimiSnapshot };
    });
    kimiInstall?.focus();
    kimiInstall?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    const skipBtn = button(el, 'Skip');
    skipBtn?.focus();
    recheckProvider.mockImplementationOnce(async () => {
      kimi.set({ ...view('kimi-cli', 'ready'), path: null });
      return true;
    });
    service
      .installState('kimi-cli')
      .set({ ...kimiSnapshot, status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(skipBtn);
    el.remove();
  });

  it('M2: hides Install and Retry across remounts on Connect after no-installer', async () => {
    let el = render('ready', 'ready');
    copilot.set({ ...view('copilot-cli', 'missing'), path: null });
    fixture.detectChanges();
    service.install.mockResolvedValueOnce({
      ok: false,
      reason: 'no-installer',
    });
    const copilotPanel = () =>
      el.querySelector<HTMLElement>('[data-testid="ready-copilot-panel"]');
    button(copilotPanel(), 'Install')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button(copilotPanel(), 'Install')).toBeUndefined();
    expect(button(copilotPanel(), 'Retry')).toBeUndefined();
    expect(copilotPanel()?.textContent).toContain(
      'cannot install GitHub Copilot',
    );

    fixture.destroy();
    fixture = TestBed.createComponent(ReadyConnectionStepPage);
    fixture.detectChanges();
    el = fixture.nativeElement;
    expect(button(copilotPanel(), 'Install')).toBeUndefined();
    expect(button(copilotPanel(), 'Retry')).toBeUndefined();
    expect(copilotPanel()?.textContent).toContain(
      'cannot install GitHub Copilot',
    );
  });

  it('R2: empties a queued provider check when store.rechecking becomes false after recheckCodex', async () => {
    render('missing', 'signed-out', { kind: 'claude-cli' });
    let finishCodex: () => void = () => undefined;
    recheckCodex.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          rechecking.set(true);
          finishCodex = () => {
            rechecking.set(false);
            resolve();
          };
        }),
    );
    recheckProvider.mockResolvedValueOnce(true);

    service.run.set({
      providerId: 'claude-cli',
      runId: 'r2-claude',
      status: 'running',
      startedAt: 1,
      lines: [],
    });
    signIn.set({ status: 'succeeded' });
    fixture.detectChanges();
    await Promise.resolve();
    expect(recheckCodex).toHaveBeenCalledTimes(1);

    service.run.set({
      providerId: 'claude-cli',
      runId: 'r2-claude',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await Promise.resolve();
    expect(recheckProvider).not.toHaveBeenCalled();

    finishCodex();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(recheckProvider).toHaveBeenCalledTimes(1);
    expect(recheckProvider).toHaveBeenCalledWith('claude-cli');
  });

  it('R3: waits through checking before settling focus to Continue, Sign in, or restored Install after Cancel', async () => {
    // Sequence A1: missing -> checking -> ready focuses Continue, not radio during checking.
    const el = render('missing', 'ready', { kind: 'claude-cli' });
    document.body.appendChild(el);
    const snap1: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'r3-ready',
      status: 'running',
      startedAt: 1,
      lines: [],
    };
    service.install.mockImplementationOnce(async () => {
      service.run.set(snap1);
      return { ok: true, state: snap1 };
    });
    button(panel(el, 'claude'), 'Install')?.focus();
    button(panel(el, 'claude'), 'Install')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    let finishCheck: (ok: boolean) => void = () => undefined;
    recheckProvider.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          claude.set(view('claude-cli', 'checking'));
          finishCheck = resolve;
        }),
    );
    service.run.set({ ...snap1, status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).not.toBe(
      el.querySelector('input[value="claude-cli"]'),
    );

    claude.set(view('claude-cli', 'ready'));
    finishCheck(true);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button(el, 'Continue'));

    // Sequence A2: missing -> checking -> signed-out focuses Sign in, not radio.
    const snap2: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'r3-signed-out',
      status: 'running',
      startedAt: 2,
      lines: [],
    };
    service.run.set(null);
    claude.set(view('claude-cli', 'missing'));
    fixture.detectChanges();
    service.install.mockImplementationOnce(async () => {
      service.run.set(snap2);
      return { ok: true, state: snap2 };
    });
    button(panel(el, 'claude'), 'Install')?.focus();
    button(panel(el, 'claude'), 'Install')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    recheckProvider.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          claude.set(view('claude-cli', 'checking'));
          finishCheck = resolve;
        }),
    );
    service.run.set({ ...snap2, status: 'succeeded' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).not.toBe(
      el.querySelector('input[value="claude-cli"]'),
    );

    claude.set(view('claude-cli', 'signed-out'));
    finishCheck(false);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button(panel(el, 'claude'), 'Sign in'));

    // Sequence B: Cancel -> cancelled -> checking -> missing restores focus to Install, not radio.
    const snap3: CliInstallState = {
      providerId: 'claude-cli',
      runId: 'r3-cancel',
      status: 'running',
      startedAt: 3,
      lines: [],
    };
    service.run.set(snap3);
    claude.set(view('claude-cli', 'missing'));
    fixture.detectChanges();
    button(panel(el, 'claude'), 'Cancel')?.focus();
    button(panel(el, 'claude'), 'Cancel')?.click();
    await fixture.whenStable();
    fixture.detectChanges();

    recheckProvider.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          claude.set(view('claude-cli', 'checking'));
          finishCheck = resolve;
        }),
    );
    service.run.set({ ...snap3, status: 'cancelled' });
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(document.activeElement).not.toBe(
      el.querySelector('input[value="claude-cli"]'),
    );

    claude.set(view('claude-cli', 'missing'));
    finishCheck(false);
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button(panel(el, 'claude'), 'Install'));
    el.remove();
  });

  it('R4: blocks a second Check all and queues card checks while refreshState is pending before store.rechecking rises', async () => {
    const el = render('missing', 'ready', { kind: 'claude-cli' });
    copilot.set({ ...view('copilot-cli', 'missing'), path: null });
    service.run.set({
      providerId: 'claude-cli',
      runId: 'r4-running',
      status: 'running',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    refresh.mockClear();
    service.refreshState.mockClear();

    let finishRefreshState: () => void = () => undefined;
    service.refreshState.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finishRefreshState = resolve)),
    );

    const checkAll = el.querySelector<HTMLButtonElement>(
      '[aria-label="Check all connections again"]',
    );
    checkAll?.click();
    checkAll?.click();
    expect(service.refreshState).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();

    service.installState('copilot-cli').set({
      providerId: 'copilot-cli',
      runId: 'r4-copilot',
      status: 'succeeded',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    await Promise.resolve();
    expect(recheckProvider).not.toHaveBeenCalled();

    finishRefreshState();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(recheckProvider).toHaveBeenCalledTimes(1);
    expect(recheckProvider).toHaveBeenCalledWith('copilot-cli');
  });

  it('R5: moves focus to the provider radio when Install is refused with no-installer by keyboard', async () => {
    const el = render('ready', 'ready');
    document.body.appendChild(el);
    copilot.set({ ...view('copilot-cli', 'missing'), path: null });
    fixture.detectChanges();
    service.install.mockResolvedValueOnce({
      ok: false,
      reason: 'no-installer',
    });
    const copilotPanel = el.querySelector<HTMLElement>(
      '[data-testid="ready-copilot-panel"]',
    );
    const installBtn = button(copilotPanel, 'Install');
    installBtn?.focus();
    installBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(
      el.querySelector('input[value="copilot-cli"]'),
    );
    el.remove();
  });

  it('names the chosen connection in the strip and the bar as its row does', () => {
    const el = render('missing', 'ready', { kind: 'claude-cli' });
    const word = el.querySelector('[aria-current="step"] [title]');
    expect(word?.getAttribute('title')).toBe('Claude Code: Needs install');
    expect(el.querySelector('footer')?.textContent).toContain(
      'Claude Code is not ready yet.',
    );
    expect(el.textContent).not.toContain('(subscription)');
  });
});
