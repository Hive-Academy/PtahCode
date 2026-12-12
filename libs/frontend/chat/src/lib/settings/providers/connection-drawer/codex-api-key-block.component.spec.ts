import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ClaudeRpcService, ProvidersSettingsStateService, RpcResult, VSCodeService } from '@ptah-extension/core';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { CodexApiKeyBlockComponent } from './codex-api-key-block.component';

type Responder = () => RpcResult<unknown> | Promise<RpcResult<unknown>>;
const ok = <T>(data: T) => new RpcResult<T>(true, data);
const fail = (message: string) => new RpcResult<unknown>(false, undefined, message);
const statusWith = (rows: object[]) => () => ok({ providers: rows });

describe('CodexApiKeyBlockComponent', () => {
  let fixture: ComponentFixture<CodexApiKeyBlockComponent>;
  let element: HTMLElement;
  let feedback: SettingsSaveFeedbackService;
  let responses: Record<string, Responder>;
  const call = jest.fn();
  const refreshConnections = jest.fn();

  beforeEach(() => {
    responses = {
      'auth:getApiKeyStatus': statusWith([{ provider: 'openrouter', displayName: 'OpenRouter', hasApiKey: true, isDefault: false }]),
      'auth:setApiKey': () => ok({ success: true }),
      'auth:deleteStoredKey': () => ok({ success: true }),
    };
    call.mockReset();
    refreshConnections.mockClear();
    call.mockImplementation(async (method: string) => {
      const respond = responses[method];
      if (!respond) throw new Error(`unexpected RPC ${method}`);
      return respond();
    });
  });

  afterEach(() => {
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  /** Flushes pending RPC promises. Not `whenStable()`: the toast's 8 s timer would hold it open. */
  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [CodexApiKeyBlockComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: ProvidersSettingsStateService, useValue: { commit: signal({ status: 'idle' }), refreshConnections } },
        { provide: VSCodeService, useValue: { isElectron: true, config: signal({}) } },
        SettingsSaveFeedbackService,
      ],
    });
    fixture = TestBed.createComponent(CodexApiKeyBlockComponent);
    element = fixture.nativeElement as HTMLElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await settle();
  }

  const query = <T extends HTMLElement = HTMLElement>(id: string) => element.querySelector<T>(`[data-testid="${id}"]`);
  const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
  function typeKey(value: string): void {
    const input = query<HTMLInputElement>('codex-api-key-input');
    if (!input) throw new Error('No key input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('shows the ChatGPT-plan warning before a key is saved', async () => {
    await render();
    expect(query('codex-api-key-status')?.textContent).toContain('No API key saved');
    expect(query('codex-api-key-warning')?.textContent).toContain('Codex stops using your ChatGPT plan');
    expect(query('codex-api-key-billing')).toBeNull();
  });

  it('saves the key under the codex provider id and shows the billing basis', async () => {
    await render();
    typeKey('  sk-test-123  ');
    query('codex-api-key-save')?.click();
    await settle();
    expect(calls('auth:setApiKey')).toEqual([{ provider: 'codex', apiKey: 'sk-test-123' }]);
    expect(refreshConnections).toHaveBeenCalledTimes(1);
    expect(query('codex-api-key-status')?.textContent).toContain('API key saved');
    expect(query('codex-api-key-billing')?.textContent).toContain('API key · pay-as-you-go');
    expect(query('codex-api-key-input')).toBeNull();
    expect(feedback.toast()?.message).toBe('Saved Codex API key.');
  });

  it('keeps the form and reports a failure when the save is refused', async () => {
    responses['auth:setApiKey'] = () => ok({ success: false, error: 'host text' });
    await render();
    typeKey('sk-test');
    query('codex-api-key-save')?.click();
    await settle();
    expect(query('codex-api-key-input')).not.toBeNull();
    expect(feedback.toast()).toMatchObject({ tone: 'alert', message: 'Could not save the Codex API key.' });
  });

  it('reports a stored key that Codex could not switch to with fixed copy', async () => {
    responses['auth:setApiKey'] = () => ok({ success: true, error: 'Could not sign in to Codex with this key.' });
    await render();
    typeKey('sk-test');
    query('codex-api-key-save')?.click();
    await settle();
    expect(query('codex-api-key-status')?.textContent).toContain('API key saved');
    expect(feedback.toast()?.message).toContain('Codex could not switch to it');
  });

  it('reflects a stored key and its hint from auth:getApiKeyStatus', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'codex', displayName: 'Codex', hasApiKey: true, isDefault: false, keyHint: '•••• 8f21' },
    ]);
    await render();
    expect(query('codex-api-key-status')?.textContent).toContain('•••• 8f21');
    expect(query('codex-api-key-billing')).not.toBeNull();
    expect(query('codex-api-key-warning')).toBeNull();
    query('codex-api-key-replace')?.click();
    fixture.detectChanges();
    expect(query('codex-api-key-warning')).not.toBeNull();
  });

  it('shows a fixed alert with Retry when the status cannot be read', async () => {
    responses['auth:getApiKeyStatus'] = () => fail('raw host error');
    await render();
    expect(query('codex-api-key-status')?.getAttribute('role')).toBe('alert');
    expect(element.textContent).not.toContain('raw host error');
    responses['auth:getApiKeyStatus'] = statusWith([]);
    query('codex-api-key-retry')?.click();
    await settle();
    expect(query('codex-api-key-status')?.textContent).toContain('No API key saved');
  });

  it('removes the key through auth:deleteStoredKey after a confirm', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([{ provider: 'codex', displayName: 'Codex', hasApiKey: true, isDefault: false }]);
    await render();
    query('codex-api-key-delete')?.click();
    fixture.detectChanges();
    expect(calls('auth:deleteStoredKey')).toEqual([]);
    query('codex-api-key-delete-confirm-button')?.click();
    await settle();
    expect(calls('auth:deleteStoredKey')).toEqual([{ providerId: 'codex' }]);
    expect(refreshConnections).toHaveBeenCalledTimes(1);
    expect(query('codex-api-key-status')?.textContent).toContain('No API key saved');
  });

  it('toggles key visibility', async () => {
    await render();
    const input = () => query<HTMLInputElement>('codex-api-key-input');
    expect(input()?.type).toBe('password');
    query('codex-api-key-visibility')?.click();
    fixture.detectChanges();
    expect(input()?.type).toBe('text');
    expect(query('codex-api-key-visibility')?.getAttribute('aria-pressed')).toBe('true');
  });
});
