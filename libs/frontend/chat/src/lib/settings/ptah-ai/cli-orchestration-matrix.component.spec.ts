import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  ClaudeAmbientStatusService,
  CliSetupService,
  ClaudeRpcService,
  ProviderAccountsStateService,
  ProvidersSettingsStateService,
  VSCodeService,
  type ClaudeAmbientStatusView,
  type ProviderAccountsView,
  type ProvidersCliModels,
  type ProvidersCliTest,
  type ProvidersOrchestration,
  type ProvidersSettingsCommit,
  type ProvidersSettingsSection,
} from '@ptah-extension/core';
import { PROVIDER_MODELS_LOADER } from '@ptah-extension/ui';
import type {
  CliAdapterManifest,
  CliDetectionResult,
  CliInstallState,
  CliSetupProviderId,
  PtahCliSummary,
} from '@ptah-extension/shared';
import { SettingsSaveFeedbackService } from '../feedback/settings-save-feedback.service';
import { CliOrchestrationMatrixComponent } from './cli-orchestration-matrix.component';

const ready = <T>(data: T): ProvidersSettingsSection<T> => ({
  status: 'ready',
  data,
  error: null,
});
const unloaded = <T>(): ProvidersSettingsSection<T> => ({
  status: 'unloaded',
  data: null,
  error: null,
});
const idle: ProvidersSettingsCommit = {
  status: 'idle',
  saved: [],
  unsaved: [],
  unconfirmed: [],
  refreshFailed: false,
  message: null,
};
const CONTEXT = { scopeKey: 'workspace', activePath: '/ws' };
const laneSupported = { state: 'supported' as const };
const laneManifest: CliAdapterManifest = {
  messaging: {
    steer: laneSupported,
    interrupt: laneSupported,
    continuation: laneSupported,
    resume: laneSupported,
  },
  roleChannel: 'task-prompt',
  permissionModes: {
    plan: { ...laneSupported, networkModes: ['deny'] },
    'auto-edit': { ...laneSupported, networkModes: ['deny', 'allow'] },
    yolo: { ...laneSupported, networkModes: ['allow'] },
  },
  networkModes: { deny: laneSupported, allow: laneSupported },
  mcp: laneSupported,
  limitReader: { state: 'no-reliable-source' },
};

const detected = (
  cli: CliDetectionResult['cli'],
  installed: boolean,
  extra: Partial<CliDetectionResult> = {},
): CliDetectionResult => ({ cli, installed, messagingMode: 'none', ...extra });

/** The prototype data set (BRIEF), minus the quota state (D11). */
const ORCHESTRATION: ProvidersOrchestration = {
  detectedClis: [
    detected('codex', true, { version: '1.4.0' }),
    detected('copilot', true, { version: '0.9.2' }),
    detected('cursor', false),
    detected('antigravity', true, { version: '2.1.0' }),
    detected('opencode', true, { version: '0.6.0' }),
    detected('pi', false),
    detected('ptah-cli', true, { ptahCliId: 'glm-1', ptahCliName: 'Glm' }),
  ],
  disabledClis: ['copilot'],
  preferredAgentOrder: ['codex', 'antigravity', 'glm-1', 'copilot'],
  maxConcurrentAgents: 3,
  cliLaneDefaults: {},
  codexModel: 'gpt-5.5-codex',
  copilotModel: '',
  cursorModel: '',
  antigravityModel: 'claude-sonnet-4-6',
  opencodeModel: 'opencode/nemotron-3-ultra-free',
  piModel: '',
  codexReasoningEffort: 'medium',
  copilotReasoningEffort: '',
  piReasoningEffort: '',
  cursorApiKeyConfigured: false,
  cursorApiKeyStored: false,
  cursorApiKeyEnvSet: false,
};
const GLM: PtahCliSummary = {
  id: 'glm-1',
  name: 'Glm',
  providerName: 'Ollama Cloud',
  providerId: 'ollama-cloud',
  hasApiKey: true,
  hasStoredKey: true,
  status: 'available',
  enabled: true,
  modelCount: 12,
};
const MODELS: ProvidersCliModels = {
  'glm-1': {
    selectedModel: 'glm-5.3:cloud',
    tierMappings: { sonnet: 'glm-5.3', opus: 'glm-4.7', haiku: 'glm-4.5' },
  },
};

class StateStub {
  readonly commit = signal<ProvidersSettingsCommit>(idle);
  readonly orchestration = signal<
    ProvidersSettingsSection<ProvidersOrchestration>
  >(ready(ORCHESTRATION));
  readonly cliAgents = signal<ProvidersSettingsSection<PtahCliSummary[]>>(
    ready([GLM]),
  );
  readonly cliModels = signal<ProvidersSettingsSection<ProvidersCliModels>>(
    ready(MODELS),
  );
  readonly cliTest =
    signal<ProvidersSettingsSection<ProvidersCliTest>>(unloaded());
  readonly scopes = signal<
    ProvidersSettingsSection<{ activePath: string; entries: unknown[] }>
  >(ready({ activePath: '/ws', entries: [] }));
  readonly delegatedModelOptions = signal(
    ready({
      codex: [],
      copilot: [],
      cursor: [],
      antigravity: [],
      opencode: [],
      pi: [],
    }),
  );
  readonly refreshDelegatedModelOptions = jest.fn(async () => undefined);
  // Read by the Batch 32 modals (always mounted, closed).
  readonly connections = signal(
    ready([{ id: 'codex-api', keyRevision: 0, hasKey: false }]),
  );
  readonly externalAuth = signal({
    status: 'unloaded',
    data: null,
    error: null,
  });
  readonly tiers = signal({ status: 'unloaded', data: null, error: null });
  readonly refreshTiers = jest.fn(async (_params: unknown) => undefined);
  readonly reviewContext = jest.fn(() =>
    this.scopes().status === 'ready' ? CONTEXT : null,
  );
  readonly saveSettings = jest.fn(
    async (_patch: unknown, _context: unknown) => {
      this.commit.set({ ...idle, status: 'saved' });
      return true;
    },
  );
  /** Resolves with the result `ptahCli:testConnection` would have produced. */
  testResult: ProvidersCliTest = {
    id: 'glm-1',
    success: true,
    latencyMs: 112,
    reason: null,
  };
  readonly testCliConnection = jest.fn(async (_id: string) => {
    this.cliTest.set(ready(this.testResult));
  });
  readonly testSystemLane = jest.fn(async (cli: string) => {
    this.cliTest.set(ready({ ...this.testResult, id: cli }));
  });
  readonly clearCliTest = jest.fn((_id: string) => undefined);
  readonly cliRedetecting = signal(false);
  readonly cliDetection = signal<
    ProvidersSettingsSection<CliDetectionResult[]>
  >(ready([]));
  /** What the next re-detect does to the state; by default nothing changes (the CLI is still missing). */
  onRedetect: () => void = () => undefined;
  readonly refreshOrchestration = jest.fn(async () => undefined);
  readonly refreshCliAgents = jest.fn(async () => undefined);
  readonly redetectClis = jest.fn(async (): Promise<boolean> => {
    this.onRedetect();
    return this.cliDetection().status === 'ready';
  });
}

/** P6 lane account cell: one signed-in named account makes the cell visible (P6-1). */
class AccountsStub {
  readonly view = signal<ProviderAccountsView>({
    status: 'ready',
    stale: false,
    error: null,
    snapshot: {
      provider: 'claude',
      workspaceRoot: 'workspace',
      revision: 1,
      accounts: [
        {
          profileId: 'p-1',
          label: 'Work',
          provider: 'claude',
          state: 'signed-in',
          owner: 'unknown',
          revision: 1,
          activeRunCount: 0,
        },
      ],
      selections: {
        main: { scope: 'main', selection: { kind: 'omitted' }, revision: 1 },
        lane: { scope: 'lane', selection: { kind: 'omitted' }, revision: 1 },
      },
    },
  });
  readonly state = jest.fn((_provider: 'claude') => this.view.asReadonly());
  readonly open = jest.fn(async (_provider: 'claude') => undefined);
  readonly setSelection = jest.fn(async () => ({
    status: 'unavailable' as const,
  }));
}
class AmbientStub {
  readonly view = signal<ClaudeAmbientStatusView>({
    status: 'idle',
    result: null,
    localFailure: false,
    transportTimeout: false,
  });
  readonly read = jest.fn(async (_refresh: boolean) => undefined);
}

@Component({
  selector: 'ptah-read-states-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CliOrchestrationMatrixComponent],
  template: `
    <ptah-cli-orchestration-matrix hostReadStates>
      <p read-states role="alert" data-testid="projected-read-state">
        Could not load CLI agents.
      </p>
    </ptah-cli-orchestration-matrix>
  `,
})
class ReadStatesHostComponent {}

describe('CliOrchestrationMatrixComponent', () => {
  let fixture: ComponentFixture<CliOrchestrationMatrixComponent>;
  let state: StateStub;
  let feedback: SettingsSaveFeedbackService;
  let accounts: AccountsStub;
  let ambient: AmbientStub;
  let electron: boolean;
  const element = () => fixture.nativeElement as HTMLElement;
  const q = <T extends HTMLElement = HTMLElement>(selector: string) =>
    element().querySelector(selector) as T | null;
  const card = (id: string) => q(`[data-testid="cli-provider-card-${id}"]`);
  const button = (root: Element | null, label: string) => {
    const match = (scope: ParentNode | null | undefined) =>
      Array.from(scope?.querySelectorAll('button') ?? []).find((candidate) =>
        candidate.textContent?.trim().includes(label),
      ) as HTMLButtonElement | undefined;
    // Install guides and confirms render in the CDK overlay, outside the row.
    return (
      match(root) ??
      match(document.querySelector('.cdk-overlay-pane')) ??
      match(document.querySelector('.cdk-dialog-container'))
    );
  };
  /** Popover bodies and modal shells render outside the matrix host. */
  const portaled = <T extends Element = HTMLElement>(selector: string) =>
    document.querySelector<T>(`.cdk-overlay-pane ${selector}`) ??
    document.querySelector<T>(`.cdk-dialog-container ${selector}`);
  const modalIsOpen = (testId: string) => {
    const node =
      portaled(`[data-testid="${testId}"]`) ??
      document.querySelector(`[data-testid="${testId}"]`);
    const native = node?.closest('dialog');
    if (native) return native.hasAttribute('open');
    return node?.closest('.cdk-dialog-container') != null;
  };
  const toggle = (id: string) =>
    card(id)?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  const openDetail = (id: string) => {
    q<HTMLButtonElement>(
      `[data-testid="cli-provider-card-${id}"] ptah-table-row-expander button, [data-testid="cli-matrix-row-${id}"] ptah-table-row-expander button`,
    )?.click();
    fixture.detectChanges();
  };
  async function flush() {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
    fixture.detectChanges();
  }
  function _check(id: string, checked: boolean) {
    const input = toggle(id);
    if (!input) throw new Error(`No toggle for ${id}`);
    input.checked = checked;
    input.dispatchEvent(new Event('change'));
  }
  function _showSavedCodexDefault() {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        cliLaneDefaults: { codex: { permission: 'plan', network: 'deny' } },
        detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
          cli.cli === 'codex' ? { ...cli, manifest: laneManifest } : cli,
        ),
      }),
    );
    fixture.detectChanges();
  }
  const run = signal<CliInstallState | null>(null);
  const installReply = jest.fn();
  let runsByProvider: Partial<
    Record<
      CliSetupProviderId,
      ReturnType<typeof signal<CliInstallState | null>>
    >
  > = {};
  const installStateFor = (id: CliSetupProviderId) => runsByProvider[id] ?? run;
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
  beforeEach(() => {
    Object.defineProperty(Element.prototype, 'scrollIntoView', {
      writable: true,
      configurable: true,
      value: jest.fn(),
    });
    run.set(null);
    runsByProvider = {};
    state = new StateStub();
    accounts = new AccountsStub();
    ambient = new AmbientStub();
    electron = true;
    TestBed.configureTestingModule({
      imports: [CliOrchestrationMatrixComponent],
      providers: [
        { provide: ProvidersSettingsStateService, useValue: state },
        {
          provide: CliSetupService,
          useValue: {
            available: true,
            installState: installStateFor,
            refreshState: jest.fn(),
            signInWatch: () => signal('idle'),
            install: installReply,
            cancel: jest.fn(),
            stopWatch: jest.fn(),
            openSignIn: jest.fn(),
            watchSignIn: jest.fn(),
          },
        },
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: VSCodeService,
          useValue: {
            isAvailableRemotely: () => true,
            config: signal({ platform: 'linux' }),
            get isElectron() {
              return electron;
            },
          },
        },
        { provide: ProviderAccountsStateService, useValue: accounts },
        { provide: ClaudeAmbientStatusService, useValue: ambient },
        {
          provide: PROVIDER_MODELS_LOADER,
          useValue: {
            listModels: jest.fn(async () => ({ models: [], totalCount: 0 })),
          },
        },
        SettingsSaveFeedbackService,
      ],
    });
    feedback = TestBed.inject(SettingsSaveFeedbackService);
    fixture = TestBed.createComponent(CliOrchestrationMatrixComponent);
    fixture.detectChanges();
  });
  afterEach(() => {
    feedback.dismiss();
    TestBed.resetTestingModule();
  });

  it('routes a system row Test to detection and shows its named result', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    openDetail('codex');
    const test = button(q('#lane-detail-codex'), 'Test');
    expect(test).toBeDefined();
    test?.click();
    await flush();
    expect(state.testSystemLane).toHaveBeenCalledWith('codex');
    expect(state.testCliConnection).not.toHaveBeenCalled();
    expect(
      q('#lane-detail-codex [data-testid="cli-matrix-test-result"]')
        ?.textContent,
    ).toBe('Passed in 112ms.');
    expect(announce).toHaveBeenCalledWith(
      expect.stringMatching(/^Codex: Test passed/),
      'status',
    );
  });

  it('routes an instance row Test to the instance RPC', async () => {
    openDetail('glm-1');
    const test = button(q('#lane-detail-glm-1'), 'Test');
    expect(test).toBeDefined();
    test?.click();
    await flush();
    expect(state.testCliConnection).toHaveBeenCalledWith('glm-1');
    expect(state.testSystemLane).not.toHaveBeenCalled();
  });

  it('keeps a system failure short in the table and names it in the toast', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    state.testResult = {
      id: 'codex',
      success: false,
      latencyMs: 10,
      reason: 'Not detected.',
    };
    openDetail('codex');
    button(q('#lane-detail-codex'), 'Test')?.click();
    await flush();
    expect(
      q('#lane-detail-codex [data-testid="cli-matrix-test-result"]')
        ?.textContent,
    ).toBe('Not detected.');
    expect(announce).toHaveBeenCalledWith(
      'Codex: The connection test failed. Not detected.',
      'alert',
    );
  });

  it('mounts one Lanes table: CLI agents and Ptah CLI groups, the keyless Cursor as recovery row, the strip for the rest', () => {
    const ids = (selector: string) =>
      Array.from(element().querySelectorAll(selector)).map((row) =>
        row.getAttribute('data-testid'),
      );
    expect(
      ids(
        'ptah-lanes-table tbody[data-lanes-group="cli"] > tr[data-lane-kind]',
      ),
    ).toEqual([
      'cli-provider-card-codex',
      'cli-provider-card-antigravity',
      'cli-provider-card-copilot',
      'cli-provider-card-opencode',
      'cli-provider-card-cursor',
    ]);
    expect(
      ids(
        'ptah-lanes-table tbody[data-lanes-group="ptah"] > tr[data-lane-kind]',
      ),
    ).toEqual(['cli-matrix-row-glm-1']);
    // Global numbers run across both groups; the recovery row has none.
    const number = (testId: string) =>
      q(`[data-testid="${testId}"] td`)?.textContent?.trim();
    expect(number('cli-provider-card-codex')).toBe('1');
    expect(number('cli-matrix-row-glm-1')).toBe('3');
    expect(number('cli-provider-card-cursor')).toBe('—');
    // Not-installed CLIs leave the table for the strip; the keyless Cursor is not in the strip.
    expect(
      ids('[data-testid="lanes-strip"] [data-testid^="cli-provider-card-"]'),
    ).toEqual(['cli-provider-card-pi']);
    expect(element().querySelectorAll('ptah-lanes-table')).toHaveLength(1);
    expect(q('ptah-cli-instances')).toBeNull();
    expect(q('ptah-cli-shared-defaults')).toBeNull();
  });

  it('counts table rows only: the badge = installed + recovery rows = the sum of the group counts', () => {
    expect(q('[data-testid="lanes-group-cli-count"]')?.textContent).toBe('5');
    expect(q('[data-testid="lanes-group-ptah-count"]')?.textContent).toBe('1');
    const header = fixture.debugElement.query(
      By.css('ptah-lanes-section-header'),
    ).componentInstance as { total: () => number; enabled: () => number };
    expect(header.total()).toBe(6);
    expect(
      q('[data-testid="lanes-enabled-count"]')?.textContent?.trim(),
    ).toMatch(/^\d+ of 6 enabled$/);
    // Strip CLIs are not counted.
    expect(q('[data-testid="lanes-strip-count"]')?.textContent).toBe('1');
  });

  it('hides the strip and the order line in Reorder mode', () => {
    expect(q('ptah-agent-orchestration-config')).not.toBeNull();
    fixture.componentInstance['orderMode'].set(true);
    fixture.detectChanges();
    expect(q('[data-testid="lanes-strip"]')).toBeNull();
    expect(q('[data-testid="lanes-group-cli"]')).toBeNull();
    expect(q('ptah-agent-orchestration-config')).toBeNull();
  });

  it('puts Max concurrent and Reorder in the card header, with no header Add (M-1, M-2)', () => {
    const header = q('ptah-lanes-section-header');
    expect(
      header?.querySelector('ptah-lanes-max-concurrent #lanes-max-concurrent'),
    ).not.toBeNull();
    expect(
      header
        ?.querySelector('[data-testid="lanes-order-edit"]')
        ?.textContent?.trim(),
    ).toBe('Reorder');
    expect(q('[data-testid="lanes-header-add-instance"]')).toBeNull();
    q<HTMLButtonElement>('[data-testid="lanes-order-edit"]')?.click();
    fixture.detectChanges();
    expect(fixture.componentInstance['orderMode']()).toBe(true);
    expect(
      header
        ?.querySelector('[data-testid="lanes-order-edit"]')
        ?.getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('keeps row facts, native behavior, capabilities and test result in the detail', () => {
    const codex = card('codex');
    expect(codex).not.toBeNull();
    openDetail('codex');
    const detail = q('#lane-detail-codex');
    expect(detail?.hidden).toBe(false);
    expect(detail?.textContent).toContain('Provider');
    // Decision 13: native behavior and the capability facts are inline text, not popover buttons.
    expect(detail?.textContent).toContain('Native behavior');
    expect(
      detail?.querySelector('[data-popover-kind="permission"]'),
    ).toBeNull();
    expect(
      detail?.querySelector(
        '[data-testid="cli-capability-summary"] [data-capability]',
      ),
    ).not.toBeNull();
    expect(
      detail?.querySelector('[data-testid="cli-matrix-test-result"]')
        ?.textContent,
    ).toContain('Not run yet');
    expect(button(detail, 'Info')).toBeFalsy();
    expect(q('#lane-detail-codex ptah-cli-provider-card-popovers')).toBeNull();
    expect(
      detail?.querySelector('[data-lane-capabilities] button'),
    ).not.toBeNull();
  });

  it('reuses the Claude account cell and Cursor credentials in details', async () => {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [...ORCHESTRATION.detectedClis, detected('claude', true)],
      }),
    );
    fixture.detectChanges();
    openDetail('claude');
    expect(
      q('#lane-detail-claude ptah-claude-lane-account-cell'),
    ).not.toBeNull();
    openDetail('cursor');
    const credential = q<HTMLButtonElement>(
      '#lane-detail-cursor [data-popover-kind="credentials"]',
    );
    expect(credential).not.toBeNull();
    credential?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(portaled('ptah-cursor-credential-popover')).not.toBeNull();
  });

  it('exposes instance tiers, editor and add modal', async () => {
    openDetail('glm-1');
    expect(q('#lane-detail-glm-1')?.textContent).toContain('Sonnet');
    button(q('#lane-detail-glm-1'), 'Edit tiers')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(modalIsOpen('cli-tier-mapping-modal')).toBe(true);
    q<HTMLButtonElement>('[data-testid="cli-matrix-add"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(modalIsOpen('add-cli-instance-modal')).toBe(true);
  });

  it('shows the instance model controls and inherited defaults in the edit dialog', async () => {
    openDetail('glm-1');
    const edit = q<HTMLButtonElement>('[data-testid="cli-matrix-edit-glm-1"]');
    expect(edit?.disabled).toBe(false);
    edit?.click();
    fixture.detectChanges();
    await fixture.whenStable();

    const header = portaled('[data-testid="cli-instance-edit-header"]');
    expect(header).not.toBeNull();
    expect(
      header?.querySelectorAll('[data-testid="add-cli-instance-name"]'),
    ).toHaveLength(1);
    expect(
      header?.querySelector('[data-testid="add-cli-instance-provider-fixed"]'),
    ).not.toBeNull();
    const modelEffort = header?.querySelector(
      '[data-testid="cli-instance-edit-model-effort"]',
    );
    expect(
      modelEffort?.querySelector('[data-popover-kind="model"]'),
    ).not.toBeNull();
    expect(
      modelEffort?.querySelector('[data-popover-kind="effort"]'),
    ).not.toBeNull();
    for (const field of ['permission', 'network']) {
      expect(
        header
          ?.querySelector(`[data-testid="cli-instance-edit-${field}"]`)
          ?.getAttribute('title'),
      ).toBe('From Ptah CLI defaults');
    }
  });

  it('uses fixed error text and retries without exposing a failed read message', async () => {
    state.orchestration.set({
      status: 'error',
      data: ORCHESTRATION,
      // @ts-expect-error Simulate an invalid host response containing private detail.
      error: 'secret server trace',
    });
    fixture.detectChanges();
    expect(q('ptah-lanes-table')?.textContent).toContain(
      'Could not load lanes.',
    );
    expect(q('ptah-lanes-table')?.textContent).not.toContain(
      'secret server trace',
    );
    button(q('ptah-lanes-table'), 'Retry')?.click();
    await flush();
    expect(state.refreshOrchestration).toHaveBeenCalledTimes(1);
    expect(state.refreshCliAgents).toHaveBeenCalledTimes(1);
  });

  it('hides its own loading line when the host shows the read states', () => {
    state.orchestration.set({ status: 'loading', data: null, error: null });
    state.cliAgents.set({ status: 'loading', data: null, error: null });
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix"]')?.textContent).toContain(
      'Loading CLI agents…',
    );
    fixture.componentRef.setInput('hostReadStates', true);
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix"]')?.textContent).not.toContain(
      'Loading CLI agents…',
    );
  });

  it('projects the host read states into the card, outside any busy region', () => {
    state.orchestration.set({ status: 'loading', data: null, error: null });
    state.cliAgents.set({ status: 'loading', data: null, error: null });
    const host = TestBed.createComponent(ReadStatesHostComponent);
    host.detectChanges();
    const root = host.nativeElement as HTMLElement;
    const projected = root.querySelector(
      '[data-testid="projected-read-state"]',
    );
    expect(
      root
        .querySelector('[data-testid="cli-matrix"]')
        ?.getAttribute('aria-busy'),
    ).toBe('true');
    expect(
      projected?.closest('[data-testid="settings-cli-matrix"]'),
    ).not.toBeNull();
    expect(projected?.closest('[aria-busy="true"]')).toBeNull();
    host.destroy();
  });

  it('refreshes a successful install into a lane and focuses Test', async () => {
    const detectedClis = [
      detected('codex', false),
      detected('codex-api', false),
    ];
    state.orchestration.set(ready({ ...ORCHESTRATION, detectedClis }));
    state.cliAgents.set(ready([]));
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix-empty"]')).not.toBeNull();
    expect(q('[data-testid="cli-provider-card-codex-api"]')).toBeNull();
    state.onRedetect = () =>
      state.orchestration.set(
        ready({ ...ORCHESTRATION, detectedClis: [detected('codex', true)] }),
      );
    run.set({
      providerId: 'openai-codex',
      runId: 'matrix-success',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    await fixture.whenStable();
    expect(q('[data-testid="cli-matrix-empty"]')).toBeNull();
    expect(card('codex')).not.toBeNull();
    expect(document.activeElement?.textContent?.trim()).toBe('Test');
  });

  it('shows update guidance before key recovery for an older Codex', () => {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [
          detected('codex', true, { version: '0.160.0' }),
          detected('codex-api', false),
        ],
      }),
    );
    fixture.detectChanges();
    expect(card('codex-api')?.textContent).toContain('Update Codex');
    expect(element().textContent).toContain(
      'Codex (API) needs Codex CLI 0.177.3 or newer.',
    );
    expect(button(card('codex-api'), 'Sign in')).toBeUndefined();
  });

  it('shows the CLI version and saved key requirements for Codex (API)', async () => {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('codex-api', false)],
      }),
    );
    fixture.detectChanges();
    q<HTMLButtonElement>(
      '[data-testid="lanes-strip-install-codex-api"]',
    )?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const guide = portaled('ptah-cli-provider-card-popovers')?.textContent;
    expect(guide).toContain('Codex CLI 0.177.3 or newer');
    expect(guide).toContain(
      'Save an OpenAI API key in Settings > Providers > Codex (API)',
    );
    expect(guide).not.toContain('codex login');
  });

  it('opens the install guide from the strip card and invokes Re-detect; the new row takes focus (U-7)', async () => {
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(portaled('ptah-cli-provider-card-popovers')?.textContent).toContain(
      'Re-detect',
    );
    state.onRedetect = () =>
      state.orchestration.update((section) => ({
        ...section,
        data: {
          ...ORCHESTRATION,
          detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
            cli.cli === 'pi' ? detected('pi', true) : cli,
          ),
        },
      }));
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    await fixture.whenStable();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    expect(q('[data-testid="lanes-strip"]')).toBeNull();
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-pi"]'),
    ).not.toBeNull();
    expect(document.activeElement).toBe(
      q('[data-testid="cli-provider-card-pi"] input[type="checkbox"]'),
    );
  });

  it('keeps the strip install popover open when the CLI is still missing', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    expect(portaled('ptah-cli-provider-card-popovers')).not.toBeNull();
    expect(announce).toHaveBeenCalledWith(
      'Still not found. Check the step above, then try again.',
      'status',
    );
  });

  it('keeps the guide open and says the read failed when detection succeeds but the read-back fails (finding 6)', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    state.onRedetect = () =>
      state.orchestration.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    await fixture.whenStable();
    expect(announce).toHaveBeenCalledWith(
      'Detection ran, but the lane list could not be read. Try again.',
      'alert',
    );
    expect(announce).not.toHaveBeenCalledWith(
      'Still not found. Check the step above, then try again.',
      'status',
    );
    expect(document.activeElement).not.toBe(
      q('[data-testid="cli-provider-card-pi"] input[type="checkbox"]'),
    );
  });

  it('keeps the guide Re-detect pending until its read-backs end (finding 6)', async () => {
    let finish: (value: boolean) => void = () => undefined;
    state.redetectClis.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (finish = resolve)),
    );
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    const redetect = () =>
      button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    redetect();
    await flush();
    // Detection is done (the section is ready), but the read-backs still run: a second request waits.
    expect(state.cliDetection().status).toBe('ready');
    redetect();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    finish(true);
    await flush();
  });

  it('moves focus to Retry when a failed read-back destroys the guide that had focus (finding 6)', async () => {
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    const redetect = button(
      q('[data-testid="cli-provider-card-pi"]'),
      'Re-detect',
    )!;
    redetect.focus();
    state.onRedetect = () =>
      state.orchestration.set({
        status: 'error',
        data: null,
        error: 'Could not load this section. Retry.',
      });
    redetect.click();
    await flush();
    await fixture.whenStable();
    expect(redetect.isConnected).toBe(false);
    expect(document.activeElement).toBe(q('[data-testid="lanes-retry"]'));
  });

  it('leaves focus where the user moved it during a failed read-back (finding 6)', async () => {
    let finish: (value: boolean) => void = () => undefined;
    state.redetectClis.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    const elsewhere = q<HTMLButtonElement>('[data-testid="cli-matrix-add"]')!;
    elsewhere.focus();
    state.orchestration.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    finish(true);
    await flush();
    await fixture.whenStable();
    expect(document.activeElement).toBe(elsewhere);
  });

  it("refuses a guide Re-detect while another entry's Re-detect still reads back (finding 6)", async () => {
    state.cliRedetecting.set(true);
    fixture.detectChanges();
    await fixture.componentInstance['redetectFromGuide']('pi');
    await flush();
    expect(state.redetectClis).not.toHaveBeenCalled();
  });

  it('reads no installed state from the previous snapshot while a lane read still runs (PR review D)', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    // A read that is not settled: `loading` with a snapshot that is not the result of this Re-detect.
    state.onRedetect = () =>
      state.orchestration.set({
        status: 'loading',
        data: {
          ...ORCHESTRATION,
          detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
            cli.cli === 'pi' ? detected('pi', true) : cli,
          ),
        },
        error: null,
      });
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    await fixture.whenStable();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(
      'Detection ran, but the lane list could not be read. Try again.',
      'alert',
    );
    expect(document.activeElement).not.toBe(
      q('[data-testid="cli-provider-card-pi"] input[type="checkbox"]'),
    );
  });

  it('moves focus into the row when Re-detect from the detail Install guide installs the lane (PR review E)', async () => {
    openDetail('cursor');
    q<HTMLButtonElement>(
      '#lane-detail-cursor [data-popover-kind="install"]',
    )?.click();
    fixture.detectChanges();
    const redetect = button(q('#lane-detail-cursor'), 'Re-detect')!;
    redetect.focus();
    state.onRedetect = () =>
      state.orchestration.update((section) => ({
        ...section,
        data: {
          ...ORCHESTRATION,
          detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
            cli.cli === 'cursor' ? detected('cursor', true) : cli,
          ),
        },
      }));
    redetect.click();
    await flush();
    await fixture.whenStable();
    // The detail drops its Install guide trigger and the guide; focus does not fall to body.
    expect(redetect.isConnected).toBe(false);
    expect(q('#lane-detail-cursor [data-popover-kind="install"]')).toBeNull();
    expect(document.activeElement).toBe(
      q('[data-testid="cli-provider-card-cursor"] input[type="checkbox"]'),
    );
  });

  it('focuses the matrix region when the lane installed from the detail has no usable toggle (PR review E)', async () => {
    state.scopes.set({ status: 'loading', data: null, error: null });
    fixture.detectChanges();
    openDetail('cursor');
    q<HTMLButtonElement>(
      '#lane-detail-cursor [data-popover-kind="install"]',
    )?.click();
    fixture.detectChanges();
    const redetect = button(q('#lane-detail-cursor'), 'Re-detect')!;
    redetect.focus();
    state.onRedetect = () =>
      state.orchestration.update((section) => ({
        ...section,
        data: {
          ...ORCHESTRATION,
          detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
            cli.cli === 'cursor' ? detected('cursor', true) : cli,
          ),
        },
      }));
    await fixture.componentInstance['redetectFromGuide']('cursor');
    await flush();
    await fixture.whenStable();
    expect(redetect.isConnected).toBe(false);
    expect(document.activeElement).toBe(q('[data-testid="cli-matrix"]'));
  });

  it('focuses the matrix region when the found lane has no enabled toggle (finding 6)', async () => {
    state.scopes.set({ status: 'loading', data: null, error: null });
    q<HTMLButtonElement>('[data-testid="lanes-strip-install-pi"]')?.click();
    fixture.detectChanges();
    state.onRedetect = () =>
      state.orchestration.update((section) => ({
        ...section,
        data: {
          ...ORCHESTRATION,
          detectedClis: ORCHESTRATION.detectedClis.map((cli) =>
            cli.cli === 'pi' ? detected('pi', true) : cli,
          ),
        },
      }));
    button(q('[data-testid="cli-provider-card-pi"]'), 'Re-detect')?.click();
    await flush();
    await fixture.whenStable();
    expect(
      q<HTMLInputElement>(
        '[data-testid="cli-provider-card-pi"] input[type="checkbox"]',
      )?.disabled,
    ).toBe(true);
    expect(document.activeElement).toBe(q('[data-testid="cli-matrix"]'));
  });

  it('shows the terminal error and Retry, not Loading, when both reads failed (finding 8)', () => {
    state.orchestration.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    state.cliAgents.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix"]')?.getAttribute('aria-busy')).toBe(
      'false',
    );
    expect(q('[data-testid="lanes-skeleton-row"]')).toBeNull();
    const table = q('[data-testid="cli-provider-grid"]');
    expect(table?.textContent).toContain('Could not load lanes.');
    expect(button(table, 'Retry')).toBeDefined();
    expect(q('[data-testid="cli-matrix-empty"]')).toBeNull();
  });

  it('keeps Loading while one source is still pending and no row is readable (finding 8)', () => {
    state.orchestration.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    state.cliAgents.set({ status: 'loading', data: null, error: null });
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix"]')?.getAttribute('aria-busy')).toBe(
      'true',
    );
  });

  it('offers Retry instead of empty copy for an old payload missing detection', () => {
    const old = { ...ORCHESTRATION };
    Reflect.deleteProperty(old, 'detectedClis');
    state.orchestration.set(ready(old));
    state.cliAgents.set(ready([]));
    fixture.detectChanges();
    expect(element().textContent).toContain('Some lanes could not be loaded.');
    expect(
      button(q('[data-testid="cli-provider-grid"]'), 'Retry'),
    ).toBeDefined();
    expect(q('[data-testid="cli-matrix-empty"]')).toBeNull();
  });

  it('shows no empty copy after a partial read with zero rows (finding 8)', () => {
    state.orchestration.set({
      status: 'error',
      data: null,
      error: 'Could not load this section. Retry.',
    });
    state.cliAgents.set(ready([]));
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix-empty"]')).toBeNull();
    expect(q('[data-testid="cli-provider-grid"]')?.textContent).toContain(
      'Could not load lanes.',
    );
  });

  it('opens Codex API credentials from its recovery row without exposing the Cursor editor', async () => {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [
          detected('codex-api', false, { codexReason: 'needs-key' }),
        ],
      }),
    );
    fixture.detectChanges();
    expect(card('codex-api')?.textContent).toContain('Needs API key');
    button(card('codex-api'), 'Sign in')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(portaled('[data-testid="codex-api-key-input"]')).not.toBeNull();
    expect(portaled('[data-testid="cursor-credential-key"]')).toBeNull();
  });

  it('opens the keyless Cursor detail from Sign in with Credentials and the Install guide in the footer', () => {
    button(card('cursor'), 'Sign in')?.click();
    fixture.detectChanges();
    const detail = q('#lane-detail-cursor');
    expect(detail?.hidden).toBe(false);
    expect(
      detail?.querySelector('[data-popover-kind="credentials"]'),
    ).not.toBeNull();
    expect(
      detail?.querySelector('[data-popover-kind="install"]'),
    ).not.toBeNull();
  });

  it('opens the add modal from the Ptah group header Add, the only Add control', async () => {
    expect(
      element().querySelectorAll('[data-testid="cli-matrix-add"]'),
    ).toHaveLength(1);
    expect(
      q('[data-testid="lanes-group-ptah"] [data-testid="cli-matrix-add"]'),
    ).not.toBeNull();
    q<HTMLButtonElement>('[data-testid="cli-matrix-add"]')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(modalIsOpen('add-cli-instance-modal')).toBe(true);
  });

  it('points the empty text to the strip', () => {
    state.orchestration.set(ready({ ...ORCHESTRATION, detectedClis: [] }));
    state.cliAgents.set(ready([]));
    fixture.detectChanges();
    expect(q('[data-testid="cli-matrix-empty"]')?.textContent?.trim()).toBe(
      'No CLI agent installed yet. Add one below, or continue.',
    );
  });

  it('queues a second lane install recheck while the first detection is still running', async () => {
    const codexRun = signal<CliInstallState | null>(null);
    const copilotRun = signal<CliInstallState | null>(null);
    runsByProvider = { 'openai-codex': codexRun, 'copilot-cli': copilotRun };
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('codex', false), detected('copilot', false)],
      }),
    );
    fixture.detectChanges();

    let finishFirst: (ok: boolean) => void = () => undefined;
    state.redetectClis
      .mockImplementationOnce(
        () => new Promise<boolean>((resolve) => (finishFirst = resolve)),
      )
      .mockImplementationOnce(async () => {
        state.orchestration.update((section) => ({
          ...section,
          data: {
            ...ORCHESTRATION,
            detectedClis: [
              detected('codex', true, { version: '1.4.0' }),
              detected('copilot', true, { version: '0.9.2' }),
            ],
          },
        }));
        return true;
      });

    codexRun.set({
      providerId: 'openai-codex',
      runId: 'codex-1',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);

    copilotRun.set({
      providerId: 'copilot-cli',
      runId: 'copilot-1',
      status: 'succeeded',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    await flush();

    finishFirst(true);
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(2);
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-copilot"]'),
    ).not.toBeNull();
  });

  it('does not steal focus to Test when the user focused another lane while an install ran or when finished at mount', async () => {
    // Sequence A: user starts install, focuses another lane control, then install ends.
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [
          detected('codex', true, { version: '1.4.0' }),
          detected('copilot', false),
        ],
      }),
    );
    fixture.detectChanges();
    document.body.appendChild(element());
    const otherControl = toggle('codex');
    otherControl?.focus();
    expect(document.activeElement).toBe(otherControl);

    state.onRedetect = () =>
      state.orchestration.set(
        ready({
          ...ORCHESTRATION,
          detectedClis: [
            detected('codex', true, { version: '1.4.0' }),
            detected('copilot', true, { version: '0.9.2' }),
          ],
        }),
      );
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-bg',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-copilot"]'),
    ).not.toBeNull();
    expect(document.activeElement).toBe(otherControl);

    // Sequence B: run was already finished when the matrix mounted.
    fixture.destroy();
    const mountRun = signal<CliInstallState | null>({
      providerId: 'copilot-cli',
      runId: 'copilot-pre-mount',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    runsByProvider = { 'copilot-cli': mountRun };
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [
          detected('codex', true, { version: '1.4.0' }),
          detected('copilot', false),
        ],
      }),
    );
    fixture = TestBed.createComponent(CliOrchestrationMatrixComponent);
    document.body.appendChild(element());
    const headingFocus = document.createElement('h1');
    headingFocus.tabIndex = -1;
    element().prepend(headingFocus);
    headingFocus.focus();
    fixture.detectChanges();
    await flush();
    expect(document.activeElement).toBe(headingFocus);

    // Positive: when focus was on the card action (or body) as the install ended, focus moves to Test.
    runsByProvider = {};
    run.set(null);
    fixture.destroy();
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [
          detected('codex', true, { version: '1.4.0' }),
          detected('copilot', false),
        ],
      }),
    );
    fixture = TestBed.createComponent(CliOrchestrationMatrixComponent);
    document.body.appendChild(element());
    fixture.detectChanges();
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-active',
      status: 'running',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    const cancelBtn = q<HTMLButtonElement>(
      '[data-testid="cli-provider-card-copilot"] ptah-cli-setup-action button',
    );
    cancelBtn?.focus();
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-active',
      status: 'succeeded',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(document.activeElement).toBe(
      q('#lane-detail-copilot .test-action button'),
    );
    element().remove();
  });

  it('does not announce Still not found after cancelling a lane install', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('copilot', false)],
      }),
    );
    fixture.detectChanges();
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-cancel',
      status: 'running',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-cancel',
      status: 'cancelled',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    expect(announce).not.toHaveBeenCalledWith(
      'Still not found. Check the step above, then try again.',
      'status',
    );
  });

  it('R1: lets Check again on a lane card run a second detection after a failed automatic check and queues afterInstall for the active row', async () => {
    const announce = jest.spyOn(feedback, 'announce');
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('codex', false)],
      }),
    );
    fixture.detectChanges();

    // Sequence A: automatic check after succeeded run fails (redetectClis returns false); user Check again triggers a second call.
    state.redetectClis
      .mockResolvedValueOnce(false)
      .mockImplementationOnce(async () => {
        state.orchestration.set(
          ready({
            ...ORCHESTRATION,
            detectedClis: [detected('codex', true, { version: '1.4.0' })],
          }),
        );
        return true;
      });
    run.set({
      providerId: 'openai-codex',
      runId: 'codex-r1-a',
      status: 'succeeded',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(
      'Detection failed. Try again.',
      'alert',
    );

    button(card('codex'), 'Check again')?.click();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(2);
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-codex"]'),
    ).not.toBeNull();

    // Sequence B: while Codex installs, user presses Check again in its Guide; install succeeds mid-detection -> queued even for active row.
    state.redetectClis.mockReset();
    run.set({
      providerId: 'openai-codex',
      runId: 'codex-r1-b',
      status: 'running',
      startedAt: 2,
      lines: [],
    });
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('codex', false)],
      }),
    );
    fixture.detectChanges();

    let finishGuideCheck: (ok: boolean) => void = () => undefined;
    state.redetectClis
      .mockImplementationOnce(
        () => new Promise<boolean>((resolve) => (finishGuideCheck = resolve)),
      )
      .mockImplementationOnce(async () => {
        state.orchestration.set(
          ready({
            ...ORCHESTRATION,
            detectedClis: [detected('codex', true, { version: '1.4.0' })],
          }),
        );
        return true;
      });

    q<HTMLButtonElement>('[data-testid="lanes-strip-install-codex"]')?.click();
    fixture.detectChanges();
    button(null, 'Check again')?.click();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);

    run.set({
      providerId: 'openai-codex',
      runId: 'codex-r1-b',
      status: 'succeeded',
      startedAt: 2,
      lines: [],
    });
    fixture.detectChanges();
    await flush();

    finishGuideCheck(true);
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(2);
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-codex"]'),
    ).not.toBeNull();
  });

  it('keeps focus on body for an install that finished before the matrix opened', async () => {
    fixture.destroy();
    runsByProvider = {
      'copilot-cli': signal<CliInstallState | null>({
        providerId: 'copilot-cli',
        runId: 'copilot-before-open',
        status: 'succeeded',
        startedAt: 1,
        lines: [],
      }),
    };
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('copilot', false)],
      }),
    );
    state.onRedetect = () =>
      state.orchestration.set(
        ready({
          ...ORCHESTRATION,
          detectedClis: [detected('copilot', true, { version: '0.9.2' })],
        }),
      );
    fixture = TestBed.createComponent(CliOrchestrationMatrixComponent);
    document.body.appendChild(element());
    expect(document.activeElement).toBe(document.body);
    fixture.detectChanges();
    await flush();
    // The move takes two renders: open the row, then focus Test.
    fixture.detectChanges();
    await flush();
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-copilot"]'),
    ).not.toBeNull();
    expect(document.activeElement).toBe(document.body);
    element().remove();
  });

  it('detects again when Install answers already installed after a cancel', async () => {
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('copilot', false)],
      }),
    );
    fixture.detectChanges();
    run.set({
      providerId: 'copilot-cli',
      runId: 'copilot-cancelled-first',
      status: 'cancelled',
      startedAt: 1,
      lines: [],
    });
    fixture.detectChanges();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(1);

    state.onRedetect = () =>
      state.orchestration.set(
        ready({
          ...ORCHESTRATION,
          detectedClis: [detected('copilot', true, { version: '0.9.2' })],
        }),
      );
    installReply.mockResolvedValueOnce({
      ok: false,
      reason: 'already-installed',
    });
    button(card('copilot'), 'Install')?.click();
    await flush();
    expect(state.redetectClis).toHaveBeenCalledTimes(2);
    expect(
      q('ptah-lanes-table tr[data-testid="cli-provider-card-copilot"]'),
    ).not.toBeNull();
  });

  it('R6: moves focus to Test when user presses Check again for a kill-failed run finished at mount', async () => {
    const mountRun = signal<CliInstallState | null>({
      providerId: 'copilot-cli',
      runId: 'copilot-kill-mount',
      status: 'failed',
      errorCode: 'kill-failed',
      startedAt: 1,
      lines: [],
    });
    runsByProvider = { 'copilot-cli': mountRun };
    state.orchestration.set(
      ready({
        ...ORCHESTRATION,
        detectedClis: [detected('copilot', false)],
      }),
    );
    fixture = TestBed.createComponent(CliOrchestrationMatrixComponent);
    document.body.appendChild(element());
    fixture.detectChanges();

    state.onRedetect = () =>
      state.orchestration.set(
        ready({
          ...ORCHESTRATION,
          detectedClis: [detected('copilot', true, { version: '0.9.2' })],
        }),
      );
    const checkBtn = button(card('copilot'), 'Check again');
    checkBtn?.focus();
    checkBtn?.click();
    await flush();
    expect(document.activeElement).toBe(
      q('#lane-detail-copilot .test-action button'),
    );
    element().remove();
  });
});
