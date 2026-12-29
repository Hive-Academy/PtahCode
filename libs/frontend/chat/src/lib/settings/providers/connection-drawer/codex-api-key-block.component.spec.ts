import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
} from '@ptah-extension/core';
import type { CodexHomeSnapshot } from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { CodexApiKeyBlockComponent } from './codex-api-key-block.component';

const sentinel = 'DRAFT_SENTINEL';
const home: CodexHomeSnapshot = {
  homeAccount: 'chatgpt',
  installed: true,
  revision: 7,
  busy: false,
  ptahActivated: false,
  activeAccountConfirmed: false,
};
describe('CodexApiKeyBlockComponent', () => {
  let fixture: ComponentFixture<CodexApiKeyBlockComponent>;
  let element: HTMLElement;
  let feedback: SettingsSaveFeedbackService;
  const connections = signal({
    status: 'ready',
    data: [] as {
      id: string;
      hasKey: boolean;
      keyRevision?: number;
      keyUnreadable: boolean;
      codexHome: CodexHomeSnapshot;
      nativeUnavailable?: boolean;
    }[],
  });
  const refresh = jest.fn();
  const redetectClis = jest.fn();
  function setKey(
    hasKey: boolean,
    keyRevision: number | undefined,
    homeAccount: CodexHomeSnapshot['homeAccount'] = 'chatgpt',
    keyUnreadable = false,
  ) {
    connections.set({
      status: 'ready',
      data: [
        {
          id: 'codex-api',
          hasKey,
          keyRevision,
          keyUnreadable,
          codexHome: { ...home, homeAccount },
        },
      ],
    });
  }
  const refreshConnections = jest.fn();
  const call = jest.fn();
  const log = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    for (const method of ['error', 'warn', 'log', 'info', 'debug'] as const)
      jest.spyOn(console, method).mockImplementation(log);
    call.mockReset();
  });

  afterEach(() => {
    const outputs = [
      element?.textContent,
      feedback?.toast(),
      log.mock.calls,
      refresh.mock.calls,
      call.mock.calls.filter(([method]) => method !== 'auth:setApiKey'),
    ];
    jest.restoreAllMocks();
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
    expect(JSON.stringify(outputs)).not.toContain(sentinel);
  });

  async function settle(): Promise<void> {
    // The shared toast has an eight-second timer.
    for (let i = 0; i < 15; i++) await Promise.resolve();
    fixture.detectChanges();
  }

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [CodexApiKeyBlockComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ProvidersSettingsStateService,
          useValue: {
            commit: signal({ status: 'idle' }),
            connections,
            refresh,
            refreshConnections,
            redetectClis,
          },
        },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            isElectron: true,
            config: signal({}),
          },
        },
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
  const button = (label: string) =>
    Array.from(element.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    );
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

  it('reveals only the input draft and masks it again on cancel', async () => {
    setKey(false, 0);
    await render();
    expect(element.textContent).toContain('Saved encrypted on this machine.');
    typeKey();
    const toggle = element.querySelector<HTMLButtonElement>(
      '[data-testid="codex-api-key-visibility"]',
    );
    if (!toggle) throw new Error('Missing key visibility toggle');
    expect(toggle.getAttribute('aria-label')).toBe('Show API key');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.getAttribute('aria-label')).toBe('Hide API key');
    expect(field().type).toBe('text');
    expect(field().value.trim()).toBe(sentinel);
    expect(element.innerHTML).not.toContain(sentinel);
    toggle.click();
    fixture.detectChanges();
    expect(field().type).toBe('password');
    toggle.click();
    click('Cancel');
    expect(field().type).toBe('password');
    expect(field().value).toBe('');
  });

  it('explains disabled storage without a read error or retries', async () => {
    setKey(false, undefined);
    connections.update((section) => ({
      ...section,
      data: [{ ...section.data[0], nativeUnavailable: true }],
    }));
    await render();
    expect(element.textContent).toContain('Secure storage is unavailable');
    expect(element.textContent).not.toContain('Could not read');
    expect(button('Retry')).toBeUndefined();
    expect(field()).toBeNull();
    expect(refreshConnections).not.toHaveBeenCalled();
  });

  it.each([
    ['apiKey', true],
    ['apiKey', false],
    ['signedOut', false],
    ['chatgpt', false],
  ] as const)(
    'maps home %s and saved=%s without blocking writes',
    async (homeAccount, hasKey) => {
      setKey(hasKey, 0, homeAccount);
      await render();
      expect(element.textContent).toContain('Only Codex (API) uses it.');
      expect(element.textContent).toContain('token spend only');
      expect(element.textContent?.includes('codex logout')).toBe(
        homeAccount === 'apiKey',
      );
      expect(element.textContent).not.toMatch(
        /Activate key|Use active account|signs.*out of ChatGPT/i,
      );
      expect(button('codex logout')).toBeUndefined();
      if (hasKey) click('Replace key');
      expect(field().type).toBe('password');
      expect(button('Save key')?.disabled).toBe(true);
      typeKey();
      expect(element.innerHTML).not.toContain(sentinel);
      call.mockResolvedValueOnce(new RpcResult(true, { success: true }));
      click('Save key');
      await settle();
      expect(call.mock.calls).toEqual([
        [
          'auth:setApiKey',
          { provider: 'codex', apiKey: sentinel, expectedKeyRevision: 0 },
        ],
      ]);
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(redetectClis).toHaveBeenCalledTimes(1);
      expect(field()?.value ?? '').toBe('');
    },
  );

  it('requires explicit removal and sends the key revision, never the home revision', async () => {
    setKey(true, 8);
    await render();
    expect(element.textContent).toContain('Key saved in Ptah.');
    click('Remove key');
    expect(element.textContent).not.toContain('Key saved in Ptah.');
    expect(
      element.querySelector('[role="group"] p.text-xs')?.textContent,
    ).toContain('Remove this key from Ptah?');
    click('Cancel');
    expect(element.textContent).toContain('Key saved in Ptah.');
    expect(redetectClis).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
    click('Remove key');
    call.mockResolvedValueOnce(new RpcResult(true, { success: true }));
    click('Remove key');
    await settle();
    expect(call.mock.calls).toEqual([
      ['auth:deleteStoredKey', { providerId: 'codex', expectedKeyRevision: 8 }],
    ]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(redetectClis).toHaveBeenCalledTimes(1);
  });

  it.each(['save', 'remove'])(
    'refreshes a stale %s and discards its draft or confirmation',
    async (action) => {
      setKey(true, 8);
      await render();
      if (action === 'save') {
        click('Replace key');
        typeKey();
      } else click('Remove key');
      call.mockResolvedValueOnce(
        new RpcResult(true, {
          success: false,
          reason: 'stale-revision',
          error: sentinel,
        }),
      );
      click(action === 'save' ? 'Save key' : 'Remove key');
      await settle();
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(redetectClis).not.toHaveBeenCalled();
      expect(element.textContent).toContain('The saved key changed.');
      expect(field()).toBeNull();
      expect(button('Cancel')).toBeUndefined();
    },
  );

  it('cannot retarget a confirmation when another writer changes the key', async () => {
    setKey(true, 3);
    await render();
    click('Remove key');
    setKey(true, 4);
    fixture.detectChanges();
    click('Remove key');
    expect(refreshConnections).toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it('refreshes an absent revision and offers retry without allowing a write', async () => {
    setKey(true, undefined);
    await render();
    expect(refreshConnections).toHaveBeenCalledTimes(1);
    expect(button('Remove key')).toBeUndefined();
    click('Retry');
    expect(refreshConnections).toHaveBeenCalledTimes(2);
    expect(call).not.toHaveBeenCalled();
  });

  it('lets users repair an unreadable key and clears the input on cancel', async () => {
    setKey(false, 3, 'signedOut', true);
    await render();
    expect(button('Retry')).toBeDefined();
    click('Replace key');
    const input = field();
    typeKey();
    click('Cancel');
    expect(input.value).toBe('');
    expect(call).not.toHaveBeenCalled();
  });

  it('blocks duplicate saves and clears the draft on success', async () => {
    setKey(false, 2);
    await render();
    typeKey();
    let finish!: () => void;
    call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(new RpcResult(true, { success: true }));
        }),
    );
    click('Save key');
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(call).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    expect(field().value).toBe('');
  });

  it('keeps transport errors out of copy, logs and feedback', async () => {
    setKey(false, 2);
    await render();
    typeKey();
    call.mockRejectedValueOnce(new Error(sentinel));
    click('Save key');
    await settle();
    expect(redetectClis).not.toHaveBeenCalled();
    expect(element.textContent).toContain('Could not save the key.');
    expect(field().value.trim()).toBe(sentinel);
    click('Cancel');
    expect(field().value).toBe('');
  });
});
