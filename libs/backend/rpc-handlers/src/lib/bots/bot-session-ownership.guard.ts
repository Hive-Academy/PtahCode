import { inject, injectable } from 'tsyringe';
import {
  SDK_TOKENS,
  type SessionLifecycleManager,
  type SessionMetadata,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import type { BotTombstoneReader } from '@ptah-extension/bots';
import {
  MEMORY_CONTRACT_TOKENS,
  type IBotSessionAssociation,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type BotConversationSnapshot,
  type BotRunRepository,
  type StoredBotSessionLink,
} from '@ptah-extension/persistence-sqlite';
import { BotIdSchema } from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';

export const BOT_SESSION_OWNERSHIP_GUARD_TOKEN = Symbol.for(
  'PtahBotSessionOwnershipGuard',
);

export const BOT_SESSION_OWNED_MESSAGE =
  'This session belongs to a bot conversation and cannot be modified from ordinary chat.';

export interface BotOwnershipCheckIds {
  readonly sessionId?: string | null;
  readonly tabId?: string | null;
}

export interface BotOwnershipCheckOptions {
  /**
   * Permits `session:delete` on an inactive session whose owning bot has a
   * verified tombstone in persistence. Archived, active, and unknown bots
   * remain refused, as do sessions with an active run or live runtime record.
   */
  readonly allowTombstonedBot?: boolean;
  /**
   * Permits `chat:abort` on a still-starting ordinary tab (`sessionId === tabId`
   * with a single active non-bot live record whose `realSessionId` is `null`,
   * no persisted link/association/metadata evidence, and no other live record
   * mapping that ID as a real session ID) when an ownership or metadata
   * lookup throws.
   */
  readonly allowStartingOrdinaryTab?: boolean;
  /**
   * Host liveness check for the target session ID (e.g.,
   * `sdkAdapter.isSessionActive`). Combined with `sessionLifecycle` and
   * persisted run states so an active session is never deleted.
   */
  readonly isSessionActive?: (sessionId: string) => boolean;
}

type LiveSessionRecord = ReturnType<
  SessionLifecycleManager['findMatches']
>[number];

type CandidateEvidence = {
  readonly id: string;
  readonly metadata: SessionMetadata | null | undefined;
  readonly liveRecords: LiveSessionRecord[];
};

/**
 * How a bot-owned id is tied to its conversation. `direct`: an active link of
 * a direct bot conversation. `delegation`: an active link of a delegated
 * task. `unknown`: bot evidence without an active link (a
 * bot child session, a marker whose link is gone, or a superseded, failed or
 * candidate link). The id stays bot owned; only `direct` may be driven.
 */
export type BotLinkKind = 'direct' | 'delegation' | 'unknown';

/**
 * Stored identity of a chat id, read only from backend stores (I2).
 *
 * `owned: false, unverified: true` means a store failed and the id could not
 * be proven ordinary; callers must fail closed (I3).
 */
export type BotOwnershipInspection =
  | {
      readonly owned: false;
      readonly unverified: boolean;
    }
  | {
      readonly owned: true;
      readonly botId?: string;
      readonly workspaceRoot?: string;
      readonly conversationId?: string;
      readonly linkId?: string;
      /** Tab id of the matched link; the tab that may drive it. */
      readonly linkTabId?: string;
      readonly linkKind: BotLinkKind;
      /** A store failed while the identity was read; fields may be missing. */
      readonly lookupFailed: boolean;
      /** The ids name more than one bot, conversation or workspace. */
      readonly conflicting: boolean;
    };

export interface BotStartOwnershipResult {
  readonly degradedFreshStart: boolean;
  readonly reason?: string;
}

type OwnershipInspectionResult = {
  readonly sessionId: string | undefined;
  readonly tabId: string | undefined;
  readonly candidates: readonly string[];
  readonly hadBotStoreFailure: boolean;
  readonly hadMetadataFailure: boolean;
  readonly botStoreFailureReasons: readonly string[];
  readonly sawLinkMatch: boolean;
  readonly sawBotOwnershipWithoutId: boolean;
  readonly sawLiveBotRun: boolean;
  readonly matchedBotIds: Set<string>;
  readonly evidence: CandidateEvidence[];
  readonly links: StoredBotSessionLink[];
  readonly provenanceRoots: Set<string>;
};

function isSameLiveRecord(a: LiveSessionRecord, b: LiveSessionRecord): boolean {
  return (
    a === b || (a.tabId === b.tabId && a.realSessionId === b.realSessionId)
  );
}

/**
 * Conversation lookup by id. Optional so a store without it fails closed:
 * a run-less link then has no readable bot or workspace.
 */
interface ConversationByIdReader {
  findConversationById(conversationId: string): BotConversationSnapshot | null;
}

type OwnershipRunRepository = Pick<BotRunRepository, 'findLinkBySession'> &
  Partial<
    Pick<
      BotRunRepository,
      'activeOrLatestRun' | 'listRuns' | 'listUnsettledRuns'
    >
  > &
  Partial<ConversationByIdReader>;

function normalizeId(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function uniqueNonBlankIds(ids: BotOwnershipCheckIds): string[] {
  const result: string[] = [];
  for (const candidate of [ids.sessionId, ids.tabId]) {
    const normalized = normalizeId(candidate);
    if (normalized !== undefined && !result.includes(normalized)) {
      result.push(normalized);
    }
  }
  return result;
}

function isOrdinaryMetadata(
  metadata: SessionMetadata | null | undefined,
): boolean {
  if (!metadata) return false;
  if (metadata.botId !== undefined) return false;
  if (metadata.sessionKind === 'bot') return false;
  return (
    metadata.sessionKind === 'ordinary' ||
    metadata.codexExecution !== undefined ||
    metadata.providerSessionExecution !== undefined ||
    metadata.isChildSession === true
  );
}

function hasAnyBotField(metadata: SessionMetadata | null | undefined): boolean {
  if (!metadata) return false;
  return metadata.botId !== undefined || metadata.sessionKind === 'bot';
}

function isLiveRecordActive(record: LiveSessionRecord): boolean {
  if (record.retired === true) return false;
  return record.abortController?.signal?.aborted !== true;
}

/**
 * Ownership guard for ordinary chat and session RPC handlers.
 *
 * Refuses normal chat/session mutations (`chat:start`, `chat:continue`,
 * `chat:resume`, `chat:abort`, `chat:queued-*`, `chat:carry-over*`,
 * `session:forkSession`, `session:rewindFiles`, `session:delete`) when the
 * target `sessionId` or `tabId` belongs to a bot conversation, raising
 * `RpcUserError('...', 'BOT_SESSION_OWNED')`.
 *
 * When a bot ownership store throws, checks all remaining sources and allows
 * degraded operation only when the target is positively identified as an
 * ordinary session (via trusted live session identity or persisted ordinary
 * provenance); unknown, conflicting, or bot-marked IDs fail closed with
 * `BOT_POLICY_UNAVAILABLE` or `BOT_SESSION_OWNED`.
 *
 * For `session:delete` (`allowTombstonedBot: true`), allows deletion of an
 * inactive bot session only when its owning bot is verified tombstoned.
 */
@injectable()
export class BotSessionOwnershipGuard {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, { isOptional: true })
    private readonly runRepository: OwnershipRunRepository | null = null,
    @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, {
      isOptional: true,
    })
    private readonly association: Pick<
      IBotSessionAssociation,
      'get'
    > | null = null,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore: Pick<
      SessionMetadataStore,
      'get'
    > | null = null,
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY, { isOptional: true })
    private readonly botRepository: Partial<BotTombstoneReader> | null = null,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly sessionLifecycle: Partial<
      Pick<SessionLifecycleManager, 'findMatches' | 'find'>
    > | null = null,
  ) {}

  async assertNotBotOwned(
    ids: BotOwnershipCheckIds,
    options?: BotOwnershipCheckOptions,
  ): Promise<void> {
    const inspected = await this.inspectCandidates(ids, options);
    if (!inspected) return;

    const hadLookupFailure =
      inspected.hadBotStoreFailure || inspected.hadMetadataFailure;
    const isBotOwned =
      inspected.sawLinkMatch ||
      inspected.matchedBotIds.size > 0 ||
      inspected.sawBotOwnershipWithoutId;

    if (isBotOwned) {
      if (!options?.allowTombstonedBot) {
        throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
      }
      this.assertTombstonedBotDeletable({
        candidates: inspected.candidates,
        hadLookupFailure,
        sawLiveBotRun: inspected.sawLiveBotRun,
        sawBotOwnershipWithoutId: inspected.sawBotOwnershipWithoutId,
        matchedBotIds: inspected.matchedBotIds,
        evidence: inspected.evidence,
        options,
      });
      return;
    }

    if (!hadLookupFailure) return;

    if (
      this.isPositivelyOrdinary(
        inspected.sessionId,
        inspected.tabId,
        inspected.evidence,
        options,
      )
    ) {
      return;
    }

    throw new RpcUserError(
      'Bot session ownership could not be verified.',
      'BOT_POLICY_UNAVAILABLE',
    );
  }

  /**
   * Reads the stored bot identity of a chat id for the bot chat command
   * router. Same lookups and fail-closed rules as {@link assertNotBotOwned},
   * but it reports the identity instead of refusing.
   */
  async inspectOwnership(
    ids: BotOwnershipCheckIds,
    options?: Pick<BotOwnershipCheckOptions, 'allowStartingOrdinaryTab'>,
  ): Promise<BotOwnershipInspection> {
    const inspected = await this.inspectCandidates(ids, options);
    if (!inspected) return { owned: false, unverified: false };

    let lookupFailed =
      inspected.hadBotStoreFailure || inspected.hadMetadataFailure;
    const isBotOwned =
      inspected.sawLinkMatch ||
      inspected.matchedBotIds.size > 0 ||
      inspected.sawBotOwnershipWithoutId;

    if (!isBotOwned) {
      return {
        owned: false,
        unverified:
          lookupFailed &&
          !this.isPositivelyOrdinary(
            inspected.sessionId,
            inspected.tabId,
            inspected.evidence,
            options,
          ),
      };
    }

    const conversationIds = new Set(
      inspected.links.map((link) => link.conversationId),
    );
    const linkIds = new Set(inspected.links.map((link) => link.id));
    const [firstLink] = inspected.links;
    const botIds = new Set(inspected.matchedBotIds);
    let workspaceRoot =
      inspected.provenanceRoots.size === 1
        ? [...inspected.provenanceRoots][0]
        : undefined;
    let conflictingRoots = inspected.provenanceRoots.size > 1;

    const [conversationId] = [...conversationIds];
    let activeKind: Exclude<BotLinkKind, 'unknown'> = 'direct';
    if (conversationIds.size === 1) {
      const reader = this.runRepository?.findConversationById;
      if (typeof reader !== 'function') {
        lookupFailed = true;
      } else {
        let snapshot: BotConversationSnapshot | null = null;
        try {
          snapshot = reader.call(this.runRepository, conversationId);
        } catch {
          // degradation-audit: reported - collected failure; the router fails closed on a missing bot or workspace
          lookupFailed = true;
        }
        if (snapshot) {
          const snapshotBotId = normalizeId(snapshot.conversation.botId);
          if (snapshotBotId) botIds.add(snapshotBotId);
          if (snapshot.conversation.kind === 'delegation') {
            activeKind = 'delegation';
          }
          // The conversation row is the authority for its workspace.
          workspaceRoot = normalizeId(snapshot.conversation.workspaceRoot);
          conflictingRoots = false;
        } else if (!lookupFailed) {
          // A link whose conversation is gone has no readable identity.
          lookupFailed = true;
        }
      }
    }

    const [botId] = [...botIds];
    return {
      owned: true,
      ...(botIds.size === 1 ? { botId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(conversationIds.size === 1 ? { conversationId } : {}),
      ...(linkIds.size === 1
        ? { linkId: firstLink.id, linkTabId: firstLink.tabId }
        : {}),
      // Any link proves ownership, but only an active one may be driven: a
      // superseded, failed or candidate link (a stale tab after a rollover)
      // reports `unknown`, which the router refuses.
      linkKind:
        inspected.links.length > 0 &&
        inspected.links.every((link) => link.state === 'active')
          ? activeKind
          : 'unknown',
      lookupFailed,
      conflicting:
        botIds.size > 1 ||
        conversationIds.size > 1 ||
        linkIds.size > 1 ||
        conflictingRoots,
    };
  }

  /**
   * Dedicated ownership check for `chat:start` only.
   *
   * Positive or conflicting bot evidence always refuses (`BOT_SESSION_OWNED`).
   * Metadata lookup failures or existing non-ordinary metadata fail closed
   * (`BOT_POLICY_UNAVAILABLE`). When the ONLY uncertainty is unavailable bot
   * storage (`runRepository` / `association`) and no live session record, no
   * metadata, and no bot evidence exist for the tab, allows a degraded fresh
   * ordinary start using the caller's tab ID.
   */
  async assertCanStartOrdinaryChat(ids: {
    readonly tabId?: string | null;
  }): Promise<BotStartOwnershipResult> {
    const tabId = normalizeId(ids.tabId);
    if (!tabId) return { degradedFreshStart: false };

    const inspected = await this.inspectCandidates({ tabId });
    if (!inspected) return { degradedFreshStart: false };

    const isBotOwned =
      inspected.sawLinkMatch ||
      inspected.matchedBotIds.size > 0 ||
      inspected.sawBotOwnershipWithoutId;
    if (isBotOwned) {
      throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    if (!inspected.hadBotStoreFailure && !inspected.hadMetadataFailure) {
      return { degradedFreshStart: false };
    }

    if (inspected.hadMetadataFailure) {
      throw new RpcUserError(
        'Bot session ownership could not be verified.',
        'BOT_POLICY_UNAVAILABLE',
      );
    }

    if (this.isPositivelyOrdinary(undefined, tabId, inspected.evidence)) {
      return { degradedFreshStart: false };
    }

    const tabEntry = inspected.evidence.find((entry) => entry.id === tabId);
    if ((tabEntry?.liveRecords.length ?? 0) === 0 && !tabEntry?.metadata) {
      return {
        degradedFreshStart: true,
        reason: inspected.botStoreFailureReasons.join(', '),
      };
    }

    throw new RpcUserError(
      'Bot session ownership could not be verified.',
      'BOT_POLICY_UNAVAILABLE',
    );
  }

  private async inspectCandidates(
    ids: BotOwnershipCheckIds,
    options?: BotOwnershipCheckOptions,
  ): Promise<OwnershipInspectionResult | null> {
    const sessionId = normalizeId(ids.sessionId);
    const tabId = normalizeId(ids.tabId);
    const candidates = uniqueNonBlankIds(ids);
    if (candidates.length === 0) return null;

    let hadBotStoreFailure = false;
    let hadMetadataFailure = false;
    const botStoreFailureReasons: string[] = [];
    let sawLinkMatch = false;
    let sawBotOwnershipWithoutId = false;
    let sawLiveBotRun = false;
    const matchedBotIds = new Set<string>();
    const evidence: CandidateEvidence[] = [];
    const links: StoredBotSessionLink[] = [];
    const provenanceRoots = new Set<string>();

    for (const id of candidates) {
      if (this.runRepository) {
        const linkScan = this.scanRunLink(id, options);
        if (linkScan.failed) {
          hadBotStoreFailure = true;
          if (!botStoreFailureReasons.includes('bot_run_repository')) {
            botStoreFailureReasons.push('bot_run_repository');
          }
        }
        if (linkScan.matched) sawLinkMatch = true;
        if (linkScan.link) links.push(linkScan.link);
        if (linkScan.liveRun) sawLiveBotRun = true;
        if (linkScan.botId) matchedBotIds.add(linkScan.botId);
        else if (linkScan.matched) sawBotOwnershipWithoutId = true;
      }

      if (this.association) {
        try {
          const provenance = this.association.get(id);
          if (provenance !== null) {
            const assocBotId = normalizeId(provenance.botId);
            if (assocBotId) matchedBotIds.add(assocBotId);
            else sawBotOwnershipWithoutId = true;
            const assocRoot =
              provenance.state === 'active'
                ? normalizeId(provenance.workspaceRoot)
                : undefined;
            if (assocRoot) provenanceRoots.add(assocRoot);
          }
        } catch {
          // degradation-audit: reported - collected failure; guard fails closed unless ordinary identity is proven or chat:start degrades safely
          hadBotStoreFailure = true;
          if (!botStoreFailureReasons.includes('bot_session_association')) {
            botStoreFailureReasons.push('bot_session_association');
          }
        }
      }

      let metadata: SessionMetadata | null | undefined;
      if (this.metadataStore) {
        try {
          metadata = await this.metadataStore.get(id);
          const metaBotId = normalizeId(metadata?.botId);
          if (metaBotId) {
            matchedBotIds.add(metaBotId);
          } else if (hasAnyBotField(metadata)) {
            sawBotOwnershipWithoutId = true;
          }
        } catch {
          // degradation-audit: reported - collected failure; guard fails closed unless ordinary identity is proven
          hadMetadataFailure = true;
        }
      }

      const liveRecords = this.findLiveRecords(id);
      for (const record of liveRecords) {
        const recordBotId = normalizeId(record.config?.botId);
        if (recordBotId) {
          matchedBotIds.add(recordBotId);
          sawLiveBotRun = true;
        } else if (record.config?.botId !== undefined) {
          sawBotOwnershipWithoutId = true;
          sawLiveBotRun = true;
        }
      }

      evidence.push({ id, metadata, liveRecords });
    }

    return {
      sessionId,
      tabId,
      candidates,
      hadBotStoreFailure,
      hadMetadataFailure,
      botStoreFailureReasons,
      sawLinkMatch,
      sawBotOwnershipWithoutId,
      sawLiveBotRun,
      matchedBotIds,
      evidence,
      links,
      provenanceRoots,
    };
  }

  private scanRunLink(
    id: string,
    options?: BotOwnershipCheckOptions,
  ): {
    failed: boolean;
    matched: boolean;
    liveRun: boolean;
    botId?: string;
    link?: StoredBotSessionLink;
  } {
    if (!this.runRepository) {
      return { failed: false, matched: false, liveRun: false };
    }
    let link: StoredBotSessionLink | null;
    try {
      link = this.runRepository.findLinkBySession(id);
    } catch {
      // degradation-audit: reported - collected failure; guard fails closed unless ordinary identity is proven
      return { failed: true, matched: false, liveRun: false };
    }
    if (link === null) {
      return { failed: false, matched: false, liveRun: false };
    }

    let failed = false;
    let liveRun = false;
    let botId: string | undefined;

    if (typeof this.runRepository.activeOrLatestRun === 'function') {
      try {
        const latest = this.runRepository.activeOrLatestRun(link.id);
        if (latest) {
          botId = normalizeId(latest.botId);
          if (latest.state === 'starting' || latest.state === 'running') {
            liveRun = true;
          }
        }
      } catch {
        // degradation-audit: reported - collected failure; tombstoned delete fails closed on lookup error
        failed = true;
      }
    }

    if (!botId && typeof this.runRepository.listRuns === 'function') {
      try {
        const page = this.runRepository.listRuns({
          conversationId: link.conversationId,
          limit: 1,
        });
        const first = page.runs[0];
        if (first) {
          botId = normalizeId(first.botId);
          if (first.state === 'starting' || first.state === 'running') {
            liveRun = true;
          }
        }
      } catch {
        // degradation-audit: reported - collected failure; tombstoned delete fails closed on lookup error
        failed = true;
      }
    }

    if (
      options?.allowTombstonedBot &&
      typeof this.runRepository.listUnsettledRuns === 'function'
    ) {
      try {
        const unsettled = this.runRepository.listUnsettledRuns();
        const activeConvRun = unsettled.find(
          (run) =>
            run.conversationId === link.conversationId ||
            run.linkId === link.id,
        );
        if (activeConvRun) {
          liveRun = true;
          botId ??= normalizeId(activeConvRun.botId);
        }
      } catch {
        // degradation-audit: reported - collected failure; tombstoned delete fails closed on lookup error
        failed = true;
      }
    }

    return { failed, matched: true, liveRun, botId, link };
  }

  private assertTombstonedBotDeletable(input: {
    readonly candidates: readonly string[];
    readonly hadLookupFailure: boolean;
    readonly sawLiveBotRun: boolean;
    readonly sawBotOwnershipWithoutId: boolean;
    readonly matchedBotIds: ReadonlySet<string>;
    readonly evidence: readonly CandidateEvidence[];
    readonly options: BotOwnershipCheckOptions;
  }): void {
    if (input.hadLookupFailure) {
      throw new RpcUserError(
        'Bot session ownership could not be verified.',
        'BOT_POLICY_UNAVAILABLE',
      );
    }

    const activeInHost = input.candidates.some(
      (id) => input.options.isSessionActive?.(id) === true,
    );
    const activeInLifecycle = input.evidence.some(
      (entry) => entry.liveRecords.length > 0,
    );
    if (input.sawLiveBotRun || activeInHost || activeInLifecycle) {
      throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    if (input.sawBotOwnershipWithoutId || input.matchedBotIds.size !== 1) {
      throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    const [botId] = [...input.matchedBotIds];
    if (
      !this.botRepository ||
      typeof this.botRepository.isTombstoned !== 'function'
    ) {
      throw new RpcUserError(
        'Bot session ownership could not be verified.',
        'BOT_POLICY_UNAVAILABLE',
      );
    }

    if (!BotIdSchema.safeParse(botId).success) {
      throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    let tombstoned: boolean;
    try {
      tombstoned = this.botRepository.isTombstoned(botId);
    } catch {
      // degradation-audit: reported - tombstone lookup failure fails closed
      throw new RpcUserError(
        'Bot session ownership could not be verified.',
        'BOT_POLICY_UNAVAILABLE',
      );
    }

    if (!tombstoned) {
      throw new RpcUserError(BOT_SESSION_OWNED_MESSAGE, 'BOT_SESSION_OWNED');
    }
  }

  private findLiveRecords(id: string): LiveSessionRecord[] {
    if (!this.sessionLifecycle) return [];
    if (typeof this.sessionLifecycle.findMatches === 'function') {
      return this.sessionLifecycle.findMatches(id).filter(isLiveRecordActive);
    }
    if (typeof this.sessionLifecycle.find === 'function') {
      const record = this.sessionLifecycle.find(id);
      return record && isLiveRecordActive(record) ? [record] : [];
    }
    return [];
  }

  private isPositivelyOrdinary(
    sessionId: string | undefined,
    tabId: string | undefined,
    evidence: readonly CandidateEvidence[],
    options?: BotOwnershipCheckOptions,
  ): boolean {
    for (const entry of evidence) {
      if (hasAnyBotField(entry.metadata)) return false;
    }

    const sessionEntry = sessionId
      ? evidence.find((entry) => entry.id === sessionId)
      : undefined;
    const tabEntry = tabId
      ? evidence.find((entry) => entry.id === tabId)
      : undefined;
    const liveSession = sessionEntry?.liveRecords ?? [];
    const liveTab = tabEntry?.liveRecords ?? [];

    if (sessionId && tabId) {
      if (
        liveTab.some(
          (rec) =>
            rec.realSessionId !== null && rec.realSessionId !== sessionId,
        )
      ) {
        return false;
      }
      if (
        liveTab.length > 0 &&
        liveSession.length > 0 &&
        !liveTab.some((tabRec) =>
          liveSession.some((sessRec) => isSameLiveRecord(tabRec, sessRec)),
        )
      ) {
        return false;
      }
    }

    if (tabId) {
      const tabMeta = tabEntry?.metadata;
      if (tabMeta && sessionId && tabMeta.sessionId !== sessionId) {
        return false;
      }
    }

    if (sessionId && tabId) {
      if (
        liveTab.some(
          (rec) => rec.tabId === tabId && rec.realSessionId === sessionId,
        )
      ) {
        return true;
      }
      const sessionMeta = sessionEntry?.metadata;
      if (isOrdinaryMetadata(sessionMeta)) {
        if (
          liveTab.some(
            (rec) => rec.realSessionId === null && tabId !== sessionId,
          )
        ) {
          return false;
        }
        return true;
      }
      return this.isStartingOrdinaryTab(sessionId, tabId, tabEntry, options);
    }

    if (sessionId) {
      if (liveSession.length > 0) return true;
      return isOrdinaryMetadata(sessionEntry?.metadata);
    }

    if (tabId) {
      if (liveTab.length > 0) return true;
      return isOrdinaryMetadata(tabEntry?.metadata);
    }

    return false;
  }

  private isStartingOrdinaryTab(
    sessionId: string,
    tabId: string,
    tabEntry: CandidateEvidence | undefined,
    options?: BotOwnershipCheckOptions,
  ): boolean {
    if (!options?.allowStartingOrdinaryTab) return false;
    if (sessionId !== tabId) return false;
    // Require findMatches so we know whether any other live tab maps A as realSessionId.
    if (typeof this.sessionLifecycle?.findMatches !== 'function') return false;
    // A failed metadata lookup leaves metadata undefined; any found metadata
    // (including unmarked legacy metadata) disqualifies the starting-tab path.
    if (tabEntry?.metadata !== null && tabEntry?.metadata !== undefined) {
      return false;
    }
    const liveTab = tabEntry?.liveRecords ?? [];
    if (liveTab.length !== 1) return false;
    const record = liveTab[0];
    return (
      isLiveRecordActive(record) &&
      record.tabId === tabId &&
      record.realSessionId === null &&
      record.config?.botId === undefined
    );
  }
}
