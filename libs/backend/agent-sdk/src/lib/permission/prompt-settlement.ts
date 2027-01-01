/**
 * Prompts of admitted remote chat turns, and the hook options of the approval
 * gates (TASK_2026_2589).
 *
 * A prompt of a remote work item never reaches the webview. It becomes a card:
 * registered here first, then emitted to the worker, then settled exactly once
 * by whoever comes first: a client answer, an "Always" rule of a sibling, the
 * deadline, or the end of the call or of the work. The tool call gets the
 * outcome that the settled card shows.
 *
 * Nothing composes this in production yet: without an open work item every
 * prompt keeps its local path.
 */
import { SdkError } from '../errors';
import { claudeVersionIdentity } from '../helpers/claude-certified-launch';
import {
  IdSchema,
  type Admission,
  type Answer,
  type Answers,
  type Card,
  type Emit,
  type Id,
  type Mode,
  type Outcome,
  type Profile,
  type PromptSettlement,
  type Question,
  type Ref,
  type Respondent,
  type Wait,
} from '../remote-admission.types';
import type {
  CanUseTool,
  HookInput,
  HookJSONOutput,
  PermissionResult,
} from '../types/sdk-types/claude-sdk.types';
import { recommendedAnswers } from './ask-user-question.service';
import { generateRequestId } from './permission-description';
import { AUTO_EDIT_TOOLS } from './permission-tool-classifier';
import { ownPlanFile, type WrittenPlanFiles } from './plan-file';

// --- Approval gates -------------------------------------------------------

export type GateFailure = { onFailure: 'block' } | { onFailure?: never };
export type GateSupport = (resolvedCliVersion: string | null) => GateFailure;

/** The Claude Code that runs when no external executable is selected. */
export const BUNDLED_CLAUDE_VERSION = '2.1.329';

/**
 * Claude Code versions proven to block a call when an approval hook throws or
 * returns invalid output. A version that does not support the option refuses to
 * start with it, so there is no inferred minimum: add a version only after a
 * test. A spec fails when the installed SDK bundles a version not listed here.
 */
export const VERIFIED_GATE_VERSIONS: readonly string[] = ['2.1.329', '2.1.355'];

export const gateSupport: GateSupport = (resolvedCliVersion) => {
  const version = claudeVersionIdentity(resolvedCliVersion ?? undefined);
  return version !== null && VERIFIED_GATE_VERSIONS.includes(version)
    ? { onFailure: 'block' }
    : {};
};

/** The time an approval hook holds a call: from its entry to its own denial. */
export interface HookWindow {
  readonly startedAt: number;
  readonly deadline: number;
}
/** `canUseTool` context of a prompt that an approval hook asks for. */
export type ApprovalContext = Parameters<CanUseTool>[2] & {
  readonly hookWindow?: HookWindow;
};

/** Abort reason of a prompt whose approval hook reached its own deadline. */
export const APPROVAL_EXPIRED = Symbol('ptah.approval-expired');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whether a permission callback returned a usable decision. The CLI treats
 * invalid hook output as a failed hook and can run the call.
 */
export function isPermissionResult(value: unknown): value is PermissionResult {
  if (!isRecord(value)) return false;
  if (value['behavior'] === 'deny') return typeof value['message'] === 'string';
  return (
    value['behavior'] === 'allow' &&
    (value['updatedInput'] === undefined || isRecord(value['updatedInput']))
  );
}

// --- Edits ----------------------------------------------------------------

/**
 * Decides an edit of a remote work item under the confirmed mode, ahead of the
 * CLI. Under Ask and Plan it forces the permission callback: a subagent pinned to
 * `acceptEdits` or an explicit allow rule would otherwise edit without it. Under
 * Plan the callback refuses every edit until the user approved a plan, then it
 * prompts as under Ask. Only for a plan file does the hook leave Plan to the
 * CLI, which allows the plan file of its own session itself, without the
 * callback: without that file, no plan can be approved. The plan file must be
 * new or one that `written` holds (this work item wrote it): an existing file
 * can be the plan of another session. The hook records each file that it leaves
 * to the CLI in `written`. Auto-edit and Full Auto leave the call to the CLI.
 */
export async function decideRemoteEdit(
  mode: Mode,
  input: HookInput,
  written?: WrittenPlanFiles,
): Promise<HookJSONOutput> {
  if (
    (mode !== 'ask' && mode !== 'plan') ||
    input.hook_event_name !== 'PreToolUse' ||
    !AUTO_EDIT_TOOLS.includes(input.tool_name)
  )
    return {};
  if (mode === 'plan') {
    const plan = await ownPlanFile(
      input.tool_name,
      input.tool_input,
      input.transcript_path,
      written,
    );
    if (plan !== null) {
      written?.add(plan);
      return {};
    }
  }
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: 'This chat checks each edit before it runs.',
    },
  };
}

// --- Deadlines ------------------------------------------------------------

const LEGACY_PERMISSION_MS = 60_000;
const LEGACY_QUESTION_MS = 300_000;
/** Node fires a longer timer at once. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface DeadlineInput {
  readonly now: number;
  readonly profile: Profile;
  readonly wait: Wait;
  /** Set when an approval hook holds the call. */
  readonly hookWindow?: HookWindow;
  /** Limit of a prompt that a CLI lane raised. */
  readonly laneMs?: number;
  /** Limit of the route, for example of an unattended child session. */
  readonly routeMs?: number;
}
type Deadline = Pick<Card, 'deadline' | 'cause'>;

/** The earliest limit that applies to a permission prompt, or none. */
export function permissionDeadline(input: DeadlineInput): Deadline {
  const { now, hookWindow, laneMs, routeMs } = input;
  let earliest: Deadline = { deadline: null, cause: null };
  const limit = (cause: Card['cause'], deadline: number): void => {
    if (earliest.deadline === null || deadline < earliest.deadline)
      earliest = { deadline, cause };
  };
  if (hookWindow)
    limit(
      'hook',
      Math.min(hookWindow.startedAt + input.wait.hookMs, hookWindow.deadline),
    );
  if (laneMs !== undefined) limit('cli', now + laneMs);
  if (routeMs !== undefined) limit('route', now + routeMs);
  if (input.profile === 1) limit('legacy', now + LEGACY_PERMISSION_MS);
  return earliest;
}

// --- Settlement -----------------------------------------------------------

/** Registers and emits an open card. Resolves with the card as it was settled. */
export type Settle = (ref: Ref, card: Card, emit: Emit) => Promise<Card>;

/** Most prompts that wait at once while the session has no ID yet. */
export const MAX_UNBOUND_PROMPTS = 100;
/** Settled cards kept for an answer that lost the race. */
const MAX_SETTLED = 100;

type OutcomeOrigin = Pick<Outcome, 'by' | 'operationId' | 'source'>;
const WORKER = { mine: false, displayName: 'Worker' };
const ENGINE: OutcomeOrigin = {
  by: WORKER,
  operationId: null,
  source: 'engine',
};
const SYSTEM: OutcomeOrigin = { ...ENGINE, source: 'system' };

interface Pending {
  readonly card: Card;
  readonly emit: Emit;
  readonly done: Promise<Card>;
  readonly release: (card: Card) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export interface PermissionPrompt {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  /** Whether "Always" can store a rule for this tool. */
  readonly always: boolean;
  readonly hookWindow?: HookWindow;
  readonly laneMs?: number;
  readonly routeMs?: number;
}

/** Session-scoped "Always" rules, kept by the permission handler. */
export interface RemoteRules {
  allow(scope: string, tool: string): void;
  allowed(scope: string, tool: string): boolean;
}

interface WorkPromptsHost {
  readonly rules: RemoteRules;
  readonly onError: (error: unknown) => void;
  readonly onChange: () => void;
  readonly onClosed: (work: WorkPrompts) => void;
}

function letsProceed(outcome: Outcome): boolean {
  return (
    outcome.kind === 'question' ||
    (outcome.kind === 'permission' && outcome.value.decision !== 'deny')
  );
}

/** The prompts of one admitted work item. */
export class WorkPrompts implements PromptSettlement {
  /** Reads the live SDK session ID. The permission callback supplies it. */
  resolveSession: (() => string | undefined) | undefined;
  /** The user approved a plan, so Plan no longer refuses each edit. */
  planApproved = false;
  private questionMs: number | null;
  private closed: string | null = null;
  private readonly pending = new Map<Id, Pending>();
  private readonly settled = new Map<Id, Promise<Card>>();
  /** "Always" rules given before the session had an ID. */
  private readonly early = new Set<string>();

  constructor(
    private readonly input: Admission,
    private readonly emit: Emit,
    private readonly host: WorkPromptsHost,
  ) {
    this.questionMs = input.wait.questionMs;
  }

  get tabId(): string {
    return this.input.tabId;
  }

  get sessionId(): string | null {
    return this.resolveSession?.() ?? this.input.sessionId;
  }

  /** A prompt that a CLI lane raised does not block the turn of its parent. */
  get blocksTurn(): boolean {
    for (const { card } of this.pending.values())
      if (card.cause !== 'cli') return true;
    return false;
  }

  allows(tool: string): boolean {
    const scope = this.ruleScope();
    return scope ? this.host.rules.allowed(scope, tool) : this.early.has(tool);
  }

  permission(prompt: PermissionPrompt, signal?: AbortSignal): Promise<Card> {
    const { profile, wait } = this.input;
    return this.ask(
      {
        ...this.newCard(),
        ...permissionDeadline({ ...prompt, now: Date.now(), profile, wait }),
        kind: 'permission',
        tool: prompt.tool,
        argumentsJson: JSON.stringify(prompt.input),
        always: prompt.always,
      },
      signal,
    );
  }

  question(
    questions: readonly Question[],
    signal?: AbortSignal,
  ): Promise<Card> {
    const legacy = this.input.profile === 1;
    const ms = legacy ? LEGACY_QUESTION_MS : this.questionMs;
    return this.ask(
      {
        ...this.newCard(),
        deadline: ms === null ? null : Date.now() + ms,
        cause: ms === null ? null : 'question',
        kind: 'question',
        questions: questions.map((item) => ({
          question: item.question,
          header: item.header,
          multiSelect: item.multiSelect,
          options: item.options.map(({ label, description }) => ({
            label,
            description,
          })),
        })),
        answerable: !legacy,
      },
      signal,
    );
  }

  /** Later questions only. The deadline of an open card never moves. */
  async setQuestionWait(ms: number | null): Promise<void> {
    if (ms !== null && (!Number.isSafeInteger(ms) || ms <= 0))
      throw new SdkError('A question wait must be a positive number or none');
    this.questionMs = ms;
  }

  async answer(requestId: Id, value: Answer, by: Respondent): Promise<Card> {
    const entry = this.pending.get(requestId);
    if (!entry) {
      const done = this.settled.get(requestId);
      if (!done) throw new SdkError('This prompt does not exist');
      return done;
    }
    const { card } = entry;
    if (card.deadline !== null && card.deadline <= Date.now()) {
      this.expire(entry);
      return entry.done;
    }
    const origin: OutcomeOrigin = {
      by: { mine: false, displayName: by.displayName },
      operationId: by.operationId,
      source: 'client',
    };
    // The caller holds the durable claim of this answer and records the card
    // that it gets back, so the tool call can continue at once.
    entry.release(this.claim(entry, clientOutcome(card, value, origin)));
    if (
      card.kind === 'permission' &&
      'decision' in value &&
      value.decision === 'always'
    )
      this.applyRule(card.tool, origin);
    return entry.done;
  }

  async cancel(reason: string): Promise<void> {
    if (this.closed === null) {
      this.closed = reason;
      // Moves early rules to the session when its ID is known by now.
      this.ruleScope();
      this.host.onClosed(this);
    }
    await Promise.all(
      [...this.pending.values()].map((entry) =>
        this.finish(entry, { ...SYSTEM, kind: 'cancelled', reason }),
      ),
    );
  }

  readonly settle: Settle = async (ref, card, emit) => {
    const open: Card = {
      ...card,
      workspaceId: ref.workspaceId,
      workId: ref.workId,
      generation: ref.generation,
      outcome: null,
    };
    if (this.closed !== null)
      return {
        ...open,
        outcome: { ...SYSTEM, kind: 'cancelled', reason: this.closed },
      };
    let release = (_card: Card): void => undefined;
    const done = new Promise<Card>((resolve) => (release = resolve));
    const entry: Pending = { card: open, emit, done, release };
    const full =
      this.sessionId === null && this.pending.size >= MAX_UNBOUND_PROMPTS;
    this.pending.set(open.requestId, entry);
    if (full) {
      void this.finish(entry, {
        ...SYSTEM,
        kind: 'overflow',
        reason: `More than ${MAX_UNBOUND_PROMPTS} prompts wait before the session has an ID`,
      });
      return done;
    }
    this.arm(entry);
    this.host.onChange();
    void this.publish(entry, open).then((published) => {
      // Nobody can answer a card that the worker did not register.
      if (!published)
        void this.finish(entry, {
          ...SYSTEM,
          kind: 'cancelled',
          reason: 'The prompt could not be recorded',
        });
    });
    return done;
  };

  private newCard(): Ref & { requestId: Id; outcome: null } {
    return {
      ...this.input.ref,
      requestId: IdSchema.parse(generateRequestId()),
      outcome: null,
    };
  }

  private async ask(card: Card, signal?: AbortSignal): Promise<Card> {
    const cancelled: Outcome = {
      ...SYSTEM,
      kind: 'cancelled',
      reason: 'The tool call was interrupted',
    };
    if (signal?.aborted) return { ...card, outcome: cancelled };
    const done = this.settle(this.input.ref, card, this.emit);
    const onAbort = (): void => {
      const entry = this.pending.get(card.requestId);
      if (!entry) return;
      if (signal?.reason === APPROVAL_EXPIRED) this.expire(entry);
      else void this.finish(entry, cancelled);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await done;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  private arm(entry: Pending): void {
    const { deadline } = entry.card;
    if (deadline === null) return;
    const left = Math.max(0, deadline - Date.now());
    entry.timer = setTimeout(
      () => (left > MAX_TIMER_MS ? this.arm(entry) : this.expire(entry)),
      Math.min(left, MAX_TIMER_MS),
    );
  }

  private expire(entry: Pending): void {
    const { card } = entry;
    void this.finish(
      entry,
      card.kind === 'question'
        ? {
            ...ENGINE,
            kind: 'question',
            answers: recommendedAnswers(card.questions),
          }
        : {
            ...ENGINE,
            kind: 'expired',
            reason:
              card.cause === 'hook'
                ? 'Nobody answered in time. An approval of a scheduled job or an MCP tool can wait for less than one hour.'
                : 'Nobody answered in time.',
          },
    );
  }

  /** Takes the prompt. Synchronous, so exactly one settlement wins. */
  private claim(entry: Pending, outcome: Outcome): Card {
    clearTimeout(entry.timer);
    const { requestId } = entry.card;
    this.pending.delete(requestId);
    this.settled.set(requestId, entry.done);
    if (this.settled.size > MAX_SETTLED) {
      const oldest = this.settled.keys().next().value;
      if (oldest !== undefined) this.settled.delete(oldest);
    }
    this.host.onChange();
    return { ...entry.card, outcome };
  }

  /** Settles without a client. Never rejects. */
  private async finish(entry: Pending, outcome: Outcome): Promise<void> {
    if (this.pending.get(entry.card.requestId) !== entry) return;
    const card = this.claim(entry, outcome);
    if (!letsProceed(outcome)) {
      // A refusal is safe before its record; the tool call must not wait.
      entry.release(card);
      await this.publish(entry, card);
      return;
    }
    // No client claim covers this outcome, so record it before the tool runs.
    const recorded = await this.publish(entry, card);
    entry.release(
      recorded
        ? card
        : {
            ...card,
            outcome: {
              ...SYSTEM,
              kind: 'unknown',
              reason: 'The decision could not be recorded',
            },
          },
    );
  }

  private async publish(entry: Pending, card: Card): Promise<boolean> {
    try {
      await entry.emit(card);
      return true;
    } catch (error) {
      // degradation-audit: reported - the owner logs it, and the caller
      // refuses the tool call.
      this.host.onError(error);
      return false;
    }
  }

  private applyRule(tool: string, origin: OutcomeOrigin): void {
    const scope = this.ruleScope();
    if (scope) this.host.rules.allow(scope, tool);
    else this.early.add(tool);
    for (const entry of [...this.pending.values()]) {
      const { card } = entry;
      if (card.kind !== 'permission' || card.tool !== tool || !card.always)
        continue;
      if (card.deadline !== null && card.deadline <= Date.now()) continue;
      void this.finish(entry, {
        ...origin,
        source: 'rule',
        kind: 'permission',
        value: { decision: 'allow' },
      });
    }
  }

  /**
   * The engine tab is new for each work item, so a rule belongs to the session.
   * Rules given before the session had an ID move to it here.
   */
  private ruleScope(): string | undefined {
    const { sessionId } = this;
    if (sessionId === null) return undefined;
    const scope = JSON.stringify([this.input.ref.workspaceId, sessionId]);
    for (const tool of this.early) this.host.rules.allow(scope, tool);
    this.early.clear();
    return scope;
  }
}

function clientOutcome(
  card: Card,
  value: Answer,
  origin: OutcomeOrigin,
): Outcome {
  if (card.kind === 'permission') {
    if (!('decision' in value) || (value.decision === 'always' && !card.always))
      throw new SdkError('This answer does not fit the prompt');
    return { ...origin, kind: 'permission', value };
  }
  if (!('answers' in value) || !card.answerable || !isComplete(card, value))
    throw new SdkError('This answer does not fit the prompt');
  return { ...origin, kind: 'question', answers: { ...value.answers } };
}

function isComplete(
  card: { readonly questions: readonly Question[] },
  value: { readonly answers: Answers },
): boolean {
  return card.questions.every((item) =>
    Object.hasOwn(value.answers, item.question),
  );
}

// --- Open work ------------------------------------------------------------

/** The open remote work items of this process, by engine tab. */
export class RemotePrompts {
  private readonly works = new Map<string, WorkPrompts>();

  constructor(private readonly host: Omit<WorkPromptsHost, 'onClosed'>) {}

  open(input: Admission, emit: Emit): PromptSettlement {
    if (this.works.has(input.tabId))
      throw new SdkError('This engine tab already has open prompts');
    const work = new WorkPrompts(input, emit, {
      ...this.host,
      onClosed: (closed) => {
        if (this.works.get(closed.tabId) === closed)
          this.works.delete(closed.tabId);
      },
    });
    this.works.set(input.tabId, work);
    return work;
  }

  /** By engine tab, else by session ID when exactly one work item has it. */
  find(...ids: readonly (string | undefined)[]): WorkPrompts | undefined {
    for (const id of ids) {
      const work = id === undefined ? undefined : this.works.get(id);
      if (work) return work;
    }
    const matches = [...this.works.values()].filter(
      ({ sessionId }) => sessionId !== null && ids.includes(sessionId),
    );
    return matches.length === 1 ? matches[0] : undefined;
  }

  isWaiting(sessionOrTabId: string): boolean {
    for (const work of this.works.values())
      if (
        work.blocksTurn &&
        (work.tabId === sessionOrTabId || work.sessionId === sessionOrTabId)
      )
        return true;
    return false;
  }

  /** Ends the work items of one session or tab, or all of them. */
  close(reason: string, sessionOrTabId?: string): void {
    for (const work of [...this.works.values()])
      if (
        sessionOrTabId === undefined ||
        work.tabId === sessionOrTabId ||
        work.sessionId === sessionOrTabId
      )
        void work.cancel(reason);
  }
}
