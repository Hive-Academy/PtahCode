import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CliSetupService, VSCodeService } from '@ptah-extension/core';
import type { CliInstallState } from '@ptah-extension/shared';
import { CliSetupActionComponent } from './cli-setup-action.component';

describe('CliSetupActionComponent', () => {
  const state = signal<CliInstallState | null>(null);
  const running: CliInstallState = {
    providerId: 'claude-cli',
    runId: 'first',
    status: 'running',
    startedAt: 1,
    lines: [],
  };
  const available = signal(true);
  const signInAvailable = signal(true);
  const service = {
    get signInAvailable() {
      return available() && signInAvailable();
    },
    get available() {
      return available();
    },
    installState: () => state,
    signInWatch: () => signal('idle'),
    refreshState: jest.fn(),
    install: jest.fn(async () => ({ ok: true })),
    cancel: jest.fn(async () => true),
  };
  const render = () => {
    const fixture = TestBed.createComponent(CliSetupActionComponent);
    fixture.componentRef.setInput('providerId', 'claude-cli');
    fixture.componentRef.setInput('phase', 'missing');
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    const button = (label: string) =>
      Array.from(root.querySelectorAll('button')).find(
        (el) => el.textContent.trim() === label,
      );
    return { fixture, root, button };
  };
  beforeEach(() => {
    state.set(null);
    available.set(true);
    signInAvailable.set(true);
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [CliSetupActionComponent],
      providers: [
        { provide: CliSetupService, useValue: service },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            isElectron: true,
            config: signal({ platform: 'linux' }),
          },
        },
      ],
    });
  });

  it('hides terminal sign-in independently of installation', () => {
    signInAvailable.set(false);
    const { fixture, root, button } = render();
    expect(button('Install')).toBeDefined();
    fixture.componentRef.setInput('phase', 'signed-out');
    fixture.detectChanges();
    expect(root.querySelector('[data-testid="cli-setup-sign-in"]')).toBeNull();
  });
  it('offers one Install, shows progress and details, then Retry and a live result', async () => {
    const { fixture, root, button } = render();
    expect(root.querySelectorAll('button')).toHaveLength(1);
    button('Install')?.click();
    await fixture.whenStable();
    expect(service.install).toHaveBeenCalledWith('claude-cli');
    state.set({ ...running, lines: [{ stream: 'stdout', text: 'Starting' }] });
    fixture.detectChanges();
    expect(button('Install')).toBeUndefined();
    expect(root.querySelector('progress')?.hasAttribute('value')).toBe(false);
    button('Show details')?.click();
    fixture.detectChanges();
    expect(root.querySelector('[role="log"]')?.textContent).toContain(
      'Starting',
    );
    state.set({ ...running, status: 'failed', errorCode: 'exit-nonzero' });
    fixture.detectChanges();
    button('Retry')?.click();
    await fixture.whenStable();
    expect(service.install).toHaveBeenCalledTimes(2);
    state.set({ ...running, status: 'succeeded' });
    fixture.detectChanges();
    expect(root.querySelector('[aria-live="polite"]')?.textContent).toContain(
      'Claude Code is installed.',
    );
  });

  it('guards Cancel against a replaced run and scopes details IDs per host', async () => {
    state.set(running);
    const first = render();
    const second = render();
    expect(
      first.button('Show details')?.getAttribute('aria-controls'),
    ).not.toBe(second.button('Show details')?.getAttribute('aria-controls'));
    state.set({ ...running, runId: 'replacement' });
    first.button('Cancel')?.click();
    expect(service.cancel).not.toHaveBeenCalled();
    second.fixture.detectChanges();
    service.cancel.mockResolvedValueOnce(false);
    second.button('Cancel')?.click();
    await second.fixture.whenStable();
    second.fixture.detectChanges();
    expect(service.cancel).toHaveBeenCalledWith('claude-cli');
    expect(second.button('Retry')).toBeUndefined();
    expect(second.button('Check again')).toBeDefined();
  });

  it('shares an unconfirmed stop with other views and a later view of the run', async () => {
    state.set({ ...running, runId: 'lost-reply' });
    const first = render();
    const second = render();
    let reply: (confirmed: boolean) => void = () => undefined;
    service.cancel.mockReturnValueOnce(
      new Promise<boolean>((resolve) => (reply = resolve)),
    );
    first.button('Cancel')?.click();
    second.fixture.detectChanges();
    expect(second.root.textContent).toContain('Stopping');
    expect(second.button('Cancel')).toBeUndefined();
    reply(false);
    await first.fixture.whenStable();
    first.fixture.destroy();
    second.fixture.detectChanges();
    const returned = render();
    for (const view of [second, returned]) {
      expect(view.button('Check again')).toBeDefined();
      expect(view.button('Cancel')).toBeUndefined();
      expect(view.root.textContent).toContain(
        'Ptah could not stop the installer.',
      );
    }
    state.set({ ...running, runId: 'next-run' });
    returned.fixture.detectChanges();
    expect(returned.button('Cancel')).toBeDefined();
    expect(service.cancel).toHaveBeenCalledTimes(1);
  });

  it('waits for a cancelled snapshot before rechecking and restoring Install', async () => {
    const run = { ...running, runId: 'cancelled-run' };
    state.set(run);
    const { fixture, root, button } = render();
    const recheck = jest.fn();
    fixture.componentInstance.recheck.subscribe(recheck);
    button('Cancel')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Stopping',
    );
    expect(button('Install')).toBeUndefined();
    expect(recheck).not.toHaveBeenCalled();
    state.set({ ...run, status: 'cancelled' });
    fixture.detectChanges();
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(button('Install')).toBeDefined();
  });

  it('hands Codex sign-in to the host', () => {
    const { fixture, button } = render();
    const signIn = jest.fn();
    fixture.componentInstance.inAppSignIn.subscribe(signIn);
    fixture.componentRef.setInput('providerId', 'openai-codex');
    fixture.componentRef.setInput('phase', 'signed-out');
    fixture.detectChanges();
    button('Sign in')?.click();
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  it('hides assisted controls when the service loses local capability even on Electron', () => {
    const { fixture, root } = render();
    available.set(false);
    fixture.detectChanges();
    expect(root.querySelector('button')).toBeNull();
    expect(root.textContent.trim()).toBe('');
  });

  it('keeps Codex in-app Sign in available when CliSetupService capability probe failed and refreshes state on signed-out init', () => {
    available.set(false);
    const { fixture, button } = render();
    const signIn = jest.fn();
    fixture.componentInstance.inAppSignIn.subscribe(signIn);
    fixture.componentRef.setInput('providerId', 'openai-codex');
    fixture.componentRef.setInput('phase', 'signed-out');
    fixture.detectChanges();
    expect(button('Sign in')).toBeDefined();
    button('Sign in')?.click();
    expect(signIn).toHaveBeenCalledTimes(1);

    const signedOutFixture = TestBed.createComponent(CliSetupActionComponent);
    signedOutFixture.componentRef.setInput('providerId', 'kimi-cli');
    signedOutFixture.componentRef.setInput('phase', 'signed-out');
    signedOutFixture.detectChanges();
    expect(service.refreshState).toHaveBeenCalledWith('kimi-cli');
  });

  it('shows Check again for a succeeded run while phase is still missing', () => {
    state.set({ ...running, runId: 'done-run', status: 'succeeded' });
    const { button } = render();
    expect(button('Check again')).toBeDefined();
  });

  it('refreshes state before emitting recheck on Check again, blocks Retry while running, and offers Retry after a completed kill-failed check', async () => {
    const run = { ...running, runId: 'kill-fail-run' };
    state.set(run);
    service.cancel.mockResolvedValueOnce(false);
    const { fixture, button } = render();
    const order: string[] = [];
    service.refreshState.mockImplementationOnce(async () => {
      order.push('refreshState');
    });
    const autoRecheck = jest.fn();
    fixture.componentInstance.recheck.subscribe(autoRecheck);
    fixture.componentInstance.manualRecheck.subscribe(() =>
      order.push('recheck'),
    );
    button('Cancel')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Check again')).toBeDefined();
    expect(button('Retry')).toBeUndefined();

    // While run snapshot is still running and stop is unconfirmed, Check again never offers Retry.
    button('Check again')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(order).toEqual(['refreshState', 'recheck']);
    expect(autoRecheck).not.toHaveBeenCalled();
    expect(button('Retry')).toBeUndefined();
    expect(button('Check again')).toBeDefined();

    // Once host reports finished kill-failed and a completed check still finds the tool missing, offer Retry.
    service.refreshState.mockImplementationOnce(async () => {
      state.set({ ...run, status: 'failed', errorCode: 'kill-failed' });
    });
    button('Check again')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(button('Retry')).toBeDefined();
  });

  it('restores focus to Install after keyboard Cancel unless focus moved to another control', async () => {
    const run = { ...running, runId: 'kbd-cancel' };
    state.set(run);
    const { fixture, root, button } = render();
    document.body.appendChild(root);
    let resolveCancel: (ok: boolean) => void = () => undefined;
    service.cancel.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveCancel = resolve;
      }),
    );
    const cancelBtn = button('Cancel');
    cancelBtn?.focus();
    cancelBtn?.click();
    fixture.detectChanges();
    expect(button('Cancel')).toBeUndefined();

    resolveCancel(true);
    await fixture.whenStable();
    state.set({ ...run, status: 'cancelled' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(button('Install'));

    // Never steal focus from another control if the user moved away while Stopping.
    const other = document.createElement('button');
    document.body.appendChild(other);
    const run2 = { ...running, runId: 'kbd-cancel-2' };
    state.set(run2);
    fixture.detectChanges();
    let resolveCancel2: (ok: boolean) => void = () => undefined;
    service.cancel.mockReturnValueOnce(
      new Promise<boolean>((resolve) => {
        resolveCancel2 = resolve;
      }),
    );
    const cancelBtn2 = button('Cancel');
    cancelBtn2?.focus();
    cancelBtn2?.click();
    fixture.detectChanges();
    other.focus();
    resolveCancel2(true);
    await fixture.whenStable();
    state.set({ ...run2, status: 'cancelled' });
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(other);
    other.remove();
    root.remove();
  });

  it('lets a live run snapshot override a timed-out start reply', async () => {
    const { fixture, root, button } = render();
    service.install.mockImplementationOnce(async () => {
      state.set({ ...running, runId: 'late-run', status: 'cancelled' });
      return { ok: false, reason: 'unavailable' };
    });
    button('Install')?.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(root.querySelector('[role="status"]')?.textContent).toContain(
      'Install cancelled.',
    );
    expect(root.textContent).not.toContain('not available right now');
    expect(button('Install')).toBeDefined();
  });

  it('leaves the status line empty without a status, so it takes no row', () => {
    const { fixture, root } = render();
    const status = root.querySelector('p[role="status"]');
    expect(status?.childNodes).toHaveLength(0);
    // `display: none` would remove the live region until its first text.
    expect(status?.classList).toContain('empty:sr-only');
    expect(status?.classList).not.toContain('empty:hidden');
    state.set(running);
    fixture.detectChanges();
    expect(status?.textContent).toBe(
      'Installing. This can take a few minutes.',
    );
  });

  it('names the control that opens the manual commands after a failure', () => {
    state.set({ ...running, status: 'failed', exitCode: 1 });
    const { fixture, root } = render();
    const status = () => root.querySelector('[role="status"]')?.textContent;
    expect(status()).toContain('Try again, or choose Do it myself.');
    fixture.componentRef.setInput('manualLabel', 'Guide');
    fixture.detectChanges();
    expect(status()).toContain('Try again, or choose Guide.');
    fixture.componentRef.setInput('legacy', true);
    fixture.detectChanges();
    expect(status()).toContain('Try again, or use a command below.');
  });

  it('aligns Sign in with its row and to the start only in the full guide', () => {
    const { fixture, root } = render();
    fixture.componentRef.setInput('phase', 'signed-out');
    fixture.detectChanges();
    const signIn = () =>
      root.querySelector('[data-testid="cli-setup-sign-in"]')?.classList;
    expect(signIn()?.contains('self-start')).toBe(false);
    fixture.componentRef.setInput('legacy', true);
    fixture.detectChanges();
    expect(signIn()?.contains('self-start')).toBe(true);
  });
});
