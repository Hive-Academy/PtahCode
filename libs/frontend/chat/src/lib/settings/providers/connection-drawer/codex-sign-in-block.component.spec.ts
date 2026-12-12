import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { CodexSignInService, ProvidersSettingsStateService } from '@ptah-extension/core';
import { CONNECTION_DISPLAY_NAMES, type CodexLoginState } from '@ptah-extension/shared';
import { CodexSignInBlockComponent } from './codex-sign-in-block.component';

const base: CodexLoginState = { attemptId: 'one', mode: 'browser', status: 'running' };

describe('CodexSignInBlockComponent', () => {
  const state = signal<CodexLoginState | null>(null);
  const pendingSwitch = signal<ReturnType<CodexSignInService['pendingSwitch']>>(null);
  const signInIssue = signal<ReturnType<CodexSignInService['signInIssue']>>(null);
  const confirmSwitch = jest.fn();
  const dismissSwitch = jest.fn(() => pendingSwitch.set(null));
  const recheckHome = jest.fn();
  const request = {
    mode: 'browser', restart: false,
    home: { homeAccount: 'apiKey', revision: 45, installed: true, busy: false, ptahActivated: true, activeAccountConfirmed: false },
    key: { status: 'saved', keyHint: '•••• 0000' },
  } as const;
  const nothingSeen = signal(false);
  const refreshFailed = signal(false);
  const checkAuthStatus = jest.fn(async () => undefined);
  const start = jest.fn(async () => undefined);
  const restart = jest.fn(async (_mode?: 'browser' | 'device') => undefined);
  const cancel = jest.fn(async () => undefined);
  let fixture: ComponentFixture<CodexSignInBlockComponent>;
  let element: HTMLElement;
  const button = (label: string) => [...element.querySelectorAll('button')].find(node => node.textContent?.trim() === label);
  const render = (next: CodexLoginState | null, connectionRole: 'chosen' | 'information' = 'chosen') => {
    state.set(next);
    fixture.componentRef.setInput('connectionRole', connectionRole);
    fixture.detectChanges();
  };

  beforeEach(() => {
    state.set(null);
    pendingSwitch.set(null);
    signInIssue.set(null);
    nothingSeen.set(false);
    refreshFailed.set(false);
    jest.clearAllMocks();
    TestBed.configureTestingModule({
      imports: [CodexSignInBlockComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: {
          route: () => ({ status: 'ready', data: { driverProviderId: 'codex-api' } }),
          memory: () => ({}), enhancement: () => ({}), cliAgents: () => ({}), orchestration: () => ({
            status: 'ready', data: { detectedClis: [{ cli: 'codex', installed: true }], disabledClis: [] },
          }),
        } },
        { provide: CodexSignInService, useValue: {
          home: () => pendingSwitch()?.home, key: () => pendingSwitch()?.key,
          pendingSwitch, signInIssue, confirmSwitch, dismissSwitch, recheckHome, state, nothingSeen, refreshFailed, checkAuthStatus, start, restart, cancel } }],
    });
    fixture = TestBed.createComponent(CodexSignInBlockComponent);
    element = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => TestBed.resetTestingModule());

  it.each(['panel', 'compact'])('requires explicit consent in %s', layout => {
    fixture.componentRef.setInput('layout', layout);
    pendingSwitch.set(request);
    render(null);
    expect(element.querySelector('[role="group"]')?.textContent).toContain('ChatGPT plan pays');
    expect(element.textContent).toContain(CONNECTION_DISPLAY_NAMES['codex-api']);
    expect(element.textContent).toContain('•••• 0000');
    expect(element.textContent).toContain('Affected now: Main agent');
    expect(element.textContent).toContain('Codex CLI');
    button('Cancel')?.click();
    fixture.detectChanges();
    expect(confirmSwitch).not.toHaveBeenCalled();
    expect(cancel).not.toHaveBeenCalled();
    expect(element.querySelector('[role="group"]')).toBeNull();
    if (layout === 'panel') expect(document.activeElement).toBe(button('Sign in with ChatGPT'));
    pendingSwitch.set({ ...request, home: { ...request.home, homeAccount: 'unknown', ptahActivated: false } });
    fixture.detectChanges();
    expect(element.textContent).toContain('replaces whatever account');
    expect(element.textContent).not.toContain('Codex CLI');
    expect(element.textContent).not.toContain('saved key');
    button('Continue to ChatGPT sign-in')?.click();
    expect(confirmSwitch).toHaveBeenCalledWith(pendingSwitch(), { expectedRevision: 45, confirmation: 'B' });
  });

  it('distinguishes unsaved and inactive accounts without exposing unmasked hints', () => {
    pendingSwitch.set({ ...request, key: { status: 'saved', keyHint: 'SENTINEL' } });
    render(null);
    expect(element.textContent).not.toContain('SENTINEL');
    const home = { ...request.home, ptahActivated: false };
    pendingSwitch.set({ ...request, home });
    fixture.detectChanges();
    expect(element.textContent).toContain('did not activate');
    pendingSwitch.set({ ...request, home, key: { status: 'missing' } });
    fixture.detectChanges();
    expect(element.textContent).toContain('did not save');
    expect(element.textContent).toContain('no saved key');
  });

  it.each(['busy', 'confirmation-required', 'unavailable'] as const)('offers a read-only retry for %s', reason => {
    signInIssue.set(reason);
    render(null);
    expect(element.querySelector('[role="alert"]')).toBeTruthy();
    button('Check again')?.click();
    expect(recheckHome).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it('renders the installed and bundled ready states', () => {
    fixture.componentRef.setInput('terminalCommand', 'codex login');
    render(null);
    expect(button('Sign in with ChatGPT')).toBeTruthy();
    expect(element.textContent).toContain('codex login');
    fixture.componentRef.setInput('terminalCommand', '"/opt/codex" login');
    fixture.componentRef.setInput('bundledNote', true);
    fixture.detectChanges();
    expect(element.textContent).toContain('bundled copy');
    button('Sign in with ChatGPT')?.click();
    expect(start).toHaveBeenCalled();
  });

  it('renders no bordered container when compact and ready', () => {
    fixture.componentRef.setInput('layout', 'compact');
    render(null);
    expect(element.querySelector('[data-testid="codex-sign-in-block"]')).toBeNull();
    expect(element.querySelector('.border')).toBeNull();
  });

  it('does not put a role attribute on the component host', () => {
    render({ ...base, status: 'failed' });
    expect(element.hasAttribute('role')).toBe(false);
    expect(element.querySelector('[data-testid="codex-sign-in-block"]')?.getAttribute('role')).toBe('alert');
  });

  it('keeps starting and empty running states neutral about the browser', () => {
    render({ ...base, status: 'starting' });
    expect(element.textContent).toContain('Ptah is starting Codex');
    expect(element.textContent).not.toContain('opened the sign-in page');
    render(base);
    expect(element.textContent).toContain('waiting for it to show');
    expect(element.textContent).not.toContain('browser opened');
  });

  it('offers recovery after 20 seconds without evidence', () => {
    nothingSeen.set(true);
    render(base);
    expect(element.textContent).toContain('cannot tell whether a browser opened');
    button('Try again')?.click();
    button('Use a device code')?.click();
    expect(restart).toHaveBeenCalledWith();
    expect(restart).toHaveBeenCalledWith('device');
  });

  it('renders a validated link, device code, and browser result only with evidence', () => {
    render({ ...base, status: 'awaiting-user', verificationUrl: 'https://example.com/sign-in', userCode: 'K7QF-3M9PX', browserOpened: true });
    expect(element.textContent).toContain('opened the sign-in page');
    expect(element.querySelector('code')?.getAttribute('aria-label')).toContain('dash');
    expect(element.querySelector('a')?.getAttribute('href')).toBe('https://example.com/sign-in');
    render({ ...base, status: 'awaiting-user', verificationUrl: 'https://example.com', browserOpened: false });
    expect(element.textContent).toContain('could not open your browser');
    render({ ...base, status: 'awaiting-user', verificationUrl: 'http://example.com' });
    expect(element.querySelector('a')).toBeNull();
    expect(element.querySelector('code')).toBeNull();
  });

  it.each(['chosen', 'information'] as const)('maps completion and failure states for %s', role => {
    render({ ...base, status: 'succeeded' }, role);
    expect(element.textContent).toContain('checking your sign-in');
    render({ ...base, status: 'failed', errorCode: 'exited', exitCode: 1 }, role);
    expect(element.textContent).toContain('exit code 1');
    expect(element.querySelector('[data-testid="codex-sign-in-block"]')?.getAttribute('role')).toBe(role === 'chosen' ? 'alert' : 'status');
    render({ ...base, status: 'failed', errorCode: 'timeout' }, role);
    expect(element.textContent).toContain('stopped waiting after 10 minutes');
    render({ ...base, status: 'cancelled' }, role);
    expect(element.textContent).toContain('Nothing was changed');
    expect(element.querySelector('[data-testid="codex-sign-in-block"]')?.getAttribute('role')).toBe('status');
  });

  it('shows a confirmation failure with a retry action', () => {
    refreshFailed.set(true);
    render({ ...base, status: 'succeeded' });
    expect(element.textContent).toContain('Signed in, but Ptah could not confirm it.');
    expect(element.querySelector('[data-testid="codex-sign-in-block"]')?.getAttribute('role')).toBe('alert');
    button('Check again')?.click();
    expect(checkAuthStatus).toHaveBeenCalledTimes(1);
  });
});
