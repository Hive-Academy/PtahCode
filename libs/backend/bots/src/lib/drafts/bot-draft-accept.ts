import {
  containsHiddenCharacterMarker,
  BotDraftChangesSchema,
  type BotDraftAcceptParams,
  type BotDraftAcceptResult,
  type BotDraftInput,
  type BotRecord,
  type BotScope,
} from '@ptah-extension/shared';
import { BotDraftError } from './bot-draft-errors';
import { computeBotDraftHash } from './bot-draft-hash';
import {
  BOT_CREATION_REVISION,
  assertDesktopControlInactive,
  checkBotDuplicateName,
  computeChangedFields,
  fromBotRecordToDraftInput,
  parseDraftSchema,
  lazilyExpireDraftRow,
  mapCreateConfirmations,
  mapUpdateConfirmations,
  normalizeBotName,
  parseProposedDraft,
  parseStoredAcceptResult,
  requireViewerDraftRow,
  runDraftRepo,
  toBotEditable,
  verifyAcceptCatalog,
  savedToolGrants,
} from './bot-draft-mapping';
import type {
  BotDraftBotsPort,
  BotDraftDesktopControlPort,
  BotDraftRepositoryPort,
  BotDraftRow,
  BotDraftViewer,
} from './bot-draft-ports';

const STALE_ACCEPT_CLAIM_MS = 5 * 60 * 1000;
const DEFAULT_EXTERNAL_CALL_TIMEOUT_MS = 15_000;

function acceptanceMetadata(
  row: BotDraftRow,
  definition: BotDraftInput,
): { editedByUser: boolean; finalName: string } {
  const acceptedHash = computeBotDraftHash({
    operation: row.operation,
    targetBotId: row.targetBotId,
    baseRevision: row.baseRevision,
    workspaceRoot: row.workspaceRoot,
    rationale: row.rationale,
    proposed: definition,
  });
  const editedByUser = acceptedHash !== row.proposedHash;
  return { editedByUser, finalName: definition.name };
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release = (): void => undefined;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

export interface BotDraftAcceptDependencies {
  repository: BotDraftRepositoryPort;
  bots: BotDraftBotsPort;
  desktopControl: BotDraftDesktopControlPort;
  now: () => number;
  newId: () => string;
  logger?: { warn(message: string, meta?: unknown): void };
  /** Longest wait for a read of the catalog, bots or settings. Default 15 s. */
  externalCallTimeoutMs?: number;
  onChanged?: (draftIds: readonly string[]) => void;
}

/** Coordinates serialized draft acceptance, confirmation checks, claims, and recovery. */
export class BotDraftAcceptCoordinator {
  private readonly acceptMutex = new AsyncMutex();

  constructor(private readonly deps: BotDraftAcceptDependencies) {}

  /**
   * Bounds one read so a hung catalog, lane probe or setting read cannot hold
   * the accept lock for every later accept. Never use it for a bot write: a
   * write that is still running must not look like a failure.
   */
  private bounded<T>(work: Promise<T>): Promise<T> {
    const limit =
      this.deps.externalCallTimeoutMs ?? DEFAULT_EXTERNAL_CALL_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new BotDraftError('CATALOG_UNAVAILABLE')),
        limit,
      );
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  }

  private get boundedDesktopControl(): BotDraftDesktopControlPort {
    return {
      isAgentDesktopControlActive: () =>
        this.bounded(
          Promise.resolve(
            this.deps.desktopControl.isAgentDesktopControlActive(),
          ),
        ),
    };
  }

  /** Runs an accept request exclusively under the process-local mutex. */
  accept(
    params: BotDraftAcceptParams,
    viewer: BotDraftViewer,
  ): Promise<BotDraftAcceptResult> {
    return this.acceptMutex.runExclusive(() =>
      this.executeAccept(params, viewer),
    );
  }

  /** Used by startup and expiry sweeps, serialized with active accepts. */
  recover(): Promise<void> {
    return this.acceptMutex.runExclusive(() =>
      this.recoverStaleClaims(this.deps.now()),
    );
  }

  private async executeAccept(
    parsed: BotDraftAcceptParams,
    viewer: BotDraftViewer,
  ): Promise<BotDraftAcceptResult> {
    const now = this.deps.now();
    await this.recoverStaleClaims(now);

    const row = requireViewerDraftRow(
      this.deps.repository,
      parsed.draftId,
      viewer,
    );
    const storedResult = parseStoredAcceptResult(row);
    if (
      (row.status === 'created' || row.status === 'updated') &&
      storedResult !== null
    ) {
      return {
        ...storedResult,
        replayed: true,
        ...(row.finalName !== null ? { name: row.finalName } : {}),
      };
    }

    await assertDesktopControlInactive(this.boundedDesktopControl);
    await this.bounded(
      lazilyExpireDraftRow(
        this.deps.repository,
        this.deps.bots,
        row,
        now,
        this.deps.onChanged,
      ),
    );
    if (row.status === 'expired') throw new BotDraftError('DRAFT_EXPIRED');
    if (row.status !== 'pending-review')
      throw new BotDraftError('DRAFT_NOT_PENDING');
    if (
      parsed.draftRevision !== row.draftRevision ||
      parsed.proposedHash !== row.proposedHash ||
      parsed.operation !== row.operation
    ) {
      throw new BotDraftError('DRAFT_CHANGED');
    }

    this.assertNoRevealMarkers(row, parsed.definition);

    let definition = parsed.definition;
    if (definition.scope === 'user' && definition.memory === 'workspace') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'User bots require private memory.',
        {
          field: 'memory',
        },
      );
    }

    const targetBot = await this.verifyAcceptTarget(row, definition, now);
    if (targetBot) {
      const changedFields = new Set([
        ...computeChangedFields(
          fromBotRecordToDraftInput(targetBot),
          definition,
        ),
        'whyBot',
      ]);
      const changes = parseDraftSchema(
        BotDraftChangesSchema,
        Object.fromEntries(
          Object.entries(definition).filter(([field]) =>
            changedFields.has(field),
          ),
        ),
      );
      definition = { ...definition, ...changes };
    }
    const requiredConfirmations = targetBot
      ? mapUpdateConfirmations(definition, targetBot)
      : mapCreateConfirmations(definition);
    const missing = requiredConfirmations.filter(
      (kind) => parsed.confirmations[kind] !== true,
    );
    if (missing.length > 0) {
      throw new BotDraftError('CONFIRMATION_REQUIRED', undefined, {
        confirmations: missing,
      });
    }

    this.assertWorkspaceOpenForAccept(definition, row.workspaceRoot, viewer);
    const targetScope: BotScope =
      definition.scope === 'workspace' && row.workspaceRoot !== null
        ? { kind: 'workspace', workspaceRoot: row.workspaceRoot }
        : { kind: 'user' };
    await this.bounded(
      verifyAcceptCatalog(
        this.deps.bots,
        targetScope,
        definition,
        savedToolGrants(targetBot, definition),
        targetBot?.runtime,
      ),
    );
    this.assertWorkspaceOpenForAccept(definition, row.workspaceRoot, viewer);

    const duplicate = await this.bounded(
      checkBotDuplicateName(
        this.deps.bots,
        normalizeBotName(definition.name),
        row.workspaceRoot,
        row.targetBotId,
      ),
    );
    if (!duplicate.available) {
      throw new BotDraftError('DUPLICATE_NAME', undefined, { field: 'name' });
    }

    const claim = this.deps.newId();
    const claimed = runDraftRepo(() =>
      this.deps.repository.claimAccept(
        row.draftId,
        row.draftRevision,
        row.proposedHash,
        claim,
        now,
        acceptanceMetadata(row, definition),
      ),
    );
    if (!claimed) {
      const fresh = runDraftRepo(() => this.deps.repository.get(row.draftId));
      if (fresh?.status === 'expired') throw new BotDraftError('DRAFT_EXPIRED');
      if (
        fresh &&
        (fresh.draftRevision !== row.draftRevision ||
          fresh.proposedHash !== row.proposedHash)
      ) {
        throw new BotDraftError('DRAFT_CHANGED');
      }
      throw new BotDraftError('DRAFT_NOT_PENDING');
    }

    return this.commitClaimedAccept(
      row,
      { ...parsed, definition },
      targetBot,
      claim,
    );
  }

  /**
   * The card shows hidden characters as markers (display text). That text must
   * never come back as content: the accepted bot is built from the definition
   * the user saw, and a marker that the stored draft does not hold means the
   * display text was sent instead of the stored text.
   */
  private assertNoRevealMarkers(
    row: BotDraftRow,
    definition: BotDraftInput,
  ): void {
    const submitted = JSON.stringify(definition);
    if (
      containsHiddenCharacterMarker(submitted) &&
      !containsHiddenCharacterMarker(row.proposedJson)
    ) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'The draft text contains hidden-character markers from the review display. Remove them and try again.',
      );
    }
  }

  private async verifyAcceptTarget(
    row: BotDraftRow,
    definition: BotDraftInput,
    now: number,
  ): Promise<BotRecord | null> {
    if (row.operation !== 'update') return null;
    const targetBot = row.targetBotId
      ? await this.bounded(this.deps.bots.get(row.targetBotId))
      : null;
    if (!targetBot || targetBot.archivedAt !== null) {
      const expired = runDraftRepo(() =>
        this.deps.repository.setStatus(
          row.draftId,
          ['pending-review'],
          'expired',
          {
            updatedAt: now,
          },
        ),
      );
      if (expired) this.deps.onChanged?.([row.draftId]);
      throw new BotDraftError('DRAFT_EXPIRED');
    }
    if (definition.scope !== targetBot.scope.kind) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Bot scope cannot be changed.',
        {
          field: 'scope',
        },
      );
    }
    if (row.baseRevision !== null && targetBot.revision !== row.baseRevision) {
      throw new BotDraftError('REVISION_CONFLICT');
    }
    return targetBot;
  }

  private assertWorkspaceOpenForAccept(
    definition: BotDraftInput,
    workspaceRoot: string | null,
    viewer: BotDraftViewer,
  ): void {
    if (
      (definition.scope === 'workspace' || definition.memory === 'workspace') &&
      (workspaceRoot === null || !viewer.workspaceRoots.includes(workspaceRoot))
    ) {
      throw new BotDraftError('WORKSPACE_CHANGED');
    }
  }

  private async commitClaimedAccept(
    row: BotDraftRow,
    parsed: BotDraftAcceptParams,
    targetBot: BotRecord | null,
    claim: string,
  ): Promise<BotDraftAcceptResult> {
    const editable = toBotEditable(
      parsed.definition,
      row.workspaceRoot,
      targetBot?.avatar,
    );
    const { editedByUser } = acceptanceMetadata(row, parsed.definition);

    // Once the bot write has succeeded the claim must stay: releasing it would
    // show a pending draft whose bot already exists (and may be turned on).
    // Recovery resolves the stale row without repeating the bot write.
    let botWritten = false;
    try {
      await assertDesktopControlInactive(this.boundedDesktopControl);
      let result: BotDraftAcceptResult;
      if (parsed.operation === 'create') {
        const created = await this.deps.bots.create({
          definition: editable,
          enabled: parsed.enableAfterCreate,
          draftId: row.draftId,
        });
        botWritten = true;
        result = {
          status: 'created',
          botId: created.id,
          revision: created.revision,
          enabled: created.enabled,
          scope: editable.scope.kind,
          replayed: false,
        };
      } else {
        if (row.targetBotId === null || row.baseRevision === null) {
          throw new BotDraftError('DRAFT_CHANGED');
        }
        const updated = await this.deps.bots.update({
          id: row.targetBotId,
          expectedRevision: row.baseRevision,
          definition: editable,
        });
        botWritten = true;
        result = {
          status: 'updated',
          botId: updated.id,
          revision: updated.revision,
          enabled: updated.enabled,
          replayed: false,
        };
      }
      const completed = runDraftRepo(() =>
        this.deps.repository.completeAccept(
          row.draftId,
          claim,
          result.status,
          JSON.stringify(result),
          editedByUser,
          parsed.definition.name,
          this.deps.now(),
        ),
      );
      if (!completed) {
        this.deps.logger?.warn('Bot draft accept claim was lost after save.', {
          draftId: row.draftId,
        });
      }
      return result;
    } catch (error: unknown) {
      if (botWritten) {
        this.deps.logger?.warn(
          'Bot draft row not finished after the bot was saved.',
          {
            draftId: row.draftId,
          },
        );
        throw error;
      }
      try {
        this.deps.repository.releaseAccept(row.draftId, claim);
      } catch (releaseError: unknown) {
        this.deps.logger?.warn('Failed to release bot draft accept claim.', {
          draftId: row.draftId,
          error:
            releaseError instanceof Error ? releaseError.name : 'UnknownError',
        });
      }
      throw error;
    }
  }

  private async recoverStaleClaims(now: number): Promise<void> {
    const staleRows = runDraftRepo(() =>
      this.deps.repository.listStaleAccepting(now - STALE_ACCEPT_CLAIM_MS),
    );
    for (const stale of staleRows) {
      try {
        await this.recoverStaleClaim(stale, now);
        this.deps.onChanged?.([stale.draftId]);
      } catch (error: unknown) {
        // One bad row must not block every accept.
        this.deps.logger?.warn('Failed to recover a stale bot draft claim.', {
          draftId: stale.draftId,
          error: error instanceof Error ? error.name : 'UnknownError',
        });
      }
    }
  }

  private async recoverStaleClaim(
    stale: BotDraftRow,
    now: number,
  ): Promise<void> {
    const claim = stale.acceptClaim;
    if (!claim) return;
    // Updates have no durable write receipt. A moved revision cannot prove this
    // draft was applied, so expire it instead of reporting success or retrying.
    if (stale.operation === 'update') {
      const target =
        stale.targetBotId === null
          ? null
          : await this.bounded(
              this.deps.bots.get(
                stale.targetBotId,
                parseProposedDraft(stale).scope === 'workspace'
                  ? (stale.workspaceRoot ?? undefined)
                  : undefined,
              ),
            );
      if (
        !target ||
        target.archivedAt !== null ||
        target.revision !== stale.baseRevision
      ) {
        runDraftRepo(() =>
          this.deps.repository.setStatus(
            stale.draftId,
            ['accepting'],
            'expired',
            { updatedAt: now },
          ),
        );
      } else {
        runDraftRepo(() =>
          this.deps.repository.releaseAccept(stale.draftId, claim),
        );
      }
      return;
    }
    const existingBot = await this.bounded(
      this.deps.bots.findByOriginDraft(stale.draftId),
    );
    if (existingBot) {
      const result: BotDraftAcceptResult = {
        status: 'created',
        botId: existingBot.id,
        revision: BOT_CREATION_REVISION,
        enabled: existingBot.enabled,
        scope: existingBot.record?.scope.kind,
        replayed: false,
      };
      const proposed = parseProposedDraft(stale);
      runDraftRepo(() =>
        this.deps.repository.completeAccept(
          stale.draftId,
          claim,
          result.status,
          JSON.stringify(result),
          stale.finalName !== null
            ? stale.editedByUser
            : existingBot.record
              ? computeChangedFields(proposed, {
                  ...fromBotRecordToDraftInput(existingBot.record),
                  whyBot: proposed.whyBot,
                }).length > 0
              : stale.editedByUser,
          stale.finalName ?? existingBot.record?.name ?? proposed.name,
          now,
        ),
      );
    } else {
      runDraftRepo(() =>
        this.deps.repository.releaseAccept(stale.draftId, claim),
      );
    }
  }
}
