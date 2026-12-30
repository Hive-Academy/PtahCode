import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
  signal,
} from '@angular/core';
import {
  DeferBlockState,
  TestBed,
  type ComponentFixture,
} from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AuthStateService,
  ClaudeRpcService,
  RpcResult,
  ProvidersSettingsStateService,
  type ProvidersSettingsSection,
  type ProvidersEffectiveRoute,
  type ProvidersSettingsCommit,
  type ProvidersConnection,
  type ProvidersExternalAuth,
  ClaudeAmbientStatusService,
  ProviderAccountsStateService,
  VSCodeService,
  type ClaudeAmbientStatusView,
  type ProviderAccountsView,
} from '@ptah-extension/core';
import {
  CONNECTION_DISPLAY_NAMES,
  PI_UNCONFIGURED_STATUS,
  PI_ON_STATUS,
} from '@ptah-extension/shared';
import type {
  AuthVerifyDraftConnectionResult,
  PiSettingsAction,
  PiSettingsResult,
  CodexHomeSnapshot,
  CodexCommandResult,
  ConfigGetScopesResult,
  SettingScope,
  ProviderAccountState,
  ProviderAccountSummary,
} from '@ptah-extension/shared';
import { ConnectionDetailDrawerComponent } from './connection-detail-drawer.component';
import {
  PROVIDER_MODELS_LOADER,
  ProviderMarkComponent,
  PtahRichSelectComponent,
} from '@ptah-extension/ui';
import {
  ProvidersSettingsComponent,
  type ProvidersSettingsDrawerRequest,
} from './providers-settings.component';
import { MainAgentReassignPopoverComponent } from './main-agent-reassign-popover.component';
import { ProvidersModelsLoader } from './providers-models-loader.service';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import {
  ProviderSetupWizardComponent,
  type DraftVerifyConnectionFn,
  type DraftCancelVerificationFn,
  type ProviderWizardCommit,
  type WizardCommitState,
  type WizardExternalAction,
} from './provider-setup-wizard.component';
import { isDisabledControl } from '../feedback/busy-disabled.testing';
import { settingsProviderConnections } from './provider-connection-options';
import { ProviderConnectionCardComponent } from './provider-connection-card.component';

/** The page toast's current message: drawer and setup outcomes are said there, never inline. */
const toastMessage = () =>
  TestBed.inject(SettingsSaveFeedbackService).toast()?.message ?? null;

// jsdom has no native modal API for the drawer confirmation dialogs.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});

/** SettingsComponent provides the loader for every tab; the page itself provides none. */
const piSettingsRead = new RpcResult(true, {
  enabled: false,
  supported: true,
  sources: [],
  consent: false,
  status: 'disabled',
});

const SHELL_LOADER = {
  provide: PROVIDER_MODELS_LOADER,
  useClass: ProvidersModelsLoader,
};

@Component({
  selector: 'ptah-provider-setup-wizard',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: '<p>Wizard draft stays mounted</p>',
})
class WizardStub {
  readonly piModelSaved = output<void>();
  readonly piSettingsAvailable = input(false);
  readonly open = input(false);
  readonly deepLinkProviderId = input('');
  readonly offeredProviderSessionIds = input<readonly string[]>([]);
  readonly existingCredentialPresent = input(false);
  readonly verifyDraftConnection = input.required<DraftVerifyConnectionFn>();
  readonly cancelDraftVerification =
    input.required<DraftCancelVerificationFn>();
  readonly supportedSaveTargets = input<readonly SettingScope[]>([]);
  readonly workspaceName = input<string | null>(null);
  readonly mainRouteExists = input(false);
  readonly defaultsResolvable = input(false);
  readonly providersWithDefaults = input<ReadonlySet<string>>(new Set());
  readonly connectedProviderIds = input<ReadonlySet<string>>(new Set());
  readonly reservedCustomIds = input<ReadonlySet<string>>(new Set());
  readonly connectionsStatus = input<'loading' | 'ready' | 'error'>('ready');
  readonly saving = input(false);
  readonly retryConnectionsRequested = output<void>();
  readonly signInShortcut = output<string>();
  readonly commitState = input<WizardCommitState>('idle');
  readonly closed = output<void>();
  readonly commitRequested = output<ProviderWizardCommit>();
  readonly externalActionRequested = output<{
    providerId: string;
    action: WizardExternalAction;
  }>();
  readonly externalAuth = input<unknown>(null);
  readonly externalMessage = input<string | null>(null);
  readonly initialSetup = input<unknown>(null);
  readonly contextChanged = input(false);
  readonly commitDetail = input('');
  readonly providerChanged = output<string>();
  readonly reviewContextRequested = output<void>();
}

function ready<T>(data: T): ProvidersSettingsSection<T> {
  return { status: 'ready', data, error: null };
}
function unloaded<T>(): ProvidersSettingsSection<T> {
  return { status: 'unloaded', data: null, error: null };
}
const route: ProvidersEffectiveRoute = {
  route: 'api-key',
  ready: true,
  blockers: [],
  driverProviderId: 'first',
  resolvedAuthModality: 'api-key',
  resolvedModel: { kind: 'model', id: 'model-a' },
  storedAuthMethodScope: 'global',
  authMethodIsUnset: false,
  providers: [
    { id: 'first', type: 'apiKey', status: 'connected' },
    { id: 'second', type: 'apiKey', status: 'connected' },
  ],
  lastSuccessfulProbeAt: '2026-09-22T10:00:00Z',
  lastFailedProbeAt: null,
  probedAt: '2026-09-22T10:00:00Z',
  fromCache: false,
};
const idle: ProvidersSettingsCommit = {
  status: 'idle',
  saved: [],
  unsaved: [],
  unconfirmed: [],
  refreshFailed: false,
  message: null,
};
const connection = (id: string): ProvidersConnection => ({
  id,
  name: id,
  authMode: 'apiKey',
  configured: true,
  hasKey: true,
  custom: false,
  defaultsResolvable: true,
  accountLabel: null,
  tokenStale: false,
});
const draft: ProviderWizardCommit = {
  providerId: 'first',
  displayName: 'First',
  authMode: 'apiKey',
  customName: null,
  customProtocol: null,
  credential: { kind: 'apiKey', value: 'private-draft-key' },
  existingKeyReused: false,
  baseUrl: null,
  verified: {
    probeId: 'probe',
    checkedAt: '2026-09-22T10:00:00Z',
    latencyMs: 1,
    modelUsed: 'one',
  },
  tiers: { everyday: 'one', complex: 'two', fast: 'three' },
  tierSnapshot: { everyday: null, complex: null, fast: null },
  editedTiers: ['everyday', 'complex', 'fast'],
  saveTo: 'global',
  activation: 'connect-only',
};

class StateStub {
  readonly planAccountsStatus = signal<'loading' | 'error' | 'ready'>('ready');
  readonly planAccounts = signal<
    ReturnType<ProvidersSettingsStateService['planAccounts']>
  >([]);
  readonly connectionSetup = signal<
    ProvidersSettingsSection<{
      providerId: string;
      baseUrl: string | null;
      tiers: {
        sonnet: string | null;
        opus: string | null;
        haiku: string | null;
      };
    }>
  >(unloaded());
  readonly cliTest = signal(unloaded());
  /** The stored Setup pin, read by the D-14 hint. */
  readonly setupModel = signal<
    ProvidersSettingsSection<{
      committed: { provider: string; model: string } | null;
    }>
  >(ready({ committed: null }));
  readonly refreshConnectionSetup = jest.fn(async () => undefined);
  readonly testCliConnection = jest.fn(async () => undefined);
  readonly saveCursorCredential = jest.fn(async () => undefined);
  readonly route =
    signal<ProvidersSettingsSection<ProvidersEffectiveRoute>>(unloaded());
  readonly scopes = signal<ProvidersSettingsSection<ConfigGetScopesResult>>(
    ready({ activePath: '/workspace', entries: [] }),
  );
  readonly model = signal(ready({ model: 'model-a' }));
  readonly effort = signal(ready({ effort: undefined }));
  readonly connections = signal<
    ProvidersSettingsSection<readonly ProvidersConnection[]>
  >(ready([connection('first'), connection('second')]));
  // Read by the connection drawer's Used-by list.
  readonly memory = signal(ready({ curatorProvider: '' }));
  readonly enhancement = signal(
    ready({ provider: '', model: '', timeoutMs: 120000 }),
  );
  readonly customEntry = jest.fn(() => null);
  readonly deleteStoredKey = jest.fn(
    async (_id: string, _context: unknown) => true,
  );
  readonly cliAgents = signal(ready([]));
  readonly cliModels = signal(ready({}));
  readonly mainSources = signal(ready({}));
  readonly orchestration = signal<
    ProvidersSettingsSection<{
      detectedClis: { cli: string; installed: boolean }[];
      disabledClis: string[];
    }>
  >(ready({ detectedClis: [], disabledClis: [] }));
  /** The drawer's last check (Batch 28d); `checkProviderConnection` runs it. */
  readonly connectionCheck = signal<{
    providerId: string;
    status: 'checking' | 'done' | 'failed';
  } | null>(null);
  readonly checkProviderConnection = jest.fn(
    async (_providerId: string) => undefined,
  );
  readonly externalAuth =
    signal<ProvidersSettingsSection<ProvidersExternalAuth>>(unloaded());
  readonly delegatedModelOptions = signal(unloaded());
  readonly refreshDelegatedModelOptions = jest.fn(async () => undefined);
  readonly verification =
    signal<ProvidersSettingsSection<AuthVerifyDraftConnectionResult>>(
      unloaded(),
    );
  readonly commit = signal<ProvidersSettingsCommit>(idle);
  // Deliberately stale even during loading: the coordinator must defend the rendering boundary.
  readonly activeProviderId = signal<string | null>('first');
  readonly open = jest.fn(async () => undefined);
  readonly refresh = jest.fn(async () => undefined);
  readonly refreshRoute = jest.fn(async () => undefined);
  readonly checkConnection = jest.fn(async () => undefined);
  readonly refreshScopes = jest.fn(async () => undefined);
  readonly refreshMainSources = jest.fn(async () => undefined);
  readonly refreshModel = jest.fn(async () => undefined);
  readonly refreshEffort = jest.fn(async () => undefined);
  readonly refreshConnections = jest.fn(async () => undefined);
  readonly refreshCliAgents = jest.fn(async () => undefined);
  readonly refreshCliModels = jest.fn(async () => undefined);
  readonly refreshEnhancement = jest.fn(async () => undefined);
  readonly refreshOrchestration = jest.fn(async () => undefined);
  readonly reviewContext = jest.fn(() => ({
    scopeKey: 'workspace',
    activePath: '/workspace',
  }));
  readonly scopeEntry = jest.fn(() => null);
  readonly writeScopes = jest.fn((): SettingScope[] => [
    'global',
    'app',
    'workspace',
  ]);
  readonly saveSettings = jest.fn(async () => undefined);
  readonly clearScopeOverride = jest.fn(async () => undefined);
  readonly connectProvider = jest.fn(
    async (_draft: unknown, _context: unknown): Promise<boolean | undefined> =>
      undefined,
  );
  readonly activateConnection = jest.fn(async () => undefined);
  readonly verifyDraft = jest.fn(
    async (_params: { probeId: string }) => undefined,
  );
  readonly cancelVerification = jest.fn(async () => ({ cancelled: false }));
  readonly performExternalAuth = jest.fn(async () => undefined);
}

describe('ProvidersSettingsComponent', () => {
  let fixture: ComponentFixture<ProvidersSettingsComponent>;
  let state: StateStub;
  let element: HTMLElement;
  const chatHome: CodexHomeSnapshot = {
    homeAccount: 'chatgpt',
    installed: true,
    revision: 4,
    busy: false,
    ptahActivated: false,
    activeAccountConfirmed: false,
  };
  const authHome = signal<CodexHomeSnapshot | undefined>(undefined);
  const outcome = signal<{ result: CodexCommandResult } | null>(null);
  const checkRpc = jest.fn();
  const listModels = jest.fn(
    async (..._args: unknown[]) =>
      new RpcResult(true, {
        models: [{ id: 'catalog-model', name: 'Catalogue model' }],
      }),
  );
  beforeEach(async () => {
    // jsdom has no scrollIntoView; the popover's model list scrolls its active row into view.
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      writable: true,
      configurable: true,
      value: jest.fn(),
    });
    state = new StateStub();
    listModels.mockClear();
    authHome.set(undefined);
    outcome.set(null);
    checkRpc.mockReset();
    await TestBed.configureTestingModule({
      imports: [ProvidersSettingsComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        {
          provide: AuthStateService,
          useValue: {
            codexHome: authHome,
            codexCommandOutcome: outcome,
            codexKey: signal(undefined),
            refreshAuthStatus: async () => true,
          },
        },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: (method: string, ...args: unknown[]) =>
              method === 'provider:piSettings'
                ? Promise.resolve(piSettingsRead)
                : (method === 'auth:checkConnection' ? checkRpc : listModels)(
                    method,
                    ...args,
                  ),
          },
        },
        SHELL_LOADER,
        SettingsSaveFeedbackService,
      ],
    })
      .overrideComponent(ProvidersSettingsComponent, {
        remove: { imports: [ProviderSetupWizardComponent] },
        add: { imports: [WizardStub] },
      })
      .compileComponents();
    fixture = TestBed.createComponent(ProvidersSettingsComponent);
    element = document.body;
  });
  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });
  async function render() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  function button(label: string): HTMLButtonElement {
    const result = Array.from(document.querySelectorAll('button')).find(
      (node) => node.textContent?.trim() === label,
    );
    if (!result) throw new Error(`Missing button: ${label}`);
    return result;
  }
  function activeBadges() {
    return Array.from(
      document.querySelectorAll('[data-testid="status-badge"]'),
    ).filter((node) => node.textContent?.includes('Active for main agent'));
  }
  function wizard(): WizardStub {
    return fixture.debugElement
      .query(By.directive(WizardStub))
      .injector.get(WizardStub);
  }
  async function openWizard(trigger = button('Connect provider')) {
    trigger.click();
    await render();
  }

  describe('connection detail drawer', () => {
    const drawer = () =>
      document.querySelector('[data-testid="connection-detail-drawer"]');
    const statusText = () =>
      element
        .querySelector('[data-testid="connection-status"]')
        ?.textContent?.trim();
    const checkButton = () =>
      document.querySelector<HTMLButtonElement>(
        '[data-testid="connection-check"]',
      );
    async function openDrawer(id: string, opener?: HTMLElement) {
      opener?.focus();
      (
        fixture.componentInstance as unknown as {
          openDrawer(providerId: string): void;
        }
      ).openDrawer(id);
      await render();
    }

    it('removal (a loaded list without the id) closes the drawer, clears it, and returns focus to the opener', async () => {
      state.route.set(ready(route));
      await render();
      const opener = document.querySelector<HTMLElement>(
        'h2[data-focus="connections"]',
      ) as HTMLElement;
      await openDrawer('second', opener);
      expect(drawer()).not.toBeNull();
      (
        document.querySelector(
          '[data-testid="connection-check"]',
        ) as HTMLElement
      ).focus();

      state.connections.set(ready([connection('first')]));
      await render();
      expect(drawer()).toBeNull();
      expect(document.activeElement).toBe(opener);
      // Cleared, not parked: the connection coming back does not reopen the drawer by itself.
      state.connections.set(ready([connection('first'), connection('second')]));
      await render();
      expect(drawer()).toBeNull();
    });

    it('a refresh (list reloading with its data kept) leaves the drawer open', async () => {
      state.route.set(ready(route));
      await render();
      await openDrawer('second');
      state.connections.set({
        status: 'loading',
        data: [connection('first'), connection('second')],
        error: null,
      });
      await render();
      expect(drawer()).not.toBeNull();
      state.connections.set(ready([connection('first'), connection('second')]));
      await render();
      expect(drawer()).not.toBeNull();
    });

    it('during Check connection the status reads "Checking…" and the button is disabled', async () => {
      state.route.set(ready(route));
      await render();
      await openDrawer('second');
      expect(statusText()).toBe('Connected & verified');
      state.route.set({ status: 'loading', data: route, error: null });
      await render();
      expect(
        document.querySelector('[data-testid="connection-status-skeleton"]'),
      ).toBeNull();
      expect(statusText()).toBe('Checking…');
      expect(isDisabledControl(checkButton())).toBe(true);
    });

    it('a failed check reads "Check failed" with no host error text, and the check stays retryable', async () => {
      state.route.set(ready(route));
      await render();
      await openDrawer('second');
      state.route.set({
        status: 'error',
        data: route,
        error: 'Could not load this section. Retry.',
      });
      await render();
      expect(statusText()).toBe('Check failed');
      expect(
        document.querySelector('[data-testid="connection-overview"]')
          ?.textContent,
      ).not.toContain('Could not load this section');
      expect(isDisabledControl(checkButton())).toBe(false);
      checkButton()?.click();
      // Batch 28d: the drawer checks THIS connection (auth:checkConnection through the state), not a page refresh.
      expect(state.checkProviderConnection).toHaveBeenCalledWith('second');
      expect(state.checkConnection).not.toHaveBeenCalled();
    });

    describe('the recorded check and the key hint (Batch 28d)', () => {
      const lastChecked = () =>
        element
          .querySelector('[data-testid="connection-last-checked"]')
          ?.textContent?.trim();

      it("shows the route's recorded latency for this connection after a check", async () => {
        state.route.set(
          ready({
            ...route,
            providers: [
              route.providers[0],
              {
                ...route.providers[1],
                lastCheck: {
                  status: 'verified',
                  reason: null,
                  latencyMs: 92,
                  checkedAt: new Date().toISOString(),
                },
              },
            ],
          }),
        );
        await render();
        await openDrawer('second');
        expect(statusText()).toBe('Connected & verified (92ms)');
        expect(lastChecked()).toBe('Checked just now');
        // Another connection's record never shows here.
        await openDrawer('first');
        expect(statusText()).not.toMatch(/ms\)/);
        expect(lastChecked()).toBeUndefined();
      });

      it('its own running check reads "Checking…" with the button disabled; a failed request reads "Check failed" (D15)', async () => {
        state.route.set(
          ready({
            ...route,
            providers: [
              route.providers[0],
              {
                ...route.providers[1],
                lastCheck: {
                  status: 'verified',
                  reason: null,
                  latencyMs: 92,
                  checkedAt: new Date().toISOString(),
                },
              },
            ],
          }),
        );
        await render();
        await openDrawer('second');
        state.connectionCheck.set({ providerId: 'second', status: 'checking' });
        await render();
        expect(statusText()).toBe('Checking…');
        expect(isDisabledControl(checkButton())).toBe(true);
        state.connectionCheck.set({ providerId: 'second', status: 'failed' });
        await render();
        expect(statusText()).toBe('Check failed');
        expect(
          document.querySelector('[data-testid="connection-overview"]')
            ?.textContent,
        ).not.toContain('verified');
        expect(checkButton()?.textContent?.trim()).toBe('Retry');
        // Another connection's failed check does not touch this one.
        state.connectionCheck.set({ providerId: 'first', status: 'failed' });
        await render();
        expect(statusText()).toBe('Connected & verified (92ms)');
      });

      it('an Ollama Cloud card reads Connected with a stored key and Check unavailable without one', async () => {
        state.connections.set(
          ready([
            connection('first'),
            { ...connection('ollama-cloud'), authMode: 'local-native' },
          ]),
        );
        const label = () =>
          element
            .querySelector(
              '[data-connection-id="ollama-cloud"] [data-testid="status-copy"]',
            )
            ?.textContent?.trim();
        const withStatus = (status: 'connected' | 'skipped') =>
          ready({
            ...route,
            providers: [
              route.providers[0],
              { id: 'ollama-cloud', type: 'local-native' as const, status },
            ],
          });
        state.route.set(withStatus('connected'));
        await render();
        expect(label()).toBe('Connected');
        state.route.set(withStatus('skipped'));
        await render();
        expect(label()).toBe('Check unavailable');
      });

      it('Overview "Credential storage" shows the stored key\'s masked hint', async () => {
        state.connections.set(
          ready([
            connection('first'),
            { ...connection('second'), keyHint: '•••• 8f21' },
          ]),
        );
        state.route.set(ready(route));
        await render();
        await openDrawer('second');
        expect(
          element
            .querySelector('[data-testid="connection-credential-storage"]')
            ?.textContent?.replace(/\s+/g, ' ')
            .trim(),
        ).toBe('•••• 8f21');
        expect(
          element
            .querySelector('[data-testid="connection-drawer-subtitle"]')
            ?.textContent?.trim(),
        ).toBe('Key saved on this machine');
        await openDrawer('first');
        expect(
          element.querySelector(
            '[data-testid="connection-credential-storage"]',
          ),
        ).toBeNull();
      });

      it('an unreadable stored key (final review M-6): card and drawer Retry re-read the connections', async () => {
        state.connections.set(
          ready([
            connection('first'),
            { ...connection('second'), hasKey: false, keyUnreadable: true },
          ]),
        );
        state.route.set(ready(route));
        await render();
        const retry = document.querySelector<HTMLButtonElement>(
          '[data-connection-id="second"] [data-testid="card-key-unreadable-retry"]',
        );
        expect(retry).not.toBeNull();
        expect(
          document.querySelector(
            '[data-connection-id="first"] [data-testid="card-key-unreadable"]',
          ),
        ).toBeNull();
        state.refreshConnections.mockClear();
        retry?.click();
        await render();
        expect(state.refreshConnections).toHaveBeenCalledTimes(1);
        await openDrawer('second');
        Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
          .find((tab) => tab.textContent?.trim() === 'Credentials')
          ?.click();
        await render();
        element
          .querySelector<HTMLButtonElement>(
            '[data-testid="credentials-key-unreadable-retry"]',
          )
          ?.click();
        await render();
        expect(state.refreshConnections).toHaveBeenCalledTimes(2);
      });

      it.each([
        ['openai-codex', null, 'ChatGPT sign-in', 'card-sign-in-method'],
        ['codex-api', null, null, 'card-subtitle'],
        ['other', 'OAuth', null, 'card-subtitle'],
      ] as const)(
        'labels the %s card by id even with the same OAuth metadata',
        async (id, badge, subtitle, provenanceId) => {
          const provider: ProvidersConnection = {
            ...connection(id),
            authMode: 'oauth',
            hasKey: false,
          };
          state.connections.set(
            ready([connection('first'), connection('second'), provider]),
          );
          await render();
          const card = element.querySelector(`[data-connection-id="${id}"]`);
          if (id !== 'other') {
            expect(
              card
                ?.querySelector('[data-testid="provider-card-details-trigger"]')
                ?.getAttribute('aria-label'),
            ).toContain(CONNECTION_DISPLAY_NAMES[id]);
          }
          expect(
            card
              ?.querySelector('[data-testid="auth-modality"]')
              ?.textContent?.trim() ?? null,
          ).toBe(badge);
          expect(
            card
              ?.querySelector(`[data-testid="${provenanceId}"]`)
              ?.textContent?.trim() ?? null,
          ).toBe(subtitle);
        },
      );

      it('counts the enabled Codex CLI under OpenAI Codex, and waits for the CLI read before counting', async () => {
        state.connections.set(
          ready([
            connection('first'),
            connection('second'),
            { ...connection('openai-codex'), codexHome: chatHome },
          ]),
        );
        state.memory.set(ready({ curatorProvider: 'openai-codex' }));
        state.orchestration.set({ status: 'loading', data: null, error: null });
        state.route.set(ready(route));
        await render();
        const codexCount = () =>
          element
            .querySelector(
              '[data-connection-id="openai-codex"] [data-testid="used-by-count"]',
            )
            ?.textContent?.trim();
        expect(codexCount()).toBeUndefined();
        state.orchestration.set(
          ready({
            detectedClis: [{ cli: 'codex', installed: true }],
            disabledClis: ['copilot'],
          }),
        );
        await render();
        expect(codexCount()).toBe('Used by 2');
        await openDrawer('openai-codex');
        expect(
          document.querySelector('[data-used-by="codex-cli"]')?.textContent,
        ).toContain('Codex CLI');
        state.connections.set(
          ready([
            connection('first'),
            connection('second'),
            {
              ...connection('openai-codex'),
              codexHome: { ...chatHome, homeAccount: 'unknown' as const },
            },
          ]),
        );
        await render();
        expect(codexCount()).toBeUndefined();
        expect(
          document.querySelector(
            '[data-testid="connection-used-by-error"] button',
          ),
        ).toBeTruthy();
        state.orchestration.set(
          ready({
            detectedClis: [{ cli: 'codex', installed: true }],
            disabledClis: ['codex'],
          }),
        );
        await render();
        expect(codexCount()).toBe('Used by 1');
        expect(document.querySelector('[data-used-by="codex-cli"]')).toBeNull();
      });

      it('attributes Enhancement to its selected provider from the enhancement slice', async () => {
        state.enhancement.set(
          ready({ provider: 'second', model: '', timeoutMs: 120000 }),
        );
        state.route.set(ready(route));
        await render();
        await openDrawer('second');
        expect(
          document.querySelector('[data-used-by="enhancement"]')?.textContent,
        ).toContain('Enhancement');
      });
    });

    it('Check connection is disabled while a save is in flight', async () => {
      state.route.set(ready(route));
      await render();
      await openDrawer('second');
      state.commit.set({ ...idle, status: 'saving' });
      await render();
      expect(isDisabledControl(checkButton())).toBe(true);
    });

    describe('Credentials writes (Batch 21)', () => {
      const byId = (id: string) =>
        document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      async function credentialsTab(id: string) {
        state.route.set(ready(route));
        await render();
        await openDrawer(id);
        Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
          .find((tab) => tab.textContent?.trim() === 'Credentials')
          ?.click();
        await render();
      }
      async function verifiedReplace(key: string) {
        byId('credentials-replace')?.click();
        await render();
        const input = byId('credentials-new-key') as HTMLInputElement;
        input.value = key;
        input.dispatchEvent(new Event('input'));
        await render();
        state.verifyDraft.mockImplementationOnce(
          async (params: { probeId: string }) => {
            state.verification.set(
              ready({
                probeId: params.probeId,
                outcome: 'verified',
                reason: null,
                detail: null,
                latencyMs: 40,
                modelUsed: null,
                checkedAt: '2026-09-30T10:00:00Z',
              }),
            );
          },
        );
        byId('credentials-verify')?.click();
        await render();
        await render();
      }

      it('opening the drawer reads the stored endpoint and tiers the Replace draft keeps', async () => {
        await credentialsTab('second');
        expect(state.refreshConnectionSetup).toHaveBeenCalledWith('second');
      });

      it('Replace saves through connectProvider, connect-only, with the verified probe and the stored tiers', async () => {
        state.connectionSetup.set(
          ready({
            providerId: 'second',
            baseUrl: null,
            tiers: { sonnet: 'one', opus: 'two', haiku: 'three' },
          }),
        );
        await credentialsTab('second');
        await verifiedReplace('sk-second');
        state.connectProvider.mockImplementationOnce(async () => {
          state.commit.set({
            ...idle,
            status: 'saved',
            saved: ['Connection credential'],
          });
          return true;
        });
        byId('credentials-save')?.click();
        await render();
        await render();
        const [draft] = state.connectProvider.mock.calls[0] as unknown as [
          Record<string, unknown>,
        ];
        expect(draft).toMatchObject({
          providerId: 'second',
          activation: 'connect-only',
          saveTo: 'global',
          editedTiers: [],
          credential: { kind: 'apiKey', value: 'sk-second' },
          tiers: { everyday: 'one', complex: 'two', fast: 'three' },
        });
        expect((draft['verified'] as { probeId: string }).probeId).toMatch(
          /^drawer-probe-/,
        );
        expect(toastMessage()).toBe('Key replaced.');
      });

      it('never reports Saved after a failed write, nor for an earlier save (D15)', async () => {
        state.commit.set({
          ...idle,
          status: 'saved',
          saved: ['Something earlier'],
        });
        await credentialsTab('second');
        expect(toastMessage()).toBeNull();
        byId('credentials-delete')?.click();
        await render();
        state.deleteStoredKey.mockImplementationOnce(async () => {
          state.commit.set({
            ...idle,
            status: 'failed',
            unsaved: ['Stored key'],
            message: 'Stored key was not saved.',
          });
          return true;
        });
        byId('credentials-delete-confirm-button')?.click();
        await render();
        await render();
        expect(state.deleteStoredKey).toHaveBeenCalledWith('second', {
          scopeKey: 'workspace',
          activePath: '/workspace',
        });
        expect(toastMessage()).toBe('Not saved. Stored key was not saved.');
      });

      it('a write refused because another save runs says so instead of Saved', async () => {
        await credentialsTab('second');
        byId('credentials-delete')?.click();
        await render();
        state.deleteStoredKey.mockImplementationOnce(async () => false);
        byId('credentials-delete-confirm-button')?.click();
        await render();
        await render();
        expect(toastMessage()).toContain('Another save is in progress');
      });

      // Batch 21 review, finding 3.
      it('a rejected write is reported, never left at Saving…', async () => {
        await credentialsTab('second');
        byId('credentials-delete')?.click();
        await render();
        state.deleteStoredKey.mockImplementationOnce(async () => {
          throw new Error('host broke');
        });
        byId('credentials-delete-confirm-button')?.click();
        await render();
        await render();
        expect(toastMessage()).toContain(
          'The save could not be completed. Retry.',
        );
        expect(
          isDisabledControl(byId('credentials-delete') as HTMLButtonElement),
        ).toBe(false);
      });

      // Batch 21 review, finding 4 (interleavings).
      it('a write still running when the drawer closes never shows its outcome in the reopened drawer', async () => {
        await credentialsTab('second');
        byId('credentials-delete')?.click();
        await render();
        let finish: (value: boolean) => void = () => undefined;
        state.deleteStoredKey.mockImplementationOnce(
          () =>
            new Promise<boolean>((resolve) => {
              finish = resolve;
            }),
        );
        byId('credentials-delete-confirm-button')?.click();
        await render();
        expect(byId('credentials-commit')).toBeNull();
        byId('connection-drawer-close')?.click();
        await render();
        await credentialsTab('second');
        state.commit.set({ ...idle, status: 'saved', saved: ['Stored key'] });
        finish(true);
        await render();
        await render();
        expect(toastMessage()).toBeNull();
      });

      it("while a page save runs, the drawer's write controls are disabled", async () => {
        await credentialsTab('second');
        state.commit.set({ ...idle, status: 'saving' });
        await render();
        expect(
          isDisabledControl(byId('credentials-delete') as HTMLButtonElement),
        ).toBe(true);
        expect(
          isDisabledControl(byId('credentials-replace') as HTMLButtonElement),
        ).toBe(true);
      });

      // Batch 21 review, finding 2.
      it('"drives the main agent" holds for a driver whose route is not ready and while a save runs', async () => {
        state.route.set(
          ready({ ...route, ready: false, driverProviderId: 'second' }),
        );
        await render();
        await openDrawer('second');
        Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]'))
          .find((tab) => tab.textContent?.trim() === 'Credentials')
          ?.click();
        await render();
        byId('credentials-delete')?.click();
        await render();
        expect(byId('credentials-active-driver-warning')).not.toBeNull();
        state.route.set({ status: 'loading', data: null, error: null });
        state.commit.set({ ...idle, status: 'saving' });
        await render();
        expect(byId('credentials-active-driver-warning')).not.toBeNull();
      });

      // Batch 21 review, finding 5.
      it('a failed setup read reaches the tab, whose Replace then cannot save', async () => {
        await credentialsTab('second');
        state.connectionSetup.set({
          status: 'error',
          data: null,
          error: 'Could not load this section. Retry.',
        });
        await verifiedReplace('sk-second');
        expect(byId('credentials-setup-missing')?.textContent).toContain(
          'Could not read the saved models',
        );
        expect(
          isDisabledControl(byId('credentials-save') as HTMLButtonElement),
        ).toBe(true);
      });

      it('the drawer stacks above the page save toast, so the toast never covers its footer Close', async () => {
        await credentialsTab('second');
        expect(
          document.querySelector('ptah-connection-detail-drawer')?.parentElement
            ?.className,
        ).toContain('z-[60]');
      });

      // Batch 21 review, finding 1.
      it('a sign-in the drawer started shows its progress and failure in the drawer', async () => {
        const codex: ProvidersConnection = {
          ...connection('openai-codex'),
          name: 'Codex (subscription)',
          authMode: 'oauth',
          hasKey: false,
        };
        state.connections.set(
          ready([connection('first'), connection('second'), codex]),
        );
        await credentialsTab('openai-codex');
        byId('credentials-open-login')?.click();
        await render();
        expect(state.performExternalAuth).toHaveBeenCalledWith(
          'openai-codex',
          'sign-in',
        );
        state.externalAuth.set({
          status: 'loading',
          data: {
            providerId: 'openai-codex',
            signInState: 'in-flight',
            accountLabel: null,
            cliInstalled: null,
            message: null,
          },
          error: null,
        });
        await render();
        expect(
          isDisabledControl(
            byId('credentials-open-login') as HTMLButtonElement,
          ),
        ).toBe(true);
        expect(byId('credentials-external-busy')).not.toBeNull();
        state.externalAuth.set({
          status: 'error',
          data: {
            providerId: 'openai-codex',
            signInState: 'idle',
            accountLabel: null,
            cliInstalled: null,
            message: 'Sign-in detected.',
          },
          error: 'Could not load this section. Retry.',
        });
        await render();
        expect(byId('credentials-external-error')?.textContent).toContain(
          'Sign-in could not be checked. Retry.',
        );
        expect(byId('credentials-external-message')).toBeNull();
      });
    });
  });

  describe('scope badges (Batch 23, D16)', () => {
    const effortKey = 'provider.first.reasoningEffort';
    const entry = (key: string, overridden: boolean) => ({
      key,
      effectiveKey: key,
      scope: overridden ? 'workspace' : 'global',
      hasOverride: overridden,
      supportedTargets: ['global', 'app', 'workspace'],
      fallbackPreview: overridden ? { scope: 'global', value: 'medium' } : null,
      credentialSource: 'not-a-secret',
    });
    const badges = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="scope-badge"]'),
      );
    beforeEach(() => {
      state.route.set(ready(route));
      state.mainSources.set(
        ready({
          model: entry('provider.first.selectedModel', false),
          effort: entry(effortKey, true),
        }),
      );
      state.scopeEntry.mockImplementation(((key: string) =>
        entry(key, key === 'anthropicProviderId')) as never);
    });

    it('shows one badge per overridden field, naming it, and nothing for the inherited ones (RUX-6)', async () => {
      await render();
      expect(
        document.querySelector('[data-testid="setting-scope-row"]'),
      ).toBeNull();
      // Batch 52.6: the node head holds one badge per overridden layer; its dialog lists the field badges.
      const layers = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-testid="main-scope-layer"]',
        ),
      );
      expect(layers.map((layer) => layer.textContent?.trim())).toEqual([
        'Workspace override',
      ]);
      expect(layers[0].getAttribute('aria-label')).toBe(
        'Workspace override: Reasoning effort, Main agent provider',
      );
      expect(badges()).toHaveLength(0);
      layers[0].click();
      await render();
      expect(badges().map((badge) => badge.getAttribute('data-field'))).toEqual(
        ['Reasoning effort', 'Main agent provider'],
      );
      expect(badges()[0].textContent).toContain('Effort · Workspace');
      expect(badges()[1].textContent).toContain('Provider · Workspace');
      expect(element.textContent).not.toContain('Override for this workspace');
      expect(element.textContent).not.toContain('Main agent configuration');
    });

    it.each([
      ['a provider.* key', 0, effortKey],
      ['anthropicProviderId', 1, 'anthropicProviderId'],
    ])(
      'clearing %s is reviewed with "ends running chat sessions" before it runs, with no Undo (D6)',
      async (_name, index, key) => {
        await render();
        element
          .querySelector<HTMLButtonElement>('[data-testid="main-scope-layer"]')
          ?.click();
        await render();
        badges()[index].click();
        await render();
        element
          .querySelector<HTMLButtonElement>(
            '[data-testid="scope-clear-override"]',
          )
          ?.click();
        await render();
        expect(state.clearScopeOverride).not.toHaveBeenCalled();
        expect(
          document.querySelector('[data-testid="clear-ends-sessions"]')
            ?.textContent,
        ).toContain('ends running chat sessions');
        expect(element.textContent).not.toContain('Undo');
        button('Confirm clear override').click();
        await render();
        expect(state.clearScopeOverride).toHaveBeenCalledWith(key, 'nearest', {
          scopeKey: 'workspace',
          activePath: '/workspace',
        });
      },
    );
  });

  describe('Main Agent popover (Batch 26)', () => {
    const popover = () =>
      document.querySelector<HTMLElement>('[data-testid="main-agent-popover"]');
    async function reassign() {
      const trigger = document.querySelector<HTMLButtonElement>(
        '[data-testid="routing-node-main-agent"] [data-testid="routing-node-action"]',
      );
      trigger?.click();
      await render();
      return trigger;
    }

    it("the old main-agent block is gone; the Main Agent node's Reassign opens a CDK popover from that node", async () => {
      state.route.set(ready(route));
      await render();
      for (const gone of [
        'Edit model',
        'Change main provider',
        'Save reasoning effort',
        'Save provider to…',
      ]) {
        expect(
          Array.from(document.querySelectorAll('button')).some(
            (node) => node.textContent?.trim() === gone,
          ),
        ).toBe(false);
      }
      expect(document.querySelector('#providers-main-heading')).toBeNull();
      expect(popover()).toBeNull();
      const trigger = await reassign();
      expect(
        trigger?.closest('[data-testid="routing-node-main-agent"]'),
      ).not.toBeNull();
      expect(popover()?.closest('.cdk-overlay-pane')).not.toBeNull();
    });

    it('the cards carry no "Use for main agent" (prototype, Gate V 28); Reassign → provider select reaches the D6 confirm (uncheckable note kept)', async () => {
      state.route.set(
        ready({
          ...route,
          providers: [
            route.providers[0],
            { id: 'second', type: 'local-native', status: 'skipped' },
          ],
        }),
      );
      // Loaded sources give the popover its "Save to" target (M1: no target, no write).
      state.mainSources.set(
        ready({
          model: { key: 'provider.first.selectedModel', scope: 'global' },
          effort: { key: 'provider.first.reasoningEffort', scope: 'global' },
        }) as never,
      );
      await render();
      for (const card of Array.from(
        document.querySelectorAll('ptah-provider-connection-card'),
      )) {
        expect(card.textContent).not.toContain('Use for main agent');
      }
      await reassign();
      const select: PtahRichSelectComponent<string> =
        fixture.debugElement.query(
          By.css('ptah-select[data-testid="main-agent-provider"]'),
        )?.componentInstance;
      if (!select) throw new Error('Missing provider select');
      select.value.set('second');
      await render();
      const confirm = document.querySelector(
        '[data-testid="main-agent-provider-confirm"]',
      );
      expect(confirm?.textContent).toContain(
        'New main-agent requests use second. Changing the provider ends running chat sessions in this workspace.',
      );
      expect(
        document.querySelector('[data-testid="activation-unchecked-note"]')
          ?.textContent,
      ).toContain('cannot check this connection');
      Array.from(confirm?.querySelectorAll('button') ?? [])
        .find((node) => node.textContent?.trim() === 'Use for main agent')
        ?.click();
      await render();
      // Batch 4 (TASK_PROVIDER_SCOPE): the confirm joins the draft; the popover's Save writes it.
      expect(state.activateConnection).not.toHaveBeenCalled();
      element
        .querySelector<HTMLButtonElement>('[data-testid="main-agent-save"]')
        ?.click();
      await render();
      expect(state.activateConnection).toHaveBeenCalledWith(
        'second',
        'workspace',
        { scopeKey: 'workspace', activePath: '/workspace' },
      );
    });

    it.each(['main-agent', 'main-model', 'main-effort'] as const)(
      'the %s deep link opens the popover focused on that control',
      async (target) => {
        state.route.set(ready(route));
        fixture.componentRef.setInput('focusTarget', target);
        await render();
        // The popover positions itself (Floating UI, async), takes focus, then hands it to the requested control.
        await new Promise((resolve) => setTimeout(resolve));
        await render();
        expect(popover()).not.toBeNull();
        const control = popover()?.querySelector(`[data-focus="${target}"]`);
        expect(control).not.toBeNull();
        expect(document.activeElement).toBe(
          control?.querySelector('[role="combobox"]') ?? control,
        );
      },
    );
  });

  it("the popover's model search lists the driver's catalogue through the loader the Settings shell provides", async () => {
    state.route.set(ready(route));
    // A loaded Save-to target enables the model control (M1).
    state.mainSources.set(
      ready({
        model: { key: 'provider.first.selectedModel', scope: 'global' },
        effort: { key: 'provider.first.reasoningEffort', scope: 'global' },
      }) as never,
    );
    await render();
    element
      .querySelector<HTMLButtonElement>(
        '[data-testid="routing-node-main-agent"] [data-testid="routing-node-action"]',
      )
      ?.click();
    await render();
    await render();
    expect(listModels).toHaveBeenCalledWith('provider:listModels', {
      providerId: 'first',
    });
    // Batch 28b: the compact searchable control; opening it lists the options.
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="main-agent-model"] input',
    );
    input?.click();
    await render();
    const options = Array.from(
      document.querySelectorAll('[role="option"]'),
    ).map((option) => option.textContent?.trim());
    expect(options).toContain('Catalogue model [Tool: No]');
  });

  it('does not render an active provider while the route is unloaded or loading', async () => {
    await render();
    expect(activeBadges()).toHaveLength(0);
    expect(element.textContent).not.toContain('Next request uses:');
    state.route.set({ status: 'loading', data: route, error: null });
    await render();
    expect(activeBadges()).toHaveLength(0);
    expect(element.textContent).not.toContain('Next request uses:');
    expect(state.open).toHaveBeenCalledTimes(1);
  });
  it('renders at most one active badge when several connections are healthy', async () => {
    state.route.set(ready(route));
    state.connections.set(
      ready([connection('first'), connection('first'), connection('second')]),
    );
    await render();
    expect(activeBadges()).toHaveLength(1);
    expect(
      document.querySelectorAll('ptah-provider-connection-card'),
    ).toHaveLength(2);
    state.commit.set({ ...idle, status: 'saving' });
    await render();
    expect(activeBadges()).toHaveLength(0);
  });
  it('distinguishes a loaded empty route from an unloaded route (Main Agent node)', async () => {
    await render();
    expect(
      document.querySelector(
        '[data-testid="routing-node-main-agent"] [data-testid="routing-node-skeleton"]',
      ),
    ).not.toBeNull();
    state.route.set(
      ready({
        ...route,
        driverProviderId: null,
        route: 'unresolved',
        ready: false,
      }),
    );
    state.activeProviderId.set(null);
    state.connections.set(ready([]));
    await render();
    expect(element.textContent).toContain(
      'Choose a provider to start the main agent.',
    );
    expect(element.textContent).toContain('No connections configured.');
    expect(element.textContent).toContain('Connect a provider to get started.');
    expect(
      document.querySelector('ptah-state-panel[state="empty"]'),
    ).not.toBeNull();
  });
  it('renders each resolvedModel arm of the route (Main Agent node)', async () => {
    const model = () =>
      element
        .querySelector('[data-testid="routing-main-model"]')
        ?.textContent?.trim();
    state.route.set(ready(route));
    await render();
    expect(model()).toBe('model-a');
    state.route.set(
      ready({ ...route, resolvedModel: { kind: 'tier', tier: 'haiku' } }),
    );
    await render();
    expect(model()).toBe('haiku tier');
    // The unresolved arm on a resolved route: the SDK's own `default` model, not an error.
    state.route.set(ready({ ...route, resolvedModel: { kind: 'unresolved' } }));
    await render();
    expect(model()).toBe('Default (chosen by Claude)');
  });
  it('offers the native Copilot card and explains how to migrate a retired selection', async () => {
    state.route.set(
      ready({ ...route, driverProviderId: 'github-copilot', ready: false }),
    );
    state.connections.set(
      ready([
        {
          ...connection('copilot-cli'),
          name: 'GitHub Copilot',
          authMode: 'cli',
          configured: false,
          hasKey: false,
        },
      ]),
    );
    await render();
    expect(
      document.querySelector('[data-testid="copilot-migration-notice"]')
        ?.textContent,
    ).toContain('Select GitHub Copilot again');
    expect(
      document.querySelector(
        'ptah-provider-connection-card[data-connection-id="copilot-cli"]',
      ),
    ).not.toBeNull();
    await openWizard();
    expect(wizard().offeredProviderSessionIds()).toEqual(['copilot-cli']);
  });

  it('renders no duplicate sign-in row between connection cards', async () => {
    state.route.set(
      ready({
        ...route,
        providers: [
          ...route.providers,
          { id: 'openai-codex', type: 'oauth', status: 'unauthenticated' },
        ],
      }),
    );
    state.connections.set(
      ready([
        connection('first'),
        {
          ...connection('openai-codex'),
          name: 'Codex (subscription)',
          authMode: 'oauth',
          hasKey: false,
        },
      ]),
    );
    await render();
    const labels = Array.from(document.querySelectorAll('button')).map((node) =>
      node.textContent?.trim(),
    );
    expect(labels).not.toContain('Sign in to Codex (subscription)');
    expect(labels).not.toContain('Check Codex (subscription) sign-in');
    // The card's own action remains.
    expect(
      document.querySelectorAll('[data-testid="btn-sign-in"]'),
    ).toHaveLength(1);
  });
  it('tells the wizard whether the selected provider already has a stored key', async () => {
    state.connections.set(
      ready([connection('first'), { ...connection('second'), hasKey: false }]),
    );
    await render();
    await openWizard();
    wizard().providerChanged.emit('first');
    await render();
    expect(wizard().existingCredentialPresent()).toBe(true);
    wizard().providerChanged.emit('second');
    await render();
    expect(wizard().existingCredentialPresent()).toBe(false);
  });
  it('m-2 (Batch 55b): a wizard chunk that fails to load shows a fixed alert whose Close ends the session and the deep link', async () => {
    const consumed: string[] = [];
    fixture.componentInstance.requestedProviderConsumed.subscribe((id) =>
      consumed.push(id),
    );
    fixture.componentRef.setInput('requestedProviderId', 'second');
    await render();
    const blocks = await fixture.getDeferBlocks();
    // The wizard's block is the page's last @defer, and the only one with an @error.
    await blocks[blocks.length - 1].render(DeferBlockState.Error);
    fixture.detectChanges();
    const alert = document.querySelector(
      '[data-testid="provider-wizard-load-error"]',
    );
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toContain(
      'The setup wizard could not be loaded. Close this message and try again.',
    );
    (
      document.querySelector(
        '[data-testid="provider-wizard-load-error-close"]',
      ) as HTMLButtonElement
    ).click();
    await render();
    expect(
      document.querySelector('[data-testid="provider-wizard-load-error"]'),
    ).toBeNull();
    expect(consumed).toEqual(['second']);
  });

  it('opens the setup wizard for a deep-linked provider once', async () => {
    const consumed: string[] = [];
    fixture.componentInstance.requestedProviderConsumed.subscribe((id) =>
      consumed.push(id),
    );
    fixture.componentRef.setInput('requestedProviderId', 'second');
    await render();
    expect(wizard().deepLinkProviderId()).toBe('second');
    // Not consumed until the wizard accepts the provider (the stub does not select on its own).
    expect(consumed).toEqual([]);
    wizard().providerChanged.emit('second');
    await render();
    // PR 581: the page reports the request as consumed so the parent can clear it.
    expect(consumed).toEqual(['second']);
    wizard().closed.emit();
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
    // Not reopened by an unrelated render.
    state.refresh();
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
  });
  it('keeps successful sections usable when another read fails and retries only that read', async () => {
    state.route.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    await render();
    expect(
      document.querySelectorAll('ptah-provider-connection-card'),
    ).toHaveLength(2);
    expect(isDisabledControl(button('Connect provider'))).toBe(false);
    // Batch 28: the route's failure and Retry live in the Main Agent node (its region), not in a page list.
    element
      .querySelector<HTMLButtonElement>(
        '[data-testid="routing-node-main-agent"] [data-testid="routing-node-retry"]',
      )
      ?.click();
    await render();
    expect(state.refreshRoute).toHaveBeenCalledTimes(1);
    expect(state.refreshConnections).not.toHaveBeenCalled();
  });
  describe('page composition (Batch 28, prototype order)', () => {
    it('has no page title, no "Refresh settings" and no Reload (#21); the Main agent section comes before Connections', async () => {
      state.route.set(ready(route));
      await render();
      expect(document.querySelector('h1')).toBeNull();
      const labels = Array.from(document.querySelectorAll('button')).map(
        (node) => node.textContent?.trim() ?? '',
      );
      expect(labels).not.toContain('Refresh settings');
      expect(labels.some((label) => /reload/i.test(label))).toBe(false);
      const main = document.querySelector('[data-testid="main-agent-section"]');
      const heading = document.querySelector('#providers-connections-heading');
      expect(heading?.textContent?.trim()).toBe('Connections');
      expect(
        main &&
          heading &&
          main.compareDocumentPosition(heading) &
            Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(document.querySelector('[data-read-loading]')).toBeNull();
    });
    it('the header counts configured and catalog providers, and "Connect provider" starts setup', async () => {
      state.connections.set(
        ready([
          connection('first'),
          connection('second'),
          {
            ...connection('openrouter'),
            name: 'OpenRouter',
            configured: false,
            hasKey: false,
          },
        ]),
      );
      await render();
      expect(
        element
          .querySelector('[data-testid="connections-count"]')
          ?.textContent?.replace(/\s+/g, ' ')
          .trim(),
      ).toBe('2 configured');
      const connect = document.querySelector<HTMLButtonElement>(
        '[data-testid="connect-provider"]',
      );
      expect(connect?.className).toContain('btn-primary');
      expect(connect?.textContent?.trim()).toBe('Connect provider');
      connect?.click();
      await render();
      expect(wizard().deepLinkProviderId()).toBe('');
    });
    it('the filter narrows the cards by name, says when nothing matches, and Clear filter restores them', async () => {
      state.connections.set(
        ready([
          connection('first'),
          { ...connection('second'), name: 'OpenRouter' },
        ]),
      );
      await render();
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="connections-filter"]',
      );
      if (!input) throw new Error('Missing filter');
      expect(input.getAttribute('aria-label')).toBe('Filter connections');
      const filterField = input.closest('ptah-field');
      expect(filterField).not.toBeNull();
      const filterLabel = filterField?.querySelector('label');
      expect(filterLabel).not.toBeNull();
      expect(filterLabel?.htmlFor).toBe(input.id);
      input.value = 'openr';
      input.dispatchEvent(new Event('input'));
      await render();
      expect(
        document.querySelectorAll('ptah-provider-connection-card'),
      ).toHaveLength(1);
      input.value = 'zzz';
      input.dispatchEvent(new Event('input'));
      await render();
      expect(
        document.querySelectorAll('ptah-provider-connection-card'),
      ).toHaveLength(0);
      expect(
        document.querySelector('[data-testid="connections-filter-empty"]')
          ?.textContent,
      ).toContain('No connections match “zzz”.');
      button('Clear filter').click();
      await render();
      expect(
        document.querySelectorAll('ptah-provider-connection-card'),
      ).toHaveLength(2);
    });
    it('the list uses a wide card grid and the catalog badge opens an accessible provider list', async () => {
      await render();
      const grid = document.querySelector('[data-testid="connections-grid"]');
      expect(grid?.getAttribute('data-ptah-pattern')).toBe('card-grid');
      expect(grid?.getAttribute('data-variant')).toBe('wide');
      expect(grid?.className).toContain(
        'grid-cols-[repeat(auto-fill,minmax(min(var(--ptah-card-grid-min-wide),100%),1fr))]',
      );
      expect(grid?.className).toContain('items-start');
      const hint = document.querySelector('[data-testid="catalog-hint"]');
      expect(hint?.tagName).toBe('BUTTON');
      expect(hint?.getAttribute('aria-expanded')).toBe('false');
      expect(hint?.getAttribute('aria-haspopup')).toBe('dialog');
      expect(
        document.querySelector('[data-testid="catalog-hint-text"]'),
      ).toBeNull();
      (hint as HTMLButtonElement).click();
      await render();
      expect(hint?.getAttribute('aria-expanded')).toBe('true');
      expect(
        document.querySelector('[data-testid="catalog-hint-text"]')?.tagName,
      ).toBe('UL');
      // The capped popover panel is the one vertical scroll owner (decision 32).
      expect(
        document.querySelector('[data-testid="catalog-hint-text"]')?.className,
      ).not.toMatch(/max-h-|overflow-y-auto/);
      hint?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await render();
      expect(hint?.getAttribute('aria-expanded')).toBe('false');
      // The header button carries the more-providers focus hook.
      expect(
        element
          .querySelector('[data-focus="more-providers"]')
          ?.getAttribute('data-testid'),
      ).toBe('connect-provider');
      expect(
        document.querySelector('[data-testid="connect-another-provider"]'),
      ).toBeNull();
    });
    it('a failed read shows "Retry {label}" in its own region and retries only that read', async () => {
      state.scopes.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
      state.connections.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
      await render();
      const region = document.querySelector(
        '[data-testid="main-agent-region"]',
      );
      expect(
        region?.querySelector('[data-read-error="scopes"]')?.textContent,
      ).toContain('Setting sources could not be loaded.');
      const connections = document.querySelector(
        'section[aria-labelledby="providers-connections-heading"]',
      );
      const connectionsAlert = connections?.querySelector(
        'ptah-alert[data-read-error="connections"]',
      );
      expect(connectionsAlert?.textContent?.replace(/\s+/g, ' ')).toContain(
        'Providers could not be loaded. Your saved settings have not changed.',
      );
      expect(connectionsAlert?.querySelectorAll('[role="alert"]')).toHaveLength(
        1,
      );
      button('Retry setting sources').click();
      await render();
      expect(state.refreshScopes).toHaveBeenCalledTimes(1);
      expect(state.refreshConnections).not.toHaveBeenCalled();
      button('Retry providers').click();
      await render();
      expect(state.refreshConnections).toHaveBeenCalledTimes(1);
    });
  });
  it('never renders raw stored authentication diagnostics', async () => {
    state.route.set(
      ready({
        ...route,
        ...{ storedAuthMethodDiagnostic: 'secret-diagnostic-value' },
      }),
    );
    await render();
    expect(element.textContent).not.toContain('secret-diagnostic-value');
  });
  it('focuses the requested section after rendering', async () => {
    fixture.componentRef.setInput('focusTarget', 'connections');
    await render();
    expect(document.activeElement).toBe(
      document.querySelector('#providers-connections-heading'),
    );
  });
  it('groups the Main agent and Connections without a panel, split by a hairline', async () => {
    await render();
    const card = document.querySelector(
      '[data-testid="providers-main-connections-card"]',
    );
    expect(card?.tagName.toLowerCase()).toBe('div');
    expect(document.querySelectorAll('ptah-surface-section')).toHaveLength(0);
    const main = card?.querySelector('[data-testid="main-agent-section"]');
    const connections = card?.querySelector(
      '[data-testid="providers-connections-card"]',
    );
    expect(main?.closest('[data-testid="main-agent-region"]')).not.toBeNull();
    expect(connections?.getAttribute('aria-labelledby')).toBe(
      'providers-connections-heading',
    );
    expect(connections?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(['border-t', 'border-base-content/10', 'pt-6']),
    );
    expect(
      main &&
        connections &&
        main.compareDocumentPosition(connections) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
  it('does not mount the background roles, the CLI agents or their read states (AgentsRoutingSettingsComponent, beside it)', async () => {
    state.cliModels.set({
      status: 'error',
      data: {},
      error: 'Could not load this section. Retry.',
    });
    await render();
    expect(
      document.querySelector('ptah-provider-consumer-assignments'),
    ).toBeNull();
    expect(document.querySelector('ptah-cli-orchestration-matrix')).toBeNull();
    expect(
      document.querySelector('[data-focus="background-models"]'),
    ).toBeNull();
    expect(document.querySelector('[data-read-error="cli-models"]')).toBeNull();
  });
  it('the more-providers route opens a blank wizard and returns focus to Connect provider', async () => {
    const consumed = jest.fn(() =>
      fixture.componentRef.setInput('focusTarget', null),
    );
    fixture.componentInstance.focusTargetConsumed.subscribe(consumed);
    fixture.componentRef.setInput('focusTarget', 'more-providers');
    await render();
    expect(consumed).toHaveBeenCalledTimes(1);
    expect(wizard().deepLinkProviderId()).toBe('');
    wizard().closed.emit();
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
    expect(document.activeElement).toBe(button('Connect provider'));

    fixture.componentRef.setInput('focusTarget', 'more-providers');
    await render();
    expect(wizard().deepLinkProviderId()).toBe('');
    expect(consumed).toHaveBeenCalledTimes(2);
  });

  describe('API key usage rows (G9d)', () => {
    type Row = ReturnType<
      ProvidersSettingsStateService['planAccounts']
    >[number];
    const period = (
      patch: Partial<Record<string, number>> = {},
    ): Record<string, number> => ({
      startAt: 0,
      endAt: 1,
      knownCostMicroUsd: 1_500_000,
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      pricedEvents: 2,
      unpricedEvents: 0,
      ...patch,
    });
    const row = (
      providerId: string,
      key: string,
      selected: boolean,
      spend: unknown,
      patch: Record<string, unknown> = {},
    ) =>
      ({
        providerId,
        selected,
        owner: {
          owner: { providerId, key },
          status: 'available',
          windows: [],
          apiKeyUsage: spend,
          ...patch,
        },
      }) as unknown as Row;
    const spend = (patch: Record<string, unknown> = {}) => ({
      kind: 'api-spend',
      availability: 'available',
      coverage: 'complete',
      periods: {
        today: period({ unpricedEvents: 1 }),
        '7d': period(),
        '30d': period(),
      },
      ...patch,
    });
    const rows = () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="api-usage-row"]'),
      );

    it('shows no section without an API-key account', async () => {
      state.planAccounts.set([row('anthropic', 'SENTINEL-a', true, spend())]);
      await render();
      expect(
        document.querySelector('[data-testid="providers-api-usage"]'),
      ).toBeNull();
    });

    it('shows only token spend for Codex API even when subscription windows are present', async () => {
      const windows = [{ label: 'ChatGPT quota', usedPercent: 98 }];
      state.planAccounts.set([
        row('openai-codex', 'subscription', true, undefined, { windows }),
        row('codex-api', 'api', true, spend(), { windows }),
      ]);
      await render();
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Token spend only.');
      expect(rows()[0].textContent).toContain('1,200 tokens');
      expect(rows()[0].textContent).not.toMatch(/ChatGPT|quota|98%/);
    });

    it('lists one row per account, keeps the stale sibling, and never shows an owner key', async () => {
      state.connections.set(
        ready([{ ...connection('gemini-api'), name: 'Antigravity (API)' }]),
      );
      state.planAccounts.set([
        row('gemini-api', 'SENTINEL-key-one', true, spend()),
        row('gemini-api', 'SENTINEL-key-two', false, spend(), {
          status: 'stale',
        }),
        row('codex-api', 'SENTINEL-key-three', false, undefined),
      ]);
      await render();
      expect(rows().map((node) => node.dataset['providerId'])).toEqual([
        'gemini-api',
        'gemini-api',
        'codex-api',
      ]);
      expect(rows()[0].textContent).toContain('Antigravity (API) · 1 of 2');
      expect(rows()[0].textContent).toContain('In use');
      expect(rows()[0].textContent).toContain('≥ $1.50');
      expect(rows()[0].textContent).toContain('1,200 tokens');
      expect(rows()[1].textContent).toContain('Not active');
      expect(rows()[2].textContent).toContain('Usage data unavailable');
      expect(rows()[2].textContent).toContain(
        'Token spend only. No plan limits.',
      );
      // No Codex API connection is listed, so its row offers no link.
      expect(
        rows()[2].querySelector('[data-testid="api-usage-open"]'),
      ).toBeNull();
      expect(document.body.innerHTML).not.toContain('SENTINEL-key');
      rows()[2]
        .querySelector<HTMLButtonElement>('[data-testid="api-usage-retry"]')
        ?.click();
      expect(state.refresh).toHaveBeenCalled();
      rows()[1]
        .querySelector<HTMLButtonElement>('[data-testid="api-usage-open"]')
        ?.click();
      await render();
      expect(
        (
          fixture.componentInstance as unknown as {
            drawerConnection(): ProvidersConnection | null;
          }
        ).drawerConnection()?.id,
      ).toBe('gemini-api');
    });

    it('says that nothing is recorded instead of a zero cost', async () => {
      const none = period({ pricedEvents: 0, knownCostMicroUsd: 0 });
      state.planAccounts.set([
        row(
          'gemini-api',
          'SENTINEL-key-one',
          true,
          spend({ periods: { today: none, '7d': none, '30d': none } }),
        ),
      ]);
      await render();
      expect(rows()[0].textContent).toContain('No spend recorded yet.');
      expect(rows()[0].textContent).not.toContain('$');
    });

    it('shows period rows for cumulative events with empty periods', async () => {
      const none = period({ pricedEvents: 0, knownCostMicroUsd: 0 });
      state.planAccounts.set([
        row(
          'gemini-api',
          'SENTINEL-key-one',
          true,
          spend({
            periods: { today: none, '7d': none, '30d': none },
            cumulative: period(),
          }),
        ),
      ]);
      await render();
      expect(rows()[0].textContent).toContain('0 requests');
      expect(rows()[0].textContent).not.toContain('No spend recorded');
    });

    const section = () =>
      document.querySelector<HTMLElement>(
        '[data-testid="providers-api-usage"]',
      );
    const geminiConnected = () =>
      state.connections.set(
        ready([{ ...connection('gemini-api'), name: 'Antigravity (API)' }]),
      );

    it('shows a failed first read with a retry, not a missing section', async () => {
      geminiConnected();
      state.planAccountsStatus.set('error');
      await render();
      expect(section()?.textContent).toContain('Usage data unavailable');
      expect(section()?.textContent).not.toContain('Showing the last reading');
      expect(section()?.textContent).not.toContain('No spend recorded');
      section()
        ?.querySelector<HTMLButtonElement>('[data-testid="api-usage-retry"]')
        ?.click();
      expect(state.refresh).toHaveBeenCalled();
    });

    it('keeps the old rows and reports a later failed read once', async () => {
      geminiConnected();
      state.planAccounts.set([
        row('gemini-api', 'SENTINEL-key-one', true, spend()),
        row('gemini-api', 'SENTINEL-key-two', false, undefined),
      ]);
      state.planAccountsStatus.set('ready');
      await render();
      const before = rows()[0].textContent;
      expect(before).toContain('$1.50');
      expect(section()?.textContent).not.toContain('Showing the last reading');

      state.planAccountsStatus.set('error');
      await render();
      expect(rows()).toHaveLength(2);
      expect(rows()[0].textContent).toBe(before);
      expect(section()?.textContent).toContain('Showing the last reading');
      expect(
        section()?.querySelectorAll('[data-testid="api-usage-retry"]'),
      ).toHaveLength(1);

      state.planAccounts.set([
        row(
          'gemini-api',
          'SENTINEL-key-one',
          true,
          spend({
            periods: {
              today: period({ knownCostMicroUsd: 2_500_000 }),
              '7d': period(),
              '30d': period(),
            },
          }),
        ),
      ]);
      state.planAccountsStatus.set('ready');
      await render();
      expect(rows()[0].textContent).toContain('$2.50');
      expect(section()?.textContent).not.toContain('Showing the last reading');
    });

    it('shows no pending or failed read for a setup-only API entry', async () => {
      state.connections.set(
        ready([
          {
            ...connection('gemini-api'),
            name: 'Antigravity (API)',
            configured: false,
            hasKey: false,
          },
        ]),
      );
      for (const status of ['error', 'loading'] as const) {
        state.planAccountsStatus.set(status);
        await render();
        expect(section()).toBeNull();
      }
    });

    it('says that the first read is pending', async () => {
      geminiConnected();
      state.planAccountsStatus.set('loading');
      await render();
      expect(section()?.textContent).toContain('Loading usage');
      expect(section()?.textContent).not.toContain('unavailable');
    });

    it('shows no failed read without an API connection', async () => {
      state.planAccountsStatus.set('error');
      await render();
      expect(section()).toBeNull();
    });
  });

  describe('connection pairs and the saved-key hint (G8f)', () => {
    const KEY_HINT = 'SENTINEL-hint';
    const geminiApi = (
      patch: Partial<ProvidersConnection> = {},
    ): ProvidersConnection => ({
      ...connection('gemini-api'),
      name: 'Antigravity (API)',
      runtimeInstalled: true,
      keyHint: KEY_HINT,
      ...patch,
    });
    const antigravity = (
      patch: Partial<ProvidersConnection> = {},
    ): ProvidersConnection => ({
      ...connection('antigravity-cli'),
      name: 'Antigravity (subscription)',
      authMode: 'cli',
      hasKey: false,
      ...patch,
    });
    const pair = (
      apiPatch: Partial<ProvidersConnection> = {},
    ): ProvidersConnection[] => [
      connection('first'),
      antigravity(),
      geminiApi(apiPatch),
    ];
    const setupOnly = { configured: false, hasKey: false };
    const claude = (id: string, patch: Partial<ProvidersConnection> = {}) => ({
      ...connection(id),
      ...patch,
    });
    const card = (id: string) =>
      document.querySelector<HTMLElement>(
        `ptah-provider-connection-card[data-connection-id="${id}"]`,
      );
    const cardIds = () =>
      Array.from(
        document.querySelectorAll('ptah-provider-connection-card'),
      ).map((node) => node.getAttribute('data-connection-id'));
    const cardComponent = (id: string) =>
      fixture.debugElement
        .query(
          By.css(`ptah-provider-connection-card[data-connection-id="${id}"]`),
        )
        .injector.get(ProviderConnectionCardComponent);
    const count = () =>
      element
        .querySelector('[data-testid="connections-count"]')
        ?.textContent?.trim();
    const apiHome = {
      ...chatHome,
      homeAccount: 'apiKey',
      ptahActivated: true,
    } as const;
    function codexPair(
      codexHome: CodexHomeSnapshot | undefined,
      hasKey = true,
      keyRevision = 0,
    ) {
      state.connections.set(
        ready([
          connection('first'),
          { ...connection('openai-codex'), hasKey: false, codexHome },
          {
            ...connection('codex-api'),
            hasKey,
            codexHome,
            keyRevision,
            keyHint: 'SENTINEL',
          },
        ]),
      );
    }
    const apiButton = (id: string) =>
      card('codex-api')?.querySelector<HTMLButtonElement>(
        `[data-testid="btn-${id}"]`,
      );
    const apiState = () =>
      card('codex-api')
        ?.querySelector('[data-state]')
        ?.getAttribute('data-state');
    const pageState = () =>
      fixture.componentInstance as unknown as {
        drawerConnection(): ProvidersConnection | null;
        drawerTab(): string;
      };

    function requiredElement<T extends HTMLElement = HTMLElement>(
      selector: string,
      root: ParentNode | null = element,
    ): T {
      const node = root?.querySelector<T>(selector);
      if (!node) throw new Error(`Missing element: ${selector}`);
      return node;
    }

    const grid = () => requiredElement('[data-testid="connections-grid"]');
    const groups = () =>
      Array.from(
        grid().querySelectorAll<HTMLElement>(
          '[data-testid="provider-vendor-group"]',
        ),
      );
    const groupName = (group: HTMLElement) =>
      group
        .querySelector('[data-testid="provider-vendor-group-name"]')
        ?.textContent?.trim();
    const trigger = (id: string) =>
      requiredElement<HTMLButtonElement>(
        '[data-testid="provider-card-details-trigger"]',
        card(id),
      );
    async function filterConnections(value: string) {
      const input = requiredElement<HTMLInputElement>(
        '[data-testid="connections-filter"]',
      );
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await render();
    }

    it('renders eight connections as five top-level items with short labels and vendor marks', async () => {
      const singles = [
        { ...connection('copilot-cli'), name: 'GitHub Copilot' },
        { ...connection('kimi-cli'), name: 'Kimi CLI' },
      ];
      const pairedIds = [
        'claude-cli',
        'anthropic',
        'antigravity-cli',
        'gemini-api',
        'openai-codex',
        'codex-api',
      ] as const;
      state.activeProviderId.set(null);
      state.connections.set(
        ready([
          ...singles,
          ...pairedIds.map((id) => ({
            ...connection(id),
            name: CONNECTION_DISPLAY_NAMES[id],
          })),
        ]),
      );
      await render();
      expect(grid().children).toHaveLength(5);
      const [claudeGroup, antigravityGroup, codexGroup] = groups();
      expect(groups()).toHaveLength(3);
      expect(groups().map(groupName)).toEqual([
        'Claude',
        'Antigravity',
        'Codex',
      ]);
      for (const [group, ids] of [
        [claudeGroup, ['anthropic', 'claude-cli']],
        [antigravityGroup, ['gemini-api', 'antigravity-cli']],
        [codexGroup, ['codex-api', 'openai-codex']],
      ] as const) {
        expect(
          Array.from(group.querySelectorAll('[data-connection-id]')),
        ).toEqual(ids.map(card));
        expect(
          Array.from(
            group.querySelectorAll('[data-testid="provider-name"]'),
            (node) => node.textContent?.trim(),
          ),
        ).toEqual(['API', 'Subscription']);
      }
      for (const { id, name } of singles) {
        expect(card(id)?.parentElement).toBe(grid());
        expect(
          card(id)
            ?.querySelector('[data-testid="provider-name"]')
            ?.textContent?.trim(),
        ).toBe(name);
      }
      const markIds = () =>
        fixture.debugElement
          .queryAll(By.directive(ProviderMarkComponent))
          .filter((mark) =>
            mark.nativeElement.closest(
              '[data-testid="provider-vendor-group-header"]',
            ),
          )
          .map((mark) =>
            (mark.componentInstance as ProviderMarkComponent).providerId(),
          );
      expect(markIds()).toEqual([
        'anthropic',
        'antigravity-cli',
        'openai-codex',
      ]);
      await filterConnections('subscription');
      expect(groups()).toEqual([claudeGroup, antigravityGroup, codexGroup]);
      expect(cardIds()).toEqual([
        'claude-cli',
        'antigravity-cli',
        'openai-codex',
      ]);
      expect(markIds()).toEqual([
        'anthropic',
        'antigravity-cli',
        'openai-codex',
      ]);
      await filterConnections('(API)');
      expect(groups()).toEqual([claudeGroup, antigravityGroup, codexGroup]);
      expect(cardIds()).toEqual(['anthropic', 'gemini-api', 'codex-api']);
      expect(markIds()).toEqual([
        'anthropic',
        'antigravity-cli',
        'openai-codex',
      ]);
      await filterConnections('claude');
      expect(groups()).toEqual([claudeGroup]);
      expect(cardIds()).toEqual(['anthropic', 'claude-cli']);
      await filterConnections('no match');
      expect(grid().children).toHaveLength(0);
      expect(
        element.querySelector('[data-testid="connections-filter-empty"]')
          ?.textContent,
      ).toContain('No connections match');
      expect(connectionsStops()).toEqual([
        'catalog-hint',
        'connections-filter',
        'connect-provider',
        'Clear filter',
      ]);
      button('Clear filter').click();
      await render();
      expect(grid().children).toHaveLength(5);
    });

    it('renders loading without group chrome', async () => {
      state.connections.set({ status: 'loading', data: null, error: null });
      await render();
      expect(
        element.querySelector('[aria-label="Loading connections"]'),
      ).not.toBeNull();
      expect(grid().children).toHaveLength(0);
    });

    it('uses initials for a custom connection whose id matches a built-in mark', async () => {
      state.connections.set(
        ready([
          { ...connection('openai'), name: 'Custom OpenAI', custom: true },
        ]),
      );
      await render();
      expect(
        card('openai')
          ?.querySelector('[data-testid="card-avatar"]')
          ?.textContent?.trim(),
      ).toBe('CO');
      expect(
        card('openai')?.querySelector('[data-testid="card-mark"]'),
      ).toBeNull();
    });

    it.each(['gemini-api', 'first'])(
      'returns drawer focus to the %s outlet trigger',
      async (id) => {
        state.connections.set(ready(pair()));
        await render();
        const opener = trigger(id);
        opener.focus();
        opener.click();
        await render();
        expect(pageState().drawerConnection()?.id).toBe(id);
        const drawer: ConnectionDetailDrawerComponent =
          fixture.debugElement.query(
            By.directive(ConnectionDetailDrawerComponent),
          ).componentInstance;
        drawer.closed.emit();
        await render();
        expect(pageState().drawerConnection()).toBeNull();
        expect(document.activeElement).toBe(opener);
      },
    );

    function connectionsStops(): string[] {
      const section = requiredElement(
        '[data-testid="providers-connections-card"]',
      );
      return Array.from(
        section.querySelectorAll<HTMLElement>(
          'button, input, a[href], [tabindex]',
        ),
      )
        .filter((node) => node.tabIndex >= 0 && !node.matches(':disabled'))
        .map(
          (node) => node.dataset['testid'] ?? node.textContent?.trim() ?? '',
        );
    }

    it('returns to a focused Add key action after closing Credentials', async () => {
      state.route.set(ready(route));
      codexPair({ ...apiHome, ptahActivated: false }, false);
      await render();
      const opener = requiredElement<HTMLButtonElement>(
        '[data-testid="btn-add-key"]',
        card('codex-api'),
      );
      opener.focus();
      opener.click();
      await render();
      expect(pageState().drawerTab()).toBe('credentials');
      requiredElement<HTMLButtonElement>(
        '[data-testid="connection-drawer-close"]',
      ).click();
      await render();
      expect(document.activeElement).toBe(opener);
    });

    it('places Connect Codex before the grouped cards and Retry providers after the header controls', async () => {
      state.connections.set(ready(pair()));
      fixture.componentRef.setInput('requestedDrawer', {
        providerId: 'openai-codex',
        tab: 'credentials',
      });
      await render();
      expect(connectionsStops().slice(0, 5)).toEqual([
        'catalog-hint',
        'connections-filter',
        'connect-provider',
        'connect-codex',
        'provider-card-details-trigger',
      ]);
      state.connections.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
      await render();
      expect(connectionsStops()).toEqual([
        'connections-filter',
        'connect-provider',
        'Retry providers',
      ]);
    });

    it('focuses the grouped details trigger when a card check starts', async () => {
      state.connections.set(ready([claude('anthropic'), claude('claude-cli')]));
      state.route.set(
        ready({
          ...route,
          providers: [
            { id: 'anthropic', type: 'apiKey', status: 'unreachable' },
          ],
        }),
      );
      await render();
      const retry = requiredElement<HTMLButtonElement>(
        '[data-testid="btn-retry"]',
        card('anthropic'),
      );
      retry.focus();
      retry.click();
      state.connectionCheck.set({
        providerId: 'anthropic',
        status: 'checking',
      });
      await render();
      expect(state.checkProviderConnection).toHaveBeenCalledWith('anthropic');
      expect(document.activeElement).toBe(trigger('anthropic'));
    });

    it.each(['gemini-api', 'first'])(
      'forwards all card outputs from the %s outlet',
      async (id) => {
        state.connections.set(ready(pair()));
        await render();
        const cardInstance: ProviderConnectionCardComponent =
          fixture.debugElement.query(
            By.css(`[data-connection-id="${id}"]`),
          ).componentInstance;
        const intents = [
          ['detailsRequested', 'openDrawer', [id]],
          ['setupRequested', 'openWizard', [id]],
          ['addKeyRequested', 'editKey', [id]],
          ['replaceKeyRequested', 'editKey', [id]],
          ['saveKeyRequested', 'openDrawer', [id, 'credentials']],
          ['signInRequested', 'externalAction', [id, 'sign-in']],
          ['retryRequested', 'checkFromCard', [id]],
          ['checkAgainRequested', 'checkAgain', [id]],
          ['checkConnectionRequested', 'checkFromCard', [id]],
        ] as const;
        type Handler = (typeof intents)[number][1];
        const page = fixture.componentInstance as unknown as Record<
          Handler,
          (...args: unknown[]) => void
        >;
        for (const [intent, handler, args] of intents) {
          const dispatch = jest
            .spyOn(page, handler)
            .mockImplementation(() => undefined);
          cardInstance[intent].emit();
          expect(dispatch).toHaveBeenCalledTimes(1);
          expect(dispatch).toHaveBeenCalledWith(...args);
          dispatch.mockRestore();
        }
        const openDrawer = jest
          .spyOn(page, 'openDrawer')
          .mockImplementation(() => undefined);
        cardInstance.siblingHintRequested.emit('codex-api');
        expect(openDrawer).toHaveBeenCalledTimes(1);
        expect(openDrawer).toHaveBeenCalledWith('codex-api', 'credentials');
        openDrawer.mockRestore();
        cardInstance.keyRetryRequested.emit();
        expect(state.refreshConnections).toHaveBeenCalledTimes(1);
      },
    );

    it.each([true, false])(
      'keeps keyboard order across two groups and one single (Codex key saved: %s)',
      async (hasKey) => {
        state.route.set(
          ready({
            ...route,
            providers: [
              ...route.providers,
              { id: 'antigravity-cli', type: 'cli', status: 'connected' },
              { id: 'openai-codex', type: 'cli', status: 'connected' },
            ],
          }),
        );
        state.activeProviderId.set(null);
        state.memory.set(ready({ curatorProvider: 'openai-codex' }));
        codexPair(chatHome, hasKey);
        state.connections.set(
          ready([
            ...(state.connections().data ?? []),
            antigravity(),
            geminiApi({ configured: false, hasKey: false, keyHint: undefined }),
          ]),
        );
        await render();
        const section = requiredElement(
          '[data-testid="providers-connections-card"]',
        );
        const focusable = 'button, input, a[href], [tabindex]';
        const stops = Array.from(
          section.querySelectorAll<HTMLElement>(focusable),
        )
          .filter((node) => node.tabIndex >= 0 && !node.matches(':disabled'))
          .map((node) =>
            [
              node
                .closest('[data-connection-id]')
                ?.getAttribute('data-connection-id'),
              node.getAttribute('data-testid'),
            ]
              .filter(Boolean)
              .join(':'),
          );
        expect(stops).toEqual([
          'catalog-hint',
          'connections-filter',
          'connect-provider',
          'gemini-api:provider-card-details-trigger',
          'gemini-api:btn-add-key',
          'antigravity-cli:provider-card-details-trigger',
          'codex-api:provider-card-details-trigger',
          hasKey ? 'codex-api:btn-check-connection' : 'codex-api:btn-add-key',
          'openai-codex:provider-card-details-trigger',
          ...(hasKey ? ['openai-codex:sibling-hint-open'] : []),
          'first:provider-card-details-trigger',
        ]);
        expect(
          card('openai-codex')?.querySelectorAll(
            '[data-testid="sibling-hint-open"]',
          ),
        ).toHaveLength(Number(hasKey));
      },
    );

    it('excludes system-only use from O1 and opens Credentials without activating', async () => {
      state.route.set(ready(route));
      state.orchestration.set(
        ready({
          detectedClis: [{ cli: 'codex', installed: true }],
          disabledClis: [],
        }),
      );
      codexPair(chatHome);
      const hint = () =>
        card('openai-codex')?.querySelector<HTMLButtonElement>(
          'ptah-sibling-key-hint button',
        );
      await render();
      expect(hint()).toBeNull();
      state.memory.set(ready({ curatorProvider: 'openai-codex' }));
      await render();
      expect(hint()?.textContent).toContain(
        CONNECTION_DISPLAY_NAMES['codex-api'],
      );
      hint()?.click();
      await render();
      expect(pageState().drawerConnection()?.id).toBe('codex-api');
      expect(pageState().drawerTab()).toBe('credentials');
      expect(state.activateConnection).not.toHaveBeenCalled();
      expect(state.connectProvider).not.toHaveBeenCalled();
      expect(element.textContent).not.toContain('SENTINEL');
      codexPair(apiHome);
      await render();
      expect(hint()).toBeNull();
    });

    const unsupportedHintHomes: [string, CodexHomeSnapshot | undefined][] = [
      ['absent', undefined],
      ['not installed', { ...chatHome, installed: false }],
      ['busy', { ...chatHome, busy: true }],
      ['using an API account', apiHome],
    ];
    it.each(unsupportedHintHomes)(
      'suppresses the Codex sibling hint when the home is %s',
      async (_label, home) => {
        state.route.set(ready(route));
        state.memory.set(ready({ curatorProvider: 'openai-codex' }));
        codexPair(chatHome);
        await render();
        const hint = () =>
          card('openai-codex')?.querySelector(
            '[data-testid="sibling-hint-open"]',
          );
        expect(hint()).not.toBeNull();
        codexPair(home);
        await render();
        expect(hint()).toBeNull();
      },
    );

    it('routes Add key to Credentials without a home switch', async () => {
      state.route.set(ready(route));
      codexPair(apiHome, false);
      await render();
      apiButton('add-key')?.click();
      await render();
      expect(pageState().drawerConnection()?.id).toBe('codex-api');
      expect(pageState().drawerTab()).toBe('credentials');
      expect(state.activateConnection).not.toHaveBeenCalled();
      expect(checkRpc).not.toHaveBeenCalled();
    });

    it('uses a 35-second Codex check timeout and drops the result when the review scope changes', async () => {
      state.route.set(ready(route));
      codexPair(apiHome);
      await render();
      let complete: (reply: RpcResult<unknown>) => void = () => undefined;
      checkRpc.mockImplementationOnce(
        () =>
          new Promise<RpcResult<unknown>>((resolve) => {
            complete = resolve;
          }),
      );
      requiredElement<HTMLButtonElement>(
        '[data-testid="btn-check-connection"]',
        card('codex-api'),
      ).click();
      await render();
      expect(checkRpc).toHaveBeenCalledWith(
        'auth:checkConnection',
        { providerId: 'codex-api' },
        { timeout: 35000 },
      );
      expect(apiState()).toBe('checking');
      state.reviewContext.mockReturnValue({
        scopeKey: 'other-workspace',
        activePath: '/other-workspace',
      });
      complete(
        new RpcResult(true, {
          status: 'verified',
          reason: null,
          latencyMs: 1,
          checkedAt: route.probedAt,
          codexHome: apiHome,
        }),
      );
      await render();
      expect(state.refresh).toHaveBeenCalledTimes(1);
      expect(apiState()).toBe('not-checked');
    });

    it('recovers after a timed-out Codex check without inventing a verdict', async () => {
      state.route.set(ready(route));
      codexPair(apiHome);
      await render();
      checkRpc.mockRejectedValueOnce(new Error('RPC timed out'));
      requiredElement<HTMLButtonElement>(
        '[data-testid="btn-check-connection"]',
        card('codex-api'),
      ).click();
      await render();
      expect(state.refresh).toHaveBeenCalledTimes(1);
      expect(apiState()).toBe('not-checked');
      expect(apiButton('check-connection')).toBeDefined();
    });

    it('keeps a check through a home switch and drops it on key rotation', async () => {
      const lastCheck = {
        status: 'verified',
        reason: null,
        latencyMs: 1,
        checkedAt: route.probedAt,
      } as const;
      state.route.set(
        ready({
          ...route,
          providers: [
            { id: 'codex-api', type: 'apiKey', status: 'connected', lastCheck },
          ],
        }),
      );
      codexPair(apiHome);
      await render();
      expect(apiState()).toBe('not-checked');
      checkRpc.mockResolvedValueOnce(new RpcResult(true, lastCheck));
      apiButton('check-connection')?.click();
      await render();
      expect(checkRpc).toHaveBeenCalledWith(
        'auth:checkConnection',
        { providerId: 'codex-api' },
        expect.anything(),
      );
      expect(apiState()).toBe('connected');
      expect(card('codex-api')?.textContent).toContain('Pay-as-you-go');
      expect(card('codex-api')?.textContent).not.toContain('API key ·');
      state.refresh.mockClear();
      const next = { ...apiHome, revision: 5 };
      authHome.set(next);
      codexPair(next);
      await render();
      expect(state.refresh).toHaveBeenCalledTimes(1);
      expect(apiState()).toBe('connected');
      codexPair(next, true, 1);
      await render();
      expect(apiState()).toBe('not-checked');
      expect(element.textContent).not.toContain('SENTINEL');
    });

    it.each(['saving', 'checking', 'key retry', 'Check again'])(
      'keeps existing focus for the %s path which bypasses scheduled card focus',
      async (reason) => {
        state.route.set(ready(route));
        codexPair(chatHome);
        if (reason === 'saving')
          state.commit.set({ ...idle, status: 'saving' });
        if (reason === 'checking')
          state.connectionCheck.set({
            providerId: 'first',
            status: 'checking',
          });
        await render();
        const filter = requiredElement<HTMLInputElement>(
          '[data-testid="connections-filter"]',
        );
        filter.focus();
        const card = cardComponent('codex-api');
        if (reason === 'key retry') card.keyRetryRequested.emit();
        else if (reason === 'Check again') card.checkAgainRequested.emit();
        else card.checkConnectionRequested.emit();
        await render();
        expect(document.activeElement).toBe(filter);
        expect(checkRpc).not.toHaveBeenCalled();
        expect(state.refreshConnections).toHaveBeenCalledTimes(
          reason === 'key retry' ? 1 : 0,
        );
        expect(state.refresh).toHaveBeenCalledTimes(
          reason === 'Check again' ? 1 : 0,
        );
      },
    );

    it.each(['busy home', 'inactive home'])(
      'checks a saved key and schedules card focus even with a %s',
      async (branch) => {
        state.route.set(ready(route));
        codexPair({ ...chatHome, busy: branch === 'busy home' });
        await render();
        const filter = requiredElement<HTMLInputElement>(
          '[data-testid="connections-filter"]',
        );
        filter.focus();
        cardComponent('codex-api').checkConnectionRequested.emit();
        await render();
        expect(document.activeElement).toBe(trigger('codex-api'));
        expect(checkRpc).toHaveBeenCalledTimes(1);
        expect(state.refresh).toHaveBeenCalledTimes(1);
      },
    );

    it('drops missing proof and never exposes check errors or unmasked hints', async () => {
      state.route.set(ready(route));
      codexPair(apiHome);
      await render();
      const error = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      try {
        checkRpc
          .mockResolvedValueOnce(new RpcResult(true, { status: 'verified' }))
          .mockRejectedValueOnce(new Error('SENTINEL'));
        for (let attempt = 0; attempt < 2; attempt++) {
          apiButton('check-connection')?.click();
          await render();
          expect(apiState()).toBe('not-checked');
        }
        expect(checkRpc).toHaveBeenCalledTimes(2);
        expect(element.textContent).not.toContain('SENTINEL');
        expect(error).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        error.mockRestore();
        warn.mockRestore();
      }
    });

    it('ignores obsolete activation and consent evidence', async () => {
      state.route.set(ready(route));
      codexPair(chatHome);
      const result: CodexCommandResult = {
        codexHome: chatHome,
        activation: 'failed',
        storage: 'saved',
        logout: 'unchanged',
        success: true,
      };
      outcome.set({ result });
      await render();
      expect(apiState()).toBe('not-checked');
      outcome.set({
        result: { ...result, activation: 'activated', codexHome: apiHome },
      });
      codexPair(apiHome);
      await render();
      expect(apiState()).toBe('not-checked');
      codexPair(
        {
          ...apiHome,
          revision: 6,
          ptahActivated: false,
          activeAccountConfirmed: true,
        },
        false,
      );
      await render();
      expect(apiState()).toBe('needs-key');
      expect(card('codex-api')?.textContent).not.toContain('SENTINEL');
    });

    const hintLink = () =>
      card('antigravity-cli')?.querySelector<HTMLButtonElement>(
        'ptah-sibling-key-hint button',
      ) ?? null;
    const useAntigravity = () => {
      state.activeProviderId.set('antigravity-cli');
      state.route.set(
        ready({
          ...route,
          driverProviderId: 'antigravity-cli',
          providers: [
            { id: 'antigravity-cli', type: 'cli', status: 'connected' },
          ],
        }),
      );
    };

    it.each<
      [
        string,
        Partial<ProvidersConnection>,
        Partial<ProvidersConnection>,
        string,
      ]
    >([
      ['no key', setupOnly, setupOnly, '1 configured'],
      ['one key', {}, setupOnly, '2 configured'],
      ['both keys', {}, {}, '3 configured'],
      [
        'an unreadable key',
        { hasKey: false, keyUnreadable: true },
        setupOnly,
        '2 configured',
      ],
    ])(
      'renders four unique pair cards with %s and counts no setup-only card',
      async (
        _label,
        geminiPatch: Partial<ProvidersConnection>,
        anthropicPatch: Partial<ProvidersConnection>,
        expected,
      ) => {
        state.connections.set(
          ready([
            antigravity(),
            claude('claude-cli', setupOnly),
            claude('anthropic', anthropicPatch),
            geminiApi(geminiPatch),
            claude('anthropic', anthropicPatch),
          ]),
        );
        state.activeProviderId.set(null);
        await render();
        expect(cardIds()).toEqual([
          'anthropic',
          'claude-cli',
          'gemini-api',
          'antigravity-cli',
        ]);
        expect(count()).toBe(expected);
      },
    );

    it('the group with the active connection leads in API-then-Subscription order', async () => {
      useAntigravity();
      state.connections.set(ready(pair()));
      await render();
      expect(cardIds()).toEqual(['gemini-api', 'antigravity-cli', 'first']);
    });

    it('the filter shows one card of a pair without a ghost partner', async () => {
      state.connections.set(ready(pair()));
      await render();
      const input = document.querySelector<HTMLInputElement>(
        '[data-testid="connections-filter"]',
      ) as HTMLInputElement;
      input.value = 'antigravity (subscription)';
      input.dispatchEvent(new Event('input'));
      await render();
      expect(cardIds()).toEqual(['antigravity-cli']);
    });

    it('words both Gemini cards from the connection id, with the masked key hint on the API card only', async () => {
      state.connections.set(ready(pair()));
      await render();
      expect(
        card('gemini-api')
          ?.querySelector('[data-testid="card-subtitle"]')
          ?.textContent?.trim(),
      ).toBe(`Key ${KEY_HINT} · pay-as-you-go`);
      expect(
        card('gemini-api')
          ?.querySelector('[data-testid="provider-name"]')
          ?.textContent?.trim(),
      ).toBe('API');
      expect(card('antigravity-cli')?.textContent).toContain('CLI sign-in');
      expect(card('antigravity-cli')?.textContent).not.toContain(KEY_HINT);
    });

    it('"Check again" on the Gemini API card re-reads the connections and starts no external sign-in', async () => {
      state.connections.set(ready(pair({ runtimeInstalled: false })));
      await render();
      card('gemini-api')
        ?.querySelector<HTMLButtonElement>('[data-testid="btn-check-again"]')
        ?.click();
      expect(state.refreshConnections).toHaveBeenCalledTimes(1);
      expect(state.performExternalAuth).not.toHaveBeenCalled();
    });

    it.each([
      { id: 'codex-api', fullRead: true, cli: false },
      { id: 'antigravity-cli', fullRead: false, cli: true },
    ])(
      'routes Check again from $id to its own read path',
      async ({ id, fullRead, cli }) => {
        if (fullRead) codexPair(undefined);
        else state.connections.set(ready(pair()));
        await render();
        cardComponent(id).checkAgainRequested.emit();
        expect(state.refresh).toHaveBeenCalledTimes(fullRead ? 1 : 0);
        expect(state.refreshConnections).not.toHaveBeenCalled();
        expect(state.performExternalAuth).toHaveBeenCalledTimes(cli ? 1 : 0);
        if (cli)
          expect(state.performExternalAuth).toHaveBeenCalledWith(
            id,
            'cli-check',
          );
      },
    );

    it.each([
      { id: 'codex-api', intent: 'addKeyRequested' },
      { id: 'codex-api', intent: 'replaceKeyRequested' },
      { id: 'first', intent: 'addKeyRequested' },
      { id: 'first', intent: 'replaceKeyRequested' },
    ] satisfies ReadonlyArray<{
      id: string;
      intent: 'addKeyRequested' | 'replaceKeyRequested';
    }>)(
      'routes $intent from $id to the right credential editor',
      async ({ id, intent }) => {
        state.route.set(ready(route));
        codexPair(chatHome, intent === 'replaceKeyRequested');
        await render();
        cardComponent(id)[intent].emit();
        await render();
        if (id === 'codex-api') {
          const drawer = fixture.debugElement
            .query(By.directive(ConnectionDetailDrawerComponent))
            .injector.get(ConnectionDetailDrawerComponent);
          expect(drawer.connection()?.id).toBe(id);
          expect(drawer.initialTab()).toBe('credentials');
        } else {
          expect(wizard().deepLinkProviderId()).toBe(id);
        }
      },
    );

    it('derives the Codex API wizard badge from picker eligibility without route probe evidence', async () => {
      state.route.set(ready(route));
      codexPair(chatHome, true);
      await render();
      await openWizard();
      expect([...wizard().connectedProviderIds()]).toEqual([
        'first',
        'codex-api',
      ]);
      codexPair(
        { ...apiHome, ptahActivated: false, activeAccountConfirmed: true },
        false,
      );
      await render();
      expect([...wizard().connectedProviderIds()]).toEqual(['first']);
    });

    it('rereads connections from the unknown-account Credentials Retry without starting sign-in', async () => {
      const home: CodexHomeSnapshot = { ...chatHome, homeAccount: 'unknown' };
      codexPair(home);
      await render();
      trigger('openai-codex').click();
      await render();
      const credentials = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ).find((tab) => tab.textContent?.trim() === 'Credentials');
      expect(credentials).toBeDefined();
      credentials?.click();
      await render();
      requiredElement<HTMLButtonElement>(
        '[data-testid="credentials-codex"] button',
        document,
      ).click();
      expect(state.refreshConnections).toHaveBeenCalledTimes(1);
      expect(state.performExternalAuth).not.toHaveBeenCalled();
    });

    it.each([
      ['the main agent', () => useAntigravity()],
      [
        'the Setup pin',
        () =>
          state.setupModel.set(
            ready({
              committed: { provider: 'antigravity-cli', model: 'm' },
            }),
          ),
      ],
      [
        'a memory curator pin',
        () => state.memory.set(ready({ curatorProvider: 'antigravity-cli' })),
      ],
    ])(
      'shows the saved-key hint when %s uses Antigravity (subscription)',
      async (_l, use) => {
        state.route.set(ready(route));
        use();
        state.connections.set(ready(pair()));
        await render();
        expect(hintLink()?.textContent).toContain('Open Antigravity (API)');
      },
    );

    it.each<[string, () => void, Partial<ProvidersConnection>]>([
      ['nothing uses Antigravity (subscription)', () => undefined, {}],
      ['no key is saved', () => useAntigravity(), setupOnly],
      [
        'the key is unreadable',
        () => useAntigravity(),
        { keyUnreadable: true },
      ],
      [
        'Used By is loading',
        () => {
          useAntigravity();
          state.memory.set(unloaded());
        },
        {},
      ],
      [
        'the Setup pin is loading',
        () => {
          useAntigravity();
          state.setupModel.set(unloaded());
        },
        {},
      ],
    ])(
      'shows no hint when %s',
      async (_label, use, apiPatch: Partial<ProvidersConnection>) => {
        state.route.set(ready(route));
        use();
        state.connections.set(ready(pair(apiPatch)));
        await render();
        expect(card('antigravity-cli')).not.toBeNull();
        expect(hintLink()).toBeNull();
      },
    );

    it('moves only the main agent and its followers when the main agent switches, and keeps the pinned curator', async () => {
      const users = () => {
        const byProvider = (
          fixture.componentInstance as unknown as {
            usage(): { byProvider: Record<string, { id: string }[]> };
          }
        ).usage().byProvider;
        return Object.fromEntries(
          Object.entries(byProvider).map(([id, list]) => [
            id,
            list.map((entry) => entry.id),
          ]),
        );
      };
      state.memory.set(ready({ curatorProvider: 'gemini-api' }));
      state.route.set(ready({ ...route, driverProviderId: 'first' }));
      state.connections.set(ready(pair()));
      await render();
      expect(users()).toEqual({
        first: ['main-agent', 'enhancement'],
        'gemini-api': ['memory-curator'],
      });
      useAntigravity();
      await render();
      expect(users()).toEqual({
        'antigravity-cli': ['main-agent', 'enhancement'],
        'gemini-api': ['memory-curator'],
      });
    });

    it('the hint opens the Gemini API drawer on Credentials without any write', async () => {
      useAntigravity();
      state.connections.set(ready(pair()));
      await render();
      hintLink()?.click();
      await render();
      const page = fixture.componentInstance as unknown as {
        drawerConnection(): ProvidersConnection | null;
        drawerTab(): string;
      };
      expect(page.drawerConnection()?.id).toBe('gemini-api');
      expect(page.drawerTab()).toBe('credentials');
      expect(state.connectProvider).not.toHaveBeenCalled();
      expect(state.activateConnection).not.toHaveBeenCalled();
    });

    it("binds the hint to the drawer, and its link switches connection but keeps the opener's focus target", async () => {
      useAntigravity();
      state.connections.set(ready(pair()));
      await render();
      const opener = card('antigravity-cli')?.querySelector<HTMLButtonElement>(
        '[data-testid="provider-card-details-trigger"]',
      ) as HTMLButtonElement;
      opener.focus();
      opener.click();
      await render();
      const open = () =>
        fixture.debugElement.query(
          By.directive(ConnectionDetailDrawerComponent),
        ).componentInstance as ConnectionDetailDrawerComponent;
      expect(open().siblingKeyHint()).toEqual({
        providerLabel: 'Antigravity (API)',
        targetId: 'gemini-api',
      });
      open().openSiblingRequested.emit('gemini-api');
      await render();
      expect(open().connection()?.id).toBe('gemini-api');
      expect(open().siblingKeyHint()).toBeNull();
      // The Gemini API connection is removed: focus returns to the card that opened the drawer.
      state.connections.set(ready([connection('first'), antigravity()]));
      await render();
      expect(document.activeElement).toBe(opener);
    });
  });

  it('keeps only configured, usable connections in the Settings list', () => {
    const usable = connection('z-ai');
    expect(settingsProviderConnections([usable])).toEqual([usable]);
    expect(
      settingsProviderConnections([{ ...usable, tokenStale: true }]),
    ).toEqual([]);
    expect(
      settingsProviderConnections([{ ...usable, keyUnreadable: true }]),
    ).toEqual([]);
    expect(
      settingsProviderConnections([
        { ...connection('keyless'), hasKey: false },
      ]),
    ).toEqual([]);
  });

  it('opens the wizard directly from the header and restores focus on close', async () => {
    await render();
    await openWizard();
    expect(wizard().deepLinkProviderId()).toBe('');
    wizard().closed.emit();
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
    expect(document.activeElement).toBe(button('Connect provider'));
  });

  it('reserves failed and unchecked custom rows independently of wizard badges', async () => {
    state.connections.set(
      ready([
        connection('first'),
        {
          ...connection('cursor-2'),
          custom: true,
          configured: false,
          hasKey: false,
        },
        { ...connection('cursor-3'), custom: true, keyUnreadable: true },
      ]),
    );
    state.route.set(
      ready({
        ...route,
        providers: [
          ...route.providers,
          {
            id: 'cursor-2',
            type: 'apiKey',
            status: 'connected',
            lastCheck: {
              status: 'failed',
              reason: 'credential-rejected',
              latencyMs: null,
              checkedAt: '2026-09-22T10:05:00Z',
            },
          },
        ],
      }),
    );
    await render();
    await openWizard();
    expect([...wizard().connectedProviderIds()]).toEqual(['first']);
    expect([...wizard().reservedCustomIds()]).toEqual(['cursor-2', 'cursor-3']);
  });

  it('derives wizard badges from the displayed connection state, and passes defaults separately', async () => {
    state.connections.set(
      ready([connection('first'), connection('unverified')]),
    );
    state.route.set(ready(route));
    await render();
    await openWizard();
    expect([...wizard().connectedProviderIds()]).toEqual(['first']);
    expect(wizard().providersWithDefaults().has('first')).toBe(true);
  });

  it('keeps the wizard open for step 2 sign-in and closes it for the row shortcut', async () => {
    await render();
    await openWizard();
    wizard().externalActionRequested.emit({
      providerId: 'openai-codex',
      action: 'sign-in',
    });
    expect(state.performExternalAuth).toHaveBeenLastCalledWith(
      'openai-codex',
      'sign-in',
    );
    await render();
    expect(wizard().open()).toBe(true);

    state.commit.set({ ...idle, status: 'saving' });
    await render();
    expect(wizard().saving()).toBe(true);
    wizard().signInShortcut.emit('openai-codex');
    expect(state.performExternalAuth).toHaveBeenCalledTimes(1);

    state.commit.set(idle);
    state.connections.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    await render();
    expect(wizard().connectionsStatus()).toBe('error');
    const announce = jest.spyOn(
      TestBed.inject(SettingsSaveFeedbackService),
      'announce',
    );
    wizard().retryConnectionsRequested.emit();
    expect(state.refreshConnections).toHaveBeenCalledTimes(1);
    wizard().signInShortcut.emit('openai-codex');
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
    expect(state.performExternalAuth).toHaveBeenLastCalledWith(
      'openai-codex',
      'sign-in',
    );
    expect(announce).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button('Connect provider'));
  });

  it('keeps the wizard request pending through the Connect provider gates and opens after recovery', async () => {
    const loadedScopes = state.scopes();
    const loadedConnections = state.connections();
    const failed = {
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    } as const;
    state.commit.set({ ...idle, status: 'saving' });
    state.scopes.set(failed);
    state.connections.set(failed);
    const consumed = jest.fn();
    fixture.componentInstance.focusTargetConsumed.subscribe(consumed);
    fixture.componentRef.setInput('focusTarget', 'more-providers');
    await render();
    const connect = button('Connect provider');
    const expectBlocked = (reason: string) => {
      expect(connect.disabled).toBe(false);
      expect(connect.getAttribute('aria-disabled')).toBe('true');
      const reasonId = connect.getAttribute('aria-describedby');
      const text = document
        .querySelector('#' + reasonId)
        ?.textContent?.replace(/\s+/g, ' ')
        .trim();
      expect(text).toBe(reason);
      expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
      expect(consumed).not.toHaveBeenCalled();
    };
    expect(document.activeElement).toBe(connect);
    expectBlocked(
      'Providers could not be loaded. Your saved settings have not changed.',
    );
    expect(
      document.querySelector('[data-read-error="connections"] [role="alert"]'),
    ).not.toBeNull();
    button('Retry providers').click();
    expect(state.refreshConnections).toHaveBeenCalledTimes(1);

    state.connections.set({ ...loadedConnections, status: 'loading' });
    await render();
    expectBlocked('Loading the provider catalog…');
    state.connections.set(loadedConnections);
    await render();
    expectBlocked(
      'Setting sources could not be loaded. Your saved settings have not changed.',
    );
    expect(button('Retry setting sources')).not.toBeNull();
    state.scopes.set(unloaded());
    await render();
    expectBlocked('Loading settings…');
    state.scopes.set(loadedScopes);
    await render();
    expectBlocked('Wait for the current save to finish.');
    const filter = document.querySelector<HTMLInputElement>(
      '[data-testid="connections-filter"]',
    );
    filter?.focus();
    connect.click();
    await render();
    expect(document.activeElement).toBe(connect);
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();

    state.commit.set(idle);
    await render();
    expect(connect.hasAttribute('aria-disabled')).toBe(false);
    expect(connect.hasAttribute('aria-describedby')).toBe(false);
    expect(wizard().open()).toBe(true);
    expect(wizard().deepLinkProviderId()).toBe('');
    expect(consumed).toHaveBeenCalledTimes(1);
  });

  it('passes the actual cancellation result and rejects missing verification results', async () => {
    await render();
    await openWizard();
    expect(
      await wizard().cancelDraftVerification()({ probeId: 'old' }),
    ).toEqual({ cancelled: false });
    expect(state.cancelVerification).toHaveBeenCalledWith({ probeId: 'old' });
    await expect(
      wizard().verifyDraftConnection()({
        probeId: 'probe',
        providerId: 'first',
        authMode: 'apiKey',
      }),
    ).rejects.toThrow('Connection check unavailable');
  });
  it('preserves the wizard draft and names saved, unsaved and unconfirmed fields after a partial commit', async () => {
    state.connectProvider.mockImplementation(async () => {
      state.commit.set({
        ...idle,
        status: 'unconfirmed',
        saved: ['Custom connection'],
        unsaved: ['Main agent'],
        unconfirmed: ['Credential'],
      });
    });
    await render();
    await openWizard();
    const child = wizard();
    child.commitRequested.emit(draft);
    await render();
    expect(state.connectProvider).toHaveBeenCalledWith(draft, {
      scopeKey: 'workspace',
      activePath: '/workspace',
    });
    expect(wizard()).toBe(child);
    expect(child.commitState()).toBe('failed');
    // One toast names the whole commit; nothing inline repeats it.
    expect(toastMessage()).toBe(
      'Some connection settings were not confirmed. Saved: Custom connection. ' +
        'Not saved: Main agent. Not confirmed: Credential. Check the current values before retrying.',
    );
    expect(
      document.querySelector('[data-testid="providers-commit-feedback"]'),
    ).toBeNull();
    expect(element.textContent).not.toContain('private-draft-key');
  });
  it('does not convert an unrefreshed acknowledged commit into wizard success', async () => {
    state.connectProvider.mockImplementation(async () => {
      state.commit.set({ ...idle, status: 'saved', refreshFailed: true });
      state.connections.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
    });
    await render();
    await openWizard();
    wizard().commitRequested.emit(draft);
    await render();
    expect(wizard().commitState()).toBe('failed');
  });
  it('does not block a refreshed connection commit because an unrelated section failed', async () => {
    state.route.set(ready(route));
    state.connectProvider.mockImplementation(async () => {
      state.commit.set({ ...idle, status: 'saved', refreshFailed: true });
    });
    await render();
    await openWizard();
    wizard().commitRequested.emit(draft);
    await render();
    expect(wizard().commitState()).toBe('saved');
  });
  it('m2: a connection saved through the wizard clears the filter, so the new card is never hidden by old filter text', async () => {
    state.route.set(ready(route));
    await render();
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="connections-filter"]',
    );
    if (!input) throw new Error('Missing filter');
    input.value = 'first';
    input.dispatchEvent(new Event('input'));
    await render();
    state.connectProvider.mockImplementation(async () => {
      state.commit.set({ ...idle, status: 'saved' });
      state.connections.set(
        ready([
          connection('first'),
          connection('second'),
          connection('openrouter'),
        ]),
      );
    });
    await openWizard();
    wizard().commitRequested.emit(draft);
    await render();
    expect(wizard().commitState()).toBe('saved');
    expect(input.value).toBe('');
    expect(
      document.querySelectorAll('ptah-provider-connection-card'),
    ).toHaveLength(3);
  });
  it('m2: a failed wizard save keeps the filter as typed', async () => {
    await render();
    const input = document.querySelector<HTMLInputElement>(
      '[data-testid="connections-filter"]',
    );
    if (!input) throw new Error('Missing filter');
    input.value = 'first';
    input.dispatchEvent(new Event('input'));
    await render();
    state.connectProvider.mockImplementation(async () => {
      state.commit.set({ ...idle, status: 'failed', unsaved: ['Credential'] });
    });
    await openWizard();
    wizard().commitRequested.emit(draft);
    await render();
    expect(input.value).toBe('first');
  });
  it('honours a new parent focus target after an earlier one', async () => {
    fixture.componentRef.setInput('focusTarget', 'connections');
    await render();
    expect(document.activeElement).toBe(
      document.querySelector('[data-focus="connections"]'),
    );
    fixture.componentRef.setInput('focusTarget', 'more-providers');
    await render();
    expect(document.activeElement).toBe(
      document.querySelector('[data-focus="more-providers"]'),
    );
  });
  it('cancels without committing and restores the invoking control', async () => {
    await render();
    const trigger = button('Connect provider');
    await openWizard(trigger);
    wizard().closed.emit();
    await render();
    expect(document.querySelector('ptah-provider-setup-wizard')).toBeNull();
    expect(state.connectProvider).not.toHaveBeenCalled();
    expect(state.cancelVerification).toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
  });
  it('forwards the wizard provider identity with its login event', async () => {
    await render();
    await openWizard();
    wizard().externalActionRequested.emit({
      providerId: 'openai-codex',
      action: 'sign-in',
    });
    expect(state.performExternalAuth).toHaveBeenCalledWith(
      'openai-codex',
      'sign-in',
    );
  });
  describe('the card carries its own check (Batch 53, B38-1/B38-2)', () => {
    const card = (id: string) =>
      document.querySelector<HTMLElement>(
        `ptah-provider-connection-card[data-connection-id="${id}"]`,
      );
    const failedSecond = {
      status: 'failed' as const,
      reason: 'credential-rejected' as const,
      latencyMs: null,
      checkedAt: '2026-09-22T10:05:00Z',
    };

    it('a failed recorded check newer than the route probe reads "Check failed" with Retry; Retry checks only this connection', async () => {
      state.route.set(
        ready({
          ...route,
          providers: [
            route.providers[0],
            { ...route.providers[1], lastCheck: failedSecond },
          ],
        }),
      );
      await render();
      const second = card('second');
      expect(
        second
          ?.querySelector('[data-testid="provider-connection-card"]')
          ?.getAttribute('data-state'),
      ).toBe('check-failed');
      expect(
        second
          ?.querySelector('[data-testid="status-copy"]')
          ?.textContent?.trim(),
      ).toBe('Check failed');
      expect(second?.textContent).not.toContain('rejected');
      second
        ?.querySelector<HTMLButtonElement>('[data-testid="btn-retry"]')
        ?.click();
      expect(state.checkProviderConnection).toHaveBeenCalledWith('second');
      expect(state.checkConnection).not.toHaveBeenCalled();
      // While its own check runs, the card reads "Checking…" and offers no second start.
      state.connectionCheck.set({ providerId: 'second', status: 'checking' });
      await render();
      expect(
        card('second')
          ?.querySelector('[data-testid="provider-connection-card"]')
          ?.getAttribute('data-state'),
      ).toBe('checking');
      expect(
        card('second')?.querySelector('[data-testid="btn-retry"]'),
      ).toBeNull();
      const detailsTrigger = card('second')?.querySelector<HTMLButtonElement>(
        '[data-testid="provider-card-details-trigger"]',
      );
      expect(detailsTrigger?.tagName).toBe('BUTTON');
      expect(document.activeElement).toBe(detailsTrigger);
    });

    it('a later verified check clears it; a failed one older than the route probe does not win', async () => {
      state.route.set(
        ready({
          ...route,
          providers: [
            route.providers[0],
            {
              ...route.providers[1],
              lastCheck: {
                status: 'verified',
                reason: null,
                latencyMs: 92,
                checkedAt: '2026-09-22T10:06:00Z',
              },
            },
          ],
        }),
      );
      await render();
      expect(
        card('second')
          ?.querySelector('[data-testid="status-copy"]')
          ?.textContent?.trim(),
      ).toBe('Connected');
      state.route.set(
        ready({
          ...route,
          providers: [
            route.providers[0],
            {
              ...route.providers[1],
              lastCheck: { ...failedSecond, checkedAt: '2026-09-22T09:00:00Z' },
            },
          ],
        }),
      );
      await render();
      expect(
        card('second')
          ?.querySelector('[data-testid="status-copy"]')
          ?.textContent?.trim(),
      ).toBe('Connected');
    });

    it('when the route itself failed to load, the card Retry keeps the full re-read', async () => {
      state.route.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
      await render();
      const filter = element.querySelector<HTMLInputElement>(
        '[data-testid="connections-filter"]',
      );
      expect(filter).not.toBeNull();
      filter?.focus();
      card('second')
        ?.querySelector<HTMLButtonElement>('[data-testid="btn-retry"]')
        ?.click();
      expect(state.checkConnection).toHaveBeenCalled();
      expect(state.checkProviderConnection).not.toHaveBeenCalled();
      await render();
      expect(document.activeElement).toBe(filter);
    });
  });

  it('uses native btn-sm controls (32px, the Settings target floor) and a visible 2px focus outline', async () => {
    // One card in a repair state, so the page shows a card's inline action (a connected card has none since Gate V 28).
    state.route.set(
      ready({
        ...route,
        providers: [
          route.providers[0],
          { id: 'second', type: 'apiKey', status: 'unreachable' },
        ],
      }),
    );
    await render();
    // The compact card's one inline action is `btn-sm` like every other Settings control (32px).
    const cardAction = (node: Element) =>
      node.closest('[data-testid="provider-connection-card"]') !== null;
    // PR A: the Main agent's "Change main agent" is a normal ptahButton (no stretched link), checked with the others below.
    const nodeAction = (node: Element) =>
      node.getAttribute('aria-label') ===
      'Change main agent: provider, model and effort';
    // Each card's details trigger covers the whole card (≥ 40px): the card is its target.
    const cardTrigger = (node: Element) =>
      node.getAttribute('data-testid') === 'provider-card-details-trigger';
    const actions = Array.from(document.querySelectorAll('button'));
    expect(actions.some((node) => cardAction(node) && !cardTrigger(node))).toBe(
      true,
    );
    expect(actions.filter(nodeAction)).toHaveLength(1);
    for (const node of actions.filter(nodeAction)) {
      expect(node.getAttribute('data-testid')).toBe('routing-node-action');
      expect(node.className).not.toContain('after:inset-0');
    }
    expect(actions.filter(cardTrigger)).toHaveLength(2);
    for (const node of actions.filter(cardTrigger)) {
      expect(node.classList.contains('inset-0')).toBe(true);
      expect(node.classList.contains('focus-visible:outline-2')).toBe(true);
    }
    for (const node of actions.filter((candidate) => !cardTrigger(candidate))) {
      expect(node.classList.contains('btn-sm')).toBe(true);
      expect(node.classList.contains('btn-xs')).toBe(false);
      // `ptahButton` hosts get the shared focus ring from ptah-button.css; raw buttons carry the utility classes.
      expect(
        node.hasAttribute('data-ptah-button') ||
          node.classList.contains('focus-visible:outline-2'),
      ).toBe(true);
    }
  });
});

/**
 * PR 581 review round 1: deep links against the REAL page and the REAL wizard,
 * with a host that clears the request on consumption exactly as SettingsComponent does.
 */
describe('ProvidersSettingsComponent deep links with the real wizard', () => {
  @Component({
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [ProvidersSettingsComponent],
    template: `<ptah-providers-settings
      [requestedProviderId]="requested()"
      (requestedProviderConsumed)="consume($event)"
    />`,
  })
  class Host {
    readonly requested = signal('');
    readonly consumed: string[] = [];
    consume(id: string): void {
      this.consumed.push(id);
      // SettingsComponent.consumeRequestedProvider
      if (this.requested() === id) this.requested.set('');
    }
  }

  let fixture: ComponentFixture<Host>;
  let host: Host;
  let state: StateStub;
  beforeEach(async () => {
    state = new StateStub();
    await TestBed.configureTestingModule({
      imports: [Host],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn(async (method: string) =>
              method === 'provider:piSettings'
                ? piSettingsRead
                : new RpcResult(true, { models: [] }),
            ),
          },
        },
        SHELL_LOADER,
        SettingsSaveFeedbackService,
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
  });
  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });

  async function render() {
    for (let i = 0; i < 3; i++) {
      fixture.detectChanges();
      await fixture.whenStable();
    }
  }
  function realWizard(): ProviderSetupWizardComponent | null {
    return (
      fixture.debugElement.query(By.directive(ProviderSetupWizardComponent))
        ?.componentInstance ?? null
    );
  }
  function selectedProvider(): string | null {
    const radio = document.querySelector<HTMLInputElement>(
      'input[name="wizard-provider"]:checked',
    );
    return radio?.value ?? null;
  }
  async function discardWizard() {
    const wizard = realWizard();
    if (!wizard) throw new Error('wizard not open');
    // Cancel with a draft (the selection) asks for review; confirm the discard.
    document
      .querySelector<HTMLButtonElement>('[data-testid="wizard-cancel"]')
      ?.click();
    await render();
    document
      .querySelector<HTMLButtonElement>(
        '[data-testid="wizard-discard-confirm"]',
      )
      ?.click();
    await render();
  }

  it('keeps a different request pending while the wizard is open and applies it on close — never merely acknowledged', async () => {
    host.requested.set('openrouter');
    await render();
    expect(selectedProvider()).toBe('openrouter');
    expect(host.consumed).toEqual(['openrouter']);
    expect(host.requested()).toBe('');

    host.requested.set('requesty');
    await render();
    // The open draft for OpenRouter is not switched away, and B is still pending in the parent.
    expect(selectedProvider()).toBe('openrouter');
    expect(host.requested()).toBe('requesty');
    expect(host.consumed).toEqual(['openrouter']);

    await discardWizard();
    // Closing applies the pending request: the wizard reopens on Requesty and only then consumes it.
    expect(realWizard()).not.toBeNull();
    expect(selectedProvider()).toBe('requesty');
    expect(host.consumed).toEqual(['openrouter', 'requesty']);
    expect(host.requested()).toBe('');
  });

  it('opens again for a fresh request for the same provider, but not on an unrelated re-render', async () => {
    host.requested.set('openrouter');
    await render();
    expect(host.requested()).toBe('');
    await discardWizard();
    expect(realWizard()).toBeNull();

    // Unrelated re-render: nothing opens.
    state.refresh();
    state.commit.set({ ...idle });
    await render();
    expect(realWizard()).toBeNull();

    host.requested.set('openrouter');
    await render();
    expect(realWizard()).not.toBeNull();
    expect(selectedProvider()).toBe('openrouter');
    expect(host.consumed).toEqual(['openrouter', 'openrouter']);
  });
});

describe('ProvidersSettingsComponent named Claude accounts (P5 F5, D41)', () => {
  const account = (
    profileId: string,
    accountState: ProviderAccountState = 'signed-in',
  ): ProviderAccountSummary => ({
    profileId,
    label: `Account ${profileId}`,
    provider: 'claude',
    state: accountState,
    owner: 'unknown',
    revision: 1,
    activeRunCount: 0,
  });
  const accountsReady = (
    accounts: readonly ProviderAccountSummary[],
  ): ProviderAccountsView => ({
    status: 'ready',
    stale: false,
    error: null,
    snapshot: {
      provider: 'claude',
      workspaceRoot: 'workspace',
      revision: 3,
      accounts,
      selections: {
        main: { scope: 'main', selection: { kind: 'omitted' }, revision: 1 },
        lane: { scope: 'lane', selection: { kind: 'omitted' }, revision: 1 },
      },
    },
  });
  /** Two signed-in named accounts and one not signed in. */
  const TWO_SIGNED_IN = accountsReady([
    account('p-1'),
    account('p-2'),
    account('p-3', 'not-signed-in'),
  ]);
  const CHECKED_AT = '2026-10-26T10:00:00.000Z';
  const CONNECTED: ClaudeAmbientStatusView = {
    status: 'ready',
    localFailure: false,
    result: { state: 'connected', checkedAt: CHECKED_AT },
    transportTimeout: false,
  };
  const SIGNED_OUT: ClaudeAmbientStatusView = {
    status: 'ready',
    localFailure: false,
    result: { state: 'signed-out', checkedAt: CHECKED_AT },
    transportTimeout: false,
  };
  const UNKNOWN: ClaudeAmbientStatusView = {
    status: 'ready',
    localFailure: false,
    result: { state: 'unknown', checkedAt: CHECKED_AT, reason: 'timeout' },
    transportTimeout: false,
  };
  const IDLE: ClaudeAmbientStatusView = {
    status: 'idle',
    result: null,
    localFailure: false,
    transportTimeout: false,
  };
  const CHECKING: ClaudeAmbientStatusView = {
    ...CONNECTED,
    status: 'checking',
  };
  const TRANSPORT_FAILURE: ClaudeAmbientStatusView = {
    status: 'ready',
    result: null,
    localFailure: true,
    transportTimeout: false,
  };

  class AccountsFake {
    readonly view = signal<ProviderAccountsView>(TWO_SIGNED_IN);
    readonly state = jest.fn((_provider: 'claude') => this.view.asReadonly());
    readonly open = jest.fn(async (_provider: 'claude') => undefined);
    readonly refresh = jest.fn(async (_provider: 'claude') => undefined);
    // Read by the drawer's Accounts tab when the Sign-in route opens it (P6-A10).
    readonly operations = jest.fn((_provider: 'claude') =>
      signal({}).asReadonly(),
    );
    readonly fallbacks = jest.fn((_provider: 'claude') =>
      signal({}).asReadonly(),
    );
  }
  class AmbientFake {
    readonly view = signal<ClaudeAmbientStatusView>(CONNECTED);
    readonly read = jest.fn(async (_refresh: boolean) => undefined);
  }

  const claudeCli: ProvidersConnection = {
    id: 'claude-cli',
    name: 'Claude (subscription)',
    authMode: 'cli',
    configured: true,
    hasKey: false,
    custom: false,
    defaultsResolvable: true,
    accountLabel: null,
    tokenStale: false,
  };

  let fixture: ComponentFixture<ProvidersSettingsComponent>;
  let element: HTMLElement;
  let accounts: AccountsFake;
  let ambient: AmbientFake;
  let stateStub: StateStub;

  async function setup(
    isElectron: boolean,
    claude: ProvidersConnection = claudeCli,
    isRemoteClient = false,
    piSettings?: (
      action: PiSettingsAction,
    ) => PiSettingsResult | Promise<PiSettingsResult>,
  ) {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      writable: true,
      configurable: true,
      value: jest.fn(),
    });
    const state = new StateStub();
    stateStub = state;
    state.connections.set(ready([connection('first'), claude]));
    state.route.set(ready(route));
    accounts = new AccountsFake();
    ambient = new AmbientFake();
    const module = TestBed.configureTestingModule({
      imports: [ProvidersSettingsComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn(async (method: string, action: PiSettingsAction) =>
              method === 'provider:piSettings'
                ? piSettings
                  ? new RpcResult(true, await piSettings(action))
                  : piSettingsRead
                : new RpcResult(true, { models: [] }),
            ),
          },
        },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => !isRemoteClient,
            isElectron,
            isRemoteClient,
          },
        },
        { provide: ProviderAccountsStateService, useValue: accounts },
        { provide: ClaudeAmbientStatusService, useValue: ambient },
        SHELL_LOADER,
        SettingsSaveFeedbackService,
      ],
    });
    if (!piSettings)
      module.overrideComponent(ProvidersSettingsComponent, {
        remove: { imports: [ProviderSetupWizardComponent] },
        add: { imports: [WizardStub] },
      });
    await module.compileComponents();
    fixture = TestBed.createComponent(ProvidersSettingsComponent);
    element = document.body;
    await render();
  }
  afterEach(() => {
    fixture.destroy();
    TestBed.resetTestingModule();
  });
  async function render() {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }
  const card = (id: string) =>
    document.querySelector(
      `ptah-provider-connection-card[data-connection-id="${id}"]`,
    );
  const badge = (id = 'claude-cli') =>
    card(id)?.querySelector('[data-testid="connected-accounts-badge"]') ?? null;
  const badgeText = () => badge()?.textContent?.trim() ?? null;
  async function setAmbient(view: ClaudeAmbientStatusView) {
    ambient.view.set(view);
    await render();
  }
  async function openClaudeDrawer() {
    card('claude-cli')
      ?.querySelector<HTMLElement>(
        '[data-testid="provider-card-details-trigger"]',
      )
      ?.click();
    await render();
  }
  function drawerAccountsAvailable(): boolean {
    const drawer = fixture.debugElement.query(
      By.directive(ConnectionDetailDrawerComponent),
    );
    if (!drawer) throw new Error('No drawer');
    return drawer.injector
      .get(ConnectionDetailDrawerComponent)
      .accountsAvailable();
  }
  function closeDrawerFromFooter() {
    element
      .querySelector<HTMLButtonElement>(
        '[data-testid="connection-drawer-close"]',
      )
      ?.click();
    return render();
  }

  const ACCOUNTS_REQUEST: ProvidersSettingsDrawerRequest = {
    connection: 'claude-cli',
    tab: 'accounts',
  };
  const CODEX_REQUEST: ProvidersSettingsDrawerRequest = {
    providerId: 'openai-codex',
    tab: 'credentials',
  };
  const GEMINI_REQUEST: ProvidersSettingsDrawerRequest = {
    providerId: 'gemini-api',
    tab: 'credentials',
  };
  const openDrawer = () =>
    fixture.debugElement
      .query(By.directive(ConnectionDetailDrawerComponent))
      ?.injector.get(ConnectionDetailDrawerComponent) ?? null;
  async function requestDrawer(request: ProvidersSettingsDrawerRequest | null) {
    fixture.componentRef.setInput('requestedDrawer', request);
    await render();
  }

  describe('requestedDrawer (onboarding deep link, component 11)', () => {
    it('waits for connections, then opens signed-out Codex on Credentials and consumes on close', async () => {
      await setup(true);
      const codex: ProvidersConnection = {
        ...connection('openai-codex'),
        name: 'Codex (subscription)',
        authMode: 'oauth',
        hasKey: false,
      };
      stateStub.connections.set({ status: 'loading', data: null, error: null });
      await requestDrawer(CODEX_REQUEST);
      expect(openDrawer()).toBeNull();
      stateStub.connections.set(ready([claudeCli, codex]));
      await render();
      expect(openDrawer()?.connection()?.id).toBe('openai-codex');
      expect(openDrawer()?.initialTab()).toBe('credentials');
      const consumed = jest.fn();
      fixture.componentInstance.requestedDrawerConsumed.subscribe(consumed);
      await closeDrawerFromFooter();
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(openDrawer()).toBeNull();
      await render();
      expect(openDrawer()).toBeNull();
    });

    it('offers Connect Codex when its connection is missing', async () => {
      await setup(true);
      await requestDrawer(CODEX_REQUEST);
      const connect = document.querySelector<HTMLButtonElement>(
        '[data-testid="connect-codex"]',
      );
      expect(connect?.textContent).toContain('Connect Codex');
      connect?.click();
      await render();
      expect(
        fixture.debugElement
          .query(By.directive(WizardStub))
          .injector.get(WizardStub)
          .deepLinkProviderId(),
      ).toBe('openai-codex');
    });

    it('does not force a Codex drawer on a non-Electron host', async () => {
      await setup(false);
      stateStub.connections.set(ready([claudeCli, connection('openai-codex')]));
      await requestDrawer(CODEX_REQUEST);
      expect(openDrawer()).toBeNull();
    });
    it('in Electron, opens the Claude drawer on Accounts when connections are ready', async () => {
      await setup(true);
      expect(openDrawer()).toBeNull();
      await requestDrawer(ACCOUNTS_REQUEST);
      expect(openDrawer()?.connection()?.id).toBe('claude-cli');
      expect(openDrawer()?.initialTab()).toBe('accounts');
    });

    it('waits for the connection list and then opens exactly once', async () => {
      await setup(true);
      const claudeSetupReads = () =>
        stateStub.refreshConnectionSetup.mock.calls.filter(
          (call: unknown[]) => call[0] === 'claude-cli',
        ).length;
      const loaded = stateStub.connections().data;
      stateStub.connections.set({ status: 'loading', data: null, error: null });
      await requestDrawer(ACCOUNTS_REQUEST);
      expect(openDrawer()).toBeNull();
      stateStub.connections.set(ready(loaded ?? []));
      await render();
      expect(openDrawer()?.initialTab()).toBe('accounts');
      stateStub.connections.set(ready([...(loaded ?? [])]));
      await render();
      expect(claudeSetupReads()).toBe(1);
    });

    it('does not reopen after close while the request stays bound; clearing and setting it again does', async () => {
      await setup(true);
      await requestDrawer(ACCOUNTS_REQUEST);
      expect(openDrawer()?.connection()?.id).toBe('claude-cli');
      await closeDrawerFromFooter();
      expect(openDrawer()).toBeNull();
      stateStub.connections.set(
        ready([...(stateStub.connections().data ?? [])]),
      );
      await render();
      expect(openDrawer()).toBeNull();
      await requestDrawer(null);
      await requestDrawer({ ...ACCOUNTS_REQUEST });
      expect(openDrawer()?.connection()?.id).toBe('claude-cli');
      expect(openDrawer()?.initialTab()).toBe('accounts');
    });

    it('with the input absent, opens no drawer', async () => {
      await setup(true);
      await requestDrawer(null);
      expect(openDrawer()).toBeNull();
    });

    it('is a no-op when the loaded list has no Claude connection', async () => {
      await setup(true);
      stateStub.connections.set(ready([connection('first')]));
      await requestDrawer(ACCOUNTS_REQUEST);
      expect(openDrawer()).toBeNull();
    });

    it('on the inert host, opens nothing', async () => {
      await setup(false);
      await requestDrawer(ACCOUNTS_REQUEST);
      expect(openDrawer()).toBeNull();
    });

    it('in Electron, opens the Gemini API drawer on Credentials, consumes after opening, and hides Connect Codex', async () => {
      await setup(true);
      const gemini: ProvidersConnection = {
        ...connection('gemini-api'),
        name: 'Antigravity (API)',
        authMode: 'apiKey',
        hasKey: false,
      };
      const consumed = jest.fn(() => {
        fixture.componentRef.setInput('requestedDrawer', null);
      });
      fixture.componentInstance.requestedDrawerConsumed.subscribe(consumed);
      stateStub.connections.set({ status: 'loading', data: null, error: null });
      await requestDrawer(GEMINI_REQUEST);
      expect(openDrawer()).toBeNull();

      stateStub.connections.set(ready([claudeCli, gemini]));
      await render();
      expect(openDrawer()?.connection()?.id).toBe('gemini-api');
      expect(openDrawer()?.initialTab()).toBe('credentials');
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(
        document.querySelector('[data-testid="connect-codex"]'),
      ).toBeNull();

      await closeDrawerFromFooter();
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(openDrawer()).toBeNull();
    });

    it('in Electron, falls back to Connections and consumes when gemini-api is absent', async () => {
      await setup(true);
      const consumed = jest.fn(() => {
        fixture.componentRef.setInput('requestedDrawer', null);
      });
      fixture.componentInstance.requestedDrawerConsumed.subscribe(consumed);
      stateStub.connections.set(ready([claudeCli]));
      await requestDrawer(GEMINI_REQUEST);
      expect(openDrawer()).toBeNull();
      expect(consumed).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(
        document.querySelector('[data-focus="connections"]'),
      );
      expect(
        document.querySelector('[data-testid="connect-codex"]'),
      ).toBeNull();
    });

    it('does not open the Gemini API drawer on a non-Electron host', async () => {
      await setup(false);
      stateStub.connections.set(ready([claudeCli, connection('gemini-api')]));
      await requestDrawer(GEMINI_REQUEST);
      expect(openDrawer()).toBeNull();
    });
  });

  it.each([
    ['desktop', false],
    ['paired phone', true],
  ])('offers provider setup only on the desktop: %s', async (_host, remote) => {
    await setup(true, claudeCli, remote);
    const find = (id: string) =>
      element.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    expect(find('connect-provider') === null).toBe(remote);
    expect(find('connections-desktop-only') !== null).toBe(remote);
    // Reading stays: the filter and every connection's details.
    expect(find('connections-filter')).not.toBeNull();
    expect(find('provider-card-details-trigger')).not.toBeNull();
    if (remote)
      expect(find('connections-desktop-only')?.textContent).toContain(
        'desktop app',
      );
  });

  it.each([false, true])(
    'hides Pi from remote cards and catalog with Electron=%s',
    async (isElectron) => {
      await setup(isElectron, claudeCli, true);
      const pi = connection('ptah-pi');
      for (const configured of [false, true]) {
        stateStub.connections.set(ready([claudeCli, { ...pi, configured }]));
        await render();
        expect(card(pi.id)).toBeNull();
        expect(
          fixture.componentInstance['offeredProviderSessionIds'](),
        ).not.toContain(pi.id);
        expect(
          fixture.componentInstance['catalog']().map((entry) => entry.id),
        ).not.toContain(pi.id);
      }
    },
  );

  it.each(['Close', 'Escape'])(
    'refreshes the Pi card after a wizard save and closes with %s',
    async (dismiss) => {
      const pi = {
        ...connection('ptah-pi'),
        name: 'Pi',
        authMode: 'cli' as const,
        configured: false,
      };
      const state: PiSettingsResult = {
        supported: true,
        status: 'unconfigured',
        consent: false,
        sources: [
          { name: 'Studio', connectionId: 'studio', sourceId: 'unsloth-local' },
        ],
      };
      let finishSave!: () => void;
      const saving = new Promise<void>((resolve) => (finishSave = resolve));
      await setup(true, claudeCli, false, (action) => {
        if (action.action === 'models')
          return { ...state, models: [{ id: 'local', contextWindow: 8192 }] };
        if (action.action === 'save') {
          state.status = 'ready';
          state.choice = {
            ...action,
            outputLimit: 4096,
            sourceId: 'unsloth-local',
            promptProfile: 'small',
            toolProfile: 'coding',
          };
          return saving.then(() => state);
        }
        return state;
      });
      stateStub.connections.set(ready([pi]));
      stateStub.route.set(
        ready({
          ...route,
          providers: [{ id: pi.id, type: 'cli', status: 'not-installed' }],
        }),
      );
      stateStub.refreshRoute.mockImplementation(async () => {
        stateStub.route.set(
          ready({
            ...route,
            providers: [{ id: pi.id, type: 'cli', status: 'connected' }],
          }),
        );
        return undefined;
      });
      stateStub.refreshConnections.mockImplementation(async () => {
        stateStub.connections.set(
          ready([{ ...pi, configured: !!state.choice }]),
        );
        return undefined;
      });
      await render();
      expect(card(pi.id)?.textContent).toContain(
        PI_UNCONFIGURED_STATUS.signInHint,
      );
      element
        .querySelector<HTMLButtonElement>('[data-testid="connect-provider"]')
        ?.click();
      await render();
      element
        .querySelector<HTMLInputElement>(
          'input[name="wizard-provider"][value="ptah-pi"]',
        )
        ?.click();
      await render();
      element
        .querySelector<HTMLButtonElement>('[data-testid="wizard-continue"]')
        ?.click();
      await render();
      const form = element.querySelector('ptah-pi-settings');
      if (!form) throw Error('Missing Pi settings');
      const select = async (index: number, value: string) => {
        const selects = form.getElementsByTagName('select');
        for (let i = 0; i < 5 && !selects[index]; i++) await render();
        const control = selects[index];
        control.value = value;
        control.dispatchEvent(new Event('change'));
        await render();
      };
      const clickButton = async (label: string) => {
        const find = () =>
          Array.from(element.querySelectorAll('button')).find(
            (b) => b.textContent?.trim() === label && !b.disabled,
          );
        for (let i = 0; i < 5 && !find(); i++) await render();
        const button = find();
        if (!button) throw Error('Missing ' + label);
        button.click();
      };
      await select(0, 'studio');
      await clickButton('Load models');
      await render();
      await select(1, 'local');
      await clickButton('Save Pi model');
      await render();
      // The result of a running save must reach the form and the card.
      const step = element.querySelector<HTMLButtonElement>(
        '[data-testid="wizard-step-link"]',
      );
      expect(step?.disabled).toBe(true);
      step?.removeAttribute('disabled');
      step?.click();
      form.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await render();
      expect(element.querySelector('ptah-pi-settings')).toBe(form);
      finishSave();
      await render();
      await render();
      expect(step?.disabled).toBe(false);
      expect(state.choice?.model).toBe('local');
      expect(card(pi.id)).not.toBeNull();
      expect(card(pi.id)?.textContent).not.toContain(
        PI_UNCONFIGURED_STATUS.signInHint,
      );
      expect(stateStub.refreshRoute).toHaveBeenCalled();
      if (dismiss === 'Close') await clickButton('Close');
      else
        form.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      await render();
      expect(
        element.querySelector('[data-testid="wizard-discard-heading"]'),
      ).toBeNull();
      expect(element.querySelector('ptah-pi-settings')).toBeNull();
    },
  );

  describe('in Electron', () => {
    beforeEach(() => setup(true));
    it('does not mount Pi settings on the provider page', async () => {
      await render();
      expect(
        fixture.nativeElement.querySelector('ptah-pi-settings'),
      ).toBeNull();
      expect(card('ptah-pi')).toBeNull();
    });

    it('reads the route again when the first Pi model was saved in the drawer', async () => {
      const pi = {
        ...connection('ptah-pi'),
        name: 'Pi',
        authMode: 'cli' as const,
        hasKey: false,
      };
      stateStub.connections.set(ready([{ ...pi, configured: false }]));
      const route = stateStub.route();
      stateStub.route.set({
        ...route,
        data: route.data && {
          ...route.data,
          providers: [
            { ...route.data.providers[0], id: pi.id, status: 'not-installed' },
          ],
        },
      });
      await render();
      for (const configured of [false, true]) {
        stateStub.refreshRoute.mockClear();
        card(pi.id)
          ?.querySelector<HTMLButtonElement>(
            '[data-testid="provider-card-details-trigger"]',
          )
          ?.click();
        await render();
        stateStub.connections.set(ready([{ ...pi, configured }]));
        await closeDrawerFromFooter();
        await render();
        expect(stateStub.refreshRoute).toHaveBeenCalledTimes(
          configured ? 1 : 0,
        );
      }
    });

    it('opens the Pi model choice from its card before setup and again after removal', async () => {
      const pi = {
        ...connection('ptah-pi'),
        name: 'Pi',
        authMode: 'cli' as const,
        hasKey: false,
      };
      const triggers = ['provider-card-details-trigger', 'btn-setup'];
      for (const row of [
        PI_UNCONFIGURED_STATUS,
        PI_ON_STATUS,
        PI_UNCONFIGURED_STATUS,
      ]) {
        const configured =
          row.installed &&
          (row.authenticated || 'authenticationCheckedOnOpen' in row);
        stateStub.connections.set(ready([claudeCli, { ...pi, configured }]));
        await render();
        if (configured) continue;
        expect(card(pi.id)?.textContent).toContain(row.signInHint);
        expect(element.querySelector('ptah-pi-settings')).toBeNull();
        card(pi.id)
          ?.querySelector<HTMLButtonElement>(
            `[data-testid="${triggers.shift()}"]`,
          )
          ?.click();
        await render();
        const settings = element.querySelector('ptah-pi-settings');
        expect(settings).toBeTruthy();
        expect(settings?.querySelector('[role="switch"]')).toBeNull();
        stateStub.refreshConnections.mockClear();
        await closeDrawerFromFooter();
        expect(stateStub.refreshConnections).toHaveBeenCalledTimes(1);
      }
    });

    it('P6-A10: the popover "Sign in" closes it and opens the Claude drawer on Accounts; a card open is on Overview again', async () => {
      const reassign = document.querySelector<HTMLButtonElement>(
        '[data-testid="routing-node-main-agent"] [data-testid="routing-node-action"]',
      );
      reassign?.focus();
      reassign?.click();
      await render();
      const popover = fixture.debugElement
        .query(By.directive(MainAgentReassignPopoverComponent))
        .injector.get(MainAgentReassignPopoverComponent);
      expect(popover.open()).toBe(true);
      popover.accountSignInRequested.emit();
      await render();
      expect(popover.open()).toBe(false);
      const drawer = () =>
        fixture.debugElement
          .query(By.directive(ConnectionDetailDrawerComponent))
          .injector.get(ConnectionDetailDrawerComponent);
      expect(drawer().connection()?.id).toBe('claude-cli');
      expect(drawer().initialTab()).toBe('accounts');
      await closeDrawerFromFooter();
      expect(document.activeElement).toBe(reassign);
      const cardTrigger = card('claude-cli')?.querySelector<HTMLButtonElement>(
        '[data-testid="provider-card-details-trigger"]',
      );
      cardTrigger?.focus();
      await openClaudeDrawer();
      expect(drawer().connection()?.id).toBe('claude-cli');
      expect(drawer().initialTab()).toBe('overview');
      await closeDrawerFromFooter();
      expect(document.activeElement).toBe(cardTrigger);
    });

    it('no longer mounts the old Accounts section on the page', () => {
      expect(document.querySelector('ptah-accounts-section')).toBeNull();
    });

    it('reads the account list once and the cached ambient status (no forced probe) when the page shows', () => {
      expect(accounts.open).toHaveBeenCalledTimes(1);
      expect(accounts.open).toHaveBeenCalledWith('claude');
      expect(ambient.read).toHaveBeenCalledTimes(1);
      expect(ambient.read).toHaveBeenCalledWith(false);
      expect(accounts.refresh).not.toHaveBeenCalled();
    });

    it('shows the badge only on the Claude CLI card, with no account names', () => {
      expect(badgeText()).toBe('3 connected');
      expect(badge('first')).toBeNull();
      expect(
        document.querySelectorAll('[data-testid="connected-accounts-badge"]'),
      ).toHaveLength(1);
      expect(card('claude-cli')?.textContent).not.toContain('Account p-');
    });

    it.each<[string, ClaudeAmbientStatusView]>([
      ['idle', IDLE],
      ['checking', CHECKING],
      ['a transport failure', TRANSPORT_FAILURE],
      ['host unknown', UNKNOWN],
    ])(
      'hides the badge while the existing login is %s',
      async (_name, view) => {
        await setAmbient(view);
        expect(badge()).toBeNull();
      },
    );

    it('counts named accounts only when the existing login is signed out, and adds it when connected', async () => {
      await setAmbient(SIGNED_OUT);
      expect(badgeText()).toBe('2 connected');
      await setAmbient(CONNECTED);
      expect(badgeText()).toBe('3 connected');
    });

    it('hides at 0 connected', async () => {
      accounts.view.set(accountsReady([account('p-3', 'not-signed-in')]));
      await setAmbient(SIGNED_OUT);
      expect(badge()).toBeNull();
    });

    it('hides while the account list loads or refreshes, after it fails and while it is stale', async () => {
      accounts.view.set({
        status: 'loading',
        snapshot: null,
        stale: false,
        error: null,
      });
      await render();
      expect(badge()).toBeNull();
      accounts.view.set({ ...TWO_SIGNED_IN, status: 'loading' });
      await render();
      expect(badge()).toBeNull();
      accounts.view.set({ ...TWO_SIGNED_IN, status: 'error', snapshot: null });
      await render();
      expect(badge()).toBeNull();
      accounts.view.set({ ...TWO_SIGNED_IN, stale: true });
      await render();
      expect(badge()).toBeNull();
    });

    it('recovers after an ambient failure when a connected reply arrives', async () => {
      await setAmbient(TRANSPORT_FAILURE);
      expect(badge()).toBeNull();
      await setAmbient(CONNECTED);
      expect(badgeText()).toBe('3 connected');
    });

    it('follows a pushed account snapshot that signs one account out', async () => {
      expect(badgeText()).toBe('3 connected');
      accounts.view.set(
        accountsReady([
          account('p-1'),
          account('p-2', 'signed-out'),
          account('p-3', 'not-signed-in'),
        ]),
      );
      await render();
      expect(badgeText()).toBe('2 connected');
    });

    it('passes accountsAvailable to the drawer and refreshes both reads when the drawer closes', async () => {
      await openClaudeDrawer();
      expect(drawerAccountsAvailable()).toBe(true);
      expect(accounts.refresh).not.toHaveBeenCalled();

      await closeDrawerFromFooter();
      expect(
        document.querySelector('[data-testid="connection-detail-drawer"]'),
      ).toBeNull();
      expect(accounts.refresh).toHaveBeenCalledTimes(1);
      expect(accounts.refresh).toHaveBeenCalledWith('claude');
      expect(ambient.read).toHaveBeenCalledTimes(2);
      expect(ambient.read).toHaveBeenLastCalledWith(false);
    });
  });

  describe('outside Electron (inert host)', () => {
    beforeEach(() => setup(false));

    it('makes no account reads, shows no badge and keeps the drawer Accounts tab off', async () => {
      expect(accounts.open).not.toHaveBeenCalled();
      expect(accounts.state).not.toHaveBeenCalled();
      expect(ambient.read).not.toHaveBeenCalled();
      expect(badge()).toBeNull();

      await openClaudeDrawer();
      expect(drawerAccountsAvailable()).toBe(false);
      await closeDrawerFromFooter();
      expect(accounts.refresh).not.toHaveBeenCalled();
      expect(ambient.read).not.toHaveBeenCalled();
    });
  });

  // P5 review F3: Accounts are reachable only through the Claude card, whose `configured` follows the installed CLI.
  describe('with the Claude CLI not installed and another provider selected', () => {
    const claudeMissing: ProvidersConnection = {
      ...claudeCli,
      configured: false,
    };

    it('keeps the Claude card on the page in Electron, so Manage → Accounts stays reachable', async () => {
      await setup(true, claudeMissing);
      expect(card('first')).not.toBeNull();
      expect(card('claude-cli')).not.toBeNull();

      await openClaudeDrawer();
      expect(drawerAccountsAvailable()).toBe(true);
    });

    it('keeps the Claude card on the page when accounts are unavailable, as the pair partner (design §4.1)', async () => {
      await setup(false, claudeMissing);
      expect(card('first')).not.toBeNull();
      expect(card('claude-cli')).not.toBeNull();
    });
  });

  describe('on a remote client with skipped Enhancement preference read', () => {
    it('completes Used by on cards and in the drawer as partial without permanent Loading', async () => {
      await setup(true, claudeCli, true);
      stateStub.enhancement.set(unloaded());
      stateStub.memory.set(ready({ curatorProvider: '' }));
      await render();

      const countText = card('first')
        ?.querySelector('[data-testid="used-by-count"]')
        ?.textContent?.trim();
      expect(countText).toBe('Used by 2 (partial)');
      const usedFor = card('first')
        ?.querySelector('[data-testid="used-for"]')
        ?.textContent?.trim();
      expect(usedFor).toContain('Main agent');
      expect(usedFor).toContain('Memory curator');
      expect(usedFor).not.toContain('Enhancement');

      card('first')
        ?.querySelector<HTMLElement>(
          '[data-testid="provider-card-details-trigger"]',
        )
        ?.click();
      await render();
      expect(
        document.querySelector('[data-testid="connection-used-by-loading"]'),
      ).toBeNull();
      expect(
        document.querySelector('[data-testid="connection-used-by-error"]'),
      ).toBeNull();
      expect(
        document
          .querySelector('[data-testid="connection-used-by-count"]')
          ?.textContent?.trim(),
      ).toBe('2 known routes');
      expect(
        document.querySelector('[data-used-by="memory-curator"]'),
      ).not.toBeNull();
      expect(document.querySelector('[data-used-by="enhancement"]')).toBeNull();
      expect(
        document.querySelector('[data-testid="connection-used-by-partial"]')
          ?.textContent,
      ).toContain('Enhancement is not shown');
      expect(
        document.querySelector('[data-testid="connection-follows-main"]'),
      ).not.toBeNull();
    });
  });
});
