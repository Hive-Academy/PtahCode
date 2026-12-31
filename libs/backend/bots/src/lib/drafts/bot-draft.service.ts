import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  BOT_DRAFT_LIMITS,
  BOT_DRAFT_PENDING_TOOL_MESSAGE,
  BOT_GET_DATA_NOTE,
  BotDraftAcceptParamsSchema,
  BotDraftCheckNameParamsSchema,
  BotDraftChangesSchema,
  BotDraftEnableParamsSchema,
  BotDraftFieldNameSchema,
  BotDraftInputSchema,
  BotDraftRejectParamsSchema,
  BotDraftRenewParamsSchema,
  BotDraftStatusToolArgsSchema,
  BotGetToolArgsSchema,
  BotIdSchema,
  BotListToolArgsSchema,
  BotProposeToolArgsSchema,
  BotProposeUpdateToolArgsSchema,
  type BotDiagnostic,
  type BotDraftAcceptResult,
  type BotDraftFieldName,
  type BotDraftHint,
  type BotDraftInput,
  type BotDraftOperation,
  type BotDraftStatus,
  type BotDraftStatusToolResult,
  type BotDraftView,
  type BotGetToolResult,
  type BotListToolResult,
  type BotProposeToolResult,
  type BotRecord,
  isBotDraftMcpTool,
} from '@ptah-extension/shared';
import { BotDraftAcceptCoordinator } from './bot-draft-accept';
import { BOT_DRAFT_ERROR_MESSAGES, BotDraftError } from './bot-draft-errors';
import { computeBotDraftHash } from './bot-draft-hash';
import {
  sanitizeAndInspectBotDraft,
  stripHiddenCharacters,
} from './bot-draft-hints';
import { BotDraftLimits } from './bot-draft-limits';
import {
  assertDesktopControlInactive,
  buildBotDraftView,
  buildInitialDraftRow,
  checkBotDuplicateName,
  collectBotCatalogDiagnostics,
  collectProposalDiagnostics,
  computeChangedFields,
  computeSuggested,
  fromBotRecordToDraftInput,
  isBotVisibleToCaller,
  lazilyExpireDraftRow,
  normalizeBotName,
  parseDraftSchema,
  parseProposedDraft,
  parseStoredAcceptResult,
  requireViewerDraftRow,
  savedToolGrants,
  runDraftRepo,
  toBotToolSummary,
} from './bot-draft-mapping';
import type {
  BotDraftBotsPort,
  BotDraftCaller,
  BotDraftChangeListener,
  BotDraftDesktopControlPort,
  BotDraftRepositoryPort,
  BotDraftRow,
  BotDraftViewer,
} from './bot-draft-ports';

export interface BotDraftServiceDependencies {
  repository: BotDraftRepositoryPort;
  bots: BotDraftBotsPort;
  desktopControl: BotDraftDesktopControlPort;
  onChanged?: BotDraftChangeListener;
  now?: () => number;
  newId?: () => string;
  logger?: { warn(message: string, meta?: unknown): void };
}

/** Domain service for agent bot proposals and user draft review lifecycle. */
export class BotDraftService {
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly limits = new BotDraftLimits();
  private readonly acceptor: BotDraftAcceptCoordinator;

  constructor(private readonly deps: BotDraftServiceDependencies) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.acceptor = new BotDraftAcceptCoordinator({
      repository: deps.repository,
      bots: deps.bots,
      desktopControl: deps.desktopControl,
      now: this.now,
      newId: this.newId,
      logger: deps.logger,
      onChanged: (ids) => this.notifyChanged(ids),
    });
  }

  async listForAgent(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotListToolResult> {
    const params = parseDraftSchema(BotListToolArgsSchema, raw);
    const visible = await this.deps.bots.listVisible(caller.workspaceRoot);
    const search = params.search?.toLowerCase();
    const filtered = visible.filter((bot) => {
      if (!isBotVisibleToCaller(bot, caller.workspaceRoot)) return false;
      if (params.scopeFilter === 'user' && bot.scope.kind !== 'user')
        return false;
      if (params.scopeFilter === 'current' && bot.scope.kind !== 'workspace')
        return false;
      if (
        search &&
        !`${bot.name}\n${bot.description}`.toLowerCase().includes(search)
      ) {
        return false;
      }
      return true;
    });
    return {
      bots: filtered
        .slice(0, BOT_DRAFT_LIMITS.listMaxRows)
        .map(toBotToolSummary),
      truncated: filtered.length > BOT_DRAFT_LIMITS.listMaxRows,
    };
  }

  async getForAgent(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotGetToolResult> {
    const params = parseDraftSchema(BotGetToolArgsSchema, raw);
    const bot = await this.deps.bots.get(params.id);
    if (!bot || !isBotVisibleToCaller(bot, caller.workspaceRoot)) {
      throw new BotDraftError('NOT_FOUND', 'Bot not found.');
    }
    const diagnostics = await collectBotCatalogDiagnostics(
      this.deps.bots,
      bot.scope,
      bot.skills.map((skill) => skill.id),
      bot.runtime,
      'warning',
      bot.toolRequirements,
      // A saved MCP tool is not a grant to check again. A tool that this host
      // does not offer is still reported.
      bot.toolRequirements.allow.filter(
        (id) => isBotDraftMcpTool(id) && !this.deps.bots.isHostDeniedTool(id),
      ),
    );
    const mapped = fromBotRecordToDraftInput(bot);
    return {
      note: BOT_GET_DATA_NOTE,
      bot: {
        ...toBotToolSummary(bot),
        instructions: bot.instructions,
        toolRequirements: {
          allow: [...bot.toolRequirements.allow],
          deny: [...bot.toolRequirements.deny],
        },
        inactiveTriggerNotes: mapped.triggerNotes,
      },
      diagnostics,
    };
  }

  async propose(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotProposeToolResult> {
    const args = this.parseWithinSizeLimit(BotProposeToolArgsSchema, raw);
    if (args.draft.scope === 'workspace' && caller.workspaceRoot === null) {
      throw new BotDraftError('NO_REVIEW_SURFACE');
    }
    if (args.draft.scope === 'user' && args.draft.memory === 'workspace') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'User bots require private memory.',
        {
          field: 'memory',
        },
      );
    }
    const { cleaned, hints } = this.sanitizeFullDraft(args.draft);
    const now = this.now();
    this.notifyChanged(runDraftRepo(() => this.deps.repository.expireDue(now)));
    this.limits.enforceProposalRateLimit(caller.rootSessionId, now);

    return this.saveOrUpdateProposal({
      caller,
      operation: 'create',
      targetBotId: null,
      baseRevision: null,
      boundWorkspaceRoot: caller.workspaceRoot,
      proposed: cleaned,
      rationale: null,
      hints,
      suggested: computeSuggested(cleaned),
      clientKey: args.clientKey,
      now,
    });
  }

  async proposeUpdate(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotProposeToolResult> {
    const args = this.parseWithinSizeLimit(BotProposeUpdateToolArgsSchema, raw);
    const target = await this.deps.bots.get(args.botId);
    if (!target || !isBotVisibleToCaller(target, caller.workspaceRoot)) {
      throw new BotDraftError('NOT_FOUND', 'Bot not found.');
    }
    if (target.revision !== args.expectedRevision)
      throw new BotDraftError('REVISION_CONFLICT');
    if (
      args.changes.scope !== undefined &&
      args.changes.scope !== target.scope.kind
    ) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Bot scope cannot be changed.',
        { field: 'scope' },
      );
    }
    const current = fromBotRecordToDraftInput(target);
    const mergedRaw: BotDraftInput = {
      ...current,
      ...args.changes,
      whyBot: args.changes.whyBot ?? args.rationale,
      scope: target.scope.kind,
    };
    if (mergedRaw.scope === 'user' && mergedRaw.memory === 'workspace') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'User bots require private memory.',
        {
          field: 'memory',
        },
      );
    }
    const cleanedRationale = stripHiddenCharacters(args.rationale).cleaned;
    if (cleanedRationale.trim().length === 0) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Invalid bot draft parameters (rationale).',
        {
          field: 'rationale',
        },
      );
    }
    const sanitized = sanitizeAndInspectBotDraft(mergedRaw);
    const changedFields = new Set([...Object.keys(args.changes), 'whyBot']);
    const cleanedChanges = parseDraftSchema(
      BotDraftChangesSchema,
      Object.fromEntries(
        Object.entries(sanitized.cleaned).filter(([field]) =>
          changedFields.has(field),
        ),
      ),
    );
    const cleaned: BotDraftInput = { ...mergedRaw, ...cleanedChanges };
    const hints = sanitized.hints.filter((hint) =>
      changedFields.has(hint.field),
    );
    const now = this.now();
    this.notifyChanged(runDraftRepo(() => this.deps.repository.expireDue(now)));
    this.limits.enforceProposalRateLimit(caller.rootSessionId, now);

    const boundWorkspaceRoot =
      target.scope.kind === 'workspace'
        ? target.scope.workspaceRoot
        : caller.workspaceRoot;
    const proposedFields = BotDraftFieldNameSchema.options.filter((field) =>
      Object.hasOwn(args.changes, field),
    );
    const result = await this.saveOrUpdateProposal({
      caller,
      operation: 'update',
      targetBotId: target.id,
      baseRevision: target.revision,
      boundWorkspaceRoot,
      proposed: cleaned,
      rationale: cleanedRationale,
      hints,
      suggested: computeSuggested(cleaned, current),
      savedAllow: savedToolGrants(target, cleaned),
      clientKey: args.clientKey,
      now,
    });
    return { ...result, changedFields: proposedFields };
  }

  async statusForAgent(
    raw: unknown,
    caller: BotDraftCaller,
  ): Promise<BotDraftStatusToolResult> {
    const params = parseDraftSchema(BotDraftStatusToolArgsSchema, raw);
    const row = runDraftRepo(() => this.deps.repository.get(params.draftId));
    if (
      !row ||
      (row.sessionId !== caller.sessionId &&
        row.rootSessionId !== caller.sessionId)
    ) {
      throw new BotDraftError('NOT_FOUND');
    }
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      row,
      this.now(),
      this.onExpired,
    );
    const status: BotDraftStatus =
      row.status === 'accepting' ? 'pending-review' : row.status;
    const storedResult = parseStoredAcceptResult(row);
    const reason =
      status === 'superseded' && row.supersededBy
        ? `Superseded by draft ${row.supersededBy}.`
        : status === 'expired'
          ? 'Draft expired.'
          : status === 'rejected'
            ? 'Rejected by user.'
            : undefined;
    return {
      draftId: row.draftId,
      status,
      ...(storedResult
        ? { botId: storedResult.botId, revision: storedResult.revision }
        : {}),
      editedByUser: row.editedByUser,
      ...(row.finalName ? { finalName: row.finalName } : {}),
      ...(reason ? { reason } : {}),
    };
  }

  async view(
    draftId: string,
    viewer: BotDraftViewer,
    selection?: Pick<
      BotDraftInput,
      'scope' | 'skills' | 'runtime' | 'toolRequirements'
    >,
  ): Promise<BotDraftView> {
    parseDraftSchema(BotIdSchema, draftId);
    const row = requireViewerDraftRow(this.deps.repository, draftId, viewer);
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      row,
      this.now(),
      this.onExpired,
    );
    const proposed = parseProposedDraft(row);

    let targetBot: BotRecord | null = null;
    let targetView: BotDraftView['target'] | undefined;
    let changedFields: BotDraftFieldName[] = [];
    if (row.operation === 'update' && row.targetBotId !== null) {
      targetBot = await this.deps.bots.get(row.targetBotId);
      if (targetBot && targetBot.archivedAt === null) {
        const current = fromBotRecordToDraftInput(targetBot);
        targetView = {
          botId: targetBot.id,
          baseRevision: row.baseRevision ?? targetBot.revision,
          current,
          enabled: targetBot.enabled,
        };
        changedFields = computeChangedFields(current, proposed).filter(
          (field) => field !== 'triggerNotes',
        );
      }
    }

    const diagnostics: BotDiagnostic[] = [];
    if (row.status === 'pending-review' || row.status === 'accepting') {
      const checked = { ...proposed, ...selection };
      diagnostics.push(
        ...(await collectProposalDiagnostics(
          this.deps.bots,
          checked,
          row.workspaceRoot,
          row.targetBotId,
          'error',
          savedToolGrants(targetBot, checked),
        )),
      );
      if (
        row.operation === 'update' &&
        targetBot &&
        row.baseRevision !== null &&
        targetBot.revision !== row.baseRevision
      ) {
        diagnostics.push({
          code: 'REVISION_CONFLICT',
          message: BOT_DRAFT_ERROR_MESSAGES.REVISION_CONFLICT,
          severity: 'error',
        });
      }
    }

    const storedResult = parseStoredAcceptResult(row);
    let resultRemoved = false;
    let changedSinceAccept = false;
    if (storedResult) {
      // The stored result is from the time of the accept. The card states what
      // is true now, because the bot can be turned on or off after that.
      const saved = await this.deps.bots.get(storedResult.botId);
      resultRemoved = saved === null;
      storedResult.enabled = saved?.archivedAt === null && saved.enabled;
      if (saved) {
        changedSinceAccept =
          saved.revision !== storedResult.revision || saved.archivedAt !== null;
        storedResult.revision = saved.revision;
        // Earlier create results stored the final name but omitted the immutable scope.
        if (storedResult.status === 'created') {
          storedResult.scope ??= saved.scope.kind;
        }
      }
    }
    return buildBotDraftView({
      row,
      proposed,
      target: targetView,
      changedFields,
      diagnostics,
      storedResult,
      resultRemoved,
      changedSinceAccept,
      cannotRenew:
        row.status === 'expired' &&
        (this.now() >= row.absoluteExpiresAt ||
          row.draftRevision >= BOT_DRAFT_LIMITS.revisionsMax ||
          (row.operation === 'update' &&
            (!targetView || targetBot?.revision !== targetView.baseRevision))),
    });
  }

  async checkName(
    params: unknown,
    viewer: BotDraftViewer,
  ): Promise<{ available: boolean; conflictBotId?: string }> {
    const parsed = parseDraftSchema(BotDraftCheckNameParamsSchema, params);
    const row = requireViewerDraftRow(
      this.deps.repository,
      parsed.draftId,
      viewer,
    );
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      row,
      this.now(),
      this.onExpired,
    );
    return checkBotDuplicateName(
      this.deps.bots,
      normalizeBotName(parsed.name),
      row.workspaceRoot,
      row.targetBotId,
    );
  }

  async accept(
    params: unknown,
    viewer: BotDraftViewer,
  ): Promise<BotDraftAcceptResult> {
    const parsed = parseDraftSchema(BotDraftAcceptParamsSchema, params);
    const result = await this.acceptor.accept(parsed, viewer);
    if (!result.replayed) {
      this.notifyChanged([parsed.draftId]);
    }
    return result;
  }

  async enable(
    raw: unknown,
    viewer: BotDraftViewer,
  ): Promise<{ botId: string; revision: number; enabled: true }> {
    const parsed = parseDraftSchema(BotDraftEnableParamsSchema, raw);
    const row = requireViewerDraftRow(
      this.deps.repository,
      parsed.draftId,
      viewer,
    );
    const storedResult = parseStoredAcceptResult(row);
    if (row.status !== 'created' || !storedResult?.botId) {
      throw new BotDraftError('DRAFT_NOT_PENDING');
    }
    await assertDesktopControlInactive(this.deps.desktopControl);
    const bot = await this.deps.bots.get(storedResult.botId);
    if (!bot || bot.archivedAt !== null) {
      throw new BotDraftError('NOT_FOUND', 'Bot not found.');
    }
    if (bot.enabled) {
      return {
        botId: bot.id,
        revision: bot.revision,
        enabled: true,
      };
    }
    // The card showed the bot as created at this revision. A later edit may
    // have widened its rights, so turning it on is left to the Bots page.
    if (bot.revision !== storedResult.revision) {
      throw new BotDraftError('REVISION_CONFLICT');
    }
    const updated = await this.deps.bots.setEnabled({
      id: bot.id,
      expectedRevision: bot.revision,
      enabled: true,
    });
    this.notifyChanged([row.draftId]);
    return {
      botId: updated.id,
      revision: updated.revision,
      enabled: true,
    };
  }

  async reject(
    params: unknown,
    viewer: BotDraftViewer,
  ): Promise<{ status: 'rejected' }> {
    const parsed = parseDraftSchema(BotDraftRejectParamsSchema, params);
    const row = requireViewerDraftRow(
      this.deps.repository,
      parsed.draftId,
      viewer,
    );
    const now = this.now();
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      row,
      now,
      this.onExpired,
    );
    if (row.status === 'expired') throw new BotDraftError('DRAFT_EXPIRED');
    if (row.status !== 'pending-review')
      throw new BotDraftError('DRAFT_NOT_PENDING');
    const ok = runDraftRepo(() =>
      this.deps.repository.setStatus(
        row.draftId,
        ['pending-review'],
        'rejected',
        { updatedAt: now },
        parsed.draftRevision,
      ),
    );
    if (!ok) {
      const fresh = runDraftRepo(() => this.deps.repository.get(row.draftId));
      if (fresh?.status === 'expired') throw new BotDraftError('DRAFT_EXPIRED');
      if (
        fresh?.status === 'pending-review' &&
        fresh.draftRevision !== parsed.draftRevision
      )
        throw new BotDraftError('DRAFT_CHANGED');
      throw new BotDraftError('DRAFT_NOT_PENDING');
    }
    this.notifyChanged([row.draftId]);
    return { status: 'rejected' };
  }

  async renew(params: unknown, viewer: BotDraftViewer): Promise<BotDraftView> {
    const parsed = parseDraftSchema(BotDraftRenewParamsSchema, params);
    const row = requireViewerDraftRow(
      this.deps.repository,
      parsed.draftId,
      viewer,
    );
    const now = this.now();
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      row,
      now,
      this.onExpired,
    );
    if (row.status !== 'expired') {
      throw new BotDraftError(
        'DRAFT_NOT_PENDING',
        'Only expired drafts can be renewed.',
      );
    }
    if (now >= row.absoluteExpiresAt) {
      throw new BotDraftError(
        'DRAFT_EXPIRED',
        'Bot draft exceeded its maximum lifetime.',
      );
    }
    if (row.draftRevision >= BOT_DRAFT_LIMITS.revisionsMax)
      throw new BotDraftError('DRAFT_LIMIT');
    if (row.operation === 'update' && row.targetBotId !== null) {
      const target = await this.deps.bots.get(row.targetBotId);
      if (!target || target.archivedAt !== null) {
        throw new BotDraftError('NOT_FOUND', 'Target bot no longer exists.');
      }
      // An accept of this draft can never pass, so a renewal has no use.
      if (row.baseRevision !== null && target.revision !== row.baseRevision) {
        throw new BotDraftError('REVISION_CONFLICT');
      }
    }
    this.limits.enforcePendingLimits(
      this.deps.repository,
      row.rootSessionId,
      0,
    );
    const expiresAt = Math.min(
      now + BOT_DRAFT_LIMITS.idleTtlMs,
      row.absoluteExpiresAt,
    );
    const ok = runDraftRepo(() =>
      this.deps.repository.setStatus(
        row.draftId,
        ['expired'],
        'pending-review',
        {
          draftRevision: row.draftRevision + 1,
          updatedAt: now,
          expiresAt,
        },
      ),
    );
    if (!ok) throw new BotDraftError('DRAFT_NOT_PENDING');
    const view = await this.view(row.draftId, viewer);
    this.notifyChanged([row.draftId]);
    return view;
  }

  async expireDue(): Promise<number> {
    await this.acceptor.recover();
    const ids = runDraftRepo(() => this.deps.repository.expireDue(this.now()));
    if (ids.length > 0) this.notifyChanged(ids);
    return ids.length;
  }

  async expireSession(sessionId: string): Promise<number> {
    const ids = runDraftRepo(() =>
      this.deps.repository.expireSession(sessionId, this.now()),
    );
    if (ids.length > 0) this.notifyChanged(ids);
    return ids.length;
  }

  private async saveOrUpdateProposal(input: {
    caller: BotDraftCaller;
    operation: BotDraftOperation;
    targetBotId: string | null;
    baseRevision: number | null;
    boundWorkspaceRoot: string | null;
    proposed: BotDraftInput;
    rationale: string | null;
    hints: BotDraftHint[];
    suggested: BotDraftView['suggested'];
    /** Tools that the target bot already allows. */
    savedAllow?: readonly string[];
    clientKey?: string;
    now: number;
  }): Promise<BotProposeToolResult> {
    const normalizedName = normalizeBotName(input.proposed.name);
    const proposedHash = computeBotDraftHash({
      operation: input.operation,
      targetBotId: input.targetBotId,
      baseRevision: input.baseRevision,
      workspaceRoot: input.boundWorkspaceRoot,
      rationale: input.rationale,
      proposed: input.proposed,
    });

    if (input.clientKey !== undefined) {
      const key = input.clientKey;
      const existing = runDraftRepo(() =>
        this.deps.repository.findByClientKey(input.caller.sessionId, key),
      );
      if (existing) {
        return this.handleExistingClientKey({
          existing,
          operation: input.operation,
          targetBotId: input.targetBotId,
          baseRevision: input.baseRevision,
          boundWorkspaceRoot: input.boundWorkspaceRoot,
          proposed: input.proposed,
          proposedHash,
          normalizedName,
          rationale: input.rationale,
          hints: input.hints,
          suggested: input.suggested,
          savedAllow: input.savedAllow,
          now: input.now,
        });
      }
    }

    const toSupersede =
      input.operation === 'create' && input.clientKey === undefined
        ? runDraftRepo(() =>
            this.deps.repository.findPendingCreateByName(
              input.caller.sessionId,
              normalizedName,
            ),
          )
        : [];
    this.limits.enforcePendingLimits(
      this.deps.repository,
      input.caller.rootSessionId,
      toSupersede.length,
    );

    const diagnostics = await collectProposalDiagnostics(
      this.deps.bots,
      input.proposed,
      input.boundWorkspaceRoot,
      input.targetBotId,
      'warning',
      input.savedAllow,
    );
    const draftId = this.newId();
    const row = buildInitialDraftRow({
      draftId,
      sessionId: input.caller.sessionId,
      rootSessionId: input.caller.rootSessionId,
      sessionKind: input.caller.sessionKind,
      sessionTitle: input.caller.sessionTitle,
      workspaceRoot: input.boundWorkspaceRoot,
      surface: input.caller.surface,
      operation: input.operation,
      targetBotId: input.targetBotId,
      baseRevision: input.baseRevision,
      clientKey: input.clientKey ?? null,
      normalizedName,
      proposed: input.proposed,
      proposedHash,
      rationale: input.rationale,
      hints: input.hints,
      suggested: input.suggested,
      now: input.now,
    });
    runDraftRepo(() => this.deps.repository.insert(row));
    const changedIds = [draftId];
    for (const older of toSupersede) {
      const superseded = runDraftRepo(() =>
        this.deps.repository.setStatus(
          older.draftId,
          ['pending-review'],
          'superseded',
          {
            supersededBy: draftId,
            updatedAt: input.now,
          },
        ),
      );
      if (superseded) {
        changedIds.push(older.draftId);
      }
    }

    this.notifyChanged(changedIds);
    return {
      draftId,
      status: 'pending-review',
      draftRevision: 1,
      expiresAt: new Date(row.expiresAt).toISOString(),
      diagnostics,
      message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
    };
  }

  private async handleExistingClientKey(input: {
    existing: BotDraftRow;
    operation: BotDraftOperation;
    targetBotId: string | null;
    baseRevision: number | null;
    boundWorkspaceRoot: string | null;
    proposed: BotDraftInput;
    proposedHash: string;
    normalizedName: string;
    rationale: string | null;
    hints: BotDraftHint[];
    suggested: BotDraftView['suggested'];
    savedAllow?: readonly string[];
    now: number;
  }): Promise<BotProposeToolResult> {
    const { existing, now } = input;
    await lazilyExpireDraftRow(
      this.deps.repository,
      this.deps.bots,
      existing,
      now,
      this.onExpired,
    );
    if (existing.status !== 'pending-review') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Client key already belongs to a finalized draft.',
        {
          field: 'clientKey',
        },
      );
    }
    if (
      existing.operation !== input.operation ||
      existing.targetBotId !== input.targetBotId
    ) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Client key does not match the draft target.',
        {
          field: 'clientKey',
        },
      );
    }
    if (existing.baseRevision !== input.baseRevision)
      throw new BotDraftError('REVISION_CONFLICT');
    // The hash covers the workspace root. A replace from another root would
    // leave a row whose stored root and hash disagree.
    if (existing.workspaceRoot !== input.boundWorkspaceRoot) {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'Client key belongs to a draft from another workspace.',
        { field: 'clientKey' },
      );
    }

    const diagnostics = await collectProposalDiagnostics(
      this.deps.bots,
      input.proposed,
      existing.workspaceRoot,
      existing.targetBotId,
      'warning',
      input.savedAllow,
    );
    if (existing.proposedHash === input.proposedHash) {
      return {
        draftId: existing.draftId,
        status: 'pending-review',
        draftRevision: existing.draftRevision,
        expiresAt: new Date(existing.expiresAt).toISOString(),
        diagnostics,
        message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
      };
    }
    if (existing.draftRevision >= BOT_DRAFT_LIMITS.revisionsMax) {
      throw new BotDraftError('DRAFT_LIMIT');
    }

    const nextRevision = existing.draftRevision + 1;
    const expiresAt = Math.min(
      now + BOT_DRAFT_LIMITS.idleTtlMs,
      existing.absoluteExpiresAt,
    );
    const replaced = runDraftRepo(() =>
      this.deps.repository.replaceRevision(
        existing.draftId,
        existing.draftRevision,
        {
          draftRevision: nextRevision,
          normalizedName: input.normalizedName,
          proposedJson: JSON.stringify(input.proposed),
          proposedHash: input.proposedHash,
          rationale: input.rationale,
          hintsJson: JSON.stringify(input.hints),
          suggestedJson: JSON.stringify(input.suggested),
          updatedAt: now,
          expiresAt,
        },
      ),
    );
    if (!replaced) throw new BotDraftError('REVISION_CONFLICT');
    this.notifyChanged([existing.draftId]);

    return {
      draftId: existing.draftId,
      status: 'pending-review',
      draftRevision: nextRevision,
      expiresAt: new Date(expiresAt).toISOString(),
      diagnostics,
      message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
    };
  }

  private sanitizeFullDraft(draft: BotDraftInput): {
    cleaned: BotDraftInput;
    hints: BotDraftHint[];
  } {
    const { cleaned, hints } = sanitizeAndInspectBotDraft(draft);
    return { cleaned: parseDraftSchema(BotDraftInputSchema, cleaned), hints };
  }

  private parseWithinSizeLimit<T>(schema: z.ZodType<T>, raw: unknown): T {
    const parsed = parseDraftSchema(schema, raw);
    this.limits.assertPayloadWithinSizeLimit(parsed);
    return parsed;
  }

  private readonly onExpired = (draftIds: readonly string[]): void =>
    this.notifyChanged(draftIds);

  private notifyChanged(draftIds: readonly string[]): void {
    if (!this.deps.onChanged || draftIds.length === 0) return;
    try {
      this.deps.onChanged(draftIds);
    } catch (error: unknown) {
      this.deps.logger?.warn('Bot draft change listener failed.', {
        draftIds,
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  }
}
