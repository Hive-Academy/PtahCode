import { OverlayContainer } from '@angular/cdk/overlay';
import { signal } from '@angular/core';
import {
  DeferBlockBehavior,
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import {
  AppStateManager,
  ClaudeRpcService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
  type CommandHandsFreePreset,
} from '@ptah-extension/core';
import { HANDS_FREE_PRESET_WAITS } from '@ptah-extension/live-voice';
import type {
  VoiceProviderCapabilityDto,
  VoiceProviderConfigDto,
} from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { By } from '@angular/platform-browser';
import { VoiceConfigComponent } from './voice-config.component';
import { PtahRichSelectComponent } from '@ptah-extension/ui';
import { SearchVoiceSummaryStore } from './search-voice-summary.store';
import { VoiceDetailsDrawerComponent } from './voice-details-drawer.component';

function overlay(): HTMLElement {
  return TestBed.inject(OverlayContainer).getContainerElement();
}

function providers(elevenlabsAvailable = false): VoiceProviderCapabilityDto[] {
  return [
    {
      id: 'local',
      label: 'Local (Whisper / Kokoro)',
      kind: 'local',
      requiresDownload: true,
      requiresApiKey: false,
      supports: { tts: true, stt: true },
      available: true,
    },
    {
      id: 'elevenlabs',
      label: 'ElevenLabs',
      kind: 'cloud',
      requiresDownload: false,
      requiresApiKey: true,
      supports: { tts: true, stt: true },
      available: elevenlabsAvailable,
      ...(elevenlabsAvailable
        ? {}
        : { unavailableReason: 'API key not configured' }),
    },
  ];
}

function config(
  overrides: Partial<VoiceProviderConfigDto> = {},
): VoiceProviderConfigDto {
  return {
    ttsProvider: 'local',
    sttProvider: 'local',
    local: {
      whisperModel: 'base.en',
      modelSource: 'curated',
      sttDownloaded: true,
      ttsDownloaded: false,
      ttsVoice: 'af_heart',
    },
    elevenlabs: {
      apiKeyConfigured: false,
      ttsModelId: 'eleven_multilingual_v2',
      outputFormat: 'mp3_44100_128',
      sttModelId: 'scribe_v1',
    },
    ...overrides,
  };
}

type Responder = () => RpcResult<unknown> | Promise<RpcResult<unknown>>;
const ok = <T>(data: T) => new RpcResult<T>(true, data);
const fail = (message: string) =>
  new RpcResult<unknown>(false, undefined, message);

/** TASK_2026_555 Batch 46 — Voice engines matrix (pattern map V9-V12). */
describe('VoiceConfigComponent', () => {
  let fixture: ComponentFixture<VoiceConfigComponent>;
  let component: VoiceConfigComponent;
  let feedback: SettingsSaveFeedbackService;
  let element: HTMLElement;
  let responses: Record<string, Responder>;
  let currentConfig: VoiceProviderConfigDto;
  const call = jest.fn();

  beforeEach(() => {
    currentConfig = config();
    responses = {
      'voice:listProviders': () =>
        ok({
          ok: true,
          providers: providers(true),
          active: { tts: 'local', stt: 'local' },
        }),
      'voice:getProviderConfig': () => ok({ ok: true, config: currentConfig }),
      'voice:setProviderConfig': () => ok({ ok: true }),
    };
    call.mockReset();
    call.mockImplementation(async (method: string) => {
      const respond = responses[method];
      // Benign default for the panels' own init calls (e.g. voice:listVoices).
      return respond ? respond() : ok({ ok: true, voices: [] });
    });
  });

  afterEach(() => {
    feedback?.dismiss();
    fixture?.destroy();
    TestBed.resetTestingModule();
  });

  /** Flushes pending RPC promises (not `whenStable()`: the toast's 8 s timer would hold it open). */
  async function settle(): Promise<void> {
    for (let pass = 0; pass < 3; pass += 1) {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      fixture.detectChanges();
    }
  }

  async function render(): Promise<void> {
    TestBed.configureTestingModule({
      imports: [VoiceConfigComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: { call } },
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
        SearchVoiceSummaryStore,
      ],
      deferBlockBehavior: DeferBlockBehavior.Manual,
    });
    fixture = TestBed.createComponent(VoiceConfigComponent);
    component = fixture.componentInstance;
    element = fixture.nativeElement as HTMLElement;
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture.detectChanges();
    await settle();
  }

  const byTestId = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el =
      element.querySelector<T>(`[data-testid="${id}"]`) ??
      overlay().querySelector<T>(`[data-testid="${id}"]`);
    if (!el) throw new Error(`missing [data-testid="${id}"]`);
    return el;
  };
  const queryTestId = (id: string) =>
    element.querySelector(`[data-testid="${id}"]`) ??
    overlay().querySelector(`[data-testid="${id}"]`);
  const calls = (method: string) =>
    call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

  async function choose(direction: 'stt' | 'tts', id: string): Promise<void> {
    const select = fixture.debugElement
      .queryAll(By.directive(PtahRichSelectComponent))
      .find(
        (el) =>
          el.nativeElement.getAttribute('data-testid') ===
          `voice-provider-btn-${direction}`,
      );
    select?.componentInstance.value.set(id);
    await settle();
  }

  it('keeps a failed preferences draft through a config refresh and retries the save', async () => {
    responses['settings:get'] = () => ok({ success: true, value: 'Original' });
    responses['settings:set'] = () => ok({ success: false });
    await render();
    const field = byTestId<HTMLTextAreaElement>('voice-agent-preferences');
    expect(field.value).toBe('Original');
    expect(field.maxLength).toBe(2000);
    expect(field.labels?.[0]?.textContent).toContain(
      'Your preferences for the voice agent',
    );
    const description = () =>
      element.querySelector('#' + field.getAttribute('aria-describedby'))
        ?.textContent;
    expect(description()).toContain(
      'Changes apply when you send a message while the chat is idle. For Ptah CLI, start or resume a session.',
    );
    expect(element.textContent).toContain('8 / 2000');
    field.value = 'Be brief.';
    field.dispatchEvent(new Event('input'));
    await settle();
    const save = byTestId<HTMLButtonElement>('voice-agent-save');
    save.click();
    await settle();
    await component.reloadConfig();
    await settle();
    expect(field.value).toBe('Be brief.');
    expect(description()).toContain('Could not save preferences');
    responses['settings:set'] = () => ok({ success: true });
    save.click();
    await settle();
    expect(calls('settings:set')).toEqual(
      Array(2).fill({ key: 'voice.agentPreferences', value: 'Be brief.' }),
    );
    expect(element.textContent).toContain('Saved');
    expect(save.disabled).toBe(true);
  });

  it('shows loading, then one matrix row per direction with the V9 copy', async () => {
    let finish: () => void = () => undefined;
    responses['voice:getProviderConfig'] = () =>
      new Promise((resolve) => {
        finish = () => resolve(ok({ ok: true, config: currentConfig }));
      });
    await render();
    expect(
      element.querySelector('section')?.getAttribute('data-glass-surface'),
    ).toBe('content');
    expect(
      byTestId('voice-config-loading').querySelector('[aria-busy="true"]'),
    ).not.toBeNull();

    finish();
    await settle();
    expect(queryTestId('voice-config-loading')).toBeNull();
    expect(element.textContent).toContain('Local engines run on this device.');
    expect(byTestId('voice-engines-matrix')).not.toBeNull();
    expect(
      byTestId('voice-provider-btn-stt').closest('ptah-setting-row'),
    ).not.toBeNull();
    expect(byTestId('voice-provider-btn-stt').textContent).toContain(
      'Local (Whisper / Kokoro)',
    );
    expect(byTestId('voice-engine-model-stt').textContent).toContain('base.en');
    expect(byTestId('voice-engine-model-tts').textContent).toContain(
      'af_heart',
    );
  });

  it('summarises readiness per direction with a labelled status (V12)', async () => {
    currentConfig = config({ ttsProvider: 'elevenlabs' });
    await render();

    const stt = byTestId('voice-engine-status-stt');
    const tts = byTestId('voice-engine-status-tts');
    expect(stt.textContent).toContain('Ready');
    expect(tts.textContent).toContain('No key');
    expect(stt.getAttribute('data-ink')).toBe('done');
    expect(tts.getAttribute('data-ink')).toBe('need');
    expect(byTestId('voice-engine-model-tts').textContent).toContain(
      'No voice chosen',
    );
  });

  describe('ElevenLabs voice name in the Model / Voice cell (V7)', () => {
    const elevenlabsTts = () =>
      config({
        ttsProvider: 'elevenlabs',
        elevenlabs: {
          ...config().elevenlabs,
          apiKeyConfigured: true,
          voiceId: 'EXAVITQu4vr4xnSDxMaL',
        },
      });

    it('shows the voice name from one voice:listVoices read', async () => {
      currentConfig = elevenlabsTts();
      responses['voice:listVoices'] = () =>
        ok({
          ok: true,
          voices: [
            { id: 'other', label: 'Adam' },
            { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah' },
          ],
        });
      await render();

      const cell = byTestId('voice-engine-model-tts');
      expect(cell.textContent?.trim()).toBe('Sarah');
      expect(cell.getAttribute('title')).toBeNull();
      expect(calls('voice:listVoices')).toEqual([{ providerId: 'elevenlabs' }]);

      // A config re-read (e.g. after a drawer change) does not read the list again.
      await component.reloadConfig();
      await settle();
      expect(calls('voice:listVoices').length).toBe(1);
    });

    it.each([
      ['the list fails', () => ok({ ok: false, error: 'boom' })],
      ['the transport fails', () => fail('down')],
      [
        'the id is not in the list',
        () => ok({ ok: true, voices: [{ id: 'other', label: 'Adam' }] }),
      ],
    ])(
      'shows "Custom voice" with the id as a tooltip when %s',
      async (_case, respond) => {
        currentConfig = elevenlabsTts();
        responses['voice:listVoices'] = respond;
        await render();

        const cell = byTestId('voice-engine-model-tts');
        expect(cell.textContent?.trim()).toBe('Custom voice');
        expect(cell.getAttribute('title')).toBe('EXAVITQu4vr4xnSDxMaL');
        expect(element.textContent).not.toContain('boom');
      },
    );

    it('does not read the voice list for Local TTS and keeps the local values', async () => {
      await render();
      expect(calls('voice:listVoices')).toEqual([]);
      expect(byTestId('voice-engine-model-tts').textContent?.trim()).toBe(
        'af_heart',
      );
      expect(byTestId('voice-engine-model-stt').textContent?.trim()).toBe(
        'base.en',
      );
      expect(
        byTestId('voice-engine-model-tts').getAttribute('title'),
      ).toBeNull();
    });
  });

  it('reports a not-downloaded local engine and a custom STT source', async () => {
    currentConfig = config({
      local: {
        ...config().local,
        modelSource: 'hf',
        customModel: 'org/whisper-x',
        sttDownloaded: false,
      },
    });
    await render();
    expect(byTestId('voice-engine-status-stt').textContent).toContain(
      'Not downloaded',
    );
    expect(byTestId('voice-engine-model-stt').textContent).toContain(
      'org/whisper-x',
    );
  });

  it('keeps an unavailable provider disabled with its reason as visible text (V10)', async () => {
    responses['voice:listProviders'] = () =>
      ok({
        ok: true,
        providers: providers(false),
        active: { tts: 'local', stt: 'local' },
      });
    await render();
    byTestId('voice-provider-btn-stt')
      .querySelector<HTMLButtonElement>('button[role=combobox]')
      ?.click();
    fixture.detectChanges();
    const option = byTestId('voice-provider-option-stt-elevenlabs').closest(
      '[role=option]',
    );
    expect(option?.getAttribute('aria-disabled')).toBe('true');
    expect(option?.textContent).toContain('API key not configured');
    expect(
      byTestId('voice-provider-reason-stt-elevenlabs').textContent,
    ).toContain('API key not configured');
    expect(byTestId('voice-provider-btn-stt').textContent).toContain('Local');
  });

  it('saves a provider on selection, re-reads config, and Undo writes the previous provider (V10/V11)', async () => {
    responses['voice:setProviderConfig'] = () => {
      currentConfig = config({
        sttProvider:
          currentConfig.sttProvider === 'local' ? 'elevenlabs' : 'local',
      });
      return ok({ ok: true });
    };
    await render();
    await choose('stt', 'elevenlabs');

    expect(calls('voice:setProviderConfig')).toEqual([
      { sttProvider: 'elevenlabs' },
    ]);
    expect(calls('voice:getProviderConfig').length).toBe(2);
    expect(component.sttProviderId()).toBe('elevenlabs');
    expect(byTestId('voice-provider-btn-stt').textContent).toContain(
      'ElevenLabs',
    );
    expect(feedback.toast()).toEqual({
      tone: 'status',
      message: 'Saved speech-to-text provider.',
      canUndo: true,
    });

    await feedback.undo();
    await settle();
    expect(calls('voice:setProviderConfig')).toEqual([
      { sttProvider: 'elevenlabs' },
      { sttProvider: 'local' },
    ]);
    expect(component.sttProviderId()).toBe('local');
  });

  /** Every way a host can fail: an RPC failure, an `{ ok:false, error }` answer, a thrown Error. */
  const HOST_FAILURES: ReadonlyArray<[string, Responder]> = [
    ['an RPC failure', () => fail('host detail')],
    [
      'an { ok:false, error } answer',
      () => ok({ ok: false, error: 'host detail' }),
    ],
    [
      'a thrown Error',
      () => {
        throw new Error('host detail');
      },
    ],
  ];

  it('reverts the row and raises an alert toast when the write fails (D15)', async () => {
    responses['voice:setProviderConfig'] = () => fail('backend refused');
    await render();
    await choose('tts', 'elevenlabs');

    expect(component.ttsProviderId()).toBe('local');
    expect(byTestId('voice-provider-btn-tts').textContent).toContain('Local');
    expect(feedback.toast()).toEqual({
      tone: 'alert',
      message: 'Could not save the text-to-speech engine.',
      canUndo: false,
    });
    // The save failure is reported only in the toast; the inline alert is for load failures.
    expect(queryTestId('voice-config-error')).toBeNull();
  });

  it.each(HOST_FAILURES)(
    'shows only a fixed sentence when a provider write fails with %s (F1)',
    async (_case, respond) => {
      responses['voice:setProviderConfig'] = respond;
      await render();
      await choose('stt', 'elevenlabs');

      expect(component.sttProviderId()).toBe('local');
      expect(queryTestId('voice-config-error')).toBeNull();
      expect(feedback.toast()).toEqual({
        tone: 'alert',
        message: 'Could not save the speech-to-text engine.',
        canUndo: false,
      });
      expect(element.textContent).not.toContain('host detail');
    },
  );

  it.each(HOST_FAILURES)(
    'shows only a fixed sentence when the config read fails with %s (F1)',
    async (_case, respond) => {
      responses['voice:getProviderConfig'] = respond;
      await render();
      expect(byTestId('voice-config-error').textContent?.trim()).toBe(
        'Could not load the voice settings.',
      );
      expect(element.textContent).not.toContain('host detail');
      expect(queryTestId('voice-engines-matrix')).toBeNull();
    },
  );

  it.each(HOST_FAILURES)(
    'shows only a fixed sentence when the provider list fails with %s (F1)',
    async (_case, respond) => {
      responses['voice:listProviders'] = respond;
      await render();
      expect(byTestId('voice-config-error').textContent?.trim()).toBe(
        'Could not load the voice engines.',
      );
      expect(element.textContent).not.toContain('host detail');
    },
  );

  it('opens the TTS tab with a clear request for the page Clear key action, and other Details reset it', async () => {
    await render();
    component.requestClearKey();
    expect(component.drawerDirection()).toBe('tts');
    expect(component.clearKeyRequested()).toBe(true);
    component.openDetails('stt');
    expect(component.drawerDirection()).toBe('stt');
    expect(component.clearKeyRequested()).toBe(false);
  });

  it("loads the drawer only when Details is used, on that direction's tab", async () => {
    await render();
    const [block] = await fixture.getDeferBlocks();
    expect(queryTestId('voice-details-drawer')).toBeNull();

    byTestId<HTMLButtonElement>('voice-engine-details-tts').click();
    expect(component.drawerDirection()).toBe('tts');
    await block.render(DeferBlockState.Complete);
    await settle();

    expect(
      document.querySelector('[data-testid="voice-details-drawer"]'),
    ).not.toBeNull();
    expect(document.querySelector('ptah-local-tts-panel')).not.toBeNull();
    expect(document.querySelector('ptah-local-stt-panel')).toBeNull();

    (
      document.querySelector(
        '[data-testid="voice-details-close"]',
      ) as HTMLButtonElement
    ).click();
    await settle();
    expect(component.drawerDirection()).toBeNull();
    expect(
      document.querySelector('[data-testid="voice-details-drawer"]'),
    ).toBeNull();
  });

  it('reports ready, setup, loading and error states to the band', async () => {
    await render();
    const summary = TestBed.inject(SearchVoiceSummaryStore);
    expect(
      summary.segments().find((segment) => segment.id === 'voice'),
    ).toMatchObject({ value: 'Needs setup', tone: 'warn' });
    component.config.set(
      config({ local: { ...config().local, ttsDownloaded: true } }),
    );
    await settle();
    expect(
      summary.segments().find((segment) => segment.id === 'voice'),
    ).toMatchObject({
      value: 'Ready',
      meta: 'Local in, Local out',
      tone: 'ok',
    });
    component.isLoading.set(true);
    await settle();
    expect(
      summary.segments().find((segment) => segment.id === 'voice'),
    ).toMatchObject({ value: 'Loading', tone: 'idle' });
    component.isLoading.set(false);
    component.errorMessage.set('Could not load the voice settings.');
    await settle();
    expect(
      summary.segments().find((segment) => segment.id === 'voice'),
    ).toMatchObject({ value: 'Error', tone: 'error' });
  });

  it('opens the TTS drawer from both ElevenLabs summary actions', async () => {
    await render();
    for (const id of ['voice-elevenlabs-manage', 'voice-elevenlabs-details']) {
      component.drawerDirection.set(null);
      byTestId<HTMLButtonElement>(id).click();
      expect(component.drawerDirection()).toBe('tts');
    }
  });

  it('re-reads provider availability after a drawer save so a newly keyed ElevenLabs is selectable', async () => {
    responses['voice:listProviders'] = () =>
      ok({
        ok: true,
        providers: providers(false),
        active: { tts: 'local', stt: 'local' },
      });
    await render();
    const [block] = await fixture.getDeferBlocks();
    byTestId<HTMLButtonElement>('voice-engine-details-stt').click();
    await block.render(DeferBlockState.Complete);
    await settle();

    responses['voice:listProviders'] = () =>
      ok({
        ok: true,
        providers: providers(true),
        active: { tts: 'local', stt: 'local' },
      });
    fixture.debugElement
      .query(By.directive(VoiceDetailsDrawerComponent))
      .componentInstance.changed.emit();
    await settle();

    expect(calls('voice:listProviders').length).toBe(2);
    expect(calls('voice:getProviderConfig').length).toBe(2);
    component.drawerDirection.set(null);
    fixture.detectChanges();
    byTestId('voice-provider-btn-stt')
      .querySelector<HTMLButtonElement>('button[role=combobox]')
      ?.click();
    fixture.detectChanges();
    expect(
      byTestId('voice-provider-option-stt-elevenlabs')
        .closest('[role=option]')
        ?.getAttribute('aria-disabled'),
    ).not.toBe('true');
  });

  describe('hands-free speed control', () => {
    function appStateStub(initial: CommandHandsFreePreset, writeResult = true) {
      const commandCenterHandsFreePreset =
        signal<CommandHandsFreePreset>(initial);
      return {
        commandCenterHandsFreePreset,
        setCommandCenterHandsFreePreset: jest.fn(
          (preset: CommandHandsFreePreset) => {
            commandCenterHandsFreePreset.set(preset);
            return writeResult;
          },
        ),
      };
    }

    async function renderWithAppState(
      appState: ReturnType<typeof appStateStub>,
    ): Promise<void> {
      TestBed.configureTestingModule({
        imports: [VoiceConfigComponent],
        providers: [
          { provide: ClaudeRpcService, useValue: { call } },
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
          { provide: AppStateManager, useValue: appState },
          SettingsSaveFeedbackService,
          SearchVoiceSummaryStore,
        ],
        deferBlockBehavior: DeferBlockBehavior.Manual,
      });
      fixture = TestBed.createComponent(VoiceConfigComponent);
      component = fixture.componentInstance;
      element = fixture.nativeElement as HTMLElement;
      feedback = TestBed.inject(SettingsSaveFeedbackService);
      fixture.detectChanges();
      await settle();
    }

    function speedRadio(preset: CommandHandsFreePreset): HTMLButtonElement {
      return byTestId<HTMLButtonElement>(`settings-hands-free-speed-${preset}`);
    }

    it('defaults to Normal in a radiogroup with the expected label, hint, and per-option waits', async () => {
      await renderWithAppState(appStateStub('normal'));
      const group = byTestId('settings-hands-free-speed');
      expect(group.getAttribute('role')).toBe('radiogroup');
      expect(group.closest('ptah-setting-row')?.textContent).toContain(
        'Hands-free speed',
      );
      expect(group.closest('ptah-setting-row')?.textContent).toContain(
        'How long Ptah waits after you stop talking.',
      );
      expect(group.closest('ptah-setting-row')?.textContent).toContain(
        'a cloud speech service gets more requests.',
      );
      expect(speedRadio('fast').getAttribute('aria-checked')).toBe('false');
      expect(speedRadio('fast').tabIndex).toBe(-1);
      expect(speedRadio('normal').getAttribute('aria-checked')).toBe('true');
      expect(speedRadio('normal').tabIndex).toBe(0);
      expect(speedRadio('patient').getAttribute('aria-checked')).toBe('false');
      expect(speedRadio('patient').tabIndex).toBe(-1);

      const hints =
        byTestId('settings-hands-free-speed-waits').textContent ?? '';
      for (const preset of ['fast', 'normal', 'patient'] as const) {
        const waits = HANDS_FREE_PRESET_WAITS[preset];
        for (const ms of [
          waits.question,
          waits.statement,
          waits.none,
          waits.openHoldMax,
        ]) {
          expect(hints).toContain(`${Number((ms / 1000).toFixed(2))} s`);
        }
      }
    });

    it('shows the persisted preset as checked', async () => {
      await renderWithAppState(appStateStub('patient'));
      expect(speedRadio('patient').getAttribute('aria-checked')).toBe('true');
      expect(speedRadio('normal').getAttribute('aria-checked')).toBe('false');
    });

    it('saves on selection through the save-feedback pattern and supports Undo', async () => {
      const appState = appStateStub('normal');
      await renderWithAppState(appState);

      speedRadio('fast').click();
      await settle();
      expect(appState.setCommandCenterHandsFreePreset).toHaveBeenCalledWith(
        'fast',
      );
      expect(speedRadio('fast').getAttribute('aria-checked')).toBe('true');
      expect(feedback.toast()?.tone).toBe('status');
      expect(feedback.toast()?.message).toContain('hands-free speed');
      expect(feedback.toast()?.canUndo).toBe(true);

      await feedback.undo();
      await settle();
      expect(appState.setCommandCenterHandsFreePreset).toHaveBeenLastCalledWith(
        'normal',
      );
      expect(speedRadio('normal').getAttribute('aria-checked')).toBe('true');
    });

    it('reverts and raises an alert toast when persisting fails, and ignores clicking the active option', async () => {
      const appState = appStateStub('normal', false);
      await renderWithAppState(appState);

      speedRadio('normal').click();
      await settle();
      expect(appState.setCommandCenterHandsFreePreset).not.toHaveBeenCalled();

      speedRadio('patient').click();
      await settle();
      expect(appState.setCommandCenterHandsFreePreset).toHaveBeenNthCalledWith(
        1,
        'patient',
      );
      expect(appState.setCommandCenterHandsFreePreset).toHaveBeenNthCalledWith(
        2,
        'normal',
      );
      expect(speedRadio('normal').getAttribute('aria-checked')).toBe('true');
      expect(feedback.toast()?.tone).toBe('alert');
    });

    it('supports arrow, Home, and End keys with roving focus inside the radiogroup', async () => {
      const appState = appStateStub('normal');
      await renderWithAppState(appState);

      const normal = speedRadio('normal');
      normal.focus();
      normal.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(speedRadio('patient'));
      expect(speedRadio('patient').getAttribute('aria-checked')).toBe('true');

      speedRadio('patient').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(speedRadio('fast'));
      expect(speedRadio('fast').getAttribute('aria-checked')).toBe('true');

      speedRadio('fast').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(speedRadio('patient'));
      expect(speedRadio('patient').getAttribute('aria-checked')).toBe('true');

      speedRadio('patient').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Home', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(speedRadio('fast'));

      speedRadio('fast').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'End', bubbles: true }),
      );
      await settle();
      expect(document.activeElement).toBe(speedRadio('patient'));
    });
  });
});
