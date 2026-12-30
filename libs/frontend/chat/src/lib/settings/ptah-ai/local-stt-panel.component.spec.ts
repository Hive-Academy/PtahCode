import { OverlayContainer } from '@angular/cdk/overlay';
import { By } from '@angular/platform-browser';
import { PtahRichSelectComponent } from '@ptah-extension/ui';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import {
  ClaudeRpcService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
} from '@ptah-extension/core';
import {
  createMockRpcService,
  rpcError,
  rpcSuccess,
  type MockRpcService,
} from '@ptah-extension/core/testing';
import type { VoiceProviderConfigLocalDto } from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { VoiceDownloadProgressService } from '../../services/voice-download-progress.service';
import { LocalSttPanelComponent } from './local-stt-panel.component';
import { isDisabledControl } from '../feedback/busy-disabled.testing';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}
function localConfig(
  overrides: Partial<VoiceProviderConfigLocalDto> = {},
): VoiceProviderConfigLocalDto {
  return {
    whisperModel: 'base.en',
    modelSource: 'curated',
    sttDownloaded: false,
    ttsDownloaded: false,
    ttsVoice: 'af_heart',
    ...overrides,
  };
}
describe('LocalSttPanelComponent', () => {
  let fixture: ComponentFixture<LocalSttPanelComponent>;
  let feedback: SettingsSaveFeedbackService;
  let element: HTMLElement;
  const rpc: MockRpcService = createMockRpcService();
  function mount(config: VoiceProviderConfigLocalDto): LocalSttPanelComponent {
    TestBed.configureTestingModule({
      imports: [LocalSttPanelComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        {
          provide: ProvidersSettingsStateService,
          useValue: { commit: signal({ status: 'idle' }) },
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
    fixture = TestBed.createComponent(LocalSttPanelComponent);
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    element = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('config', config);
    fixture.detectChanges();
    return fixture.componentInstance;
  }
  /** Flushes pending RPC promises (not `whenStable()`: the toast's 8 s timer holds it open). */
  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }
  function byTestId<T extends HTMLElement = HTMLElement>(id: string): T {
    const el = element.querySelector<T>(`[data-testid="${id}"]`);
    if (!el) throw new Error(`missing [data-testid="${id}"]`);
    return el;
  }
  function richSelect(testId: string): PtahRichSelectComponent<string> {
    return fixture.debugElement.query(By.css(`[data-testid="${testId}"]`))
      .componentInstance;
  }
  function choose(testId: string, value: string): void {
    const host = byTestId(testId);
    host.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click();
    fixture.detectChanges();
    const label = richSelect(testId)
      .options()
      .find((option) => option.value === value)?.label;
    const option = Array.from(
      overlay().querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((button) => button.textContent?.includes(label ?? '\0'));
    if (!option) throw new Error(`Missing option ${value}`);
    option.click();
  }
  function calls(method: string): unknown[] {
    return rpc.call.mock.calls.filter(([m]) => m === method).map(([, p]) => p);
  }
  afterEach(() => {
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });
  beforeEach(() => rpc.call.mockReset());
  it('renders the curated model select seeded from the config input', () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    mount(localConfig({ whisperModel: 'small.en' }));
    expect(richSelect('local-stt-model-select').value()).toBe('small.en');
    expect(byTestId('local-stt-panel-table').tagName).toBe('PTAH-FORM-SECTION');
    expect(
      byTestId('local-stt-source-curated').closest('ptah-setting-row'),
    ).not.toBeNull();
  });
  it('keeps short model help below a full-row custom field with Save at the end', () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    mount(localConfig());
    const curated = byTestId('local-stt-model-select').closest('ptah-field');
    expect(curated?.querySelector('.ptah-field__info')).toBeNull();
    expect(
      curated?.querySelector('.ptah-field__message')?.textContent?.trim(),
    ).toBe('Downloads on first use.');
    byTestId<HTMLButtonElement>('local-stt-source-hf').click();
    fixture.detectChanges();
    const custom = byTestId('local-stt-custom-input').closest('ptah-field');
    expect(custom?.querySelector('.ptah-field__info')).toBeNull();
    expect(
      custom?.querySelector('.ptah-field__message')?.textContent?.trim(),
    ).toBe('Use owner/name or an absolute folder path.');
    expect(custom?.closest('.col-span-full')).not.toBeNull();
    // Field and Save share one row: the field takes the free width, Save sits at the end.
    expect(custom?.parentElement?.classList.contains('flex-col')).toBe(false);
    expect(custom?.classList.contains('flex-1')).toBe(true);
    expect(
      custom?.nextElementSibling?.querySelector(
        '[data-testid="local-stt-custom-save"]',
      ),
    ).not.toBeNull();
  });
  it('places download progress text in one polite status region', () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(localConfig());
    component.isDownloading.set(true);
    fixture.detectChanges();
    const statuses = byTestId(
      'local-stt-download-status',
    ).querySelectorAll<HTMLElement>('[role="status"]');
    expect(
      Array.from(statuses, (status) =>
        status.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['Downloading speech model Starting…']);
  });
  it('persists a curated model change and toasts it with Undo, with no Saved chip (V14/V20)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(localConfig());
    let emitted = 0;
    component.changed.subscribe(() => (emitted += 1));
    choose('local-stt-model-select', 'medium');
    await settle();
    expect(calls('voice:setConfig')).toEqual([
      { whisperModel: 'medium', modelSource: 'curated' },
    ]);
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved speech-to-text model.',
      canUndo: true,
    });
    expect(element.querySelector('[data-testid="local-stt-saved"]')).toBeNull();
    expect(emitted).toBe(1);
  });
  it('writes the previous model back when Undo is used (V14, S-sel)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(localConfig());
    const select = richSelect('local-stt-model-select');
    choose('local-stt-model-select', 'medium');
    await settle();
    await feedback.undo();
    await settle();
    expect(calls('voice:setConfig')).toEqual([
      { whisperModel: 'medium', modelSource: 'curated' },
      { whisperModel: 'base.en', modelSource: 'curated' },
    ]);
    expect(component.selectedModel()).toBe('base.en');
    expect(select.value()).toBe('base.en');
  });
  it('reverts the select and raises an alert when the model write fails (D15)', async () => {
    rpc.call.mockResolvedValue(rpcError('disk full'));
    const component = mount(localConfig());
    const select = richSelect('local-stt-model-select');
    choose('local-stt-model-select', 'medium');
    await settle();
    expect(component.selectedModel()).toBe('base.en');
    expect(select.value()).toBe('base.en');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the voice configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-stt-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('disk full');
    expect(element.querySelector('[data-testid="local-stt-saved"]')).toBeNull();
  });
  it('never surfaces a thrown host error in the save alert (F1)', async () => {
    rpc.call.mockRejectedValue(new Error('secret host detail'));
    const component = mount(localConfig());
    choose('local-stt-model-select', 'medium');
    await settle();
    expect(component.selectedModel()).toBe('base.en');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the voice configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-stt-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('secret host detail');
  });
  it('never surfaces a { ok:false } host error in the save alert (F1)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: false, error: 'host detail' }));
    const component = mount(localConfig());
    choose('local-stt-model-select', 'medium');
    await settle();
    expect(component.selectedModel()).toBe('base.en');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the voice configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-stt-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('host detail');
  });
  it('shows the custom input for the HF source and validates repo id shape (V13/V15)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(localConfig());
    byTestId<HTMLButtonElement>('local-stt-source-hf').click();
    fixture.detectChanges();
    expect(calls('voice:setConfig')).toEqual([]);
    const input = byTestId<HTMLInputElement>('local-stt-custom-input');
    input.value = 'not-a-repo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.customModelValid()).toBe(false);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-stt-custom-save')),
    ).toBe(true);
    input.value = 'openai/whisper-base';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.customModelValid()).toBe(true);
    byTestId<HTMLButtonElement>('local-stt-custom-save').click();
    await settle();
    expect(calls('voice:setConfig')).toEqual([
      {
        whisperModel: 'base.en',
        modelSource: 'hf',
        customModel: 'openai/whisper-base',
      },
    ]);
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved speech-to-text model source.',
      canUndo: false,
    });
  });
  it('keeps the custom draft and alerts when the custom save fails (D15, S-explicit)', async () => {
    rpc.call.mockResolvedValue(rpcError('disk full'));
    const component = mount(localConfig());
    byTestId<HTMLButtonElement>('local-stt-source-hf').click();
    fixture.detectChanges();
    const input = byTestId<HTMLInputElement>('local-stt-custom-input');
    input.value = 'openai/whisper-base';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    byTestId<HTMLButtonElement>('local-stt-custom-save').click();
    await settle();
    expect(component.customModel()).toBe('openai/whisper-base');
    expect(component.source()).toBe('hf');
    expect(byTestId<HTMLInputElement>('local-stt-custom-input').value).toBe(
      'openai/whisper-base',
    );
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the voice configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-stt-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('disk full');
  });
  it('returns to Curated immediately and Undo restores the previous source (V13, S-sel)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(
      localConfig({ modelSource: 'hf', customModel: 'openai/whisper-base' }),
    );
    byTestId<HTMLButtonElement>('local-stt-source-curated').click();
    await settle();
    expect(calls('voice:setConfig')).toEqual([
      { whisperModel: 'base.en', modelSource: 'curated' },
    ]);
    expect(component.source()).toBe('curated');
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved speech-to-text model source.',
      canUndo: true,
    });
    await feedback.undo();
    await settle();
    expect(calls('voice:setConfig')).toEqual([
      { whisperModel: 'base.en', modelSource: 'curated' },
      {
        whisperModel: 'base.en',
        modelSource: 'hf',
        customModel: 'openai/whisper-base',
      },
    ]);
    expect(component.source()).toBe('hf');
    expect(component.customModel()).toBe('openai/whisper-base');
  });
  it('reverts the source toggle when the return to Curated fails (D15)', async () => {
    rpc.call.mockResolvedValue(rpcError('disk full'));
    const component = mount(localConfig({ modelSource: 'hf' }));
    byTestId<HTMLButtonElement>('local-stt-source-curated').click();
    await settle();
    expect(component.source()).toBe('hf');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the voice configuration.',
      canUndo: false,
    });
    expect(element.textContent).not.toContain('disk full');
  });
  it('abandons an unsaved custom draft without a write when Curated is already saved (V13)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true }));
    const component = mount(localConfig());
    byTestId<HTMLButtonElement>('local-stt-source-hf').click();
    fixture.detectChanges();
    byTestId<HTMLButtonElement>('local-stt-source-curated').click();
    await settle();
    expect(calls('voice:setConfig')).toEqual([]);
    expect(component.source()).toBe('curated');
    expect(feedback.toast()).toBeNull();
  });
  it('downloads keyed by the curated model name and maps progress (V16)', async () => {
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true, alreadyPresent: false }));
    const component = mount(localConfig({ whisperModel: 'small.en' }));
    const progress = TestBed.inject(VoiceDownloadProgressService);
    progress.handleMessage({
      type: 'voice:modelDownloadProgress',
      payload: { model: 'small.en', percent: 42 },
    });
    expect(component.downloadPercent()).toBe(42);
    byTestId<HTMLButtonElement>('local-stt-download-btn').click();
    await settle();
    expect(rpc.call).toHaveBeenCalledWith(
      'voice:downloadModel',
      { model: 'small.en' },
      { timeout: expect.any(Number) },
    );
  });
  it.each([
    ['an RPC error', () => Promise.resolve(rpcError('host detail'))],
    ['a thrown Error', () => Promise.reject(new Error('secret host detail'))],
    [
      'an { ok:false } result',
      () => Promise.resolve(rpcSuccess({ ok: false, error: 'host detail' })),
    ],
  ])(
    'announces a fixed sentence, never host text, when the download fails with %s (F1)',
    async (_shape, failure) => {
      (rpc.call as jest.Mock).mockImplementation(failure);
      mount(localConfig({ whisperModel: 'small.en' }));
      byTestId<HTMLButtonElement>('local-stt-download-btn').click();
      await settle();
      expect(
        element.querySelector('[data-testid="local-stt-panel-error"]'),
      ).toBeNull();
      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message: 'Could not download the voice model.',
        canUndo: false,
      });
      expect(element.textContent).not.toContain('host detail');
    },
  );
  it('disables save triggers while a write is in flight (D3)', async () => {
    let resolveWrite!: (result: RpcResult<{ ok: boolean }>) => void;
    rpc.call.mockImplementation(
      () =>
        new Promise<RpcResult<{ ok: boolean }>>((resolve) => {
          resolveWrite = resolve;
        }),
    );
    mount(localConfig());
    const select = richSelect('local-stt-model-select');
    choose('local-stt-model-select', 'medium');
    fixture.detectChanges();
    expect(select.disabled()).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-stt-source-hf')),
    ).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-stt-download-btn')),
    ).toBe(true);
    resolveWrite(rpcSuccess({ ok: true }));
    await settle();
    expect(select.disabled()).toBe(false);
    expect(calls('voice:setConfig')).toEqual([
      { whisperModel: 'medium', modelSource: 'curated' },
    ]);
  });

  it('disables the model choice on a paired phone and keeps Download', async () => {
    const blocked = new Set<string>(['voice:setConfig']);
    TestBed.overrideProvider(VSCodeService, {
      useValue: {
        isAvailableRemotely: (method: string) => !blocked.has(method),
        isElectron: true,
        config: signal({}),
      },
    });
    rpc.call.mockClear();
    const component = mount(localConfig());
    await settle();
    expect(byTestId('local-stt-desktop-only').textContent).toContain(
      'desktop app',
    );
    for (const id of ['curated', 'hf']) {
      expect(
        byTestId<HTMLButtonElement>(`local-stt-source-${id}`).disabled,
      ).toBe(true);
    }
    expect(richSelect('local-stt-model-select').disabled()).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-stt-download-btn')),
    ).toBe(false);
    component.onSourceChange('hf');
    expect(component.source()).toBe('curated');
    expect(calls('voice:setConfig')).toEqual([]);
  });
  it('shows no desktop-only notice on the desktop', () => {
    mount(localConfig());
    expect(
      element.querySelector('[data-testid="local-stt-desktop-only"]'),
    ).toBeNull();
    expect(byTestId<HTMLButtonElement>('local-stt-source-hf').disabled).toBe(
      false,
    );
    expect(richSelect('local-stt-model-select').disabled()).toBe(false);
  });
});
