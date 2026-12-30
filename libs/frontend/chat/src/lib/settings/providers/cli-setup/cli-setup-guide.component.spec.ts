import { Clipboard } from '@angular/cdk/clipboard';
import { computed, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CliSetupService, VSCodeService } from '@ptah-extension/core';
import type {
  CliInstallState,
  CliSetupProviderId,
} from '@ptah-extension/shared';
import {
  CliSetupGuideComponent,
  type CliSetupGuidePhase,
} from './cli-setup-guide.component';

describe('CliSetupGuideComponent', () => {
  const installState = signal<CliInstallState | null>(null);
  const watch = signal<'idle' | 'watching' | 'signed-in' | 'timed-out'>('idle');
  const signInAvailable = signal(true);
  const service = {
    available: true,
    get signInAvailable() {
      return this.available && signInAvailable();
    },
    installState: jest.fn(() => computed(() => installState())),
    signInWatch: jest.fn(() => computed(() => watch())),
    install: jest.fn(),
    cancel: jest.fn(async () => true),
    refreshState: jest.fn(async () => undefined),
    openSignIn: jest.fn(),
    watchSignIn: jest.fn(),
    stopWatch: jest.fn(),
  };
  let fixture: ComponentFixture<CliSetupGuideComponent>;
  let element: HTMLElement;
  let rechecks: number;
  const byTestId = (id: string) =>
    element.querySelector<HTMLElement>(`[data-testid="${id}"]`);

  const signInButton = () => {
    const button = byTestId('cli-setup-sign-in');
    expect(button).toBeInstanceOf(HTMLButtonElement);
    return button as HTMLButtonElement;
  };

  const render = (
    providerId: CliSetupProviderId,
    phase: CliSetupGuidePhase,
    platform: 'win32' | 'darwin' | 'linux' | null = 'linux',
    mode: 'manual' | 'full' = 'full',
  ) => {
    fixture = TestBed.createComponent(CliSetupGuideComponent);
    element = fixture.nativeElement as HTMLElement;
    rechecks = 0;
    fixture.componentInstance.recheck.subscribe(() => rechecks++);
    fixture.componentRef.setInput('providerId', providerId);
    fixture.componentRef.setInput('phase', phase);
    fixture.componentRef.setInput('platform', platform);
    fixture.componentRef.setInput('mode', mode);
    fixture.detectChanges();
  };

  const running: CliInstallState = {
    providerId: 'claude-cli',
    runId: 'run-1',
    status: 'running',
    startedAt: 1,
    lines: Array.from({ length: 12 }, (_, index) => ({
      stream: 'stdout' as const,
      text: `line ${index + 1}`,
    })),
  };

  beforeEach(() => {
    installState.set(null);
    watch.set('idle');
    service.available = true;
    signInAvailable.set(true);
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [CliSetupGuideComponent],
      providers: [
        { provide: CliSetupService, useValue: service },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            config: signal({ platform: 'darwin' }),
          },
        },
      ],
    });
  });
  afterEach(() => TestBed.resetTestingModule());

  it('shows the account requirement, Install for me, manual commands, docs and tips', () => {
    render('claude-cli', 'missing');
    expect(byTestId('cli-setup-account')?.textContent).toContain('Claude plan');
    expect(byTestId('cli-setup-install')?.textContent?.trim()).toBe(
      'Install for me',
    );
    expect(byTestId('cli-setup-manual')?.textContent).toContain(
      'curl -fsSL https://claude.ai/install.sh | bash',
    );
    expect(element.querySelectorAll('ptah-copy-text-button')).toHaveLength(4);
    expect(byTestId('cli-setup-docs')?.getAttribute('href')).toBe(
      'https://code.claude.com/docs/en/setup',
    );
    expect(byTestId('cli-setup-troubleshooting')?.tagName).toBe('DETAILS');
    expect(service.refreshState).toHaveBeenCalledWith('claude-cli');
  });

  it('hides Install for me without a native installer or outside Electron', () => {
    render('claude-cli', 'missing', null);
    expect(byTestId('cli-setup-install')).toBeNull();
    expect(byTestId('cli-setup-manual')).not.toBeNull();
    TestBed.resetTestingModule();
    service.available = false;
    TestBed.configureTestingModule({
      imports: [CliSetupGuideComponent],
      providers: [
        { provide: CliSetupService, useValue: service },
        {
          provide: VSCodeService,
          useValue: { isAvailableRemotely: () => true, config: signal({}) },
        },
      ],
    });
    render('kimi-cli', 'missing');
    expect(byTestId('cli-setup-install')).toBeNull();
  });

  it('offers winget for Copilot on Windows and uses the host platform by default', () => {
    render('copilot-cli', 'missing', 'win32');
    expect(byTestId('cli-setup-install')).not.toBeNull();
    fixture.componentRef.setInput('platform', undefined);
    fixture.detectChanges();
    expect(byTestId('cli-setup-install')).not.toBeNull();
    expect(byTestId('cli-setup-troubleshooting')?.textContent).toContain(
      'Automation',
    );
  });

  it('installs, shows the last 8 output lines, expands, cancels and rechecks on success', async () => {
    service.install.mockResolvedValue({ ok: true, state: running });
    render('claude-cli', 'missing');
    byTestId('cli-setup-install')?.click();
    await fixture.whenStable();
    expect(service.install).toHaveBeenCalledWith('claude-cli');
    installState.set(running);
    fixture.detectChanges();
    const log = byTestId('cli-setup-log');
    expect(log?.getAttribute('aria-live')).toBe('polite');
    expect(log?.children).toHaveLength(8);
    expect(log?.textContent).toContain('line 12');
    expect(log?.textContent).not.toContain('line 4\n');
    byTestId('cli-setup-log-toggle')?.click();
    fixture.detectChanges();
    expect(byTestId('cli-setup-log')?.children).toHaveLength(12);
    byTestId('cli-setup-cancel')?.click();
    expect(service.cancel).toHaveBeenCalledWith('claude-cli');
    installState.set({ ...running, status: 'succeeded', exitCode: 0 });
    fixture.detectChanges();
    expect(byTestId('cli-setup-install-status')?.textContent).toContain(
      'Claude Code is installed.',
    );
    expect(rechecks).toBe(1);
    installState.set({ ...running, status: 'succeeded', exitCode: 1 });
    fixture.detectChanges();
    expect(rechecks).toBe(1);
  });

  it('renders installer output as text, never as markup', () => {
    installState.set({
      ...running,
      lines: [{ stream: 'stderr', text: '<img src=x onerror=alert(1)>' }],
    });
    render('claude-cli', 'missing');
    const log = byTestId('cli-setup-log');
    expect(log?.querySelector('img')).toBeNull();
    expect(log?.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('explains a refused or failed install', async () => {
    service.install.mockResolvedValue({ ok: false, reason: 'no-installer' });
    render('kimi-cli', 'missing');
    byTestId('cli-setup-install')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(byTestId('cli-setup-install-status')?.textContent).toContain(
      'cannot install Kimi Code',
    );
    service.install.mockResolvedValue({
      ok: false,
      reason: 'already-installed',
    });
    byTestId('cli-setup-install')?.click();
    await fixture.whenStable();
    expect(rechecks).toBe(1);
  });

  it('says the installer may still be running when Ptah could not stop it', () => {
    installState.set({
      ...running,
      status: 'failed',
      errorCode: 'kill-failed',
    });
    render('kimi-cli', 'missing');
    const status = byTestId('cli-setup-install-status')?.textContent ?? '';
    expect(status).toContain(
      'Ptah could not stop the installer. It may still be running.',
    );
    expect(status).toContain('Task Manager');
    expect(status).not.toContain('cancelled');
  });

  it.each([
    'antigravity-cli',
    'copilot-cli',
    'openai-codex',
    'kimi-cli',
  ] as const)(
    'hides terminal sign-in for %s when the host capability is unavailable',
    (providerId) => {
      signInAvailable.set(false);
      render(providerId, 'signed-out');
      expect(service.available).toBe(true);
      expect(byTestId('cli-setup-sign-in')).toBeNull();
      expect(service.openSignIn).not.toHaveBeenCalled();
      expect(service.watchSignIn).not.toHaveBeenCalled();
    },
  );

  it('opens a terminal, watches sign-in and rechecks when signed in', async () => {
    service.openSignIn.mockResolvedValue({ ok: true });
    const check = jest.fn(async () => true);
    render('antigravity-cli', 'signed-out');
    fixture.componentRef.setInput('signInCheck', check);
    fixture.detectChanges();
    const steps = byTestId('cli-setup-next-steps');
    expect(steps?.tagName).toBe('OL');
    expect(steps?.lastElementChild?.textContent).toContain(
      'close the terminal',
    );
    expect(byTestId('cli-setup-manual')).toBeNull();
    signInButton().click();
    await fixture.whenStable();
    expect(service.openSignIn).toHaveBeenCalledWith('antigravity-cli');
    expect(service.watchSignIn).toHaveBeenCalledWith('antigravity-cli', check);
    watch.set('signed-in');
    fixture.detectChanges();
    expect(rechecks).toBe(1);
    fixture.destroy();
    expect(service.stopWatch).not.toHaveBeenCalled();
  });

  it('reports a terminal that could not open', async () => {
    service.openSignIn.mockResolvedValue({ ok: false, reason: 'no-terminal' });
    render('copilot-cli', 'signed-out');
    signInButton().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(byTestId('cli-setup-sign-in-status')?.textContent).toContain(
      'could not find a terminal',
    );
    expect(service.watchSignIn).not.toHaveBeenCalled();
  });

  it('keeps Codex in-app sign-in primary and offers the terminal as a link', async () => {
    service.openSignIn.mockResolvedValue({ ok: true });
    render('openai-codex', 'signed-out');
    expect(byTestId('cli-setup-sign-in')?.textContent?.trim()).toBe(
      'Use a terminal instead',
    );
    expect(byTestId('cli-setup-next-steps')).toBeNull();
    signInButton().click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(byTestId('cli-setup-next-steps')).not.toBeNull();
  });

  it('stops its own watch when destroyed mid-watch', async () => {
    service.openSignIn.mockResolvedValue({ ok: true });
    render('kimi-cli', 'signed-out');
    fixture.componentRef.setInput('signInCheck', async () => false);
    fixture.detectChanges();
    signInButton().click();
    await fixture.whenStable();
    fixture.destroy();
    expect(service.stopWatch).toHaveBeenCalledWith('kimi-cli');
  });

  it('blocks a second sign-in launch while the first is pending, then allows a retry', async () => {
    let resolve!: (value: { ok: true }) => void;
    service.openSignIn.mockReturnValue(new Promise((r) => (resolve = r)));
    render('copilot-cli', 'signed-out');
    const button = () => byTestId('cli-setup-sign-in') as HTMLButtonElement;
    button().click();
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
    button().click();
    expect(service.openSignIn).toHaveBeenCalledTimes(1);
    resolve({ ok: true });
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button().disabled).toBe(false);
    service.openSignIn.mockResolvedValue({ ok: true });
    button().click();
    await fixture.whenStable();
    expect(service.openSignIn).toHaveBeenCalledTimes(2);
  });

  it('starts no watch when destroyed while the launch is pending', async () => {
    let resolve!: (value: { ok: true }) => void;
    service.openSignIn.mockReturnValue(new Promise((r) => (resolve = r)));
    render('kimi-cli', 'signed-out');
    fixture.componentRef.setInput('signInCheck', async () => false);
    fixture.detectChanges();
    signInButton().click();
    expect(service.openSignIn).toHaveBeenCalledWith('kimi-cli');
    fixture.destroy();
    resolve({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(service.watchSignIn).not.toHaveBeenCalled();
    expect(service.stopWatch).not.toHaveBeenCalled();
  });

  it('renders manual methods without assisted controls and keeps the command visible on clipboard denial', () => {
    const copy = jest
      .spyOn(TestBed.inject(Clipboard), 'copy')
      .mockReturnValue(false);
    render('claude-cli', 'missing', 'linux', 'manual');
    const buttons = Array.from(element.querySelectorAll('button'));
    expect(element.querySelector('ptah-cli-setup-action')).toBeNull();
    expect(buttons.map((button) => button.textContent.trim())).not.toContain(
      'Install',
    );
    buttons.find((button) => button.textContent.trim() === 'npm')?.click();
    fixture.detectChanges();
    const command = element.querySelector('code')?.textContent;
    expect(command).toContain('npm install');
    element
      .querySelector<HTMLButtonElement>(
        '[aria-label="Copy the Claude Code install command"]',
      )
      ?.click();
    fixture.detectChanges();
    expect(copy).toHaveBeenCalledWith(command);
    expect(element.querySelector('[role="status"]')?.textContent).toContain(
      'Could not copy',
    );
    expect(element.querySelector('code')?.textContent).toBe(command);
    const firstId = element.querySelector('h3')?.id;
    render('claude-cli', 'missing', 'linux', 'manual');
    expect(element.querySelector('h3')?.id).not.toBe(firstId);
  });

  it('shows only the account requirement when ready', () => {
    render('claude-cli', 'ready');
    expect(byTestId('cli-setup-account')).not.toBeNull();
    expect(byTestId('cli-setup-install')).toBeNull();
    expect(byTestId('cli-setup-sign-in')).toBeNull();
    expect(byTestId('cli-setup-docs')).toBeNull();
  });

  it('allows a second Cancel in full mode after an unconfirmed stop while blocking concurrent presses', async () => {
    installState.set(running);
    let resolveFirst: (ok: boolean) => void = () => undefined;
    service.cancel.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveFirst = resolve;
      }),
    );
    render('claude-cli', 'missing');
    byTestId('cli-setup-cancel')?.click();
    byTestId('cli-setup-cancel')?.click();
    expect(service.cancel).toHaveBeenCalledTimes(1);
    resolveFirst(false);
    await fixture.whenStable();
    service.cancel.mockResolvedValueOnce(true);
    byTestId('cli-setup-cancel')?.click();
    await fixture.whenStable();
    expect(service.cancel).toHaveBeenCalledTimes(2);
  });

  it('shows the installer log once when the action beside it has the log', () => {
    installState.set({ ...running, status: 'failed' });
    render('claude-cli', 'missing', 'linux', 'manual');
    const log = () => element.querySelector('[role="log"]');
    expect(log()?.textContent).toContain('line 1');
    fixture.componentRef.setInput('besideAction', true);
    fixture.detectChanges();
    expect(log()).toBeNull();
    // The action has no log for a cancelled run, so this view keeps it.
    installState.set({ ...running, status: 'cancelled' });
    fixture.detectChanges();
    expect(log()).not.toBeNull();
  });

  it('takes its heading level from the host and keeps the label', () => {
    render('claude-cli', 'missing', 'linux', 'manual');
    expect(element.querySelector('h2')).toBeNull();
    expect(element.querySelector('h3')?.textContent?.trim()).toBe(
      'Do it myself',
    );
    fixture.componentRef.setInput('headingLevel', 2);
    fixture.detectChanges();
    expect(element.querySelector('h3')).toBeNull();
    const heading = element.querySelector('h2');
    expect(heading?.textContent?.trim()).toBe('Do it myself');
    expect(
      element.querySelector(`section[aria-labelledby="${heading?.id}"]`),
    ).not.toBeNull();
  });

  it('shows the Windows CMD command only in the Windows method', () => {
    render('claude-cli', 'missing', 'linux', 'manual');
    const cmd = () =>
      element.querySelector(
        '[aria-label="Copy Windows CMD (prompt has no PS) command"]',
      );
    expect(cmd()).toBeNull();
    expect(element.textContent).not.toContain('Windows CMD');
    Array.from(element.querySelectorAll('button'))
      .find((button) => button.textContent.trim() === 'Windows')
      ?.click();
    fixture.detectChanges();
    expect(cmd()?.closest('details')?.textContent).toContain('install.cmd');
  });
});
