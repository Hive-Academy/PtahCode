/**
 * MCP caller token registry.
 *
 * Lane and session tokens live in memory and die on `revokeSubject` or
 * `revokeEphemeral` (`stop`). The raw token is never stored and never logged.
 *
 * Persistent slot tokens were remembered as a sha256 digest plus the binding
 * in host `IStateStorage`, for the `ptah` entry Ptah used to write into
 * provider MCP config files. Ptah writes no such file any more (TASK_2026_979,
 * decision row 10), so the registry mints no persistent token. Records already
 * in state still load and authorize until their slot is retired
 * (`revokePersistent`), and the external-caller setting still applies to them
 * (M2: read-only unless the setting is `full`; a home slot is always
 * read-only).
 */

import * as crypto from 'node:crypto';
import { z } from 'zod';
import { derivePrincipal } from '@ptah-extension/cli-agent-runtime';
import type { ExternalOwnerKey } from '@ptah-extension/shared';
import type {
  IStateStorage,
  McpCallerBinding,
  McpCallerCapability,
} from '@ptah-extension/platform-core';
import { MCP_LEGACY_UNTOKENED_READ_ONLY } from '../mcp-core/mcp-caller-policy';
import {
  authRequiredFailure,
  MCP_CREDENTIAL_INVALID_MESSAGE,
  bindingMatchesUrl,
  callerForbiddenFailure,
  legacyReadOnlyBinding,
  type McpExternalAccess,
  type McpHttpAuthInput,
  type McpRequestAuth,
} from '../mcp-core/mcp-caller-auth.types';

const STORE_KEY = 'ptah.mcp.callerCredentialHashes';
const LEGACY_UNMAPPED_KEY = 'unmapped';
const HASH_LENGTH = 32;
const TOKEN_LENGTH = 43;

/**
 * Hard ceiling on the idle window of an `agent` token (see `lookup`). No lane
 * token lives longer than this after it is issued, whatever its use. It bounds
 * a token that leaked from a lane whose process never exits and therefore
 * never triggers `revokeSubject` (TASK_2026_2498).
 */
const LANE_ABSOLUTE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const LEGACY_NOTICE =
  'External MCP callers are read-only until the config rewrite is picked up. Full access is the MCP setting.';

export interface McpCredentialLogger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(
    message: string | Error,
    errorOrContext?: Error | Record<string, unknown>,
  ): void;
}

export interface McpLegacyNotice {
  showInformationMessage(
    message: string,
    ...actions: string[]
  ): Promise<string | undefined>;
}

interface LaneRecord {
  readonly tokenHash: Buffer;
  readonly binding: McpCallerBinding;
  /** Mutable for the idle window of an `agent` record; see {@link lookup}. */
  expiresAt: number;
  readonly ttlMs: number;
  /** Hard deadline the idle window can never pass; see {@link lookup}. */
  readonly maxExpiresAt: number;
  readonly subject: string;
}

interface PersistentRecord {
  readonly configPath: string;
  readonly tokenHash: Buffer;
  readonly kind: 'workspace' | 'home';
  readonly workspaceRoot?: string;
  readonly capability: McpCallerCapability;
}

const storedRecordSchema = z.object({
  configPath: z.string().min(1),
  tokenHashB64: z.string().min(1),
  kind: z.enum(['workspace', 'home']),
  workspaceRoot: z.string().min(1).optional(),
  capability: z.enum(['read-only', 'privileged']),
});

const storedEnvelopeSchema = z.object({
  records: z.array(z.unknown()),
});

export class McpCallerTokenRegistry {
  private readonly laneRecords: LaneRecord[] = [];
  private persistent: PersistentRecord[] = [];
  private currentAccess: McpExternalAccess | undefined;
  private persistQueue: Promise<void> = Promise.resolve();
  private readonly warnedLegacy = new Set<string>();
  private legacyNoticed = false;

  constructor(
    private readonly options: {
      readonly state?: IStateStorage;
      readonly logger: McpCredentialLogger;
      readonly notice?: McpLegacyNotice;
      /** Current setting is authoritative when a stored record is loaded. */
      readonly externalCallerAccess?: McpExternalAccess;
      readonly now?: () => number;
      /** Called for each revoked internal-query credential, so its queued completions can be dropped. */
      readonly onExclusiveOwnerRevoked?: (owner: ExternalOwnerKey) => void;
    },
  ) {
    this.currentAccess = options.externalCallerAccess;
    this.persistent = this.readPersistent();
  }

  /** In-memory token. Not written to state. Home is forced read-only. */
  issue(binding: McpCallerBinding, subject: string, ttlMs: number): string {
    const token = mintToken();
    const issuedAt = this.now();
    this.laneRecords.push({
      tokenHash: digestToken(token),
      binding: clampHome(binding),
      expiresAt: issuedAt + ttlMs,
      ttlMs,
      maxExpiresAt: issuedAt + Math.max(ttlMs, LANE_ABSOLUTE_MAX_AGE_MS),
      subject,
    });
    return token;
  }

  /** Drop in-memory tokens for `subject`. Persistent hashes are kept (M1). */
  revokeSubject(subject: string): void {
    for (let index = this.laneRecords.length - 1; index >= 0; index -= 1) {
      if (this.laneRecords[index]?.subject === subject) {
        const [removed] = this.laneRecords.splice(index, 1);
        if (removed) this.notifyExclusiveOwnerRevoked(removed);
      }
    }
  }

  /**
   * Forget the persistent credential of a config file Ptah no longer writes
   * (a retired slot). The token stops authorizing at once, in memory, even
   * when durable storage then fails. Returns whether a record was dropped.
   */
  async revokePersistent(configPath: string): Promise<boolean> {
    if (this.findPersistent(configPath) === undefined) return false;
    const next = this.persistent.filter(
      (record) => record.configPath !== configPath,
    );
    this.persistent = next;
    await this.persist(next);
    return true;
  }

  /** `stop()`: lane and session tokens die. Persistent hashes stay on disk. */
  revokeEphemeral(): void {
    for (const removed of this.laneRecords.splice(0)) this.notifyExclusiveOwnerRevoked(removed);
  }

  private notifyExclusiveOwnerRevoked(record: LaneRecord): void {
    if (record.binding.kind !== 'internal-query') return;
    this.options.onExclusiveOwnerRevoked?.({
      transport: 'http',
      principal: derivePrincipal(record.tokenHash.toString('hex')),
      exclusive: true,
    });
  }

  /** Only a live internal-query credential can own an exclusive HTTP completion. */
  isExclusiveOwnerActive(owner: ExternalOwnerKey): boolean {
    if (owner.transport !== 'http' || !owner.exclusive) return false;
    const now = this.now();
    return this.laneRecords.some(record =>
      record.binding.kind === 'internal-query' &&
      record.expiresAt > now &&
      derivePrincipal(record.tokenHash.toString('hex')) === owner.principal,
    );
  }

  /**
   * Apply the setting to every live persistent binding without rotating tokens.
   * A downgrade clamps memory before the state write. An upgrade changes memory
   * only after the state write succeeds.
   */
  async applyExternalCallerAccess(access: McpExternalAccess): Promise<void> {
    this.clampExternalCallerAccess(access);
    const next = this.persistent.map((record) => ({
      ...record,
      capability: this.allowedCapability(record.kind, access),
    }));
    await this.persist(next);
    this.persistent = next.map((record) => this.clampRecord(record));
  }

  /** Clamp synchronously, before any awaited state write lands. */
  clampExternalCallerAccess(access: McpExternalAccess): void {
    this.currentAccess = access;
    if (access === 'read-only') {
      this.persistent = this.persistent.map((record) =>
        this.clampRecord(record),
      );
    }
  }

  private allowedCapability(
    kind: 'workspace' | 'home',
    requested: McpExternalAccess,
  ): McpCallerCapability {
    return capabilityFor(
      kind,
      requested === 'full' && this.currentAccess !== 'read-only'
        ? 'full'
        : 'read-only',
    );
  }

  private clampRecord(record: PersistentRecord): PersistentRecord {
    return this.currentAccess === 'read-only' &&
      record.capability !== 'read-only'
      ? { ...record, capability: 'read-only' }
      : record;
  }

  /** Headers and URL only. Does not read a body. */
  authorize(input: McpHttpAuthInput): McpRequestAuth {
    if (input.token === undefined) {
      // `MCP_LEGACY_UNTOKENED_READ_ONLY` is false, so an untokened request is
      // always refused here and the legacy branch below is unreachable. It is
      // kept, with `noteLegacy` and the notice, only so the switch stays a
      // one-line revert while the first release with it off is in the field
      // (TASK_2026_2498).
      if (!MCP_LEGACY_UNTOKENED_READ_ONLY) {
        return { ok: false, failure: authRequiredFailure() };
      }
      this.noteLegacy(input);
      return { ok: true, legacy: true, binding: legacyReadOnlyBinding(input) };
    }
    if (input.token.length !== TOKEN_LENGTH) {
      return { ok: false, failure: authRequiredFailure() };
    }

    const digest = digestToken(input.token);
    const matched = this.lookup(digest);
    if (matched === undefined) {
      return {
        ok: false,
        failure: authRequiredFailure(MCP_CREDENTIAL_INVALID_MESSAGE),
      };
    }
    const { binding } = matched;
    if (!bindingMatchesUrl(binding, input)) {
      return { ok: false, failure: callerForbiddenFailure() };
    }
    // A persistent workspace/home slot is shared by every client using its
    // config. Session and agent credentials belong to hosted Ptah parents.
    const externalOwner = binding.kind === 'workspace' || binding.kind === 'home' || binding.kind === 'internal-query'
      ? { transport: 'http' as const, principal: derivePrincipal(digest.toString('hex')), exclusive: binding.kind === 'internal-query' }
      : undefined;
    return {
      ok: true, legacy: false, binding, externalOwner,
      ...(matched.subject === undefined ? {} : { credentialSubject: matched.subject }),
    };
  }

  /**
   * An `agent` record expires after an IDLE window, not a fixed lifetime.
   *
   * A lane token is issued once at spawn with `LANE_MCP_TTL_MS` (4 hours) and
   * is revoked on every lane exit path (`revokeSubject(agentId)` in
   * `AgentProcessManager`). The fixed deadline therefore cut off a lane that
   * was still running and still working after 4 hours: its next tool call was
   * refused, and nothing re-issued a token until the lane was resumed. Each
   * successful lookup now restarts the window, so a lane that keeps calling
   * tools keeps its credential, while a leaked or abandoned token still dies
   * `ttlMs` after its last use (TASK_2026_2498).
   *
   * Only `agent` slides. A `session` token is re-issued every turn, and the
   * short `internal-query` window (15 minutes) is a deliberate bound on a
   * one-shot query, so neither needs or gets an idle window.
   *
   * The slide stops at `maxExpiresAt` ({@link LANE_ABSOLUTE_MAX_AGE_MS}). Exit
   * revocation is the primary control, but a lane process that hangs without
   * exiting never fires it, and polling must not keep a leaked token alive
   * without end. The ceiling caps total lifetime at 24 hours.
   */
  private lookup(digest: Buffer): { binding: McpCallerBinding; subject?: string } | undefined {
    const now = this.now();
    let compared = false;
    for (const record of this.laneRecords) {
      compared = true;
      if (!digestsEqual(digest, record.tokenHash)) continue;
      if (record.expiresAt <= now) return undefined;
      if (record.binding.kind === 'agent') {
        record.expiresAt = Math.min(now + record.ttlMs, record.maxExpiresAt);
      }
      return { binding: record.binding, subject: record.subject };
    }
    for (const record of this.persistent) {
      compared = true;
      if (!digestsEqual(digest, record.tokenHash)) continue;
      return { binding: bindingFromPersistent(record) };
    }
    if (!compared) {
      digestsEqual(digest, DUMMY_HASH);
    }
    return undefined;
  }

  private noteLegacy(input: McpHttpAuthInput): void {
    const workspaceRoot = input.workspaceRoot?.trim();
    const matched =
      workspaceRoot !== undefined && workspaceRoot !== ''
        ? this.persistent.filter(
            (record) =>
              record.kind === 'workspace' &&
              record.workspaceRoot === workspaceRoot,
          )
        : this.persistent.filter((record) => record.kind === 'home');
    const keys =
      matched.length > 0
        ? [...new Set(matched.map((record) => record.configPath))]
        : [LEGACY_UNMAPPED_KEY];
    for (const key of keys) {
      if (this.warnedLegacy.has(key)) continue;
      this.warnedLegacy.add(key);
      this.options.logger.warn(
        `MCP legacy caller accepted as read-only for config ${key}. External callers stay read-only until client config picks up credentials.`,
      );
    }
    if (this.legacyNoticed) return;
    this.legacyNoticed = true;
    const pending = this.options.notice?.showInformationMessage(LEGACY_NOTICE);
    void pending?.then(
      () => undefined,
      () => undefined,
    );
  }

  private findPersistent(configPath: string): PersistentRecord | undefined {
    return this.persistent.find((record) => record.configPath === configPath);
  }

  private readPersistent(): PersistentRecord[] {
    const raw: unknown = this.options.state?.get(STORE_KEY);
    const envelope = storedEnvelopeSchema.safeParse(raw);
    if (!envelope.success) {
      if (raw !== undefined) {
        this.options.logger.warn(
          'Ignored an invalid MCP caller credential store',
        );
      }
      return [];
    }
    const records: PersistentRecord[] = [];
    for (const entry of envelope.data.records) {
      const parsed = storedRecordSchema.safeParse(entry);
      if (!parsed.success) continue;
      const tokenHash = Buffer.from(parsed.data.tokenHashB64, 'base64');
      if (tokenHash.length !== HASH_LENGTH) continue;
      const kind = parsed.data.kind;
      records.push({
        configPath: parsed.data.configPath,
        tokenHash,
        kind,
        capability: capabilityFor(
          kind,
          this.options.externalCallerAccess ?? 'read-only',
        ),
        ...(parsed.data.workspaceRoot === undefined
          ? {}
          : { workspaceRoot: parsed.data.workspaceRoot }),
      });
    }
    return records;
  }

  private async persist(records: readonly PersistentRecord[]): Promise<void> {
    if (this.options.state === undefined) return;
    const run = this.persistQueue.then(() => this.persistNow(records));
    this.persistQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async persistNow(
    records: readonly PersistentRecord[],
  ): Promise<void> {
    const payload = {
      records: records
        .map((entry) => this.clampRecord(entry))
        .map((record) => ({
          configPath: record.configPath,
          tokenHashB64: record.tokenHash.toString('base64'),
          kind: record.kind,
          capability: record.capability,
          ...(record.workspaceRoot === undefined
            ? {}
            : { workspaceRoot: record.workspaceRoot }),
        })),
    };
    try {
      await this.options.state?.update(STORE_KEY, payload);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.options.logger.warn(
        `MCP caller credential store update failed: ${message}`,
      );
      throw error;
    }
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
}

const DUMMY_HASH = Buffer.alloc(HASH_LENGTH, 0);

function capabilityFor(
  kind: 'workspace' | 'home',
  setting: McpExternalAccess,
): McpCallerCapability {
  if (kind === 'home') return 'read-only';
  return setting === 'full' ? 'privileged' : 'read-only';
}

function clampHome(binding: McpCallerBinding): McpCallerBinding {
  if (binding.kind !== 'home' || binding.capability === 'read-only') {
    return binding;
  }
  return { ...binding, capability: 'read-only' };
}

function bindingFromPersistent(record: PersistentRecord): McpCallerBinding {
  return {
    kind: record.kind,
    capability: record.kind === 'home' ? 'read-only' : record.capability,
    ...(record.workspaceRoot === undefined
      ? {}
      : { workspaceRoot: record.workspaceRoot }),
  };
}

function mintToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

function digestToken(token: string): Buffer {
  return crypto.createHash('sha256').update(token, 'utf8').digest();
}

function digestsEqual(left: Buffer, right: Buffer): boolean {
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}
