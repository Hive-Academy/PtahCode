import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AppStateManager,
  AuthStateService,
  ClaudeAmbientStatusService,
  ClaudeRpcService,
  CodexSignInService,
  ProviderAccountsStateService,
  ProvidersSettingsStateService,
  RpcResult,
  VSCodeService,
  credentialLabels,
  type ProvidersConnection,
} from '@ptah-extension/core';
import type {
  AuthGetApiKeyStatusResult,
  CodexHomeSnapshot,
  NativeApiKeyStatus,
} from '@ptah-extension/shared';
import {
  NativeDrawerComponent,
  PROVIDER_MODELS_LOADER,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { ConnectionDetailDrawerComponent } from './connection-detail-drawer.component';
import { PiSettingsComponent } from './pi-settings.component';
import { CredentialsTabComponent } from './connection-drawer/credentials-tab.component';
import {
  connectionInitials,
  resolveGeminiApiCardState,
  siblingKeyHint,
  type CodexApiCardInput,
} from './provider-connection-card.state';

type SettingsConnection = ProvidersConnection & {
  readonly keyRevision?: number;
};
const connection = (
  overrides: Partial<SettingsConnection>,
): SettingsConnection => ({
  id: 'z-ai',
  name: 'Z.AI',
  authMode: 'apiKey',
  hasKey: true,
  configured: true,
  custom: false,
  defaultsResolvable: true,
  accountLabel: null,
  tokenStale: false,
  ...overrides,
});
const Z_AI = connection({});
const SOVEREIGNEG = connection({
  id: 'sovereigneg',
  name: 'sovereigneg',
  custom: true,
});
const CLAUDE_CLI = connection({
  id: 'claude-cli',
  name: 'Claude (subscription)',
  authMode: 'cli',
  hasKey: false,
});

const codexApiHome: CodexHomeSnapshot = {
  homeAccount: 'apiKey',
  installed: true,
  busy: false,
  revision: 7,
  ptahActivated: false,
  activeAccountConfirmed: false,
};
const maskedKey = '•••• abcd';

const verify = jest.fn(async (params: { probeId: string }) => ({
  probeId: params.probeId,
  outcome: 'verified' as const,
  reason: null,
  detail: null,
  latencyMs: 50,
  modelUsed: null,
  checkedAt: '2026-09-30T10:00:00Z',
}));

describe('ConnectionDetailDrawerComponent', () => {
  let fixture: ComponentFixture<ConnectionDetailDrawerComponent>;
  const connections = signal<{ status: string; data?: SettingsConnection[] }>({
    status: 'ready',
  });
  const outcome = signal<{ result: CodexApiCardInput['command'] } | null>(null);

  const codexHome = signal<CodexHomeSnapshot>(codexApiHome);
  const geminiKey = signal<NativeApiKeyStatus | undefined>({
    status: 'missing',
  });
  const ready = <T>(data: T) => signal({ status: 'ready', data });

  beforeEach(() => {
    connections.set({ status: 'ready' });
    outcome.set(null);
    codexHome.set(codexApiHome);
    geminiKey.set({ status: 'missing' });
    TestBed.configureTestingModule({
      imports: [ConnectionDetailDrawerComponent],
      providers: [
        {
          provide: AppStateManager,
          useValue: { requestSettingsTab: jest.fn() },
        },
        {
          provide: AuthStateService,
          useValue: {
            codexCommandOutcome: outcome,
            codexHome,
            refreshAuthStatus: jest.fn(async () => true),
          },
        },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            get isRemoteClient() {
              return false;
            },
            isElectron: true,
            config: signal({}),
          },
        },
        {
          provide: CodexSignInService,
          useValue: {
            state: signal(null),
            nothingSeen: signal(false),
            start: jest.fn(),
            restart: jest.fn(),
            cancel: jest.fn(),
          },
        },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn(async () => {
              const slot = geminiKey();
              if (!slot)
                return new RpcResult<AuthGetApiKeyStatusResult>(
                  false,
                  undefined,
                  'Could not read the stored keys.',
                );
              const result: AuthGetApiKeyStatusResult = {
                providers: [
                  {
                    provider: 'antigravity',
                    nativeApiProviderId: 'gemini-api',
                    displayName: 'Antigravity (API)',
                    isDefault: false,
                    hasApiKey: slot.status === 'saved',
                    ...(slot.status === 'unreadable'
                      ? { keyUnreadable: true }
                      : {}),
                    ...(slot.status === 'saved' && slot.keyHint
                      ? { keyHint: slot.keyHint }
                      : {}),
                  },
                ],
              };
              return new RpcResult(true, result);
            }),
          },
        },
        // Read by the Models & Tiers and Advanced tabs.
        {
          provide: ProvidersSettingsStateService,
          useValue: {
            connections,
            route: ready({ driverProviderId: 'openai-codex' }),
            memory: ready({ curatorProvider: 'codex-api' }),
            enhancement: ready({ provider: 'anthropic' }),
            cliAgents: ready([]),
            orchestration: ready({ detectedClis: [], disabledClis: [] }),
            refreshConnections: jest.fn(async () => undefined),
            tiers: signal({ status: 'unloaded', data: null, error: null }),
            commit: signal({
              status: 'idle',
              saved: [],
              unsaved: [],
              unconfirmed: [],
              refreshFailed: false,
              message: null,
            }),
            reviewContext: () => ({
              scopeKey: 'workspace',
              activePath: '/workspace',
            }),
            refreshTiers: jest.fn(async () => undefined),
            customEntry: () => ({
              id: 'sovereigneg',
              name: 'sovereigneg',
              baseUrl: 'https://gateway.example/v1',
              lane: 'openai',
              modelsEndpoint: null,
              helpUrl: '',
              pricing: null,
            }),
          },
        },
        SettingsSaveFeedbackService,
        // Read by the Accounts tab.
        {
          provide: ProviderAccountsStateService,
          useValue: {
            state: () =>
              signal({
                status: 'loading',
                snapshot: null,
                stale: false,
                error: null,
              }),
            operations: () => signal({}),
            fallbacks: () => signal({}),
            open: jest.fn(async () => undefined),
            refresh: jest.fn(async () => undefined),
          },
        },
        {
          provide: ClaudeAmbientStatusService,
          useValue: {
            view: signal({ status: 'idle', result: null, localFailure: false }),
            read: jest.fn(async () => undefined),
          },
        },
        {
          provide: PROVIDER_MODELS_LOADER,
          useValue: {
            listModels: jest
              .fn()
              .mockResolvedValue({ models: [], totalCount: 0 }),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(ConnectionDetailDrawerComponent);
    fixture.componentRef.setInput('verifyDraftConnection', verify);
    fixture.componentRef.setInput(
      'cancelDraftVerification',
      jest.fn(async () => ({ cancelled: true })),
    );
  });
  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  /** Queries the attached CDK drawer, with the dialog container for role and dismissal checks. */
  const root = (): HTMLElement => {
    const drawer = fixture.debugElement.query(
      By.directive(NativeDrawerComponent),
    )?.componentInstance as NativeDrawerComponent | undefined;
    return (
      drawer?.panel()?.nativeElement ?? (fixture.nativeElement as HTMLElement)
    );
  };
  const query = (selector: string) =>
    root().querySelector<HTMLElement>(selector) ??
    document.querySelector<HTMLElement>(selector);
  const byTestId = (id: string) => query(`[data-testid="${id}"]`);
  const markProviderId = () => {
    const mark = fixture.debugElement.query(
      By.directive(ProviderMarkComponent),
    );
    return (
      mark?.componentInstance as ProviderMarkComponent | undefined
    )?.providerId();
  };
  const tabLabels = () =>
    Array.from(root().querySelectorAll('[role="tab"]')).map((tab) =>
      tab.textContent?.trim(),
    );
  function render(inputs: Record<string, unknown>) {
    for (const [name, value] of Object.entries(inputs))
      fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }
  function selectTab(label: string) {
    Array.from(root().querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.trim() === label)
      ?.click();
    fixture.detectChanges();
  }

  it('keeps remote Advanced checks mounted while credential editing stays gated', () => {
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
      .mockReturnValue(false);
    render({ connection: SOVEREIGNEG });
    const rpc = TestBed.inject(ClaudeRpcService).call as jest.Mock;
    rpc.mockClear();
    selectTab('Credentials');
    expect(
      root().querySelector(
        '[data-testid="connection-credentials-desktop-only"]',
      ),
    ).not.toBeNull();
    expect(root().querySelector('ptah-connection-credentials-tab')).toBeNull();
    selectTab('Advanced');
    expect(
      root().querySelector('[data-testid="connection-advanced-desktop-only"]'),
    ).not.toBeNull();
    expect(root().querySelector('ptah-connection-advanced-tab')).not.toBeNull();
    expect(root().textContent).not.toContain('Edit in setup');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('keeps the Codex sandbox picker in remote Credentials, allows reduction, and blocks full-access escalation', async () => {
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isAvailableRemotely')
      .mockReturnValue(false);
    jest
      .spyOn(TestBed.inject(VSCodeService), 'isRemoteClient', 'get')
      .mockReturnValue(true);
    let sandboxMode = 'danger-full-access';
    const rpcCall = jest
      .spyOn(TestBed.inject(ClaudeRpcService), 'call')
      .mockImplementation(async (method, params) => {
        if (method === 'agent:getConfig') {
          return new RpcResult(true, { codexSandboxMode: sandboxMode });
        }
        if (method === 'agent:setConfig') {
          const next = (params as { codexSandboxMode?: string })
            ?.codexSandboxMode;
          if (next) sandboxMode = next;
          return new RpcResult(true, { success: true });
        }
        return new RpcResult(true, {});
      });
    render({ connection: connection({ id: 'openai-codex', authMode: 'cli' }) });
    selectTab('Credentials');
    expect(root().querySelector('ptah-codex-sandbox-setting')).not.toBeNull();
    expect(root().querySelector('ptah-connection-credentials-tab')).toBeNull();
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    fixture.detectChanges();
    expect(rpcCall).toHaveBeenCalledWith('agent:getConfig', undefined, {
      timeout: 5000,
    });

    const reduceRadio = byTestId('codex-sandbox-workspace-write-network') as
      HTMLInputElement | undefined;
    expect(reduceRadio).toBeTruthy();
    if (!reduceRadio) throw new Error('Expected reduceRadio');
    reduceRadio.checked = true;
    reduceRadio.dispatchEvent(new Event('change'));
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    fixture.detectChanges();

    expect(rpcCall).toHaveBeenCalledWith(
      'agent:setConfig',
      { codexSandboxMode: 'workspace-write-network' },
      { timeout: 5000 },
    );

    const fullAccessRadio = byTestId('codex-sandbox-danger-full-access') as
      HTMLInputElement | undefined;
    if (!fullAccessRadio) throw new Error('Expected fullAccessRadio');
    expect(fullAccessRadio.getAttribute('aria-disabled')).toBe('true');
    const setCallsBeforeEscalation = rpcCall.mock.calls.filter(
      ([method]) => method === 'agent:setConfig',
    ).length;
    fullAccessRadio.dispatchEvent(new Event('change'));
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    fixture.detectChanges();

    expect(byTestId('codex-sandbox-confirm')).toBeNull();
    expect(
      rpcCall.mock.calls.filter(([method]) => method === 'agent:setConfig'),
    ).toHaveLength(setCallsBeforeEscalation);
  });

  describe('Codex Overview', () => {
    const codexHome = {
      homeAccount: 'apiKey',
      installed: true,
      revision: 3,
      busy: false,
      ptahActivated: true,
      activeAccountConfirmed: false,
    } as const;
    const api = connection({
      id: 'codex-api',
      codexHome,
      keyRevision: 9,
      runtimeInstalled: true,
      keyHint: 'SENTINEL',
    });
    const text = (id: string) => byTestId(id)?.textContent?.trim();

    it('requires a filtered API check and ignores legacy activation and home changes', () => {
      const lastCheck = {
        status: 'verified',
        reason: null,
        latencyMs: 20,
        checkedAt: new Date().toISOString(),
      };
      const check = { revision: api.keyRevision, checking: false, lastCheck };
      // The parent withholds stale API checks. Generic route evidence cannot replace one.
      render({ connection: api, lastCheck, codexCheck: undefined });
      expect(text('connection-status')).toBe('Not checked');
      render({ codexCheck: check });
      expect(text('connection-status')).toBe('Connected');
      expect(byTestId('connection-credential')).toBeNull();
      expect(text('connection-native-last-check')).toContain('Checked');
      expect(root().textContent).not.toContain('SENTINEL');
      outcome.set({ result: { codexHome, activation: 'failed' } });
      fixture.detectChanges();
      expect(text('connection-status')).toBe('Connected');
      render({
        connection: { ...api, codexHome: { ...codexHome, busy: true } },
      });
      expect(text('connection-status')).toBe('Connected');
    });

    it.each(['signedOut', 'apiKey', 'chatgpt'] as const)(
      'shows the saved key independently of %s',
      (homeAccount) => {
        render({
          connection: {
            ...api,
            codexHome: { ...codexHome, homeAccount, ptahActivated: false },
          },
        });
        expect(text('connection-status')).toBe('Not checked');
        expect(text('connection-native-last-check')).toBe('Never');
        expect(text('connection-drawer-subtitle')).toBe(
          'Key saved on this machine',
        );
        selectTab('Models & Tiers');
        expect(text('connection-drawer-subtitle')).toBe(
          'Key saved on this machine',
        );
      },
    );

    it('shows O1 only as a link to the separate API connection', () => {
      const home = {
        ...codexHome,
        homeAccount: 'chatgpt',
        ptahActivated: false,
      } as const;
      const chat = connection({
        id: 'openai-codex',
        authMode: 'cli',
        hasKey: false,
        codexHome: home,
      });
      const hint = siblingKeyHint({
        connectionId: chat.id,
        sibling: { ...api, codexHome: home },
        usedBy: [{ kind: 'main-agent' }],
      });
      const open = jest.fn();
      fixture.componentInstance.openSiblingRequested.subscribe(open);
      render({ connection: chat, siblingKeyHint: hint });
      expect(text('sibling-hint-alert')).toContain(
        'uses your ChatGPT sign-in and never bills the key',
      );
      expect(byTestId('connection-native-last-check')).toBeNull();
      byTestId('sibling-hint-open')?.click();
      expect(open).toHaveBeenCalledWith('codex-api');
      render({ siblingKeyHint: null });
      expect(byTestId('sibling-hint-alert')).toBeNull();
    });
  });

  describe('Gemini API and Antigravity', () => {
    const gemini = connection({
      id: 'gemini-api',
      name: 'Antigravity (API)',
      runtimeInstalled: true,
      keyHint: 'sentinel-hint',
    });
    const antigravity = connection({
      id: 'antigravity-cli',
      name: 'Antigravity (subscription)',
      authMode: 'cli',
      hasKey: false,
    });
    const text = (id: string) => byTestId(id)?.textContent?.trim();

    it('shows only API tabs, native check details, billing and a link to Antigravity', () => {
      const open = jest.fn();
      fixture.componentInstance.openSiblingRequested.subscribe(open);
      const now = Date.now();
      const lastCheck = {
        status: 'failed',
        reason: 'credential-rejected',
        latencyMs: null,
        checkedAt: new Date(now).toISOString(),
      } as const;
      const native = resolveGeminiApiCardState({
        hostSupported: true,
        runtimeInstalled: true,
        keyStatus: 'saved',
        keyHint: 'sentinel-hint',
        lastCheck,
        checking: false,
        isDriver: false,
        usedByCount: null,
        now,
      });
      render({ connection: gemini, lastCheck });
      expect(tabLabels()).toEqual([
        'Overview & Used By',
        'Credentials',
        'Models & Tiers',
      ]);
      expect(text('connection-status')).toBe(native.statusText);
      expect(text('connection-credential')).toBe('sentinel-hint');
      expect(text('connection-drawer-subtitle')).toBe(
        'Key saved on this machine',
      );
      expect(text('connection-native-last-check')).toBe(native.lastCheck);
      const labels = credentialLabels('gemini-api');
      expect(text('connection-auth-mode')).toBe(labels?.authMode);
      expect(text('connection-billing')).toBe(labels?.billing);
      expect(text('connection-open-sibling')).toBe(
        'Open Antigravity (subscription)',
      );
      byTestId('connection-open-sibling')?.click();
      expect(open).toHaveBeenCalledWith('antigravity-cli');
      selectTab('Models & Tiers');
      expect(byTestId('models-shared-note')).not.toBeNull();
      expect(byTestId('models-native-note')).toBeNull();
    });

    it('omits the card action from the Gemini drawer when the key is missing', () => {
      render({ connection: { ...gemini, hasKey: false, keyHint: undefined } });
      expect(byTestId('connection-drawer-subtitle')).toBeNull();
      expect(root().textContent).not.toContain('Add key');
    });

    it.each(['unreadable', 'unavailable'])(
      'retries the %s key read without probing Gemini',
      (state) => {
        const retry = jest.fn();
        const check = jest.fn();
        fixture.componentInstance.keyRetryRequested.subscribe(retry);
        fixture.componentInstance.checkConnectionRequested.subscribe(check);
        if (state === 'unavailable') connections.set({ status: 'error' });
        render({
          connection:
            state === 'unreadable'
              ? { ...gemini, keyUnreadable: true }
              : gemini,
        });
        expect(text('connection-check')).toBe('Retry');
        byTestId('connection-check')?.click();
        expect(retry).toHaveBeenCalledTimes(1);
        expect(check).not.toHaveBeenCalled();
      },
    );

    it.each(['Overview & Used By', 'Credentials'])(
      'opens Antigravity (API) from one Antigravity alert on %s',
      (initial) => {
        const open = jest.fn();
        fixture.componentInstance.openSiblingRequested.subscribe(open);
        render({
          connection: antigravity,
          initialTab: initial === 'Credentials' ? 'credentials' : 'overview',
          siblingKeyHint: {
            providerLabel: 'Antigravity (API)',
            targetId: 'gemini-api',
          },
        });
        expect(
          query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
        ).toBe(initial);
        expect(text('sibling-hint-alert')?.replace(/\s+/g, ' ')).toContain(
          'Gemini API key saved. Antigravity (subscription) uses your CLI sign-in and never bills the key. ' +
            'To bill the key, choose Antigravity (API) for the main agent or a role.',
        );
        if (initial === 'Credentials') {
          const tab: CredentialsTabComponent = fixture.debugElement.query(
            By.directive(CredentialsTabComponent),
          ).componentInstance;
          expect(tab.showingSiblingHint()).toBe(true);
          expect(byTestId('sibling-hint-pointer')).toBeNull();
        }
        expect(
          root().querySelectorAll('[data-testid="sibling-hint-open"]'),
        ).toHaveLength(1);
        expect(text('sibling-hint-open')).toBe('Open Antigravity (API)');
        byTestId('sibling-hint-open')?.click();
        expect(open).toHaveBeenCalledWith('gemini-api');
      },
    );

    it('keeps only the Credentials pointer when Antigravity has no sibling hint', () => {
      render({ connection: antigravity });
      expect(byTestId('sibling-hint-alert')).toBeNull();
      selectTab('Credentials');
      expect(byTestId('sibling-hint-alert')).toBeNull();
      expect(byTestId('sibling-hint-pointer')).not.toBeNull();
    });
  });

  it('shows the local server health on Overview for Unsloth only', () => {
    render({ connection: Z_AI });
    expect(byTestId('local-health')).toBeNull();
    render({
      connection: connection({ id: 'unsloth-studio', name: 'Unsloth' }),
    });
    expect(byTestId('local-health')).not.toBeNull();
    expect(byTestId('local-health-setup')).toBeNull();
  });

  it('renders nothing without a connection', () => {
    render({ connection: null });
    expect(byTestId('connection-detail-drawer')).toBeNull();
    expect(query('[role="dialog"]')).toBeNull();
  });

  it('projects the header and footer into the drawer slots, outside the scrolling body (NG8011 regression)', () => {
    render({ connection: Z_AI });
    const body = byTestId('native-drawer-body');
    expect(body?.contains(byTestId('connection-detail-drawer'))).toBe(false);
    expect(body?.contains(byTestId('connection-drawer-close'))).toBe(false);
    expect(body?.contains(query('[role="tablist"]'))).toBe(true);
  });

  it('is a labelled dialog showing this connection, opened on Overview', () => {
    render({ connection: Z_AI, canEdit: true });
    expect(query('[role="dialog"]')?.getAttribute('aria-label')).toBe(
      'Z.AI connection details',
    );
    expect(byTestId('connection-drawer-title')?.textContent?.trim()).toBe(
      'Z.AI',
    );
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Key saved on this machine',
    );
    expect(byTestId('connection-drawer-mark')).not.toBeNull();
    expect(markProviderId()).toBe('z-ai');
    expect(
      query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    ).toBe('Overview & Used By');
    expect(byTestId('connection-overview')).not.toBeNull();
    expect(
      byTestId('connection-overview')?.closest('.ptah-motion-panel'),
    ).not.toBeNull();
  });

  it.each([
    {
      current: { ...CLAUDE_CLI, name: 'Claude' },
      title: 'Claude (subscription)',
    },
    {
      current: connection({ id: 'anthropic', name: 'Claude' }),
      title: 'Claude (API)',
    },
  ])(
    'shows the Anthropic mark and full standalone title for $title',
    ({ current, title }) => {
      render({ connection: current });
      expect(byTestId('connection-drawer-mark')).not.toBeNull();
      expect(markProviderId()).toBe('anthropic');
      expect(byTestId('connection-drawer-avatar')).toBeNull();
      expect(byTestId('connection-drawer-title')?.textContent?.trim()).toBe(
        title,
      );
      expect(query('[role="dialog"]')?.getAttribute('aria-label')).toBe(
        `${title} connection details`,
      );
    },
  );

  it.each<[{ id: string; authMode: ProvidersConnection['authMode'] }, string]>([
    [{ id: 'codex-api', authMode: 'apiKey' }, 'openai-codex'],
    [{ id: 'openai-codex', authMode: 'oauth' }, 'openai-codex'],
    [{ id: 'gemini-api', authMode: 'apiKey' }, 'antigravity-cli'],
    [{ id: 'antigravity-cli', authMode: 'cli' }, 'antigravity-cli'],
  ])('shows the paired mark for %j', (current, markId) => {
    render({ connection: connection(current) });
    expect(byTestId('connection-drawer-mark')).not.toBeNull();
    expect(markProviderId()).toBe(markId);
    expect(byTestId('connection-drawer-avatar')).toBeNull();
  });

  it.each<[{ id: string; name: string }, string]>([
    [{ id: 'z-ai', name: 'Z.AI' }, 'z-ai'],
    [{ id: 'kimi-cli', name: 'Kimi Code' }, 'kimi-cli'],
    [{ id: 'copilot-cli', name: 'GitHub Copilot' }, 'copilot-cli'],
    [{ id: 'openrouter', name: 'OpenRouter' }, 'openrouter'],
    [{ id: 'ollama', name: 'Ollama' }, 'ollama'],
    [{ id: 'lm-studio', name: 'LM Studio' }, 'lm-studio'],
  ])('uses the single-provider mark for %j', (current, markId) => {
    render({ connection: connection(current) });
    expect(markProviderId()).toBe(markId);
    expect(byTestId('connection-drawer-avatar')).toBeNull();
  });

  it.each([
    { id: 'sakana', name: 'Sakana AI', initials: 'SA' },
    { id: 'requesty', name: 'Requesty', initials: 'RE' },
  ])(
    'uses initials for an unmarked $name connection',
    ({ id, name, initials }) => {
      render({ connection: connection({ id, name }) });
      expect(byTestId('connection-drawer-mark')).toBeNull();
      expect(byTestId('connection-drawer-avatar')?.textContent?.trim()).toBe(
        initials,
      );
    },
  );

  it.each([
    { state: 'legacy pre-consent', account: 'apiKey', saved: false },
    {
      state: 'legacy confirmed',
      account: 'apiKey',
      saved: false,
      confirmed: true,
    },
    {
      state: 'legacy active key',
      account: 'apiKey',
      saved: true,
      activated: true,
    },
    { state: 'legacy API account', account: 'apiKey', saved: true },
    { state: 'legacy ChatGPT', account: 'chatgpt', saved: true },
    { state: 'legacy signed out', account: 'signedOut', saved: true },
    { state: 'legacy missing key', account: 'chatgpt', saved: false },
    { state: 'home missing without key', account: 'homeMissing', saved: false },
    { state: 'home missing with key', account: 'homeMissing', saved: true },
  ] satisfies readonly {
    state: string;
    account: CodexHomeSnapshot['homeAccount'];
    saved: boolean;
    confirmed?: boolean;
    activated?: boolean;
  }[])(
    'pairs the drawer subtitle and real Codex editor for $state',
    async (row) => {
      const home: CodexHomeSnapshot = {
        ...codexApiHome,
        homeAccount: row.account,
        activeAccountConfirmed: 'confirmed' in row && row.confirmed === true,
        ptahActivated: 'activated' in row && row.activated === true,
      };
      codexHome.set(home);
      const current = connection({
        id: 'codex-api',
        codexHome: home,
        hasKey: row.saved,
        keyRevision: 9,
        keyHint: row.saved ? maskedKey : undefined,
      });
      connections.set({ status: 'ready', data: [current] });
      render({
        connection: current,
        initialTab: 'credentials',
      });
      await fixture.whenStable();
      fixture.detectChanges();

      const block = byTestId('codex-api-key-block');
      const status = byTestId('codex-api-key-status');
      const subtitle = row.saved ? 'Key saved on this machine' : undefined;
      expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
        subtitle,
      );
      expect(status?.textContent?.trim()).toBe(
        row.saved
          ? 'Key saved in Ptah.'
          : 'No key saved. Paste your OpenAI API key to use Codex (API).',
      );
      expect(byTestId('codex-api-key-billing')?.textContent?.trim()).toBe(
        'OpenAI bills this key for token use. Ptah shows token spend only. There are no plan limits.',
      );
      const migration = byTestId('codex-api-key-migration');
      if (row.account === 'apiKey') {
        expect(migration?.textContent).toContain(
          'Codex (API) now uses the key saved in Ptah.',
        );
        expect(migration?.textContent).toContain('Ptah does not sign you out.');
        expect(migration?.querySelector('button')).toBeNull();
      } else {
        expect(migration).toBeNull();
      }
      expect(block?.textContent).not.toContain('Key saved on this machine');

      if (row.saved) {
        expect(byTestId('codex-api-key-replace')?.textContent?.trim()).toBe(
          'Replace key',
        );
        expect(byTestId('codex-api-key-delete')?.textContent?.trim()).toBe(
          'Remove key',
        );
      } else {
        expect(status?.textContent).not.toMatch(
          /uses the API account already active|OpenAI bills .* runs to that account/,
        );
        expect(
          status?.querySelector('[data-testid="codex-api-key-billing"]'),
        ).toBeNull();
        expect(byTestId('codex-api-key-save')?.textContent?.trim()).toBe(
          'Save key',
        );
        expect(block?.textContent).not.toContain('Add key');
        expect(block?.textContent).not.toContain('Cancel');
        const input = block?.querySelector('input');
        expect(input?.type).toBe('password');
        if (!input) throw new Error('Expected the Codex key field');
        input.value = 'draft-sentinel';
        input.dispatchEvent(new Event('input'));
        fixture.detectChanges();
        expect(block?.textContent).toContain('Cancel');
      }
      expect(block?.textContent).not.toMatch(/Activate key|Use active account/);
    },
  );

  const apiTabs = ['Overview & Used By', 'Credentials', 'Models & Tiers'];

  it.each([
    ['gemini-api', 'not-checked'],
    ['gemini-api', 'check-failed'],
    ['codex-api', 'not-checked'],
    ['codex-api', 'check-failed'],
  ])(
    'states the unreadable key once on every %s tab with route status %s',
    async (id, status) => {
      const unreadable: NativeApiKeyStatus = { status: 'unreadable' };
      geminiKey.set(unreadable);
      const current = connection({
        id,
        hasKey: false,
        keyUnreadable: true,
        runtimeInstalled: true,
        codexHome: codexApiHome,
        ...(id === 'codex-api' ? { keyRevision: 9 } : {}),
      });
      if (id === 'codex-api')
        connections.set({ status: 'ready', data: [current] });
      render({ connection: current, status });

      for (const label of apiTabs) {
        selectTab(label);
        await fixture.whenStable();
        fixture.detectChanges();
        expect(
          query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
        ).toBe(label);
        expect(
          root().textContent?.match(
            /could not read the (?:saved|stored) key|saved key unreadable/gi,
          ),
        ).toHaveLength(1);
        expect(root().textContent).not.toMatch(
          /No key saved|Needs key|Add key/i,
        );
        if (label === 'Overview & Used By' && status === 'check-failed') {
          expect(byTestId('connection-status')?.textContent?.trim()).toBe(
            'Check failed',
          );
          expect(byTestId('connection-credential')?.textContent?.trim()).toBe(
            'Saved key unreadable',
          );
          expect(byTestId('connection-drawer-subtitle')).toBeNull();
        }
      }
    },
  );

  it.each(['gemini-api', 'codex-api'])(
    'keeps unavailable status in the subtitle on each %s tab',
    async (id) => {
      connections.set({ status: 'error' });
      geminiKey.set(undefined);
      render({
        connection: connection({
          id,
          hasKey: false,
          runtimeInstalled: true,
          codexHome: codexApiHome,
        }),
      });
      for (const label of apiTabs) {
        selectTab(label);
        await fixture.whenStable();
        for (let pass = 0; pass < 5; pass += 1) await Promise.resolve();
        fixture.detectChanges();
        expect(
          query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
        ).toBe(label);
        expect(
          byTestId('connection-drawer-subtitle')?.textContent?.trim(),
        ).toBe('Key status unavailable');
        expect(
          root().textContent?.match(/Key status unavailable/g),
        ).toHaveLength(1);
        expect(
          byTestId('connection-credential')?.textContent ?? '',
        ).not.toContain('Key status unavailable');
        if (label === 'Credentials') {
          const blockId =
            id === 'gemini-api'
              ? 'gemini-api-key-block'
              : 'codex-api-key-block';
          const message =
            id === 'gemini-api'
              ? 'Could not read the saved Gemini API key.'
              : 'Could not read the key status.';
          expect(
            byTestId(blockId)?.querySelector('[role="alert"]')?.textContent,
          ).toContain(message);
        }
      }
    },
  );

  it('shows a rejected Gemini credential as a saved key with a masked hint in Credentials', async () => {
    geminiKey.set({ status: 'saved', keyHint: maskedKey });
    render({
      connection: connection({
        id: 'gemini-api',
        runtimeInstalled: true,
        keyHint: maskedKey,
      }),
      lastCheck: {
        status: 'failed',
        reason: 'credential-rejected',
        latencyMs: null,
        checkedAt: new Date().toISOString(),
      },
    });
    expect(byTestId('connection-status')?.textContent?.trim()).toBe(
      'Credential rejected',
    );
    expect(byTestId('connection-credential')?.textContent?.trim()).toBe(
      maskedKey,
    );
    selectTab('Credentials');
    await fixture.whenStable();
    for (let pass = 0; pass < 5; pass += 1) await Promise.resolve();
    fixture.detectChanges();
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Key saved on this machine',
    );
    expect(byTestId('gemini-api-key-status')?.textContent?.trim()).toBe(
      maskedKey,
    );
    expect(byTestId('gemini-api-key-replace')?.textContent?.trim()).toBe(
      'Replace key',
    );
    expect(byTestId('gemini-api-key-block')?.textContent).not.toMatch(
      /Credential rejected|Key saved on this machine/,
    );
  });

  it('states the saved optional local key only in the subtitle on each tab', () => {
    render({
      connection: connection({ id: 'ollama-local', authMode: 'local-native' }),
    });
    for (const label of apiTabs) {
      selectTab(label);
      expect(
        query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
      ).toBe(label);
      expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
        'Local server · Optional key saved on this machine',
      );
      expect(
        root().textContent?.match(/optional key saved on this machine/gi),
      ).toHaveLength(1);
      expect(root().textContent).not.toMatch(/Replace key|Remove key/);
    }
  });

  it.each([
    {
      hasKey: true,
      subtitle: 'Key saved on this machine',
      credential: maskedKey,
    },
    { hasKey: false, subtitle: undefined, credential: 'No key saved' },
  ])(
    'keeps key state separate from a running check (saved: $hasKey)',
    ({ hasKey, subtitle, credential }) => {
      render({
        connection: connection({
          hasKey,
          keyHint: hasKey ? maskedKey : undefined,
        }),
        checking: true,
        status: 'checking',
      });
      expect(byTestId('connection-status')?.textContent?.trim()).toBe(
        'Checking…',
      );
      expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
        subtitle,
      );
      expect(
        byTestId('connection-credential-storage')?.textContent?.trim() ??
          byTestId('connection-key-hint')?.textContent?.trim(),
      ).toBe(credential);
      selectTab('Credentials');
      expect(byTestId('credentials-key-mask')?.textContent?.trim()).toBe(
        credential,
      );
      selectTab('Models & Tiers');
      expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
        subtitle,
      );
    },
  );

  it('keeps unsupported Codex status out of the subtitle and the key editor unavailable', async () => {
    render({
      connection: connection({
        id: 'codex-api',
        hasKey: false,
        configured: false,
        nativeUnavailable: true,
      }),
    });
    expect(byTestId('connection-status')?.textContent?.trim()).toBe(
      'Not available on this host',
    );
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    selectTab('Credentials');
    await fixture.whenStable();
    for (let pass = 0; pass < 5; pass += 1) await Promise.resolve();
    fixture.detectChanges();
    expect(
      query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    ).toBe('Credentials');
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(
      byTestId('codex-api-key-block')?.querySelector('[role="alert"]')
        ?.textContent,
    ).toContain('Could not read the key status.');
    expect(byTestId('codex-api-key-input')).toBeNull();
  });

  const subscriptionCases: ReadonlyArray<{
    current: ProvidersConnection;
    status: 'connected' | 'unauthenticated' | 'authentication-deferred';
    method: string;
    overview: string;
    credentials: string;
  }> = [
    {
      current: CLAUDE_CLI,
      status: 'connected',
      method: 'CLI sign-in',
      overview: 'Connected',
      credentials: 'CLI sign-in session',
    },
    {
      current: connection({
        id: 'antigravity-cli',
        authMode: 'cli',
        name: 'Antigravity (subscription)',
        hasKey: false,
      }),
      status: 'authentication-deferred',
      method: 'CLI sign-in',
      overview: 'Sign-in checked on open',
      credentials: 'CLI sign-in session',
    },
    {
      current: connection({
        id: 'openai-codex',
        authMode: 'oauth',
        hasKey: false,
        accountLabel: 'Fixture account',
        codexHome: { ...codexApiHome, homeAccount: 'chatgpt' },
      }),
      status: 'connected',
      method: 'ChatGPT sign-in',
      overview: 'Connected',
      credentials: 'Signed in with ChatGPT',
    },
    {
      current: connection({
        id: 'openai-codex',
        authMode: 'oauth',
        hasKey: false,
        configured: false,
        codexHome: { ...codexApiHome, homeAccount: 'signedOut' },
      }),
      status: 'unauthenticated',
      method: 'ChatGPT sign-in',
      overview: 'Sign-in required',
      credentials: 'Sign in with ChatGPT to use your plan.',
    },
  ];

  it.each(subscriptionCases)(
    'keeps $current.id $status method copy in the relevant tab',
    ({ current, status, method, overview, credentials }) => {
      render({ connection: current, status });
      expect(byTestId('connection-status')?.textContent?.trim()).toBe(overview);
      expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe(
        method,
      );
      expect(root().textContent?.split(method)).toHaveLength(2);
      expect(
        byTestId('connection-drawer-subtitle')?.textContent ?? '',
      ).not.toContain(method);
      selectTab('Credentials');
      expect(
        byTestId('connection-credentials')?.textContent?.split(credentials),
      ).toHaveLength(2);
      expect(
        byTestId('connection-drawer-subtitle')?.textContent ?? '',
      ).not.toContain(method);
      selectTab('Models & Tiers');
      expect(root().textContent).not.toContain(method);
    },
  );

  it.each([
    { current: SOVEREIGNEG, initials: 'SO' },
    { current: connection({ id: 'sakana', name: 'Sakana' }), initials: 'SA' },
    {
      current: connection({
        id: 'openai',
        name: 'OpenAI gateway',
        custom: true,
      }),
      initials: 'OG',
    },
  ])('shows the initials fallback for $current.id', ({ current, initials }) => {
    render({ connection: current });
    expect(byTestId('connection-drawer-mark')).toBeNull();
    expect(byTestId('connection-drawer-avatar')?.textContent?.trim()).toBe(
      initials,
    );
    expect(byTestId('connection-drawer-avatar')?.className).toContain(
      'text-base-content',
    );
  });

  it('keeps tab bodies inside the stage with direction from tab order', () => {
    render({ connection: SOVEREIGNEG });
    const stage = query('.ptah-motion-stage');
    expect(stage).not.toBeNull();
    selectTab('Credentials');
    expect(stage?.getAttribute('data-motion-dir')).toBe('forward');
    expect(
      query('ptah-connection-credentials-tab')?.closest('.ptah-motion-panel'),
    ).not.toBeNull();
    expect(stage?.classList.contains('px-2')).toBe(false);
    expect(
      stage
        ?.querySelector(':scope > .ptah-motion-panel')
        ?.classList.contains('px-2'),
    ).toBe(true);
    expect(
      stage
        ?.querySelector(':scope > .ptah-motion-panel')
        ?.classList.contains('pt-4'),
    ).toBe(true);
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(
      1,
    );
    selectTab('Overview & Used By');
    expect(stage?.getAttribute('data-motion-dir')).toBe('back');
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(
      1,
    );
  });

  it('stays open while a Pi model is being saved', () => {
    render({
      connection: connection({ id: 'ptah-pi', name: 'Pi' }),
      piSettingsAvailable: true,
    });
    const closed = jest.fn();
    fixture.componentInstance.closed.subscribe(closed);
    const drawer = fixture.debugElement.query(
      By.directive(NativeDrawerComponent),
    );
    const editor = fixture.debugElement.query(By.directive(PiSettingsComponent))
      .componentInstance as PiSettingsComponent;
    editor.saving.set(true);
    drawer.triggerEventHandler('closed');
    expect(closed).not.toHaveBeenCalled();
    editor.saving.set(false);
    drawer.triggerEventHandler('closed');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('shows no sign-in tabs for Pi when its settings are not available', () => {
    render({
      connection: connection({ id: 'ptah-pi', name: 'Pi' }),
      piSettingsAvailable: false,
    });
    expect(
      query('[data-testid="connection-drawer-pi-desktop-only"]')?.textContent,
    ).toContain('Ptah desktop app');
    expect(query('[data-testid="connection-drawer-tabs"]')).toBeNull();
    expect(query('ptah-pi-settings')).toBeNull();
  });

  it('projects every connection tab panel directly into the motion stage', () => {
    for (const [current, accountsAvailable] of [
      [CLAUDE_CLI, true],
      [SOVEREIGNEG, false],
    ] as const) {
      render({ connection: current, accountsAvailable });
      for (const label of tabLabels()) {
        if (!label) throw new Error('missing tab label');
        selectTab(label);
        const panel = query(
          '[data-testid="native-tabpanel"] > .ptah-motion-panel',
        );
        expect(panel).not.toBeNull();
        expect(
          panel?.parentElement?.classList.contains('ptah-motion-stage'),
        ).toBe(true);
        expect(panel?.classList.contains('px-2')).toBe(true);
        expect(panel?.classList.contains('pt-4')).toBe(true);
      }
    }
  });

  it.each([
    [
      'an API-key connection',
      Z_AI,
      ['Overview & Used By', 'Credentials', 'Models & Tiers'],
    ],
    [
      'the Claude CLI subscription',
      CLAUDE_CLI,
      ['Overview & Used By', 'Credentials', 'Models & Tiers'],
    ],
    [
      'a custom endpoint',
      SOVEREIGNEG,
      ['Overview & Used By', 'Credentials', 'Models & Tiers', 'Advanced'],
    ],
  ])('renders only the tabs that apply to %s', (_name, value, labels) => {
    render({ connection: value });
    expect(tabLabels()).toEqual(labels);
  });

  it('is per connection: mode and credential copy follow the connection, not Claude', () => {
    render({ connection: CLAUDE_CLI });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe(
      'CLI sign-in',
    );
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe(
      'Managed by the Claude CLI',
    );
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Claude CLI',
    );
    render({
      connection: connection({
        id: 'kimi-cli',
        name: 'Kimi Code',
        authMode: 'cli',
        hasKey: false,
      }),
    });
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe(
      'Managed by the Kimi Code CLI',
    );
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Kimi Code CLI',
    );
    render({ connection: SOVEREIGNEG });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe(
      'API key (custom endpoint)',
    );
    // The custom subtitle carries the gateway, never the key, so this row states the
    // saved key when the host reports no masked hint.
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe(
      'Key saved on this machine',
    );
    expect(byTestId('connection-key-hint')).toBeNull();
    render({ connection: { ...SOVEREIGNEG, keyHint: maskedKey } });
    expect(byTestId('connection-key-hint')?.textContent?.trim()).toBe(
      maskedKey,
    );
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe(
      maskedKey,
    );
    render({
      connection: connection({
        id: 'keyless',
        name: 'keyless',
        custom: true,
        hasKey: false,
      }),
    });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe(
      'Custom endpoint',
    );
    // An unreadable key belongs to the subtitle (D1), so this row stays silent.
    render({ connection: { ...SOVEREIGNEG, keyUnreadable: true } });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Custom gateway · Saved key unreadable',
    );
    expect(byTestId('connection-credential-storage')).toBeNull();
  });

  it('an OAuth connection without a fallback key (Codex) shows no key hint on Overview', () => {
    render({
      connection: connection({
        id: 'openai-codex',
        name: 'Codex (subscription)',
        authMode: 'oauth',
        keyHint: '•••• 8f21',
      }),
    });
    expect(byTestId('connection-key-hint')).toBeNull();
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')).toBeNull();
  });

  it('shows missing generic API key copy only in the slot whose status needs it', () => {
    render({ connection: connection({ hasKey: false }), status: 'needs-key' });
    expect(byTestId('connection-status')?.textContent?.trim()).toBe(
      'Needs key',
    );
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')).toBeNull();

    render({ status: 'check-failed' });
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe(
      'No key saved',
    );
    expect(root().textContent?.match(/No key saved/g)).toHaveLength(1);
  });

  it('a generic unreadable key reads as unknown on Overview and Credentials, and Retry re-reads', () => {
    const unreadable = connection({ hasKey: false, keyUnreadable: true });
    render({ connection: unreadable });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Saved key unreadable',
    );
    expect(byTestId('connection-credential-storage')).toBeNull();
    expect(root().textContent?.match(/Saved key unreadable/g)).toHaveLength(1);
    selectTab('Credentials');
    expect(byTestId('credentials-key-unreadable')?.textContent?.trim()).toBe(
      '',
    );
    expect(
      byTestId('credentials-key-unreadable')
        ?.querySelector('lucide-angular')
        ?.getAttribute('aria-hidden'),
    ).toBe('true');
    expect(
      byTestId('credentials-key-unreadable-retry')?.getAttribute('aria-label'),
    ).toBe('Retry reading the saved key');
    expect(byTestId('credentials-replace')?.textContent?.trim()).toBe(
      'Replace key',
    );
    expect(byTestId('credentials-delete')?.textContent?.trim()).toBe(
      'Remove key',
    );
    const all = root().textContent ?? '';
    for (const wording of [
      'No key stored',
      'No key saved',
      'Not set',
      'Add API key',
      'Add key',
    ])
      expect(all).not.toContain(wording);
    const retried = jest.fn();
    fixture.componentInstance.keyRetryRequested.subscribe(retried);
    byTestId('credentials-key-unreadable-retry')?.click();
    expect(retried).toHaveBeenCalledTimes(1);
  });

  const unreadableCases = [
    { current: Z_AI, subtitle: 'Saved key unreadable' },
    { current: SOVEREIGNEG, subtitle: 'Custom gateway · Saved key unreadable' },
    {
      current: connection({ id: 'ollama-local', authMode: 'local-native' }),
      subtitle: 'Local server · Saved key unreadable',
    },
  ];

  it.each(unreadableCases)(
    'states $current.id key unreadability once per tab when the route says needs-key',
    ({ current, subtitle }) => {
      render({
        connection: { ...current, hasKey: false, keyUnreadable: true },
        status: 'needs-key',
      });
      expect(byTestId('connection-status')?.textContent?.trim()).toBe(
        'Not checked',
      );
      expect(byTestId('connection-credential-storage')).toBeNull();
      for (const label of tabLabels()) {
        selectTab(label);
        expect(
          query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
        ).toBe(label);
        expect(
          byTestId('connection-drawer-subtitle')?.textContent?.trim(),
        ).toBe(subtitle);
        const content = root().textContent ?? '';
        expect(content).not.toMatch(/Needs key|No key saved/);
        expect(
          content.match(/Saved key unreadable|Could not read the saved key\./g),
        ).toHaveLength(1);
      }
    },
  );

  it('does not infer key absence from an earlier check when the saved key cannot be read', () => {
    render({
      connection: connection({ hasKey: false, keyUnreadable: true }),
      status: 'needs-key',
      lastCheck: {
        status: 'failed',
        reason: 'no-stored-credential',
        latencyMs: null,
        checkedAt: new Date().toISOString(),
      },
    });
    expect(byTestId('connection-status')?.textContent?.trim()).toBe(
      'Not checked',
    );
    expect(root().textContent).not.toMatch(/Needs key|No key saved/);
    expect(root().textContent?.match(/Saved key unreadable/g)).toHaveLength(1);
  });

  it("names a custom endpoint's protocol only when the state knows it", () => {
    render({ connection: SOVEREIGNEG });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Custom gateway',
    );
    render({ customProtocol: 'openai' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Custom gateway · OpenAI-compatible',
    );
    render({ customProtocol: 'anthropic' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Custom gateway · Anthropic-compatible',
    );
    // Host data outside the type (a future protocol) never renders as "undefined".
    render({ customProtocol: 'grpc' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe(
      'Custom gateway',
    );
  });

  it.each([
    ['Z.AI', 'ZA'],
    ['sovereigneg', 'SO'],
    ['Codex (subscription)', 'CS'],
    ['', '?'],
    ['\u{1D400}lpha Beta', '\u{1D400}B'],
    ['\u{1D400}\u{1D401}', '\u{1D400}\u{1D401}'],
  ])('avatar initials of "%s" are %s', (name, initials) => {
    expect(connectionInitials(name)).toBe(initials);
  });

  it('the Overview footer has Close only; other tabs add one primary action, never a blanket Save (deviation 3)', () => {
    const setup = jest.fn();
    fixture.componentInstance.setupRequested.subscribe(setup);
    render({ connection: SOVEREIGNEG, canEdit: true });
    expect(byTestId('connection-edit-in-setup')).toBeNull();
    expect(byTestId('connection-drawer-close')).not.toBeNull();
    expect(root().textContent).not.toContain('Save Changes');

    // A custom gateway keeps setup (D14) for what its tabs do not hold: its address on Credentials, its
    // own default models on Models & Tiers, its name and protocol on Advanced.
    for (const label of ['Credentials', 'Models & Tiers', 'Advanced']) {
      selectTab(label);
      const buttons = Array.from(
        query('[drawer-footer]')?.querySelectorAll('button') ?? [],
      );
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        'Close',
        'Edit in setup',
      ]);
      expect(byTestId('connection-setup-copy')?.textContent).toContain(
        'in setup',
      );
    }
    byTestId('connection-edit-in-setup')?.click();
    expect(setup).toHaveBeenCalledWith('sovereigneg');
  });

  it.each([
    ['an API-key connection', Z_AI],
    ['the Claude CLI subscription', CLAUDE_CLI],
  ])(
    'Credentials of %s holds every credential path: the tab body, no setup fallback',
    (_name, value) => {
      render({ connection: value, canEdit: true });
      selectTab('Credentials');
      expect(byTestId('connection-credentials')).not.toBeNull();
      expect(byTestId('connection-edit-in-setup')).toBeNull();
      const buttons = Array.from(
        query('[drawer-footer]')?.querySelectorAll('button') ?? [],
      );
      expect(buttons.map((button) => button.textContent?.trim())).toEqual([
        'Close',
      ]);
    },
  );

  it('relays the Credentials tab requests', () => {
    const deleted = jest.fn();
    fixture.componentInstance.deleteKeyRequested.subscribe(deleted);
    render({ connection: Z_AI });
    selectTab('Credentials');
    byTestId('credentials-delete')?.click();
    fixture.detectChanges();
    byTestId('credentials-delete-confirm-button')?.click();
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an API-key connection', Z_AI],
    ['the Claude CLI subscription', CLAUDE_CLI],
  ])(
    'Models & Tiers of %s holds every tier edit: the tab body, no setup fallback',
    (_name, value) => {
      render({ connection: value, canEdit: true });
      selectTab('Models & Tiers');
      expect(byTestId('connection-models')).not.toBeNull();
      expect(byTestId('connection-edit-in-setup')).toBeNull();
    },
  );

  it('mounts the Advanced tab for a custom gateway, with its driver state', () => {
    render({ connection: SOVEREIGNEG, isDriver: true });
    selectTab('Advanced');
    expect(byTestId('connection-advanced')).not.toBeNull();
    expect(byTestId('advanced-delete-blocked')?.textContent?.trim()).toBe(
      'Switch the main agent first.',
    );
  });

  it('Edit in setup is disabled while setup cannot start', () => {
    render({ connection: SOVEREIGNEG, canEdit: false });
    selectTab('Advanced');
    expect(
      (byTestId('connection-edit-in-setup') as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('the Models & Tiers tab shows a busy skeleton until its tiers load', () => {
    render({ connection: Z_AI });
    selectTab('Models & Tiers');
    expect(byTestId('models-skeleton')?.getAttribute('aria-busy')).toBe('true');
  });

  it('Close, Esc and the header close button all request closure', () => {
    const closed = jest.fn();
    fixture.componentInstance.closed.subscribe(closed);
    render({ connection: Z_AI });
    byTestId('connection-drawer-close')?.click();
    query('[role="dialog"]')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    byTestId('native-drawer-close')?.click();
    expect(closed).toHaveBeenCalledTimes(3);
  });

  // The role link focuses a section on the same Providers page, behind this modal drawer: the drawer closes.
  it.each([
    {
      current: connection({
        id: 'antigravity-cli',
        authMode: 'cli',
        hasKey: false,
      }),
      ids: ['sibling-hint-open', 'connection-check', 'usage-retry'],
    },
    {
      current: connection({ id: 'gemini-api', runtimeInstalled: true }),
      ids: ['connection-check', 'connection-open-sibling', 'usage-retry'],
    },
  ])(
    'keeps Overview controls in reading order for $current.id',
    ({ current, ids }) => {
      render({
        connection: current,
        usageError: true,
        siblingKeyHint:
          current.id === 'antigravity-cli'
            ? { targetId: 'gemini-api', providerLabel: 'Antigravity (API)' }
            : null,
      });
      const controls = Array.from(
        root().querySelectorAll<HTMLButtonElement>(
          '[data-testid="sibling-hint-open"], [data-testid="connection-check"], [data-testid="connection-open-sibling"], [data-testid="connection-used-by-error"] button',
        ),
      );
      expect(
        controls.map((control) => control.dataset['testid'] ?? 'usage-retry'),
      ).toEqual(ids);
    },
  );

  it('requests closure when the Overview role link opens its deep link', () => {
    const closed = jest.fn();
    fixture.componentInstance.closed.subscribe(closed);
    render({ connection: Z_AI });
    const overview = fixture.debugElement.query(
      (node) => node.name === 'ptah-connection-overview-tab',
    );
    overview.triggerEventHandler('roleLinkOpened');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('opening another connection starts again on Overview, and a stale tab falls back to Overview', () => {
    render({ connection: SOVEREIGNEG });
    selectTab('Advanced');
    expect(
      query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    ).toBe('Advanced');
    render({ connection: Z_AI });
    expect(
      query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
    ).toBe('Overview & Used By');
  });

  describe('Accounts tab', () => {
    it('keeps named Claude accounts out of the Copilot drawer on Electron', () => {
      render({
        connection: connection({
          id: 'copilot-cli',
          name: 'GitHub Copilot',
          authMode: 'cli',
        }),
        accountsAvailable: true,
      });
      expect(tabLabels()).toEqual([
        'Overview & Used By',
        'Credentials',
        'Models & Tiers',
      ]);
    });

    it('is absent when the host does not serve named accounts', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: false });
      expect(tabLabels()).not.toContain('Accounts');
    });

    it('is second for the Claude subscription when available, and absent for other kinds', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: true });
      expect(tabLabels()).toEqual([
        'Overview & Used By',
        'Accounts',
        'Credentials',
        'Models & Tiers',
      ]);
      render({ connection: Z_AI });
      expect(tabLabels()).not.toContain('Accounts');
    });

    it('renders the accounts tab with no setup copy or Edit in setup, and resets to Overview on connection change', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: true });
      selectTab('Accounts');
      expect(query('ptah-accounts-tab')).not.toBeNull();
      expect(byTestId('connection-setup-copy')).toBeNull();
      expect(byTestId('connection-edit-in-setup')).toBeNull();
      render({ connection: Z_AI });
      render({ connection: CLAUDE_CLI });
      expect(
        query('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
      ).toBe('Overview & Used By');
      expect(query('ptah-accounts-tab')).toBeNull();
    });

    describe('initialTab', () => {
      const selectedTab = () =>
        query('[role="tab"][aria-selected="true"]')?.textContent?.trim();

      it('opens on Accounts for the Claude subscription when requested and available', () => {
        render({
          initialTab: 'accounts',
          connection: CLAUDE_CLI,
          accountsAvailable: true,
        });
        expect(selectedTab()).toBe('Accounts');
        expect(query('ptah-accounts-tab')).not.toBeNull();
      });

      it('opens on Overview without it', () => {
        render({ connection: CLAUDE_CLI, accountsAvailable: true });
        expect(selectedTab()).toBe('Overview & Used By');
        expect(query('ptah-accounts-tab')).toBeNull();
      });

      it('falls back to Overview when the requested tab is not shown (inert host or another kind)', () => {
        render({
          initialTab: 'accounts',
          connection: CLAUDE_CLI,
          accountsAvailable: false,
        });
        expect(selectedTab()).toBe('Overview & Used By');
        expect(query('ptah-accounts-tab')).toBeNull();
        render({ connection: Z_AI, accountsAvailable: true });
        expect(selectedTab()).toBe('Overview & Used By');
      });

      it('re-applies the requested tab when the connection changes', () => {
        render({
          initialTab: 'accounts',
          connection: CLAUDE_CLI,
          accountsAvailable: true,
        });
        selectTab('Credentials');
        expect(selectedTab()).toBe('Credentials');
        render({ connection: Z_AI });
        expect(selectedTab()).toBe('Overview & Used By');
        render({ connection: CLAUDE_CLI });
        expect(selectedTab()).toBe('Accounts');
      });

      it('opens on Overview again once the request is cleared', () => {
        render({
          initialTab: 'accounts',
          connection: CLAUDE_CLI,
          accountsAvailable: true,
        });
        render({ connection: null, initialTab: null });
        render({ connection: CLAUDE_CLI });
        expect(selectedTab()).toBe('Overview & Used By');
      });
    });

    it('lets the tab strip wrap instead of keeping every label on one line', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: true });
      const strip = byTestId('connection-drawer-tabs');
      expect(strip?.className).toContain('[&_[role=tablist]]:flex-wrap');
      expect(strip?.className).not.toContain('whitespace-nowrap');
    });
  });

  it('passes the Used-by state through to the Overview', () => {
    render({ connection: SOVEREIGNEG, usedBy: [], usageComplete: true });
    expect(byTestId('connection-used-by-empty')?.textContent).toContain(
      'Not used yet',
    );
    render({ usageComplete: false });
    expect(
      byTestId('connection-used-by-loading')?.getAttribute('aria-busy'),
    ).toBe('true');
  });
});
