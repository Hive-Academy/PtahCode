import { createHash, randomUUID } from 'node:crypto';
import { open as openFile, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import {
  CardSchema,
  CommandSchema,
  FailureSchema,
  IdSchema,
  LiveSchema,
  LockSchema,
  OutcomeSchema,
  ReceiptSchema,
  RefSchema,
  ScopeSchema,
  WaitSchema,
  WorkSchema,
  type Card,
  type Command,
  type Failure,
  type Id,
  type Live,
  type Lock,
  type Outcome,
  type Receipt,
  type Ref,
  type Scope,
  type Wait,
  type Work,
} from '@ptah-extension/worker-protocol';
import {
  ensureWorkerDirectory,
  workJournalPath,
  type WorkerPaths,
} from './paths';
import { redactText } from './redact';

export type Fence = (
  key: Command & { workspaceId: Id | null },
) => Promise<Receipt>;

export interface Journal {
  lookupOrFence: Fence;
  claim: (
    key: Command,
    fingerprint: string,
    scope: Scope | null,
  ) => Promise<Receipt>;
}

export type OwnershipForm = 'systemd' | 'windows-job' | 'tree';

export type ProcessRecord = Readonly<{
  pid: number;
  startedAt: number;
}>;

/**
 * Durable process ownership record for one admitted work generation.
 * Structurally matches the engine recovery owner input used at worker boot.
 */
export type OwnerRecord = Readonly<{
  ref: Ref;
  containerName: string;
  form: OwnershipForm | null;
  records: readonly ProcessRecord[];
}>;

export type WorkExecutionStage =
  'reserved' | 'intent' | 'submitted' | 'terminal';

export type WorkRecoveryStatus =
  'live' | 'not-run' | 'unknown' | 'unknown-submitted' | 'terminal';

export type AnswerDeliveryStatus = 'open' | 'claimed' | 'unknown' | 'settled';

export interface JournalCardEntry {
  readonly card: Card;
  readonly answerDelivery: AnswerDeliveryStatus;
  readonly claimCommand: Command | null;
  readonly claimDisplayName: string | null;
  readonly claimActorKey: string | null;
  readonly settledActorKey: string | null;
}

export interface JournalWorkEntry {
  readonly work: Work;
  readonly initiatingCommand: Command;
  readonly initiatorActorKey: string | null;
  readonly stage: WorkExecutionStage;
  readonly recoveryStatus: WorkRecoveryStatus;
  readonly submitted: boolean;
  readonly owner: OwnerRecord;
  readonly activeCycles: readonly number[];
  readonly closedCycles: readonly number[];
  readonly cards: ReadonlyMap<Id, JournalCardEntry>;
}

export type PendingPublication =
  | Readonly<{
      changeId: string;
      kind: 'card.registered';
      ref: Ref;
      card: Card;
    }>
  | Readonly<{
      changeId: string;
      kind: 'card.settled';
      ref: Ref;
      card: Card;
      outcome: Outcome;
    }>
  | Readonly<{
      changeId: string;
      kind: 'work.changed';
      ref: Ref;
      work: Work;
    }>
  | Readonly<{
      changeId: string;
      kind: 'live.confirmed';
      ref: Ref;
      sessionId: Id | null;
      live: Live;
    }>;

export interface WorkJournalRecovery {
  readonly replayedRecords: number;
  readonly truncatedTornTail: boolean;
  readonly notRunRefs: readonly Ref[];
  readonly unresolvedOwners: readonly OwnerRecord[];
  readonly unknownAnswerRequests: readonly Readonly<{
    ref: Ref;
    requestId: Id;
    operationId: Id;
  }>[];
  readonly pendingPublications: readonly PendingPublication[];
}

export class JournalStorageError extends Error {
  readonly code = 'STORAGE' as const;
  constructor(message = 'Failed to sync work journal', cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'JournalStorageError';
  }
}

export class JournalCorruptError extends Error {
  readonly code = 'STORAGE' as const;
  constructor(message = 'Work journal is corrupted', cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'JournalCorruptError';
  }
}

const OwnershipFormSchema = z.enum(['systemd', 'windows-job', 'tree']);
const ProcessRecordSchema = z.strictObject({
  pid: z.number().int().positive(),
  startedAt: z.number().finite().nonnegative(),
});
const SafeCounterSchema = z.number().int().nonnegative();
const TimestampSchema = z.number().finite();

const HeaderSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('header'),
  workerId: z.string().min(1).max(256),
  createdAt: TimestampSchema,
});

const FenceRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('fence'),
  controllerId: IdSchema,
  operationId: IdSchema,
  workspaceId: IdSchema.nullable(),
  ts: TimestampSchema,
});

const ClaimRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('claim'),
  controllerId: IdSchema,
  operationId: IdSchema,
  fingerprint: z.string().min(1).max(256),
  scope: ScopeSchema.nullable(),
  receipt: ReceiptSchema,
  ts: TimestampSchema,
});

const ReservationRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('reservation'),
  controllerId: IdSchema,
  operationId: IdSchema,
  fingerprint: z.string().min(1).max(256),
  scope: ScopeSchema,
  ref: RefSchema,
  sessionId: IdSchema.nullable(),
  turnId: IdSchema,
  origin: WorkSchema.shape.origin,
  title: z.string().max(256),
  wait: WaitSchema,
  lock: LockSchema,
  live: LiveSchema.nullable(),
  actorKey: z.string().max(256).nullable(),
  displayName: z.string().max(128).nullable(),
  containerName: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const IntentRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('intent'),
  ref: RefSchema,
  containerName: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const OwnershipRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('ownership'),
  ref: RefSchema,
  form: OwnershipFormSchema,
  ts: TimestampSchema,
});

const ProcessesRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('processes'),
  ref: RefSchema,
  records: z.array(ProcessRecordSchema).readonly(),
  ts: TimestampSchema,
});

const SubmittedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('submitted'),
  ref: RefSchema,
  sessionId: IdSchema.nullable(),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const SessionBoundRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('session-bound'),
  ref: RefSchema,
  sessionId: IdSchema,
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const LiveConfirmedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('live-confirmed'),
  ref: RefSchema,
  live: LiveSchema,
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const CardRegisteredRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('card-registered'),
  card: CardSchema,
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const AnswerClaimRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('answer-claim'),
  controllerId: IdSchema,
  operationId: IdSchema,
  fingerprint: z.string().min(1).max(256),
  ref: RefSchema,
  requestId: IdSchema,
  answerKind: z.enum(['permission', 'question']),
  actorKey: z.string().max(256).nullable(),
  displayName: z.string().max(128),
  ts: TimestampSchema,
});

const AnswerSettlementRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('answer-settlement'),
  ref: RefSchema,
  requestId: IdSchema,
  outcome: OutcomeSchema,
  card: CardSchema,
  winningCommand: CommandSchema.nullable(),
  actorKey: z.string().max(256).nullable(),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const TurnEndedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('turn-ended'),
  ref: RefSchema,
  cycle: SafeCounterSchema,
  outstanding: SafeCounterSchema,
  state: z.enum(['background', 'sleeping']),
  reason: z.string().max(512),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const WakeRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('wake'),
  ref: RefSchema,
  cycle: SafeCounterSchema,
  ts: TimestampSchema,
});

const WorkEndedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('work-ended'),
  ref: RefSchema,
  state: z.enum(['ended', 'failed', 'interrupted']),
  reason: z.string().max(512),
  cancelledRequestIds: z.array(IdSchema).readonly(),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const ForceInterruptRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('force-interrupt'),
  controllerId: IdSchema,
  operationId: IdSchema,
  fingerprint: z.string().min(1).max(256),
  ref: RefSchema,
  reason: z.string().max(512),
  cancelledRequestIds: z.array(IdSchema).readonly(),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const AppliedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('applied'),
  controllerId: IdSchema,
  operationId: IdSchema,
  receipt: ReceiptSchema,
  ts: TimestampSchema,
});

const RefusedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('refused'),
  controllerId: IdSchema,
  operationId: IdSchema,
  fingerprint: z.string().min(1).max(256),
  scope: ScopeSchema.nullable(),
  error: FailureSchema,
  ts: TimestampSchema,
});

const PublishedRecordSchema = z.strictObject({
  v: z.literal(1),
  kind: z.literal('published'),
  changeId: z.string().min(1).max(256),
  ts: TimestampSchema,
});

const JournalRecordSchema = z.discriminatedUnion('kind', [
  FenceRecordSchema,
  ClaimRecordSchema,
  ReservationRecordSchema,
  IntentRecordSchema,
  OwnershipRecordSchema,
  ProcessesRecordSchema,
  SubmittedRecordSchema,
  SessionBoundRecordSchema,
  LiveConfirmedRecordSchema,
  CardRegisteredRecordSchema,
  AnswerClaimRecordSchema,
  AnswerSettlementRecordSchema,
  TurnEndedRecordSchema,
  WakeRecordSchema,
  WorkEndedRecordSchema,
  ForceInterruptRecordSchema,
  AppliedRecordSchema,
  RefusedRecordSchema,
  PublishedRecordSchema,
]);

export type JournalRecord = z.infer<typeof JournalRecordSchema>;

export interface WorkJournalOptions {
  /** Stable worker identity stored in the journal header and verified on reopen. */
  workerId: string;
  /** Clock seam for deterministic timestamps. */
  now?: () => number;
  /** ID generator seam for deterministic work/turn IDs in tests. */
  createId?: () => Id;
  /** Test seam replacing `handle.sync()` on every appended record. */
  syncFile?: (
    handle: FileHandle,
    record: JournalRecord | z.infer<typeof HeaderSchema>,
  ) => Promise<void>;
  /** Test seam replacing parent directory sync when creating a new journal. */
  syncDirectory?: (dirPath: string) => Promise<void>;
}

export interface ReserveJournalInput {
  readonly command: Command;
  readonly fingerprint: string;
  readonly scope: Scope;
  readonly ref?: Ref;
  readonly sessionId?: Id | null;
  readonly turnId?: Id;
  readonly origin?: Work['origin'];
  readonly title?: string;
  readonly wait?: Wait;
  readonly lock?: Lock;
  readonly live?: Live | null;
  readonly actorKey?: string | null;
  readonly displayName?: string | null;
}

export type AcceptedReceipt = Extract<Receipt, { sessionId: Id | null }> & {
  readonly state: 'accepted';
};

export type ReserveJournalResult =
  | Readonly<{
      status: 'reserved';
      receipt: AcceptedReceipt;
      entry: JournalWorkEntry;
    }>
  | Readonly<{
      status: 'existing';
      receipt: Receipt;
    }>;

export interface ClaimAnswerJournalInput {
  readonly command: Command;
  readonly fingerprint: string;
  readonly ref: Ref;
  readonly requestId: Id;
  readonly answerKind: 'permission' | 'question';
  readonly actorKey?: string | null;
  readonly displayName: string;
}

export type ClaimAnswerJournalResult =
  | Readonly<{ status: 'claimed'; ref: Ref; requestId: Id }>
  | Readonly<{ status: 'existing'; receipt: Receipt }>
  | Readonly<{
      status: 'refused';
      receipt: Extract<Receipt, { state: 'refused' }>;
    }>;

export interface SettleAnswerJournalInput {
  readonly ref: Ref;
  readonly requestId: Id;
  readonly outcome: Outcome;
  readonly winningCommand?: Command | null;
  readonly actorKey?: string | null;
  readonly changeId?: string;
}

export interface SettleAnswerJournalResult {
  readonly settled: boolean;
  readonly card: Card;
  readonly receipt: Receipt | null;
  readonly changeId: string | null;
}

export type ForceInterruptJournalResult =
  | Readonly<{
      status: 'interrupted';
      receipt: Extract<Receipt, { state: 'applied' }>;
      work: Work;
      changeId: string;
      releasedSlot: boolean;
    }>
  | Readonly<{
      status: 'existing';
      receipt: Receipt;
      work: Work | null;
      releasedSlot: false;
    }>
  | Readonly<{
      status: 'refused';
      receipt: Extract<Receipt, { state: 'refused' }>;
      releasedSlot: false;
    }>;

/**
 * Unlocked transaction surface passed into {@link WorkJournal.withLock} so
 * higher-level coordinators can combine capacity checks with journal syncs
 * under the same mutex without re-entrant deadlocks.
 */
export interface WorkJournalTx {
  lookupOrFence(key: Command & { workspaceId: Id | null }): Promise<Receipt>;
  claim(
    key: Command,
    fingerprint: string,
    scope: Scope | null,
  ): Promise<Receipt>;
  reserve(input: ReserveJournalInput): Promise<ReserveJournalResult>;
  recordRefused(
    command: Command,
    fingerprint: string,
    scope: Scope | null,
    error: Failure,
  ): Promise<Extract<Receipt, { state: 'refused' }>>;
  recordApplied(command: Command, result: Receipt): Promise<Receipt>;
  recordIntent(ref: Ref): Promise<OwnerRecord>;
  recordOwnership(ref: Ref, form: OwnershipForm): Promise<OwnerRecord>;
  recordProcesses(
    ref: Ref,
    records: readonly ProcessRecord[],
  ): Promise<OwnerRecord>;
  recordSubmitted(
    ref: Ref,
    sessionId?: Id | null,
    changeId?: string,
  ): Promise<{ receipt: Receipt; work: Work; changeId: string }>;
  recordSessionBound(
    ref: Ref,
    sessionId: Id,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }>;
  recordLiveConfirmed(
    ref: Ref,
    live: Live,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }>;
  recordCardRegistered(
    card: Card,
    changeId?: string,
  ): Promise<{ card: Card; work: Work; changeId: string }>;
  claimAnswer(
    input: ClaimAnswerJournalInput,
  ): Promise<ClaimAnswerJournalResult>;
  recordAnswerSettlement(
    input: SettleAnswerJournalInput,
  ): Promise<SettleAnswerJournalResult>;
  recordTurnEnded(
    ref: Ref,
    cycle: number,
    outstanding: number,
    state: 'background' | 'sleeping',
    reason: string,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }>;
  recordWake(ref: Ref, cycle: number): Promise<Work>;
  recordWorkEnded(
    ref: Ref,
    state: 'ended' | 'failed' | 'interrupted',
    reason: string,
    changeId?: string,
    options?: { submitInFlight?: boolean },
  ): Promise<{
    work: Work;
    changeId: string;
    cancelledRequestIds: readonly Id[];
  }>;
  recordForceInterrupt(
    command: Command,
    fingerprint: string,
    ref: Ref,
    reason: string,
    changeId?: string,
    options?: { submitInFlight?: boolean },
  ): Promise<ForceInterruptJournalResult>;
  recordPublished(changeId: string): Promise<void>;
  inspectCommand(key: Command):
    | { kind: 'missing' }
    | { kind: 'fenced'; receipt: Receipt }
    | {
        kind: 'claimed';
        fingerprint: string;
        scope: Scope | null;
        receipt: Receipt;
      };
  allocateRef(workspaceId: Id, workId?: Id): Ref;
  getWorkEntry(ref: Ref): JournalWorkEntry | undefined;
  listWorkEntries(): readonly JournalWorkEntry[];
  getOwnerRecord(ref: Ref): OwnerRecord | undefined;
  listUnresolvedOwners(): readonly OwnerRecord[];
  getPendingPublications(): readonly PendingPublication[];
}

interface MutableCommandRecord {
  readonly controllerId: Id;
  readonly operationId: Id;
  readonly fenced: boolean;
  readonly fingerprint: string | null;
  readonly scope: Scope | null;
  receipt: Receipt;
  workRef: Ref | null;
  answerRequestId: Id | null;
}

interface MutableCardEntry {
  card: Card;
  answerDelivery: AnswerDeliveryStatus;
  claimCommand: Command | null;
  claimDisplayName: string | null;
  claimActorKey: string | null;
  settledActorKey: string | null;
}

interface MutableWorkEntry {
  work: Work;
  readonly initiatingCommand: Command;
  readonly initiatorActorKey: string | null;
  stage: WorkExecutionStage;
  recoveryStatus: WorkRecoveryStatus;
  submitted: boolean;
  containerName: string;
  ownershipForm: OwnershipForm | null;
  processes: ProcessRecord[];
  readonly activeCycles: Set<number>;
  readonly closedCycles: Set<number>;
  readonly cards: Map<Id, MutableCardEntry>;
}

const DEFAULT_WAIT: Wait = { questionMs: 300_000, hookMs: 3_570_000 };
const DEFAULT_LOCK: Lock = { state: 'free' };

export function refKey(ref: Ref): string {
  return `${ref.workspaceId}\0${ref.workId}\0${ref.generation}`;
}

export function commandKey(command: Command): string {
  return `${command.controllerId}\0${command.operationId}`;
}

/**
 * Deterministic, systemd-safe container unit name derived solely from `Ref`.
 * Persisted in the intent record before `EnginePort.prepare` so boot recovery
 * can locate an orphan even if the worker crashed before recording a PID.
 */
export function deriveContainerName(ref: Ref): string {
  const digest = createHash('sha256')
    .update(`${ref.workspaceId}\0${ref.workId}\0${ref.generation}`)
    .digest('hex')
    .slice(0, 24);
  const safeWork = ref.workId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
  const prefix = safeWork.length > 0 ? `ptah-work-${safeWork}` : 'ptah-work';
  return `${prefix}-g${ref.generation}-${digest}.scope`;
}

/**
 * Computes a deterministic SHA-256 command fingerprint over method, target,
 * and normalized input without storing raw prompt text in the journal.
 */
export function computeCommandFingerprint(
  method: string,
  target: unknown,
  input?: unknown,
): string {
  const canonical = canonicalJson({ method, target, input: input ?? null });
  return `sha256:${createHash('sha256').update(canonical).digest('hex')}`;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
    .join(',')}}`;
}

function sanitizeText(value: string, maxLength: number): string {
  return redactText(value).slice(0, maxLength);
}

function stopOwnershipFor(form: OwnershipForm | null): Work['stopOwnership'] {
  if (form === 'systemd' || form === 'windows-job') return 'container';
  if (form === 'tree') return 'recorded-tree';
  return 'unconfirmed';
}

function makeDefaultId(): Id {
  return IdSchema.parse(randomUUID());
}

function makeChangeId(): string {
  return `chg_${randomUUID()}`;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

async function writeLine(
  handle: FileHandle,
  line: string,
  position: number,
): Promise<number> {
  const bytes = Buffer.from(line);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesWritten } = await handle.write(
      bytes,
      offset,
      bytes.length - offset,
      position + offset,
    );
    if (!bytesWritten) throw new Error('Journal write made no progress');
    offset += bytesWritten;
  }
  return offset;
}

async function defaultSyncDirectory(dirPath: string): Promise<void> {
  let dirHandle: FileHandle | undefined;
  try {
    dirHandle = await openFile(dirPath, 'r');
    await dirHandle.sync();
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined;
    if (
      code === 'EINVAL' ||
      code === 'EISDIR' ||
      code === 'EBADF' ||
      code === 'EPERM'
    ) {
      return;
    }
    throw error;
  } finally {
    await dirHandle?.close();
  }
}

function fencedReceipt(
  operationId: Id,
): Extract<Receipt, { state: 'refused' }> {
  return {
    operationId,
    state: 'refused',
    error: {
      code: 'NOT_FOUND',
      reason: 'Operation was not admitted',
    },
  };
}

function idConflictReceipt(
  operationId: Id,
): Extract<Receipt, { state: 'refused' }> {
  return {
    operationId,
    state: 'refused',
    error: {
      code: 'ID_CONFLICT',
      reason: 'Operation ID was already used with different input',
    },
  };
}

function notRunReceipt(
  operationId: Id,
): Extract<Receipt, { state: 'refused' }> {
  return {
    operationId,
    state: 'refused',
    error: {
      code: 'CLOSING',
      reason: 'Worker restarted before engine launch',
    },
  };
}

function cloneProcessRecords(
  records: readonly ProcessRecord[],
): readonly ProcessRecord[] {
  return records.map((item) => ({
    pid: item.pid,
    startedAt: item.startedAt,
  }));
}

function mergeProcessRecords(
  existing: readonly ProcessRecord[],
  incoming: readonly ProcessRecord[],
): ProcessRecord[] {
  const seen = new Set<string>();
  const merged: ProcessRecord[] = [];
  for (const item of [...existing, ...incoming]) {
    const key = `${item.pid}:${item.startedAt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ pid: item.pid, startedAt: item.startedAt });
  }
  return merged;
}

function snapshotWorkEntry(entry: MutableWorkEntry): JournalWorkEntry {
  const cards = new Map<Id, JournalCardEntry>();
  for (const [id, item] of entry.cards.entries()) {
    cards.set(id, {
      card: item.card,
      answerDelivery: item.answerDelivery,
      claimCommand: item.claimCommand ? { ...item.claimCommand } : null,
      claimDisplayName: item.claimDisplayName,
      claimActorKey: item.claimActorKey,
      settledActorKey: item.settledActorKey,
    });
  }
  const owner: OwnerRecord = {
    ref: {
      ...entry.work,
      workspaceId: entry.work.workspaceId,
      workId: entry.work.workId,
      generation: entry.work.generation,
    },
    containerName: entry.containerName,
    form: entry.ownershipForm,
    records: cloneProcessRecords(entry.processes),
  };
  return {
    work: {
      ...entry.work,
      cards: [...entry.cards.values()].map((item) => item.card),
    },
    initiatingCommand: { ...entry.initiatingCommand },
    initiatorActorKey: entry.initiatorActorKey,
    stage: entry.stage,
    recoveryStatus: entry.recoveryStatus,
    submitted: entry.submitted,
    owner,
    activeCycles: [...entry.activeCycles].sort((a, b) => a - b),
    closedCycles: [...entry.closedCycles].sort((a, b) => a - b),
    cards,
  };
}

function toRef(ref: Ref): Ref {
  return {
    workspaceId: ref.workspaceId,
    workId: ref.workId,
    generation: ref.generation,
  };
}

/**
 * Append-only, fsync-backed durable command journal and crash-recovery log.
 *
 * Enforces the measured sync order:
 * 1. reservation (before replying to the client)
 * 2. launch intent with deterministic containerName (before `EnginePort.prepare`)
 * 3. ownership form & cumulative PID/start-time records (before acking internal events)
 * 4. submission record (only after engine input acceptance)
 * 5. answer claim (before resolver release)
 * 6. settlement (before writer sync and publication)
 * 7. published marker (only after injected writer sync completes)
 */
export class WorkJournal implements Journal {
  private readonly now: () => number;
  private readonly createId: () => Id;
  private readonly syncFile: (
    handle: FileHandle,
    record: JournalRecord | z.infer<typeof HeaderSchema>,
  ) => Promise<void>;

  private handle: FileHandle;
  private fileSize: number;
  private closed = false;
  private nextGeneration = 1;
  private mutexTail: Promise<void> = Promise.resolve();

  private readonly commands = new Map<string, MutableCommandRecord>();
  private readonly works = new Map<string, MutableWorkEntry>();
  private readonly pendingPublicationMap = new Map<
    string,
    PendingPublication
  >();
  private readonly publishedChangeIds = new Set<string>();
  private readonly tx: WorkJournalTx;

  readonly recovery: WorkJournalRecovery;

  private constructor(
    readonly workerId: string,
    handle: FileHandle,
    fileSize: number,
    options: WorkJournalOptions,
    initialState: {
      commands: Map<string, MutableCommandRecord>;
      works: Map<string, MutableWorkEntry>;
      pendingPublicationMap: Map<string, PendingPublication>;
      publishedChangeIds: Set<string>;
      nextGeneration: number;
      recovery: WorkJournalRecovery;
    },
  ) {
    this.handle = handle;
    this.fileSize = fileSize;
    this.now = options.now ?? Date.now;
    this.createId = options.createId ?? makeDefaultId;
    this.syncFile = options.syncFile ?? ((h) => h.sync());
    this.commands = initialState.commands;
    this.works = initialState.works;
    this.pendingPublicationMap = initialState.pendingPublicationMap;
    this.publishedChangeIds = initialState.publishedChangeIds;
    this.nextGeneration = initialState.nextGeneration;
    this.recovery = initialState.recovery;
    this.tx = this.createTx();
  }

  static async open(
    paths: WorkerPaths,
    options: WorkJournalOptions,
  ): Promise<WorkJournal> {
    if (!options.workerId || options.workerId.length > 256) {
      throw new JournalCorruptError(
        'Worker ID is required to open work journal',
      );
    }
    await ensureWorkerDirectory(paths);
    const filePath = workJournalPath(paths);
    const now = options.now ?? Date.now;
    const syncFile = options.syncFile ?? ((h) => h.sync());
    const syncDirectory = options.syncDirectory ?? defaultSyncDirectory;

    let handle: FileHandle;
    let created = false;
    try {
      handle = await openFile(filePath, 'r+');
    } catch (error) {
      if (!isMissing(error)) {
        throw new JournalStorageError('Failed to open work journal', error);
      }
      try {
        handle = await openFile(filePath, 'wx+', 0o600);
        created = true;
      } catch (createError) {
        throw new JournalStorageError(
          'Failed to create work journal',
          createError,
        );
      }
    }

    try {
      const buffer = await handle.readFile();
      const commands = new Map<string, MutableCommandRecord>();
      const works = new Map<string, MutableWorkEntry>();
      const pendingPublicationMap = new Map<string, PendingPublication>();
      const publishedChangeIds = new Set<string>();
      let nextGeneration = 1;
      let fileSize = buffer.byteLength;
      let replayedRecords = 0;
      let truncatedTornTail = false;

      if (buffer.byteLength === 0) {
        const header: z.infer<typeof HeaderSchema> = {
          v: 1,
          kind: 'header',
          workerId: options.workerId,
          createdAt: now(),
        };
        const line = `${JSON.stringify(header)}\n`;
        const bytes = await writeLine(handle, line, 0);
        await syncFile(handle, header);
        if (created) {
          await syncDirectory(dirname(filePath));
        }
        fileSize = bytes;
      } else {
        const parsedLines = splitJournalLines(buffer);
        if (parsedLines.length === 0) {
          throw new JournalCorruptError('Work journal header is missing');
        }
        const first = parsedLines[0];
        if (!first.terminated) {
          throw new JournalCorruptError('Work journal header is incomplete');
        }
        let headerJson: unknown;
        try {
          headerJson = JSON.parse(first.text) as unknown;
        } catch (error) {
          throw new JournalCorruptError(
            'Work journal header is not valid JSON',
            error,
          );
        }
        const headerCheck = HeaderSchema.safeParse(headerJson);
        if (!headerCheck.success) {
          throw new JournalCorruptError(
            'Work journal header schema is invalid',
          );
        }
        if (headerCheck.data.workerId !== options.workerId) {
          throw new JournalCorruptError(
            'Work journal worker identity does not match',
          );
        }

        let validEndOffset = first.endOffset;
        for (let i = 1; i < parsedLines.length; i += 1) {
          const line = parsedLines[i];
          const isLast = i === parsedLines.length - 1;
          if (!line.terminated) {
            if (!isLast) {
              throw new JournalCorruptError('Corrupt interior journal line');
            }
            truncatedTornTail = true;
            break;
          }
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(line.text) as unknown;
          } catch (error) {
            if (isLast) {
              truncatedTornTail = true;
              break;
            }
            throw new JournalCorruptError(
              'Corrupt JSON in interior journal record',
              error,
            );
          }
          const checked = JournalRecordSchema.safeParse(parsedJson);
          if (!checked.success) {
            if (isLast) {
              truncatedTornTail = true;
              break;
            }
            throw new JournalCorruptError(
              'Invalid schema in interior journal record',
            );
          }
          applyJournalRecord(
            checked.data,
            commands,
            works,
            pendingPublicationMap,
            publishedChangeIds,
            (gen) => {
              if (gen >= nextGeneration) nextGeneration = gen + 1;
            },
          );
          validEndOffset = line.endOffset;
          replayedRecords += 1;
        }

        if (truncatedTornTail && validEndOffset < buffer.byteLength) {
          await handle.truncate(validEndOffset);
          await handle.sync();
          fileSize = validEndOffset;
        }
      }

      const recovery = reconcileAfterRestart(
        commands,
        works,
        pendingPublicationMap,
        publishedChangeIds,
        replayedRecords,
        truncatedTornTail,
      );

      return new WorkJournal(options.workerId, handle, fileSize, options, {
        commands,
        works,
        pendingPublicationMap,
        publishedChangeIds,
        nextGeneration,
        recovery,
      });
    } catch (error) {
      // degradation-audit: reported - best-effort handle cleanup before
      // rethrowing the journal open failure so it does not mask it.
      await handle.close().catch(() => undefined);
      if (
        error instanceof JournalStorageError ||
        error instanceof JournalCorruptError
      ) {
        throw error;
      }
      throw new JournalStorageError('Failed to open work journal', error);
    }
  }

  /**
   * Executes `operation` under the journal's single serialized mutex,
   * providing the unlocked transaction handle `tx`.
   */
  withLock<T>(operation: (tx: WorkJournalTx) => Promise<T>): Promise<T> {
    return this.runExclusive(() => operation(this.tx));
  }

  lookupOrFence: Fence = (key) =>
    this.runExclusive(() => this.tx.lookupOrFence(key));

  claim(
    key: Command,
    fingerprint: string,
    scope: Scope | null,
  ): Promise<Receipt> {
    return this.runExclusive(() => this.tx.claim(key, fingerprint, scope));
  }

  reserve(input: ReserveJournalInput): Promise<ReserveJournalResult> {
    return this.runExclusive(() => this.tx.reserve(input));
  }

  recordRefused(
    command: Command,
    fingerprint: string,
    scope: Scope | null,
    error: Failure,
  ): Promise<Extract<Receipt, { state: 'refused' }>> {
    return this.runExclusive(() =>
      this.tx.recordRefused(command, fingerprint, scope, error),
    );
  }

  recordApplied(command: Command, receipt: Receipt): Promise<Receipt> {
    return this.runExclusive(() => this.tx.recordApplied(command, receipt));
  }

  recordIntent(ref: Ref): Promise<OwnerRecord> {
    return this.runExclusive(() => this.tx.recordIntent(ref));
  }

  recordOwnership(ref: Ref, form: OwnershipForm): Promise<OwnerRecord> {
    return this.runExclusive(() => this.tx.recordOwnership(ref, form));
  }

  recordProcesses(
    ref: Ref,
    records: readonly ProcessRecord[],
  ): Promise<OwnerRecord> {
    return this.runExclusive(() => this.tx.recordProcesses(ref, records));
  }

  recordSubmitted(
    ref: Ref,
    sessionId?: Id | null,
    changeId?: string,
  ): Promise<{ receipt: Receipt; work: Work; changeId: string }> {
    return this.runExclusive(() =>
      this.tx.recordSubmitted(ref, sessionId, changeId),
    );
  }

  recordSessionBound(
    ref: Ref,
    sessionId: Id,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }> {
    return this.runExclusive(() =>
      this.tx.recordSessionBound(ref, sessionId, changeId),
    );
  }

  recordLiveConfirmed(
    ref: Ref,
    live: Live,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }> {
    return this.runExclusive(() =>
      this.tx.recordLiveConfirmed(ref, live, changeId),
    );
  }

  recordCardRegistered(
    card: Card,
    changeId?: string,
  ): Promise<{ card: Card; work: Work; changeId: string }> {
    return this.runExclusive(() =>
      this.tx.recordCardRegistered(card, changeId),
    );
  }

  claimAnswer(
    input: ClaimAnswerJournalInput,
  ): Promise<ClaimAnswerJournalResult> {
    return this.runExclusive(() => this.tx.claimAnswer(input));
  }

  recordAnswerSettlement(
    input: SettleAnswerJournalInput,
  ): Promise<SettleAnswerJournalResult> {
    return this.runExclusive(() => this.tx.recordAnswerSettlement(input));
  }

  recordTurnEnded(
    ref: Ref,
    cycle: number,
    outstanding: number,
    state: 'background' | 'sleeping',
    reason: string,
    changeId?: string,
  ): Promise<{ work: Work; changeId: string }> {
    return this.runExclusive(() =>
      this.tx.recordTurnEnded(ref, cycle, outstanding, state, reason, changeId),
    );
  }

  recordWake(ref: Ref, cycle: number): Promise<Work> {
    return this.runExclusive(() => this.tx.recordWake(ref, cycle));
  }

  recordWorkEnded(
    ref: Ref,
    state: 'ended' | 'failed' | 'interrupted',
    reason: string,
    changeId?: string,
    options?: { submitInFlight?: boolean },
  ): Promise<{
    work: Work;
    changeId: string;
    cancelledRequestIds: readonly Id[];
  }> {
    return this.runExclusive(() =>
      this.tx.recordWorkEnded(ref, state, reason, changeId, options),
    );
  }

  recordForceInterrupt(
    command: Command,
    fingerprint: string,
    ref: Ref,
    reason: string,
    changeId?: string,
    options?: { submitInFlight?: boolean },
  ): Promise<ForceInterruptJournalResult> {
    return this.runExclusive(() =>
      this.tx.recordForceInterrupt(
        command,
        fingerprint,
        ref,
        reason,
        changeId,
        options,
      ),
    );
  }

  recordPublished(changeId: string): Promise<void> {
    return this.runExclusive(() => this.tx.recordPublished(changeId));
  }

  getReceipt(key: Command): Receipt | undefined {
    return this.commands.get(commandKey(key))?.receipt;
  }

  getWorkEntry(ref: Ref): JournalWorkEntry | undefined {
    return this.tx.getWorkEntry(ref);
  }

  listWorkEntries(): readonly JournalWorkEntry[] {
    return this.tx.listWorkEntries();
  }

  getOwnerRecord(ref: Ref): OwnerRecord | undefined {
    return this.tx.getOwnerRecord(ref);
  }

  listUnresolvedOwners(): readonly OwnerRecord[] {
    return this.tx.listUnresolvedOwners();
  }

  getPendingPublications(): readonly PendingPublication[] {
    return this.tx.getPendingPublications();
  }

  async close(): Promise<void> {
    await this.runExclusive(async () => {
      if (this.closed) return;
      this.closed = true;
      await this.handle.close();
    });
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.mutexTail;
    let release!: () => void;
    this.mutexTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new JournalStorageError('Work journal is closed');
    }
  }

  private async appendAndSync(record: JournalRecord): Promise<void> {
    this.assertOpen();
    const checked = JournalRecordSchema.parse(record);
    const line = `${JSON.stringify(checked)}\n`;
    const previousSize = this.fileSize;
    try {
      const bytes = await writeLine(this.handle, line, previousSize);
      await this.syncFile(this.handle, checked);
      this.fileSize = previousSize + bytes;
    } catch (error) {
      // degradation-audit: reported - best-effort rollback truncate before
      // throwing JournalStorageError so it does not mask the sync failure.
      await this.handle.truncate(previousSize).catch(() => undefined);
      throw new JournalStorageError(
        `Failed to sync journal record (${checked.kind})`,
        error,
      );
    }
    applyJournalRecord(
      checked,
      this.commands,
      this.works,
      this.pendingPublicationMap,
      this.publishedChangeIds,
      (gen) => {
        if (gen >= this.nextGeneration) this.nextGeneration = gen + 1;
      },
    );
  }

  private createTx(): WorkJournalTx {
    return {
      lookupOrFence: async (key) => {
        const cKey = commandKey(key);
        const existing = this.commands.get(cKey);
        if (existing) {
          if (existing.fenced) {
            return existing.receipt;
          }
          const existingWorkspace = existing.scope?.workspaceId ?? null;
          if (existingWorkspace !== key.workspaceId) {
            // Outside-scope lookup must not disclose another workspace's receipt
            // and must not overwrite the existing entry.
            return fencedReceipt(key.operationId);
          }
          return existing.receipt;
        }
        const record: z.infer<typeof FenceRecordSchema> = {
          v: 1,
          kind: 'fence',
          controllerId: key.controllerId,
          operationId: key.operationId,
          workspaceId: key.workspaceId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const created = this.commands.get(cKey);
        return created ? created.receipt : fencedReceipt(key.operationId);
      },

      claim: async (key, fingerprint, scope) => {
        const cKey = commandKey(key);
        const existing = this.commands.get(cKey);
        if (existing) {
          // Reject late admission on a fenced key BEFORE fingerprint matching.
          if (existing.fenced) {
            return existing.receipt;
          }
          const existingWorkspace = existing.scope?.workspaceId ?? null;
          const requestedWorkspace = scope?.workspaceId ?? null;
          if (
            existing.fingerprint !== fingerprint ||
            existingWorkspace !== requestedWorkspace
          ) {
            return idConflictReceipt(key.operationId);
          }
          return existing.receipt;
        }

        if (scope !== null) {
          const reserved = await this.tx.reserve({
            command: key,
            fingerprint,
            scope,
          });
          return reserved.receipt;
        }

        const initialReceipt: Receipt = {
          operationId: key.operationId,
          state: 'unknown',
          work: null,
        };
        const record: z.infer<typeof ClaimRecordSchema> = {
          v: 1,
          kind: 'claim',
          controllerId: key.controllerId,
          operationId: key.operationId,
          fingerprint,
          scope: null,
          receipt: initialReceipt,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return initialReceipt;
      },

      reserve: async (input) => {
        const cKey = commandKey(input.command);
        const existing = this.commands.get(cKey);
        if (existing) {
          if (existing.fenced) {
            return { status: 'existing', receipt: existing.receipt };
          }
          const existingWorkspace = existing.scope?.workspaceId ?? null;
          if (
            existing.fingerprint !== input.fingerprint ||
            existingWorkspace !== input.scope.workspaceId
          ) {
            return {
              status: 'existing',
              receipt: idConflictReceipt(input.command.operationId),
            };
          }
          return { status: 'existing', receipt: existing.receipt };
        }

        const ref = input.ref
          ? toRef(input.ref)
          : this.tx.allocateRef(input.scope.workspaceId);
        if (ref.workspaceId !== input.scope.workspaceId) {
          throw new Error('Reservation ref workspaceId must match scope');
        }
        const turnId = input.turnId ?? this.createId();
        const containerName = deriveContainerName(ref);
        const record: z.infer<typeof ReservationRecordSchema> = {
          v: 1,
          kind: 'reservation',
          controllerId: input.command.controllerId,
          operationId: input.command.operationId,
          fingerprint: input.fingerprint,
          scope: { workspaceId: input.scope.workspaceId },
          ref,
          sessionId: input.sessionId ?? null,
          turnId,
          origin: input.origin ?? 'chat',
          title: sanitizeText(input.title ?? '', 256),
          wait: input.wait ?? DEFAULT_WAIT,
          lock: input.lock ?? DEFAULT_LOCK,
          live: input.live ?? null,
          actorKey: input.actorKey ?? null,
          displayName: input.displayName
            ? sanitizeText(input.displayName, 128)
            : null,
          containerName,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const entry = this.tx.getWorkEntry(ref);
        if (!entry) {
          throw new JournalStorageError('Reservation was not materialized');
        }
        const receipt: AcceptedReceipt = {
          operationId: input.command.operationId,
          state: 'accepted',
          work: ref,
          sessionId: record.sessionId,
        };
        return { status: 'reserved', receipt, entry };
      },

      recordRefused: async (command, fingerprint, scope, error) => {
        const cKey = commandKey(command);
        const existing = this.commands.get(cKey);
        if (existing) {
          if (existing.fenced) {
            return existing.receipt as Extract<Receipt, { state: 'refused' }>;
          }
          if (existing.receipt.state === 'refused') {
            return existing.receipt;
          }
          throw new Error('Cannot refuse an already accepted command');
        }
        const safeError: Failure = {
          ...error,
          reason: sanitizeText(error.reason, 512),
        };
        const record: z.infer<typeof RefusedRecordSchema> = {
          v: 1,
          kind: 'refused',
          controllerId: command.controllerId,
          operationId: command.operationId,
          fingerprint,
          scope: scope ? { workspaceId: scope.workspaceId } : null,
          error: safeError,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          operationId: command.operationId,
          state: 'refused',
          error: safeError,
        };
      },

      recordApplied: async (command, receipt) => {
        const record: z.infer<typeof AppliedRecordSchema> = {
          v: 1,
          kind: 'applied',
          controllerId: command.controllerId,
          operationId: command.operationId,
          receipt,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return receipt;
      },

      recordIntent: async (ref) => {
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          throw new Error('Cannot record launch intent for terminal work');
        }
        if (work.stage === 'intent' || work.stage === 'submitted') {
          return this.requireOwnerRecord(ref);
        }
        const containerName = work.containerName || deriveContainerName(ref);
        const record: z.infer<typeof IntentRecordSchema> = {
          v: 1,
          kind: 'intent',
          ref: toRef(ref),
          containerName,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return this.requireOwnerRecord(ref);
      },

      recordOwnership: async (ref, form) => {
        this.requireWork(ref);
        const record: z.infer<typeof OwnershipRecordSchema> = {
          v: 1,
          kind: 'ownership',
          ref: toRef(ref),
          form,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return this.requireOwnerRecord(ref);
      },

      recordProcesses: async (ref, records) => {
        this.requireWork(ref);
        const validated = records.map((item) =>
          ProcessRecordSchema.parse(item),
        );
        const record: z.infer<typeof ProcessesRecordSchema> = {
          v: 1,
          kind: 'processes',
          ref: toRef(ref),
          records: validated,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return this.requireOwnerRecord(ref);
      },

      recordSubmitted: async (ref, sessionId, changeId = makeChangeId()) => {
        const work = this.requireWork(ref);
        if (work.stage === 'reserved') {
          throw new Error(
            'Launch intent must be synced before recording submission',
          );
        }
        if (work.stage === 'terminal') {
          throw new Error('Cannot record submission for terminal work');
        }
        const resolvedSessionId =
          sessionId !== undefined ? sessionId : work.work.sessionId;
        const record: z.infer<typeof SubmittedRecordSchema> = {
          v: 1,
          kind: 'submitted',
          ref: toRef(ref),
          sessionId: resolvedSessionId,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const cmd = this.requireCommand(work.initiatingCommand);
        const updated = snapshotWorkEntry(this.requireWork(ref));
        return {
          receipt: cmd.receipt,
          work: updated.work,
          changeId,
        };
      },

      recordSessionBound: async (ref, sessionId, changeId = makeChangeId()) => {
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          throw new Error('Cannot bind session to terminal work');
        }
        if (work.work.sessionId !== null && work.work.sessionId !== sessionId) {
          throw new Error('Work is already bound to a different session ID');
        }
        const record: z.infer<typeof SessionBoundRecordSchema> = {
          v: 1,
          kind: 'session-bound',
          ref: toRef(ref),
          sessionId,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          work: snapshotWorkEntry(this.requireWork(ref)).work,
          changeId,
        };
      },

      recordLiveConfirmed: async (ref, live, changeId = makeChangeId()) => {
        this.requireWork(ref);
        const record: z.infer<typeof LiveConfirmedRecordSchema> = {
          v: 1,
          kind: 'live-confirmed',
          ref: toRef(ref),
          live,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          work: snapshotWorkEntry(this.requireWork(ref)).work,
          changeId,
        };
      },

      recordCardRegistered: async (card, changeId = makeChangeId()) => {
        const ref: Ref = {
          workspaceId: card.workspaceId,
          workId: card.workId,
          generation: card.generation,
        };
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          throw new Error('Cannot register a card on terminal work');
        }
        const record: z.infer<typeof CardRegisteredRecordSchema> = {
          v: 1,
          kind: 'card-registered',
          card,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const updated = snapshotWorkEntry(this.requireWork(ref));
        const storedCard = updated.cards.get(card.requestId);
        if (!storedCard) {
          throw new JournalStorageError('Registered card was not materialized');
        }
        return {
          card: storedCard.card,
          work: updated.work,
          changeId,
        };
      },

      claimAnswer: async (input) => {
        const cKey = commandKey(input.command);
        const existing = this.commands.get(cKey);
        if (existing) {
          if (existing.fenced) {
            return { status: 'existing', receipt: existing.receipt };
          }
          const existingWorkspace = existing.scope?.workspaceId ?? null;
          if (
            existing.fingerprint !== input.fingerprint ||
            existingWorkspace !== input.ref.workspaceId
          ) {
            return {
              status: 'existing',
              receipt: idConflictReceipt(input.command.operationId),
            };
          }
          return { status: 'existing', receipt: existing.receipt };
        }

        const work = this.works.get(refKey(input.ref));
        if (!work) {
          const receipt = await this.tx.recordRefused(
            input.command,
            input.fingerprint,
            { workspaceId: input.ref.workspaceId },
            { code: 'NOT_FOUND', reason: 'Work generation not found' },
          );
          return { status: 'refused', receipt };
        }
        const cardEntry = work.cards.get(input.requestId);
        if (!cardEntry) {
          const receipt = await this.tx.recordRefused(
            input.command,
            input.fingerprint,
            { workspaceId: input.ref.workspaceId },
            { code: 'NOT_FOUND', reason: 'Pending request not found' },
          );
          return { status: 'refused', receipt };
        }
        if (cardEntry.answerDelivery !== 'open') {
          const receipt = await this.tx.recordRefused(
            input.command,
            input.fingerprint,
            { workspaceId: input.ref.workspaceId },
            {
              code: 'ALREADY_ANSWERED',
              reason: 'Request already has a recorded answer or outcome',
            },
          );
          return { status: 'refused', receipt };
        }

        const record: z.infer<typeof AnswerClaimRecordSchema> = {
          v: 1,
          kind: 'answer-claim',
          controllerId: input.command.controllerId,
          operationId: input.command.operationId,
          fingerprint: input.fingerprint,
          ref: toRef(input.ref),
          requestId: input.requestId,
          answerKind: input.answerKind,
          actorKey: input.actorKey ?? null,
          displayName: sanitizeText(input.displayName, 128),
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          status: 'claimed',
          ref: toRef(input.ref),
          requestId: input.requestId,
        };
      },

      recordAnswerSettlement: async (input) => {
        const work = this.requireWork(input.ref);
        const cardEntry = work.cards.get(input.requestId);
        if (!cardEntry) {
          throw new Error('Cannot settle an unregistered request card');
        }
        if (cardEntry.answerDelivery === 'settled') {
          const winCmd = input.winningCommand
            ? this.commands.get(commandKey(input.winningCommand))
            : null;
          return {
            settled: false,
            card: cardEntry.card,
            receipt: winCmd?.receipt ?? null,
            changeId: null,
          };
        }
        const settledCard: Card = {
          ...cardEntry.card,
          outcome: input.outcome,
        };
        const changeId = input.changeId ?? makeChangeId();
        const winningCommand =
          input.winningCommand === undefined
            ? cardEntry.claimCommand
            : input.winningCommand;
        const record: z.infer<typeof AnswerSettlementRecordSchema> = {
          v: 1,
          kind: 'answer-settlement',
          ref: toRef(input.ref),
          requestId: input.requestId,
          outcome: input.outcome,
          card: settledCard,
          winningCommand: winningCommand ? { ...winningCommand } : null,
          actorKey: input.actorKey ?? cardEntry.claimActorKey,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const receipt = winningCommand
          ? (this.commands.get(commandKey(winningCommand))?.receipt ?? null)
          : null;
        return {
          settled: true,
          card: settledCard,
          receipt,
          changeId,
        };
      },

      recordTurnEnded: async (
        ref,
        cycle,
        outstanding,
        state,
        reason,
        changeId = makeChangeId(),
      ) => {
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          throw new Error('Cannot record turn-ended for terminal work');
        }
        const record: z.infer<typeof TurnEndedRecordSchema> = {
          v: 1,
          kind: 'turn-ended',
          ref: toRef(ref),
          cycle,
          outstanding,
          state,
          reason: sanitizeText(reason, 512),
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          work: snapshotWorkEntry(this.requireWork(ref)).work,
          changeId,
        };
      },

      recordWake: async (ref, cycle) => {
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          throw new Error('Cannot record wake for terminal work');
        }
        const record: z.infer<typeof WakeRecordSchema> = {
          v: 1,
          kind: 'wake',
          ref: toRef(ref),
          cycle,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return snapshotWorkEntry(this.requireWork(ref)).work;
      },

      recordWorkEnded: async (
        ref,
        state,
        reason,
        changeId = makeChangeId(),
        options,
      ) => {
        const work = this.requireWork(ref);
        if (work.stage === 'terminal') {
          return {
            work: snapshotWorkEntry(work).work,
            changeId,
            cancelledRequestIds: [],
          };
        }
        const cancelledRequestIds: Id[] = [];
        for (const [reqId, cardEntry] of work.cards.entries()) {
          // Cancel ONLY still-open cards; preserve durable settlements and
          // uncertain post-claim cards.
          if (cardEntry.answerDelivery === 'open') {
            cancelledRequestIds.push(reqId);
          }
        }
        // Intent recovery or an in-flight submit marks the receipt unknown.
        // Persist that uncertainty before writing the terminal record.
        const receipt = this.commands.get(
          commandKey(work.initiatingCommand),
        )?.receipt;
        if (
          (work.recoveryStatus === 'unknown' && receipt?.state === 'unknown') ||
          (options?.submitInFlight && receipt?.state === 'accepted')
        ) {
          await this.tx.recordApplied(work.initiatingCommand, {
            operationId: work.initiatingCommand.operationId,
            state: 'unknown',
            work: toRef(ref),
          });
        }
        const record: z.infer<typeof WorkEndedRecordSchema> = {
          v: 1,
          kind: 'work-ended',
          ref: toRef(ref),
          state,
          reason: sanitizeText(reason, 512),
          cancelledRequestIds,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        return {
          work: snapshotWorkEntry(this.requireWork(ref)).work,
          changeId,
          cancelledRequestIds,
        };
      },

      recordForceInterrupt: async (
        command,
        fingerprint,
        ref,
        reason,
        changeId = makeChangeId(),
        options,
      ) => {
        const cKey = commandKey(command);
        const existing = this.commands.get(cKey);
        if (existing) {
          if (existing.fenced) {
            return {
              status: 'existing',
              receipt: existing.receipt,
              work: this.tx.getWorkEntry(ref)?.work ?? null,
              releasedSlot: false,
            };
          }
          const existingWorkspace = existing.scope?.workspaceId ?? null;
          if (
            existing.fingerprint !== fingerprint ||
            existingWorkspace !== ref.workspaceId
          ) {
            return {
              status: 'existing',
              receipt: idConflictReceipt(command.operationId),
              work: this.tx.getWorkEntry(ref)?.work ?? null,
              releasedSlot: false,
            };
          }
          return {
            status: 'existing',
            receipt: existing.receipt,
            work: this.tx.getWorkEntry(ref)?.work ?? null,
            releasedSlot: false,
          };
        }

        const work = this.works.get(refKey(ref));
        if (!work) {
          const sameWorkDifferentGen = [...this.works.values()].some(
            (item) =>
              item.work.workspaceId === ref.workspaceId &&
              item.work.workId === ref.workId &&
              item.work.generation !== ref.generation,
          );
          const error: Failure = sameWorkDifferentGen
            ? { code: 'STALE', reason: 'Work generation is stale' }
            : { code: 'NOT_FOUND', reason: 'Work generation not found' };
          const receipt = await this.tx.recordRefused(
            command,
            fingerprint,
            { workspaceId: ref.workspaceId },
            error,
          );
          return { status: 'refused', receipt, releasedSlot: false };
        }

        if (work.stage === 'terminal') {
          const currentWork = snapshotWorkEntry(work).work;
          const appliedReceipt: Extract<Receipt, { state: 'applied' }> = {
            operationId: command.operationId,
            state: 'applied',
            result: currentWork,
          };
          const claimRecord: z.infer<typeof ClaimRecordSchema> = {
            v: 1,
            kind: 'claim',
            controllerId: command.controllerId,
            operationId: command.operationId,
            fingerprint,
            scope: { workspaceId: ref.workspaceId },
            receipt: appliedReceipt,
            ts: this.now(),
          };
          await this.appendAndSync(claimRecord);
          return {
            status: 'existing',
            receipt: appliedReceipt,
            work: currentWork,
            releasedSlot: false,
          };
        }

        const cancelledRequestIds: Id[] = [];
        for (const [reqId, cardEntry] of work.cards.entries()) {
          if (cardEntry.answerDelivery === 'open') {
            cancelledRequestIds.push(reqId);
          }
        }
        const hadActiveSlot = work.activeCycles.size > 0;
        const initReceipt = this.commands.get(
          commandKey(work.initiatingCommand),
        )?.receipt;
        if (
          (work.recoveryStatus === 'unknown' &&
            initReceipt?.state === 'unknown') ||
          (options?.submitInFlight && initReceipt?.state === 'accepted')
        ) {
          await this.tx.recordApplied(work.initiatingCommand, {
            operationId: work.initiatingCommand.operationId,
            state: 'unknown',
            work: toRef(ref),
          });
        }
        const record: z.infer<typeof ForceInterruptRecordSchema> = {
          v: 1,
          kind: 'force-interrupt',
          controllerId: command.controllerId,
          operationId: command.operationId,
          fingerprint,
          ref: toRef(ref),
          reason: sanitizeText(reason, 512),
          cancelledRequestIds,
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
        const updatedWork = snapshotWorkEntry(this.requireWork(ref)).work;
        const receipt: Extract<Receipt, { state: 'applied' }> = {
          operationId: command.operationId,
          state: 'applied',
          result: updatedWork,
        };
        return {
          status: 'interrupted',
          receipt,
          work: updatedWork,
          changeId,
          releasedSlot: hadActiveSlot,
        };
      },

      recordPublished: async (changeId) => {
        if (this.publishedChangeIds.has(changeId)) return;
        const record: z.infer<typeof PublishedRecordSchema> = {
          v: 1,
          kind: 'published',
          changeId,
          ts: this.now(),
        };
        await this.appendAndSync(record);
      },

      inspectCommand: (key) => {
        const existing = this.commands.get(commandKey(key));
        if (!existing) return { kind: 'missing' };
        if (existing.fenced) {
          return { kind: 'fenced', receipt: existing.receipt };
        }
        return {
          kind: 'claimed',
          fingerprint: existing.fingerprint ?? '',
          scope: existing.scope,
          receipt: existing.receipt,
        };
      },

      allocateRef: (workspaceId, workId) => {
        const generation = this.nextGeneration;
        this.nextGeneration += 1;
        return {
          workspaceId,
          workId: workId ?? this.createId(),
          generation,
        };
      },

      getWorkEntry: (ref) => {
        const entry = this.works.get(refKey(ref));
        return entry ? snapshotWorkEntry(entry) : undefined;
      },

      listWorkEntries: () =>
        [...this.works.values()].map((entry) => snapshotWorkEntry(entry)),

      getOwnerRecord: (ref) => {
        const entry = this.works.get(refKey(ref));
        if (!entry) return undefined;
        return {
          ref: toRef(ref),
          containerName: entry.containerName,
          form: entry.ownershipForm,
          records: cloneProcessRecords(entry.processes),
        };
      },

      listUnresolvedOwners: () => {
        const owners: OwnerRecord[] = [];
        for (const entry of this.works.values()) {
          if (
            entry.stage !== 'terminal' &&
            (entry.stage === 'intent' || entry.stage === 'submitted') &&
            entry.work.state === 'unknown'
          ) {
            owners.push({
              ref: toRef(entry.work),
              containerName: entry.containerName,
              form: entry.ownershipForm,
              records: cloneProcessRecords(entry.processes),
            });
          }
        }
        return owners;
      },

      getPendingPublications: () => [...this.pendingPublicationMap.values()],
    };
  }

  private requireWork(ref: Ref): MutableWorkEntry {
    const entry = this.works.get(refKey(ref));
    if (!entry) {
      throw new Error(
        `Work ${ref.workspaceId}/${ref.workId}#${ref.generation} not found in journal`,
      );
    }
    return entry;
  }

  private requireOwnerRecord(ref: Ref): OwnerRecord {
    const entry = this.requireWork(ref);
    return {
      ref: toRef(ref),
      containerName: entry.containerName,
      form: entry.ownershipForm,
      records: cloneProcessRecords(entry.processes),
    };
  }

  private requireCommand(command: Command): MutableCommandRecord {
    const entry = this.commands.get(commandKey(command));
    if (!entry) {
      throw new JournalStorageError(
        `Command ${command.operationId} not found in journal`,
      );
    }
    return entry;
  }
}

interface ParsedJournalLine {
  readonly text: string;
  readonly endOffset: number;
  readonly terminated: boolean;
}

function splitJournalLines(buffer: Buffer): ParsedJournalLine[] {
  const lines: ParsedJournalLine[] = [];
  let start = 0;
  while (start < buffer.byteLength) {
    const nl = buffer.indexOf(0x0a, start);
    if (nl === -1) {
      lines.push({
        text: buffer.subarray(start).toString('utf8'),
        endOffset: buffer.byteLength,
        terminated: false,
      });
      break;
    }
    lines.push({
      text: buffer.subarray(start, nl).toString('utf8'),
      endOffset: nl + 1,
      terminated: true,
    });
    start = nl + 1;
  }
  return lines;
}

function applyJournalRecord(
  record: JournalRecord,
  commands: Map<string, MutableCommandRecord>,
  works: Map<string, MutableWorkEntry>,
  pendingPublications: Map<string, PendingPublication>,
  publishedChangeIds: Set<string>,
  observeGeneration: (generation: number) => void,
): void {
  switch (record.kind) {
    case 'fence': {
      const cKey = commandKey(record);
      if (!commands.has(cKey)) {
        commands.set(cKey, {
          controllerId: record.controllerId,
          operationId: record.operationId,
          fenced: true,
          fingerprint: null,
          scope: record.workspaceId
            ? { workspaceId: record.workspaceId }
            : null,
          receipt: fencedReceipt(record.operationId),
          workRef: null,
          answerRequestId: null,
        });
      }
      break;
    }
    case 'claim': {
      const cKey = commandKey(record);
      commands.set(cKey, {
        controllerId: record.controllerId,
        operationId: record.operationId,
        fenced: false,
        fingerprint: record.fingerprint,
        scope: record.scope,
        receipt: record.receipt,
        workRef: null,
        answerRequestId: null,
      });
      break;
    }
    case 'refused': {
      const cKey = commandKey(record);
      commands.set(cKey, {
        controllerId: record.controllerId,
        operationId: record.operationId,
        fenced: false,
        fingerprint: record.fingerprint,
        scope: record.scope,
        receipt: {
          operationId: record.operationId,
          state: 'refused',
          error: record.error,
        },
        workRef: null,
        answerRequestId: null,
      });
      break;
    }
    case 'applied': {
      if (record.receipt.state === 'applied') {
        const result = record.receipt.result;
        if (
          'workId' in result &&
          'wait' in result &&
          !('requestId' in result)
        ) {
          const entry = works.get(refKey(result));
          if (entry) entry.work = { ...entry.work, wait: result.wait };
        }
      }
      const cKey = commandKey(record);
      const existing = commands.get(cKey);
      if (existing) {
        existing.receipt = record.receipt;
      } else {
        commands.set(cKey, {
          controllerId: record.controllerId,
          operationId: record.operationId,
          fenced: false,
          fingerprint: null,
          scope: null,
          receipt: record.receipt,
          workRef: null,
          answerRequestId: null,
        });
      }
      break;
    }
    case 'reservation': {
      observeGeneration(record.ref.generation);
      const work: Work = {
        workspaceId: record.ref.workspaceId,
        workId: record.ref.workId,
        generation: record.ref.generation,
        sessionId: record.sessionId,
        turnId: record.turnId,
        operationId: record.operationId,
        initiator: record.displayName
          ? { mine: false, displayName: record.displayName }
          : null,
        origin: record.origin,
        stopOwnership: 'unconfirmed',
        revision: 1,
        title: record.title,
        live: record.live,
        wait: record.wait,
        lock: record.lock,
        state: 'starting',
        cards: [],
        reason: null,
      };
      const workEntry: MutableWorkEntry = {
        work,
        initiatingCommand: {
          controllerId: record.controllerId,
          operationId: record.operationId,
        },
        initiatorActorKey: record.actorKey,
        stage: 'reserved',
        recoveryStatus: 'live',
        submitted: false,
        containerName: record.containerName,
        ownershipForm: null,
        processes: [],
        activeCycles: new Set([0]),
        closedCycles: new Set(),
        cards: new Map(),
      };
      works.set(refKey(record.ref), workEntry);
      commands.set(commandKey(record), {
        controllerId: record.controllerId,
        operationId: record.operationId,
        fenced: false,
        fingerprint: record.fingerprint,
        scope: record.scope,
        receipt: {
          operationId: record.operationId,
          state: 'accepted',
          work: toRef(record.ref),
          sessionId: record.sessionId,
        },
        workRef: toRef(record.ref),
        answerRequestId: null,
      });
      break;
    }
    case 'intent': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.stage = 'intent';
      work.containerName = record.containerName;
      break;
    }
    case 'ownership': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.ownershipForm = record.form;
      work.work = {
        ...work.work,
        stopOwnership: stopOwnershipFor(record.form),
        revision: work.work.revision + 1,
      };
      break;
    }
    case 'processes': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.processes = mergeProcessRecords(work.processes, record.records);
      break;
    }
    case 'submitted': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.stage = 'submitted';
      work.submitted = true;
      work.work = {
        ...work.work,
        sessionId: record.sessionId,
        state: work.work.state === 'starting' ? 'running' : work.work.state,
        revision: work.work.revision + 1,
      };
      const cmd = commands.get(commandKey(work.initiatingCommand));
      if (cmd) {
        cmd.receipt = {
          operationId: cmd.operationId,
          state: 'submitted',
          work: toRef(record.ref),
          sessionId: record.sessionId,
        };
      }
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'work.changed',
          ref: toRef(record.ref),
          work: snapshotWorkEntry(work).work,
        });
      }
      break;
    }
    case 'session-bound': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.work = {
        ...work.work,
        sessionId: record.sessionId,
        revision: work.work.revision + 1,
      };
      const cmd = commands.get(commandKey(work.initiatingCommand));
      if (
        cmd &&
        (cmd.receipt.state === 'accepted' ||
          cmd.receipt.state === 'submitted' ||
          cmd.receipt.state === 'ended')
      ) {
        cmd.receipt = {
          ...cmd.receipt,
          sessionId: record.sessionId,
        };
      }
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'work.changed',
          ref: toRef(record.ref),
          work: snapshotWorkEntry(work).work,
        });
      }
      break;
    }
    case 'live-confirmed': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.work = {
        ...work.work,
        live: record.live,
        revision: work.work.revision + 1,
      };
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'live.confirmed',
          ref: toRef(record.ref),
          sessionId: work.work.sessionId,
          live: record.live,
        });
      }
      break;
    }
    case 'card-registered': {
      const ref: Ref = {
        workspaceId: record.card.workspaceId,
        workId: record.card.workId,
        generation: record.card.generation,
      };
      const work = works.get(refKey(ref));
      if (!work) break;
      work.cards.set(record.card.requestId, {
        card: record.card,
        answerDelivery: record.card.outcome ? 'settled' : 'open',
        claimCommand: null,
        claimDisplayName: null,
        claimActorKey: null,
        settledActorKey: null,
      });
      work.work = {
        ...work.work,
        state:
          work.work.state === 'running' || work.work.state === 'starting'
            ? 'waiting'
            : work.work.state,
        revision: work.work.revision + 1,
        cards: [...work.cards.values()].map((item) => item.card),
      };
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'card.registered',
          ref,
          card: record.card,
        });
      }
      break;
    }
    case 'answer-claim': {
      const work = works.get(refKey(record.ref));
      const cardEntry = work?.cards.get(record.requestId);
      if (cardEntry) {
        cardEntry.answerDelivery = 'claimed';
        cardEntry.claimCommand = {
          controllerId: record.controllerId,
          operationId: record.operationId,
        };
        cardEntry.claimDisplayName = record.displayName;
        cardEntry.claimActorKey = record.actorKey;
      }
      commands.set(commandKey(record), {
        controllerId: record.controllerId,
        operationId: record.operationId,
        fenced: false,
        fingerprint: record.fingerprint,
        scope: { workspaceId: record.ref.workspaceId },
        receipt: {
          operationId: record.operationId,
          state: 'unknown',
          work: toRef(record.ref),
        },
        workRef: toRef(record.ref),
        answerRequestId: record.requestId,
      });
      break;
    }
    case 'answer-settlement': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      const cardEntry = work.cards.get(record.requestId);
      if (cardEntry) {
        cardEntry.card = record.card;
        cardEntry.answerDelivery = 'settled';
        cardEntry.settledActorKey = record.actorKey;
      } else {
        work.cards.set(record.requestId, {
          card: record.card,
          answerDelivery: 'settled',
          claimCommand: record.winningCommand,
          claimDisplayName: record.outcome.by.displayName,
          claimActorKey: record.actorKey,
          settledActorKey: record.actorKey,
        });
      }
      const hasOpenCards = [...work.cards.values()].some(
        (item) => item.answerDelivery === 'open',
      );
      work.work = {
        ...work.work,
        state:
          work.work.state === 'waiting' && !hasOpenCards
            ? 'running'
            : work.work.state,
        revision: work.work.revision + 1,
        cards: [...work.cards.values()].map((item) => item.card),
      };
      const claim = cardEntry?.claimCommand;
      if (
        claim &&
        (!record.winningCommand ||
          commandKey(claim) !== commandKey(record.winningCommand))
      ) {
        const loser = commands.get(commandKey(claim));
        if (loser)
          loser.receipt = {
            operationId: claim.operationId,
            state: 'refused',
            error: {
              code: 'ALREADY_ANSWERED',
              reason: 'The request was already settled',
            },
          };
      }
      if (record.winningCommand) {
        const winKey = commandKey(record.winningCommand);
        const existing = commands.get(winKey);
        const appliedReceipt: Receipt = {
          operationId: record.winningCommand.operationId,
          state: 'applied',
          result: record.card,
        };
        if (existing) {
          existing.receipt = appliedReceipt;
        } else {
          commands.set(winKey, {
            controllerId: record.winningCommand.controllerId,
            operationId: record.winningCommand.operationId,
            fenced: false,
            fingerprint: null,
            scope: { workspaceId: record.ref.workspaceId },
            receipt: appliedReceipt,
            workRef: toRef(record.ref),
            answerRequestId: record.requestId,
          });
        }
      }
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'card.settled',
          ref: toRef(record.ref),
          card: record.card,
          outcome: record.outcome,
        });
      }
      break;
    }
    case 'turn-ended': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      work.activeCycles.delete(record.cycle);
      work.closedCycles.add(record.cycle);
      work.work = {
        ...work.work,
        state: record.state,
        reason: record.reason,
        revision: work.work.revision + 1,
      };
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'work.changed',
          ref: toRef(record.ref),
          work: snapshotWorkEntry(work).work,
        });
      }
      break;
    }
    case 'wake': {
      const work = works.get(refKey(record.ref));
      if (!work || work.stage === 'terminal') break;
      if (!work.closedCycles.has(record.cycle)) {
        work.activeCycles.add(record.cycle);
      }
      work.work = {
        ...work.work,
        state: 'running',
        revision: work.work.revision + 1,
      };
      break;
    }
    case 'work-ended': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      cancelOpenCards(
        work,
        record.cancelledRequestIds,
        record.reason,
        'system',
      );
      for (const cycle of work.activeCycles) {
        work.closedCycles.add(cycle);
      }
      work.activeCycles.clear();
      work.stage = 'terminal';
      work.recoveryStatus = 'terminal';
      work.work = {
        ...work.work,
        state: record.state,
        reason: record.reason,
        revision: work.work.revision + 1,
        cards: [...work.cards.values()].map((item) => item.card),
      };
      const initCmd = commands.get(commandKey(work.initiatingCommand));
      if (initCmd?.receipt.state === 'accepted' && !work.submitted) {
        initCmd.receipt = {
          operationId: initCmd.operationId,
          state: 'refused',
          error: { code: 'CLOSING', reason: 'Work ended before submission' },
        };
      } else if (
        initCmd &&
        (initCmd.receipt.state === 'submitted' ||
          (initCmd.receipt.state === 'accepted' && work.submitted))
      ) {
        initCmd.receipt = {
          operationId: initCmd.operationId,
          state: 'ended',
          work: toRef(record.ref),
          sessionId: work.work.sessionId,
        };
      }
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'work.changed',
          ref: toRef(record.ref),
          work: snapshotWorkEntry(work).work,
        });
      }
      break;
    }
    case 'force-interrupt': {
      const work = works.get(refKey(record.ref));
      if (!work) break;
      cancelOpenCards(
        work,
        record.cancelledRequestIds,
        record.reason,
        'operator',
      );
      for (const cycle of work.activeCycles) {
        work.closedCycles.add(cycle);
      }
      work.activeCycles.clear();
      work.stage = 'terminal';
      work.recoveryStatus = 'terminal';
      work.work = {
        ...work.work,
        state: 'interrupted',
        reason: record.reason,
        revision: work.work.revision + 1,
        cards: [...work.cards.values()].map((item) => item.card),
      };
      const initCmd = commands.get(commandKey(work.initiatingCommand));
      if (initCmd?.receipt.state === 'accepted' && !work.submitted) {
        initCmd.receipt = {
          operationId: initCmd.operationId,
          state: 'refused',
          error: { code: 'CLOSING', reason: 'Work ended before submission' },
        };
      }
      const snapshot = snapshotWorkEntry(work).work;
      commands.set(commandKey(record), {
        controllerId: record.controllerId,
        operationId: record.operationId,
        fenced: false,
        fingerprint: record.fingerprint,
        scope: { workspaceId: record.ref.workspaceId },
        receipt: {
          operationId: record.operationId,
          state: 'applied',
          result: snapshot,
        },
        workRef: toRef(record.ref),
        answerRequestId: null,
      });
      if (!publishedChangeIds.has(record.changeId)) {
        pendingPublications.set(record.changeId, {
          changeId: record.changeId,
          kind: 'work.changed',
          ref: toRef(record.ref),
          work: snapshot,
        });
      }
      break;
    }
    case 'published': {
      publishedChangeIds.add(record.changeId);
      pendingPublications.delete(record.changeId);
      break;
    }
  }
}

function cancelOpenCards(
  work: MutableWorkEntry,
  requestIds: readonly Id[],
  reason: string,
  source: 'system' | 'operator',
): void {
  const displayName = source === 'operator' ? 'Operator' : 'Worker';
  for (const requestId of requestIds) {
    const entry = work.cards.get(requestId);
    if (!entry || entry.answerDelivery !== 'open') continue;
    const outcome: Outcome = {
      kind: 'cancelled',
      reason,
      by: { mine: false, displayName },
      operationId: null,
      source,
    };
    entry.card = { ...entry.card, outcome };
    entry.answerDelivery = 'settled';
  }
}

function reconcileAfterRestart(
  commands: Map<string, MutableCommandRecord>,
  works: Map<string, MutableWorkEntry>,
  pendingPublications: Map<string, PendingPublication>,
  publishedChangeIds: Set<string>,
  replayedRecords: number,
  truncatedTornTail: boolean,
): WorkJournalRecovery {
  const notRunRefs: Ref[] = [];
  const unresolvedOwners: OwnerRecord[] = [];
  const unknownAnswerRequests: {
    ref: Ref;
    requestId: Id;
    operationId: Id;
  }[] = [];

  for (const work of works.values()) {
    const ref = toRef(work.work);
    // Reconcile any unsettled answer claims regardless of work stage.
    for (const [requestId, cardEntry] of work.cards.entries()) {
      if (cardEntry.answerDelivery === 'claimed') {
        cardEntry.answerDelivery = 'unknown';
        const opId = cardEntry.claimCommand?.operationId ?? null;
        const unknownOutcome: Outcome = {
          kind: 'unknown',
          reason: 'Worker restarted before answer settlement was confirmed',
          by: {
            mine: false,
            displayName: cardEntry.claimDisplayName ?? 'Remote client',
          },
          operationId: opId,
          source: 'system',
        };
        cardEntry.card = { ...cardEntry.card, outcome: unknownOutcome };
        if (cardEntry.claimCommand) {
          const cmd = commands.get(commandKey(cardEntry.claimCommand));
          if (cmd) {
            cmd.receipt = {
              operationId: cmd.operationId,
              state: 'unknown',
              work: ref,
            };
          }
          unknownAnswerRequests.push({
            ref,
            requestId,
            operationId: cardEntry.claimCommand.operationId,
          });
        }
      }
    }
    work.work = {
      ...work.work,
      cards: [...work.cards.values()].map((item) => item.card),
    };

    if (work.stage === 'terminal') {
      work.recoveryStatus = 'terminal';
      continue;
    }

    if (work.stage === 'reserved') {
      // Crashed after reservation sync, BEFORE launch intent sync:
      // Engine was never started (not-run). No orphan owner, no held slot.
      work.stage = 'terminal';
      work.recoveryStatus = 'not-run';
      for (const cycle of work.activeCycles) {
        work.closedCycles.add(cycle);
      }
      work.activeCycles.clear();
      work.work = {
        ...work.work,
        state: 'interrupted',
        reason: 'Worker restarted before engine launch',
      };
      const initCmd = commands.get(commandKey(work.initiatingCommand));
      if (initCmd) {
        initCmd.receipt = notRunReceipt(initCmd.operationId);
      }
      notRunRefs.push(ref);
      continue;
    }

    if (work.stage === 'intent') {
      // Crashed after launch intent sync, BEFORE submission record sync:
      // Must yield `unknown` (never re-execute, never fabricate submission).
      work.recoveryStatus = 'unknown';
      work.work = {
        ...work.work,
        state: 'unknown',
        reason: 'Worker restarted before submission was confirmed',
      };
      const initCmd = commands.get(commandKey(work.initiatingCommand));
      if (initCmd) {
        initCmd.receipt = {
          operationId: initCmd.operationId,
          state: 'unknown',
          work: ref,
        };
      }
      unresolvedOwners.push({
        ref,
        containerName: work.containerName,
        form: work.ownershipForm,
        records: cloneProcessRecords(work.processes),
      });
      continue;
    }

    // stage === 'submitted' without terminal end:
    // Submission is proved, but work outcome is unknown until recovery proves
    // process end or operator force-releases.
    work.recoveryStatus = 'unknown-submitted';
    work.work = {
      ...work.work,
      state: 'unknown',
      reason: 'Worker restarted while work was active',
    };
    unresolvedOwners.push({
      ref,
      containerName: work.containerName,
      form: work.ownershipForm,
      records: cloneProcessRecords(work.processes),
    });
  }

  for (const changeId of publishedChangeIds) {
    pendingPublications.delete(changeId);
  }

  return {
    replayedRecords,
    truncatedTornTail,
    notRunRefs,
    unresolvedOwners,
    unknownAnswerRequests,
    pendingPublications: [...pendingPublications.values()],
  };
}
