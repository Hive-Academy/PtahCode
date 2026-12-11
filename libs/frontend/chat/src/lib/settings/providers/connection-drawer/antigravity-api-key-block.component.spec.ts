import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ClaudeRpcService, ProvidersSettingsStateService, RpcResult, VSCodeService } from '@ptah-extension/core';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { AntigravityApiKeyBlockComponent } from './antigravity-api-key-block.component';

type Responder = () => RpcResult<unknown> | Promise<RpcResult<unknown>>;
const ok = <T>(data: T) => new RpcResult<T>(true, data);
const fail = (message: string) => new RpcResult<unknown>(false, undefined, message);
const statusWith = (rows: object[]) => () => ok({ providers: rows });

describe('AntigravityApiKeyBlockComponent', () => {
  let fixture: ComponentFixture<AntigravityApiKeyBlockComponent>;
  let element: HTMLElement;
  let feedback: SettingsSaveFeedbackService;
  let responses: Record<string, Responder>;
  const call = jest.fn();

  beforeEach(() => {
    responses = {
      'auth:getApiKeyStatus': statusWith([]),
      'auth:setApiKey': () => ok({ success: true }),
      'auth:deleteStoredKey': () => ok({ success: true }),
    };
    call.mockReset();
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

  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [AntigravityApiKeyBlockComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
        { provide: ProvidersSettingsStateService, useValue: { commit: signal({ status: 'idle' }) } },
        { provide: VSCodeService, useValue: { isElectron: true, config: signal({}) } },
        SettingsSaveFeedbackService,
      ],
    });
    fixture = TestBed.createComponent(AntigravityApiKeyBlockComponent);
    element = fixture.nativeElement as HTMLElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await settle();
  }

  const query = <T extends HTMLElement = HTMLElement>(id: string) => element.querySelector<T>(`[data-testid="${id}"]`);
  const calls = (method: string) => call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);
  function typeKey(value: string): void {
    const input = query<HTMLInputElement>('antigravity-api-key-input');
    if (!input) throw new Error('No key input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }

  it('shows a neutral description and no plan warning', async () => {
    await render();
    expect(query('antigravity-api-key-description')?.textContent).toContain('Gemini API key instead of your Antigravity sign-in');
    expect(element.textContent).not.toContain('stops using');
    expect(query('antigravity-api-key-status')?.textContent).toContain('No API key saved');
  });

  it('saves the key under the antigravity provider id, not the registry id', async () => {
    await render();
    typeKey(' AIza-test ');
    query('antigravity-api-key-save')?.click();
    await settle();
    expect(calls('auth:setApiKey')).toEqual([{ provider: 'antigravity', apiKey: 'AIza-test' }]);
    expect(query('antigravity-api-key-status')?.textContent).toContain('API key saved');
    expect(query('antigravity-api-key-billing')?.textContent).toContain('API key · pay-as-you-go');
    expect(feedback.toast()?.message).toBe('Saved Gemini API key.');
  });

  it('reflects only the antigravity row of auth:getApiKeyStatus', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity-cli', displayName: 'Antigravity', hasApiKey: true, isDefault: false },
    ]);
    await render();
    expect(query('antigravity-api-key-status')?.textContent).toContain('No API key saved');
    fixture.destroy();
    TestBed.resetTestingModule();
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity', displayName: 'Antigravity', hasApiKey: true, isDefault: false, keyHint: '•••• 9a1c' },
    ]);
    await render();
    expect(query('antigravity-api-key-status')?.textContent).toContain('•••• 9a1c');
  });

  it('shows an unreadable key as unknown, never as "No API key saved"', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([
      { provider: 'antigravity', displayName: 'Antigravity', hasApiKey: false, isDefault: false, keyUnreadable: true },
    ]);
    await render();
    expect(query('antigravity-api-key-status')?.textContent).toContain('Could not read the stored key.');
    expect(query('antigravity-api-key-delete')).not.toBeNull();
  });

  it('removes the key through auth:deleteStoredKey after a confirm', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([{ provider: 'antigravity', displayName: 'Antigravity', hasApiKey: true, isDefault: false }]);
    await render();
    query('antigravity-api-key-delete')?.click();
    fixture.detectChanges();
    query('antigravity-api-key-delete-confirm-button')?.click();
    await settle();
    expect(calls('auth:deleteStoredKey')).toEqual([{ providerId: 'antigravity' }]);
    expect(query('antigravity-api-key-status')?.textContent).toContain('No API key saved');
  });

  it('keeps the stored state and reports a failed removal', async () => {
    responses['auth:getApiKeyStatus'] = statusWith([{ provider: 'antigravity', displayName: 'Antigravity', hasApiKey: true, isDefault: false }]);
    responses['auth:deleteStoredKey'] = () => fail('Unknown provider id');
    await render();
    query('antigravity-api-key-delete')?.click();
    fixture.detectChanges();
    query('antigravity-api-key-delete-confirm-button')?.click();
    await settle();
    expect(query('antigravity-api-key-status')?.textContent).toContain('API key saved');
    expect(feedback.toast()).toMatchObject({ tone: 'alert', message: 'Could not remove the Gemini API key.' });
  });
});
