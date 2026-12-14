import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  AppStateManager, AuthStateService, ClaudeAmbientStatusService, ProviderAccountsStateService, ProvidersSettingsStateService,
  credentialLabels, type ProvidersConnection,
} from '@ptah-extension/core';
import { NativeDrawerComponent, PROVIDER_MODELS_LOADER, ProviderMarkComponent } from '@ptah-extension/ui';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { ConnectionDetailDrawerComponent } from './connection-detail-drawer.component';
import { CredentialsTabComponent } from './connection-drawer/credentials-tab.component';
import { connectionInitials, resolveGeminiApiCardState, siblingKeyHint, type CodexApiCardInput } from './provider-connection-card.state';

const connection = (overrides: Partial<ProvidersConnection>): ProvidersConnection => ({
  id: 'z-ai', name: 'Z.AI', authMode: 'apiKey', hasKey: true, configured: true, custom: false,
  defaultsResolvable: true, accountLabel: null, tokenStale: false, ...overrides,
});
const Z_AI = connection({});
const SOVEREIGNEG = connection({ id: 'sovereigneg', name: 'sovereigneg', custom: true });
const CLAUDE_CLI = connection({ id: 'claude-cli', name: 'Claude (subscription)', authMode: 'cli', hasKey: false });

const verify = jest.fn(async (params: { probeId: string }) => ({ probeId: params.probeId, outcome: 'verified' as const,
  reason: null, detail: null, latencyMs: 50, modelUsed: null, checkedAt: '2026-09-30T10:00:00Z' }));

describe('ConnectionDetailDrawerComponent', () => {
  let fixture: ComponentFixture<ConnectionDetailDrawerComponent>;
  const connections = signal({ status: 'ready' });
  const outcome = signal<{ result: CodexApiCardInput['command'] } | null>(null);

  beforeEach(() => {
    connections.set({ status: 'ready' });
    outcome.set(null);
    TestBed.configureTestingModule({
      imports: [ConnectionDetailDrawerComponent],
      providers: [
        { provide: AppStateManager, useValue: { requestSettingsTab: jest.fn() } },
        { provide: AuthStateService, useValue: { codexCommandOutcome: outcome } },
        // Read by the Models & Tiers and Advanced tabs.
        { provide: ProvidersSettingsStateService, useValue: {
          connections,
          tiers: signal({ status: 'unloaded', data: null, error: null }),
          commit: signal({ status: 'idle', saved: [], unsaved: [], unconfirmed: [], refreshFailed: false, message: null }),
          reviewContext: () => ({ scopeKey: 'workspace', activePath: '/workspace' }),
          refreshTiers: jest.fn(async () => undefined),
          customEntry: () => ({ id: 'sovereigneg', name: 'sovereigneg', baseUrl: 'https://gateway.example/v1', lane: 'openai',
            modelsEndpoint: null, helpUrl: '', pricing: null }),
        } },
        SettingsSaveFeedbackService,
        // Read by the Accounts tab.
        { provide: ProviderAccountsStateService, useValue: {
          state: () => signal({ status: 'loading', snapshot: null, stale: false, error: null }),
          operations: () => signal({}), fallbacks: () => signal({}),
          open: jest.fn(async () => undefined), refresh: jest.fn(async () => undefined),
        } },
        { provide: ClaudeAmbientStatusService, useValue: {
          view: signal({ status: 'idle', result: null, localFailure: false }), read: jest.fn(async () => undefined),
        } },
        { provide: PROVIDER_MODELS_LOADER, useValue: { listModels: jest.fn().mockResolvedValue({ models: [], totalCount: 0 }) } },
      ],
    });
    fixture = TestBed.createComponent(ConnectionDetailDrawerComponent);
    fixture.componentRef.setInput('verifyDraftConnection', verify);
    fixture.componentRef.setInput('cancelDraftVerification', jest.fn(async () => ({ cancelled: true })));
  });
  afterEach(() => { fixture.destroy(); TestBed.resetTestingModule(); });

  /** Queries the attached CDK drawer, with the dialog container for role and dismissal checks. */
  const root = (): HTMLElement => {
    const drawer = fixture.debugElement.query(By.directive(NativeDrawerComponent))
      ?.componentInstance as NativeDrawerComponent | undefined;
    return drawer?.panel()?.nativeElement ?? (fixture.nativeElement as HTMLElement);
  };
  const query = (selector: string) =>
    root().querySelector<HTMLElement>(selector) ??
    document.querySelector<HTMLElement>(selector);
  const byTestId = (id: string) => query(`[data-testid="${id}"]`);
  const markProviderId = () => {
    const mark = fixture.debugElement.query(By.directive(ProviderMarkComponent));
    return (mark?.componentInstance as ProviderMarkComponent | undefined)?.providerId();
  };
  const tabLabels = () => Array.from(root().querySelectorAll('[role="tab"]'))
    .map((tab) => tab.textContent?.trim());
  function render(inputs: Record<string, unknown>) {
    for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
    fixture.detectChanges();
  }
  function selectTab(label: string) {
    Array.from(root().querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.trim() === label)?.click();
    fixture.detectChanges();
  }

  describe('Codex Overview', () => {
    const codexHome = { homeAccount: 'apiKey', installed: true, revision: 3, busy: false,
      ptahActivated: true, activeAccountConfirmed: false } as const;
    const api = connection({ id: 'codex-api', codexHome, runtimeInstalled: true, keyHint: 'SENTINEL' });
    const text = (id: string) => byTestId(id)?.textContent?.trim();

    it('requires matching check evidence and reacts to the latest activation outcome', () => {
      const lastCheck = { status: 'verified', reason: null, latencyMs: 20, checkedAt: new Date().toISOString(), codexHome };
      const check = { revision: 3, checking: false, lastCheck };
      render({ connection: api, lastCheck, codexCheck: { ...check, revision: 2 } });
      expect(text('connection-status')).toBe('Not checked');
      render({ codexCheck: check });
      expect(text('connection-status')).toBe('Connected');
      expect(byTestId('connection-credential')).toBeNull();
      expect(text('connection-native-last-check')).toContain('Checked');
      expect(root().textContent).not.toContain('SENTINEL');
      outcome.set({ result: { codexHome, activation: 'failed' } });
      fixture.detectChanges();
      expect(text('connection-status')).toBe('Activation failed');
      render({ connection: { ...api, codexHome: { ...codexHome, busy: true } } });
      expect(text('connection-status')).toBe('Switching home…');
    });

    it.each<[NonNullable<ProvidersConnection['codexHome']>['homeAccount'], string]>([
      ['signedOut', 'Codex home is signed out'],
      ['apiKey', 'Home uses another API account'],
      ['chatgpt', 'Home signed in with ChatGPT'],
    ])('omits the subtitle when the saved Codex key is inactive under %s', (homeAccount, lastCheck) => {
      render({ connection: { ...api, codexHome: { ...codexHome, homeAccount, ptahActivated: false } } });
      expect(text('connection-native-last-check')).toBe(lastCheck);
      expect(byTestId('connection-drawer-subtitle')).toBeNull();
      selectTab('Models & Tiers');
      expect(byTestId('connection-drawer-subtitle')).toBeNull();
    });

    it('shows O1 only as a link to the separate API connection', () => {
      const home = { ...codexHome, homeAccount: 'chatgpt', ptahActivated: false } as const;
      const chat = connection({ id: 'openai-codex', authMode: 'cli', hasKey: false, codexHome: home });
      const hint = siblingKeyHint({ connectionId: chat.id, sibling: { ...api, codexHome: home },
        usedBy: [{ kind: 'main-agent' }] });
      const open = jest.fn();
      fixture.componentInstance.openSiblingRequested.subscribe(open);
      render({ connection: chat, siblingKeyHint: hint });
      expect(text('sibling-hint-alert')).toContain('uses your ChatGPT sign-in and never bills the key');
      expect(byTestId('connection-native-last-check')).toBeNull();
      byTestId('sibling-hint-open')?.click();
      expect(open).toHaveBeenCalledWith('codex-api');
      render({ siblingKeyHint: null });
      expect(byTestId('sibling-hint-alert')).toBeNull();
    });
  });

  describe('Gemini API and Antigravity', () => {
    const gemini = connection({ id: 'gemini-api', name: 'Antigravity (API)', runtimeInstalled: true, keyHint: 'sentinel-hint' });
    const antigravity = connection({ id: 'antigravity-cli', name: 'Antigravity (subscription)', authMode: 'cli', hasKey: false });
    const text = (id: string) => byTestId(id)?.textContent?.trim();

    it('shows only API tabs, native check details, billing and a link to Antigravity', () => {
      const open = jest.fn();
      fixture.componentInstance.openSiblingRequested.subscribe(open);
      const now = Date.now();
      const lastCheck = {
        status: 'failed', reason: 'credential-rejected', latencyMs: null, checkedAt: new Date(now).toISOString(),
      } as const;
      const native = resolveGeminiApiCardState({
        hostSupported: true, runtimeInstalled: true, keyStatus: 'saved', keyHint: 'sentinel-hint',
        lastCheck, checking: false, isDriver: false, usedByCount: null, now,
      });
      render({ connection: gemini, lastCheck });
      expect(tabLabels()).toEqual(['Overview & Used By', 'Credentials', 'Models & Tiers']);
      expect(text('connection-status')).toBe(native.statusText);
      expect(text('connection-credential')).toBe('sentinel-hint');
      expect(text('connection-drawer-subtitle')).toBe('Key saved on this machine');
      expect(text('connection-native-last-check')).toBe(native.lastCheck);
      const labels = credentialLabels('gemini-api');
      expect(text('connection-auth-mode')).toBe(labels?.authMode);
      expect(text('connection-billing')).toBe(labels?.billing);
      expect(text('connection-open-sibling')).toBe('Open Antigravity (subscription)');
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

    it.each(['unreadable', 'unavailable'])('retries the %s key read without probing Gemini', (state) => {
      const retry = jest.fn();
      const check = jest.fn();
      fixture.componentInstance.keyRetryRequested.subscribe(retry);
      fixture.componentInstance.checkConnectionRequested.subscribe(check);
      if (state === 'unavailable') connections.set({ status: 'error' });
      render({ connection: state === 'unreadable' ? { ...gemini, keyUnreadable: true } : gemini });
      expect(text('connection-check')).toBe('Retry check');
      byTestId('connection-check')?.click();
      expect(retry).toHaveBeenCalledTimes(1);
      expect(check).not.toHaveBeenCalled();
    });

    it.each(['Overview & Used By', 'Credentials'])('opens Antigravity (API) from one Antigravity alert on %s', (initial) => {
      const open = jest.fn();
      fixture.componentInstance.openSiblingRequested.subscribe(open);
      render({
        connection: antigravity, initialTab: initial === 'Credentials' ? 'credentials' : 'overview',
        siblingKeyHint: { providerLabel: 'Antigravity (API)', targetId: 'gemini-api' },
      });
      expect(query('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe(initial);
      expect(text('sibling-hint-alert')?.replace(/\s+/g, ' ')).toContain(
        'Gemini API key saved. Antigravity (subscription) uses your CLI sign-in and never bills the key. ' +
        'To bill the key, choose Antigravity (API) for the main agent or a role.',
      );
      if (initial === 'Credentials') {
        const tab: CredentialsTabComponent = fixture.debugElement.query(By.directive(CredentialsTabComponent)).componentInstance;
        expect(tab.showingSiblingHint()).toBe(true);
        expect(byTestId('sibling-hint-pointer')).toBeNull();
      }
      expect(root().querySelectorAll('[data-testid="sibling-hint-open"]')).toHaveLength(1);
      expect(text('sibling-hint-open')).toBe('Open Antigravity (API)');
      byTestId('sibling-hint-open')?.click();
      expect(open).toHaveBeenCalledWith('gemini-api');
    });

    it('keeps only the Credentials pointer when Antigravity has no sibling hint', () => {
      render({ connection: antigravity });
      expect(byTestId('sibling-hint-alert')).toBeNull();
      selectTab('Credentials');
      expect(byTestId('sibling-hint-alert')).toBeNull();
      expect(byTestId('sibling-hint-pointer')).not.toBeNull();
    });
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
    expect(query('[role="dialog"]')?.getAttribute('aria-label')).toBe('Z.AI connection details');
    expect(byTestId('connection-drawer-title')?.textContent?.trim()).toBe('Z.AI');
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Key saved on this machine');
    expect(byTestId('connection-drawer-mark')).not.toBeNull();
    expect(markProviderId()).toBe('z-ai');
    expect(query('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('Overview & Used By');
    expect(byTestId('connection-overview')).not.toBeNull();
    expect(byTestId('connection-overview')?.closest('.ptah-motion-panel')).not.toBeNull();
  });

  it.each([
    { current: { ...CLAUDE_CLI, name: 'Claude' }, title: 'Claude (subscription)' },
    { current: connection({ id: 'anthropic', name: 'Claude' }), title: 'Claude (API)' },
  ])('shows the Anthropic mark and full standalone title for $title', ({ current, title }) => {
    render({ connection: current });
    expect(byTestId('connection-drawer-mark')).not.toBeNull();
    expect(markProviderId()).toBe('anthropic');
    expect(byTestId('connection-drawer-avatar')).toBeNull();
    expect(byTestId('connection-drawer-title')?.textContent?.trim()).toBe(title);
    expect(query('[role="dialog"]')?.getAttribute('aria-label')).toBe(`${title} connection details`);
  });

  it.each([
    ['codex-api', 'openai-codex'],
    ['gemini-api', 'antigravity-cli'],
  ])('shows the paired mark for %s', (id, markId) => {
    render({ connection: connection({ id }) });
    expect(byTestId('connection-drawer-mark')).not.toBeNull();
    expect(markProviderId()).toBe(markId);
    expect(byTestId('connection-drawer-avatar')).toBeNull();
  });

  it.each([
    { current: SOVEREIGNEG, initials: 'SO' },
    { current: connection({ id: 'sakana', name: 'Sakana' }), initials: 'SA' },
    { current: connection({ id: 'openai', name: 'OpenAI gateway', custom: true }), initials: 'OG' },
  ])('shows the initials fallback for $current.id', ({ current, initials }) => {
    render({ connection: current });
    expect(byTestId('connection-drawer-mark')).toBeNull();
    expect(byTestId('connection-drawer-avatar')?.textContent?.trim()).toBe(initials);
    expect(byTestId('connection-drawer-avatar')?.className).toContain('text-base-content');
  });

  it('keeps tab bodies inside the stage with direction from tab order', () => {
    render({ connection: SOVEREIGNEG });
    const stage = query('.ptah-motion-stage');
    expect(stage).not.toBeNull();
    selectTab('Credentials');
    expect(stage?.getAttribute('data-motion-dir')).toBe('forward');
    expect(query('ptah-connection-credentials-tab')?.closest('.ptah-motion-panel')).not.toBeNull();
    expect(stage?.classList.contains('px-2')).toBe(false);
    expect(stage?.querySelector(':scope > .ptah-motion-panel')?.classList.contains('px-2')).toBe(true);
    expect(stage?.querySelector(':scope > .ptah-motion-panel')?.classList.contains('pt-4')).toBe(true);
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(1);
    selectTab('Overview & Used By');
    expect(stage?.getAttribute('data-motion-dir')).toBe('back');
    expect(stage?.querySelectorAll(':scope > .ptah-motion-panel')).toHaveLength(1);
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
        const panel = query('[data-testid="native-tabpanel"] > .ptah-motion-panel');
        expect(panel).not.toBeNull();
        expect(panel?.parentElement?.classList.contains('ptah-motion-stage')).toBe(true);
        expect(panel?.classList.contains('px-2')).toBe(true);
        expect(panel?.classList.contains('pt-4')).toBe(true);
      }
    }
  });

  it.each([
    ['an API-key connection', Z_AI, ['Overview & Used By', 'Credentials', 'Models & Tiers']],
    ['the Claude CLI subscription', CLAUDE_CLI, ['Overview & Used By', 'Credentials', 'Models & Tiers']],
    ['a custom endpoint', SOVEREIGNEG, ['Overview & Used By', 'Credentials', 'Models & Tiers', 'Advanced']],
  ])('renders only the tabs that apply to %s', (_name, value, labels) => {
    render({ connection: value });
    expect(tabLabels()).toEqual(labels);
  });

  it('is per connection: mode and credential copy follow the connection, not Claude', () => {
    render({ connection: CLAUDE_CLI });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe('CLI sign-in');
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe('Managed by the Claude CLI');
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Claude CLI');
    render({ connection: connection({ id: 'kimi-cli', name: 'Kimi Code', authMode: 'cli', hasKey: false }) });
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe('Managed by the Kimi Code CLI');
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Kimi Code CLI');
    render({ connection: SOVEREIGNEG });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe('API key (custom endpoint)');
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe('Stored on this machine');
    render({ connection: connection({ id: 'keyless', name: 'keyless', custom: true, hasKey: false }) });
    expect(byTestId('connection-auth-mode')?.textContent?.trim()).toBe('Custom endpoint');
  });

  it('an OAuth connection without a fallback key (Codex) shows no key hint on Overview', () => {
    render({ connection: connection({ id: 'openai-codex', name: 'Codex (subscription)', authMode: 'oauth', keyHint: '•••• 8f21' }) });
    expect(byTestId('connection-key-hint')).toBeNull();
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')).toBeNull();
  });

  it('shows missing generic API key copy only in the slot whose status needs it', () => {
    render({ connection: connection({ hasKey: false }), status: 'needs-key' });
    expect(byTestId('connection-status')?.textContent?.trim()).toBe('Needs API key');
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')).toBeNull();

    render({ status: 'check-failed' });
    expect(byTestId('connection-drawer-subtitle')).toBeNull();
    expect(byTestId('connection-credential-storage')?.textContent?.trim()).toBe('No key saved');
    expect(root().textContent?.match(/No key saved/g)).toHaveLength(1);
  });

  it('an unreadable stored key (final review M-6) reads as unknown on Overview and Credentials, never "No key stored", and Retry re-reads', () => {
    const unreadable = connection({ hasKey: false, keyUnreadable: true });
    render({ connection: unreadable });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Saved key unreadable');
    expect(byTestId('connection-credential-storage')).toBeNull();
    expect(root().textContent?.match(/Saved key unreadable/g)).toHaveLength(1);
    selectTab('Credentials');
    expect(byTestId('credentials-key-unreadable')?.textContent?.trim()).toBe('Could not read the stored key.');
    const all = root().textContent ?? '';
    for (const wording of ['No key stored', 'No key saved', 'Not set', 'Add API key', 'Add key']) expect(all).not.toContain(wording);
    const retried = jest.fn();
    fixture.componentInstance.keyRetryRequested.subscribe(retried);
    byTestId('credentials-key-unreadable-retry')?.click();
    expect(retried).toHaveBeenCalledTimes(1);
  });

  it("names a custom endpoint's protocol only when the state knows it", () => {
    render({ connection: SOVEREIGNEG });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Custom gateway');
    render({ customProtocol: 'openai' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Custom gateway · OpenAI-compatible');
    render({ customProtocol: 'anthropic' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Custom gateway · Anthropic-compatible');
    // Host data outside the type (a future protocol) never renders as "undefined".
    render({ customProtocol: 'grpc' });
    expect(byTestId('connection-drawer-subtitle')?.textContent?.trim()).toBe('Custom gateway');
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
      const buttons = Array.from(query('[drawer-footer]')?.querySelectorAll('button') ?? []);
      expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Close', 'Edit in setup']);
      expect(byTestId('connection-setup-copy')?.textContent).toContain('in setup');
    }
    byTestId('connection-edit-in-setup')?.click();
    expect(setup).toHaveBeenCalledWith('sovereigneg');
  });

  it.each([
    ['an API-key connection', Z_AI],
    ['the Claude CLI subscription', CLAUDE_CLI],
  ])('Credentials of %s holds every credential path: the tab body, no setup fallback', (_name, value) => {
    render({ connection: value, canEdit: true });
    selectTab('Credentials');
    expect(byTestId('connection-credentials')).not.toBeNull();
    expect(byTestId('connection-edit-in-setup')).toBeNull();
    const buttons = Array.from(query('[drawer-footer]')?.querySelectorAll('button') ?? []);
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Close']);
  });

  it('relays the Credentials tab requests', () => {
    const deleted = jest.fn();
    fixture.componentInstance.deleteKeyRequested.subscribe(deleted);
    render({ connection: Z_AI });
    selectTab('Credentials');
    byTestId('credentials-delete')?.click(); fixture.detectChanges();
    byTestId('credentials-delete-confirm-button')?.click();
    expect(deleted).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an API-key connection', Z_AI],
    ['the Claude CLI subscription', CLAUDE_CLI],
  ])('Models & Tiers of %s holds every tier edit: the tab body, no setup fallback', (_name, value) => {
    render({ connection: value, canEdit: true });
    selectTab('Models & Tiers');
    expect(byTestId('connection-models')).not.toBeNull();
    expect(byTestId('connection-edit-in-setup')).toBeNull();
  });

  it('mounts the Advanced tab for a custom gateway, with its driver state', () => {
    render({ connection: SOVEREIGNEG, isDriver: true });
    selectTab('Advanced');
    expect(byTestId('connection-advanced')).not.toBeNull();
    expect(byTestId('advanced-delete-blocked')?.textContent?.trim()).toBe('Switch the main agent first.');
  });

  it('Edit in setup is disabled while setup cannot start', () => {
    render({ connection: SOVEREIGNEG, canEdit: false });
    selectTab('Advanced');
    expect((byTestId('connection-edit-in-setup') as HTMLButtonElement).disabled).toBe(true);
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
    query('[role="dialog"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    byTestId('native-drawer-close')?.click();
    expect(closed).toHaveBeenCalledTimes(3);
  });

  // The role link focuses a section on the same Providers page, behind this modal drawer: the drawer closes.
  it('requests closure when the Overview role link opens its deep link', () => {
    const closed = jest.fn();
    fixture.componentInstance.closed.subscribe(closed);
    render({ connection: Z_AI });
    const overview = fixture.debugElement.query((node) => node.name === 'ptah-connection-overview-tab');
    overview.triggerEventHandler('roleLinkOpened');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('opening another connection starts again on Overview, and a stale tab falls back to Overview', () => {
    render({ connection: SOVEREIGNEG });
    selectTab('Advanced');
    expect(query('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('Advanced');
    render({ connection: Z_AI });
    expect(query('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('Overview & Used By');
  });

  describe('Accounts tab', () => {
    it('keeps named Claude accounts out of the Copilot drawer on Electron', () => {
      render({
        connection: connection({ id: 'copilot-cli', name: 'GitHub Copilot', authMode: 'cli' }),
        accountsAvailable: true,
      });
      expect(tabLabels()).toEqual(['Overview & Used By', 'Credentials', 'Models & Tiers']);
    });

    it('is absent when the host does not serve named accounts', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: false });
      expect(tabLabels()).not.toContain('Accounts');
    });

    it('is second for the Claude subscription when available, and absent for other kinds', () => {
      render({ connection: CLAUDE_CLI, accountsAvailable: true });
      expect(tabLabels()).toEqual(['Overview & Used By', 'Accounts', 'Credentials', 'Models & Tiers']);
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
      expect(query('[role="tab"][aria-selected="true"]')?.textContent?.trim()).toBe('Overview & Used By');
      expect(query('ptah-accounts-tab')).toBeNull();
    });

    describe('initialTab', () => {
      const selectedTab = () => query('[role="tab"][aria-selected="true"]')?.textContent?.trim();

      it('opens on Accounts for the Claude subscription when requested and available', () => {
        render({ initialTab: 'accounts', connection: CLAUDE_CLI, accountsAvailable: true });
        expect(selectedTab()).toBe('Accounts');
        expect(query('ptah-accounts-tab')).not.toBeNull();
      });

      it('opens on Overview without it', () => {
        render({ connection: CLAUDE_CLI, accountsAvailable: true });
        expect(selectedTab()).toBe('Overview & Used By');
        expect(query('ptah-accounts-tab')).toBeNull();
      });

      it('falls back to Overview when the requested tab is not shown (inert host or another kind)', () => {
        render({ initialTab: 'accounts', connection: CLAUDE_CLI, accountsAvailable: false });
        expect(selectedTab()).toBe('Overview & Used By');
        expect(query('ptah-accounts-tab')).toBeNull();
        render({ connection: Z_AI, accountsAvailable: true });
        expect(selectedTab()).toBe('Overview & Used By');
      });

      it('re-applies the requested tab when the connection changes', () => {
        render({ initialTab: 'accounts', connection: CLAUDE_CLI, accountsAvailable: true });
        selectTab('Credentials');
        expect(selectedTab()).toBe('Credentials');
        render({ connection: Z_AI });
        expect(selectedTab()).toBe('Overview & Used By');
        render({ connection: CLAUDE_CLI });
        expect(selectedTab()).toBe('Accounts');
      });

      it('opens on Overview again once the request is cleared', () => {
        render({ initialTab: 'accounts', connection: CLAUDE_CLI, accountsAvailable: true });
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
    expect(byTestId('connection-used-by-empty')?.textContent).toContain('Not used yet');
    render({ usageComplete: false });
    expect(byTestId('connection-used-by-loading')?.getAttribute('aria-busy')).toBe('true');
  });
});
