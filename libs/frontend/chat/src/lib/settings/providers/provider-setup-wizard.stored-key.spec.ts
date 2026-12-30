/**
 * Stored-key probes for modes that send a URL — PR 581 review round 1.
 *
 * No shipped registry entry is a local-native / local-proxy provider with an
 * optional key (`ollama-cloud` is `isLocal: false`, so the wizard treats it as
 * `apiKey`). These fixtures add synthetic entries so the local branch of
 * `usesStoredKey` and its saved-URL guard are exercised directly. The host binds
 * a stored key to the SAVED endpoint (`DraftVerificationService.bindStoredDraft`),
 * so the wizard must only ask for `{ kind: 'stored' }` with exactly that URL.
 */

jest.mock('@ptah-extension/shared', () => {
  const actual = jest.requireActual('@ptah-extension/shared');
  const fixtures = [
    {
      ...actual.getAnthropicProvider('ollama'),
      id: 'fixture-local',
      name: 'Fixture Local',
      baseUrl: 'http://127.0.0.1:1111',
      isLocal: true,
      requiresProxy: false,
      supportsOptionalApiKey: true,
    },
    {
      ...actual.getAnthropicProvider('lm-studio'),
      id: 'fixture-proxy',
      name: 'Fixture Proxy',
      baseUrl: 'http://127.0.0.1:1112',
      isLocal: true,
      requiresProxy: true,
      supportsOptionalApiKey: true,
    },
    {
      ...actual.getAnthropicProvider('openrouter'),
      id: 'my-endpoint',
      name: 'My endpoint',
      baseUrl: 'http://custom.example:3333',
      isCustom: true,
    },
  ];
  return {
    ...actual,
    getAllAnthropicProviders: () => [
      ...actual.getAllAnthropicProviders(),
      ...fixtures,
    ],
    getAnthropicProvider: (id: string) =>
      fixtures.find((entry) => entry.id === id) ??
      actual.getAnthropicProvider(id),
  };
});

import { By } from '@angular/platform-browser';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { ProvidersConnectionSetupService } from '@ptah-extension/core';
import { PROVIDER_MODELS_LOADER } from '@ptah-extension/ui';
import type {
  AuthVerifyDraftConnectionParams,
  AuthVerifyDraftConnectionResult,
} from '@ptah-extension/shared';
import {
  ProviderSetupWizardComponent,
  type ProviderWizardCommit,
} from './provider-setup-wizard.component';

const SAVED = 'http://saved.example:2222';

function verifyEcho() {
  return jest.fn(
    (
      params: AuthVerifyDraftConnectionParams,
    ): Promise<AuthVerifyDraftConnectionResult> =>
      Promise.resolve({
        probeId: params.probeId,
        outcome: 'verified',
        reason: null,
        detail: null,
        latencyMs: 1,
        modelUsed: 'm',
        checkedAt: '2026-09-22T10:00:00.000Z',
      }),
  );
}

describe('ProviderSetupWizardComponent — stored key with a saved endpoint', () => {
  let fixture: ComponentFixture<ProviderSetupWizardComponent>;
  let verify: ReturnType<typeof verifyEcho>;
  const createdCustomId = jest.fn<string | null, [symbol]>(() => null);

  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement,
    ) {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
      this.removeAttribute('open');
    };
  });

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ProviderSetupWizardComponent],
      providers: [
        {
          provide: ProvidersConnectionSetupService,
          useValue: { createdCustomId },
        },
        {
          provide: PROVIDER_MODELS_LOADER,
          useValue: { listModels: jest.fn().mockResolvedValue({ models: [] }) },
        },
      ],
    }).compileComponents();
    createdCustomId.mockReturnValue(null);
    verify = verifyEcho();
    fixture = TestBed.createComponent(ProviderSetupWizardComponent);
    fixture.componentRef.setInput('open', true);
    fixture.componentRef.setInput('verifyDraftConnection', verify);
    fixture.componentRef.setInput(
      'cancelDraftVerification',
      jest.fn(() => Promise.resolve({ cancelled: true })),
    );
    fixture.componentRef.setInput('existingCredentialPresent', true);
    fixture.detectChanges();
  });

  const el = () =>
    (document.querySelector(
      '[data-testid="native-drawer-panel"]',
    ) as HTMLElement | null) ?? (fixture.nativeElement as HTMLElement);
  const q = (id: string) =>
    el().querySelector<HTMLElement>(`[data-testid="${id}"]`);
  function click(id: string) {
    (q(id) as HTMLButtonElement | null)?.click();
    fixture.detectChanges();
  }
  function selectProvider(id: string) {
    el()
      .querySelector<HTMLInputElement>(
        `input[name="wizard-provider"][value="${id}"]`,
      )
      ?.click();
    fixture.detectChanges();
  }
  function loadSetup(providerId: string, baseUrl: string, custom = false) {
    fixture.componentRef.setInput('initialSetup', {
      providerId,
      baseUrl,
      tiers: { sonnet: null, opus: null, haiku: null },
      ...(custom
        ? { customName: 'My endpoint', customProtocol: 'openai' as const }
        : {}),
    });
    fixture.detectChanges();
  }
  function typeUrl(value: string) {
    typeField('wizard-base-url', value);
  }
  function typeField(id: string, value: string) {
    const input = q(id) as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  async function settle() {
    await Promise.resolve();
    await Promise.resolve();
    fixture.detectChanges();
  }
  const lastParams = () =>
    verify.mock.calls.at(-1)?.[0] as AuthVerifyDraftConnectionParams;

  it.each(['fixture-local', 'fixture-proxy'])(
    '%s: probes the stored key against the SAVED endpoint and reviews it as unchanged',
    async (providerId) => {
      selectProvider(providerId);
      loadSetup(providerId, SAVED);
      click('wizard-continue');
      expect(q('wizard-local-stored-key')?.textContent).toContain('Key saved');
      click('wizard-continue');
      click('wizard-verify-start');
      expect(lastParams()).toMatchObject({
        providerId,
        credential: { kind: 'stored' },
        baseUrl: SAVED,
      });
      await settle();
      click('wizard-continue');
      click('wizard-continue');
      expect(q('wizard-review-credential')?.textContent?.trim()).toBe(
        'Saved key (unchanged)',
      );
    },
  );

  it.each(['fixture-local', 'fixture-proxy'])(
    '%s: an edited URL is a new destination — no stored-key request is sent',
    async (providerId) => {
      selectProvider(providerId);
      loadSetup(providerId, SAVED);
      click('wizard-continue');
      typeUrl('http://elsewhere.example:9999');
      expect(q('wizard-local-stored-key')).toBeNull();
      click('wizard-continue');
      click('wizard-verify-start');
      expect(lastParams().credential).toBeUndefined();
      expect(lastParams().baseUrl).toBe('http://elsewhere.example:9999');
    },
  );

  it('compares against the saved override, not the registry default, when setup loads late', async () => {
    selectProvider('fixture-local');
    click('wizard-continue');
    // Setup not loaded yet: the draft holds the registry default, and the saved
    // endpoint is unknown, so no stored-key probe is offered.
    expect((q('wizard-base-url') as HTMLInputElement).value).toBe(
      'http://127.0.0.1:1111',
    );
    expect(q('wizard-local-stored-key')).toBeNull();
    click('wizard-continue');
    click('wizard-verify-start');
    expect(lastParams().credential).toBeUndefined();
    await settle();

    // The saved override arrives: the draft follows it and the stored key binds to it.
    click('wizard-back');
    loadSetup('fixture-local', SAVED);
    expect((q('wizard-base-url') as HTMLInputElement).value).toBe(SAVED);
    expect(q('wizard-local-stored-key')).not.toBeNull();

    // Typing the registry default back is a different destination from the saved override.
    typeUrl('http://127.0.0.1:1111');
    expect(q('wizard-local-stored-key')).toBeNull();
  });

  it('custom endpoint: the stored key follows the saved URL and is withdrawn when the URL is edited', async () => {
    fixture.componentRef.setInput('deepLinkProviderId', 'my-endpoint');
    fixture.detectChanges();
    loadSetup('my-endpoint', SAVED, true);
    click('wizard-continue');
    expect(q('wizard-custom-stored-key')).not.toBeNull();
    click('wizard-continue');
    click('wizard-verify-start');
    expect(lastParams()).toMatchObject({
      providerId: 'my-endpoint',
      authMode: 'custom',
      credential: { kind: 'stored' },
      baseUrl: SAVED,
    });
    await settle();

    click('wizard-back');
    typeUrl('http://moved.example:4444');
    expect(q('wizard-custom-stored-key')).toBeNull();
    // A custom endpoint needs a key; with no stored key for the new URL, verification cannot start.
    expect((q('wizard-continue') as HTMLButtonElement).disabled).toBe(true);
  });

  it.each([
    [false, null],
    [true, 'http://moved.example:4444'],
  ])(
    'custom endpoint: sends the address only after an edit (%s)',
    (edited, expected) => {
      fixture.componentRef.setInput('deepLinkProviderId', 'my-endpoint');
      fixture.detectChanges();
      loadSetup('my-endpoint', SAVED, true);
      click('wizard-continue');
      if (edited) typeUrl('http://moved.example:4444');
      const wizard = fixture.componentInstance as unknown as {
        buildCommit(): { baseUrl: string | null; customIntent: string };
      };
      expect(wizard.buildCommit().baseUrl).toBe(expected);
      expect(wizard.buildCommit().customIntent).toBe('edit');
    },
  );

  it('skips existing custom IDs as well as built-ins when naming a new connection', () => {
    fixture.componentRef.setInput(
      'reservedCustomIds',
      new Set(['cursor-2', 'cursor-3', 'my-gateway']),
    );
    const wizard = fixture.componentInstance as unknown as {
      _selection: { set(value: unknown): void };
      _customName: { set(value: string): void };
      verifyProviderId(): string;
    };
    wizard._selection.set({ kind: 'custom' });
    wizard._customName.set('Cursor');
    expect(wizard.verifyProviderId()).toBe('cursor-4');
    wizard._customName.set('My gateway');
    expect(wizard.verifyProviderId()).toBe('my-gateway-2');
  });

  function attemptCreate() {
    const wizard = fixture.componentInstance as unknown as {
      _selection: { set(value: unknown): void };
      _customName: { set(value: string): void };
      _tiers: Record<string, { set(value: string): void }>;
      verifyProviderId(): string;
      onCommit(): void;
      applySelection(selection: { kind: 'custom' }): void;
      buildCommit(): ProviderWizardCommit;
    };
    wizard._selection.set({ kind: 'custom' });
    wizard._customName.set('My gateway');
    for (const tier of Object.values(wizard._tiers)) tier.set('invented-model');
    const emitted = jest.fn();
    fixture.componentInstance.commitRequested.subscribe(emitted);
    wizard.onCommit();
    expect(emitted).toHaveBeenCalledTimes(1);
    const first: ProviderWizardCommit = emitted.mock.calls[0][0];
    fixture.componentRef.setInput('commitState', 'failed');
    return { wizard, first };
  }

  function commitVerifiedDraft() {
    expect(q('wizard-verify-success')).not.toBeNull();
    click('wizard-continue');
    const pickers = fixture.debugElement.queryAll(
      By.css('ptah-provider-model-picker'),
    );
    for (const picker of pickers) {
      picker.triggerEventHandler('selectionChange', {
        model: 'invented-model',
      });
    }
    fixture.detectChanges();
    click('wizard-continue');
    click('wizard-commit');
  }

  async function failCustomCreate() {
    const commits: ProviderWizardCommit[] = [];
    fixture.componentInstance.commitRequested.subscribe((commit) =>
      commits.push(commit),
    );
    fixture.componentRef.setInput('existingCredentialPresent', false);
    click('wizard-provider-custom-radio');
    typeField('wizard-custom-name', 'My gateway');
    click('wizard-protocol-openai');
    click('wizard-continue');
    typeUrl(SAVED);
    typeField('wizard-api-key', 'invented-key');
    click('wizard-continue');
    click('wizard-verify-start');
    await settle();
    commitVerifiedDraft();
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({
      providerId: 'my-gateway',
      customIntent: 'create',
      verified: { probeId: lastParams().probeId },
    });
    fixture.componentRef.setInput('commitState', 'failed');
    fixture.detectChanges();
    return commits;
  }

  function renameAndReturnToVerify(name: string) {
    for (let i = 0; i < 4; i++) click('wizard-back');
    typeField('wizard-custom-name', name);
    click('wizard-continue');
    click('wizard-continue');
  }

  it.each([
    ['rename', 'new-gateway'],
    ['collision', 'my-gateway-2'],
  ])(
    'requires a new probe after a failed create and %s',
    async (reason, providerId) => {
      const commits = await failCustomCreate();
      if (reason === 'rename') renameAndReturnToVerify('New gateway');
      else {
        fixture.componentRef.setInput(
          'reservedCustomIds',
          new Set(['my-gateway']),
        );
        fixture.detectChanges();
      }
      expect(q('wizard-verify-start')).not.toBeNull();
      expect(q('wizard-verify-success')).toBeNull();
      expect(q('wizard-continue')).toHaveProperty('disabled', true);
      click('wizard-verify-start');
      await settle();
      expect(verify).toHaveBeenCalledTimes(2);
      expect(lastParams().providerId).toBe(providerId);
      expect(lastParams().probeId).not.toBe(commits[0].verified?.probeId);
      commitVerifiedDraft();
      expect(commits).toHaveLength(2);
      expect(commits[1]).toMatchObject({
        providerId,
        customIntent: 'create',
        verified: { probeId: lastParams().probeId },
      });
    },
  );

  it.each(['same slug', 'confirmed ID'])(
    'keeps the verified probe when renaming with the %s',
    async (reason) => {
      const commits = await failCustomCreate();
      if (reason === 'confirmed ID') {
        createdCustomId.mockReturnValue('my-gateway');
        fixture.componentRef.setInput(
          'reservedCustomIds',
          new Set(['my-gateway']),
        );
      }
      renameAndReturnToVerify(
        reason === 'same slug' ? 'MY GATEWAY' : 'New gateway',
      );
      expect(q('wizard-verify-start')).toBeNull();
      commitVerifiedDraft();
      expect(verify).toHaveBeenCalledTimes(1);
      expect(commits[1]).toMatchObject({
        providerId: 'my-gateway',
        verified: commits[0].verified,
      });
    },
  );

  it('keeps verification when an existing custom entry is renamed', async () => {
    fixture.componentRef.setInput('deepLinkProviderId', 'my-endpoint');
    fixture.detectChanges();
    loadSetup('my-endpoint', SAVED, true);
    click('wizard-continue');
    click('wizard-continue');
    click('wizard-verify-start');
    await settle();
    click('wizard-back');
    click('wizard-back');
    typeField('wizard-custom-name', 'New display name');
    click('wizard-continue');
    click('wizard-continue');
    expect(q('wizard-verify-success')).not.toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it.each(['close', 'selection'])(
    'keeps only a confirmed ID until %s',
    (reset) => {
      const { wizard, first } = attemptCreate();
      expect(typeof first.customDraftToken).toBe('symbol');
      createdCustomId.mockImplementation((token) =>
        token === first.customDraftToken ? first.providerId : null,
      );
      fixture.componentRef.setInput(
        'reservedCustomIds',
        new Set(['my-gateway']),
      );
      expect(wizard.verifyProviderId()).toBe('my-gateway');
      expect(wizard.buildCommit().customDraftToken).toBe(
        first.customDraftToken,
      );
      if (reset === 'close') {
        fixture.componentRef.setInput('open', false);
        fixture.detectChanges();
        fixture.componentRef.setInput('open', true);
        fixture.detectChanges();
        wizard._selection.set({ kind: 'custom' });
      } else wizard.applySelection({ kind: 'custom' });
      wizard._customName.set('My gateway');
      expect(wizard.verifyProviderId()).toBe('my-gateway-2');
      expect(wizard.buildCommit().customDraftToken).not.toBe(
        first.customDraftToken,
      );
    },
  );

  it('keeps the saved credential summary after clearing the committed key draft', () => {
    const wizard = fixture.componentInstance as unknown as {
      _selection: { set(value: unknown): void };
      _apiKeyDraft: { set(value: string): void; (): string };
      credentialReviewLabel(): string;
    };
    fixture.componentRef.setInput('existingCredentialPresent', false);
    wizard._selection.set({ kind: 'custom' });
    wizard._apiKeyDraft.set('invented-key');
    fixture.componentRef.setInput('commitState', 'saved');
    fixture.detectChanges();
    expect(wizard._apiKeyDraft()).toBe('');
    expect(wizard.credentialReviewLabel()).toBe('Key saved');
  });

  it.each([
    ['Codex', 'codex-2'],
    ['Antigravity', 'antigravity-2'],
    ['Cursor', 'cursor-2'],
    ['OpenRouter', 'openrouter-2'],
    ['My gateway', 'my-gateway'],
  ])('custom endpoint: "%s" gets the free ID %s', (name, id) => {
    const wizard = fixture.componentInstance as unknown as {
      _selection: { set(value: unknown): void };
      _customName: { set(value: string): void };
      verifyProviderId(): string;
      buildCommit(): { customIntent: string };
    };
    wizard._selection.set({ kind: 'custom' });
    wizard._customName.set(name);
    expect(wizard.verifyProviderId()).toBe(id);
    expect(wizard.buildCommit().customIntent).toBe('create');
  });
});
