import { OverlayContainer } from '@angular/cdk/overlay';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  CliSetupService,
  AppStateManager,
  VSCodeService,
  ProvidersSettingsStateService,
  type ProvidersSettingsCommit,
} from '@ptah-extension/core';
import type { CliInstallState } from '@ptah-extension/shared';
import { NativePopoverComponent } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import type { SystemCliMatrixRow } from './cli-matrix-rows';
import { CliInstallStateStore } from '../providers/cli-setup/cli-setup-action.component';
import { LanesAddMoreStripComponent } from './lanes-add-more-strip.component';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

const notInstalled = (
  cli: SystemCliMatrixRow['cli'],
  name = cli === 'pi' ? 'Pi' : 'OpenCode',
): SystemCliMatrixRow =>
  ({
    id: cli,
    cli,
    kind: 'system',
    name,
    status: { kind: 'not-installed', label: 'Not installed', tone: 'neutral' },
    enabled: false,
    interactive: false,
    installed: false,
    manifest: undefined,
    permission: { badge: 'Ask', detail: 'Asks before each edit', tone: 'info' },
    version: null,
    versionLabel: null,
    codexStatusLine: null,
    provider: null,
    model: { key: 'piModel', value: '' },
    effort: null,
    credentialAction: false,
  }) as SystemCliMatrixRow;

const GUIDES = {
  pi: { command: 'npm install -g pi', note: 'Install Pi, then Re-detect.' },
  opencode: {
    command: null,
    note: 'Put opencode on your PATH, then Re-detect.',
  },
};

class StateStub {
  readonly commit = signal<ProvidersSettingsCommit>({
    status: 'idle',
    saved: [],
    unsaved: [],
    unconfirmed: [],
    refreshFailed: false,
    message: null,
  });
  readonly cliRedetecting = signal(false);
  readonly cliDetection = signal({ status: 'ready', data: [], error: null });
  readonly redetectClis = jest.fn(async () => true);
}

describe('LanesAddMoreStripComponent', () => {
  let fixture: ComponentFixture<LanesAddMoreStripComponent>;
  const element = () => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(selector: string) =>
    element().querySelector<T>(selector) ??
    overlay().querySelector<T>(selector);

  const run = signal<CliInstallState | null>(null);
  const available = signal(true);
  const setup = {
    get available() {
      return available();
    },
    install: jest.fn(),
    refreshState: jest.fn(),
    cancel: jest.fn(),
    installState: () => run,
    signInWatch: () => signal('idle'),
    stopWatch: jest.fn(),
    openSignIn: jest.fn(),
    watchSignIn: jest.fn(),
  };
  const openSettingsTab = jest.fn();
  beforeEach(() => {
    available.set(true);
    run.set(null);
  });
  function mount(
    rows: readonly SystemCliMatrixRow[] = [
      notInstalled('opencode'),
      notInstalled('pi'),
    ],
  ) {
    TestBed.configureTestingModule({
      imports: [LanesAddMoreStripComponent],
      providers: [
        { provide: CliSetupService, useValue: setup },
        {
          provide: AppStateManager,
          useValue: { openSettingsTab, currentView: () => 'onboarding' },
        },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            config: signal({ platform: 'win32' }),
          },
        },
        { provide: ProvidersSettingsStateService, useValue: new StateStub() },
        SettingsSaveFeedbackService,
      ],
    });
    fixture = TestBed.createComponent(LanesAddMoreStripComponent);
    fixture.componentRef.setInput('rows', rows);
    fixture.componentRef.setInput('guides', GUIDES);
    fixture.detectChanges();
  }
  afterEach(() => TestBed.resetTestingModule());

  it('hides remote install actions including inside guides, without calling install or sign-in', async () => {
    mount([notInstalled('pi')]);
    fixture.destroy();
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
      .mockReturnValue(false);
    setup.install.mockClear();
    setup.openSignIn.mockClear();
    fixture = TestBed.createComponent(LanesAddMoreStripComponent);
    fixture.componentRef.setInput('rows', [notInstalled('pi')]);
    fixture.componentRef.setInput('guides', GUIDES);
    fixture.detectChanges();
    expect(element().querySelector('ptah-cli-setup-action')).toBeNull();
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(overlay().querySelector('ptah-cli-setup-action')).toBeNull();
    expect(overlay().textContent).toContain('Install Pi, then Re-detect.');
    expect(setup.install).not.toHaveBeenCalled();
    expect(setup.openSignIn).not.toHaveBeenCalled();
  });

  it('lists one card per not-installed CLI, in the given order, with the header count and Re-detect', () => {
    mount();
    expect(q('[data-testid="lanes-strip"]')).not.toBeNull();
    expect(q('[data-testid="lanes-strip"] h3')?.textContent).toContain(
      'Add more CLI agents',
    );
    expect(q('[data-testid="lanes-strip-count"]')?.textContent).toBe('2');
    expect(
      q('[data-testid="lanes-strip-redetect"]')?.getAttribute('aria-label'),
    ).toBe('Re-detect CLIs');
    const cards = Array.from(
      element().querySelectorAll('[data-testid^="cli-provider-card-"]'),
    );
    expect(cards.map((card) => card.getAttribute('data-testid'))).toEqual([
      'cli-provider-card-opencode',
      'cli-provider-card-pi',
    ]);
    const pi = q('[data-testid="cli-provider-card-pi"]');
    expect(pi?.textContent).toContain('Pi');
    expect(pi?.textContent).toContain('Not installed');
    expect(pi?.querySelector('ptah-provider-mark')).not.toBeNull();
    expect(
      q('[data-testid="lanes-strip-install-pi"]')?.textContent?.trim(),
    ).toBe('Guide');
  });

  it('offers one Install on each catalog lane and only recovery or guides for the other lanes', () => {
    const ids = [
      'codex',
      'copilot',
      'antigravity',
      'kimi',
      'claude',
      'opencode',
      'pi',
      'grok',
    ] as const;
    mount(ids.map((id) => notInstalled(id, id)));
    for (const id of ids) {
      const card = q(`[data-testid="cli-provider-card-${id}"]`);
      if (!card) throw new Error(`Missing card for ${id}`);
      const installs = card.querySelectorAll('button[aria-label^="Install "]');
      expect(installs.length).toBe(
        ['codex', 'copilot', 'antigravity', 'kimi'].includes(id) ? 1 : 0,
      );
      expect(
        card.querySelector(`[aria-label="Guide for ${id}"]`),
      ).not.toBeNull();
    }
    expect(element().textContent).toContain('Also runs Codex (API)');
    Array.from(element().querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === 'Check Claude account')
      ?.click();
    expect(openSettingsTab).toHaveBeenCalledWith('providers', 'claude-cli', {
      step: 'cli',
      focusKey: 'cli-claude-account',
    });
    available.set(false);
    fixture.detectChanges();
    expect(q('button[aria-label^="Install "]')).toBeNull();
  });

  it('keeps Windows Copilot guide-only across remounts after no-installer and moves focus to Guide', async () => {
    setup.install.mockResolvedValueOnce({ ok: false, reason: 'no-installer' });
    const rows = [notInstalled('copilot', 'Copilot')];
    mount(rows);
    document.body.appendChild(element());
    const installBtn = q<HTMLButtonElement>('button[aria-label^="Install "]');
    installBtn?.focus();
    installBtn?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(q('[aria-label="Guide for Copilot"]'));
    element().remove();

    fixture.destroy();
    fixture = TestBed.createComponent(LanesAddMoreStripComponent);
    fixture.componentRef.setInput('rows', rows);
    fixture.componentRef.setInput('guides', GUIDES);
    fixture.detectChanges();
    expect(element().textContent).toContain('Ptah cannot install');
    expect(element().textContent).toContain('on this system.');
    expect(q('ptah-cli-setup-action')).toBeNull();
    expect(q('[aria-label="Guide for Copilot"]')).not.toBeNull();
  });

  it('hides Install in Lanes when no-installer was already recorded in the shared store', () => {
    mount([notInstalled('copilot', 'Copilot')]);
    TestBed.inject(CliInstallStateStore).markRefused('copilot-cli');
    fixture.detectChanges();
    expect(q('ptah-cli-setup-action')).toBeNull();
    expect(element().textContent).toContain(
      'Ptah cannot install GitHub Copilot on this system.',
    );
  });

  it('shows one shared running installer in two mounted strips', async () => {
    const rows = [notInstalled('codex', 'Codex')];
    mount(rows);
    const other = TestBed.createComponent(LanesAddMoreStripComponent);
    other.componentRef.setInput('rows', rows);
    other.componentRef.setInput('guides', GUIDES);
    other.detectChanges();
    setup.install.mockImplementationOnce(async () => {
      run.set({
        providerId: 'openai-codex',
        runId: 'shared-test',
        startedAt: 1,
        status: 'running',
        lines: [],
      });
      return { ok: true, state: run() };
    });
    q<HTMLButtonElement>('button[aria-label^="Install "]')?.click();
    await fixture.whenStable();
    other.detectChanges();
    expect(setup.install).toHaveBeenCalledWith('openai-codex');
    for (const host of [element(), other.nativeElement as HTMLElement]) {
      expect(host.querySelector('progress')).not.toBeNull();
      expect(
        host.querySelector('button[aria-label^="Cancel installing"]'),
      ).not.toBeNull();
    }
    const firstRecheck = jest.fn();
    const secondRecheck = jest.fn();
    fixture.componentInstance.installRecheck.subscribe(firstRecheck);
    other.componentInstance.installRecheck.subscribe(secondRecheck);
    run.update((current) => current && { ...current, status: 'succeeded' });
    fixture.detectChanges();
    other.detectChanges();
    expect(firstRecheck.mock.calls).toEqual([['codex']]);
    expect(secondRecheck.mock.calls).toEqual([['codex']]);
    other.destroy();
  });

  it('does not render when no CLI is missing', () => {
    mount([]);
    expect(q('[data-testid="lanes-strip"]')).toBeNull();
    expect(element().textContent?.trim()).toBe('');
  });

  it('opens the capped install popover with the command, the note and Re-detect (U-2..U-6)', () => {
    mount();
    const redetect = jest.fn();
    fixture.componentInstance.redetect.subscribe(redetect);
    const install = q<HTMLButtonElement>(
      '[data-testid="lanes-strip-install-pi"]',
    )!;
    expect(install.getAttribute('aria-expanded')).toBe('false');
    install.click();
    fixture.detectChanges();
    expect(install.getAttribute('aria-expanded')).toBe('true');
    const content = overlay().querySelector(
      '[data-testid="cli-provider-popover-content"]',
    );
    expect(content?.querySelector('code')?.textContent).toBe(
      'npm install -g pi',
    );
    expect(content?.textContent).toContain('Install Pi, then Re-detect.');
    const popover = fixture.debugElement
      .queryAll(By.directive(NativePopoverComponent))
      .map((item) => item.componentInstance as NativePopoverComponent)
      .find((item) => item.isOpen());
    expect(popover?.capToViewport()).toBe(true);
    // One open popover at a time.
    q<HTMLButtonElement>(
      '[data-testid="lanes-strip-install-opencode"]',
    )!.click();
    fixture.detectChanges();
    expect(
      overlay().querySelectorAll(
        '[data-testid="cli-provider-popover-content"]',
      ),
    ).toHaveLength(1);
    expect(
      overlay().querySelector(
        '[data-testid="cli-provider-popover-content"] code',
      ),
    ).toBeNull();
    Array.from(overlay().querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Re-detect')
      ?.click();
    expect(redetect).toHaveBeenCalledWith('opencode');
  });

  it('disables Re-detect while busy', () => {
    mount();
    fixture.componentRef.setInput('busy', true);
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')!.click();
    fixture.detectChanges();
    const redetect = Array.from(
      overlay().querySelectorAll<HTMLButtonElement>('button'),
    ).find((button) => button.textContent?.trim() === 'Re-detect');
    expect(redetect?.disabled).toBe(true);
  });

  it('returns focus to the Install button when the popover closes without a re-detect', async () => {
    mount();
    const install = q<HTMLButtonElement>(
      '[data-testid="lanes-strip-install-pi"]',
    )!;
    install.click();
    fixture.detectChanges();
    Array.from(overlay().querySelectorAll('button'))
      .find((button) => button.getAttribute('aria-label') === 'Close')
      ?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      overlay().querySelector('[data-testid="cli-provider-popover-content"]'),
    ).toBeNull();
    expect(document.activeElement).toBe(install);
  });

  it('closeGuide closes only the open card and moves no focus (U-7)', async () => {
    mount();
    const install = q<HTMLButtonElement>(
      '[data-testid="lanes-strip-install-pi"]',
    )!;
    install.click();
    fixture.detectChanges();
    fixture.componentInstance.closeGuide('opencode');
    fixture.detectChanges();
    expect(
      overlay().querySelector('[data-testid="cli-provider-popover-content"]'),
    ).not.toBeNull();
    (document.activeElement as HTMLElement | null)?.blur();
    fixture.componentInstance.closeGuide('pi');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      overlay().querySelector('[data-testid="cli-provider-popover-content"]'),
    ).toBeNull();
    expect(document.activeElement).not.toBe(install);
  });

  it('shows read-only Details: provider, native behavior and capabilities (U-8, U-10, U-14)', () => {
    mount();
    const details = q('[data-testid="cli-provider-card-pi"] ptah-disclosure')!;
    const toggle = details.querySelector<HTMLButtonElement>('button')!;
    expect(toggle.textContent).toContain('Details');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(details.textContent).toContain('CLI default');
    expect(details.textContent).toContain('Asks before each edit');
    expect(
      details.querySelector('[data-testid="cli-capability-detail"]')
        ?.textContent,
    ).toContain('Messaging');
    expect(details.querySelector('input, select')).toBeNull();
  });

  it('shows no primary install action on the cards, before or after a failure', () => {
    mount([notInstalled('codex', 'Codex'), notInstalled('kimi', 'Kimi')]);
    expect(
      element().querySelectorAll('button[aria-label^="Install "]'),
    ).toHaveLength(2);
    expect(element().querySelector('.btn-primary')).toBeNull();
    run.set({
      providerId: 'openai-codex',
      runId: 'failed-test',
      startedAt: 1,
      status: 'failed',
      exitCode: 1,
      lines: [{ stream: 'stderr', text: 'no network' }],
    });
    fixture.detectChanges();
    expect(
      element().querySelector('button[aria-label^="Retry installing"]'),
    ).not.toBeNull();
    expect(element().querySelector('.btn-primary')).toBeNull();
    expect(element().textContent).toContain('choose Guide.');
  });

  it('heads the open guide with the lane name and Close, and shows the log only on the card', () => {
    mount([notInstalled('codex', 'Codex')]);
    run.set({
      providerId: 'openai-codex',
      runId: 'log-test',
      startedAt: 1,
      status: 'failed',
      exitCode: 1,
      lines: [{ stream: 'stderr', text: 'no network' }],
    });
    q('[data-testid="lanes-strip-install-codex"]')?.click();
    fixture.detectChanges();
    const close = overlay().querySelector<HTMLButtonElement>(
      '[aria-label="Close guide for Codex"]',
    );
    expect(close?.previousElementSibling?.textContent).toBe('Codex');
    expect(overlay().querySelector('ptah-cli-setup-guide h3')).not.toBeNull();
    expect(
      overlay().querySelector('ptah-cli-setup-guide [role="log"]'),
    ).toBeNull();
    expect(element().querySelectorAll('[role="log"]')).toHaveLength(1);
    TestBed.inject(CliInstallStateStore).markRefused('openai-codex');
    fixture.detectChanges();
    expect(
      overlay().querySelector('ptah-cli-setup-guide [role="log"]'),
    ).not.toBeNull();
    close?.click();
    fixture.detectChanges();
    expect(overlay().querySelector('ptah-cli-setup-guide')).toBeNull();
  });
});
