import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  MACHINE_SSH_ALIAS_PATTERN,
  MachineSecurityProfileSchema,
} from '@ptah-extension/shared';
import { z } from 'zod';

export const MACHINE_SECURITY_VERSION = 1;
const MAX_BYTES = 2 * 1024 * 1024;
const machineIdSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((id) => id !== '__proto__');
const operationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const referenceSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const endpointPartSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\p{Cc}]+$/u);

const endpointSchema = z.strictObject({
  alias: z.string().regex(MACHINE_SSH_ALIAS_PATTERN),
  host: endpointPartSchema,
  port: z.number().int().min(1).max(65535),
  user: endpointPartSchema,
  pinRef: referenceSchema,
});

const tunnelKeySchema = z.strictObject({
  operationId: operationIdSchema,
  endpoint: endpointSchema,
  tag: operationIdSchema,
  publicKey: z
    .string()
    .regex(/^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-P][A-Za-z0-9+/]{42}$/),
});

const credentialJournalSchema = z
  .strictObject({
    committedSlot: referenceSchema.optional(),
    remoteRevocation: z.literal('unknown').optional(),
    pending: z
      .strictObject({
        slot: referenceSchema,
        issuedId: referenceSchema.optional(),
      })
      .optional(),
  })
  .refine(
    (journal) =>
      !journal.pending || journal.pending.slot !== journal.committedSlot,
  );

const recordSchema = z.strictObject({
  profile: MachineSecurityProfileSchema,
  pin: z
    .strictObject({
      endpoint: endpointSchema,
      fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/),
      verifiedBy: z.enum(['auto-pin', 'confirm', 'paste']),
    })
    .optional(),
  tunnelKey: tunnelKeySchema.optional(),
  pendingCleanup: tunnelKeySchema.optional(),
  credential: credentialJournalSchema.optional(),
});

const fileSchema = z.strictObject({
  version: z.literal(MACHINE_SECURITY_VERSION),
  records: z.record(machineIdSchema, recordSchema),
});

export type MachineSecurityRecord = z.infer<typeof recordSchema>;

type Io = Pick<
  typeof fs,
  'stat' | 'readFile' | 'mkdir' | 'open' | 'rename' | 'unlink'
>;

export class MachineSecurityStoreBlockedError extends Error {
  constructor() {
    super(
      'Machine security data is unreadable, corrupt, or uses an unsupported version.',
    );
  }
}

export class MachineSecurityStore {
  private writes = Promise.resolve();

  constructor(
    readonly path = join(homedir(), '.ptah', 'machine-security.json'),
    private readonly io: Io = fs,
  ) {}

  async read(machineId: string): Promise<MachineSecurityRecord | undefined> {
    machineIdSchema.parse(machineId);
    return (await this.readRecords()).get(machineId);
  }

  /** Publish a per-machine change against the latest durable record. */
  update(
    machineId: string,
    change: (
      record: MachineSecurityRecord | undefined,
    ) => MachineSecurityRecord | undefined,
  ): Promise<void> {
    machineIdSchema.parse(machineId);
    return this.mutate(async (records) => {
      const next = change(records.get(machineId));
      if (next) {
        records.set(machineId, next);
      } else {
        records.delete(machineId);
      }
      await this.writeRecords(records);
    });
  }

  /** Call after the staged secret is durable. Retrying a committed slot is safe. */
  commitCredential(machineId: string, slot: string): Promise<void> {
    referenceSchema.parse(slot);
    return this.update(machineId, (record) => {
      if (record?.credential?.committedSlot === slot) return record;
      if (!record || record.credential?.pending?.slot !== slot) {
        throw new Error('Machine credential slot is no longer pending.');
      }
      return { ...record, credential: { committedSlot: slot } };
    });
  }

  /** Call after deleting the staged slot during boot recovery. */
  recoverCredential(machineId: string, slot: string): Promise<void> {
    referenceSchema.parse(slot);
    return this.update(machineId, (record) => {
      if (record?.credential?.pending?.slot !== slot) return record;
      return {
        ...record,
        credential: {
          committedSlot: record.credential.committedSlot,
          remoteRevocation: 'unknown',
        },
      };
    });
  }

  /** Return pending work for the service to resolve and retire clean orphan rows. */
  reconcile(
    machineIds: ReadonlySet<string>,
  ): Promise<Map<string, MachineSecurityRecord>> {
    return this.mutate(async (records) => {
      const pending = new Map<string, MachineSecurityRecord>();
      let changed = false;
      for (const [id, record] of records) {
        if (record.pendingCleanup || record.credential?.pending) {
          pending.set(id, record);
        } else if (!machineIds.has(id)) {
          records.delete(id);
          changed = true;
        }
      }
      if (changed) await this.writeRecords(records);
      return pending;
    });
  }

  private mutate<T>(
    change: (records: Map<string, MachineSecurityRecord>) => Promise<T>,
  ): Promise<T> {
    const result = this.writes.then(async () =>
      change(await this.readRecords()),
    );
    this.writes = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readRecords(): Promise<Map<string, MachineSecurityRecord>> {
    try {
      const metadata = await this.io.stat(this.path);
      if (!metadata.isFile() || metadata.size > MAX_BYTES) {
        throw new MachineSecurityStoreBlockedError();
      }
      const bytes = await this.io.readFile(this.path);
      if (bytes.byteLength > MAX_BYTES)
        throw new MachineSecurityStoreBlockedError();
      const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const data = fileSchema.parse(
        JSON.parse(source, (key, value: unknown) => {
          if (key === '__proto__') throw new MachineSecurityStoreBlockedError();
          return value;
        }),
      );
      return new Map(Object.entries(data.records));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Map();
      throw new MachineSecurityStoreBlockedError();
    }
  }

  private async writeRecords(
    records: Map<string, MachineSecurityRecord>,
  ): Promise<void> {
    const parsed = fileSchema.safeParse({
      version: MACHINE_SECURITY_VERSION,
      records: Object.fromEntries(records),
    });
    if (!parsed.success) throw new Error('Invalid machine security data.');
    const serialized = JSON.stringify(parsed.data, null, 2) + '\n';
    if (Buffer.byteLength(serialized) > MAX_BYTES) {
      throw new Error('Machine security data exceeds 2 MiB.');
    }

    const dir = dirname(this.path);
    await this.io.mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.machine-security-${randomUUID()}.tmp`);
    const handle = await this.io.open(temp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(serialized, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await this.io.rename(temp, this.path);
    } catch (error) {
      await this.io
        .unlink(temp)
        .catch((cleanupError: NodeJS.ErrnoException) => {
          if (cleanupError.code !== 'ENOENT') {
            console.error(
              '[MachineSecurityStore] Failed to remove a temporary security file',
            );
          }
        });
      throw error;
    }

    try {
      const dirHandle = await this.io.open(dir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch {
      // A failed directory sync cannot roll back the rename.
    }
  }
}
