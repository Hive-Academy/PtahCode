import {
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import { signal } from '@angular/core';
import { CodexSignInService } from '@ptah-extension/core';
import type { CodexLoginState } from '@ptah-extension/shared';
import {
  CLAUDE_CODE_NPM_INSTALL_COMMAND,
  CLAUDE_CODE_SIGN_IN_COMMAND,
  type ProvidersConnection,
} from '@ptah-extension/core';
import type {
  AuthVerifyDraftConnectionParams,
  AuthVerifyDraftConnectionResult,
} from '@ptah-extension/shared';
import {
  CredentialsTabComponent,
  replaceKeyDraft,
  type CredentialsCommit,
  type ReplaceKeyRequest,
} from './credentials-tab.component';
import type { ConnectionKind } from './connection-kind';
import { isDisabledControl } from '../../feedback/busy-disabled.testing';
import { SettingsSaveFeedbackService } from '../../feedback/settings-save-feedback.service';
import { CodexAgentBehaviorComponent } from './codex-agent-behavior.component';
import { CodexApiKeyBlockComponent } from './codex-api-key-block.component';
import { GeminiApiKeyBlockComponent } from './gemini-api-key-block.component';
import { ChangeDetectionStrategy, Component } from '@angular/core';

@Component({
  selector: 'ptah-codex-agent-behavior',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template:
    '<section data-testid="agent-behavior-stub">Agent behavior</section>',
})
class AgentBehaviorStub {}

@Component({
  selector: 'ptah-codex-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<section data-testid="codex-api-key-stub"></section>',
})
class CodexApiKeyStub {}

@Component({
  selector: 'ptah-gemini-api-key-block',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<section data-testid="gemini-api-key-stub"></section>',
})
class GeminiApiKeyStub {}

const connection = (
  overrides: Partial<ProvidersConnection> = {},
): ProvidersConnection => ({
  id: 'requesty',
  name: 'Requesty',
  authMode: 'apiKey',
  hasKey: true,
  configured: true,
  custom: false,
  defaultsResolvable: true,
  accountLabel: null,
  tokenStale: false,
  ...overrides,
});
const result = (
  probeId: string,
  overrides: Partial<AuthVerifyDraftConnectionResult> = {},
): AuthVerifyDraftConnectionResult => ({
  probeId,
  outcome: 'verified',
  reason: null,
  detail: null,
  latencyMs: 92,
  modelUsed: 'k3',
  checkedAt: '2026-09-30T10:00:00Z',
  ...overrides,
});
const SETUP = {
  baseUrl: 'https://gateway.example/v1',
  tiers: { sonnet: 'k3', opus: null, haiku: 'kimi-for-coding' },
};

/** Resolves each check only when the test says so, so in-flight states are observable. */
class ProbeHost {
  readonly calls: AuthVerifyDraftConnectionParams[] = [];
  private pending: ((value: AuthVerifyDraftConnectionResult) => void)[] = [];
  readonly verify = jest.fn((params: AuthVerifyDraftConnectionParams) => {
    this.calls.push(params);
    return new Promise<AuthVerifyDraftConnectionResult>((resolve) =>
      this.pending.push(resolve),
    );
  });
  readonly cancel = jest.fn(async () => ({ cancelled: true }));
  settle(overrides: Partial<AuthVerifyDraftConnectionResult> = {}) {
    const params = this.calls[this.calls.length - 1];
    this.pending.shift()?.(result(params.probeId, overrides));
  }
}

describe('replaceKeyDraft', () => {
  const request: ReplaceKeyRequest = {
    key: 'sk-new',
    probeId: 'drawer-probe-1',
  };

  it('writes the credential only, connect-only, keeping the stored tiers unedited', () => {
    const draft = replaceKeyDraft(connection(), request, SETUP);
    expect(draft).toMatchObject({
      providerId: 'requesty',
      authMode: 'apiKey',
      credential: { kind: 'apiKey', value: 'sk-new' },
      baseUrl: null,
      verified: { probeId: 'drawer-probe-1' },
      editedTiers: [],
      saveTo: 'global',
      activation: 'connect-only',
      tiers: { everyday: 'k3', complex: '', fast: 'kimi-for-coding' },
      tierSnapshot: { everyday: 'k3', complex: null, fast: 'kimi-for-coding' },
    });
  });

  it('a custom entry is written as a key only, so its metadata is not rewritten', () => {
    const draft = replaceKeyDraft(
      connection({ id: 'sovereigneg', custom: true }),
      request,
      SETUP,
    );
    expect(draft.authMode).toBe('apiKey');
    expect(draft.customName).toBeNull();
    expect(draft.baseUrl).toBeNull();
  });

  it('the Claude API key replacement keeps the current route', () => {
    expect(
      replaceKeyDraft(
        connection({ id: 'anthropic', name: 'Claude (API)' }),
        request,
        null,
      ).activation,
    ).toBe('connect-only');
    expect(
      replaceKeyDraft(
        connection({ id: 'anthropic', name: 'Claude (API)' }),
        { ...request, activeMainAgent: true },
        null,
      ).activation,
    ).toBe('use-main-agent');
  });
});

describe('CredentialsTabComponent', () => {
  let fixture: ComponentFixture<CredentialsTabComponent>;
  let element: HTMLElement;
  let probe: ProbeHost;
  /** The page toast (`SettingsSaveFeedbackService.announce`): every outcome this tab says lands here. */
  let announce: jest.Mock<void, [string, 'status' | 'alert']>;
  const announced = () =>
    announce.mock.calls.map(([message, tone]) => `${tone}: ${message}`);

  const codexState = signal<CodexLoginState | null>(null);
  beforeEach(() => {
    codexState.set(null);
    probe = new ProbeHost();
    announce = jest.fn();
    rendered = false;
    TestBed.configureTestingModule({
      imports: [CredentialsTabComponent],
      providers: [
        { provide: SettingsSaveFeedbackService, useValue: { announce } },
        {
          provide: CodexSignInService,
          useValue: {
            state: codexState,
            nothingSeen: signal(false),
            start: jest.fn(),
            restart: jest.fn(),
            cancel: jest.fn(),
          },
        },
      ],
    }).overrideComponent(CredentialsTabComponent, {
      remove: {
        imports: [
          CodexAgentBehaviorComponent,
          CodexApiKeyBlockComponent,
          GeminiApiKeyBlockComponent,
        ],
      },
      add: { imports: [AgentBehaviorStub, CodexApiKeyStub, GeminiApiKeyStub] },
    });
    fixture = TestBed.createComponent(CredentialsTabComponent);
    element = fixture.nativeElement as HTMLElement;
    fixture.componentRef.setInput('verifyDraftConnection', probe.verify);
    fixture.componentRef.setInput('cancelDraftVerification', probe.cancel);
  });
  afterEach(() => TestBed.resetTestingModule());

  const query = <T extends HTMLElement = HTMLElement>(id: string) =>
    element.querySelector<T>(`[data-testid="${id}"]`);
  let rendered = false;
  /** The first render defaults to Requesty (api-key); later renders change only what they name. */
  function render(
    inputs: {
      connection?: ProvidersConnection;
      kind?: ConnectionKind;
    } & Record<string, unknown> = {},
  ) {
    const { connection: value, kind, ...rest } = inputs;
    if (value || !rendered)
      fixture.componentRef.setInput('connection', value ?? connection());
    if (kind || !rendered)
      fixture.componentRef.setInput('kind', kind ?? 'api-key');
    rendered = true;
    for (const [name, input] of Object.entries(rest))
      fixture.componentRef.setInput(name, input);
    fixture.detectChanges();
  }
  function typeKey(value: string) {
    const input = query<HTMLInputElement>('credentials-new-key');
    if (!input) throw new Error('No key input');
    input.value = value;
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
  }
  async function flush() {
    await fixture.whenStable();
    fixture.detectChanges();
  }

  it('without a host hint, shows a fixed mask for a stored key, never any part of it', () => {
    render();
    expect(query('credentials-key-mask')?.textContent?.trim()).toBe(
      '••••••••••••••••',
    );
    render({ connection: connection({ hasKey: false }) });
    expect(query('credentials-key-mask')?.textContent?.trim()).toBe(
      'No key saved',
    );
    expect(query('credentials-delete')).toBeNull();
  });

  describe('unreadable stored key (final review M-6)', () => {
    const unreadable = () => connection({ hasKey: false, keyUnreadable: true });

    it('shows "Could not read the saved key." with Retry and Replace, never "No key saved", "Not set" or "Add key"', () => {
      render({ connection: unreadable() });
      const text = query('credentials-key-unreadable');
      expect(text?.textContent?.trim()).toBe('Could not read the saved key.');
      expect(text?.className).toContain('text-base-content');
      expect(
        text?.querySelector('lucide-angular')?.getAttribute('class'),
      ).toContain('text-warning');
      const retry = query<HTMLButtonElement>(
        'credentials-key-unreadable-retry',
      );
      expect(retry?.textContent?.trim()).toBe('Retry');
      expect(retry?.hasAttribute('data-no-padding')).toBe(true);
      expect(query('credentials-key-mask')).toBeNull();
      // The user may overwrite an unreadable key.
      expect(query('credentials-replace')?.textContent?.trim()).toBe(
        'Replace key',
      );
      const all = element.textContent ?? '';
      // m6 follow-up: the unreadable-key message must stay distinct from both the old
      // "No key stored" wording and the current "No key saved" (empty, nothing saved) wording.
      for (const wording of [
        'No key stored',
        'No key saved',
        'Not set',
        'Add API key',
        'Add key',
      ])
        expect(all).not.toContain(wording);
    });

    it('Retry emits keyRetryRequested', () => {
      render({ connection: unreadable() });
      const retried = jest.fn();
      fixture.componentInstance.keyRetryRequested.subscribe(retried);
      query<HTMLButtonElement>('credentials-key-unreadable-retry')?.click();
      expect(retried).toHaveBeenCalledTimes(1);
    });

    it('an unreadable key can be removed: Remove key shows and opens the confirm (re-check N-4)', () => {
      render({ connection: unreadable() });
      query<HTMLButtonElement>('credentials-delete')?.click();
      fixture.detectChanges();
      expect(query('credentials-delete-confirm')).not.toBeNull();
    });

    it('offers Retry and Remove for an unreadable custom credential without a verification endpoint', () => {
      render({
        connection: connection({
          id: 'custom-gateway',
          custom: true,
          hasKey: false,
          keyUnreadable: true,
        }),
        kind: 'custom',
      });
      expect(query('credentials-key-unreadable')?.textContent).toContain(
        'Could not read the saved key.',
      );
      expect(
        query('credentials-key-unreadable-retry')?.textContent?.trim(),
      ).toBe('Retry');
      expect(query('credentials-delete')?.textContent?.trim()).toBe(
        'Remove key',
      );
      expect(query('credentials-replace')).toBeNull();
      expect(element.textContent).not.toMatch(
        /No key (saved|stored)|Not set|Add (API )?key/,
      );
    });

    it('dismisses removal confirmation when Replace opens for the same unreadable key', () => {
      render({ connection: unreadable() });
      query('credentials-delete')?.click();
      fixture.detectChanges();
      expect(query('credentials-delete-confirm')).not.toBeNull();
      query('credentials-replace')?.click();
      fixture.detectChanges();
      expect(query('credentials-delete-confirm')).toBeNull();
      expect(query('credentials-new-key')).not.toBeNull();
    });

    it('a local connection with an unreadable optional key says so, with Retry (re-check N-2)', () => {
      render({
        connection: connection({
          id: 'ollama',
          name: 'Ollama',
          authMode: 'local-native',
          hasKey: false,
          keyUnreadable: true,
        }),
        kind: 'local',
      });
      expect(query('credentials-local-key-unreadable')?.textContent).toContain(
        'Could not read the saved key.',
      );
      const retried = jest.fn();
      fixture.componentInstance.keyRetryRequested.subscribe(retried);
      query<HTMLButtonElement>(
        'credentials-local-key-unreadable-retry',
      )?.click();
      expect(retried).toHaveBeenCalledTimes(1);
      // A readable local connection shows no unreadable state.
      render({
        connection: connection({
          id: 'ollama',
          name: 'Ollama',
          authMode: 'local-native',
          hasKey: false,
        }),
      });
      expect(query('credentials-local-key-unreadable')).toBeNull();
    });
  });

  it("shows the host's masked hint for a stored key, not selectable and with no copy action (Batch 28d)", () => {
    render({ connection: connection({ keyHint: '•••• 8f21' }) });
    const mask = query('credentials-key-mask');
    expect(mask?.textContent?.trim()).toBe('•••• 8f21');
    expect(mask?.className).toContain('select-none');
    expect(mask?.className).toContain('text-base-content');
    expect(
      mask?.parentElement?.querySelector(
        '[aria-label^="Copy"], [data-testid^="credentials-copy"]',
      ),
    ).toBeNull();
    // A hint left over without a stored key is never shown.
    render({ connection: connection({ hasKey: false, keyHint: '•••• 8f21' }) });
    expect(query('credentials-key-mask')?.textContent?.trim()).toBe(
      'No key saved',
    );
  });

  it('show/hide toggles the new key field between password and text (#49)', () => {
    render();
    query('credentials-replace')?.click();
    fixture.detectChanges();
    const input = query<HTMLInputElement>('credentials-new-key');
    expect(input?.type).toBe('password');
    const toggle = query('credentials-toggle-visibility');
    expect(toggle?.getAttribute('aria-label')).toBe('Show API key');
    toggle?.click();
    fixture.detectChanges();
    expect(query<HTMLInputElement>('credentials-new-key')?.type).toBe('text');
    expect(
      query('credentials-toggle-visibility')?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  describe('Replace: verify, then save', () => {
    beforeEach(() => {
      render({ setup: SETUP });
      query('credentials-replace')?.click();
      fixture.detectChanges();
    });

    it('Save stays disabled until the typed key passed a check; a verified key saves once', async () => {
      const replace = jest.fn();
      fixture.componentInstance.replaceKeyRequested.subscribe(replace);
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      typeKey('  sk-new  ');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      expect(probe.calls[0]).toMatchObject({
        providerId: 'requesty',
        authMode: 'apiKey',
        credential: { kind: 'apiKey', value: 'sk-new' },
      });
      expect(query('credentials-probe')?.textContent).toContain('Checking');
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      probe.settle();
      await flush();
      // The result is the page toast and stays inline too: it is what enables Save.
      expect(announced()).toEqual([
        'status: Key verified (92ms). Save it to replace the saved key.',
      ]);
      expect(query('credentials-probe')?.textContent?.trim()).toBe(
        'Key verified (92ms). Save it to replace the saved key.',
      );
      query('credentials-save')?.click();
      expect(replace).toHaveBeenCalledWith({
        key: 'sk-new',
        probeId: probe.calls[0].probeId,
        activeMainAgent: false,
      });
    });

    it('a failed check leaves Save disabled, shows the reason and latency, and asks for nothing to be saved', async () => {
      const replace = jest.fn();
      fixture.componentInstance.replaceKeyRequested.subscribe(replace);
      typeKey('sk-bad');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      probe.settle({
        outcome: 'failed',
        reason: 'credential-rejected',
        latencyMs: 80,
        detail: 'host detail must not show',
      });
      await flush();
      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce.mock.calls[0][1]).toBe('alert');
      const text = announce.mock.calls[0][0];
      expect(text).toContain('Check failed (80ms)');
      expect(text).toContain('The provider rejected this key.');
      expect(text).toContain('Nothing was saved.');
      expect(text).not.toContain('host detail');
      expect(query('credentials-probe')?.textContent?.trim()).toBe(text);
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      query('credentials-save')?.click();
      expect(replace).not.toHaveBeenCalled();
    });

    it('editing the key after a pass needs a new check', async () => {
      typeKey('sk-new');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      probe.settle();
      await flush();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(false);
      typeKey('sk-newer');
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
    });

    it('rejects a verification result with a different probe id', async () => {
      const replaced = jest.fn();
      fixture.componentInstance.replaceKeyRequested.subscribe(replaced);
      typeKey('fixture-key');
      query('credentials-verify')?.click();
      probe.settle({ probeId: 'previous-probe' });
      await flush();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      query('credentials-save')?.click();
      expect(replaced).not.toHaveBeenCalled();
      expect(announce).not.toHaveBeenCalled();
    });

    it('keeps a verified draft on same-id refresh but blocks a concurrent save', async () => {
      const replaced = jest.fn();
      fixture.componentInstance.replaceKeyRequested.subscribe(replaced);
      typeKey('fixture-key');
      query('credentials-verify')?.click();
      probe.settle();
      await flush();
      render({
        connection: connection({ accountLabel: 'Refreshed account' }),
        saving: true,
      });
      expect(query<HTMLInputElement>('credentials-new-key')?.value).toBe(
        'fixture-key',
      );
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      query('credentials-save')?.click();
      expect(replaced).not.toHaveBeenCalled();
      render({ saving: false });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(false);
      query('credentials-save')?.click();
      expect(replaced).toHaveBeenCalledWith({
        key: 'fixture-key',
        probeId: probe.calls[0].probeId,
        activeMainAgent: false,
      });
    });

    it('keeps the next connection draft when a previous replacement finishes', async () => {
      typeKey('fixture-key');
      query('credentials-verify')?.click();
      probe.settle();
      await flush();
      query('credentials-save')?.click();
      render({
        connection: connection({ id: 'openrouter', name: 'OpenRouter' }),
      });
      query('credentials-replace')?.click();
      fixture.detectChanges();
      typeKey('next-fixture-key');
      announce.mockClear();
      render({ commit: { status: 'saved' } });
      expect(query<HTMLInputElement>('credentials-new-key')?.value).toBe(
        'next-fixture-key',
      );
      expect(announce).not.toHaveBeenCalled();
    });

    it('a rejected check call is shown as a failed check, never as verified', async () => {
      typeKey('sk-new');
      probe.verify.mockImplementationOnce(async () => {
        throw new Error('rpc down');
      });
      query('credentials-verify')?.click();
      await flush();
      expect(announced()[0]).toContain('alert: Check failed');
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
    });

    it('Cancel and destroy drop the typed key and cancel a running check', () => {
      typeKey('sk-secret');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      query('credentials-cancel-replace')?.click();
      fixture.detectChanges();
      expect(probe.cancel).toHaveBeenCalledWith({
        probeId: probe.calls[0].probeId,
      });
      expect(query('credentials-new-key')).toBeNull();
      query('credentials-replace')?.click();
      fixture.detectChanges();
      expect(query<HTMLInputElement>('credentials-new-key')?.value).toBe('');

      typeKey('sk-secret-2');
      const component = fixture.componentInstance as unknown as {
        keyDraft(): string;
      };
      fixture.destroy();
      expect(component.keyDraft()).toBe('');
    });

    it('a saved Replace closes the form and drops the key; a failure keeps it and says Not saved (D15)', async () => {
      typeKey('sk-new');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      probe.settle();
      await flush();
      query('credentials-save')?.click();
      announce.mockClear();
      render({
        commit: { status: 'saving', message: null } satisfies CredentialsCommit,
      });
      // No inline "Saving…": Save is disabled meanwhile and the toast says the result.
      expect(query('credentials-commit')).toBeNull();
      expect(announce).not.toHaveBeenCalled();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      render({
        commit: {
          status: 'failed',
          message: 'Connection credential could not be saved.',
        },
      });
      expect(announced()).toEqual([
        'alert: Not saved. Connection credential could not be saved.',
      ]);
      expect(query('credentials-new-key')).not.toBeNull();
      render({ commit: { status: 'unconfirmed', message: null } });
      expect(announced()[1]).toBe('alert: Save not confirmed.');
      render({ commit: { status: 'saved', message: null } });
      expect(announced()[2]).toBe('status: Key replaced.');
      expect(announce).toHaveBeenCalledTimes(3);
      expect(query('credentials-new-key')).toBeNull();
    });
  });

  it('a custom endpoint checks the key against its stored endpoint, and cannot Replace without one', () => {
    const custom = connection({
      id: 'sovereigneg',
      name: 'sovereigneg',
      custom: true,
    });
    render({ connection: custom, kind: 'custom', setup: null });
    expect(query('credentials-replace')).toBeNull();
    render({ setup: SETUP });
    query('credentials-replace')?.click();
    fixture.detectChanges();
    typeKey('sk-sov');
    query('credentials-verify')?.click();
    expect(probe.calls[0]).toMatchObject({
      providerId: 'sovereigneg',
      authMode: 'custom',
      baseUrl: 'https://gateway.example/v1',
    });
  });

  describe('Claude API (plan :649-652, RUX-4)', () => {
    const claude = connection({ id: 'anthropic', name: 'Claude (API)' });

    it('offers Replace even while another route drives the main agent', () => {
      render({ connection: claude, isActiveDriver: false });
      expect(query('credentials-replace')).not.toBeNull();
      expect(query('credentials-anthropic-guidance')).toBeNull();
      query('credentials-replace')?.click();
      fixture.detectChanges();
      expect(query('credentials-replace-form')?.textContent).toContain(
        'main-agent route stays the same',
      );
      render({ isActiveDriver: true });
      expect(query('credentials-anthropic-guidance')).toBeNull();
      expect(query('credentials-replace-form')?.textContent).toContain(
        'restarts running chat sessions',
      );
    });

    it('emits the active route for an active Claude API replacement', async () => {
      const replace = jest.fn();
      fixture.componentInstance.replaceKeyRequested.subscribe(replace);
      render({ connection: claude, isActiveDriver: true, setup: null });
      query('credentials-replace')?.click();
      fixture.detectChanges();
      typeKey('new-key');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      probe.settle();
      await flush();
      query('credentials-save')?.click();
      expect(replace).toHaveBeenCalledWith(
        expect.objectContaining({ activeMainAgent: true }),
      );
    });

    it('blocks deleting the active Claude API key and explains the required route change', () => {
      const deleted = jest.fn();
      fixture.componentInstance.deleteKeyRequested.subscribe(deleted);
      render({ connection: claude, isActiveDriver: true });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-delete')),
      ).toBe(true);
      expect(query('credentials-delete-blocked')?.textContent).toContain(
        'Select another main-agent route before you remove this key.',
      );
      query('credentials-delete')?.click();
      fixture.detectChanges();
      expect(deleted).not.toHaveBeenCalled();
      render({ isActiveDriver: false });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-delete')),
      ).toBe(false);
      query('credentials-delete')?.click();
      fixture.detectChanges();
      query('credentials-delete-confirm-button')?.click();
      fixture.detectChanges();
      expect(deleted).toHaveBeenCalledTimes(1);
    });
  });

  describe('Remove key (#7/#8)', () => {
    it('asks inline before deleting, and warns when this connection drives the main agent', () => {
      const deleted = jest.fn();
      fixture.componentInstance.deleteKeyRequested.subscribe(deleted);
      render({ isActiveDriver: true });
      query('credentials-delete')?.click();
      fixture.detectChanges();
      expect(deleted).not.toHaveBeenCalled();
      expect(query('credentials-active-driver-warning')?.textContent).toContain(
        'New requests fail until a key is added.',
      );
      query('credentials-delete-confirm-button')?.click();
      fixture.detectChanges();
      expect(deleted).toHaveBeenCalledTimes(1);
      expect(query('credentials-delete-confirm')).toBeNull();
      render({ commit: { status: 'saved', message: null } });
      expect(announced()).toEqual(['status: Key removed.']);
    });

    it('no active-driver warning for an inactive connection; Cancel deletes nothing', () => {
      const deleted = jest.fn();
      fixture.componentInstance.deleteKeyRequested.subscribe(deleted);
      render({ isActiveDriver: false });
      query('credentials-delete')?.click();
      fixture.detectChanges();
      expect(query('credentials-active-driver-warning')).toBeNull();
      Array.from(
        query('credentials-delete-confirm')?.querySelectorAll('button') ?? [],
      )
        .find((b) => b.textContent?.trim() === 'Cancel')
        ?.click();
      fixture.detectChanges();
      expect(deleted).not.toHaveBeenCalled();
      expect(query('credentials-delete-confirm')).toBeNull();
    });

    it('is disabled while a save is in flight', () => {
      render({ saving: true });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-delete')),
      ).toBe(true);
    });
  });

  it('directs signed-out Copilot users to the CLI and rechecks status on request', () => {
    const action = jest.fn();
    fixture.componentInstance.externalActionRequested.subscribe(action);
    render({
      connection: connection({
        id: 'copilot-cli',
        name: 'GitHub Copilot',
        authMode: 'cli',
        configured: false,
        hasKey: false,
      }),
    });
    expect(query('credentials-provider-session')?.textContent).toContain(
      '/login',
    );
    expect(query('credentials-sign-out')).toBeNull();
    query('credentials-provider-session-check')?.click();
    expect(action).toHaveBeenCalledWith('cli-check');
  });

  it('OpenAI Codex shows token-expired copy and in-app sign-in (#13)', () => {
    const action = jest.fn();
    fixture.componentInstance.externalActionRequested.subscribe(action);
    render({
      connection: connection({
        id: 'openai-codex',
        name: 'Codex (subscription)',
        authMode: 'oauth',
        hasKey: false,
        tokenStale: true,
      }),
      kind: 'oauth',
    });
    expect(element.textContent).toContain('Codex sign-in expired');
    expect(query('credentials-codex-copy')?.textContent).toContain(
      'Sign in with ChatGPT again.',
    );
    // The block is mounted; in its idle compact state it renders no bordered body.
    expect(element.querySelector('ptah-codex-sign-in-block')).not.toBeNull();
    expect(query('codex-api-key-stub')).toBeNull();
    const pointer = query('sibling-hint-pointer');
    expect(pointer?.textContent).toMatch(/connection\.\s+Open Codex/);
    expect(
      pointer
        ?.querySelector('span')
        ?.classList.contains('mr-[var(--ptah-gap-label)]'),
    ).toBe(true);
    const open = jest.fn();
    fixture.componentInstance.openSiblingRequested.subscribe(open);
    element
      .querySelector<HTMLButtonElement>('ptah-sibling-key-hint button')
      ?.click();
    expect(open).toHaveBeenCalledWith('codex-api');
    query('credentials-open-login')?.click();
    expect(action).toHaveBeenCalledWith('sign-in');
    render({
      connection: connection({
        id: 'openai-codex',
        name: 'Codex (subscription)',
        authMode: 'oauth',
        hasKey: false,
        tokenStale: false,
      }),
    });
    expect(query('credentials-codex-copy')?.textContent).toContain(
      'reads the Codex CLI sign-in',
    );
  });

  it('mounts only the native editor on codex-api and links to subscription behavior', () => {
    const open = jest.fn();
    fixture.componentInstance.openSiblingRequested.subscribe(open);
    render({
      connection: connection({ id: 'codex-api', authMode: 'apiKey' }),
      kind: 'api-key',
    });
    expect(query('codex-api-key-stub')).not.toBeNull();
    expect(query('credentials-codex')).toBeNull();
    expect(query('codex-agent-behavior-placeholder')).toBeNull();
    expect(element.querySelector('input, ptah-codex-sign-in-block')).toBeNull();
    const link = query('credentials-open-subscription');
    expect(link?.getAttribute('variant')).toBe('link');
    expect(link?.hasAttribute('noPadding')).toBe(true);
    expect(link?.parentElement?.textContent).toMatch(
      /subscription\)\.\s+Open Codex/,
    );
    link?.click();
    expect(open).toHaveBeenCalledWith('openai-codex');
  });

  it.each(['apiKey', 'signedOut', 'unknown'] as const)(
    'does not claim ChatGPT sign-in on a %s home',
    (homeAccount) => {
      const codexHome = {
        homeAccount,
        installed: true,
        ptahActivated: false,
        activeAccountConfirmed: false,
        revision: 1,
        busy: false,
      };
      render({
        connection: connection({
          id: 'openai-codex',
          codexHome,
          authMode: 'oauth',
        }),
        kind: 'oauth',
        showingSiblingHint: true,
      });
      expect(
        query('credentials-codex')?.querySelector('[role=alert]'),
      ).not.toBeNull();
      expect(element.textContent).not.toContain('Signed in with ChatGPT');
      expect(
        element.querySelector(
          'ptah-sibling-key-hint, ptah-codex-api-key-block',
        ),
      ).toBeNull();
    },
  );

  it('offers a connection reread before the sign-in control when the Codex account is unknown', () => {
    const retry = jest.fn();
    const action = jest.fn();
    fixture.componentInstance.keyRetryRequested.subscribe(retry);
    fixture.componentInstance.externalActionRequested.subscribe(action);
    render({
      connection: connection({
        id: 'openai-codex',
        authMode: 'oauth',
        hasKey: false,
        configured: false,
        codexHome: {
          homeAccount: 'unknown',
          installed: true,
          ptahActivated: false,
          activeAccountConfirmed: false,
          revision: 1,
          busy: false,
        },
      }),
      kind: 'oauth',
    });
    const panel = query('credentials-codex');
    expect(panel?.querySelector('[role="alert"]')?.textContent).toContain(
      'Retry before you sign in.',
    );
    const controls = Array.from(
      panel?.querySelectorAll<HTMLButtonElement>('button') ?? [],
    );
    expect(controls.map((control) => control.textContent?.trim())).toEqual([
      'Retry',
      'Sign in with ChatGPT',
    ]);
    controls[0].click();
    expect(retry).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });

  it('offers deferred Agent behavior after sign-in even while Codex is signed out', async () => {
    render({
      connection: connection({
        id: 'openai-codex',
        name: 'Codex (subscription)',
        authMode: 'oauth',
        hasKey: false,
        tokenStale: true,
      }),
      kind: 'oauth',
    });
    const [block] = await fixture.getDeferBlocks();
    await block.render(DeferBlockState.Complete);
    fixture.detectChanges();
    const signIn = query('credentials-codex');
    const behavior = query('agent-behavior-stub');
    expect(behavior).not.toBeNull();
    expect(signIn?.compareDocumentPosition(behavior as Node)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it('Claude CLI shows the sign-in and install commands with Copy, and Check again (#10)', async () => {
    const writeText = jest.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const action = jest.fn();
    fixture.componentInstance.externalActionRequested.subscribe(action);
    render({
      connection: connection({
        id: 'claude-cli',
        name: 'Claude (subscription)',
        authMode: 'cli',
        hasKey: false,
      }),
      kind: 'claude-cli',
    });
    expect(CLAUDE_CODE_SIGN_IN_COMMAND).toBe('claude');
    expect(query('credentials-cli')?.textContent).toContain(
      `Run ${CLAUDE_CODE_SIGN_IN_COMMAND} in your terminal and follow the browser prompts`,
    );
    expect(query('credentials-cli')?.textContent).not.toContain('claude login');
    expect(query('credentials-cli')?.textContent).toContain(
      CLAUDE_CODE_NPM_INSTALL_COMMAND,
    );
    expect(query('credentials-copy-login')?.getAttribute('aria-label')).toBe(
      'Copy sign-in command',
    );
    expect(query('credentials-copy-install')?.getAttribute('aria-label')).toBe(
      'Copy install command',
    );
    query('credentials-copy-login')?.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(CLAUDE_CODE_SIGN_IN_COMMAND);
    expect(announced()).toEqual([
      `status: Copied "${CLAUDE_CODE_SIGN_IN_COMMAND}".`,
    ]);
    query('credentials-copy-install')?.click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(CLAUDE_CODE_NPM_INSTALL_COMMAND);
    query('credentials-cli-check')?.click();
    expect(action).toHaveBeenCalledWith('cli-check');
  });

  it('selects the native Gemini editor by exact id before session or generic setup', () => {
    const open = jest.fn();
    fixture.componentInstance.openSiblingRequested.subscribe(open);
    render({
      connection: connection({ id: 'gemini-api', name: 'Antigravity (API)' }),
      kind: 'claude-cli',
    });
    expect(query('gemini-api-key-stub')).not.toBeNull();
    expect(query('credentials-provider-session')).toBeNull();
    expect(query('credentials-key')).toBeNull();
    expect(query('credentials-get-key')?.getAttribute('href')).toBe(
      'https://aistudio.google.com/apikey',
    );
    const link = element.querySelector<HTMLButtonElement>(
      '[aria-label="Open Antigravity (subscription) connection"]',
    );
    expect(link?.getAttribute('variant')).toBe('link');
    expect(link?.hasAttribute('noPadding')).toBe(true);
    expect(link?.classList.contains('compact:!min-h-11')).toBe(true);
    link?.click();
    expect(open).toHaveBeenCalledWith('antigravity-cli');
    render({
      connection: connection({ id: 'requesty', name: 'Antigravity (API)' }),
      kind: 'api-key',
    });
    expect(query('gemini-api-key-stub')).toBeNull();
    expect(query('credentials-key')).not.toBeNull();
  });

  it('Antigravity shows its own CLI sign-in session, not the Claude CLI copy', () => {
    const action = jest.fn();
    fixture.componentInstance.externalActionRequested.subscribe(action);
    render({
      connection: connection({
        id: 'antigravity-cli',
        name: 'Antigravity (subscription)',
        authMode: 'cli',
        hasKey: false,
        configured: false,
      }),
      kind: 'claude-cli',
    });
    expect(query('credentials-cli')).toBeNull();
    const block = query('credentials-provider-session');
    expect(block?.textContent).toContain(
      'Antigravity (subscription) is not ready',
    );
    expect(block?.textContent).not.toContain('Claude');
    expect(block?.textContent).not.toContain('No key saved');
    expect(query('gemini-api-key-stub')).toBeNull();
    const open = jest.fn();
    fixture.componentInstance.openSiblingRequested.subscribe(open);
    expect(element.textContent).toContain(
      'Gemini API key: moved to the Antigravity (API) connection.',
    );
    query('sibling-hint-open')?.click();
    expect(open).toHaveBeenCalledWith('gemini-api');
    render({ showingSiblingHint: true });
    expect(query('sibling-hint-open')).toBeNull();
    query('credentials-provider-session-check')?.click();
    expect(action).toHaveBeenCalledWith('cli-check');
  });

  it('Ollama Cloud explains its optional key and links to the provider (#15, #9)', () => {
    render({
      connection: connection({ id: 'ollama-cloud', name: 'Ollama Cloud' }),
    });
    expect(query('credentials-optional-key')?.textContent).toContain(
      'optional',
    );
    expect(query('credentials-get-key')?.getAttribute('href')).toMatch(
      /^https:\/\//,
    );
    expect(query('credentials-get-key')?.getAttribute('rel')).toBe(
      'noopener noreferrer',
    );
  });

  describe('external sign-in feedback (Batch 21 review M1)', () => {
    const codex = connection({
      id: 'openai-codex',
      name: 'Codex (subscription)',
      authMode: 'oauth',
      hasKey: false,
    });

    it('while the sign-in starts, the button is disabled', () => {
      render({
        connection: codex,
        kind: 'oauth',
        externalAuth: { status: 'loading', message: null },
      });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-open-login')),
      ).toBe(true);
      expect(query('credentials-open-login')?.textContent?.trim()).toBe(
        'Sign in with ChatGPT',
      );
      expect(query('credentials-external-busy')?.getAttribute('role')).toBe(
        'status',
      );
    });

    it('offers cancel while Codex sign-in is running', () => {
      const action = jest.fn();
      fixture.componentInstance.externalActionRequested.subscribe(action);
      codexState.set({ attemptId: 'one', mode: 'browser', status: 'running' });
      render({ connection: codex, kind: 'oauth' });
      expect(query('credentials-open-login')).toBeNull();
      query('credentials-codex-cancel')?.click();
      expect(action).toHaveBeenCalledWith('sign-in-cancel');
    });

    it('a failed sign-in shows a fixed alert instead of a stale message, and Sign in is available again', () => {
      render({
        connection: codex,
        kind: 'oauth',
        externalAuth: {
          status: 'error',
          message: 'Sign-in detected. Verify the connection before using it.',
        },
      });
      expect(query('credentials-external-error')?.getAttribute('role')).toBe(
        'alert',
      );
      expect(query('credentials-external-error')?.textContent).toContain(
        'Sign-in could not be checked. Retry.',
      );
      expect(query('credentials-external-message')).toBeNull();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-open-login')),
      ).toBe(false);
    });

    it('Check again (Claude CLI) waits too, and the settled message shows', () => {
      const cli = connection({
        id: 'claude-cli',
        name: 'Claude (subscription)',
        authMode: 'cli',
        hasKey: false,
      });
      render({
        connection: cli,
        kind: 'claude-cli',
        externalAuth: { status: 'loading', message: null },
      });
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-cli-check')),
      ).toBe(true);
      render({
        externalAuth: {
          status: 'idle',
          message:
            'Login has not been confirmed. Complete external login, then check again.',
        },
      });
      expect(query('credentials-external-message')?.textContent).toContain(
        'Login has not been confirmed',
      );
      expect(query('credentials-cli-detected')?.textContent).toContain(
        'Claude CLI detected on this machine.',
      );
    });
  });

  describe('stored models for the Replace draft (Batch 21 review minor 5)', () => {
    async function verifiedKey() {
      query('credentials-replace')?.click();
      fixture.detectChanges();
      typeKey('sk-new');
      query('credentials-verify')?.click();
      fixture.detectChanges();
      probe.settle();
      await flush();
    }

    it('Save waits for the stored models, and a failed read says why it stays disabled', async () => {
      render({ setup: null, setupError: false });
      await verifiedKey();
      expect(query('credentials-setup-missing')?.textContent).toContain(
        'Loading the saved models',
      );
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      render({ setupError: true });
      expect(query('credentials-setup-missing')?.textContent).toContain(
        'Could not read the saved models',
      );
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(true);
      render({ setup: SETUP, setupError: false });
      expect(query('credentials-setup-missing')).toBeNull();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(false);
    });

    it('the Claude API key writes no tiers, so it does not wait for them', async () => {
      render({
        connection: connection({ id: 'anthropic', name: 'Claude (API)' }),
        isActiveDriver: true,
        setup: null,
      });
      await verifiedKey();
      expect(query('credentials-setup-missing')).toBeNull();
      expect(
        isDisabledControl(query<HTMLButtonElement>('credentials-save')),
      ).toBe(false);
    });
  });

  it('a local server needs no key', () => {
    render({
      connection: connection({
        id: 'ollama',
        name: 'Ollama',
        authMode: 'local-native',
        hasKey: false,
      }),
      kind: 'local',
    });
    expect(query('credentials-local')?.textContent).toContain('No key needed');
  });

  it('opening another connection drops the typed key and any open confirm', () => {
    render();
    query('credentials-replace')?.click();
    fixture.detectChanges();
    typeKey('sk-typed');
    render({
      connection: connection({ id: 'openrouter', name: 'OpenRouter' }),
    });
    expect(query('credentials-new-key')).toBeNull();
    query('credentials-replace')?.click();
    fixture.detectChanges();
    expect(query<HTMLInputElement>('credentials-new-key')?.value).toBe('');
  });

  it('an api-key connection uses the API key heading, with no fallback copy', () => {
    render();
    expect(
      element.querySelector('#credentials-key-label')?.textContent?.trim(),
    ).toBe('API key');
    expect(query('credentials-fallback-key-copy')).toBeNull();
  });
});
