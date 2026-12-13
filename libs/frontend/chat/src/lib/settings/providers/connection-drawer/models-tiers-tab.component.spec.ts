import { CONNECTION_DISPLAY_NAMES, modelListErrorText } from '@ptah-extension/shared';
import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ProvidersSettingsStateService, type ProvidersConnection, type ProvidersSettingsCommit, type ProvidersSettingsSection,
} from '@ptah-extension/core';
import { PROVIDER_MODELS_LOADER, ProviderModelPickerComponent } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { ModelsTiersTabComponent, tiersApply } from './models-tiers-tab.component';
import { isDisabledControl } from '../../feedback/busy-disabled.testing';

type Tiers = { sonnet: string | null; opus: string | null; haiku: string | null };
const idle: ProvidersSettingsCommit = { status: 'idle', saved: [], unsaved: [], unconfirmed: [], refreshFailed: false, message: null };
const ready = <T>(data: T): ProvidersSettingsSection<T> => ({ status: 'ready', data, error: null });
const connection = (overrides: Partial<ProvidersConnection> = {}): ProvidersConnection => ({
  id: 'z-ai', name: 'Kimi Code', authMode: 'apiKey', hasKey: true, configured: true, custom: false,
  defaultsResolvable: true, accountLabel: null, tokenStale: false, ...overrides,
});
const CONTEXT = { scopeKey: 'workspace', activePath: '/workspace' };

class StateStub {
  readonly tiers = signal<ProvidersSettingsSection<Tiers>>({ status: 'unloaded', data: null, error: null });
  readonly commit = signal<ProvidersSettingsCommit>(idle);
  readonly context = signal<typeof CONTEXT | null>(CONTEXT);
  readonly reviewContext = jest.fn(() => this.context());
  readonly refreshTiers = jest.fn(async (_params: unknown) => undefined);
  /** Each write saves and reads back the tier the way the real commit service reports it. */
  readonly setMainAgentTier = jest.fn(async (_id: string, tier: keyof Tiers, model: string, _context: unknown) => {
    this.commit.set({ ...idle, status: 'saved', saved: [`Main agent ${tier} model`] });
    this.tiers.update((section) => ready({ ...(section.data as Tiers), [tier]: model || null }));
    return true;
  });
}

describe('tiersApply', () => {
  it('excludes native Claude auth, whose SDK keeps its own model defaults', () => {
    expect(tiersApply({ id: 'z-ai', authMode: 'apiKey' })).toBe(true);
    expect(tiersApply({ id: 'anthropic', authMode: 'apiKey' })).toBe(false);
    expect(tiersApply({ id: 'claude-cli', authMode: 'cli' })).toBe(false);
  });
});

describe('ModelsTiersTabComponent', () => {
  let fixture: ComponentFixture<ModelsTiersTabComponent>;
  let element: HTMLElement;
  let state: StateStub;

  beforeEach(() => {
    state = new StateStub();
    TestBed.configureTestingModule({
      imports: [ModelsTiersTabComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        SettingsSaveFeedbackService,
        { provide: PROVIDER_MODELS_LOADER, useValue: { listModels: jest.fn().mockResolvedValue({ totalCount: 2, models: [
          { id: 'k3', name: 'K3', supportsToolUse: true }, { id: 'kimi-for-coding', name: 'Kimi for Coding', supportsToolUse: false },
        ] }) } },
      ],
    });
    fixture = TestBed.createComponent(ModelsTiersTabComponent);
    element = fixture.nativeElement as HTMLElement;
  });
  afterEach(() => { fixture.destroy(); TestBed.resetTestingModule(); jest.useRealTimers(); });

  const query = <T extends HTMLElement = HTMLElement>(id: string) => element.querySelector<T>(`[data-testid="${id}"]`);
  function render(value: ProvidersConnection = connection()) {
    fixture.componentRef.setInput('connection', value);
    fixture.detectChanges();
  }
  function picker(tier: string): ProviderModelPickerComponent {
    return fixture.debugElement.query(By.css(`[data-tier="${tier}"] ptah-provider-model-picker`)).componentInstance as ProviderModelPickerComponent;
  }
  /** Microtasks only: `whenStable` would wait out the toast's 8 s auto-dismiss timer. */
  async function flush() { for (let i = 0; i < 10; i += 1) await Promise.resolve(); fixture.detectChanges(); }
  /** Real-timer wait past the toast's 50 ms announce tick, then the text of an inline live region. */
  async function announced(region: 'status' | 'alert'): Promise<string | undefined> {
    await new Promise((resolve) => setTimeout(resolve, 60));
    fixture.detectChanges();
    return query(`settings-toast-inline-live-${region}`)?.textContent?.trim();
  }

  it('reads this connection\'s main-agent tiers, with a busy skeleton until they load', () => {
    render();
    expect(state.refreshTiers).toHaveBeenCalledWith({ providerId: 'z-ai', scope: 'mainAgent' });
    expect(query('models-skeleton')?.getAttribute('aria-busy')).toBe('true');
    state.tiers.set(ready({ sonnet: 'k3', opus: null, haiku: null }));
    fixture.detectChanges();
    expect(query('models-skeleton')).toBeNull();
    expect(query('models-current-sonnet')?.textContent).toContain('k3');
    expect(query('models-current-opus')?.textContent).toContain('Provider default');
  });

  it('a failed read offers Retry instead of an empty mapping', () => {
    render();
    state.tiers.set({ status: 'error', data: null, error: 'Could not load this section. Retry.' });
    fixture.detectChanges();
    expect(query('models-error')?.getAttribute('role')).toBe('alert');
    query('models-error')?.querySelector('button')?.click();
    expect(state.refreshTiers).toHaveBeenCalledTimes(2);
  });

  it('renders one searchable picker per tier, pinned to this connection (#34, #35, #38)', () => {
    render();
    state.tiers.set(ready({ sonnet: 'k3', opus: null, haiku: null }));
    fixture.detectChanges();
    for (const tier of ['sonnet', 'opus', 'haiku']) {
      expect(picker(tier).searchable()).toBe(true);
      expect(picker(tier).fixedProvider()).toBe('z-ai');
      expect(picker(tier).defaultTier()).toBe(tier);
    }
    expect(picker('sonnet').model()).toBe('k3');
  });

  it.each(['gemini-api', 'codex-api'] as const)('directs %s model errors to Credentials in every tier', async id => {
    const loader = TestBed.inject(PROVIDER_MODELS_LOADER);
    jest.mocked(loader.listModels).mockResolvedValue({
      models: [], totalCount: 0, failureReason: 'no-key', error: modelListErrorText('no-key', id),
    });
    const name = CONNECTION_DISPLAY_NAMES[id];
    render(connection({ id, name, hasKey: false }));
    state.tiers.set(ready({ sonnet: null, opus: null, haiku: null }));
    fixture.detectChanges();
    await flush();
    const errors = element.querySelectorAll('[data-testid="provider-model-picker-error"]');
    expect(errors).toHaveLength(3);
    errors.forEach(error => {
      expect(error.textContent).toContain('add an API key for ' + name + ' on the Credentials tab');
      expect(error.textContent).not.toContain(id);
      expect(error.textContent).not.toContain('in Settings');
    });
    expect(jest.mocked(loader.listModels).mock.calls).toEqual([[id], [id], [id]]);
  });

  it('reads, saves and undoes Gemini API tiers in the Antigravity catalogue while keeping API labels', async () => {
    render(connection({ id: 'gemini-api', name: 'Antigravity (API)' }));
    expect(state.refreshTiers.mock.calls).toEqual([[{ providerId: 'antigravity-cli', scope: 'mainAgent' }]]);
    state.tiers.set(ready({ sonnet: null, opus: 'previous', haiku: null }));
    fixture.detectChanges();
    expect(query('models-shared-note')?.textContent?.trim()).toBe(
      'Same models as Antigravity (subscription). Usage and limits are tracked separately.',
    );
    expect(picker('opus').fixedProvider()).toBe('gemini-api');
    expect(picker('opus').model()).toBe('previous');
    picker('opus').selectionChange.emit({ provider: 'gemini-api', model: 'replacement' });
    await flush();
    expect(await announced('status')).toBe('Saved Antigravity (API) opus tier model to All Ptah apps.');
    query('settings-toast-inline-undo')?.click();
    await flush();
    expect(state.setMainAgentTier.mock.calls).toEqual([
      ['antigravity-cli', 'opus', 'replacement', CONTEXT],
      ['antigravity-cli', 'opus', 'previous', CONTEXT],
    ]);
  });

  it.each([connection(), connection({ id: 'antigravity-cli', authMode: 'cli', name: 'Antigravity (subscription)', hasKey: false })])(
    'omits the shared-models note for $id', (value) => {
      render(value);
      expect(query('models-shared-note')).toBeNull();
    },
  );

  it('native Claude auth shows a note and reads no tiers', () => {
    render(connection({ id: 'claude-cli', name: 'Claude (subscription)', authMode: 'cli', hasKey: false }));
    expect(query('models-native-note')?.textContent).toContain("uses Claude's own model defaults");
    expect(element.querySelector('ptah-provider-model-picker')).toBeNull();
    expect(state.refreshTiers).not.toHaveBeenCalled();
  });

  it('a provider-session CLI (Kimi Code) names its own CLI, not Claude (#1587)', () => {
    render(connection({ id: 'kimi-cli', name: 'Kimi Code', authMode: 'cli', hasKey: false }));
    const note = query('models-native-note')?.textContent ?? '';
    expect(note).toContain('Kimi Code uses the model selected in the Kimi Code CLI');
    expect(note).not.toContain('Claude');
    expect(element.querySelector('ptah-provider-model-picker')).toBeNull();
  });

  describe('save on selection with Undo (D2)', () => {
    beforeEach(() => {
      render();
      state.tiers.set(ready({ sonnet: null, opus: 'k3', haiku: null }));
      fixture.detectChanges();
    });

    it('a selection saves through setMainAgentTier; Undo is a second real write of the previous value', async () => {
      picker('opus').selectionChange.emit({ provider: 'z-ai', model: 'kimi-for-coding' });
      await flush();
      expect(state.setMainAgentTier).toHaveBeenCalledWith('z-ai', 'opus', 'kimi-for-coding', CONTEXT);
      expect(query('settings-toast-inline')?.textContent).toContain('Saved Kimi Code opus tier model to All Ptah apps.');
      expect(await announced('status')).toBe('Saved Kimi Code opus tier model to All Ptah apps.');
      expect(await announced('alert')).toBe('');
      query('settings-toast-inline-undo')?.click();
      await flush();
      expect(state.setMainAgentTier).toHaveBeenLastCalledWith('z-ai', 'opus', 'k3', CONTEXT);
      expect(state.setMainAgentTier).toHaveBeenCalledTimes(2);
      expect(query('settings-toast-inline-undo')).toBeNull();
    });

    it('Default clears the tier (an empty model) and Undo restores it', async () => {
      query('models-default-opus')?.click();
      await flush();
      expect(state.setMainAgentTier).toHaveBeenCalledWith('z-ai', 'opus', '', CONTEXT);
      expect(query('models-current-opus')?.textContent).toContain('Provider default');
      query('settings-toast-inline-undo')?.click();
      await flush();
      expect(state.setMainAgentTier).toHaveBeenLastCalledWith('z-ai', 'opus', 'k3', CONTEXT);
    });

    it('re-selecting the stored model writes nothing', async () => {
      picker('opus').selectionChange.emit({ provider: 'z-ai', model: 'k3' });
      await flush();
      expect(state.setMainAgentTier).not.toHaveBeenCalled();
    });

    it('a failed write is never reported as saved and offers no Undo (D15)', async () => {
      state.setMainAgentTier.mockImplementationOnce(async () => {
        state.commit.set({ ...idle, status: 'failed', unsaved: ['Main agent opus model'], message: 'Main agent opus model was not saved.' });
        return true;
      });
      picker('opus').selectionChange.emit({ provider: 'z-ai', model: 'kimi-for-coding' });
      await flush();
      expect(query('settings-toast-inline')?.textContent).toContain('Could not save');
      expect(await announced('alert')).toContain('Could not save');
      expect(await announced('status')).toBe('');
      expect(query('settings-toast-inline')?.textContent).not.toContain('Saved');
      expect(query('settings-toast-inline-undo')).toBeNull();
    });

    it('pickers and Default are disabled while a save runs or the edit context is not loaded (D3)', () => {
      state.commit.set({ ...idle, status: 'saving' });
      fixture.detectChanges();
      expect(picker('opus').disabled()).toBe(true);
      expect(isDisabledControl(query<HTMLButtonElement>('models-default-opus'))).toBe(true);
      state.commit.set(idle);
      state.context.set(null);
      fixture.detectChanges();
      expect(picker('opus').disabled()).toBe(true);
    });
  });
});
