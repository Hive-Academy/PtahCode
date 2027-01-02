/**
 * Plan-limit owner discovery (TASK_2026_596, Component 10b; Req 6.6, 7, 8).
 *
 * Decides, in the backend, which quota owners the dashboard and a session
 * view show, and how each one is read. No secret crosses this boundary: a
 * target names where its credential lives, never the credential.
 *
 * ## Sources, in order
 *
 * 1. **The dashboard's selected provider**, resolved through the established
 *    route logic `resolveEffectiveAuthRoute`. Discovery assembles the config
 *    and the provider snapshot that function needs (see {@link routeInput}):
 *    - `claude-cli` → the Claude account of a live native session, read
 *      through that session's probe handle; "no open session" without one.
 *    - `anthropic` on an API key → never read; its Ptah-recorded spend
 *      (`apiKeyUsage`) when the spend ledger is bound, else `unsupported-auth`.
 *    - `openai-codex` → ChatGPT plan only on a verified subscription.
 *    - `codex-api` → spend at the default home, independent of its current login.
 *    - `ollama-cloud`, `opencode-go`, `opencode-zen` → the stored provider key.
 *    - a provider-session entry (`antigravity-cli`, `grok-cli`, OpenCode) →
 *      its CLI's own account owner, read like its CLI-store card.
 *    - anything else → `provider-unsupported`, never read.
 * 2. **Local CLI stores**: installed `opencode`, `antigravity`, and `grok`.
 * 3. **Stored named Claude accounts**, read from their usage directories.
 * 4. **The requested sessions' owners**, from the resolver's session route.
 *    A session admitted on a named Claude account is read only from its own
 *    query, and only while that session still holds the same record, query
 *    and immutable binding (route, revision, auth epoch) it held when the
 *    read began; a late answer from a replaced query is discarded and the
 *    owner stays unknown for that route and session. Discovery holds no
 *    certified route for such a session, so its card lists the proved owner
 *    with ledger evidence and "no open session" when no earlier source
 *    listed it. A failed proof stays unresolved for that session.
 * 5. **Lane owners from detection**: installed `codex` subscription and shared API history.
 * 6. **Configured Ollama Cloud**: the provider key or a cloud decision.
 *    A decision without a key is listed as unsupported without a read.
 * 7. **Enabled Ptah CLI agents** on Ollama Cloud (Glm included). A
 *    missing key is still listed and reads `unsupported-config`; a
 *    placeholder reads `unsupported-auth`; neither reaches the network.
 * 8. **Ledger-only owners**: the view's `ownerKeys` (runs that recorded an
 *    owner), then owners with active evidence. Each is listed only when no
 *    live source above named it, from ledger evidence alone, with no read —
 *    so an old account is never read as, or shown as, the current one. The
 *    status is the one `planOwnerRead` already knows for that owner (an
 *    Anthropic API key stays `unsupported-auth`); `service-unavailable` only
 *    when the owner would need a live read.
 *
 * The selected `claude-cli` provider is the ambient login: its card reads
 * only a session with no named-account binding, never the newest native
 * query of some other account.
 *
 * Owner keys come from `ProviderOwnerResolver` at call time, so a changed
 * account is a new key and a new target (Decision 10). The list is
 * deduplicated by owner key; the first source in the order above to name an
 * owner wins.
 *
 * ## Deadline
 *
 * Detection has its own bounded deadline. CLI source read deadlines start
 * after detection finishes (12 seconds for Codex-home reads, 3 seconds
 * otherwise), but every source also shares the snapshot's 24-second ceiling. A source
 * that throws or misses the deadline is dropped alone, logged at debug; the
 * others still return. `discoverTargets` never rejects.
 */
import { inject, injectable } from 'tsyringe';
import {
  LANE_SPEND_READER,
  TOKENS,
  type Logger,
} from '@ptah-extension/vscode-core';
import type { LaneSpendReader } from '@ptah-extension/platform-core';
import {
  SDK_TOKENS,
  parseQuotaOwnerRef,
  type SessionQuotaProbe,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  claudeOwnerKeyFromIdentityReference,
  quotaOwnerRefFromKey,
  resolveEffectiveAuthRoute,
  unknownOwnerKey,
  type ActiveProviderResolver,
  type EffectiveRouteConfig,
  type EffectiveRouteProvider,
  type ICodexAuthService,
  type PlanLimitLedgerService,
  type PlanOwnerTarget,
  type ProviderOwnerResolver,
} from '@ptah-extension/auth-providers';
import type { ClaudeUsageProfileRoots } from '@ptah-extension/auth-providers-tokens';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  SLOW_LIMIT_LOOKUP_DEADLINE_MS,
  limitLookupDeadlineMs,
  LIMIT_LOOKUP_DEADLINE_MS,
  getAllAnthropicProviders,
  getProviderSessionProfile,
  type AnthropicProvider,
  type ApiLaneSpend,
  type CliDetectionResult,
  type PlanLimitOwnerSnapshot,
  type ExternalProviderSessionProfileId,
  type PtahCliSummary,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import { CLI_AGENT_RUNTIME_TOKENS } from '../../di/tokens';
import { copilotLaneOwner, geminiLaunchOwner } from './lane-owner.resolver';
import {
  NO_OPEN_SESSION,
  namedSourceMaterial,
  planOwnerRead,
  sameSourceBinding,
  snapshotWithoutRead,
  type PlanOwnerKnownStatus,
  type PlanOwnerReadContext,
  type PlanOwnerSourceBinding,
} from './plan-owner-read';

/** Which source named an owner. */
export type PlanOwnerOrigin =
  | 'selected-provider'
  | 'configured-provider'
  | 'cli-store'
  | 'named-account'
  | 'session'
  | 'lane'
  | 'owner-key'
  | 'active-evidence';

/**
 * One owner to show:
 * - `read` — read through `PlanUsageService.getOwnerSnapshot(target)`;
 * - `known` — the snapshot is already complete; the caller must not read it.
 */
export type DiscoveredPlanOwner =
  | {
      readonly kind: 'read';
      readonly origin: PlanOwnerOrigin;
      readonly target: PlanOwnerTarget;
      readonly unknownReason?: PlanLimitOwnerSnapshot['unknownReason'];
      readonly nativeClaudeRoute?: boolean;
      readonly confirmedMissingEmail?: boolean;
    }
  | {
      readonly kind: 'known';
      readonly origin: PlanOwnerOrigin;
      readonly snapshot: PlanLimitOwnerSnapshot;
      /** Historical ledger address when different from the displayed owner. */
      readonly spendOwnerKey?: string;
    };

export interface PlanOwnerDiscoveryRequest {
  /** The dashboard's selected provider: a UI provider id, not a credential. */
  readonly selectedProviderId?: string;
  /** Sessions whose owners the view shows. */
  readonly sessionIds?: readonly string[];
  /** Opaque owner keys of runs the view shows. */
  readonly ownerKeys?: readonly string[];
}

/** Outcome of resolving the account owner for one selected provider route. */
export type SelectedProviderDiscovery =
  | { readonly kind: 'owner'; readonly entry: DiscoveredPlanOwner | undefined }
  | { readonly kind: 'unavailable' };

export type DiscoveryOwnerSource = Pick<
  ProviderOwnerResolver,
  | 'ownerForProviderKey'
  | 'ownerForPtahCli'
  | 'ownerForClaudeAccount'
  | 'ownerForCodexHome'
  | 'ownerForCodexApiHome'
  | 'codexApiSpendOwnerKey'
  | 'resolveCodexHomeOwner'
  | 'ownerForCliStore'
  | 'ownerForOpenCode'
  | 'ownerForAntigravity'
  | 'ownerForSession'
  | 'detailsFor'
>;
export type DiscoveryLedger = Pick<
  PlanLimitLedgerService,
  'snapshotFor' | 'knownOwners' | 'sessionOwners'
>;
export type DiscoveryProbe = Pick<SessionQuotaProbe, 'sessionRoute'>;
export type DiscoveryActiveAuth = Pick<
  ActiveProviderResolver,
  'resolveActiveAuth'
>;
export interface DiscoveryDetection {
  detectAll(): Promise<CliDetectionResult[]>;
}
export interface DiscoveryPtahCliAgents {
  listAgents(): Promise<PtahCliSummary[]>;
}
interface DiscoveryDecisionModel {
  getSelection(): { readonly kind: string };
}
/** The session record fields discovery checks; no directory, no secret. */
export interface DiscoverySessionRecord {
  readonly accountBinding?: PlanOwnerSourceBinding;
  readonly query: unknown;
}
/** `SessionLifecycleManager.find`: which record a session id holds now. */
export interface DiscoverySessions {
  find(idOrTabId: string): DiscoverySessionRecord | undefined;
}

/** Selected providers read through their stored key. */
const STORED_KEY_PROVIDERS: ReadonlySet<string> = new Set([
  'ollama-cloud',
  'opencode-go',
  'opencode-zen',
]);
const CLI_STORE_CLIS = ['opencode', 'antigravity'] as const;

/** What a source's deadline resolves with. */
const TIMED_OUT: unique symbol = Symbol('plan-owner-source-timed-out');
/** Shared ceiling for discovery and the subsequent parallel owner reads. */
const PLAN_LIMIT_SNAPSHOT_BUDGET_MS = 24_000;

@injectable()
export class PlanLimitOwnerDiscoveryService {
  private completedCodexHomeOwner: QuotaOwnerRef | undefined;
  private codexHomeOwnerInFlight: Promise<QuotaOwnerRef> | null = null;
  private retainNextCodexHomeOwner = false;
  /** Entries from a named Claude account or its session. */
  private readonly namedEntries = new WeakSet<DiscoveredPlanOwner>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER)
    private readonly owners: DiscoveryOwnerSource,
    @inject(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER)
    private readonly ledger: DiscoveryLedger,
    @inject(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE)
    private readonly probe: DiscoveryProbe,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER)
    private readonly activeAuth: DiscoveryActiveAuth,
    @inject(TOKENS.CLI_DETECTION_SERVICE)
    private readonly detection: DiscoveryDetection,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SDK_PTAH_CLI_REGISTRY)
    private readonly ptahCliAgents: DiscoveryPtahCliAgents,
    // Optional only for hosts without a session lifecycle; the probe above
    // needs one, so wherever discovery resolves this is registered too. With
    // none, no session can carry a named-account binding.
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly sessionRecords?: DiscoverySessions,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CLAUDE_USAGE_PROFILE_ROOTS, {
      isOptional: true,
    })
    private readonly usageProfiles?: Pick<
      ClaudeUsageProfileRoots,
      'listSignedInAccounts'
    >,
    /**
     * Ptah-observed spend of API-key owners (issue #1583). Absent: API-key
     * owners keep their window-less status with no usage attached.
     */
    @inject(LANE_SPEND_READER, { isOptional: true })
    private readonly laneSpend?: LaneSpendReader,
    /** The default Codex home's sign-in kind; absent: no plan read. */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH, { isOptional: true })
    private readonly codexAuth?: Pick<ICodexAuthService, 'getBillingMode'>,
    @inject(CLI_AGENT_RUNTIME_TOKENS.LANE_ROUTING_DECISION_MODEL_CONFIG, {
      isOptional: true,
    })
    private readonly decisionModel?: DiscoveryDecisionModel,
  ) {}

  /** The owners to show, deduplicated by owner key. Never rejects. */
  async discoverTargets(
    request: PlanOwnerDiscoveryRequest = {},
    deadlineAt = Date.now() + PLAN_LIMIT_SNAPSHOT_BUDGET_MS,
  ): Promise<DiscoveredPlanOwner[] & { discoveryIncomplete?: boolean }> {
    const sessionIds = request.sessionIds ?? [];
    const cachedCodexHomeOwner = this.completedCodexHomeOwner;
    this.completedCodexHomeOwner = undefined;
    const listed = new Map<string, DiscoveredPlanOwner>();
    const add = (entries: ReadonlyArray<DiscoveredPlanOwner | undefined>) => {
      for (const entry of entries) {
        if (!entry) continue;
        const key = ownerOf(entry).key;
        const existing = listed.get(key);
        // An ambient session read of the same owner replaces a stored-directory read: the session
        // can still return usage when the stored directory's OAuth read fails. A named-route session
        // keeps the stored read, which reads that same directory.
        if (
          !existing ||
          (isStoredDirRead(existing) && isAmbientSessionRead(entry))
        )
          listed.set(key, entry);
      }
    };

    // Independent sources start now. Detection has its own deadline; CLI
    // source deadlines begin after it settles. Results retain source order.
    const detected = this.fromSource(
      'detection',
      () => this.detection.detectAll(),
      undefined,
      SLOW_LIMIT_LOOKUP_DEADLINE_MS,
      deadlineAt,
    );
    // Kept apart so a failed or late profile read marks the roster incomplete.
    const named = this.fromSource(
      'named-account',
      () => this.namedAccounts(),
      undefined,
      LIMIT_LOOKUP_DEADLINE_MS,
      deadlineAt,
    );
    // Both sources must see the same provider key, even during rotation.
    // Start the shared lookup only inside a source's deadline.
    let cloudOwner: Promise<QuotaOwnerRef> | undefined;
    const getCloudOwner = () => {
      cloudOwner ??= this.owners.ownerForProviderKey('ollama-cloud');
      return cloudOwner;
    };
    const configuredProvider = this.fromSource(
      'configured-provider',
      async () => [
        this.ollamaCloudEntry(await getCloudOwner(), 'configured-provider'),
      ],
      undefined,
      LIMIT_LOOKUP_DEADLINE_MS,
      deadlineAt,
    );
    const sources: Array<
      Promise<ReadonlyArray<DiscoveredPlanOwner | undefined> | undefined>
    > = [
      this.fromSource(
        'selected-provider',
        async () => [
          await this.selectedProvider(
            request.selectedProviderId,
            sessionIds,
            cachedCodexHomeOwner,
            getCloudOwner,
          ),
        ],
        () => (this.retainNextCodexHomeOwner = true),
        limitLookupDeadlineMs(request.selectedProviderId),
        deadlineAt,
      ),
      detected.then((results) =>
        this.fromSource(
          'cli-store',
          () => this.cliStores(results ?? []),
          undefined,
          LIMIT_LOOKUP_DEADLINE_MS,
          deadlineAt,
        ),
      ),
      named,
      this.fromSource(
        'session',
        () => this.sessions(sessionIds),
        undefined,
        LIMIT_LOOKUP_DEADLINE_MS,
        deadlineAt,
      ),
      detected.then((results) =>
        this.fromSource(
          'lane',
          () => this.detectedLanes(results ?? [], cachedCodexHomeOwner),
          () => (this.retainNextCodexHomeOwner = true),
          SLOW_LIMIT_LOOKUP_DEADLINE_MS,
          deadlineAt,
        ),
      ),
      detected.then((results) =>
        this.fromSource(
          'codex-api',
          async () =>
            isInstalled(results ?? [], 'codex-api') ||
            isInstalled(results ?? [], 'codex')
              ? [this.codexApiEntry('lane')]
              : [],
          undefined,
          LIMIT_LOOKUP_DEADLINE_MS,
          deadlineAt,
        ),
      ),
      configuredProvider,
      this.fromSource(
        'ptah-cli',
        () => this.ptahCliLanes(),
        undefined,
        LIMIT_LOOKUP_DEADLINE_MS,
        deadlineAt,
      ),
      this.fromSource(
        'owner-key',
        () =>
          Promise.resolve(
            this.ledgerOnly(
              parseOwnerKeys(request.ownerKeys ?? []),
              'owner-key',
            ),
          ),
        undefined,
        LIMIT_LOOKUP_DEADLINE_MS,
        deadlineAt,
      ),
      this.fromSource(
        'active-evidence',
        () =>
          Promise.resolve(
            this.ledgerOnly(this.ledger.knownOwners(), 'active-evidence'),
          ),
        undefined,
        LIMIT_LOOKUP_DEADLINE_MS,
        deadlineAt,
      ),
    ];
    for (const entries of await Promise.all(sources)) add(entries ?? []);
    const cloudIncomplete = await this.recheckKeylessCloud(listed, deadlineAt);
    // A session link, active evidence and the selected card can all name
    // one key. Read its spend once, without delaying unrelated owner sources.
    let spendIncomplete = false;
    const entries = await Promise.all(
      [...listed.values()].map(async (entry) => {
        const owner = ownerOf(entry);
        if (!needsSpend(entry)) return entry;
        const result = await this.fromSource(
          owner.providerId,
          () => this.withSpend(entry),
          undefined,
          LIMIT_LOOKUP_DEADLINE_MS,
          deadlineAt,
        );
        if (!result) spendIncomplete = true;
        return result ?? entry;
      }),
    );
    // Ambient native Claude routes in this SDK process use the same config
    // home. Suppress a missing-email route only when exactly one verified
    // ambient account is present. A named account runs in its own directory,
    // so it never vouches for the ambient route; several verified ambient
    // accounts make the fallback ambiguous.
    const verified = new Set(
      entries
        .filter((entry) => !this.namedEntries.has(entry))
        .map(ownerOf)
        .filter(
          (owner) =>
            owner.providerId === 'anthropic' &&
            owner.identityKind === 'account',
        )
        .map((owner) => owner.key),
    );
    const visible = entries.filter((entry) => {
      const owner = ownerOf(entry);
      return !(
        owner.providerId === 'anthropic' &&
        owner.identityKind === 'unknown' &&
        entry.kind === 'read' &&
        entry.nativeClaudeRoute === true &&
        (entry.confirmedMissingEmail === true ||
          entry.unknownReason === 'unresolved-route') &&
        verified.size === 1
      );
    });
    // A timed-out detection keeps running in the detection service. Tell the
    // caller this roster needs another pull once its shared promise settles.
    return Object.assign(visible, {
      discoveryIncomplete:
        cloudIncomplete ||
        spendIncomplete ||
        (await detected) === undefined ||
        (await configuredProvider) === undefined ||
        (this.usageProfiles !== undefined && (await named) === undefined),
    });
  }

  /**
   * Resolves only the selected-provider source. Unlike the aggregate lookup,
   * this preserves a source failure so the account RPC can remain retryable.
   * It deliberately has no shared lookup deadline: the account RPC asks for
   * this one owner and its reader owns its own timeout (Codex cold starts can
   * exceed the three-second aggregate dashboard budget).
   */
  async discoverSelectedProvider(
    providerId: string,
  ): Promise<SelectedProviderDiscovery> {
    try {
      const entry = await this.selectedProvider(providerId, []);
      return {
        kind: 'owner',
        entry: entry && needsSpend(entry) ? await this.withSpend(entry) : entry,
      };
    } catch (error: unknown) {
      // degradation-audit: reported - selected-provider failure is logged and
      // surfaced to the RPC as retryable service-unavailable.
      this.logger.debug('[PlanLimitOwnerDiscovery] source dropped', {
        source: 'selected-provider',
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return { kind: 'unavailable' };
    }
  }

  // ------------------------------------------------------------ sources

  private async selectedProvider(
    selectedProviderId: string | undefined,
    sessionIds: readonly string[],
    cachedCodexHomeOwner?: QuotaOwnerRef,
    getCloudOwner = () => this.owners.ownerForProviderKey('ollama-cloud'),
  ): Promise<DiscoveredPlanOwner | undefined> {
    const { config, providers } = this.routeInput(selectedProviderId);
    const driver = resolveEffectiveAuthRoute(
      config,
      providers,
    ).driverProviderId;
    if (driver === null) return undefined;
    const origin: PlanOwnerOrigin = 'selected-provider';

    if (driver === CLAUDE_CLI_PROVIDER_ID) {
      const sessionId = this.nativeSession(sessionIds);
      if (sessionId === undefined) {
        return this.known(
          this.owners.ownerForClaudeAccount(
            null,
            'selected-provider:claude-cli',
          ),
          {
            status: 'service-unavailable',
            unavailableReason: 'no-open-session',
          },
          origin,
        );
      }
      return this.entryFor(
        await this.owners.ownerForSession(sessionId),
        origin,
        { sessionId },
      );
    }
    if (driver === 'gemini-api') {
      // The selected card describes today's key. Sessions retain their launch owner.
      const owner = await this.owners.ownerForProviderKey(driver);
      return geminiLaunchOwner(owner)
        ? this.spendOnlyEntry(owner, origin)
        : this.known(owner, { status: 'unsupported-auth' }, origin);
    }
    if (driver === ANTHROPIC_DIRECT_PROVIDER_ID) {
      // A direct API key has no plan windows (Req 2.2): never read. Its
      // usage is the spend Ptah recorded for this key.
      return this.apiKeyEntry(
        await this.owners.ownerForProviderKey(ANTHROPIC_DIRECT_PROVIDER_ID),
        origin,
      );
    }
    if (driver === 'codex-api') return this.codexApiEntry(origin);
    if (driver === 'openai-codex') {
      return this.codexHomeEntry(origin, cachedCodexHomeOwner);
    }
    if (driver === 'ollama-cloud') {
      return this.ollamaCloudEntry(await getCloudOwner(), origin);
    }
    if (STORED_KEY_PROVIDERS.has(driver)) {
      return this.entryFor(
        await this.owners.ownerForProviderKey(driver),
        origin,
      );
    }
    // The selected provider-session uses the same owner as its CLI lane.
    const profile = getProviderSessionProfile(driver);
    if (profile !== undefined && profile !== 'pi' && profile !== 'custom-acp') {
      return this.entryFor(this.providerSessionOwner(profile), origin);
    }
    return this.known(
      quotaOwnerRefFromKey(
        unknownOwnerKey(driver, `selected-provider:${driver}`),
      ),
      { status: 'provider-unsupported' },
      origin,
    );
  }

  /** The owner a provider-session profile bills, as its lane does. */
  private providerSessionOwner(
    profile: Exclude<ExternalProviderSessionProfileId, 'custom-acp'>,
  ): QuotaOwnerRef {
    switch (profile) {
      case 'antigravity':
        return this.owners.ownerForAntigravity();
      case 'copilot':
        return copilotLaneOwner();
      case 'grok':
        return this.owners.ownerForCliStore('grok');
      case 'kimi':
        return this.owners.ownerForCliStore('kimi');
      case 'opencode':
        return this.owners.ownerForOpenCode();
    }
  }

  private async cliStores(
    detected: readonly CliDetectionResult[],
  ): Promise<Array<DiscoveredPlanOwner | undefined>> {
    const entries = CLI_STORE_CLIS.filter((cli) =>
      isInstalled(detected, cli),
    ).map((cli) =>
      this.entryFor(
        // The same owner an OpenCode lane bills, so card and lane agree.
        cli === 'antigravity'
          ? this.owners.ownerForAntigravity()
          : this.owners.ownerForOpenCode(),
        'cli-store',
      ),
    );
    if (isInstalled(detected, 'grok')) {
      entries.push(
        this.entryFor(this.owners.ownerForCliStore('grok'), 'cli-store'),
      );
    }
    if (isInstalled(detected, 'kimi')) {
      entries.push(
        this.entryFor(this.owners.ownerForCliStore('kimi'), 'cli-store'),
      );
    }
    return entries;
  }

  private async namedAccounts(): Promise<DiscoveredPlanOwner[]> {
    const accounts = (await this.usageProfiles?.listSignedInAccounts()) ?? [];
    const entries: DiscoveredPlanOwner[] = [];
    for (const {
      profileId,
      canonicalConfigDir,
      identityReference,
    } of accounts) {
      const key = claudeOwnerKeyFromIdentityReference(identityReference);
      if (key === null) continue;
      const entry = this.entryFor(quotaOwnerRefFromKey(key), 'named-account', {
        claudeUsageDir: {
          kind: 'stored-profile-usage',
          profileId,
          canonicalConfigDir,
        },
      });
      if (entry) {
        this.namedEntries.add(entry);
        entries.push(entry);
      }
    }
    return entries;
  }

  private async sessions(
    sessionIds: readonly string[],
  ): Promise<Array<DiscoveredPlanOwner | undefined>> {
    const links = this.ledger.sessionOwners();
    return Promise.all(
      sessionIds.map(async (sessionId) => {
        const key = links[sessionId]?.ownerKey;
        if (key?.startsWith('gemini-api#')) {
          const owner = geminiLaunchOwner(parseOwnerKeys([key])[0]);
          return owner ? this.spendOnlyEntry(owner, 'session') : undefined;
        }
        if (key?.startsWith('codex-api#')) {
          const entry = this.codexApiEntry('session');
          return ownerOf(entry).key === key ? entry : undefined;
        }
        const record = this.sessionRecords?.find(sessionId);
        const binding = record?.accountBinding;
        if (record !== undefined && binding !== undefined) {
          return this.namedSession(sessionId, record, binding);
        }
        const owner = await this.owners.ownerForSession(sessionId);
        if (owner.providerId === 'codex-api') {
          const entry = this.codexApiEntry('session');
          return ownerOf(entry).key === owner.key ? entry : undefined;
        }
        if (
          owner.providerId === 'openai-codex' &&
          (await this.codexBillingMode()) !== 'subscription'
        ) {
          return this.known(
            owner,
            { status: 'service-unavailable' },
            'session',
          );
        }
        return this.entryFor(owner, 'session', { sessionId });
      }),
    );
  }

  /**
   * A session on a named Claude account. Its identity is read from its own
   * query; the answer counts only when the session still holds the same
   * record, query and binding afterwards. Anything else (a replaced query, a
   * changed binding, a failed or email-less read, a non-Claude answer) is an
   * unknown owner keyed by this route, revision, epoch and session, so it is
   * never merged with, or promoted to, a known owner.
   */
  private async namedSession(
    sessionId: string,
    record: DiscoverySessionRecord,
    binding: PlanOwnerSourceBinding,
  ): Promise<DiscoveredPlanOwner> {
    const source: PlanOwnerSourceBinding = {
      provider: binding.provider,
      routeFingerprint: binding.routeFingerprint,
      routeRevision: binding.routeRevision,
      authEpoch: binding.authEpoch,
    };
    const query = record.query;
    let owner: QuotaOwnerRef | undefined;
    try {
      owner = await this.owners.ownerForSession(sessionId);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at debug; the owner stays
      // unknown for this route and session only.
      this.logger.debug('[PlanLimitOwnerDiscovery] named owner read failed', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
    const current = this.sessionRecords?.find(sessionId);
    const proved =
      owner !== undefined &&
      owner.providerId === 'anthropic' &&
      owner.identityKind === 'account' &&
      current === record &&
      query !== null &&
      current.query === query &&
      sameSourceBinding(current.accountBinding, source);
    const entry = this.known(
      proved && owner
        ? owner
        : this.owners.ownerForClaudeAccount(
            null,
            namedSourceMaterial(source, `session:${sessionId}`),
          ),
      NO_OPEN_SESSION,
      'session',
    );
    this.namedEntries.add(entry);
    return entry;
  }

  private async detectedLanes(
    detected: readonly CliDetectionResult[],
    cachedCodexHomeOwner?: QuotaOwnerRef,
  ): Promise<Array<DiscoveredPlanOwner | undefined>> {
    return isInstalled(detected, 'codex')
      ? [await this.codexHomeEntry('lane', cachedCodexHomeOwner)]
      : [];
  }

  private codexApiEntry(origin: PlanOwnerOrigin): DiscoveredPlanOwner {
    return this.spendOnlyEntry(
      this.owners.ownerForCodexApiHome(),
      origin,
      this.owners.codexApiSpendOwnerKey(),
    );
  }

  private async codexHomeEntry(
    origin: PlanOwnerOrigin,
    cachedCodexHomeOwner?: QuotaOwnerRef,
  ): Promise<DiscoveredPlanOwner | undefined> {
    const mode = await this.codexBillingMode();
    if (mode !== 'subscription') {
      return this.known(
        this.owners.ownerForCodexHome(),
        {
          status:
            mode === 'api-key' ? 'unsupported-auth' : 'service-unavailable',
        },
        origin,
      );
    }
    return this.entryFor(
      await this.resolveCodexHomeOwner(cachedCodexHomeOwner),
      origin,
    );
  }

  /** The default home's sign-in kind; `undefined` when unknown or failed. */
  private async codexBillingMode(): Promise<
    'api-key' | 'subscription' | undefined
  > {
    if (!this.codexAuth) return undefined;
    try {
      return await this.codexAuth.getBillingMode();
    } catch {
      // degradation-audit: reported - leave the plan unavailable until retry.
      this.logger.debug('[PlanLimitOwnerDiscovery] Codex sign-in kind unread');
      return undefined;
    }
  }

  /**
   * An API-key owner: no plan windows, never read from the provider. With
   * the spend ledger readable its status is `available` and it carries
   * `apiKeyUsage`; an unavailable ledger keeps `unsupported-auth` and still
   * attaches the (unavailable) spend; no ledger or a failed read keeps the
   * snapshot it had before API-key spend existed.
   */
  private async apiKeyEntry(
    owner: QuotaOwnerRef,
    origin: PlanOwnerOrigin,
  ): Promise<DiscoveredPlanOwner> {
    return this.withSpend(
      this.known(owner, { status: 'unsupported-auth' }, origin),
    );
  }

  private spendOnlyEntry(
    owner: QuotaOwnerRef,
    origin: PlanOwnerOrigin,
    spendOwnerKey?: string,
  ): DiscoveredPlanOwner {
    return {
      kind: 'known',
      origin,
      ...(spendOwnerKey && { spendOwnerKey }),
      snapshot: {
        owner,
        status: 'unsupported-auth',
        windows: [],
        windowSetEstablished: false,
        ownerEvidence: [],
      },
    };
  }

  private async withSpend(
    plain: DiscoveredPlanOwner,
  ): Promise<DiscoveredPlanOwner> {
    if (!this.laneSpend || plain.kind !== 'known') return plain;
    let apiKeyUsage: ApiLaneSpend;
    try {
      apiKeyUsage = await this.laneSpend.readSpend(
        plain.spendOwnerKey ?? plain.snapshot.owner.key,
      );
    } catch {
      // degradation-audit: reported - the owner stays visible without usage.
      this.logger.debug('[PlanLimitOwnerDiscovery] API-key spend read failed');
      return plain;
    }
    return {
      ...plain,
      snapshot: {
        ...plain.snapshot,
        ...(apiKeyUsage.availability === 'available' && {
          status: 'available' as const,
        }),
        apiKeyUsage,
      },
    };
  }

  private resolveCodexHomeOwner(
    cachedCodexHomeOwner?: QuotaOwnerRef,
  ): Promise<QuotaOwnerRef> {
    if (cachedCodexHomeOwner !== undefined) {
      return Promise.resolve(cachedCodexHomeOwner);
    }
    if (this.codexHomeOwnerInFlight !== null)
      return this.codexHomeOwnerInFlight;
    const read = this.owners.resolveCodexHomeOwner();
    this.codexHomeOwnerInFlight = read;
    void read
      .then((owner) => {
        if (this.retainNextCodexHomeOwner) {
          this.completedCodexHomeOwner = owner;
          this.retainNextCodexHomeOwner = false;
        }
      })
      .catch((error: unknown) => {
        this.logger.debug('[PlanLimitOwnerDiscovery] Codex owner read failed', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      })
      .finally(() => {
        if (this.codexHomeOwnerInFlight === read) {
          this.codexHomeOwnerInFlight = null;
        }
      });
    return read;
  }

  /** A key can appear while other sources settle. Return true if the recheck failed. */
  private async recheckKeylessCloud(
    listed: Map<string, DiscoveredPlanOwner>,
    deadlineAt: number,
  ): Promise<boolean> {
    for (const [key, entry] of listed) {
      const { origin } = entry;
      if (origin !== 'configured-provider' && origin !== 'selected-provider')
        continue;
      const owner = ownerOf(entry);
      if (
        owner.providerId !== 'ollama-cloud' ||
        owner.identityKind === 'credential'
      )
        continue;
      const fresh = await this.fromSource(
        origin,
        () => this.owners.ownerForProviderKey('ollama-cloud'),
        undefined,
        LIMIT_LOOKUP_DEADLINE_MS,
        deadlineAt,
      );
      if (!fresh) return true;
      if (fresh.identityKind === 'credential') {
        const replacement = this.ollamaCloudEntry(fresh, origin);
        const existing = listed.get(fresh.key);
        // Another source (for example a lane's own shared-sign-in fallback) can already have
        // placed this same credentialed owner under a more specific, live origin. Keep that
        // entry. A ledger-only placeholder (owner-key/active-evidence) is not live evidence,
        // so the fresh credentialed read still replaces it.
        const keepsExisting =
          existing &&
          fresh.key !== key &&
          existing.origin !== 'owner-key' &&
          existing.origin !== 'active-evidence';
        if (replacement && !keepsExisting) {
          listed.delete(key);
          listed.set(fresh.key, replacement);
        } else if (replacement) {
          listed.delete(key);
        }
      }
      break;
    }
    return false;
  }

  /** A stored cloud key or cloud decision is independent of local CLI detection. */
  private ollamaCloudEntry(
    owner: QuotaOwnerRef,
    origin: 'configured-provider' | 'selected-provider',
  ): DiscoveredPlanOwner | undefined {
    // Never fix the status here. `PlanUsageService` classifies the slot
    // before any network call, and only it tells an empty slot
    // (`unsupported-config`) from a recognized sign-in placeholder
    // (`unsupported-auth`).
    const configured =
      owner.identityKind === 'credential' ||
      origin === 'selected-provider' ||
      this.decisionModel?.getSelection().kind === 'ollama-cloud';
    return configured ? this.entryFor(owner, origin) : undefined;
  }

  /**
   * Enabled Ptah CLI agents on Ollama Cloud, each under its own
   * key or the shared provider connection. A Ptah
   * CLI Claude lane has no owner until its run reads its own account, so it
   * is listed through that run's `ownerKeys` entry instead.
   */
  private async ptahCliLanes(): Promise<
    Array<DiscoveredPlanOwner | undefined>
  > {
    const agents = (await this.ptahCliAgents.listAgents()).filter(
      (agent) => agent.enabled && agent.providerId === 'ollama-cloud',
    );
    return Promise.all(
      agents.map(async (agent) =>
        this.entryFor(
          await this.owners.ownerForPtahCli(agent.id, agent.providerId),
          'lane',
          { ptahCliId: agent.id },
        ),
      ),
    );
  }

  /**
   * Known, in-scope owners from ledger evidence alone, never read. An owner
   * whose status `planOwnerRead` already knows keeps it (and its reason);
   * one that would need a live read is `service-unavailable`.
   */
  private ledgerOnly(
    owners: readonly QuotaOwnerRef[],
    origin: PlanOwnerOrigin,
  ): DiscoveredPlanOwner[] {
    const entries: DiscoveredPlanOwner[] = [];
    for (const owner of owners) {
      if (owner.providerId === 'codex-api') {
        const entry = this.codexApiEntry(origin);
        if (ownerOf(entry).key === owner.key) entries.push(entry);
        continue;
      }
      if (owner.identityKind === 'unknown') continue;
      if (owner.providerId === 'gemini-api') {
        if (geminiLaunchOwner(owner))
          entries.push(this.spendOnlyEntry(owner, origin));
        continue;
      }
      const plan = planOwnerRead(owner);
      if (!plan) continue;
      entries.push(
        this.known(
          owner,
          plan.kind === 'known' ? plan : { status: 'service-unavailable' },
          origin,
        ),
      );
    }
    return entries;
  }

  // ------------------------------------------------------------ helpers

  /**
   * The input `resolveEffectiveAuthRoute` needs:
   * - the config is the active one (`ActiveProviderResolver`) when nothing is
   *   selected or the selection is the active provider; otherwise the auth
   *   method the selection implies (`claude-cli` → `claudeCli`, `anthropic` →
   *   `apiKey`, any other → `thirdParty` on that provider);
   * - the provider snapshot is the registry, plus the virtual direct
   *   Anthropic entry, typed as `llm:getProviderStatus` types them. Discovery
   *   probes nothing, so every status is `unknown`; the route's blockers are
   *   not used here.
   */
  private routeInput(selectedProviderId: string | undefined): {
    config: EffectiveRouteConfig;
    providers: EffectiveRouteProvider[];
  } {
    const active = this.activeAuth.resolveActiveAuth();
    const selected = selectedProviderId?.trim() || undefined;
    const config: EffectiveRouteConfig =
      selected === undefined || selected === active.providerId
        ? {
            authMethod: active.authMethod,
            defaultProvider: null,
            anthropicProviderId:
              active.authMethod === 'thirdParty' ? active.providerId : null,
          }
        : {
            authMethod:
              selected === CLAUDE_CLI_PROVIDER_ID
                ? 'claudeCli'
                : selected === ANTHROPIC_DIRECT_PROVIDER_ID
                  ? 'apiKey'
                  : 'thirdParty',
            defaultProvider: null,
            anthropicProviderId: selected,
          };
    const providers: EffectiveRouteProvider[] = [
      { id: ANTHROPIC_DIRECT_PROVIDER_ID, type: 'apiKey', status: 'unknown' },
      ...getAllAnthropicProviders().map((provider): EffectiveRouteProvider => ({
        id: provider.id,
        type: routeProviderType(provider),
        status: 'unknown',
      })),
    ];
    return { config, providers };
  }

  /**
   * The first requested, else any ledger-known, session on the ambient
   * native route. A session bound to a named account runs in another
   * directory, so it never stands in for the ambient login.
   */
  private nativeSession(sessionIds: readonly string[]): string | undefined {
    const candidates = [
      ...sessionIds,
      ...Object.keys(this.ledger.sessionOwners()),
    ];
    return candidates.find(
      (sessionId) =>
        this.probe.sessionRoute(sessionId)?.routeKind === 'native' &&
        this.sessionRecords?.find(sessionId)?.accountBinding === undefined,
    );
  }

  private entryFor(
    owner: QuotaOwnerRef,
    origin: PlanOwnerOrigin,
    context: PlanOwnerReadContext = {},
  ): DiscoveredPlanOwner | undefined {
    if (owner.providerId === 'copilot-cli') {
      return this.known(owner, { status: 'no-usage-source' }, origin);
    }
    const plan = planOwnerRead(owner, context);
    if (!plan) return undefined;
    const details = this.owners.detailsFor(owner);
    return plan.kind === 'read'
      ? { kind: 'read', origin, target: plan.target, ...details }
      : this.known(owner, plan, origin);
  }

  private known(
    owner: QuotaOwnerRef,
    status: PlanOwnerKnownStatus,
    origin: PlanOwnerOrigin,
  ): DiscoveredPlanOwner {
    return {
      kind: 'known',
      origin,
      snapshot: {
        ...snapshotWithoutRead(owner, status, this.ledger),
        ...(this.owners.detailsFor(owner).unknownReason && {
          unknownReason: this.owners.detailsFor(owner).unknownReason,
        }),
      },
    };
  }

  /**
   * `read()`, or `undefined` when it throws or misses the lookup deadline;
   * the other sources go on. A late read cannot be cancelled, but its
   * result is ignored and its timer is released either way. Callers may retain
   * a completed result for the next refresh.
   */
  private async fromSource<T>(
    source: string,
    read: () => Promise<T>,
    onTimeout?: () => void,
    deadlineMs = LIMIT_LOOKUP_DEADLINE_MS,
    deadlineAt = Date.now() + PLAN_LIMIT_SNAPSHOT_BUDGET_MS,
  ): Promise<T | undefined> {
    const remainingMs = Math.min(deadlineMs, deadlineAt - Date.now());
    if (remainingMs <= 0) {
      onTimeout?.();
      this.logger.debug('[PlanLimitOwnerDiscovery] source timed out', {
        source,
      });
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), remainingMs);
      timer.unref?.();
    });
    try {
      const result = await Promise.race([read(), deadline]);
      if (result === TIMED_OUT) {
        onTimeout?.();
        this.logger.debug('[PlanLimitOwnerDiscovery] source timed out', {
          source,
        });
        return undefined;
      }
      return result;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at debug; this source is dropped
      // and the other sources still count.
      // Only the failure kind: a detection, registry or secret-store error
      // may quote a path or a stored value.
      this.logger.debug('[PlanLimitOwnerDiscovery] source dropped', {
        source,
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
}

function needsSpend(entry: DiscoveredPlanOwner): boolean {
  return (
    entry.kind === 'known' &&
    (entry.spendOwnerKey !== undefined ||
      geminiLaunchOwner(entry.snapshot.owner) !== undefined)
  );
}

function isStoredDirRead(entry: DiscoveredPlanOwner): boolean {
  return (
    entry.kind === 'read' &&
    !!entry.target.claudeUsageDir &&
    !entry.target.sessionHandle
  );
}

function isAmbientSessionRead(entry: DiscoveredPlanOwner): boolean {
  return (
    entry.kind === 'read' &&
    !!entry.target.sessionHandle &&
    entry.target.claudeRoute?.kind !== 'named'
  );
}

function ownerOf(entry: DiscoveredPlanOwner): QuotaOwnerRef {
  return entry.kind === 'read' ? entry.target.ownerRef : entry.snapshot.owner;
}

function isInstalled(
  detected: readonly CliDetectionResult[],
  cli: CliDetectionResult['cli'],
): boolean {
  return detected.some((result) => result.cli === cli && result.installed);
}

/**
 * The view's owner keys as full references. A key that is not canonical is
 * dropped: it came across RPC and names nobody this host can vouch for.
 */
function parseOwnerKeys(keys: readonly string[]): QuotaOwnerRef[] {
  const owners: QuotaOwnerRef[] = [];
  for (const key of keys) {
    let owner: QuotaOwnerRef | undefined;
    try {
      owner = parseQuotaOwnerRef(quotaOwnerRefFromKey(key));
    } catch {
      owner = undefined;
    }
    if (owner) owners.push(owner);
  }
  return owners;
}

/** A registry entry's auth modality, as `llm:getProviderStatus` reports it. */
function routeProviderType(
  provider: AnthropicProvider,
): EffectiveRouteProvider['type'] {
  if (provider.nativeAuth) return 'cli';
  if (provider.authType === 'oauth') return 'oauth';
  if (provider.isLocal) {
    return provider.requiresProxy ? 'local-proxy' : 'local-native';
  }
  return provider.authType === 'apiKey' ? 'apiKey' : 'unknown';
}
