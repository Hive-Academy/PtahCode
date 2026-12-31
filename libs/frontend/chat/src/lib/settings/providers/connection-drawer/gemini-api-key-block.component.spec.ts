import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
} from '@ptah-extension/core';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { GeminiApiKeyBlockComponent } from './gemini-api-key-block.component';

type Responder = () => RpcResult<unknown> | Promise<RpcResult<unknown>>;
const ok = <T>(data: T) => new RpcResult<T>(true, data);
const fail = (message: string) =>
  new RpcResult<unknown>(false, undefined, message);
const statusWith = (rows: object[]) => () => ok({ providers: rows });

describe('GeminiApiKeyBlockComponent', () => {
  let fixture: ComponentFixture<GeminiApiKeyBlockComponent>;
  let element: HTMLElement;
  let feedback: SettingsSaveFeedbackService;
  let responses: Record<string, Responder>;
  const call = jest.fn();
  const refreshConnections = jest.fn(async () => undefined);
  const sentinel = 'SENTINEL_GEMINI_DRAFT';

  beforeEach(() => {
    responses = {
      'auth:getApiKeyStatus': statusWith([]),
      'auth:setApiKey': () => ok({ success: true }),
      'auth:deleteStoredKey': () => ok({ success: true }),
    };
    refreshConnections.mockClear();
    call.mockReset();
    call.mockImplementation(async (method: string) => {
      const respond = responses[method];
      if (!respond) throw new Error(`unexpected RPC ${method}`);
      return respond();
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [GeminiApiKeyBlockComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ProvidersSettingsStateService,
          useValue: { refreshConnections, commit: signal({ status: 'idle' }) },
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
    fixture = TestBed.createComponent(GeminiApiKeyBlockComponent);
    element = fixture.nativeElement as HTMLElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await settle();
  }

  const query = <T extends HTMLElement = HTMLElement>(id: string) =>
    element.querySelector<T>(`[data-testid="${id}"]`);
  const calls = (method: string) =>
    call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
  function typeKey(value: string): void {
    const input = query<HTMLInputElement>('gemini-api-key-input');
    if (!input) throw new Error('No key input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('shows a neutral description and no plan warning', async () => {
    await render();
    expect(query('gemini-api-key-description')?.textContent?.trim()).toBe(
      "Pay-as-you-go: Google bills this key's usage to its API account.",
    );
    expect(element.textContent).not.toContain('stops using');
    expect(query('gemini-api-key-status')?.textContent).toContain(
      'No key saved',
    );
  });

  it('clears a revealed draft on destroy while a save is outstanding', async () => {
    await render();
    const component = fixture.componentInstance;
    typeKey(sentinel);
    query('gemini-api-key-visibility')?.click();
    fixture.detectChanges();
    expect(component.keyVisible()).toBe(true);
    let finishWrite: (result: RpcResult<unknown>) => void = () => undefined;
    responses['auth:setApiKey'] = () =>
      new Promise<RpcResult<unknown>>((resolve) => {
        finishWrite = resolve;
      });
    const save = component.save();
    expect(calls('auth:setApiKey')).toHaveLength(1);
    fixture.destroy();
    expect(component.keyDraft()).toBe('');
    expect(component.keyVisible()).toBe(false);
    const focus = jest.spyOn(HTMLElement.prototype, 'focus');
    finishWrite(new RpcResult(true, { success: true }));
    await save;
    expect(focus).not.toHaveBeenCalled();
  });

  it('saves the key under the antigravity provider id, not the registry id', async () => {
    await render();
    typeKey(` ${sentinel} `);
    query('gemini-api-key-save')?.click();
    await settle();
    expect(calls('auth:setApiKey')).toEqual([
      { provider: 'antigravity', apiKey: sentinel },
    ]);
    expect(query('gemini-api-key-replace')?.textContent?.trim()).toBe(
      'Replace key',
    );
    expect(query('gemini-api-key-billing')?.textContent?.trim()).toBe(
      "Pay-as-you-go: Google bills this key's usage to its API account.",
    );
    expect(feedback.toast()?.message).toBe('Saved Gemini API key.');
    expect(refreshConnections).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.keyDraft()).toBe('');
    expect(fixture.componentInstance.keyVisible()).toBe(false);
    expect(element.innerHTML).not.toContain(sentinel);
  });

  it('ignores whitespace and shares one busy guard for Enter and Save', async () => {
    let resolve!: (value: RpcResult<unknown>) => void;
    responses['auth:setApiKey'] = () =>
      new Promise((done) => {
        resolve = done;
      });
    await render();
    const input = query<HTMLInputElement>('gemini-api-key-input');
    if (!input) throw new Error('No key input');
    const enter = () =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }),
      );
    expect(input.type).toBe('password');
    expect(input.placeholder).toBe('Paste the API key');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(element.textContent).toContain('Saved encrypted on this machine.');
    typeKey('   ');
    enter();
    expect(calls('auth:setApiKey')).toEqual([]);
    typeKey(`  ${sentinel}  `);
    enter();
    query('gemini-api-key-save')?.click();
    enter();
    fixture.detectChanges();
    expect(query('gemini-api-key-save')?.getAttribute('aria-busy')).toBe(
      'true',
    );
    expect(calls('auth:setApiKey')).toEqual([
      { provider: 'antigravity', apiKey: sentinel },
    ]);
    resolve(ok({ success: true }));
    await settle();
    expect(document.activeElement).toBe(query('gemini-api-key-replace'));
  });

  it.each(['throw', 'refuse', 'failure'])(
    'keeps a failed draft private and restores focus on %s',
    async (mode) => {
      const logs = (['error', 'warn', 'log', 'info', 'debug'] as const).map(
        (method) =>
          jest.spyOn(console, method).mockImplementation(() => undefined),
      );
      responses['auth:setApiKey'] = () => {
        if (mode === 'throw') throw new Error(sentinel);
        return mode === 'failure'
          ? fail(sentinel)
          : ok({ success: false, message: sentinel });
      };
      await render();
      typeKey(sentinel);
      query('gemini-api-key-save')?.click();
      await settle();
      const message =
        'Could not save the Gemini API key. Nothing was saved. Your entry is still in the field; try again.';
      expect(element.querySelector('[role="alert"]')?.textContent).toBe(
        message,
      );
      expect(feedback.toast()?.message).toBe(message);
      expect(document.activeElement).toBe(query('gemini-api-key-input'));
      expect(query<HTMLInputElement>('gemini-api-key-input')?.value).toBe(
        sentinel,
      );
      expect(element.innerHTML).not.toContain(sentinel);
      expect(JSON.stringify(feedback.toast())).not.toContain(sentinel);
      expect(
        logs.flatMap((log) => log.mock.calls.flat().map(String)).join(' '),
      ).not.toContain(sentinel);
      expect(call.mock.calls.map(([method]) => method)).toEqual([
        'auth:getApiKeyStatus',
        'auth:setApiKey',
      ]);
      expect(refreshConnections).not.toHaveBeenCalled();
    },
  );

  it('retries a safe read error and ignores an unmasked hint', async () => {
    responses['auth:getApiKeyStatus'] = () => fail(sentinel);
    await render();
    expect(element.querySelector('[role="alert"]')?.textContent).toBe(
      'Could not read the saved Gemini API key.',
    );
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity', hasApiKey: true, keyHint: sentinel },
    ]);
    query('gemini-api-key-retry')?.click();
    await settle();
    expect(query('gemini-api-key-replace')?.textContent?.trim()).toBe(
      'Replace key',
    );
    expect(element.innerHTML).not.toContain(sentinel);
  });

  it.each([true, false])(
    'replaces from empty and clears reveal on cancel (unreadable %s)',
    async (unreadable) => {
      responses['auth:getApiKeyStatus'] = statusWith([
        {
          provider: 'antigravity',
          hasApiKey: !unreadable,
          keyUnreadable: unreadable,
          keyHint: '•••• 9a1c',
        },
      ]);
      await render();
      query('gemini-api-key-replace')?.click();
      fixture.detectChanges();
      expect(document.activeElement).toBe(query('gemini-api-key-input'));
      expect(query<HTMLInputElement>('gemini-api-key-input')?.value).toBe('');
      typeKey(sentinel);
      const toggle = query('gemini-api-key-visibility');
      if (!toggle) throw new Error('No visibility toggle');
      expect(toggle.getAttribute('aria-label')).toBe('Show API key');
      toggle.click();
      fixture.detectChanges();
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      expect(toggle.getAttribute('aria-label')).toBe('Hide API key');
      expect(query<HTMLInputElement>('gemini-api-key-input')?.type).toBe(
        'text',
      );
      expect(element.innerHTML).not.toContain(sentinel);
      query('gemini-api-key-cancel')?.click();
      fixture.detectChanges();
      expect(document.activeElement).toBe(query('gemini-api-key-replace'));
      expect(fixture.componentInstance.keyDraft()).toBe('');
      query('gemini-api-key-replace')?.click();
      fixture.detectChanges();
      expect(query<HTMLInputElement>('gemini-api-key-input')?.type).toBe(
        'password',
      );
      expect(query<HTMLInputElement>('gemini-api-key-input')?.value).toBe('');
      expect(calls('auth:setApiKey')).toEqual([]);
    },
  );

  it('reflects only the antigravity row of auth:getApiKeyStatus', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      {
        provider: 'antigravity-cli',
        displayName: 'Antigravity (subscription)',
        hasApiKey: true,
        isDefault: false,
      },
    ]);
    await render();
    expect(query('gemini-api-key-status')?.textContent).toContain(
      'No key saved',
    );
    fixture.destroy();
    TestBed.resetTestingModule();
    responses['auth:getApiKeyStatus'] = statusWith([
      {
        provider: 'antigravity',
        displayName: 'Antigravity (subscription)',
        hasApiKey: true,
        isDefault: false,
        keyHint: '•••• 9a1c',
      },
    ]);
    await render();
    expect(query('gemini-api-key-status')?.textContent).toContain('•••• 9a1c');
  });

  it('shows an unreadable key as unknown, never as "No key saved"', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      {
        provider: 'antigravity',
        displayName: 'Antigravity (subscription)',
        hasApiKey: false,
        isDefault: false,
        keyUnreadable: true,
      },
    ]);
    await render();
    expect(query('gemini-api-key-status')?.textContent).toContain(
      'Could not read the saved key.',
    );
    expect(query('gemini-api-key-delete')).not.toBeNull();
    expect(query('gemini-api-key-retry')).not.toBeNull();
    expect(query('gemini-api-key-replace')).not.toBeNull();
    expect(element.textContent).not.toMatch(/No key saved|Needs key|Add key/);
  });

  it.each<[string, RegExp]>([
    ['missing', /No key saved/],
    ['saved', /•••• abcd/],
    ['unreadable', /Could not read the (?:stored|saved) key/],
    ['error', /could not|unavailable/i],
    ['loading', /Checking for a saved key/],
  ])(
    'states Gemini billing once while the slot is %s',
    async (state, status) => {
      const savedRow = {
        provider: 'antigravity',
        hasApiKey: true,
        keyHint: '•••• abcd',
      };
      if (state === 'saved')
        responses['auth:getApiKeyStatus'] = statusWith([savedRow]);
      if (state === 'unreadable')
        responses['auth:getApiKeyStatus'] = statusWith([
          { ...savedRow, hasApiKey: false, keyUnreadable: true },
        ]);
      if (state === 'error')
        responses['auth:getApiKeyStatus'] = () => fail('Status unavailable');
      if (state === 'loading')
        responses['auth:getApiKeyStatus'] = () => new Promise(() => undefined);
      await render();

      expect(query('gemini-api-key-status')?.textContent).toMatch(status);
      const sentence =
        "Pay-as-you-go: Google bills this key's usage to its API account.";
      expect(element.textContent?.split(sentence)).toHaveLength(2);
    },
  );

  it('disables an unreadable-key retry while replacing, confirming removal or saving', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity', hasApiKey: false, keyUnreadable: true },
    ]);
    await render();
    const retry = () => query<HTMLButtonElement>('gemini-api-key-retry');
    expect(retry()?.disabled).toBe(false);
    query('gemini-api-key-replace')?.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(query('gemini-api-key-input'));
    expect(retry()?.disabled).toBe(true);
    query('gemini-api-key-cancel')?.click();
    fixture.detectChanges();
    expect(retry()?.disabled).toBe(false);
    query('gemini-api-key-delete')?.click();
    fixture.detectChanges();
    expect(retry()?.disabled).toBe(true);

    let finish: (result: RpcResult<unknown>) => void = () => undefined;
    responses['auth:deleteStoredKey'] = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    query('gemini-api-key-delete-confirm-button')?.click();
    fixture.detectChanges();
    expect(retry()?.disabled).toBe(true);
    expect(calls('auth:getApiKeyStatus')).toHaveLength(1);
    finish(fail('Removal failed'));
    await settle();
  });

  it('removes the key through auth:deleteStoredKey after a confirm', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      {
        provider: 'antigravity',
        displayName: 'Antigravity (subscription)',
        hasApiKey: true,
        isDefault: false,
      },
    ]);
    await render();
    query('gemini-api-key-delete')?.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(
      query('gemini-api-key-delete-confirm-button'),
    );
    query('gemini-api-key-delete-confirm-button')?.click();
    await settle();
    expect(calls('auth:deleteStoredKey')).toEqual([
      { providerId: 'antigravity' },
    ]);
    expect(refreshConnections).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(query('gemini-api-key-input'));
    expect(query('gemini-api-key-status')?.textContent).toContain(
      'No key saved',
    );
  });

  it('explains separate CLI billing and keeps the key on cancel', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity', hasApiKey: true },
    ]);
    await render();
    query('gemini-api-key-delete')?.click();
    fixture.detectChanges();
    const group = element.querySelector('[role="group"]');
    expect(group?.textContent).toContain(
      'Antigravity (API) stops working. Antigravity (subscription) keeps using your CLI sign-in.',
    );
    group?.querySelector<HTMLButtonElement>('button:last-child')?.click();
    fixture.detectChanges();
    expect(calls('auth:deleteStoredKey')).toEqual([]);
    expect(document.activeElement).toBe(query('gemini-api-key-delete'));
    expect(refreshConnections).not.toHaveBeenCalled();
  });

  it('keeps the stored state and reports a failed removal', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      {
        provider: 'antigravity',
        displayName: 'Antigravity (subscription)',
        hasApiKey: true,
        isDefault: false,
        keyHint: '•••• 9a1c',
      },
    ]);
    responses['auth:deleteStoredKey'] = () => fail('Unknown provider id');
    await render();
    query('gemini-api-key-delete')?.click();
    fixture.detectChanges();
    query('gemini-api-key-delete-confirm-button')?.click();
    await settle();
    expect(query('gemini-api-key-status')?.textContent?.trim()).toBe(
      '•••• 9a1c',
    );
    expect(feedback.toast()).toMatchObject({
      tone: 'alert',
      message: 'Could not remove the Gemini API key.',
    });
    expect(document.activeElement).toBe(
      query('gemini-api-key-delete-confirm-button'),
    );
  });
});
