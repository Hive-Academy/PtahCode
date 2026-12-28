import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import {
  CommandSchema,
  IdSchema,
  RefSchema,
  type Command,
  type Id,
  type Receipt,
  type Ref,
} from '@ptah-extension/worker-protocol';

export const CONTROLLER_LEDGER_VERSION = 1;
export const PROTECTED_DRAFTS_VERSION = 1;

const MAX_LEDGER_BYTES = 4 * 1024 * 1024;
const MAX_DRAFTS_BYTES = 8 * 1024 * 1024;
const MAX_LEDGER_ENTRIES = 10_000;
const MAX_DRAFTS = 1_000;
const MAX_PROMPT_BYTES = 2 * 1024 * 1024;

export type ControllerLedgerErrorCode =
  | 'INSTALLATION_MISMATCH'
  | 'DUPLICATE_OPERATION'
  | 'CORRUPT_LEDGER'
  | 'LEDGER_TOO_LARGE'
  | 'INVALID_RECORD'
  | 'WRITE_FAILED'
  | 'DRAFT_REVISION_MISMATCH';

export class ControllerLedgerError extends Error {
  constructor(
    readonly code: ControllerLedgerErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ControllerLedgerError';
  }
}

const safeKeySchema = IdSchema.refine((value) => value !== '__proto__');
const nonNegativeInt = z.number().int().nonnegative();

export const ControllerLocationSchema = z.strictObject({
  machineId: IdSchema,
  workerId: IdSchema,
  label: z.string().min(1).max(256),
  workspaceId: IdSchema,
  workspaceLabel: z.string().min(1).max(256),
});

export type ControllerLocation = z.infer<typeof ControllerLocationSchema>;

export const DraftRefSchema = z.strictObject({
  draftId: IdSchema,
  ownerId: IdSchema,
  revision: nonNegativeInt,
  sessionId: IdSchema.nullable(),
});

export type DraftRef = z.infer<typeof DraftRefSchema>;

export const ControllerReceiptStateSchema = z.enum([
  'pending',
  'accepted',
  'submitted',
  'ended',
  'refused',
  'applied',
  'unknown',
]);

export type ControllerReceiptState = z.infer<
  typeof ControllerReceiptStateSchema
>;

const TERMINAL_RECEIPT_STATES: ReadonlySet<ControllerReceiptState> = new Set([
  'ended',
  'refused',
  'applied',
]);

const FALLBACK_EVICTABLE_RECEIPT_STATES: ReadonlySet<ControllerReceiptState> =
  new Set(['accepted', 'submitted']);

export const ControllerReceiptEntrySchema = z.strictObject({
  operationId: IdSchema,
  controllerId: IdSchema,
  location: ControllerLocationSchema,
  draft: DraftRefSchema,
  method: z.string().min(1).max(128),
  state: ControllerReceiptStateSchema,
  work: RefSchema.nullable(),
  sessionId: IdSchema.nullable(),
  recordedAt: nonNegativeInt,
  updatedAt: nonNegativeInt,
});

export type ControllerReceiptEntry = z.infer<
  typeof ControllerReceiptEntrySchema
>;

const LedgerFileSchema = z.strictObject({
  version: z.literal(CONTROLLER_LEDGER_VERSION),
  installation: IdSchema,
  entries: z.record(safeKeySchema, ControllerReceiptEntrySchema),
});

export const ProtectedDraftRecordSchema = z.strictObject({
  draftId: IdSchema,
  ownerId: IdSchema,
  revision: nonNegativeInt,
  location: ControllerLocationSchema,
  text: z.string(),
  sessionId: IdSchema.nullable(),
  operationId: IdSchema.nullable(),
  updatedAt: nonNegativeInt,
});

export type ProtectedDraftRecord = z.infer<typeof ProtectedDraftRecordSchema>;

const ProtectedDraftsFileSchema = z.strictObject({
  version: z.literal(PROTECTED_DRAFTS_VERSION),
  drafts: z.record(safeKeySchema, ProtectedDraftRecordSchema),
});

export interface ControllerLedger {
  readonly installation: Id;
  record(
    location: ControllerLocation,
    command: Command,
    draft: DraftRef,
  ): Promise<void>;
}

export type ControllerLedgerFs = Pick<
  typeof fs,
  'stat' | 'readFile' | 'mkdir' | 'open' | 'rename' | 'unlink'
>;

export interface ControllerLedgerOptions {
  readonly ledgerPath?: string;
  readonly draftsPath?: string;
  readonly io?: ControllerLedgerFs;
  readonly now?: () => number;
  readonly maxLedgerEntries?: number;
  readonly maxLedgerBytes?: number;
}

function rejectProtoReviver(key: string, value: unknown): unknown {
  if (key === '__proto__') {
    throw new ControllerLedgerError(
      'CORRUPT_LEDGER',
      'Ledger file contains a forbidden prototype key.',
    );
  }
  return value;
}

async function atomicWriteJson(
  io: ControllerLedgerFs,
  targetPath: string,
  tempPrefix: string,
  serialized: string,
  maxBytes: number,
): Promise<void> {
  if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    throw new ControllerLedgerError(
      'LEDGER_TOO_LARGE',
      `Serialized data for ${targetPath} exceeds ${maxBytes} bytes.`,
    );
  }
  const dir = dirname(targetPath);
  await io.mkdir(dir, { recursive: true, mode: 0o700 });
  const tempPath = join(dir, `.${tempPrefix}-${randomUUID()}.tmp`);
  let created = false;
  let renamed = false;
  try {
    const handle = await io.open(tempPath, 'wx', 0o600);
    created = true;
    try {
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await io.rename(tempPath, targetPath);
    renamed = true;
  } catch (error) {
    if (created && !renamed) {
      // degradation-audit: reported - best-effort temp-file cleanup on failure; the original
      // write or rename error is rethrown below.
      await io.unlink(tempPath).catch(() => undefined);
    }
    if (error instanceof ControllerLedgerError) {
      throw error;
    }
    throw new ControllerLedgerError(
      'WRITE_FAILED',
      `Failed to persist ${targetPath}.`,
      { cause: error },
    );
  }

  try {
    const dirHandle = await io.open(dir, 'r');
    try {
      await dirHandle.sync();
    } finally {
      await dirHandle.close();
    }
  } catch {
    // Directory fsync is best-effort once the atomic rename has landed.
  }
}

async function readStrictJson(
  io: ControllerLedgerFs,
  filePath: string,
  maxBytes: number,
): Promise<unknown | null> {
  try {
    const metadata = await io.stat(filePath);
    if (!metadata.isFile() || metadata.size > maxBytes) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `File ${filePath} is invalid or exceeds ${maxBytes} bytes.`,
      );
    }
    const bytes = await io.readFile(filePath);
    if (bytes.byteLength > maxBytes) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `File ${filePath} exceeds ${maxBytes} bytes.`,
      );
    }
    const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return JSON.parse(source, rejectProtoReviver);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    if (error instanceof ControllerLedgerError) {
      throw error;
    }
    throw new ControllerLedgerError(
      'CORRUPT_LEDGER',
      `File ${filePath} is corrupt and cannot be read.`,
      { cause: error },
    );
  }
}

/**
 * Durable controller installation identity and command receipt ledger.
 *
 * The ledger owns and persists its own installation UUID on first open; callers
 * can never choose or override `installation`. Receipt entries never store
 * prompt bodies; protected draft payloads live in a separate versioned file.
 */
export class ControllerReceiptsLedger implements ControllerLedger {
  private readonly installationId: Id;
  private readonly entries: Map<string, ControllerReceiptEntry>;
  private readonly ledgerPath: string;
  private readonly draftsPath: string;
  private readonly io: ControllerLedgerFs;
  private readonly now: () => number;
  private readonly maxLedgerEntries: number;
  private readonly maxLedgerBytes: number;
  private ledgerWrites: Promise<void> = Promise.resolve();
  private draftWrites: Promise<void> = Promise.resolve();

  private constructor(
    installationId: Id,
    entries: Map<string, ControllerReceiptEntry>,
    ledgerPath: string,
    draftsPath: string,
    io: ControllerLedgerFs,
    now: () => number,
    maxLedgerEntries: number,
    maxLedgerBytes: number,
  ) {
    this.installationId = installationId;
    this.entries = entries;
    this.ledgerPath = ledgerPath;
    this.draftsPath = draftsPath;
    this.io = io;
    this.now = now;
    this.maxLedgerEntries = maxLedgerEntries;
    this.maxLedgerBytes = maxLedgerBytes;
  }

  /**
   * Open an existing ledger or create and durably sync a new installation UUID.
   * Rejects corrupt or truncated files rather than silently overwriting them.
   */
  static async open(
    options: ControllerLedgerOptions = {},
  ): Promise<ControllerReceiptsLedger> {
    const ledgerPath =
      options.ledgerPath ??
      join(homedir(), '.ptah', 'controller-receipts.json');
    const draftsPath =
      options.draftsPath ?? join(dirname(ledgerPath), 'protected-drafts.json');
    const io = options.io ?? fs;
    const now = options.now ?? Date.now;
    const maxLedgerEntries = options.maxLedgerEntries ?? MAX_LEDGER_ENTRIES;
    const maxLedgerBytes = options.maxLedgerBytes ?? MAX_LEDGER_BYTES;
    if (
      !Number.isInteger(maxLedgerEntries) ||
      maxLedgerEntries < 1 ||
      maxLedgerEntries > MAX_LEDGER_ENTRIES ||
      !Number.isInteger(maxLedgerBytes) ||
      maxLedgerBytes < 1 ||
      maxLedgerBytes > MAX_LEDGER_BYTES
    ) {
      throw new ControllerLedgerError(
        'INVALID_RECORD',
        'Ledger limits must be positive integers within maximum bounds.',
      );
    }

    const raw = await readStrictJson(io, ledgerPath, maxLedgerBytes);
    if (raw === null) {
      const installation = IdSchema.parse(randomUUID());
      const initial = LedgerFileSchema.parse({
        version: CONTROLLER_LEDGER_VERSION,
        installation,
        entries: {},
      });
      await atomicWriteJson(
        io,
        ledgerPath,
        'controller-receipts',
        JSON.stringify(initial, null, 2) + '\n',
        maxLedgerBytes,
      );
      return new ControllerReceiptsLedger(
        installation,
        new Map(),
        ledgerPath,
        draftsPath,
        io,
        now,
        maxLedgerEntries,
        maxLedgerBytes,
      );
    }

    const parsed = LedgerFileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `Controller ledger ${ledgerPath} failed schema validation.`,
      );
    }
    const entries = new Map<string, ControllerReceiptEntry>();
    for (const [key, entry] of Object.entries(parsed.data.entries)) {
      if (
        key !== entry.operationId ||
        entry.controllerId !== parsed.data.installation
      ) {
        throw new ControllerLedgerError(
          'CORRUPT_LEDGER',
          `Controller ledger ${ledgerPath} contains inconsistent ownership records.`,
        );
      }
      entries.set(key, entry);
    }
    return new ControllerReceiptsLedger(
      parsed.data.installation,
      entries,
      ledgerPath,
      draftsPath,
      io,
      now,
      maxLedgerEntries,
      maxLedgerBytes,
    );
  }

  get installation(): Id {
    return this.installationId;
  }

  get path(): string {
    return this.ledgerPath;
  }

  get protectedDraftsPath(): string {
    return this.draftsPath;
  }

  /** Mint a command bound to this ledger's immutable installation UUID. */
  createCommand(operationId?: string): Command {
    const parsedId = IdSchema.safeParse(operationId ?? randomUUID());
    if (!parsedId.success) {
      throw new ControllerLedgerError(
        'INVALID_RECORD',
        'Operation ID failed validation.',
      );
    }
    return {
      operationId: parsedId.data,
      controllerId: this.installationId,
    };
  }

  /**
   * Durably persist a pending command before transport send.
   * Rejects forged `controllerId` values and duplicate operation IDs.
   */
  record(
    location: ControllerLocation,
    command: Command,
    draft: DraftRef,
    method = 'command',
  ): Promise<void> {
    const checkedCommand = CommandSchema.safeParse(command);
    if (!checkedCommand.success) {
      return Promise.reject(
        new ControllerLedgerError(
          'INVALID_RECORD',
          'Command failed schema validation.',
        ),
      );
    }
    if (checkedCommand.data.controllerId !== this.installationId) {
      return Promise.reject(
        new ControllerLedgerError(
          'INSTALLATION_MISMATCH',
          'Caller cannot choose or override the controller installation ID.',
        ),
      );
    }
    const checkedLocation = ControllerLocationSchema.safeParse(location);
    const checkedDraft = DraftRefSchema.safeParse(draft);
    if (
      !checkedLocation.success ||
      !checkedDraft.success ||
      method.length < 1 ||
      method.length > 128
    ) {
      return Promise.reject(
        new ControllerLedgerError(
          'INVALID_RECORD',
          'Location, draft reference, or method failed validation.',
        ),
      );
    }

    return this.serializeLedgerWrite(async () => {
      const diskEntries = await this.readDiskEntries();
      const opId = checkedCommand.data.operationId;
      if (diskEntries.has(opId) || this.entries.has(opId)) {
        throw new ControllerLedgerError(
          'DUPLICATE_OPERATION',
          `Operation ${opId} has already been recorded.`,
        );
      }
      const timestamp = Math.max(0, Math.floor(this.now()));
      const entry = ControllerReceiptEntrySchema.parse({
        operationId: opId,
        controllerId: this.installationId,
        location: checkedLocation.data,
        draft: checkedDraft.data,
        method,
        state: 'pending',
        work: null,
        sessionId: checkedDraft.data.sessionId,
        recordedAt: timestamp,
        updatedAt: timestamp,
      });
      const next = new Map(diskEntries);
      next.set(opId, entry);
      await this.writeDiskEntries(next, opId);
      this.entries.clear();
      for (const [k, v] of next) this.entries.set(k, v);
    });
  }

  /**
   * Update a previously recorded command entry from a worker receipt.
   * Returns null if the operation is unknown to this ledger.
   */
  updateReceipt(
    operationId: Id,
    receipt: Receipt,
  ): Promise<ControllerReceiptEntry | null> {
    return this.serializeLedgerWrite(async () => {
      const diskEntries = await this.readDiskEntries();
      const existing = diskEntries.get(operationId);
      if (!existing) {
        return null;
      }
      let work: Ref | null = existing.work;
      let sessionId: Id | null = existing.sessionId;
      if (
        receipt.state === 'accepted' ||
        receipt.state === 'submitted' ||
        receipt.state === 'ended'
      ) {
        work = receipt.work;
        sessionId = receipt.sessionId ?? existing.sessionId;
      } else if (receipt.state === 'unknown') {
        work = receipt.work ?? existing.work;
      }
      const updated = ControllerReceiptEntrySchema.parse({
        ...existing,
        state: receipt.state,
        work,
        sessionId,
        updatedAt: Math.max(existing.updatedAt, Math.floor(this.now())),
      });
      const next = new Map(diskEntries);
      next.set(operationId, updated);
      await this.writeDiskEntries(next, operationId);
      this.entries.clear();
      for (const [k, v] of next) this.entries.set(k, v);
      return updated;
    });
  }

  get(operationId: Id): ControllerReceiptEntry | undefined {
    return this.entries.get(operationId);
  }

  listForMachine(
    machineId: Id,
    workerId?: Id,
  ): readonly ControllerReceiptEntry[] {
    const out: ControllerReceiptEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.location.machineId !== machineId) continue;
      if (workerId !== undefined && entry.location.workerId !== workerId)
        continue;
      out.push(entry);
    }
    return out;
  }

  /**
   * Cross-check the durable ledger before claiming ownership (`mine`).
   * Requires matching machineId, workerId, and this installation's UUID.
   */
  isMine(machineId: Id, workerId: Id, operationId: Id): boolean {
    const entry = this.entries.get(operationId);
    return (
      entry !== undefined &&
      entry.controllerId === this.installationId &&
      entry.location.machineId === machineId &&
      entry.location.workerId === workerId
    );
  }

  /**
   * Persist a protected draft payload in the separate drafts file, never in the
   * receipt index. Rejects oversized prompts.
   */
  saveProtectedDraft(
    draft: Omit<ProtectedDraftRecord, 'updatedAt'>,
  ): Promise<ProtectedDraftRecord> {
    if (Buffer.byteLength(draft.text, 'utf8') > MAX_PROMPT_BYTES) {
      return Promise.reject(
        new ControllerLedgerError(
          'LEDGER_TOO_LARGE',
          'Protected draft exceeds maximum allowed byte length.',
        ),
      );
    }
    const candidate = ProtectedDraftRecordSchema.safeParse({
      ...draft,
      updatedAt: Math.max(0, Math.floor(this.now())),
    });
    if (!candidate.success) {
      return Promise.reject(
        new ControllerLedgerError(
          'INVALID_RECORD',
          'Protected draft record failed schema validation.',
        ),
      );
    }

    return this.serializeDraftWrite(async () => {
      const drafts = await this.readDiskDrafts();
      const existing = drafts.get(candidate.data.draftId);
      if (existing && candidate.data.revision < existing.revision) {
        throw new ControllerLedgerError(
          'DRAFT_REVISION_MISMATCH',
          'Cannot overwrite a newer protected draft revision with an older revision.',
        );
      }
      if (!existing && drafts.size >= MAX_DRAFTS) {
        throw new ControllerLedgerError(
          'LEDGER_TOO_LARGE',
          `Protected draft store exceeds ${MAX_DRAFTS} drafts.`,
        );
      }
      drafts.set(candidate.data.draftId, candidate.data);
      await this.writeDiskDrafts(drafts);
      return candidate.data;
    });
  }

  async getProtectedDraft(draftId: Id): Promise<ProtectedDraftRecord | null> {
    const drafts = await this.readDiskDrafts();
    return drafts.get(draftId) ?? null;
  }

  /**
   * Clear a protected draft only when its revision matches `expectedRevision`.
   * A newer draft revision always survives.
   */
  clearProtectedDraft(draftId: Id, expectedRevision: number): Promise<boolean> {
    return this.serializeDraftWrite(async () => {
      const drafts = await this.readDiskDrafts();
      const existing = drafts.get(draftId);
      if (!existing) return false;
      if (existing.revision !== expectedRevision) return false;
      drafts.delete(draftId);
      await this.writeDiskDrafts(drafts);
      return true;
    });
  }

  private serializeLedgerWrite<T>(work: () => Promise<T>): Promise<T> {
    const next = this.ledgerWrites.then(work);
    this.ledgerWrites = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private serializeDraftWrite<T>(work: () => Promise<T>): Promise<T> {
    const next = this.draftWrites.then(work);
    this.draftWrites = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readDiskEntries(): Promise<
    Map<string, ControllerReceiptEntry>
  > {
    const raw = await readStrictJson(
      this.io,
      this.ledgerPath,
      this.maxLedgerBytes,
    );
    if (raw === null) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `Controller ledger ${this.ledgerPath} disappeared unexpectedly.`,
      );
    }
    const parsed = LedgerFileSchema.safeParse(raw);
    if (!parsed.success || parsed.data.installation !== this.installationId) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `Controller ledger ${this.ledgerPath} is corrupt or changed installation ID.`,
      );
    }
    const entries = new Map<string, ControllerReceiptEntry>();
    for (const [key, entry] of Object.entries(parsed.data.entries)) {
      if (
        key !== entry.operationId ||
        entry.controllerId !== this.installationId
      ) {
        throw new ControllerLedgerError(
          'CORRUPT_LEDGER',
          `Controller ledger ${this.ledgerPath} contains inconsistent records.`,
        );
      }
      entries.set(key, entry);
    }
    return entries;
  }

  private pruneAndSerializeEntries(
    entries: Map<string, ControllerReceiptEntry>,
    protectedOpId: Id,
  ): string {
    const terminalCandidates: ControllerReceiptEntry[] = [];
    const fallbackCandidates: ControllerReceiptEntry[] = [];
    for (const [key, entry] of entries) {
      if (key === protectedOpId) continue;
      if (TERMINAL_RECEIPT_STATES.has(entry.state)) {
        terminalCandidates.push(entry);
      } else if (FALLBACK_EVICTABLE_RECEIPT_STATES.has(entry.state)) {
        fallbackCandidates.push(entry);
      }
    }
    const byAge = (
      a: ControllerReceiptEntry,
      b: ControllerReceiptEntry,
    ): number => a.updatedAt - b.updatedAt || a.recordedAt - b.recordedAt;
    terminalCandidates.sort(byAge);
    fallbackCandidates.sort(byAge);
    const candidates = [...terminalCandidates, ...fallbackCandidates];

    let idx = 0;
    while (entries.size > this.maxLedgerEntries) {
      if (idx >= candidates.length) {
        throw new ControllerLedgerError(
          'LEDGER_TOO_LARGE',
          `Controller ledger exceeds ${this.maxLedgerEntries} recorded operations.`,
        );
      }
      entries.delete(candidates[idx++].operationId);
    }

    const serialize = (): string =>
      JSON.stringify(
        {
          version: CONTROLLER_LEDGER_VERSION,
          installation: this.installationId,
          entries: Object.fromEntries(entries),
        },
        null,
        2,
      ) + '\n';

    let serialized = serialize();
    let byteLength = Buffer.byteLength(serialized, 'utf8');
    while (byteLength > this.maxLedgerBytes) {
      if (idx >= candidates.length) {
        throw new ControllerLedgerError(
          'LEDGER_TOO_LARGE',
          `Controller ledger exceeds ${this.maxLedgerBytes} bytes.`,
        );
      }
      const excess = byteLength - this.maxLedgerBytes;
      let reclaimed = 0;
      const batchLimit =
        idx < terminalCandidates.length
          ? terminalCandidates.length
          : candidates.length;
      while (idx < batchLimit && (reclaimed === 0 || reclaimed < excess)) {
        const victim = candidates[idx++];
        entries.delete(victim.operationId);
        reclaimed +=
          Buffer.byteLength(JSON.stringify(victim, null, 2), 'utf8') +
          Buffer.byteLength(victim.operationId, 'utf8') +
          8;
      }
      serialized = serialize();
      byteLength = Buffer.byteLength(serialized, 'utf8');
    }

    return serialized;
  }

  private async writeDiskEntries(
    entries: Map<string, ControllerReceiptEntry>,
    protectedOpId: Id,
  ): Promise<void> {
    const serialized = this.pruneAndSerializeEntries(entries, protectedOpId);
    await atomicWriteJson(
      this.io,
      this.ledgerPath,
      'controller-receipts',
      serialized,
      this.maxLedgerBytes,
    );
  }

  private async readDiskDrafts(): Promise<Map<string, ProtectedDraftRecord>> {
    const raw = await readStrictJson(
      this.io,
      this.draftsPath,
      MAX_DRAFTS_BYTES,
    );
    if (raw === null) {
      return new Map();
    }
    const parsed = ProtectedDraftsFileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ControllerLedgerError(
        'CORRUPT_LEDGER',
        `Protected draft store ${this.draftsPath} failed schema validation.`,
      );
    }
    const drafts = new Map<string, ProtectedDraftRecord>();
    for (const [key, record] of Object.entries(parsed.data.drafts)) {
      if (key !== record.draftId) {
        throw new ControllerLedgerError(
          'CORRUPT_LEDGER',
          `Protected draft store ${this.draftsPath} contains mismatched draft keys.`,
        );
      }
      drafts.set(key, record);
    }
    return drafts;
  }

  private async writeDiskDrafts(
    drafts: Map<string, ProtectedDraftRecord>,
  ): Promise<void> {
    const payload = ProtectedDraftsFileSchema.parse({
      version: PROTECTED_DRAFTS_VERSION,
      drafts: Object.fromEntries(drafts),
    });
    await atomicWriteJson(
      this.io,
      this.draftsPath,
      'protected-drafts',
      JSON.stringify(payload, null, 2) + '\n',
      MAX_DRAFTS_BYTES,
    );
  }
}
