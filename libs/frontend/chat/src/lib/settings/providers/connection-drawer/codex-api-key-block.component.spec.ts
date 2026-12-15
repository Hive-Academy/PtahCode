import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { AuthStateService, ClaudeRpcService, ProvidersSettingsStateService, RpcResult, VSCodeService } from '@ptah-extension/core';
import type { CodexCommandResult, CodexHomeSnapshot, NativeApiKeyStatus } from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { CodexApiKeyBlockComponent } from './codex-api-key-block.component';

const sentinel = 'DRAFT_SENTINEL';
const home: CodexHomeSnapshot = {
  homeAccount: 'chatgpt', installed: true, revision: 7, busy: false, ptahActivated: false, activeAccountConfirmed: false,
};
const saved = { status: 'saved', keyHint: '•••• abcd' } as const;

describe('CodexApiKeyBlockComponent', () => {
  let fixture: ComponentFixture<CodexApiKeyBlockComponent>;
  let element: HTMLElement;
  let feedback: SettingsSaveFeedbackService;
  const codexHome = signal<CodexHomeSnapshot | undefined>(undefined);
  const codexKey = signal<NativeApiKeyStatus | undefined>(undefined);
  const codexCommandOutcome = signal<{ result: CodexCommandResult } | null>(null);
  const recordCodexCommandOutcome = jest.fn((result: CodexCommandResult) => codexCommandOutcome.set({ result }));
  const refreshAuthStatus = jest.fn();
  const refreshConnections = jest.fn();
  const call = jest.fn();
  const log = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    for (const method of ['error', 'warn', 'log', 'info', 'debug'] as const) jest.spyOn(console, method).mockImplementation(log);
    codexHome.set(home);
    codexKey.set({ status: 'missing' });
    codexCommandOutcome.set(null);
    refreshAuthStatus.mockResolvedValue(true);
    call.mockReset();
  });

  afterEach(() => {
    const outputs = [element?.textContent, feedback?.toast(), log.mock.calls, recordCodexCommandOutcome.mock.calls,
      refreshConnections.mock.calls, refreshAuthStatus.mock.calls,
      call.mock.calls.filter(([method]) => method !== 'auth:setApiKey')];
    jest.restoreAllMocks();
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
    expect(JSON.stringify(outputs)).not.toContain(sentinel);
  });

  function reply(changes: Partial<CodexCommandResult>): void {
    call.mockImplementationOnce(async () => {
      const data = { success: true, codexHome: home, storage: 'unchanged', activation: 'unchanged',
        logout: 'unchanged', ...changes, error: sentinel };
      refreshAuthStatus.mockImplementationOnce(async () => {
        codexHome.set(data.codexHome);
        if (data.storage === 'saved') codexKey.set(saved);
        if (data.storage === 'deleted') codexKey.set({ status: 'missing' });
        return true;
      });
      return new RpcResult(true, data);
    });
  }

  async function settle(): Promise<void> {
    // The shared toast has an eight-second timer.
    for (let i = 0; i < 15; i++) await Promise.resolve();
    fixture.detectChanges();
  }

  async function render(): Promise<void> {
    const ready = (data: unknown) => signal({ status: 'ready', data });
    TestBed.configureTestingModule({
      imports: [CodexApiKeyBlockComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: AuthStateService, useValue: { codexHome, codexKey, refreshAuthStatus, recordCodexCommandOutcome, codexCommandOutcome } },
        { provide: ProvidersSettingsStateService, useValue: {
          commit: signal({ status: 'idle' }), refreshConnections,
          route: ready({ driverProviderId: 'openai-codex' }), memory: ready({ curatorProvider: 'codex-api' }),
          enhancement: ready({ provider: 'anthropic' }), cliAgents: ready([]), orchestration: ready({ detectedClis: [], disabledClis: [] }),
        } },
        { provide: VSCodeService, useValue: { isElectron: true, config: signal({}) } },
        SettingsSaveFeedbackService,
      ],
    });
    fixture = TestBed.createComponent(CodexApiKeyBlockComponent);
    element = fixture.nativeElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await settle();
  }

  const field = () => element.querySelector('input') as HTMLInputElement;
  const button = (label: string) => Array.from(element.querySelectorAll('button')).find(b => b.textContent?.trim() === label);
  const click = (label: string) => {
    const target = button(label);
    if (!target) throw new Error('Missing button ' + label);
    target.click();
    fixture.detectChanges();
  };
  function typeKey(): void {
    field().value = ' ' + sentinel + ' ';
    field().dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('offers the active-home choices without a current-account billing claim before consent', async () => {
    codexHome.set({ ...home, homeAccount: 'apiKey' });
    await render();
    const status = element.querySelector('[data-testid="codex-api-key-status"]');
    expect(status?.textContent).toContain('An API key is active in this Codex home and is not saved in Ptah. Ptah has no copy of that key and cannot see which key it is.');
    expect(status?.textContent).not.toMatch(/No key saved|uses the API account already active|OpenAI bills .* runs to that account/);
    expect(status?.querySelector('[data-testid="codex-api-key-billing"]')).toBeNull();
    expect(element.querySelector('[data-testid="codex-api-key-warning"]')?.textContent).toContain("OpenAI bills every request to the new key's API account.");
    expect(field()).not.toBeNull();
    expect(button('Use active account')).toBeDefined();
    expect(button('Cancel')).toBeUndefined();

    const stops = () => Array.from(element.querySelectorAll('input:not([disabled]), button:not([disabled])'))
      .map(control => control.getAttribute('aria-label') || control.textContent?.trim() || control.id);
    expect(button('Save key')?.disabled).toBe(true);
    expect(stops()).toEqual(['codex-api-key-input', 'Show API key', 'Use active account']);
    typeKey();
    expect(button('Save key')?.disabled).toBe(false);
    expect(stops()).toEqual(['codex-api-key-input', 'Show API key', 'Save key', 'Cancel', 'Use active account']);
  });

  it('states current-account billing after the active account is confirmed', async () => {
    codexHome.set({ ...home, homeAccount: 'apiKey', activeAccountConfirmed: true });
    await render();
    const status = element.querySelector('[data-testid="codex-api-key-status"]');
    expect(status?.textContent).toContain('uses the API account already active in Codex');
    expect(status?.textContent).toMatch(/OpenAI bills .* runs to that account/);
    expect(button('Save a key in Ptah')).toBeDefined();
    expect(button('Stop using the active account')).toBeDefined();
    expect(button('Use active account')).toBeUndefined();
  });

  it('shows a read failure instead of active-home copy before consent', async () => {
    codexHome.set({ ...home, homeAccount: 'apiKey' });
    refreshAuthStatus.mockResolvedValue(false);
    await render();
    expect(element.textContent).toContain('Could not read the saved OpenAI API key.');
    expect(element.textContent).not.toMatch(/is active in this Codex home|No key saved|Add key/);
    expect(button('Retry')).toBeDefined();
    expect(button('Use active account')).toBeUndefined();
  });

  it('renders the known slot while refreshing and keeps the editor mounted', async () => {
    let finish!: (ok: boolean) => void;
    refreshAuthStatus.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
    await render();
    expect(refreshAuthStatus).toHaveBeenCalledTimes(1);
    expect(element.textContent).toContain('No key saved. Codex (API) needs a key to run.');
    expect(element.textContent).not.toContain('Checking for a saved key');
    const input = field();
    typeKey();
    click('Save key');
    expect(call).not.toHaveBeenCalled();
    finish(true);
    await settle();
    expect(field()).toBe(input);
    expect(field().value.trim()).toBe(sentinel);
  });

  it('hides Cancel on a pristine first-time form, then shows it once a draft or reveal exists', async () => {
    await render();
    expect(button('Cancel')).toBeUndefined();
    typeKey();
    expect(button('Cancel')).toBeTruthy();
    click('Cancel');
    expect(call).not.toHaveBeenCalled();
    expect(field().value).toBe('');
    expect(field().type).toBe('password');
    expect(button('Cancel')).toBeUndefined();
    element.querySelector<HTMLButtonElement>('[data-testid=codex-api-key-visibility]')?.click();
    fixture.detectChanges();
    expect(button('Cancel')).toBeTruthy();
  });

  it('shows a saved hint immediately and follows refreshed slot changes', async () => {
    codexKey.set(saved);
    refreshAuthStatus.mockReturnValueOnce(new Promise(() => undefined));
    await render();
    expect(element.textContent).toContain(saved.keyHint);
    codexKey.set({ status: 'missing' });
    fixture.detectChanges();
    expect(element.textContent).toContain('No key saved');
  });

  it('keeps the editor closed during an initial check without a slot', async () => {
    codexKey.set(undefined);
    refreshAuthStatus.mockReturnValueOnce(new Promise(() => undefined));
    await render();
    expect(element.textContent).toContain('Checking for a saved key');
    expect(field()).toBeNull();
    expect(button('Save key')).toBeUndefined();
  });

  it('positions the eye inside the field wrapper and toggles masking', async () => {
    await render();
    const toggle = element.querySelector<HTMLButtonElement>('[data-testid="codex-api-key-visibility"]');
    if (!toggle) throw new Error('Missing visibility button');
    expect(toggle.parentElement?.matches('span.absolute.right-1.top-1')).toBe(true);
    expect(toggle.parentElement?.parentElement).toBe(field().closest('ptah-field')?.parentElement);
    expect(field().type).toBe('password');
    toggle.click();
    fixture.detectChanges();
    expect(field().type).toBe('text');
    expect(toggle.getAttribute('aria-label')).toBe('Hide API key');
    toggle.click();
    fixture.detectChanges();
    expect(field().type).toBe('password');
  });

  it('fails closed on missing snapshots and retries a failed read', async () => {
    refreshAuthStatus.mockResolvedValueOnce(false);
    await render();
    expect(element.querySelector('[role=alert]')).toBeTruthy();
    codexHome.set(undefined);
    click('Retry');
    await settle();
    expect(field()).toBeNull();
    codexHome.set(home);
    click('Check again');
    await settle();
    expect(field()).toBeTruthy();
    expect(call).not.toHaveBeenCalled();
  });

  it('allows retry, replace and removal of an unreadable key without claiming it is saved', async () => {
    codexKey.set({ status: 'unreadable' });
    await render();
    expect(element.querySelector('[role=alert]')?.textContent).toContain('Could not read');
    expect(element.textContent).not.toContain(saved.keyHint);
    expect(button('Retry')).toBeTruthy();
    expect(button('Replace key')).toBeTruthy();
    expect(button('Activate key')).toBeUndefined();
    expect(element.textContent).not.toMatch(/No key (saved|stored)|Not set|Add (API )?key/);
    click('Remove key');
    click('Cancel');
    expect(document.activeElement).toBe(button('Remove key'));
    expect(call).not.toHaveBeenCalled();
  });

  it('reveals the draft, cancels A back to the hidden field, then clears the abandoned edit', async () => {
    codexKey.set(saved);
    await render();
    expect(element.textContent).toContain(saved.keyHint);
    click('Replace key');
    typeKey();
    element.querySelector<HTMLButtonElement>('[data-testid=codex-api-key-visibility]')?.click();
    fixture.detectChanges();
    expect(field().type).toBe('text');
    expect(element.textContent).toContain('stops using your ChatGPT plan');
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    fixture.detectChanges();
    expect(element.querySelector('[role=group]')?.textContent).toContain('Affected now: Main agent.');
    expect(button('Save key')).toBeUndefined();
    click('Cancel');
    expect(field().type).toBe('password');
    expect(field().value.trim()).toBe(sentinel);
    expect(document.activeElement).toBe(field());
    click('Cancel');
    expect(document.activeElement).toBe(button('Replace key'));
    click('Replace key');
    expect(field().value).toBe('');
    expect(call).not.toHaveBeenCalled();
  });

  it.each([
    { action: 'Activate key', savedKey: true, homeAccount: 'chatgpt' },
    { action: 'Use active account', savedKey: false, homeAccount: 'apiKey' },
  ] satisfies Array<{ action: string; savedKey: boolean; homeAccount: CodexHomeSnapshot['homeAccount'] }>)(
    'moves focus into $action confirmation and back to its trigger on Cancel',
    async ({ action, savedKey, homeAccount }) => {
      codexHome.set({ ...home, homeAccount });
      if (savedKey) codexKey.set(saved);
      await render();
      click(action);
      expect(document.activeElement).toBe(element.querySelector('[role="group"]'));
      click('Cancel');
      expect(document.activeElement).toBe(button(action));
      expect(call).not.toHaveBeenCalled();
    },
  );

  it('guards blank Enter and duplicate confirmation while announcing progress and success', async () => {
    const enter = () => field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await render();
    field().value = '   ';
    field().dispatchEvent(new Event('input'));
    fixture.detectChanges();
    enter();
    expect(button('Save key')?.disabled).toBe(true);
    expect(element.querySelector('[role="group"]')).toBeNull();
    expect(call).not.toHaveBeenCalled();
    typeKey();
    enter();
    enter();
    fixture.detectChanges();
    expect(call).not.toHaveBeenCalled();
    let finishWrite: (result: RpcResult<CodexCommandResult>) => void = () => undefined;
    call.mockImplementationOnce(() => new Promise<RpcResult<CodexCommandResult>>(resolve => { finishWrite = resolve; }));
    click('Activate key');
    expect(element.querySelector('[role="status"][aria-live="polite"]')?.textContent).toContain('Switching this Codex home to the API key');
    click('Activate key');
    expect(call).toHaveBeenCalledTimes(1);
    const activatedHome: CodexHomeSnapshot = { ...home, homeAccount: 'apiKey', ptahActivated: true };
    refreshAuthStatus.mockImplementationOnce(async () => {
      codexHome.set(activatedHome);
      codexKey.set(saved);
      return true;
    });
    finishWrite(new RpcResult(true, {
      success: true, storage: 'saved', activation: 'activated', logout: 'unchanged', codexHome: activatedHome,
    }));
    await settle();
    expect(element.querySelector('[role="status"]')?.textContent).toContain('Codex now uses the API key.');
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(field()).toBeNull();
  });

  it.each(['chatgpt', 'unknown', 'homeMissing'] as const)('stores only on %s without dispatching activation', async homeAccount => {
    codexHome.set({ ...home, homeAccount });
    await render();
    reply({ storage: 'saved', codexHome: { ...home, homeAccount } });
    typeKey();
    if (homeAccount === 'unknown') expect(button('Save without activating')).toBeUndefined();
    if (homeAccount === 'homeMissing') {
      expect(element.textContent).not.toContain('You confirm before anything changes.');
      expect(button('Activate key')).toBeUndefined();
      expect(button('Use active account')).toBeUndefined();
    }
    click(homeAccount === 'chatgpt' ? 'Save without activating' : 'Save key');
    if (homeAccount === 'homeMissing') expect(button('Activate key')).toBeUndefined();
    await settle();
    expect(call.mock.calls).toEqual([['auth:setApiKey', { provider: 'codex', apiKey: sentinel, intent: 'store-only', expectedRevision: 7 }]]);
    expect(element.textContent).toContain('Not active');
    expect(element.textContent).toContain("OpenAI bills this key's usage.");
    expect(recordCodexCommandOutcome.mock.invocationCallOrder[0]).toBeLessThan(refreshAuthStatus.mock.invocationCallOrder[1]);
    expect(refreshConnections).toHaveBeenCalledTimes(1);
  });

  it('reselects stale A as F before one confirmed save with the new revision', async () => {
    await render();
    typeKey();
    click('Save key');
    codexHome.set({ ...home, revision: 8, homeAccount: 'apiKey' });
    click('Activate key');
    await settle();
    expect(call).not.toHaveBeenCalled();
    expect(element.textContent).toContain('Affected now: Memory curator.');
    reply({ storage: 'saved', activation: 'activated', codexHome: { ...home, homeAccount: 'apiKey', ptahActivated: true } });
    click('Use this key');
    expect(element.textContent).toContain('Switching this Codex home');
    click('Use this key');
    await settle();
    expect(call.mock.calls).toEqual([['auth:setApiKey', { provider: 'codex', apiKey: sentinel,
      intent: 'store-and-activate', expectedRevision: 8, confirmation: 'F' }]]);
    expect(element.textContent).toContain('· Active');
  });

  it.each(['refused', 'thrown'])('keeps and refocuses the entry when storage is %s', async mode => {
    await render();
    if (mode === 'refused') reply({ success: false, storage: 'failed', reason: 'storage-failed' });
    else call.mockRejectedValueOnce(new Error(sentinel));
    typeKey();
    click('Save key');
    click('Activate key');
    await settle();
    expect(element.querySelector('[role=alert]')?.textContent).toContain('Nothing was saved');
    expect(field().value.trim()).toBe(sentinel);
    expect(document.activeElement).toBe(field());
    expect(recordCodexCommandOutcome).toHaveBeenCalledTimes(mode === 'refused' ? 1 : 0);
  });

  it('clears a stored draft after failed activation and retries from a fresh signed-out home', async () => {
    await render();
    reply({ storage: 'saved', activation: 'failed' });
    typeKey();
    click('Save key');
    click('Activate key');
    await settle();
    expect(element.querySelector('[role=alert]')?.textContent).toContain('Retry, replace or remove');
    expect(button('Remove key')).toBeTruthy();
    click('Replace key');
    expect(field().value).toBe('');
    click('Cancel');
    refreshAuthStatus.mockImplementationOnce(async () => {
      codexHome.set({ ...home, homeAccount: 'signedOut', revision: 9 });
      return true;
    });
    click('Retry');
    await settle();
    expect(element.textContent).toContain('Sign this Codex home in');
    reply({ activation: 'activated', codexHome: { ...home, homeAccount: 'apiKey', ptahActivated: true } });
    click('Activate key');
    await settle();
    expect(call.mock.calls[1]).toEqual(['auth:activateSavedCodexKey', { expectedRevision: 9, confirmation: 'H' }]);
    expect(document.activeElement).toBe(element.querySelector('[data-testid=codex-api-key-status]'));
  });

  it('confirms E and stops C17 without saving, displaying or importing a key', async () => {
    const external = { ...home, homeAccount: 'apiKey' } as const;
    codexHome.set(external);
    await render();
    const status = element.querySelector('[data-testid=codex-api-key-status]');
    expect(status?.textContent).toContain('An API key is active in this Codex home and is not saved in Ptah. Ptah has no copy of that key and cannot see which key it is.');
    expect(status?.textContent).not.toMatch(/No key saved|needs a key|uses the API account|OpenAI bills/);
    click('Use active account');
    expect(call).not.toHaveBeenCalled();
    reply({ codexHome: { ...external, activeAccountConfirmed: true, revision: 8 } });
    click('Use active account');
    await settle();
    expect(status?.textContent).toContain('Codex (API) uses the API account already active in Codex. Ptah has no copy of that key and cannot see which key it is. OpenAI bills Codex (API) runs to that account.');
    expect(element.textContent).not.toContain(saved.keyHint);
    expect(field()).toBeNull();
    expect(button('Save a key in Ptah')).toBeTruthy();
    reply({ codexHome: external });
    click('Stop using the active account');
    await settle();
    expect(call.mock.calls).toEqual([
      ['auth:setCodexActiveAccountConsent', { expectedRevision: 7, use: true, confirmation: 'E' }],
      ['auth:setCodexActiveAccountConsent', { expectedRevision: 8, use: false }],
    ]);
    expect(recordCodexCommandOutcome).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['apiKey', true, 'C'], ['signedOut', false, 'D'], ['apiKey', false, 'I'], ['unknown', false, 'I'],
  ] as const)('confirms removal on %s (activated %s) with %s', async (homeAccount, ptahActivated, confirmation) => {
    codexKey.set(saved);
    codexHome.set({ ...home, homeAccount, ptahActivated });
    await render();
    click('Remove key');
    expect(call).not.toHaveBeenCalled();
    reply({ storage: 'deleted' });
    click('Remove key');
    await settle();
    expect(call.mock.calls).toEqual([['auth:deleteStoredKey', { providerId: 'codex', expectedRevision: 7, confirmation }]]);
    expect(document.activeElement).toBe(field());
    expect(recordCodexCommandOutcome).toHaveBeenCalledTimes(1);
  });
});
