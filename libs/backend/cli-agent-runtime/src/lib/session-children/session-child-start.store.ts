import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SessionChildRecord } from './session-child.registry';
import type { PiInstruction } from '../cli-agents/cli-lane-policy-resolver';

export const SESSION_CHILD_START_LIMIT = 256;

const rollback = z.array(
  z.object({
    step: z.enum([
      'remove-worktree',
      'delete-branch',
      'release-policy',
      'release-mcp-root',
      'remove-link',
    ]),
    ok: z.boolean(),
    detail: z.string().optional(),
    phase: z
      .enum(['unlock', 'index-lock', 'unlink', 'remove', 'branch'])
      .optional(),
    status: z.enum(['done', 'failed', 'skipped']).optional(),
    resource: z.string().optional(),
  }),
);

const approvedStart = z.object({
  action: z.literal('start'),
  target: z.string().min(1),
  folder: z.string().min(1),
  effectiveMode: z.enum(['plan', 'ask', 'auto-edit', 'yolo']),
  network: z.boolean(),
  separateLaneSpending: z.boolean(),
  model: z.string().min(1).optional(),
  instructionDigest: z.string().regex(/^[0-9a-f]{64}$/),
});

export type PiChildStartReceipt = z.infer<typeof approvedStart>;

export function piChildStartReceipt(card: PiInstruction): PiChildStartReceipt {
  return approvedStart.parse({
    ...card,
    model: card.options?.model,
    instructionDigest: createHash('sha256')
      .update(card.instruction)
      .digest('hex'),
  });
}

const recordSchema = z.object({
  piInstruction: approvedStart.optional(),
  childSessionId: z.string().uuid(),
  parentSessionId: z.string(),
  parentSdkSessionId: z.string().optional(),
  label: z.string(),
  taskId: z.string().optional(),
  branch: z.string(),
  baseRef: z.string(),
  workspaceRoot: z.string(),
  worktreePath: z.string(),
  taskFolder: z.string().optional(),
  deliverables: z.array(z.string()),
  startedAt: z.string(),
  endedAt: z.string().optional(),
  endReason: z.string().optional(),
  terminalStatus: z
    .enum(['failed', 'stopped', 'timed-out', 'handed-off', 'ended'])
    .optional(),
  startup: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('queued'),
      reason: z.enum(['memory', 'slot']),
      detail: z.string(),
    }),
    z.object({
      kind: z.literal('provisioning'),
      stage: z.enum(['routing', 'checkout', 'provider']),
    }),
    z.object({
      kind: z.literal('failed'),
      detail: z.string(),
      refusal: z.enum([
        'unattributed-caller',
        'depth-exceeded',
        'cap-reached',
        'mcp-unavailable',
        'chat-runtime-unavailable',
        'no-workspace',
        'invalid-arguments',
        'invalid-effort',
        'invalid-model',
        'model-catalog-unavailable',
        'branch-exists',
        'worktree-failed',
        'worktree-outside-workspace',
        'session-start-failed',
      ]),
      rollback: rollback.optional(),
    }),
    z.object({
      kind: z.literal('reconciliation-required'),
      detail: z.string(),
      worktree: z
        .object({
          branch: z.string(),
          worktreePath: z.string(),
          baseSha: z.string(),
        })
        .optional(),
      rollback: rollback.optional(),
    }),
  ]),
});

const documentSchema = z.object({
  version: z.literal(1),
  records: z.array(recordSchema).max(SESSION_CHILD_START_LIMIT),
});

/** One writer per host. Only startup metadata is projected onto the disk document. */
export class SessionChildStartStore {
  private writes = Promise.resolve();
  private generation = 0;

  constructor(
    private readonly file: string,
    private readonly report: (error: unknown) => void,
  ) {}

  load(): readonly SessionChildRecord[] {
    try {
      const document = documentSchema.parse(
        JSON.parse(readFileSync(this.file, 'utf8')),
      );
      return document.records.map((record) => ({
        ...record,
        task: '',
        subagentPtahTools: 'unavailable',
        turnsSettled: 0,
        reportsDelivered: 0,
        reportsRefused: 0,
        ...(record.startup.kind === 'failed'
          ? { rollback: record.startup.rollback }
          : {}),
      }));
    } catch (error: unknown) {
      // degradation-audit: reported - a missing document is an empty history.
      if (!(
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      ))
        this.report(error);
      return [];
    }
  }

  save(records: readonly SessionChildRecord[]): Promise<boolean> {
    const generation = this.generation;
    const saved = this.writes
      .then(async () => {
        if (generation !== this.generation) return false;
        const document = this.serialize(records);
        const temporary = `${this.file}.${randomUUID()}.tmp`;
        await mkdir(dirname(this.file), { recursive: true });
        try {
          await writeFile(temporary, document, { flag: 'wx', mode: 0o600 });
          if (generation !== this.generation) return false;
          renameSync(temporary, this.file);
          return true;
        } finally {
          await rm(temporary, { force: true });
        }
      })
      .catch((error: unknown) => {
        // degradation-audit: reported — log the write failure and return false to the start caller.
        this.report(error);
        return false;
      });
    this.writes = saved.then(() => undefined);
    return saved;
  }

  /** Explicit synchronous history clearing must survive an immediate host restart. */
  saveAfterClear(records: readonly SessionChildRecord[]): void {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      try {
        writeFileSync(temporary, this.serialize(records), {
          flag: 'wx',
          mode: 0o600,
        });
        renameSync(temporary, this.file);
        // A superseded asynchronous writer can only discard its temporary file.
        ++this.generation;
      } finally {
        rmSync(temporary, { force: true });
      }
    } catch (error: unknown) {
      // degradation-audit: reported - the in-memory clear still applies.
      this.report(error);
    }
  }

  private serialize(records: readonly SessionChildRecord[]): string {
    return JSON.stringify(documentSchema.parse({ version: 1, records }));
  }
}
