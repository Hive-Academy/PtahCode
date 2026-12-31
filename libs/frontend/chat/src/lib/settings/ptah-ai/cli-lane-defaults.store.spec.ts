import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ProvidersSettingsStateService,
  VSCodeService,
} from '@ptah-extension/core';
import { type CliLaneDefaults } from '@ptah-extension/shared';
import {
  SettingsSaveFeedbackService,
  type SettingsSaveRequest,
} from '../feedback/settings-save-feedback.service';
import { CliLaneDefaultsStore } from './cli-lane-defaults.store';

type Choice = NonNullable<CliLaneDefaults['codex']>;
const lower: Choice = { permission: 'plan', network: 'deny' };
const full: Choice = { permission: 'yolo', network: 'allow' };
const supported = { state: 'supported', networkModes: ['allow', 'deny'] };

describe('CliLaneDefaultsStore remote permission transitions', () => {
  let store: CliLaneDefaultsStore;
  let request: SettingsSaveRequest;
  let remote: boolean;
  let capable: boolean;
  let saveSettings: jest.Mock;
  let save: jest.Mock;
  const saved = signal<Choice | undefined>(full);
  const fullDefault = signal(true);
  beforeEach(() => {
    remote = true;
    capable = false;
    saved.set(full);
    fullDefault.set(true);
    saveSettings = jest.fn(async () => true);
    save = jest.fn(async (value: SettingsSaveRequest) => {
      request = value;
      await value.write();
    });
    TestBed.configureTestingModule({
      providers: [
        CliLaneDefaultsStore,
        {
          provide: VSCodeService,
          useValue: {
            get fullAutoAvailable() {
              return !remote || capable;
            },
          },
        },
        {
          provide: SettingsSaveFeedbackService,
          useValue: { saving: () => false, save },
        },
        {
          provide: ProvidersSettingsStateService,
          useValue: {
            reviewContext: () => ({}),
            saveSettings,
            orchestration: () => ({
              data: {
                cliLaneDefaults: { codex: saved() },
                detectedClis: [
                  {
                    cli: 'codex',
                    manifest: {
                      permissionModes: {
                        plan: supported,
                        ask: supported,
                        'auto-edit': supported,
                        yolo: fullDefault()
                          ? supported
                          : { state: 'unsupported', networkModes: [] },
                      },
                      networkModes: {
                        allow: { state: 'supported' },
                        deny: { state: 'supported' },
                      },
                    },
                  },
                ],
              },
            }),
          },
        },
      ],
    });
    store = TestBed.inject(CliLaneDefaultsStore);
  });

  it('offers no Undo that would restore full access after lowering it', async () => {
    await store.save('codex', 'Codex', lower);
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(request.undo).toBeNull();
  });

  it('refuses reset to inherited full access and rechecks a deferred reset', async () => {
    saved.set(lower);
    await store.reset('codex', 'Codex');
    expect(save).not.toHaveBeenCalled();
    saved.set(full);
    await store.reset('codex', 'Codex');
    expect(saveSettings).toHaveBeenCalledTimes(1);
    saved.set(lower);
    expect(await request.write()).toBe(false);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it('suppresses Undo after reset lowers an explicit full-access default', async () => {
    fullDefault.set(false);
    await store.reset('codex', 'Codex');
    expect(saveSettings).toHaveBeenCalledTimes(1);
    expect(request.undo).toBeNull();
  });

  it('rechecks an offered full-access Undo against the latest state', async () => {
    await store.save('codex', 'Codex', full);
    expect(request.undo).not.toBeNull();
    saved.set(lower);
    expect(await request.undo!()).toBe(false);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });

  it('allows full-access save and reset on a capable device', async () => {
    capable = true;
    saved.set(lower);
    await store.save('codex', 'Codex', full);
    await store.reset('codex', 'Codex');
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  it('preserves desktop Undo and reset behavior', async () => {
    remote = false;
    await store.save('codex', 'Codex', lower);
    saved.set(lower);
    await request.undo!();
    await store.reset('codex', 'Codex');
    expect(saveSettings).toHaveBeenCalledTimes(3);
  });

  it('refuses remote reset when a saved Codex row holds only network: allow', async () => {
    saved.set({ network: 'allow' });
    await store.reset('codex', 'Codex');
    expect(save).not.toHaveBeenCalled();
    expect(saveSettings).not.toHaveBeenCalled();
  });

  it('refuses remote full-access undo when the host row changed to network: allow only', async () => {
    await store.save('codex', 'Codex', full);
    expect(request.undo).not.toBeNull();
    saved.set({ network: 'allow' });
    expect(await request.undo?.()).toBe(false);
    expect(saveSettings).toHaveBeenCalledTimes(1);
  });
});
