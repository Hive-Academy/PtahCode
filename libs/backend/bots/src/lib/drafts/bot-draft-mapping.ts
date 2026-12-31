import { isDeepStrictEqual } from 'node:util';
import type { z } from 'zod';
import {
  BOT_FATAL_RUNTIME_DIAGNOSTIC_CODES,
  BOT_DRAFT_LIMITS,
  isBotDraftMcpTool,
  newBotToolGrants,
  requiresBotDraftToolConfirmation,
  uncheckedBotDraftToolWarning,
  BotDraftFieldNameSchema,
  revealHiddenCharacters,
  type BotAvatar,
  type BotDiagnostic,
  type BotDraftAcceptResult,
  type BotDraftConfirmationKind,
  type BotDraftFieldName,
  type BotDraftHiddenCharacter,
  type BotDraftHint,
  type BotDraftInput,
  type BotDraftOperation,
  type BotDraftSavedValues,
  type BotDraftSessionKind,
  type BotDraftStatus,
  type BotDraftSurface,
  type BotDraftView,
  type BotEditable,
  type BotRecord,
  type BotRuntime,
  type BotToolSummary,
} from '@ptah-extension/shared';
import { BOT_DRAFT_ERROR_MESSAGES, BotDraftError } from './bot-draft-errors';
import type {
  BotDraftBotsPort,
  BotDraftDesktopControlPort,
  BotDraftRepositoryPort,
  BotDraftRow,
  BotDraftViewer,
} from './bot-draft-ports';

export type BotDraftToolDiagnostic = {
  code: string;
  message: string;
  severity: 'warning' | 'error';
  field?: BotDraftFieldName;
  skillId?: string;
};

const PERSISTED_DRAFT_FIELDS: readonly BotDraftFieldName[] =
  BotDraftFieldNameSchema.options.filter((field) => field !== 'whyBot');

/** Normalizes a bot name for NFKC and case-insensitive duplicate checks. */
export function normalizeBotName(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase();
}

/** Extracts only the folder name from a workspace root for UI display. */
export function workspaceFolderLabel(
  workspaceRoot: string | null,
): string | null {
  if (workspaceRoot === null) return null;
  const trimmed = workspaceRoot.replace(/[\\/]+$/, '');
  if (!trimmed) return workspaceRoot;
  const sepIndex = Math.max(
    trimmed.lastIndexOf('/'),
    trimmed.lastIndexOf('\\'),
  );
  return sepIndex >= 0 ? trimmed.slice(sepIndex + 1) : trimmed;
}

/** Formats a bot runtime as a short, host-path-free display label. */
export function formatRuntimeLabel(runtime: BotRuntime): string {
  if (runtime.kind === 'default') return 'Default';
  if (runtime.kind === 'main') {
    const base = `${runtime.providerId} / ${runtime.model}`;
    return runtime.effort ? `${base} (${runtime.effort})` : base;
  }
  const target =
    runtime.target.kind === 'system'
      ? runtime.target.cli
      : runtime.target.ptahCliId;
  const qualifier = runtime.model ?? runtime.modelTier;
  return qualifier ? `${target} (${qualifier})` : target;
}

/** Projects a BotRecord into the instruction-free agent list summary. */
export function toBotToolSummary(bot: BotRecord): BotToolSummary {
  return {
    id: bot.id,
    name: bot.name,
    description: bot.description,
    scopeKind: bot.scope.kind,
    enabled: bot.enabled,
    runtimeLabel: formatRuntimeLabel(bot.runtime),
    skillIds: bot.skills.map((skill) => skill.id),
    approvalMode: bot.approvalRules.mode,
    memory: bot.memoryScope.kind,
    revision: bot.revision,
  };
}

/** True when a bot is unarchived and visible from the caller's bound root. */
export function isBotVisibleToCaller(
  bot: BotRecord,
  workspaceRoot: string | null,
): boolean {
  if (bot.archivedAt !== null) return false;
  if (bot.scope.kind === 'user') return true;
  return workspaceRoot !== null && bot.scope.workspaceRoot === workspaceRoot;
}

/** Records agent-requested options that are wider than the safe defaults. */
export function computeSuggested(
  proposed: BotDraftInput,
  current?: BotDraftSavedValues | BotDraftInput,
): BotDraftView['suggested'] {
  const suggested: BotDraftView['suggested'] = {};
  if (proposed.approvalMode === 'auto' && current?.approvalMode !== 'auto') {
    suggested.approvalMode = 'auto';
  }
  if (proposed.memory === 'workspace' && current?.memory !== 'workspace') {
    suggested.memory = 'workspace';
  }
  if (proposed.scope === 'user' && current?.scope !== 'user') {
    suggested.scope = 'user';
  }
  return suggested;
}

/** Computes changed persisted fields between saved and proposed bot inputs. */
export function computeChangedFields(
  before: BotDraftSavedValues | BotDraftInput,
  after: BotDraftInput,
): BotDraftFieldName[] {
  return PERSISTED_DRAFT_FIELDS.filter(
    (field) => !isDeepStrictEqual(before[field], after[field]),
  );
}

/** Lists confirmation boxes required to accept a create draft. */
export function mapCreateConfirmations(
  definition: BotDraftInput,
): BotDraftConfirmationKind[] {
  const required: BotDraftConfirmationKind[] = [];
  if (definition.approvalMode === 'auto') required.push('autoApproval');
  if (definition.memory === 'workspace') required.push('workspaceMemory');
  if (definition.scope === 'user') required.push('userScope');
  if (definition.toolRequirements.allow.some(requiresBotDraftToolConfirmation))
    required.push('toolWidening');
  return required;
}

/** Lists confirmation boxes required to accept an update draft. */
export function mapUpdateConfirmations(
  definition: BotDraftInput,
  targetBot: BotRecord,
): BotDraftConfirmationKind[] {
  const required: BotDraftConfirmationKind[] = [];
  if (
    definition.approvalMode === 'auto' &&
    targetBot.approvalRules.mode !== 'auto'
  ) {
    required.push('autoApproval');
  }
  if (
    definition.memory === 'workspace' &&
    targetBot.memoryScope.kind !== 'workspace'
  ) {
    required.push('workspaceMemory');
  }
  if (definition.scope === 'user' && targetBot.scope.kind !== 'user') {
    required.push('userScope');
  }
  const savedAllow = new Set(targetBot.toolRequirements.allow);
  const finalDeny = new Set(definition.toolRequirements.deny);
  const addedAllow = definition.toolRequirements.allow.some(
    (id) => !savedAllow.has(id),
  );
  const removedDeny = targetBot.toolRequirements.deny.some(
    (id) => !finalDeny.has(id),
  );
  if (addedAllow || removedDeny) {
    required.push('toolWidening');
  }
  return required;
}

/** Maps a validated draft input and bound workspace root into a BotEditable. */
/** The tools of the definition that the saved bot already grants. */
export function savedToolGrants(
  targetBot: Pick<BotRecord, 'toolRequirements'> | null | undefined,
  definition: Pick<BotDraftInput, 'toolRequirements'>,
): readonly string[] {
  const added = newBotToolGrants(
    targetBot?.toolRequirements,
    definition.toolRequirements,
  );
  return definition.toolRequirements.allow.filter((id) => !added.includes(id));
}

export function toBotEditable(
  draft: BotDraftInput,
  boundWorkspaceRoot: string | null,
  existingAvatar?: BotAvatar,
): BotEditable {
  let scope: BotEditable['scope'];
  if (draft.scope === 'workspace') {
    if (boundWorkspaceRoot === null) {
      throw new BotDraftError(
        'WORKSPACE_CHANGED',
        'Workspace scope requires an open workspace root.',
        { field: 'scope' },
      );
    }
    scope = { kind: 'workspace', workspaceRoot: boundWorkspaceRoot };
  } else {
    scope = { kind: 'user' };
  }

  let memoryScope: BotEditable['memoryScope'];
  if (draft.memory === 'workspace') {
    if (draft.scope === 'user') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        'User bots require private memory.',
        { field: 'memory' },
      );
    }
    if (boundWorkspaceRoot === null) {
      throw new BotDraftError(
        'WORKSPACE_CHANGED',
        'Workspace memory requires an open workspace root.',
        { field: 'memory' },
      );
    }
    memoryScope = { kind: 'workspace', workspaceRoot: boundWorkspaceRoot };
  } else {
    memoryScope = { kind: 'private' };
  }

  return {
    name: draft.name,
    description: draft.description,
    instructions: draft.instructions,
    scope,
    skills: draft.skills.map((id) => ({ id })),
    runtime: draft.runtime,
    memoryScope,
    toolRequirements: {
      allow: [...draft.toolRequirements.allow],
      deny: [...draft.toolRequirements.deny],
    },
    triggers: [],
    approvalRules: { mode: draft.approvalMode },
    ...(existingAvatar === undefined ? {} : { avatar: existingAvatar }),
  };
}

function extractTriggerNotes(record: BotRecord): string[] {
  if (record.origin.kind === 'legacy') {
    return [...record.origin.inactiveTriggers];
  }
  return [];
}

/**
 * Converts a saved BotRecord into saved draft values for Before/After
 * comparison. `whyBot` is draft-only, so saved bots use `''`.
 */
export function fromBotRecordToDraftInput(
  record: BotRecord,
): BotDraftSavedValues {
  return {
    name: record.name,
    description: record.description,
    whyBot: '',
    instructions: record.instructions,
    scope: record.scope.kind,
    runtime: record.runtime,
    skills: record.skills.map((skill) => skill.id),
    toolRequirements: {
      allow: [...record.toolRequirements.allow],
      deny: [...record.toolRequirements.deny],
    },
    memory: record.memoryScope.kind,
    approvalMode: record.approvalRules.mode,
    triggerNotes: extractTriggerNotes(record),
  };
}

/** Creates an initial pending-review BotDraftRow with TTL bounds. */
export function buildInitialDraftRow(input: {
  draftId: string;
  sessionId: string;
  rootSessionId: string;
  sessionKind: BotDraftSessionKind;
  sessionTitle: string | null;
  workspaceRoot: string | null;
  surface: BotDraftSurface;
  operation: BotDraftOperation;
  targetBotId: string | null;
  baseRevision: number | null;
  clientKey: string | null;
  normalizedName: string;
  proposed: BotDraftInput;
  proposedHash: string;
  rationale: string | null;
  hints: readonly BotDraftHint[];
  suggested: BotDraftView['suggested'];
  now: number;
}): BotDraftRow {
  return {
    draftId: input.draftId,
    sessionId: input.sessionId,
    rootSessionId: input.rootSessionId,
    sessionKind: input.sessionKind,
    sessionTitle:
      input.sessionTitle === null ? null : input.sessionTitle.slice(0, 200),
    workspaceRoot: input.workspaceRoot,
    surface: input.surface,
    operation: input.operation,
    targetBotId: input.targetBotId,
    baseRevision: input.baseRevision,
    status: 'pending-review',
    draftRevision: 1,
    clientKey: input.clientKey,
    normalizedName: input.normalizedName,
    proposedJson: JSON.stringify(input.proposed),
    proposedHash: input.proposedHash,
    rationale: input.rationale,
    hintsJson: JSON.stringify(input.hints),
    suggestedJson: JSON.stringify(input.suggested),
    createdAt: input.now,
    updatedAt: input.now,
    expiresAt: input.now + BOT_DRAFT_LIMITS.idleTtlMs,
    absoluteExpiresAt: input.now + BOT_DRAFT_LIMITS.absoluteTtlMs,
    supersededBy: null,
    acceptClaim: null,
    acceptClaimedAt: null,
    resultJson: null,
    editedByUser: false,
    finalName: null,
  };
}

/** Checks whether an unarchived visible bot already uses `normalizedName`. */
export async function checkBotDuplicateName(
  bots: BotDraftBotsPort,
  normalizedName: string,
  workspaceRoot: string | null,
  excludeBotId: string | null,
): Promise<{ available: boolean; conflictBotId?: string }> {
  const visible = await bots.listVisible(workspaceRoot);
  const conflict = visible.find(
    (bot) =>
      bot.archivedAt === null &&
      bot.id !== excludeBotId &&
      normalizeBotName(bot.name) === normalizedName,
  );
  return conflict
    ? { available: false, conflictBotId: conflict.id }
    : { available: true };
}

type DraftCatalogPort = Pick<BotDraftBotsPort, 'catalog' | 'isHostDeniedTool'>;

function checkToolGrant(
  bots: DraftCatalogPort,
  toolIds: readonly string[],
  id: string,
): 'available' | 'unchecked' | 'unavailable' {
  if (bots.isHostDeniedTool(id)) return 'unavailable';
  if (toolIds.includes(id)) return 'available';
  return isBotDraftMcpTool(id) ? 'unchecked' : 'unavailable';
}

/** Collects non-blocking catalog/skill/runtime diagnostics for a draft or bot. */
export async function collectBotCatalogDiagnostics(
  bots: DraftCatalogPort,
  scope: BotEditable['scope'],
  skillIds: readonly string[],
  runtime: BotRuntime,
  severity: 'warning' | 'error',
  toolRequirements: BotEditable['toolRequirements'],
  savedAllow: readonly string[] = [],
): Promise<BotDraftToolDiagnostic[]> {
  const uniqueSkillIds = [...new Set(skillIds)];
  let catalog;
  try {
    catalog = await bots.catalog(scope, {
      runtime,
      skills: uniqueSkillIds.map((id) => ({ id })),
      toolRequirements,
    });
  } catch {
    return [
      {
        code: 'CATALOG_UNAVAILABLE',
        message: 'Bot catalog is unavailable.',
        severity,
      },
    ];
  }
  const diagnostics: BotDraftToolDiagnostic[] = [];
  if (catalog.status !== 'available') {
    diagnostics.push({
      code: 'CATALOG_UNAVAILABLE',
      message: 'Bot catalog is unavailable.',
      severity,
    });
  }
  if (catalog.status !== 'unavailable') {
    for (const skillId of uniqueSkillIds) {
      if (diagnostics.length >= 98) break;
      if (!catalog.skillIds.includes(skillId)) {
        diagnostics.push({
          code: 'SKILL_UNRESOLVED',
          ...(severity === 'error' ? { skillId } : {}),
          message: `Skill ${skillId} is not installed.`.slice(0, 300),
          field: 'skills',
          severity,
        });
      }
    }
    if (!catalog.runtimeAvailable(runtime)) {
      diagnostics.push({
        code: 'RUNTIME_UNRESOLVED',
        message: 'Selected runtime is unavailable.',
        field: 'runtime',
        severity,
      });
    }
  }
  // The cases above block accept, so they keep the severity of the caller.
  // The catalog reports the same cases as plain warnings: skip those.
  const reported = new Set(diagnostics.map(({ code }) => code));
  // Replace the catalog's generic tool warning with per-tool diagnostics below.
  if (toolRequirements.allow.length || toolRequirements.deny.length) {
    reported.add('TOOL_UNRESOLVED');
  }
  for (const diagnostic of catalog.diagnostics ?? []) {
    if (diagnostics.length >= 98) break;
    if (reported.has(diagnostic.code)) continue;
    const field = BotDraftFieldNameSchema.safeParse(
      diagnostic.field?.split('.')[0],
    );
    const mapped: BotDraftToolDiagnostic = {
      code: diagnostic.code,
      message: diagnostic.message.slice(0, 300),
      severity: diagnostic.severity,
      ...(field.success ? { field: field.data } : {}),
    };
    if (!diagnostics.some((existing) => isDeepStrictEqual(existing, mapped))) {
      diagnostics.push(mapped);
    }
  }
  // A tool id the catalog does not know is shown, not silently accepted. When
  // the catalog is only partial, a missing id may be a gap in the catalog.
  // A tool that the saved bot already allows is not a new grant; an update
  // that leaves it alone is not blocked by a catalog gap.
  const grants = new Set(
    (toolRequirements?.allow ?? []).filter((id) => !savedAllow.includes(id)),
  );
  for (const toolId of new Set([
    ...grants,
    ...(toolRequirements?.deny ?? []),
  ])) {
    const grant = grants.has(toolId);
    if (!grant && bots.isHostDeniedTool(toolId)) continue;
    const status = checkToolGrant(bots, catalog.toolIds, toolId);
    if (status === 'available') continue;
    diagnostics.push({
      code: 'TOOL_UNRESOLVED',
      message:
        grant && status === 'unchecked'
          ? uncheckedBotDraftToolWarning(toolId)
          : `Tool ${toolId} is unavailable.`,
      field: 'toolRequirements',
      severity: grant && status === 'unavailable' ? severity : 'warning',
    });
  }
  return diagnostics;
}

/** Collects duplicate-name and catalog diagnostics for a proposed draft. */
export async function collectProposalDiagnostics(
  bots: BotDraftBotsPort,
  proposed: BotDraftInput,
  workspaceRoot: string | null,
  excludeBotId: string | null,
  severity: 'warning' | 'error',
  savedAllow: readonly string[] = [],
): Promise<BotDraftToolDiagnostic[]> {
  const diagnostics: BotDraftToolDiagnostic[] = [];
  const duplicate = await checkBotDuplicateName(
    bots,
    normalizeBotName(proposed.name),
    workspaceRoot,
    excludeBotId,
  );
  if (!duplicate.available) {
    diagnostics.push({
      code: 'DUPLICATE_NAME',
      message: 'A bot with this name already exists.',
      field: 'name',
      severity,
    });
  }
  const scope: BotEditable['scope'] =
    proposed.scope === 'workspace' && workspaceRoot !== null
      ? { kind: 'workspace', workspaceRoot }
      : { kind: 'user' };
  diagnostics.push(
    ...(await collectBotCatalogDiagnostics(
      bots,
      scope,
      proposed.skills,
      proposed.runtime,
      severity,
      proposed.toolRequirements,
      savedAllow,
    )),
  );
  return diagnostics;
}

/** Verifies catalog availability, skills, and runtime strictly before accept. */
export async function verifyAcceptCatalog(
  bots: DraftCatalogPort,
  scope: BotEditable['scope'],
  definition: BotDraftInput,
  savedAllow: readonly string[] = [],
  savedRuntime?: BotRuntime,
): Promise<void> {
  let catalog;
  try {
    catalog = await bots.catalog(scope, {
      runtime: definition.runtime,
      skills: definition.skills.map((id) => ({ id })),
      toolRequirements: definition.toolRequirements,
    });
  } catch {
    throw new BotDraftError('CATALOG_UNAVAILABLE');
  }
  if (catalog.status !== 'available')
    throw new BotDraftError('CATALOG_UNAVAILABLE');
  for (const skillId of definition.skills) {
    if (!catalog.skillIds.includes(skillId)) {
      throw new BotDraftError('SKILL_UNRESOLVED', undefined, {
        field: 'skills',
      });
    }
  }
  const runtimeUnchanged =
    savedRuntime !== undefined &&
    isDeepStrictEqual(savedRuntime, definition.runtime);
  if (
    !runtimeUnchanged &&
    (!catalog.runtimeAvailable(definition.runtime) ||
      catalog.diagnostics?.some((d) =>
        BOT_FATAL_RUNTIME_DIAGNOSTIC_CODES.includes(d.code),
      ))
  ) {
    throw new BotDraftError(
      'INVALID_PARAMS',
      'Selected runtime is unavailable.',
      {
        field: 'runtime',
      },
    );
  }
  for (const toolId of definition.toolRequirements.allow) {
    if (savedAllow.includes(toolId)) continue;
    if (checkToolGrant(bots, catalog.toolIds, toolId) === 'unavailable') {
      throw new BotDraftError(
        'INVALID_PARAMS',
        `Tool ${toolId} is unavailable.`,
        { field: 'toolRequirements' },
      );
    }
  }
}

/** Assembles a renderer-facing BotDraftView from a stored row and target state. */
/** Text of each field that can hold hidden characters, as stored. */
function hiddenCharacterFieldTexts(
  proposed: BotDraftInput,
  rationale: string | null,
): Array<[BotDraftHiddenCharacter['field'], string]> {
  const runtimeText = Object.values(proposed.runtime)
    .filter((value): value is string => typeof value === 'string')
    .join('\n');
  return [
    ['name', proposed.name],
    ['description', proposed.description],
    ['whyBot', proposed.whyBot],
    ['instructions', proposed.instructions],
    ['runtime', runtimeText],
    ['skills', proposed.skills.join('\n')],
    [
      'toolRequirements',
      [
        ...proposed.toolRequirements.allow,
        ...proposed.toolRequirements.deny,
      ].join('\n'),
    ],
    ['triggerNotes', proposed.triggerNotes.join('\n')],
    ['rationale', rationale ?? ''],
  ];
}

/**
 * Lists the hidden characters that remain in the STORED content. The card
 * shows them through the shared reveal helper; the hash and the accepted
 * bot use the stored text, never the revealed display text.
 */
const BOT_DRAFT_HIDDEN_CHARACTERS_MAX = 500;

export function collectStoredHiddenCharacters(
  proposed: BotDraftInput,
  rationale: string | null,
): BotDraftHiddenCharacter[] {
  const found: BotDraftHiddenCharacter[] = [];
  for (const [field, text] of hiddenCharacterFieldTexts(proposed, rationale)) {
    for (const entry of revealHiddenCharacters(text).hidden) {
      found.push({ field, codePoint: entry.codePoint, count: entry.count });
    }
  }
  // The list is a summary for the card. The revealed text still marks every
  // character, so a cap here must not make the draft unreadable.
  return found.slice(0, BOT_DRAFT_HIDDEN_CHARACTERS_MAX);
}

export function buildBotDraftView(input: {
  row: BotDraftRow;
  proposed: BotDraftInput;
  target?: BotDraftView['target'];
  changedFields: BotDraftFieldName[];
  diagnostics: BotDiagnostic[];
  storedResult: BotDraftAcceptResult | null;
  resultRemoved: boolean;
  changedSinceAccept?: boolean;
  cannotRenew?: boolean;
}): BotDraftView {
  const { row, proposed, target, changedFields, diagnostics, storedResult } =
    input;
  const viewStatus: BotDraftStatus =
    row.status === 'accepting' ? 'pending-review' : row.status;
  return {
    draftId: row.draftId,
    draftRevision: row.draftRevision,
    proposedHash: row.proposedHash,
    status: viewStatus,
    operation: row.operation,
    surface: row.surface,
    workspaceLabel: workspaceFolderLabel(row.workspaceRoot),
    proposer: {
      sessionKind: row.sessionKind,
      sessionTitle: row.sessionTitle,
    },
    proposed,
    ...(target ? { target } : {}),
    ...(row.rationale !== null ? { rationale: row.rationale } : {}),
    changedFields,
    hints: JSON.parse(row.hintsJson) as BotDraftHint[],
    hiddenCharacters: collectStoredHiddenCharacters(proposed, row.rationale),
    diagnostics,
    suggested: JSON.parse(row.suggestedJson) as BotDraftView['suggested'],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    ...(input.cannotRenew ? { cannotRenew: true } : {}),
    ...(row.supersededBy ? { supersededBy: row.supersededBy } : {}),
    ...(storedResult
      ? {
          result: {
            botId: storedResult.botId,
            revision: storedResult.revision,
            enabled: storedResult.enabled,
            ...(input.resultRemoved ? { removed: true as const } : {}),
            ...(input.changedSinceAccept
              ? { changedSinceAccept: true as const }
              : {}),
            name: row.finalName ?? proposed.name,
            scope: storedResult.scope ?? target?.current.scope,
          },
        }
      : {}),
  };
}

/** Validates an unknown payload against a Zod schema, throwing INVALID_PARAMS on failure. */
export function parseDraftSchema<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const issuePath = firstIssue?.path.length
      ? firstIssue.path.join('.')
      : undefined;
    const message = issuePath
      ? `Invalid bot draft parameters (${issuePath}).`
      : BOT_DRAFT_ERROR_MESSAGES.INVALID_PARAMS;
    throw new BotDraftError(
      'INVALID_PARAMS',
      message,
      issuePath ? { field: issuePath } : undefined,
    );
  }
  return parsed.data;
}

/** Executes a repository call and maps storage errors to PERSISTENCE_UNAVAILABLE. */
export function runDraftRepo<T>(action: () => T): T {
  try {
    return action();
  } catch (error: unknown) {
    if (error instanceof BotDraftError) throw error;
    throw new BotDraftError('PERSISTENCE_UNAVAILABLE');
  }
}

/** Parses the stored proposed draft JSON from a repository row. */
export function parseProposedDraft(row: BotDraftRow): BotDraftInput {
  return JSON.parse(row.proposedJson) as BotDraftInput;
}

export const BOT_CREATION_REVISION = 1;

/** Parses the stored accept result JSON from a repository row, or null. */
export function parseStoredAcceptResult(
  row: BotDraftRow,
): BotDraftAcceptResult | null {
  if (row.resultJson === null) return null;
  const result = JSON.parse(row.resultJson) as BotDraftAcceptResult;
  // Older recovery runs stored the live revision, which may include later edits.
  if (result.status === 'created') result.revision = BOT_CREATION_REVISION;
  return result;
}

/** Loads a draft row and enforces viewer authorization (workspace root or user scope). */
export function requireViewerDraftRow(
  repository: BotDraftRepositoryPort,
  draftId: string,
  viewer: BotDraftViewer,
): BotDraftRow {
  const row = runDraftRepo(() => repository.get(draftId));
  if (!row) throw new BotDraftError('NOT_FOUND');
  // A draft proposed from a workspace stays visible only to a window that has
  // that workspace open, whatever scope the draft proposes. Accept re-checks
  // the workspace for workspace scope and workspace memory.
  const authorized =
    row.workspaceRoot === null ||
    viewer.workspaceRoots.includes(row.workspaceRoot);
  if (!authorized) throw new BotDraftError('NOT_FOUND');
  return row;
}

/** Fails closed when agent desktop control is active, throws, or returns a non-boolean. */
export async function assertDesktopControlInactive(
  desktopControl: BotDraftDesktopControlPort,
): Promise<void> {
  let active: unknown;
  try {
    active = await desktopControl.isAgentDesktopControlActive();
  } catch {
    throw new BotDraftError('DESKTOP_CONTROL_ACTIVE');
  }
  if (typeof active !== 'boolean' || active) {
    throw new BotDraftError('DESKTOP_CONTROL_ACTIVE');
  }
}

/** Lazily expires a pending draft row when TTL elapsed or its update target vanished. */
export async function lazilyExpireDraftRow(
  repository: BotDraftRepositoryPort,
  bots: BotDraftBotsPort,
  row: BotDraftRow,
  now: number,
  onExpired: ((draftIds: readonly string[]) => void) | undefined,
): Promise<void> {
  if (row.status !== 'pending-review') return;
  let shouldExpire = now > row.expiresAt || now > row.absoluteExpiresAt;
  if (!shouldExpire && row.operation === 'update' && row.targetBotId !== null) {
    const target = await bots.get(row.targetBotId);
    if (!target || target.archivedAt !== null) shouldExpire = true;
  }
  if (!shouldExpire) return;
  const changed = runDraftRepo(() =>
    repository.setStatus(row.draftId, ['pending-review'], 'expired', {
      updatedAt: now,
    }),
  );
  if (changed) {
    row.status = 'expired';
    row.updatedAt = now;
    onExpired?.([row.draftId]);
  }
}
