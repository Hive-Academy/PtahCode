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
import { LocalTtsPanelComponent } from './local-tts-panel.component';
import { isDisabledControl } from '../feedback/busy-disabled.testing';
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
const VOICES = () =>
  rpcSuccess({
    ok: true,
    voices: [
      { id: 'af_heart', label: 'Heart', category: 'American English' },
      { id: 'bf_emma', label: 'Emma', category: 'British English' },
    ],
  });
describe('LocalTtsPanelComponent', () => {
  let fixture: ComponentFixture<LocalTtsPanelComponent>;
  let feedback: SettingsSaveFeedbackService;
  let element: HTMLElement;
  function routeRpc(
    rpc: MockRpcService,
    routes: Record<string, () => unknown>,
  ): void {
    (rpc.call as jest.Mock).mockImplementation((method: string) => {
      const handler = routes[method];
      if (handler) return Promise.resolve(handler());
      return Promise.resolve(rpcSuccess({ ok: true }));
    });
  }
  function mount(
    rpc: MockRpcService,
    config: VoiceProviderConfigLocalDto,
  ): LocalTtsPanelComponent {
    TestBed.configureTestingModule({
      imports: [LocalTtsPanelComponent],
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
    fixture = TestBed.createComponent(LocalTtsPanelComponent);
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
      TestBed.inject(OverlayContainer)
        .getContainerElement()
        .querySelectorAll<HTMLElement>('[role="option"]'),
    ).find((button) => button.textContent?.includes(label ?? '\0'));
    if (!option) throw new Error(`Missing option ${value}`);
    option.click();
  }
  function calls(rpc: MockRpcService, method: string): unknown[] {
    return rpc.call.mock.calls.filter(([m]) => m === method).map(([, p]) => p);
  }
  afterEach(() => {
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });
  it('fetches voices from voice:listVoices {providerId:local} and renders them', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, { 'voice:listVoices': VOICES });
    mount(rpc, localConfig());
    await settle();
    expect(
      byTestId('local-tts-source-curated').closest('ptah-setting-row'),
    ).not.toBeNull();
    expect(rpc.call).toHaveBeenCalledWith('voice:listVoices', {
      providerId: 'local',
    });
    const host = byTestId('local-tts-voice-select');
    host.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click();
    fixture.detectChanges();
    expect(
      TestBed.inject(OverlayContainer)
        .getContainerElement()
        .querySelectorAll('[role="option"]'),
    ).toHaveLength(2);
    expect(
      TestBed.inject(OverlayContainer)
        .getContainerElement()
        .querySelectorAll('[role="group"]'),
    ).toHaveLength(2);
    expect(
      host.closest('ptah-field')?.querySelector('[data-appearance="floating"]'),
    ).not.toBeNull();
  });
  it('keeps short model help below a full-row custom field with Save at the end', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, { 'voice:listVoices': VOICES });
    mount(rpc, localConfig());
    byTestId<HTMLButtonElement>('local-tts-source-hf').click();
    fixture.detectChanges();
    const custom = byTestId('local-tts-custom-input').closest('ptah-field');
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
        '[data-testid="local-tts-custom-save"]',
      ),
    ).not.toBeNull();
    await settle();
    expect(
      byTestId('local-tts-voice-select').closest('.col-span-full'),
    ).not.toBeNull();
  });
  it('places download progress text in one polite status region', () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, { 'voice:listVoices': VOICES });
    const component = mount(rpc, localConfig());
    component.isTtsDownloading.set(true);
    fixture.detectChanges();
    const statuses = byTestId(
      'local-tts-download-status',
    ).querySelectorAll<HTMLElement>('[role="status"]');
    expect(
      Array.from(statuses, (status) =>
        status.textContent?.replace(/\s+/g, ' ').trim(),
      ),
    ).toEqual(['Downloading voice model Starting…']);
  });
  it('persists a voice change voice-only and toasts it with Undo, with no Saved chip (V17/V20)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': VOICES,
      'voice:setTtsConfig': () => rpcSuccess({ ok: true }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    let emitted = 0;
    component.changed.subscribe(() => (emitted += 1));
    const select = richSelect('local-tts-voice-select');
    choose('local-tts-voice-select', 'bf_emma');
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([{ voice: 'bf_emma' }]);
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved text-to-speech voice.',
      canUndo: true,
    });
    expect(element.querySelector('[data-testid="local-tts-saved"]')).toBeNull();
    expect(emitted).toBe(1);
    await feedback.undo();
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([
      { voice: 'bf_emma' },
      { voice: 'af_heart' },
    ]);
    expect(component.selectedVoice()).toBe('af_heart');
    expect(select.value()).toBe('af_heart');
  });
  it('reverts the voice select and raises an alert when the write fails (D15)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': VOICES,
      'voice:setTtsConfig': () => rpcError('disk full'),
    });
    const component = mount(rpc, localConfig());
    await settle();
    const select = richSelect('local-tts-voice-select');
    choose('local-tts-voice-select', 'bf_emma');
    await settle();
    expect(component.selectedVoice()).toBe('af_heart');
    expect(select.value()).toBe('af_heart');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-tts-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('disk full');
    expect(element.querySelector('[data-testid="local-tts-saved"]')).toBeNull();
  });
  it('never surfaces a thrown host error in the save alert (F1)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': VOICES,
      'voice:setTtsConfig': () =>
        Promise.reject(new Error('secret host detail')),
    });
    const component = mount(rpc, localConfig());
    await settle();
    choose('local-tts-voice-select', 'bf_emma');
    await settle();
    expect(component.selectedVoice()).toBe('af_heart');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-tts-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('secret host detail');
  });
  it('never surfaces a { ok:false } host error in the save alert (F1)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': VOICES,
      'voice:setTtsConfig': () =>
        rpcSuccess({ ok: false, error: 'host detail' }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    choose('local-tts-voice-select', 'bf_emma');
    await settle();
    expect(component.selectedVoice()).toBe('af_heart');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-tts-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('host detail');
  });
  /** The three host-failure shapes a panel action can see (F1). */
  const HOST_FAILURES: readonly [string, () => unknown][] = [
    ['an RPC error', () => rpcError('host detail')],
    ['a thrown Error', () => Promise.reject(new Error('secret host detail'))],
    [
      'an { ok:false } result',
      () => rpcSuccess({ ok: false, error: 'host detail' }),
    ],
  ];
  function expectFixedAlert(sentence: string): void {
    const alert = byTestId('local-tts-panel-error');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent?.trim()).toBe(sentence);
    expect(element.textContent).not.toContain('host detail');
  }
  /** Action failures (download, preview) are announced through the page toast, never inline. */
  function expectFixedToast(sentence: string): void {
    expect(
      element.querySelector('[data-testid="local-tts-panel-error"]'),
    ).toBeNull();
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: sentence,
      canUndo: false,
    });
    expect(element.textContent).not.toContain('host detail');
  }
  it.each(HOST_FAILURES)(
    'shows a fixed sentence, never host text, when the voice list fails with %s (F1)',
    async (_shape, failure) => {
      const rpc = createMockRpcService();
      routeRpc(rpc, { 'voice:listVoices': failure });
      const component = mount(rpc, localConfig());
      await settle();
      expect(component.errorMessage()).toBe('Could not load the voices.');
      expectFixedAlert('Could not load the voices.');
    },
  );
  it.each(HOST_FAILURES)(
    'announces a fixed sentence, never host text, when the download fails with %s (F1)',
    async (_shape, failure) => {
      const rpc = createMockRpcService();
      routeRpc(rpc, {
        'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
        'voice:downloadTtsModel': failure,
      });
      const component = mount(rpc, localConfig());
      await settle();
      byTestId<HTMLButtonElement>('local-tts-download-btn').click();
      await settle();
      expect(component.errorMessage()).toBeNull();
      expectFixedToast('Could not download the text-to-speech model.');
    },
  );
  it.each(HOST_FAILURES)(
    'announces a fixed sentence, never host text, when the preview fails with %s (F1)',
    async (_shape, failure) => {
      const rpc = createMockRpcService();
      routeRpc(rpc, {
        'voice:listVoices': VOICES,
        'voice:synthesize': failure,
      });
      const component = mount(rpc, localConfig());
      await settle();
      byTestId<HTMLButtonElement>('local-tts-preview-btn').click();
      await settle();
      expect(component.isPreviewing()).toBe(false);
      expect(component.errorMessage()).toBeNull();
      expectFixedToast('Could not play the preview.');
    },
  );
  it('reads back the model source + custom id from voice:getTtsConfig on init', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:getTtsConfig': () =>
        rpcSuccess({
          ok: true,
          config: {
            voice: 'af_heart',
            downloaded: false,
            modelSource: 'hf',
            customModel: 'owner/kokoro-custom',
          },
        }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    expect(rpc.call).toHaveBeenCalledWith('voice:getTtsConfig', {});
    expect(component.source()).toBe('hf');
    expect(component.customModel()).toBe('owner/kokoro-custom');
    expect(byTestId<HTMLInputElement>('local-tts-custom-input').value).toBe(
      'owner/kokoro-custom',
    );
  });
  it('shows the custom input for the HF source and validates repo id shape (V13/V15)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:setTtsConfig': () => rpcSuccess({ ok: true }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-source-hf').click();
    fixture.detectChanges();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([]);
    const input = byTestId<HTMLInputElement>('local-tts-custom-input');
    input.value = 'not-a-repo';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.customModelValid()).toBe(false);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-custom-save')),
    ).toBe(true);
    input.value = 'owner/kokoro-model';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(component.customModelValid()).toBe(true);
    byTestId<HTMLButtonElement>('local-tts-custom-save').click();
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([
      {
        voice: 'af_heart',
        modelSource: 'hf',
        customModel: 'owner/kokoro-model',
      },
    ]);
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved text-to-speech model source.',
      canUndo: false,
    });
  });
  it('keeps the custom draft and alerts when the custom save fails (D15, S-explicit)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:setTtsConfig': () => rpcError('disk full'),
    });
    const component = mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-source-hf').click();
    fixture.detectChanges();
    const input = byTestId<HTMLInputElement>('local-tts-custom-input');
    input.value = 'owner/kokoro-model';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    byTestId<HTMLButtonElement>('local-tts-custom-save').click();
    await settle();
    expect(component.customModel()).toBe('owner/kokoro-model');
    expect(component.source()).toBe('hf');
    expect(input.value).toBe('owner/kokoro-model');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech configuration.',
      canUndo: false,
    });
    expect(
      element.querySelector('[data-testid="local-tts-panel-error"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('disk full');
  });
  it('returns to Curated immediately and Undo restores the previous source (V13, S-sel)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:getTtsConfig': () =>
        rpcSuccess({
          ok: true,
          config: {
            voice: 'af_heart',
            downloaded: false,
            modelSource: 'dir',
            customModel: '/models/kokoro',
          },
        }),
      'voice:setTtsConfig': () => rpcSuccess({ ok: true }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-source-curated').click();
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([
      { voice: 'af_heart', modelSource: 'curated' },
    ]);
    expect(component.source()).toBe('curated');
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved text-to-speech model source.',
      canUndo: true,
    });
    expect(
      element.querySelector('[data-testid="local-tts-custom-input"]'),
    ).toBeNull();
    await feedback.undo();
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([
      { voice: 'af_heart', modelSource: 'curated' },
      { voice: 'af_heart', modelSource: 'dir', customModel: '/models/kokoro' },
    ]);
    expect(component.source()).toBe('dir');
    expect(component.customModel()).toBe('/models/kokoro');
  });
  it('reverts the source toggle when the return to Curated fails (D15)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:getTtsConfig': () =>
        rpcSuccess({
          ok: true,
          config: {
            voice: 'af_heart',
            downloaded: false,
            modelSource: 'dir',
            customModel: '/models/kokoro',
          },
        }),
      'voice:setTtsConfig': () => rpcError('disk full'),
    });
    const component = mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-source-curated').click();
    await settle();
    expect(component.source()).toBe('dir');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech configuration.',
      canUndo: false,
    });
    expect(element.textContent).not.toContain('disk full');
  });
  it('abandons an unsaved custom draft without a write when Curated is already saved (V13)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-source-hf').click();
    fixture.detectChanges();
    byTestId<HTMLButtonElement>('local-tts-source-curated').click();
    await settle();
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([]);
    expect(component.source()).toBe('curated');
    expect(feedback.toast()).toBeNull();
  });
  it('downloads the TTS model with the tts progress sentinel preserved (V19)', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:downloadTtsModel': () =>
        rpcSuccess({ ok: true, alreadyPresent: false }),
    });
    mount(rpc, localConfig());
    await settle();
    byTestId<HTMLButtonElement>('local-tts-download-btn').click();
    await settle();
    expect(rpc.call).toHaveBeenCalledWith(
      'voice:downloadTtsModel',
      {},
      { timeout: expect.any(Number) },
    );
  });
  it('disables the download button for non-curated sources', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, {
      'voice:listVoices': () => rpcSuccess({ ok: true, voices: [] }),
      'voice:getTtsConfig': () =>
        rpcSuccess({
          ok: true,
          config: {
            voice: 'af_heart',
            downloaded: false,
            modelSource: 'hf',
            customModel: 'owner/kokoro-model',
          },
        }),
    });
    const component = mount(rpc, localConfig());
    await settle();
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-download-btn')),
    ).toBe(true);
    expect(component.canDownload()).toBe(false);
  });
  it('disables save triggers while a write is in flight (D3)', async () => {
    const rpc = createMockRpcService();
    let resolveWrite!: (result: RpcResult<{ ok: boolean }>) => void;
    (rpc.call as jest.Mock).mockImplementation((method: string) => {
      if (method === 'voice:listVoices') return Promise.resolve(VOICES());
      if (method !== 'voice:setTtsConfig') {
        return Promise.resolve(rpcSuccess({ ok: true }));
      }
      return new Promise<RpcResult<{ ok: boolean }>>((resolve) => {
        resolveWrite = resolve;
      });
    });
    mount(rpc, localConfig());
    await settle();
    const select = richSelect('local-tts-voice-select');
    choose('local-tts-voice-select', 'bf_emma');
    fixture.detectChanges();
    expect(select.disabled()).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-preview-btn')),
    ).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-download-btn')),
    ).toBe(true);
    resolveWrite(rpcSuccess({ ok: true }));
    await settle();
    expect(select.disabled()).toBe(false);
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([{ voice: 'bf_emma' }]);
  });

  it('disables the voice choice on a paired phone and keeps Preview and Download', async () => {
    const blocked = new Set<string>(['voice:setTtsConfig']);
    TestBed.overrideProvider(VSCodeService, {
      useValue: {
        isAvailableRemotely: (method: string) => !blocked.has(method),
        isElectron: true,
        config: signal({}),
      },
    });
    const rpc = createMockRpcService();
    routeRpc(rpc, { 'voice:listVoices': VOICES });
    const component = mount(rpc, localConfig());
    await settle();
    expect(byTestId('local-tts-desktop-only').textContent).toContain(
      'desktop app',
    );
    for (const id of ['curated', 'hf']) {
      expect(
        byTestId<HTMLButtonElement>(`local-tts-source-${id}`).disabled,
      ).toBe(true);
    }
    expect(richSelect('local-tts-voice-select').disabled()).toBe(true);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-preview-btn')),
    ).toBe(false);
    expect(
      isDisabledControl(byTestId<HTMLButtonElement>('local-tts-download-btn')),
    ).toBe(false);
    component.onSourceChange('hf');
    expect(component.source()).toBe('curated');
    expect(calls(rpc, 'voice:setTtsConfig')).toEqual([]);
  });
  it('shows no desktop-only notice on the desktop', async () => {
    const rpc = createMockRpcService();
    routeRpc(rpc, { 'voice:listVoices': VOICES });
    mount(rpc, localConfig());
    await settle();
    expect(
      element.querySelector('[data-testid="local-tts-desktop-only"]'),
    ).toBeNull();
    expect(byTestId<HTMLButtonElement>('local-tts-source-hf').disabled).toBe(
      false,
    );
    expect(richSelect('local-tts-voice-select').disabled()).toBe(false);
  });
});
