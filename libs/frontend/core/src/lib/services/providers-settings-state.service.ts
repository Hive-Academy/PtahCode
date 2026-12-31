import { laneDefaultOperations } from './providers-lane-default-operations';
import { testSystemLane, testInstanceLane } from './providers-system-lane-test';
import {
  parseCliAgents,
  parseDetectedClis,
  parseOrchestration,
} from './providers-orchestration-schema';
import {
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import {
  SCOPED_SETTING_KEYS,
  claudeConnectionProviderId,
  CONNECTION_DISPLAY_NAMES,
  getAllAnthropicProviders,
  connectionDisplayName,
  isCodexConnectionId,
  isGeminiConnectionId,
  isNativeApiProviderId,
  nativeApiKeySlotFor,
  setCustomProviderEntries,
  type AuthCancelDraftVerificationParams,
  type AuthCancelDraftVerificationResult,
  type AuthVerifyDraftConnectionParams,
  type BackgroundEligibilityResult,
  type ConfigGetScopesResult,
  type ConfigClearScopeOverrideResult,
  type ModelPair,
  type RpcMethodName,
  type RpcMethodParams,
  type RpcMethodResult,
  type ScopedSettingEntry,
  type SettingScope,
  type SetupPairState,
  type PtahCliConfig,
  type SystemCliType,
  type WizardSetSetupModelResult,
} from '@ptah-extension/shared';
import { PlanLimitsStore } from './plan-limits.store';
import { ProviderAccountsStateService } from './provider-accounts-state.service';
import { VSCodeService } from './vscode.service';
import { ClaudeRpcService } from './claude-rpc.service';
import { AuthStateService } from './auth-state.service';
import { EffortSettingsChangeService } from './effort-settings-change.service';
import {
  ProvidersCommitService,
  type ProvidersCommitHooks,
  type ProvidersModelTier,
} from './providers-commit.service';
import {
  ProvidersConnectionSetupService,
  type ProvidersConnectionSetupHooks,
} from './providers-connection-setup.service';
import {
  createSectionStore,
  effortFreshSectionView,
  hostKeyHint,
  readSection,
  requireRpcData,
  sectionView,
  type SectionStore,
} from './providers-settings-sections';
import type {
  ProvidersCliModels,
  ProvidersConnection,
  ProvidersConnectionDraft,
  ProvidersEditContext,
  ProvidersEffectiveRoute,
  ProvidersEnhancementSettings,
  ProvidersExternalAuthAction,
  ProvidersInternSettings,
  ProvidersVoiceRefinerSettings,
  ProvidersMainSources,
  ProvidersCliTest,
  ProvidersCliAgents,
  ProvidersCustomEntry,
  ProvidersDetectedClis,
  ProvidersOrchestration,
  ProvidersSettingsPatch,
  ProvidersSettingsSection,
  ProvidersSetupRowState,
  SaveOperation,
} from './providers-settings.types';
import {
  PROVIDERS_ENHANCEMENT_KEYS,
  PROVIDERS_INTERN_KEYS,
  PROVIDERS_VOICE_REFINER_KEYS,
} from './providers-settings.types';
import { WorkspaceScopeService } from './workspace-scope.service';

export type {
  ProvidersSettingsSection,
  ProvidersEffectiveRoute,
  ProvidersEnhancementSettings,
  ProvidersEnhancementPatch,
  ProvidersInternSettings,
  ProvidersInternPatch,
  ProvidersVoiceRefinerSettings,
  ProvidersVoiceRefinerPatch,
  ProvidersEditContext,
  ProvidersSettingsCommit,
  ProvidersSettingsPatch,
  ProvidersConnection,
  ProvidersCliModels,
  ProvidersMainSources,
  ProvidersConnectionDraft,
  ProvidersExternalAuthAction,
  ProvidersExternalAuth,
  ProvidersOrchestration,
  ProvidersCliTest,
  ProvidersCustomEntry,
  ProvidersDetectedClis,
  ProvidersSetupRowState,
  ProvidersSetupUndoEntry,
} from './providers-settings.types';
export type {
  BackgroundSaveRejection,
  ProvidersCommitState,
  ProvidersSetupCommitState,
} from './providers-commit.service';
// Account state is part of the Providers settings surface; this file is its public entry
// point (re-exported by the package barrel), as for the types above.
export {
  ProviderAccountsStateService,
  type ProviderAccountAction,
  type ProviderAccountActionKind,
  type ProviderAccountActionOutcome,
  type ProviderAccountChoice,
  type ProviderAccountsView,
} from './provider-accounts-state.service';
export {
  ClaudeAmbientStatusService,
  type ClaudeAmbientStatusView,
} from './claude-ambient-status.service';

interface SetupModelData extends ProvidersSetupRowState {
  readonly undoBaseline: ModelPair | null;
}

export interface ProvidersBackgroundEligibilitySection extends Omit<
  ProvidersSettingsSection<BackgroundEligibilityResult>,
  'error'
> {
  readonly error: 'Could not check availability.' | null;
}

function setupModelData(
  state: SetupPairState,
  commitSeq: number,
  storedPair: ModelPair | null | undefined,
): SetupModelData {
  let committed: ModelPair | null = null;
  let fallbackBaseline: ModelPair | null = null;
  if (state.kind === 'set') {
    committed = state.pair;
    fallbackBaseline = state.pair;
  } else if (storedPair) {
    // #1559: "Active provider (default)" plus a stored model preference —
    // the provider stays blank (follow the active provider), only the
    // model is a user choice to redisplay when reopening the editor. Also
    // reached on a failed resolution (`invalid`/`unavailable`): its own
    // `provider`/`model` describe the active provider the attempt ran
    // against, not the stored blank provider, so `storedPair` (when
    // present) always wins over reconstructing from those fields below.
    committed = storedPair;
    fallbackBaseline = storedPair;
  } else if (
    (state.kind === 'invalid' || state.kind === 'unavailable') &&
    state.source === 'setup'
  ) {
    const provider = state.provider ?? '';
    const model = state.model ?? '';
    fallbackBaseline = { provider, model };
    // Legacy auth-method spellings of a stored pin map to their connection
    // ids: `apiKey` -> `anthropic` (direct API), `claudeCli` -> `claude-cli`
    // (Claude CLI login). A bare `anthropic` pin stays as stored.
    committed = {
      provider:
        provider === 'apiKey' || provider === 'claudeCli'
          ? claudeConnectionProviderId(provider)
          : provider,
      model,
    };
  }
  return {
    state,
    committed,
    undoBaseline: storedPair === undefined ? fallbackBaseline : storedPair,
    commitSeq,
  };
}

/** Route statuses that do not block a driver. `unknown`/`skipped` mean "not checkable", not "failed". */
const ACTIVATABLE_STATUSES: ReadonlySet<string> = new Set([
  'connected',
  'reachable',
  'unknown',
  'skipped',
]);

/** Page-owned lifecycle: call open() on entry. No constructor I/O or polling. */
const ELIGIBILITY_ROLES = ['setup', 'memory-curator', 'enhancement'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBackgroundEligibilityResult(
  value: unknown,
): value is BackgroundEligibilityResult {
  if (!isRecord(value)) return false;
  const { cells, facts, roleCells, inherited } = value;
  if (
    !isRecord(cells) ||
    !isRecord(facts) ||
    !isRecord(roleCells) ||
    !isRecord(inherited)
  )
    return false;
  return ELIGIBILITY_ROLES.every((role) => {
    const roleCellIds = roleCells[role];
    return (
      role in inherited &&
      Array.isArray(roleCellIds) &&
      roleCellIds.every(
        (cell) => typeof cell === 'string' && isRecord(cells[cell]),
      )
    );
  });
}

type SettingsConnection = ProvidersConnection & {
  readonly keyRevision?: number;
};

@Injectable({ providedIn: 'root' })
export class ProvidersSettingsStateService {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscode = inject(VSCodeService);
  private readonly accounts = inject(VSCodeService).isElectron
    ? inject(ProviderAccountsStateService)
    : null;
  private readonly planLimits = inject(PlanLimitsStore);
  private readonly authState = inject(AuthStateService);
  private readonly commits = inject(ProvidersCommitService);
  private readonly setup = inject(ProvidersConnectionSetupService);
  private readonly effortChanges = inject(EffortSettingsChangeService);
  private readonly opened = signal(false);
  private readonly effortRevision = signal(0);
  private readonly sourcesRevision = signal(0);
  private readonly workspace = inject(WorkspaceScopeService);
  private readonly routeStore = createSectionStore<ProvidersEffectiveRoute>();
  private readonly scopesStore = createSectionStore<ConfigGetScopesResult>();
  private readonly modelStore =
    createSectionStore<RpcMethodResult<'config:model-get'>>();
  private readonly effortStore =
    createSectionStore<RpcMethodResult<'config:effort-get'>>();
  private readonly memoryStore =
    createSectionStore<RpcMethodResult<'memory:getTriggers'>['triggers']>();
  private readonly enhancementStore =
    createSectionStore<ProvidersEnhancementSettings>();
  private readonly internStore = createSectionStore<ProvidersInternSettings>();
  private readonly voiceRefinerStore =
    createSectionStore<ProvidersVoiceRefinerSettings>();
  private readonly setupModelStore = createSectionStore<SetupModelData>();
  private readonly backgroundEligibilityStore =
    createSectionStore<BackgroundEligibilityResult>();
  private backgroundEligibilityRefresh: Promise<void> | null = null;
  private backgroundEligibilityQueued = false;
  private readonly cliStore = createSectionStore<ProvidersCliAgents>();
  private readonly orchestrationStore =
    createSectionStore<ProvidersOrchestration>();
  private readonly customEntriesStore =
    createSectionStore<readonly ProvidersCustomEntry[]>();
  private readonly detectionStore = createSectionStore<ProvidersDetectedClis>();
  private readonly tiersStore =
    createSectionStore<RpcMethodResult<'provider:getModelTiers'>>();
  private readonly connectionsStore =
    createSectionStore<readonly SettingsConnection[]>();
  private readonly cliModelsStore = createSectionStore<ProvidersCliModels>();
  private readonly mainSourcesStore =
    createSectionStore<ProvidersMainSources>();
  private scopeKeys: readonly string[] = Object.keys(
    SCOPED_SETTING_KEYS,
  ).filter((key) => !key.includes('<'));
  private tierRequest: RpcMethodParams<'provider:getModelTiers'> | null = null;
  private refreshIncludedTierGeneration: number | null = null;

  readonly route = this.view(this.routeStore);
  readonly scopes = this.view(this.scopesStore);
  readonly model = this.view(this.modelStore);
  readonly effort = this.freshEffortView(this.effortStore, this.effortRevision);
  readonly memory = this.view(this.memoryStore);
  readonly enhancement = this.view(this.enhancementStore);
  readonly intern = this.view(this.internStore);
  readonly voiceRefiner = this.view(this.voiceRefinerStore);
  readonly setupModel = this.view(this.setupModelStore);
  private readonly backgroundEligibilitySection = this.view(
    this.backgroundEligibilityStore,
  );
  readonly backgroundEligibility =
    computed<ProvidersBackgroundEligibilitySection>(() => {
      const { status, data } = this.backgroundEligibilitySection();
      return {
        status,
        data,
        error: status === 'error' ? 'Could not check availability.' : null,
      };
    });
  readonly setupCommit = this.commits.setupCommit;
  readonly setupUndoEntry = this.commits.setupUndoEntry;
  readonly cliAgents = this.view(this.cliStore);
  readonly orchestration = this.view(this.orchestrationStore);
  /** Last explicit CLI re-detection (`redetectClis`); `loading` while it runs. */
  readonly cliDetection = this.view(this.detectionStore);
  /** Running `redetectClis()` calls, read-backs included. */
  private readonly redetectRuns = signal(0);
  /**
   * `true` from the start of a `redetectClis()` call until its read-backs end. Every Re-detect entry
   * (section button, install guides) binds its pending state to this, so none starts while another's
   * reads still run. `cliDetection().status` settles earlier, when the detection call itself ends.
   */
  readonly cliRedetecting = computed(() => this.redetectRuns() > 0);
  private readonly customEntries = this.view(this.customEntriesStore);
  readonly tiers = this.view(this.tiersStore);
  readonly verification = this.setup.verification;
  readonly connections = this.view(this.connectionsStore);
  readonly cliModels = this.view(this.cliModelsStore);
  readonly mainSources = this.freshEffortView(
    this.mainSourcesStore,
    this.sourcesRevision,
  );
  readonly externalAuth = this.setup.externalAuth;
  readonly commit = this.commits.commit;
  /**
   * A scalar identity makes two active badges impossible. Derived from the effective route
   * (`driverProviderId` of a ready, resolved route). `auth:getEffectiveRoute` never reports
   * probe timestamps, so they are not required. `unknown`/`skipped` (e.g. local servers)
   * cannot be checked by the host and still qualify; a failing driver status never does.
   */
  readonly activeProviderId = computed(() => {
    const state = this.route();
    const route = state.data;
    if (
      state.status !== 'ready' ||
      this.commit().status === 'saving' ||
      !route?.ready ||
      route.route === 'unresolved' ||
      !route.driverProviderId
    )
      return null;
    const driver = route.providers.find(
      (provider) => provider.id === route.driverProviderId,
    );
    return driver && ACTIVATABLE_STATUSES.has(driver.status) ? driver.id : null;
  });

  readonly planAccounts = computed(() =>
    this.planLimits.accountsFor(this.activeProviderId()),
  );
  /**
   * State of the newest `planAccounts` read. `error` keeps the rows of the last
   * valid snapshot, if one was held.
   */
  readonly planAccountsStatus = computed<'loading' | 'error' | 'ready'>(() => {
    if (this.planLimits.loadError()) return 'error';
    return this.planLimits.snapshot() ? 'ready' : 'loading';
  });

  constructor() {
    effect(() => {
      const revision = this.effortChanges.revision();
      if (!this.opened() || this.effortChanges.pending()) return;
      untracked(() => {
        if (this.effortRevision() !== revision) void this.refreshEffort();
        if (this.sourcesRevision() !== revision) void this.refreshMainSources();
      });
    });
  }

  async open(): Promise<void> {
    this.opened.set(true);
    await this.refresh();
  }
  async checkConnection(): Promise<void> {
    await this.refresh();
  }

  async refresh(): Promise<void> {
    // Keep the chat connection remembered by the shared store. The usage read is not
    // awaited: it can wait on CLI probes (or a host that never answers it), and a
    // settings save confirms on the reads below only. Its own status drives the
    // usage section, and `load()` records its failure instead of rejecting.
    void this.planLimits.load();
    const tierReq = this.tierRequest;
    const tierRead = tierReq ? this.refreshTiers(tierReq) : null;
    this.refreshIncludedTierGeneration = tierReq
      ? this.tiersStore.generation
      : null;
    await Promise.all([
      Promise.all([this.readRoute(true), this.readConnectionSections()]).then(
        () => this.startBackgroundEligibilityRefresh(),
      ),
      this.refreshScopes(),
      this.refreshMainSources(),
      this.refreshModel(),
      this.refreshEffort(),
      this.refreshMemory(),
      this.refreshEnhancement(),
      this.refreshIntern(),
      this.refreshVoiceRefiner(),
      this.refreshSetupModel(),
      this.refreshCliAgents(),
      this.refreshCliModels(),
      this.refreshOrchestration(),
      ...(tierRead ? [tierRead] : []),
    ]);
  }

  async refreshSetupModel(): Promise<void> {
    const store = this.setupModelStore;
    const generation = store.generation + 1;
    const scopeKey = this.workspace.scopeKey();
    await readSection(store, this.workspace, async () => {
      const { state, committed: storedPair } = await this.require(
        'wizard:get-setup-model',
        {},
      );

      return setupModelData(state, this.commits.setupCommitSeq, storedPair);
    });
    if (
      store.generation === generation &&
      this.workspace.scopeKey() === scopeKey
    ) {
      const loaded = store.value();
      if (loaded.status === 'ready' && loaded.data) {
        this.commits.syncSetupBaseline(
          loaded.data.state,
          loaded.data.undoBaseline,
        );
      }
    }
  }

  /**
   * Eligibility is advisory row data. A save, a connection check or a refresh never waits for it,
   * so a slow or unanswered eligibility read cannot hold a control busy. The read never rejects.
   */
  private startBackgroundEligibilityRefresh(): void {
    void this.refreshBackgroundEligibility();
  }

  refreshBackgroundEligibility(): Promise<void> {
    if (this.backgroundEligibilityRefresh) {
      this.backgroundEligibilityQueued = true;
    } else {
      this.backgroundEligibilityRefresh = this.readBackgroundEligibility();
    }
    return this.backgroundEligibilityRefresh;
  }

  private async readBackgroundEligibility(): Promise<void> {
    try {
      do {
        this.backgroundEligibilityQueued = false;
        await readSection(
          this.backgroundEligibilityStore,
          this.workspace,
          async () => {
            const workspaceRoot = this.workspace.activeWorkspacePath();
            const result = await this.require(
              'provider:getBackgroundEligibility',
              workspaceRoot ? { workspaceRoot } : {},
            );
            // The rows index this answer by role. A host that answers with another shape must
            // put the section in its error state, not break the page while it renders.
            if (!isBackgroundEligibilityResult(result))
              throw new Error('invalid eligibility');
            return result;
          },
          false,
        );
      } while (this.backgroundEligibilityQueued);
    } finally {
      this.backgroundEligibilityRefresh = null;
    }
  }

  clearSetupDraftFeedback(): void {
    this.commits.clearSetupDraftFeedback();
  }

  async commitSetupPair(pair: ModelPair | null): Promise<boolean> {
    const saved = await this.commits.commitSetupPair(
      pair,
      this.setupModel().data?.undoBaseline ?? null,
      this.setupReceiptHandler(),
    );
    this.startBackgroundEligibilityRefresh();
    return saved;
  }

  async undoSetupPair(): Promise<boolean> {
    if (!this.setupUndoEntry()) return false;
    const saved = await this.commits.undoSetupPair(this.setupReceiptHandler());
    this.startBackgroundEligibilityRefresh();
    return saved;
  }

  private setupReceiptHandler(): (receipt: WizardSetSetupModelResult) => void {
    const scopeKey = this.workspace.scopeKey();
    return ({ state, committed, commitSeq }) => {
      if (this.workspace.scopeKey() !== scopeKey) {
        void this.refreshSetupModel();
        return;
      }
      const store = this.setupModelStore;
      store.generation++;
      store.scopeKey = scopeKey;
      store.value.set({
        status: 'ready',
        data: setupModelData(state, commitSeq, committed),
        error: null,
      });
    };
  }

  async refreshRoute(refresh = true): Promise<void> {
    await this.readRoute(refresh);
    this.startBackgroundEligibilityRefresh();
  }

  private readRoute(refresh: boolean): Promise<void> {
    return this.read(this.routeStore, async () => {
      const result = await this.require('auth:getEffectiveRoute', { refresh });
      return {
        route: result.route,
        ready: result.ready,
        driverProviderId: result.driverProviderId,
        resolvedAuthModality: result.resolvedAuthModality,
        resolvedModel: result.resolvedModel,
        storedAuthMethodScope: result.storedAuthMethodScope,
        authMethodIsUnset:
          result.storedAuthMethodDiagnostic === null ||
          result.storedAuthMethodDiagnostic.trim() === '',
        providers: result.providers,
        lastSuccessfulProbeAt: result.lastSuccessfulProbeAt,
        lastFailedProbeAt: result.lastFailedProbeAt,
        probedAt: result.probedAt,
        fromCache: result.fromCache,
        blockers: result.blockers.map((blocker) =>
          blocker.startsWith('authMethod is unset or unrecognized')
            ? 'Choose a provider to start the main agent.'
            : blocker,
        ),
      };
    });
  }

  /**
   * Host catalogue and stored setup facts; never use the shipped default as configuration evidence.
   * Tiers are the MAIN-AGENT mapping: the wizard's Models step edits what the main agent uses on this
   * connection. CLI sub-agent tiers (`cliAgent`) belong to the CLI agent editor, not to connection setup.
   */
  private readonly setupStore = createSectionStore<{
    providerId: string;
    baseUrl: string | null;
    customName?: string;
    customProtocol?: 'openai' | 'anthropic';
    tiers: { sonnet: string | null; opus: string | null; haiku: string | null };
  }>();
  readonly connectionSetup = this.view(this.setupStore);
  async refreshConnectionSetup(providerId: string): Promise<void> {
    this.setupStore.value.set({ status: 'unloaded', data: null, error: null });
    await this.read(this.setupStore, async () => {
      const [endpoint, tiers] = await Promise.all([
        this.require('llm:getProviderBaseUrl', { provider: providerId }),
        this.require('provider:getModelTiers', {
          providerId,
          scope: 'mainAgent',
        }),
      ]);
      const custom = this.connections().data?.find(
        (entry) => entry.id === providerId,
      )?.custom
        ? (await this.require('provider:listCustomEntries', {})).entries.find(
            (entry) => entry.id === providerId,
          )
        : undefined;
      return {
        providerId,
        baseUrl: endpoint.baseUrl ?? custom?.baseUrl ?? endpoint.defaultBaseUrl,
        tiers: {
          sonnet: tiers.sonnet ?? custom?.defaultTiers?.sonnet ?? null,
          opus: tiers.opus ?? custom?.defaultTiers?.opus ?? null,
          haiku: tiers.haiku ?? custom?.defaultTiers?.haiku ?? null,
        },
        ...(custom
          ? { customName: custom.name, customProtocol: custom.lane }
          : {}),
      };
    });
  }

  /**
   * Model lists for the delegated CLIs (codex, copilot, cursor, antigravity, opencode, pi, grok). These are
   * CLI names, not provider-registry ids, so they come from agent:listCliModels, never provider:listModels.
   * Loaded on demand: the host may fetch remote catalogues.
   */
  private readonly delegatedModelsStore =
    createSectionStore<RpcMethodResult<'agent:listCliModels'>>();
  readonly delegatedModelOptions = this.view(this.delegatedModelsStore);
  async refreshDelegatedModelOptions(): Promise<void> {
    await this.read(this.delegatedModelsStore, () =>
      this.require('agent:listCliModels', undefined),
    );
  }

  private readonly cliTestStore = createSectionStore<ProvidersCliTest>();
  readonly cliTest = this.view(this.cliTestStore);
  /** The row the current (or last) Test ran for. */
  private cliTestRunId: string | null = null;
  /** System lanes use detection and Claude's account probes, rather than the instance registry. */
  async testSystemLane(
    cli: SystemCliType,
    account?: { profileId: string } | 'ambient',
  ): Promise<void> {
    const selection =
      this.accounts?.state('claude')().snapshot?.selections.lane.selection;
    const selected =
      account ?? (selection?.kind === 'named' ? selection : 'ambient');
    await this.runLaneTest(cli, () =>
      testSystemLane(
        (method, params) => this.require(method, params),
        cli,
        selected,
      ),
    );
  }

  /** One run only: clear stale results; the helper keeps the host timeout and fixed-copy allowlist (Gate V 36 S1, M1). */
  async testCliConnection(id: string): Promise<void> {
    await this.runLaneTest(id, () =>
      testInstanceLane(
        (method, params, timeout) => this.require(method, params, timeout),
        id,
      ),
    );
  }
  private async runLaneTest(
    id: string,
    request: () => Promise<ProvidersCliTest>,
  ): Promise<void> {
    this.cliTestStore.value.set({
      status: 'unloaded',
      data: null,
      error: null,
    });
    this.cliTestRunId = id;
    await readSection(this.cliTestStore, this.workspace, request, false);
  }

  /**
   * M8: the last Test describes the key, name and tiers it ran with; a write to any of them drops it (and discards an
   * in-flight run for that instance, which started before the change).
   */
  clearCliTest(id: string): void {
    if (this.cliTestRunId !== id) return;
    this.cliTestRunId = null;
    this.cliTestStore.generation += 1;
    this.cliTestStore.value.set({
      status: 'unloaded',
      data: null,
      error: null,
    });
  }
  /**
   * An empty key clears the stored secret. Read-back checks the secrets store alone
   * (`cursorApiKeyStored`): `cursorApiKeyConfigured` also counts `CURSOR_API_KEY`, which would make
   * a successful clear read back as a failure while the env var is set (TASK_2026_551).
   */
  async saveCursorCredential(
    apiKey: string,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    const stored = !!apiKey.trim();
    return this.runCommit(
      [
        {
          fields: ['Cursor credential'],
          write: async () =>
            (await this.require('agent:setConfig', { cursorApiKey: apiKey }))
              .success,
          readBack: async () =>
            (await this.require('agent:getConfig', undefined))
              .cursorApiKeyStored === stored,
        },
      ],
      context,
    );
  }

  /** Non-secret metadata of a user-defined connection, read with the connections; null until loaded. */
  customEntry(id: string): ProvidersCustomEntry | null {
    return this.customEntries().data?.find((entry) => entry.id === id) ?? null;
  }

  async refreshConnections(): Promise<void> {
    await this.readConnectionSections();
    this.startBackgroundEligibilityRefresh();
  }

  private async readConnectionSections(): Promise<void> {
    // One host read feeds both sections; each keeps its own generation and workspace scope.
    const custom = this.require('provider:listCustomEntries', {}).then(
      (result) => setCustomProviderEntries(result.entries).accepted,
    );
    await Promise.all([
      this.read(this.customEntriesStore, async () =>
        (await custom).map(
          ({ id, name, baseUrl, lane, modelsEndpoint, helpUrl, pricing }) => ({
            id,
            name,
            baseUrl,
            lane,
            modelsEndpoint,
            helpUrl,
            pricing,
          }),
        ),
      ),
      this.readConnections(custom),
    ]);
  }
  private async readConnections(
    custom: Promise<readonly ProvidersCustomEntry[]>,
  ): Promise<void> {
    await this.read(
      this.connectionsStore,
      async (): Promise<readonly SettingsConnection[]> => {
        const [status, accepted, auth] = await Promise.all([
          this.require('auth:getApiKeyStatus', {}),
          custom,
          this.require('auth:getAuthStatus', {}),
        ]);
        const customIds = new Set(accepted.map((entry) => entry.id));
        const home = auth.codexHome;
        const stableHome =
          home?.installed && !home.busy && home.reason !== 'stale'
            ? home
            : undefined;
        const entries = getAllAnthropicProviders();
        const savedSetupIds = new Set(
          await Promise.all(
            entries
              .filter((entry) => entry.isLocal)
              .map(async (entry) => {
                const endpoint = await this.require('llm:getProviderBaseUrl', {
                  provider: entry.id,
                });
                return endpoint.baseUrl ? entry.id : null;
              }),
          ),
        );
        // A provider-session entry is offered only when this host reports its profile's status row.
        // The Gemini pair is always offered, so both cards render on every host.
        const offered = entries.filter(
          (entry) =>
            !entry.providerSession ||
            isGeminiConnectionId(entry.id) ||
            auth.providerSessionStatus?.[entry.providerSession] !== undefined,
        );
        const connections: SettingsConnection[] = offered.map(
          (entry): SettingsConnection => {
            const sessionRow = entry.providerSession
              ? auth.providerSessionStatus?.[entry.providerSession]
              : undefined;
            // An API connection's key lives under its mapped slot; every other id is its own slot.
            const slot = nativeApiKeySlotFor(entry.id) ?? entry.id;
            const host =
              isCodexConnectionId(entry.id) || entry.id === 'antigravity-cli'
                ? undefined
                : status.providers.find(
                    (provider) => provider.provider === slot,
                  );
            const nativeKey = isNativeApiProviderId(entry.id)
              ? auth.nativeApiKeyStatus?.[entry.id]
              : undefined;
            const codexKey =
              entry.id === 'codex-api'
                ? auth.nativeApiKeyStatus?.['codex-api']
                : undefined;
            const keyUnreadable =
              host?.keyUnreadable === true ||
              nativeKey?.status === 'unreadable';
            const hasKey =
              codexKey?.status === 'saved' || host?.hasApiKey === true;
            const hint =
              codexKey?.status === 'saved' ? codexKey.keyHint : host?.keyHint;
            const nativeUnavailable =
              !nativeKey || nativeKey.status === 'disabled';
            // Native CLI auth has no stored setup of its own; an installed CLI is the connection.
            // An API connection never counts the CLI's sign-in as its own (no fallback).
            const authenticated = isNativeApiProviderId(entry.id)
              ? false
              : sessionRow
                ? sessionRow.installed && sessionRow.authenticated
                : entry.id === 'openai-codex'
                  ? stableHome?.homeAccount === 'chatgpt' &&
                    !auth.codexTokenStale
                  : entry.nativeAuth
                    ? auth.claudeCliInstalled === true
                    : false;

            return {
              id: entry.id,
              name: connectionDisplayName(entry.id) ?? entry.name,
              hasKey: !keyUnreadable && hasKey,
              ...(codexKey &&
              codexKey.status !== 'disabled' &&
              codexKey.revision !== undefined &&
              Number.isSafeInteger(codexKey.revision) &&
              codexKey.revision >= 0
                ? { keyRevision: codexKey.revision }
                : {}),
              ...(isCodexConnectionId(entry.id) && home
                ? { codexHome: home }
                : {}),
              ...hostKeyHint(!keyUnreadable && hasKey ? hint : undefined),
              // An unreadable key (M-6) is unknown, not absent: configured, with no hint and `hasKey` false.
              ...(keyUnreadable ? { keyUnreadable: true } : {}),
              ...(isNativeApiProviderId(entry.id)
                ? {
                    runtimeInstalled:
                      entry.id === 'codex-api'
                        ? home?.installed === true
                        : sessionRow?.installed === true,
                    ...(nativeUnavailable
                      ? { nativeUnavailable: true as const }
                      : {}),
                  }
                : {}),
              configured:
                hasKey ||
                keyUnreadable ||
                customIds.has(entry.id) ||
                savedSetupIds.has(entry.id) ||
                (!isNativeApiProviderId(entry.id) &&
                  sessionRow?.authenticationCheckedOnOpen === true) ||
                authenticated,
              custom: customIds.has(entry.id),
              defaultsResolvable: !!entry.defaultTiers,
              authMode: isNativeApiProviderId(entry.id)
                ? 'apiKey'
                : entry.nativeAuth || entry.providerSession
                  ? 'cli'
                  : entry.authType === 'oauth'
                    ? 'oauth'
                    : entry.isLocal
                      ? entry.requiresProxy
                        ? 'local-proxy'
                        : 'local-native'
                      : 'apiKey',
              accountLabel: null,
              tokenStale:
                entry.id === 'openai-codex' && auth.codexTokenStale === true,
            };
          },
        );
        connections.unshift({
          id: 'anthropic',
          name: CONNECTION_DISPLAY_NAMES.anthropic,
          authMode: 'apiKey',
          hasKey: auth.hasApiKey,
          configured: auth.hasApiKey,
          custom: false,
          defaultsResolvable: false,
          accountLabel: null,
          tokenStale: false,
          ...hostKeyHint(auth.hasApiKey ? auth.apiKeyHint : undefined),
        });
        return connections;
      },
    );
  }

  /** The drawer's "Check connection": the host check when it has one, then the route re-read carrying `lastCheck`. */
  readonly connectionCheck = this.setup.connectionCheck;
  checkProviderConnection(providerId: string): Promise<void> {
    return this.setup.checkConnection(providerId, this.setupHooks);
  }
  /** Only supported host login operations run; launch acknowledgements are not authentication. */
  performExternalAuth(
    providerId: string | null,
    action: ProvidersExternalAuthAction,
    options?: { readonly silent?: boolean },
  ): Promise<void> {
    return this.setup.performExternalAuth(
      providerId,
      action,
      this.setupHooks,
      options,
    );
  }
  /**
   * Store setup without selecting it, then optionally activate only after all earlier writes succeed.
   * Resolves `false` when refused because another save is in flight (see `ProvidersCommitService.run`).
   */
  connectProvider(
    draft: ProvidersConnectionDraft,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.setup.connectProvider(draft, context, this.setupHooks);
  }
  /**
   * Select an existing connection for the main agent. Tier mapping is left to `auth:saveSettings`,
   * whose autoMapProviderTiers fills only UNSET main-agent tiers; the user's existing tiers stay.
   */
  activateConnection(
    providerId: string,
    applyTo: SettingScope,
    context: ProvidersEditContext,
  ): Promise<{
    started: boolean;
    selectionReread: 'ok' | 'failed' | 'not-run';
  }> {
    return this.setup.activateConnection(
      providerId,
      applyTo,
      context,
      this.setupHooks,
    );
  }
  /** Probe is non-mutating. A caller-owned credential is never copied into a signal. */
  verifyDraft(params: AuthVerifyDraftConnectionParams): Promise<void> {
    return this.setup.verifyDraft(params);
  }
  cancelVerification(
    params?: AuthCancelDraftVerificationParams,
  ): Promise<AuthCancelDraftVerificationResult> {
    return this.setup.cancelVerification(params);
  }

  // Writes for the redesigned surface. Each resolves `false` when refused because another save is
  // in flight, and reports through `commit()` like every other save (D15).
  /** D4: deletes one stored key without changing the auth method or resetting the SDK. */
  deleteStoredKey(
    providerId: string,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.setup.deleteStoredKey(providerId, context, this.setupHooks);
  }
  /** Blocked with "Switch the main agent first." while the connection drives the main agent. */
  removeCustomEntry(
    id: string,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.setup.removeCustomEntry(id, context, this.setupHooks);
  }
  /** Help URL and pricing: metadata, saved without a connection check. */
  updateCustomEntryFields(
    id: string,
    changes: Partial<Pick<ProvidersCustomEntry, 'helpUrl' | 'pricing'>>,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.setup.updateCustomEntryFields(
      id,
      changes,
      context,
      this.setupHooks,
    );
  }
  /** D7: base URL and/or models endpoint, saved only with a verified probe of this connection. */
  updateCustomEntryEndpoint(
    id: string,
    changes: Partial<Pick<ProvidersCustomEntry, 'baseUrl' | 'modelsEndpoint'>>,
    probeId: string,
    context: ProvidersEditContext,
    apiKey?: string,
  ): Promise<boolean> {
    return this.setup.updateCustomEntryEndpoint(
      id,
      changes,
      probeId,
      context,
      this.setupHooks,
      apiKey,
    );
  }
  updateLocalBaseUrl(
    providerId: string,
    baseUrl: string,
    probeId: string,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.setup.updateLocalBaseUrl(
      providerId,
      baseUrl,
      probeId,
      context,
      this.setupHooks,
    );
  }
  /** An empty `modelId` clears the stored main-agent tier (the provider default applies). */
  setMainAgentTier(
    providerId: string,
    tier: ProvidersModelTier,
    modelId: string,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.runCommit(
      [this.commits.mainAgentTierOperation(providerId, tier, modelId)],
      context,
    );
  }
  /** D5: the instance's own tier mapping, always written as the full object. */
  setCliInstanceTiers(
    id: string,
    tiers: Partial<Record<ProvidersModelTier, string>>,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.runCommit(
      [this.commits.cliInstanceTiersOperation(id, tiers)],
      context,
    );
  }

  /** Supply concrete provider/auth-key paths, never the allowlist's <...> families. */
  async refreshScopes(keys: readonly string[] = this.scopeKeys): Promise<void> {
    this.scopeKeys = [...new Set(keys)];
    const requested = this.scopeKeys;
    await this.read(this.scopesStore, () =>
      this.require('config:getScopes', { keys: requested }),
    );
  }
  async refreshModel(): Promise<void> {
    await this.read(this.modelStore, () =>
      this.require('config:model-get', {}),
    );
  }
  async refreshEffort(): Promise<void> {
    if (this.effortChanges.pending()) return;
    this.effortRevision.set(this.effortChanges.revision());
    await this.read(this.effortStore, () =>
      this.require('config:effort-get', {}),
    );
  }
  async refreshMemory(): Promise<void> {
    await this.read(
      this.memoryStore,
      async () => (await this.require('memory:getTriggers', {})).triggers,
    );
  }
  async refreshEnhancement(): Promise<void> {
    if (!this.vscode.isAvailableRemotely('settings:get')) return;
    await this.read(this.enhancementStore, async () => {
      const [provider, model, timeoutMs] = await Promise.all(
        (['provider', 'model', 'timeoutMs'] as const).map(async (field) => {
          const result = await this.require('settings:get', {
            key: PROVIDERS_ENHANCEMENT_KEYS[field],
          });
          if (!result.success)
            throw new Error('Enhancement settings unavailable');
          return result.value;
        }),
      );
      if (
        typeof provider !== 'string' ||
        typeof model !== 'string' ||
        typeof timeoutMs !== 'number' ||
        !Number.isFinite(timeoutMs)
      )
        throw new Error('Enhancement settings unavailable');
      return { provider, model: model === 'inherit' ? '' : model, timeoutMs };
    });
  }
  async refreshIntern(): Promise<void> {
    if (!this.vscode.isAvailableRemotely('settings:get')) return;
    await this.read(this.internStore, () =>
      this.readRolePair(PROVIDERS_INTERN_KEYS, 'Intern settings unavailable'),
    );
  }
  async refreshVoiceRefiner(): Promise<void> {
    if (!this.vscode.isAvailableRemotely('settings:get')) return;
    await this.read(this.voiceRefinerStore, () =>
      this.readRolePair(
        PROVIDERS_VOICE_REFINER_KEYS,
        'Voice refiner settings unavailable',
      ),
    );
  }
  /**
   * Reads one background role's provider and model keys. An unset key has no
   * registered default and reads back `undefined`: the role follows the main
   * agent, so it stays absent rather than failing the section.
   */
  private async readRolePair(
    keys: { readonly provider: string; readonly model: string },
    unavailable: string,
  ): Promise<{ provider?: string; model?: string }> {
    const [provider, model] = await Promise.all(
      (['provider', 'model'] as const).map(async (field) => {
        const result = await this.require('settings:get', { key: keys[field] });
        if (!result.success) throw new Error(unavailable);
        const value: unknown = result.value;
        if (value !== undefined && value !== null && typeof value !== 'string')
          throw new Error(unavailable);
        return value ?? undefined;
      }),
    );
    return {
      ...(provider !== undefined ? { provider } : {}),
      ...(model !== undefined ? { model } : {}),
    };
  }
  /** The newest lane reads (orchestration, CLI agents); `redetectClis()` waits for them. Never rejected. */
  private orchestrationRead: Promise<void> = Promise.resolve();
  private cliAgentsRead: Promise<void> = Promise.resolve();
  async refreshCliAgents(): Promise<void> {
    const read = this.read(this.cliStore, async () =>
      parseCliAgents((await this.require('ptahCli:list', {})).agents),
    );
    this.cliAgentsRead = read;
    await read;
  }
  /** The CLI summary omits pinned models. Project only model fields from persisted non-secret configuration. */
  async refreshCliModels(): Promise<void> {
    if (!this.vscode.isAvailableRemotely('settings:get')) return;
    await this.read(this.cliModelsStore, async () => {
      const result = await this.require('settings:get', {
        key: 'ptahCliAgents',
      });
      if (!result.success || !Array.isArray(result.value))
        throw new Error('CLI models unavailable');
      const models: Record<
        string,
        Pick<PtahCliConfig, 'selectedModel' | 'tierMappings'>
      > = {};
      for (const item of result.value as unknown[]) {
        if (
          !item ||
          typeof item !== 'object' ||
          !('id' in item) ||
          typeof item.id !== 'string'
        )
          throw new Error('Invalid CLI configuration');
        const selectedModel =
          'selectedModel' in item ? item.selectedModel : undefined;
        if (selectedModel !== undefined && typeof selectedModel !== 'string')
          throw new Error('Invalid CLI model');
        const tiers = 'tierMappings' in item ? item.tierMappings : undefined;
        if (tiers !== undefined && (!tiers || typeof tiers !== 'object'))
          throw new Error('Invalid CLI tiers');
        const mappings: { sonnet?: string; opus?: string; haiku?: string } = {};
        for (const tier of ['sonnet', 'opus', 'haiku'] as const) {
          if (tiers && typeof tiers === 'object' && tier in tiers) {
            const value: unknown = (tiers as Record<string, unknown>)[tier];
            if (typeof value !== 'string')
              throw new Error('Invalid CLI tier model');
            mappings[tier] = value;
          }
        }
        Object.defineProperty(models, item.id, {
          enumerable: true,
          value: { selectedModel, tierMappings: mappings },
        });
      }
      return models;
    });
  }
  /** Discover the concrete provider-scoped keys; raw authentication enum values never enter render state. */
  async refreshMainSources(): Promise<void> {
    if (this.effortChanges.pending()) return;
    this.sourcesRevision.set(this.effortChanges.revision());
    await this.read(this.mainSourcesStore, async () => {
      const auth = await this.require('auth:getAuthStatus', {});
      if (!['apiKey', 'claudeCli', 'thirdParty'].includes(auth.authMethod))
        throw new Error('Authentication source unavailable');
      // Public settings namespace: provider.<authKey>.selectedModel / reasoningEffort (plan target key map).
      const authKey =
        auth.authMethod === 'thirdParty'
          ? `thirdParty.${auth.anthropicProviderId}`
          : auth.authMethod;
      const model = `provider.${authKey}.selectedModel`,
        effort = `provider.${authKey}.reasoningEffort`;
      const scopes = await this.require('config:getScopes', {
        keys: [model, effort],
      });
      return {
        model: scopes.entries.find((entry) => entry.key === model),
        effort: scopes.entries.find((entry) => entry.key === effort),
      };
    });
  }
  /**
   * A failed read drops the previous value: a stale Cursor flag would read as a current "Set".
   * The section shows its error and Retry instead.
   */
  async refreshOrchestration(
    missingFields: readonly string[] = [],
  ): Promise<void> {
    const read = readSection(
      this.orchestrationStore,
      this.workspace,
      async (): Promise<ProvidersOrchestration> => {
        const parsed = parseOrchestration(
          await this.require('agent:getConfig', undefined),
        );
        return {
          ...parsed,
          missingFields: [
            ...new Set([...(parsed.missingFields ?? []), ...missingFields]),
          ],
        };
      },
      false,
    );
    this.orchestrationRead = read;
    await read;
  }
  /**
   * Re-detects installed CLIs, then rereads everything derived from them. A failed detection
   * leaves `cliDetection()` in error and rereads nothing. Each call decides on its own detection
   * result, not the shared section, which an overlapping call may have replaced, and returns it
   * so callers can do the same. A newer lane read (the table's Retry) that supersedes a read-back
   * publishes nothing for it, so the call also waits for the newest orchestration and CLI-agent
   * reads: when it resolves, those two sections are settled, not the snapshot from before it.
   */
  async redetectClis(): Promise<boolean> {
    this.redetectRuns.update((runs) => runs + 1);
    try {
      let detected = false;
      let missingFields: readonly string[] = [];
      await this.read(this.detectionStore, async () => {
        const { clis } = await this.require('agent:detectClis', undefined);
        detected = true;
        const parsed = parseDetectedClis(clis);
        missingFields = parsed.missingFields;
        return parsed.clis;
      });
      if (!detected) return false;
      await Promise.all([
        this.refreshOrchestration(missingFields),
        this.refreshCliAgents(),
        ...(this.vscode.isAvailableRemotely('settings:get')
          ? [this.refreshCliModels()]
          : []),
      ]);
      let reads: readonly Promise<void>[];
      do {
        reads = [this.orchestrationRead, this.cliAgentsRead];
        await Promise.all(reads);
      } while (
        reads[0] !== this.orchestrationRead ||
        reads[1] !== this.cliAgentsRead
      );
      return true;
    } finally {
      this.redetectRuns.update((runs) => runs - 1);
    }
  }
  async refreshTiers(
    params: RpcMethodParams<'provider:getModelTiers'>,
  ): Promise<void> {
    const changed =
      this.tierRequest?.providerId !== params.providerId ||
      this.tierRequest?.scope !== params.scope;
    this.tierRequest = { ...params };
    // Never show the preceding provider's mappings while a different provider loads.
    if (changed)
      this.tiersStore.value.set({
        status: 'unloaded',
        data: null,
        error: null,
      });
    await this.read(this.tiersStore, () =>
      this.require('provider:getModelTiers', params),
    );
  }

  scopeEntry(key: string): ScopedSettingEntry | null {
    return (
      this.scopes().data?.entries.find((entry) => entry.key === key) ??
      Object.values(this.mainSources().data ?? {}).find(
        (entry) => entry?.key === key,
      ) ??
      null
    );
  }
  groupScope(keys: readonly string[]): SettingScope | 'mixed' | null {
    const entries = keys.map((key) => this.scopeEntry(key));
    if (!entries.length || entries.some((entry) => !entry)) return null;
    const scopes = new Set(entries.map((entry) => entry?.scope));
    return scopes.size === 1 ? (entries[0]?.scope ?? null) : 'mixed';
  }
  writeScopes(key: string): readonly SettingScope[] {
    if (this.scopes().status !== 'ready') return [];
    return (
      this.scopeEntry(key)?.supportedTargets.filter(
        (target) =>
          target !== 'workspace' || this.scopes().data?.activePath !== null,
      ) ?? []
    );
  }
  reviewContext(): ProvidersEditContext | null {
    const scopes = this.scopes();
    return scopes.status === 'ready' && scopes.data
      ? {
          scopeKey: this.workspace.scopeKey(),
          activePath: scopes.data.activePath,
        }
      : null;
  }

  /**
   * Commands never retain credentials in service state; only field names enter commit feedback.
   * Every commit command resolves `false` when refused because another save is in flight (nothing
   * was written and `commit()` still describes the in-flight save), otherwise `true`.
   */
  async saveSettings(
    patch: ProvidersSettingsPatch,
    context: ProvidersEditContext,
  ): Promise<boolean> {
    if (patch.orchestration?.cliLaneDefaults) {
      const rows = patch.orchestration.cliLaneDefaults;
      return this.runCommit(
        laneDefaultOperations(
          rows,
          (method, params) => this.require(method, params),
          {
            isRemoteClient: this.vscode.isRemoteClient,
            fullAutoAvailable: this.vscode.fullAutoAvailable,
            detectedClis: this.orchestration().data?.detectedClis,
          },
        ),
        context,
      );
    }
    const operations = this.commits.operations(patch);
    return this.runCommit(operations, context, () => {
      const authTarget = patch.auth?.applyTo ?? 'global';
      if (
        patch.auth &&
        (!this.writeScopes('authMethod').includes(authTarget) ||
          (patch.auth.anthropicProviderId !== undefined &&
            !this.writeScopes('anthropicProviderId').includes(authTarget)))
      )
        return false;
      return [patch.model, patch.effort].every(
        (value) =>
          !value ||
          value.applyTo !== 'workspace' ||
          context.activePath !== null,
      );
    });
  }

  async clearWorkspaceOverride(
    context: ProvidersEditContext,
  ): Promise<boolean> {
    return this.runCommit(
      [
        {
          fields: ['Main agent authentication overrides'],
          write: async () =>
            (await this.require('auth:clearWorkspaceOverride', {})).success,
        },
      ],
      context,
    );
  }

  async clearScopeOverride(
    key: string,
    target: 'nearest' | 'all-above-global',
    context: ProvidersEditContext,
  ): Promise<boolean> {
    let clearedResult: ConfigClearScopeOverrideResult | null = null;
    return this.runCommit(
      [
        {
          fields: [key],
          write: async () => {
            const result: ConfigClearScopeOverrideResult = await this.require(
              'config:clearScopeOverride',
              { key, target },
            );
            clearedResult = result;
            return (
              result.success &&
              (target !== 'all-above-global' ||
                result.resolvesFrom === 'global')
            );
          },
          readBack: async () => {
            if (!clearedResult) throw new Error('Clear result not confirmed');
            const scopes = await this.require('config:getScopes', {
              keys: [key],
            });
            if (scopes.activePath !== context.activePath)
              throw new Error('Workspace changed');
            const entry = scopes.entries.find((entry) => entry.key === key);
            if (!entry) throw new Error('Scope not confirmed');
            return (
              clearedResult.success &&
              entry.scope === clearedResult.resolvesFrom &&
              (target !== 'all-above-global' || entry.scope === 'global')
            );
          },
        },
      ],
      context,
      () => this.scopeEntry(key)?.hasOverride === true,
    );
  }

  /** The commit pipeline reads and refreshes the sections this facade owns, in this order. */
  private readonly commitHooks: ProvidersCommitHooks = {
    refreshScopes: () => this.refreshScopes(),
    refresh: () => this.refresh(),
    scopes: () => this.scopes(),
    sectionsReady: () =>
      [
        this.route(),
        this.scopes(),
        this.mainSources(),
        this.model(),
        this.effort(),
        this.memory(),
        ...(this.vscode.isAvailableRemotely('settings:get')
          ? [
              this.enhancement(),
              this.intern(),
              this.voiceRefiner(),
              this.cliModels(),
            ]
          : []),
        // On a device, check only the tier request and generation actually
        // included in this refresh, so a later Models open or provider switch
        // cannot make a completed refresh report failure.
        ...(this.vscode.isRemoteClient &&
        this.refreshIncludedTierGeneration !== null &&
        this.tiersStore.generation === this.refreshIncludedTierGeneration
          ? [this.tiers()]
          : []),
        this.setupModel(),
        this.cliAgents(),
        this.orchestration(),
        this.connections(),
      ].every((state) => state.status === 'ready'),
  };
  /** Connection setup reads the catalogue and write targets, and commits through the same hooks. */
  private readonly setupHooks: ProvidersConnectionSetupHooks = {
    connections: () => this.connections(),
    writeScopes: (key) => this.writeScopes(key),
    commit: this.commitHooks,
    refreshConnections: () => this.refreshConnections(),
    refreshRoute: (refresh) => this.refreshRoute(refresh),
    route: () => this.route(),
    refreshAuthStatus: () => this.authState.refreshAuthStatus(),
  };
  /** Resolves `false` when refused because another save is in flight (see `ProvidersCommitService.run`). */
  private runCommit(
    operations: readonly SaveOperation[],
    context: ProvidersEditContext,
    allowed?: () => boolean,
  ): Promise<boolean> {
    return this.commits.run(operations, context, this.commitHooks, allowed);
  }
  private freshEffortView<T>(
    store: SectionStore<T>,
    readRevision: () => number,
  ) {
    return effortFreshSectionView(
      store,
      readRevision,
      this.workspace,
      this.effortChanges,
    );
  }
  private view<T>(store: SectionStore<T>) {
    return sectionView(store, this.workspace);
  }
  private read<T>(
    store: SectionStore<T>,
    request: () => Promise<T>,
  ): Promise<void> {
    return readSection(store, this.workspace, request);
  }
  private require<T extends RpcMethodName>(
    method: T,
    params: RpcMethodParams<T>,
    timeout?: number,
  ): Promise<RpcMethodResult<T>> {
    return requireRpcData(this.rpc, method, params, timeout);
  }
}
