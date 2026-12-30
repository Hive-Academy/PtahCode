import {
  AlertCircle,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Download,
  Hourglass,
  Info,
  MessageSquare,
  Monitor,
  Pencil,
  Power,
  RefreshCw,
  Repeat,
  Slash,
  XCircle,
} from 'lucide-angular';
import {
  revealHiddenCharacters,
  type BotDiagnostic,
  type BotDraftAcceptParams,
  type BotDraftApprovalMode,
  type BotDraftFieldName,
  type BotDraftHint,
  type BotDraftHiddenCharacter,
  type BotDraftInput,
  type BotDraftMemory,
  type BotDraftSavedValues,
  type BotDraftScopeKind,
  type BotDraftView,
  type BotRuntime,
} from '@ptah-extension/shared';

export const BOT_DRAFT_CARD_ICONS = {
  bot: Bot,
  info: Info,
  pencil: Pencil,
  clock: Clock,
  check: Check,
  checkCircle: CheckCircle2,
  alertCircle: AlertCircle,
  alertTriangle: AlertTriangle,
  xCircle: XCircle,
  slash: Slash,
  hourglass: Hourglass,
  repeat: Repeat,
  refresh: RefreshCw,
  download: Download,
  power: Power,
  message: MessageSquare,
  monitor: Monitor,
} as const;

export interface BotDraftToolResultRef {
  readonly draftId: string;
  readonly status?: string;
  readonly draftRevision?: number;
  readonly changedFields?: readonly BotDraftFieldName[];
}

export interface InstructionDiffLine {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

export interface ToolWideningInfo {
  readonly widened: boolean;
  readonly addedAllow: readonly string[];
  readonly removedDeny: readonly string[];
}

/** Display form of agent text: hidden characters become visible markers. */
export function reveal(text: string): string {
  return revealHiddenCharacters(text).text;
}

/**
 * Display copy of a definition. Only for rendering: an accept that carried it
 * would save the markers instead of the reviewed text.
 */
export function revealDefinition(def: BotDraftSavedValues): BotDraftInput {
  return {
    ...def,
    name: reveal(def.name),
    description: reveal(def.description),
    whyBot: reveal(def.whyBot),
    instructions: reveal(def.instructions),
    skills: def.skills.map(reveal),
    toolRequirements: {
      allow: def.toolRequirements.allow.map(reveal),
      deny: def.toolRequirements.deny.map(reveal),
    },
    triggerNotes: def.triggerNotes.map(reveal),
  };
}

const FIELD_LABELS: Readonly<Record<BotDraftHiddenCharacter['field'], string>> =
  {
    name: 'Name',
    description: 'Purpose',
    whyBot: 'Why a bot',
    instructions: 'Instructions',
    scope: 'Where',
    runtime: 'Model',
    skills: 'Skills',
    toolRequirements: 'Tools',
    memory: 'Memory',
    approvalMode: 'Approvals',
    triggerNotes: 'Later notes',
    rationale: 'Why this change',
  };

export function formatFieldLabel(
  field: BotDraftHiddenCharacter['field'],
): string {
  return FIELD_LABELS[field];
}

const HINT_LABELS: Readonly<Record<BotDraftHint['code'], string>> = {
  'hidden-characters-removed': 'Hidden characters removed',
  link: 'Link',
  'sensitive-word': 'Sensitive word',
};

export function formatHintLabel(code: BotDraftHint['code']): string {
  return HINT_LABELS[code];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const FAILURE_REASON_LIMIT = 300;
const FAILURE_REASON_SCAN_LIMIT = 4 * FAILURE_REASON_LIMIT;

function extractToolOutputText(output: unknown): string | null {
  if (typeof output === 'string') return output;
  const content = Array.isArray(output)
    ? output
    : isRecord(output)
      ? output['content']
      : null;
  if (!Array.isArray(content)) return null;
  const part = content.find(
    (entry: unknown) => isRecord(entry) && entry['type'] === 'text',
  );
  return isRecord(part) && typeof part['text'] === 'string'
    ? part['text']
    : null;
}

/** Extracts `{ draftId }` from an MCP bot-draft proposal `toolOutput`. */
export function parseBotDraftToolResult(
  output: unknown,
): BotDraftToolResultRef | null {
  let parsed: unknown;
  if (isRecord(output) && typeof output['draftId'] === 'string') {
    parsed = output;
  } else {
    const text = extractToolOutputText(output);
    if (!text) return null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // degradation-audit: reported - an unreadable result is shown on the card as a tool failure.
      return null;
    }
  }
  if (!isRecord(parsed) || typeof parsed['draftId'] !== 'string') {
    return null;
  }
  const draftId = parsed['draftId'].trim();
  if (!draftId) return null;
  return {
    draftId,
    ...(typeof parsed['status'] === 'string'
      ? { status: parsed['status'] }
      : {}),
    ...(typeof parsed['draftRevision'] === 'number'
      ? { draftRevision: parsed['draftRevision'] }
      : {}),
    ...(Array.isArray(parsed['changedFields'])
      ? {
          changedFields: parsed['changedFields'].filter(
            (field): field is BotDraftFieldName => typeof field === 'string',
          ),
        }
      : {}),
  };
}

/**
 * One line of plain text from a refused proposal, or null when the result has
 * none. The text comes from a tool, so its length is limited and hidden
 * characters become markers.
 */
export function extractDraftFailureReason(output: unknown): string | null {
  const text = (extractToolOutputText(output) ?? '')
    .slice(0, FAILURE_REASON_SCAN_LIMIT)
    // `\s` and `trim` also match U+FEFF, which must become a marker.
    .replace(/[^\S\uFEFF]+/g, ' ')
    .replace(/^ | $/g, '');
  if (!text || /^[[{]/.test(text)) return null;
  const characters = Array.from(text);
  return reveal(
    characters.length > FAILURE_REASON_LIMIT
      ? `${characters.slice(0, FAILURE_REASON_LIMIT).join('').replace(/ $/, '')}…`
      : text,
  );
}

/** Two-letter uppercase initials for the bot avatar chip. */
export function botInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'BT';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
}

export function formatRuntimeLabel(runtime: BotRuntime): string {
  if (runtime.kind === 'default') return 'Default model';
  const effort = runtime.effort ? ` (${runtime.effort})` : '';
  if (runtime.kind === 'main') {
    return reveal(`${runtime.providerId} · ${runtime.model}${effort}`);
  }
  const target =
    runtime.target.kind === 'system'
      ? runtime.target.cli
      : runtime.target.ptahCliId;
  const model = runtime.model ?? runtime.modelTier ?? 'default';
  return reveal(`${target} · ${model}${effort}`);
}

export function formatMemoryDisplayLabel(memory: BotDraftMemory): string {
  return memory === 'workspace' ? 'Workspace memory' : 'Private to this bot';
}

export function formatApprovalDisplayLabel(mode: BotDraftApprovalMode): string {
  switch (mode) {
    case 'auto':
      return 'Allow automatically';
    case 'deny':
      return 'Deny';
    default:
      return 'Ask before each change';
  }
}

export function formatScopeDisplayLabel(
  scope: BotDraftScopeKind,
  workspaceLabel: string | null,
): string {
  if (scope === 'user') return 'Your user-wide bots';
  return workspaceLabel
    ? `This workspace · ${workspaceLabel}`
    : 'This workspace';
}

export function formatScopeLocationText(
  scope: BotDraftScopeKind,
  workspaceLabel: string | null,
): string {
  if (scope === 'user') return 'your user-wide bots';
  return workspaceLabel ?? 'this workspace';
}

export function computeInstructionLines(text: string): readonly string[] {
  if (!text) return [];
  return text.split('\n');
}

/**
 * Simple LCS line diff returning explicit Same / Removed / Added entries for
 * plain-text update comparisons.
 */
export function computeInstructionDiffLines(
  before: string,
  after: string,
): readonly InstructionDiffLine[] {
  // Compare the stored text; the caller reveals each line for display.
  const a = before.split('\n');
  const b = after.split('\n');
  const m = a.length;
  const n = b.length;

  // Guard huge inputs against quadratic memory.
  if (m * n > 20_000) {
    return [
      ...a.map((text): InstructionDiffLine => ({ kind: 'removed', text })),
      ...b.map((text): InstructionDiffLine => ({ kind: 'added', text })),
    ];
  }

  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array<number>(n + 1).fill(0),
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const result: InstructionDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ kind: 'removed', text: a[i] });
      i++;
    } else {
      result.push({ kind: 'added', text: b[j] });
      j++;
    }
  }
  while (i < m) {
    result.push({ kind: 'removed', text: a[i++] });
  }
  while (j < n) {
    result.push({ kind: 'added', text: b[j++] });
  }
  return result;
}

export function computeToolWidening(
  before: BotDraftInput['toolRequirements'],
  after: BotDraftInput['toolRequirements'],
): ToolWideningInfo {
  const beforeAllow = new Set(before.allow);
  const afterDeny = new Set(after.deny);
  const addedAllow = after.allow.filter((id) => !beforeAllow.has(id));
  const removedDeny = before.deny.filter((id) => !afterDeny.has(id));
  return {
    widened: addedAllow.length > 0 || removedDeny.length > 0,
    addedAllow,
    removedDeny,
  };
}

const COMPARABLE_FIELDS: readonly BotDraftFieldName[] = [
  'name',
  'description',
  'instructions',
  'scope',
  'runtime',
  'skills',
  'toolRequirements',
  'memory',
  'approvalMode',
  'triggerNotes',
];

export function computeChangedFieldList(
  before: BotDraftSavedValues,
  after: BotDraftInput,
): readonly BotDraftFieldName[] {
  return COMPARABLE_FIELDS.filter(
    (field) => JSON.stringify(before[field]) !== JSON.stringify(after[field]),
  );
}

export function formatProposerSubline(
  proposer: BotDraftView['proposer'] | undefined,
): string {
  if (!proposer) return 'Proposed in this chat';
  const title = proposer.sessionTitle?.trim() || null;
  const base = title ? `Proposed in ${reveal(title)}` : 'Proposed in this chat';
  return proposer.sessionKind === 'child' ? `${base} · child session` : base;
}

export function suggestAlternateBotName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return 'Bot 2';
  const match = /^(.*?)(?:\s+(\d+))$/.exec(trimmed);
  const base = match ? match[1] : trimmed;
  const nextNumber = match ? Number(match[2]) + 1 : 2;
  const suffix = ` ${nextNumber}`;
  const maxBase = Math.max(1, 60 - suffix.length);
  return `${base.slice(0, maxBase).trimEnd()}${suffix}`;
}

export function formatRelativeExpiry(
  expiresAt: number,
  now = Date.now(),
): string {
  const diffMs = Math.max(0, expiresAt - now);
  const hours = Math.round(diffMs / (60 * 60 * 1000));
  if (hours < 1) return 'Expires soon';
  if (hours < 48) return `Expires in ${hours} hours`;
  const days = Math.round(hours / 24);
  return `Expires in ${days} days`;
}

export function extractUnresolvedSkillDiagnostics(
  diagnostics: readonly BotDiagnostic[],
): ReadonlyMap<string, { notInRegistry: boolean; message: string }> {
  const map = new Map<string, { notInRegistry: boolean; message: string }>();
  for (const diag of diagnostics) {
    if (
      diag.field === 'skills' ||
      diag.code === 'SKILL_UNRESOLVED' ||
      diag.code === 'SKILL_NOT_FOUND'
    ) {
      const notInRegistry =
        diag.code === 'SKILL_NOT_FOUND' || /not found/i.test(diag.message);
      const id =
        diag.skillId ??
        /^Skill (.+) is not installed\.$/.exec(diag.message)?.[1] ??
        /`([^`]+)`/.exec(diag.message)?.[1] ??
        /^([a-zA-Z0-9._:-]+)\s+is\s+not/i.exec(diag.message)?.[1];
      if (id) {
        map.set(id, { notInRegistry, message: diag.message });
      }
    }
  }
  return map;
}

export function extractUnavailableModelDiagnostic(
  diagnostics: readonly BotDiagnostic[],
): BotDiagnostic | null {
  return (
    diagnostics.find(
      (diag) =>
        diag.code === 'RUNTIME_UNRESOLVED' ||
        diag.code === 'UNAVAILABLE_MODEL' ||
        diag.code === 'MODEL_UNAVAILABLE' ||
        diag.code === 'RUNTIME_UNAVAILABLE',
    ) ?? null
  );
}

export type NameCheckState = 'ok' | 'checking' | 'empty' | 'conflict' | 'error';

export interface CardBlocker {
  readonly kind:
    | 'name'
    | 'skill'
    | 'model'
    | 'memory'
    | 'approval'
    | 'scope'
    | 'tools'
    | 'edit'
    | 'instructions'
    | 'details'
    | 'revision'
    | 'catalog';
  readonly message: string;
}

/** The renderer gave up waiting; the host may still finish the request. */
export function isRpcTimeout(error: string | undefined): boolean {
  return error?.startsWith('RPC timeout') ?? false;
}

/**
 * Host errors that make every accept fail. A tool error counts only while the
 * reviewed definition still names that tool, so an edit can clear it.
 */
export function computeDiagnosticBlockers(
  diagnostics: readonly BotDiagnostic[],
  tools: BotDraftInput['toolRequirements'],
  revisionConflict: boolean,
): readonly CardBlocker[] {
  const errors = diagnostics.filter((diag) => diag.severity === 'error');
  const list: CardBlocker[] = [];
  if (
    revisionConflict ||
    errors.some((diag) => diag.code === 'REVISION_CONFLICT')
  ) {
    list.push({
      kind: 'revision',
      message:
        'Bot changed after this draft was made. Reject the draft and ask the agent to propose again.',
    });
  }
  if (errors.some((diag) => diag.code === 'CATALOG_UNAVAILABLE')) {
    list.push({
      kind: 'catalog',
      message:
        'Ptah could not check the skills, tools and model. Select Check again.',
    });
  }
  for (const diag of errors) {
    if (diag.code !== 'TOOL_UNRESOLVED') continue;
    const toolId = unavailableToolId(diag);
    if (!toolId) {
      list.push({ kind: 'tools', message: reveal(diag.message) });
    } else if (tools.allow.includes(toolId)) {
      list.push({
        kind: 'tools',
        message: `Tool ${reveal(toolId)} is unavailable. Select Edit and remove it to continue.`,
      });
    }
  }
  return list;
}

function unavailableToolId(diag: BotDiagnostic): string | undefined {
  return /^Tool (.+) is unavailable\.?$/s.exec(diag.message)?.[1];
}

/** The denied tools that the host could not find; a deny never blocks the draft. */
export function uncheckedDeniedTools(
  diagnostics: readonly BotDiagnostic[],
  tools: BotDraftInput['toolRequirements'],
): readonly string[] {
  const unknown = new Set(
    diagnostics
      .filter((diag) => diag.code === 'TOOL_UNRESOLVED')
      .map(unavailableToolId),
  );
  return [...new Set(tools.deny)].filter((tool) => unknown.has(tool));
}

export const EMPTY_DRAFT_INPUT: BotDraftInput = {
  name: '',
  description: '',
  whyBot: '',
  instructions: '',
  scope: 'workspace',
  runtime: { kind: 'default' },
  skills: [],
  toolRequirements: { allow: [], deny: [] },
  memory: 'private',
  approvalMode: 'ask',
  triggerNotes: [],
};

export function buildSafeInitialDefinition(draft: {
  operation: 'create' | 'update';
  workspaceLabel: string | null;
  proposed: BotDraftInput;
  target?: { current: BotDraftSavedValues };
  suggested: {
    memory?: BotDraftMemory;
    approvalMode?: BotDraftApprovalMode;
    scope?: BotDraftScopeKind;
  };
}): BotDraftInput {
  const proposed = draft.proposed;
  if (draft.operation === 'update' && draft.target) {
    const saved = draft.target.current;
    return {
      ...proposed,
      skills: [...proposed.skills],
      toolRequirements: {
        allow: [...proposed.toolRequirements.allow],
        deny: [...proposed.toolRequirements.deny],
      },
      triggerNotes: [...proposed.triggerNotes],
      memory:
        draft.suggested.memory === 'workspace' && saved.memory !== 'workspace'
          ? saved.memory
          : proposed.memory,
      approvalMode:
        draft.suggested.approvalMode === 'auto' && saved.approvalMode !== 'auto'
          ? saved.approvalMode
          : proposed.approvalMode,
      scope: saved.scope,
    };
  }
  return {
    ...proposed,
    skills: [...proposed.skills],
    toolRequirements: {
      allow: [...proposed.toolRequirements.allow],
      deny: [...proposed.toolRequirements.deny],
    },
    triggerNotes: [...proposed.triggerNotes],
    memory: 'private',
    approvalMode: 'ask',
    scope: draft.workspaceLabel !== null ? 'workspace' : proposed.scope,
  };
}

export function computeCardBlockers(input: {
  editing: boolean;
  userScopeWithWorkspaceMemory: boolean;
  nameCheckState: NameCheckState;
  name: string;
  locationText: string;
  missingSkillIds: readonly string[];
  unresolvedSkills: ReadonlyMap<
    string,
    { notInRegistry: boolean; message: string }
  >;
  showModelBlocker: boolean;
  needsMemoryConfirmation: boolean;
  confirmWorkspaceMemory: boolean;
  needsAutoApprovalConfirmation: boolean;
  confirmAutoApproval: boolean;
  needsUserScopeConfirmation: boolean;
  confirmUserScope: boolean;
  toolWidened: boolean;
  confirmToolWidening: boolean;
  instructionsShownOnce: boolean;
  detailsShownOnce: boolean;
  operation: 'create' | 'update';
  diagnosticBlockers: readonly CardBlocker[];
}): readonly CardBlocker[] {
  const list: CardBlocker[] = [...input.diagnosticBlockers];
  if (input.editing) {
    list.push({
      kind: 'edit',
      message: 'Edits: select Save draft edits or Cancel first.',
    });
  }
  if (input.nameCheckState === 'empty') {
    list.push({
      kind: 'name',
      message: 'Name missing. Enter a name of 1-60 characters.',
    });
  } else if (input.nameCheckState === 'checking') {
    list.push({
      kind: 'name',
      message: 'Checking the name… Approval waits for the check.',
    });
  } else if (input.nameCheckState === 'conflict') {
    list.push({
      kind: 'name',
      message: `Name in use. A bot named ${input.name} exists in ${input.locationText}.`,
    });
  } else if (input.nameCheckState === 'error') {
    list.push({
      kind: 'name',
      message: 'Could not check the name. Edit the name or retry.',
    });
  }

  for (const skillId of input.missingSkillIds) {
    const diag = input.unresolvedSkills.get(skillId);
    list.push({
      kind: 'skill',
      message: diag?.notInRegistry
        ? `Skill ${reveal(skillId)} not found. Remove it to continue.`
        : `Skill ${reveal(skillId)} is not installed. Install it or remove it to continue.`,
    });
  }

  if (input.showModelBlocker) {
    list.push({
      kind: 'model',
      message: 'Model unavailable. Switch to Default model to continue.',
    });
  }

  if (input.userScopeWithWorkspaceMemory) {
    list.push({
      kind: 'memory',
      message:
        'Memory: a user-wide bot needs Private to this bot, or select This workspace.',
    });
  }

  if (input.needsMemoryConfirmation && !input.confirmWorkspaceMemory) {
    list.push({
      kind: 'memory',
      message:
        'Memory: confirm Workspace memory, or select Private to this bot.',
    });
  }

  if (input.needsAutoApprovalConfirmation && !input.confirmAutoApproval) {
    list.push({
      kind: 'approval',
      message:
        'Approvals: confirm Allow automatically, or select Ask before each change.',
    });
  }

  if (input.needsUserScopeConfirmation && !input.confirmUserScope) {
    list.push({
      kind: 'scope',
      message: 'Where: confirm Your user-wide bots, or select This workspace.',
    });
  }

  if (input.toolWidened && !input.confirmToolWidening) {
    list.push({
      kind: 'tools',
      message:
        'Tools: confirm the wider tool access, or remove the added tools.',
    });
  }

  if (!input.instructionsShownOnce) {
    list.push({
      kind: 'instructions',
      message:
        input.operation === 'update'
          ? 'Instructions: click Show full text to read the full instructions before you save.'
          : 'Instructions: click Show full text to read the full instructions before you create.',
    });
  }

  if (!input.detailsShownOnce) {
    list.push({
      kind: 'details',
      message:
        input.operation === 'update'
          ? 'Details: click Details to check the model, skills and later notes before you save.'
          : 'Details: click Details to check the model, skills and later notes before you create.',
    });
  }

  return list;
}

export function hasDuplicateNameDiagnostic(
  diagnostics: readonly BotDiagnostic[],
): boolean {
  return diagnostics.some(
    (diag) => diag.code === 'DUPLICATE_NAME' || diag.field === 'name',
  );
}

export function cloneDraftInput(def: BotDraftInput): BotDraftInput {
  return {
    ...def,
    skills: [...def.skills],
    toolRequirements: {
      allow: [...def.toolRequirements.allow],
      deny: [...def.toolRequirements.deny],
    },
    triggerNotes: [...def.triggerNotes],
  };
}

export function extractDraftNameFallback(
  toolInput: Record<string, unknown> | undefined,
): string {
  const nested = toolInput?.['draft'];
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    const candidate = (nested as Record<string, unknown>)['name'];
    if (typeof candidate === 'string' && candidate.trim()) return candidate;
  }
  return 'Bot draft';
}

export function collectFlaggedLines(
  hints: readonly BotDraftHint[],
): ReadonlySet<number> {
  const set = new Set<number>();
  for (const hint of hints) {
    if (hint.field === 'instructions' && hint.line !== undefined) {
      set.add(hint.line);
    }
  }
  return set;
}

export function filterUnresolvedSkills(
  diagnostics: readonly BotDiagnostic[],
  installed: ReadonlySet<string>,
): ReadonlyMap<string, { notInRegistry: boolean; message: string }> {
  const base = extractUnresolvedSkillDiagnostics(diagnostics);
  if (installed.size === 0) return base;
  const filtered = new Map(base);
  for (const id of installed) {
    filtered.delete(id);
  }
  return filtered;
}

export function buildDraftOutcomeLine(input: {
  name: string;
  locationText: string;
  operation: 'create' | 'update';
  savedEnabled: boolean;
}): string {
  const name = input.name || 'this bot';
  if (input.operation === 'update') {
    const onState = input.savedEnabled ? 'It stays on.' : 'It stays off.';
    return `Save changes updates ${name} in ${input.locationText}. ${onState}`;
  }
  return `Create bot saves ${name} in ${input.locationText} and leaves it off. Create and turn on also turns it on. Nothing starts until you talk to it.`;
}

/**
 * Applies the edit form. Values the user did not touch keep their exact stored
 * characters: a plain `trim()` would drop hidden ones without a trace.
 */
export function buildEditedDefinition(
  previous: BotDraftInput,
  buf: BotDraftInput,
  allowText: string,
  denyText: string,
): BotDraftInput {
  const toolIds = (raw: string, stored: readonly string[]) =>
    raw
      .split('\n')
      .filter((id) => stored.includes(id) || id.trim() !== '')
      .map((id) => (stored.includes(id) ? id : id.trim()));
  return {
    ...previous,
    description: buf.description,
    instructions: buf.instructions,
    whyBot: buf.whyBot,
    name: buf.name === previous.name ? buf.name : buf.name.trim(),
    toolRequirements: {
      allow: toolIds(allowText, previous.toolRequirements.allow),
      deny: toolIds(denyText, previous.toolRequirements.deny),
    },
  };
}

export function computeSuggestionFlags(d: BotDraftView | null): {
  memory: boolean;
  approval: boolean;
  scope: boolean;
} {
  if (!d) return { memory: false, approval: false, scope: false };
  return {
    memory:
      d.suggested.memory === 'workspace' ||
      (d.operation === 'create' && d.proposed.memory === 'workspace'),
    approval:
      d.suggested.approvalMode === 'auto' ||
      (d.operation === 'create' && d.proposed.approvalMode === 'auto'),
    scope:
      d.suggested.scope === 'user' ||
      (d.operation === 'create' && d.proposed.scope === 'user'),
  };
}

export function computeConfirmationFlags(
  d: BotDraftView | null,
  def: BotDraftInput,
): { memory: boolean; approval: boolean; scope: boolean } {
  const saved = d?.operation === 'update' ? d.target?.current : undefined;
  return {
    memory: def.memory === 'workspace' && saved?.memory !== 'workspace',
    approval: def.approvalMode === 'auto' && saved?.approvalMode !== 'auto',
    scope: def.scope === 'user' && saved?.scope !== 'user',
  };
}

export function buildDraftAcceptParams(input: {
  draft: BotDraftView;
  definition: BotDraftInput;
  enableAfterCreate: boolean;
  confirmations: BotDraftAcceptParams['confirmations'];
}): BotDraftAcceptParams {
  const base = {
    draftId: input.draft.draftId,
    draftRevision: input.draft.draftRevision,
    proposedHash: input.draft.proposedHash,
    instructionsShown: true as const,
    confirmations: input.confirmations,
    definition: input.definition,
  };
  return input.draft.operation === 'update'
    ? { operation: 'update', ...base }
    : {
        operation: 'create',
        ...base,
        enableAfterCreate: input.enableAfterCreate,
      };
}
