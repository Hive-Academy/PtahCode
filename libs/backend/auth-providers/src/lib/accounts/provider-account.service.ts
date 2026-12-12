import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, lstatSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { inject, injectable } from 'tsyringe';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type { ProviderAccountAdmissionPort, ClaudeAccountAdmissionRequest, ClaudeAccountAdmissionOutcome,
  ClaudeAccountNamedRoute, ClaudeAccountSelectionReader,
  ClaudeAccountReservationRelease, ClaudeAccountReservationReleaseOutcome,
  ClaudeAccountReservationRetain, ClaudeAccountReservationRetainOutcome, ClaudeAccountRunChild,
  ProviderAccountPortRefusal } from '@ptah-extension/auth-providers-tokens';
import { accountActionResult } from './claude-account-command';
import { ClaudeRouteCertifier, type ClaudeRouteCertification } from './claude-route-certifier';
import type { SqliteConnectionService, SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { isProviderAccountOpaqueId, isSafeProviderAccountLabel, PROVIDER_ACCOUNT_PROVIDERS,
  type CodexAccountProvider, type ProviderAccountBinding, type ProviderAccountProvider,
  type ProviderAccountScope, type ProviderAccountSummary } from '@ptah-extension/shared';
import { ProviderAccountStore, type StoredProviderAccount, type StoredAccountSelection, type AccountBindingLookup,
  type AccountRunBindingCommit, type AccountRunLease, type AccountSdkSessionAttachment, type AccountSdkSessionAttachmentResult,
  type AccountSdkSessionLookup, type StoredProviderAmbientRoute } from './provider-account.store';
import { ProviderAccountStoreError, providerAccountErrorCode, resolveProviderAccountRoute,
  type CanonicalProviderAccountRoute } from './provider-account-route';

/** Run working directory: absolute, bounded, no NUL. */
function isRunWorkingDirectory(value: string): boolean {
  return value.length <= 4096 && !value.includes('\0') && isAbsolute(value);
}

/** Every named run certifies with the CLI's default setting sources (Component 7). */
const RUN_SETTING_SOURCES = ['user', 'project', 'local'] as const;
const providerSchema = z.enum(PROVIDER_ACCOUNT_PROVIDERS);

type DefaultRevisions = Readonly<Record<ProviderAccountScope, number>>;
type DefaultSelections = Readonly<Record<ProviderAccountScope, StoredAccountSelection>>;
type ClaudeSelectArgs = [scope: ProviderAccountScope, profileId: string | null, expectedRevision: number, expectedProfileRevision?: number];
type ProviderSelectArgs = [provider: ProviderAccountProvider, ...ClaudeSelectArgs];

function isClaudeSelect(args: ClaudeSelectArgs | ProviderSelectArgs): args is ClaudeSelectArgs {
  return typeof args[2] === 'number';
}

function storeCode(error: unknown): ProviderAccountPortRefusal['code'] {
  return error instanceof ProviderAccountStoreError ? error.code : 'unavailable-storage';
}

const admissionRequestSchema = z.object({
  provider: z.literal('claude'), scope: z.enum(['main', 'lane']),
  operationId: z.string().refine(isProviderAccountOpaqueId),
  runId: z.string().refine(isProviderAccountOpaqueId),
  selection: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('omitted') }).strict(),
    z.object({ kind: z.literal('ambient') }).strict(),
    z.object({ kind: z.literal('named'), profileId: z.string().refine(isProviderAccountOpaqueId) }).strict(),
  ]),
  workingDirectory: z.string().min(1).refine(isRunWorkingDirectory).optional(),
}).strict();

/**
 * Stable UUID-shaped profile ID for one Add request (SHA-256, RFC 4122
 * version/variant bits). The same request always maps to the same row.
 */
function profileIdForRequest(requestId: string): string {
  const hex = createHash('sha256').update(`ptah.provider-account.add\0${requestId}`).digest('hex');
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Metadata, admission and stored selection. Construction never reads the database. */
@injectable()
export class ProviderAccountService implements ProviderAccountAdmissionPort, ClaudeAccountSelectionReader {
  private disposed = false;
  /** Aborts in-flight certification children on disposal; disposal is not termination proof. */
  private readonly disposal = new AbortController();

  constructor(@inject(ProviderAccountStore) private readonly store: ProviderAccountStore,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: Pick<SqliteConnectionService, 'db' | 'dbPath'>,
    @inject(ClaudeRouteCertifier) private readonly certifier: ClaudeRouteCertifier,
    // Diagnostics only: a container without a logger still admits and refuses the same way.
    @inject(TOKENS.LOGGER, { isOptional: true }) private readonly logger: Pick<Logger, 'warn'> | null = null) {}

  /** Persistence checkpoint for a live lease; prompt release still waits for the SDK gate. */
  async commitRunBinding(command: AccountRunBindingCommit): Promise<ProviderAccountBinding> {
    if (this.disposed) throw new ProviderAccountStoreError('unavailable-storage');
    return this.store.commitRunBinding(command);
  }

  /**
   * Fails closed: a storage error throws `unavailable-storage` (or `busy`)
   * instead of returning null, which would silently pick the default account.
   */
  async readStoredSelection(workspaceRoot: string, scope: ProviderAccountScope): Promise<{ readonly profileId: string | null; readonly revision: number }> {
    if (this.disposed) throw new ProviderAccountStoreError('unavailable-storage');
    try {
      return this.store.selection(workspaceRoot, scope);
    } catch (error: unknown) {
      throw new ProviderAccountStoreError(storeCode(error));
    }
  }

  async lookupRunBinding(runId: string): Promise<AccountBindingLookup> {
    if (this.disposed) return { status: 'unavailable-storage' };
    return this.store.lookupRunBinding(runId);
  }

  async attachSdkSession(request: AccountSdkSessionAttachment): Promise<AccountSdkSessionAttachmentResult> {
    if (this.disposed) throw new ProviderAccountStoreError('unavailable-storage');
    return this.store.attachSdkSession(request);
  }

  async lookupBySdkSession(request: AccountSdkSessionLookup): Promise<AccountBindingLookup> {
    if (this.disposed) return { status: 'unavailable-storage' };
    return this.store.lookupBySdkSession(request);
  }

  /**
   * Lease, certify, then hand out a named route. A certification refusal
   * releases the lease only when every probe child's close was observed;
   * otherwise the lease is retained. No age reclaim: a retained lease is
   * reclaimed only once this host and the run's Claude child are proved
   * gone (`leaseOwnerGone`).
   */
  async admitClaudeRoute(request: ClaudeAccountAdmissionRequest): Promise<ClaudeAccountAdmissionOutcome> {
    if (this.disposed) return this.admissionRefusal('request', 'unavailable-storage');
    if (request.provider !== 'claude') return this.admissionRefusal('request', 'wrong-provider');
    const parsed = admissionRequestSchema.safeParse(request);
    if (!parsed.success) return this.admissionRefusal('request', 'conflict');
    const { selection, runId, operationId, workingDirectory } = parsed.data;
    // The default route is never admitted through this port.
    if (selection.kind !== 'named') return this.admissionRefusal('request', 'conflict');
    let route: CanonicalProviderAccountRoute;
    let lease: AccountRunLease;
    let identityRef: string | null;
    let profileRevision: number;
    try {
      const profile = this.store.get(selection.profileId);
      route = resolveProviderAccountRoute(profile.canonical_route);
      lease = this.store.acquireRunLease({ profileId: profile.profile_id, expectedRevision: profile.revision, route,
        runId, reservationId: randomUUID(), operationId });
      identityRef = profile.identity_ref;
      profileRevision = profile.revision;
    } catch (error: unknown) {
      return this.admissionRefusal('store', storeCode(error));
    }
    const { reservation } = lease;
    const settle = { reservationId: reservation.reservationId, operationId, authEpoch: reservation.authEpoch };
    let certification: ClaudeRouteCertification;
    try {
      // The lease proved this revision, epoch and route revision current in its own transaction.
      certification = await this.certifier.certify({ route, profile: { identityRef }, signal: this.disposal.signal,
        cwd: workingDirectory ?? route.canonicalPath, settingSources: RUN_SETTING_SOURCES,
        reuse: { profileId: selection.profileId, revision: profileRevision, authEpoch: reservation.authEpoch,
          routeRevision: reservation.routeRevision } });
    } catch {
      // degradation-audit: reported - a thrown certification proves no child close; the lease is retained and the run refused.
      certification = { ok: false, code: 'identity-unproved', terminated: false };
    }
    if (!certification.ok) {
      try {
        if (certification.terminated) this.store.release({ ...settle, reason: 'startup-failure' });
        else this.store.retain(settle);
      } catch (error: unknown) {
        return this.admissionRefusal('settle', storeCode(error));
      }
      return this.admissionRefusal('certify', certification.code);
    }
    // The only place the certification marker is asserted: after the lease and a passed certification.
    const namedRoute = Object.freeze({
      kind: 'named', provider: 'claude', profileId: selection.profileId, canonicalConfigDir: route.canonicalPath,
      routeFingerprint: reservation.routeFingerprint, routeRevision: reservation.routeRevision,
      authEpoch: reservation.authEpoch, runId,
    }) as ClaudeAccountNamedRoute;
    return { code: 'ok', reservation, resources: Object.freeze({
      kind: 'named', route: namedRoute, accountDataDir: route.canonicalPath,
      filesystemIdentity: route.filesystemIdentity, launch: certification.launch,
    } as const) };
  }

  async releaseReservation(command: ClaudeAccountReservationRelease): Promise<ClaudeAccountReservationReleaseOutcome> {
    if (this.disposed) return this.refusal('unavailable-storage');
    try {
      return { code: 'ok', reservation: this.store.release(command) };
    } catch (error: unknown) {
      return this.refusal(storeCode(error));
    }
  }

  async recordRunChild(command: ClaudeAccountRunChild): Promise<ClaudeAccountReservationRetainOutcome> {
    if (this.disposed) return this.refusal('unavailable-storage');
    try {
      return { code: 'ok', reservation: this.store.recordRunChild(command) };
    } catch (error: unknown) {
      return this.refusal(storeCode(error));
    }
  }

  async retainUnresolvedReservation(command: ClaudeAccountReservationRetain): Promise<ClaudeAccountReservationRetainOutcome> {
    if (this.disposed) return this.refusal('unavailable-storage');
    try {
      return { code: 'ok', reservation: this.store.retain(command) };
    } catch (error: unknown) {
      return this.refusal(storeCode(error));
    }
  }

  dispose(): void {
    this.disposed = true;
    this.disposal.abort();
    // Disposal is not termination proof. Never sweep persisted reservations:
    // a later process reclaims them once this host and their children are gone.
  }

  private refusal(code: ProviderAccountPortRefusal['code']): ProviderAccountPortRefusal {
    return { code, summary: accountActionResult(code).summary };
  }

  /** An admission refusal, logged with its code and a fixed stage word only (no path, value or CLI text). */
  private admissionRefusal(stage: 'request' | 'store' | 'certify' | 'settle',
    code: ProviderAccountPortRefusal['code']): ProviderAccountPortRefusal {
    this.logger?.warn('[ProviderAccountService] Claude route admission refused', { stage, code });
    return this.refusal(code);
  }

  add(label: string, requestId?: string): ProviderAccountSummary {
    return this.addNamedAccount('claude', label, requestId);
  }

  addCodexAccount(provider: CodexAccountProvider, label: string, requestId?: string): ProviderAccountSummary {
    if (provider !== 'openai-codex' && provider !== 'codex-api') throw new ProviderAccountStoreError('conflict');
    return this.addNamedAccount(provider, label, requestId);
  }

  /**
   * Adds a profile. With a `requestId` the profile ID is derived from it, so
   * the primary key makes the request durable: a replay after a restart
   * returns the stored account. A replay with another provider or label, or
   * after removal, is `conflict`.
   */
  private addNamedAccount(provider: ProviderAccountProvider, label: string, requestId?: string): ProviderAccountSummary {
    if (typeof label !== 'string' || !isSafeProviderAccountLabel(label)) {
      throw new ProviderAccountStoreError('conflict');
    }
    if (requestId !== undefined && (typeof requestId !== 'string' || !isProviderAccountOpaqueId(requestId))) {
      throw new ProviderAccountStoreError('conflict');
    }
    const profileId = requestId === undefined ? randomUUID() : profileIdForRequest(requestId);
    const dbPath = this.connection.dbPath;
    if (!isAbsolute(dbPath)) throw new ProviderAccountStoreError('unavailable-storage');
    try {
      if (requestId !== undefined) {
        const prior = this.store.find(profileId, provider);
        if (prior) {
          if (prior.removed_at !== null || prior.label !== label) throw new ProviderAccountStoreError('conflict');
          return this.summary(prior);
        }
        if (this.connection.db.prepare('SELECT 1 FROM provider_account_profiles WHERE profile_id = ? AND provider <> ?')
          .get(profileId, provider)) throw new ProviderAccountStoreError('conflict');
      }
      // Check each owned parent; do not follow a substituted symlink or junction.
      let parent = dirname(dbPath);
      for (const segment of ['provider-accounts', provider]) {
        parent = join(parent, segment);
        try { mkdirSync(parent, { mode: 0o700 }); }
        catch (error: unknown) {
          if (providerAccountErrorCode(error) !== 'EEXIST') throw error;
        }
        const stat = lstatSync(parent);
        if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ProviderAccountStoreError('unsupported-store');
      }
      return this.summary(this.store.add(provider, profileId, label, join(parent, profileId)));
    } catch (error: unknown) {
      if (error instanceof ProviderAccountStoreError) throw error;
      throw new ProviderAccountStoreError('unavailable-storage');
    }
  }

  /**
   * Restores the profiles a crashed host left 'pending' first (the store tells
   * the actions service, which notifies its listeners), so the list never shows
   * a dead operation's 'pending' and revision.
   */
  list(provider: ProviderAccountProvider = 'claude'): readonly ProviderAccountSummary[] {
    if (provider === 'claude') this.store.reclaimAbandonedOperations();
    return this.store.list(provider).map(profile => this.summary(profile));
  }

  rename(profileId: string, expectedRevision: number, label: string): ProviderAccountSummary;
  rename(provider: ProviderAccountProvider, profileId: string, expectedRevision: number, label: string): ProviderAccountSummary;
  rename(...args: [string, number, string] | [ProviderAccountProvider, string, number, string]): ProviderAccountSummary {
    const [provider, profileId, expectedRevision, label] = args.length === 3 ? ['claude' as const, ...args] : args;
    return this.summary(this.store.rename(profileId, expectedRevision, label, provider));
  }

  remove(profileId: string, expectedRevision: number): void;
  remove(provider: ProviderAccountProvider, profileId: string, expectedRevision: number): void;
  remove(...args: [string, number] | [ProviderAccountProvider, string, number]): void {
    const [provider, profileId, expectedRevision] = args.length === 2 ? ['claude' as const, ...args] : args;
    if (profileId === 'ambient') throw new ProviderAccountStoreError('conflict');
    this.store.remove(profileId, expectedRevision, provider);
  }

  selection(workspaceRoot: string, scope: ProviderAccountScope): StoredAccountSelection;
  selection(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope): StoredAccountSelection;
  selection(workspaceRoot: string,
    ...args: [ProviderAccountScope] | [ProviderAccountProvider, ProviderAccountScope]): StoredAccountSelection {
    return args.length === 1 ? this.store.selection(workspaceRoot, args[0]) : this.store.selection(workspaceRoot, ...args);
  }

  select(workspaceRoot: string, scope: ProviderAccountScope, profileId: string | null,
    expectedRevision: number, expectedProfileRevision?: number): StoredAccountSelection;
  select(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope, profileId: string | null,
    expectedRevision: number, expectedProfileRevision?: number): StoredAccountSelection;
  select(workspaceRoot: string, ...args: ClaudeSelectArgs | ProviderSelectArgs): StoredAccountSelection {
    if (isClaudeSelect(args)) return this.store.select(workspaceRoot, ...args);
    const [provider, scope, profileId, expectedRevision, expectedProfileRevision] = args;
    return this.store.select(workspaceRoot, scope, profileId, expectedRevision, expectedProfileRevision, provider);
  }

  /** The caller confirms the credential kind via account/read before registration. */
  registerAmbient(routeFingerprint: string, canonicalPath: string, provider: CodexAccountProvider): StoredProviderAmbientRoute {
    if (!isAbsolute(canonicalPath) || canonicalPath.includes('\0')) throw new ProviderAccountStoreError('conflict');
    const route = resolveProviderAccountRoute(canonicalPath);
    if (route.canonicalPath !== canonicalPath || route.fingerprint !== routeFingerprint) {
      throw new ProviderAccountStoreError('conflict');
    }
    return this.store.createAmbientRoute(route.fingerprint, route.canonicalPath, provider);
  }

  renameAmbient(routeFingerprint: string, expectedLabelRevision: number, label: string): StoredProviderAmbientRoute {
    if (typeof label !== 'string' || !isSafeProviderAccountLabel(label)) throw new ProviderAccountStoreError('conflict');
    return this.store.renameAmbientRoute(routeFingerprint, expectedLabelRevision, label);
  }

  rememberPick(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope, accountRef: string | null): void {
    this.store.setLastPick(workspaceRoot, provider, scope, accountRef);
  }

  /**
   * The remembered pick, or null when it names no instance the picker shows (D-16).
   * Claude always shows its ambient instance. A Codex `ambient` pick is visible only
   * when the caller passes the current ambient fingerprint and its registration
   * matches this provider. An unregistered ambient route shows under openai-codex.
   */
  readLastPick(workspaceRoot: string, provider: ProviderAccountProvider, scope: ProviderAccountScope,
    currentAmbientFingerprint?: string): string | null {
    const pick = this.store.getLastPick(workspaceRoot, provider, scope);
    if (pick === null) return null;
    if (pick === 'ambient') {
      if (provider === 'claude') return pick;
      if (typeof currentAmbientFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(currentAmbientFingerprint)) return null;
      const ambientProvider = this.store.getAmbientRoute(currentAmbientFingerprint)?.registered_provider ?? 'openai-codex';
      return ambientProvider === provider ? pick : null;
    }
    const profile = this.store.find(pick, provider);
    return profile?.removed_at === null ? pick : null;
  }

  setDefault(workspaceRoot: string, profileId: string | null, expected: DefaultRevisions,
    expectedProfileRevision?: number): DefaultSelections;
  setDefault(workspaceRoot: string, provider: ProviderAccountProvider, profileId: string | null, expected: DefaultRevisions,
    expectedProfileRevision?: number): DefaultSelections;
  setDefault(workspaceRoot: string, providerOrProfileId: string | null, profileIdOrExpected: string | null | DefaultRevisions,
    expectedOrProfileRevision?: DefaultRevisions | number, expectedProfileRevision?: number): DefaultSelections {
    if (typeof profileIdOrExpected === 'object' && profileIdOrExpected !== null) {
      return this.writeDefault(workspaceRoot, 'claude', providerOrProfileId, profileIdOrExpected,
        typeof expectedOrProfileRevision === 'number' ? expectedOrProfileRevision : undefined);
    }
    const provider = providerSchema.safeParse(providerOrProfileId);
    if (!provider.success || typeof expectedOrProfileRevision !== 'object' || expectedOrProfileRevision === null) {
      throw new ProviderAccountStoreError('conflict');
    }
    return this.writeDefault(workspaceRoot, provider.data, profileIdOrExpected, expectedOrProfileRevision, expectedProfileRevision);
  }

  /** Both scope CAS checks and both writes share one immediate transaction. */
  private writeDefault(workspaceRoot: string, provider: ProviderAccountProvider, profileId: string | null,
    expected: DefaultRevisions, expectedProfileRevision?: number): DefaultSelections {
    if (!workspaceRoot || (profileId !== null && !isProviderAccountOpaqueId(profileId)) ||
      ![expected.main, expected.lane].every(value => Number.isSafeInteger(value) && value >= -1) ||
      (profileId !== null && (!Number.isSafeInteger(expectedProfileRevision) || (expectedProfileRevision ?? -1) < 0))) {
      throw new ProviderAccountStoreError('conflict');
    }
    let db: SqliteDatabase | undefined;
    let started = false;
    try {
      db = this.connection.db;
      if (db.inTransaction) throw new ProviderAccountStoreError('conflict');
      db.exec('BEGIN IMMEDIATE');
      started = true;
      if (profileId !== null) {
        const raw = db.prepare('SELECT revision, route_fingerprint FROM provider_account_profiles WHERE profile_id = ? AND provider = ? AND removed_at IS NULL')
          .get(profileId, provider);
        if (!raw) throw new ProviderAccountStoreError('missing-profile');
        const profile = z.object({ revision: z.number().int().nonnegative(), route_fingerprint: z.string() }).parse(raw);
        if (profile.revision !== expectedProfileRevision) throw new ProviderAccountStoreError('conflict');
        if (provider === 'claude' &&
          db.prepare('SELECT 1 FROM provider_account_operations WHERE route_fingerprint = ?').get(profile.route_fingerprint)) {
          throw new ProviderAccountStoreError('busy');
        }
      }
      for (const scope of ['main', 'lane'] as const) {
        const raw = db.prepare('SELECT revision FROM provider_account_selections WHERE workspace_root = ? AND provider = ? AND scope = ?')
          .get(workspaceRoot, provider, scope);
        const revision = raw ? z.object({ revision: z.number().int().nonnegative() }).parse(raw).revision : -1;
        if (revision !== expected[scope]) throw new ProviderAccountStoreError('conflict');
        db.prepare(`INSERT INTO provider_account_selections (workspace_root, provider, scope, profile_id, revision, updated_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_root, provider, scope)
          DO UPDATE SET profile_id = excluded.profile_id, revision = excluded.revision, updated_at = excluded.updated_at`)
          .run(workspaceRoot, provider, scope, profileId, revision + 1, Date.now());
      }
      db.exec('COMMIT');
      return { main: { profileId, revision: expected.main + 1 }, lane: { profileId, revision: expected.lane + 1 } };
    } catch (error: unknown) {
      if (started && db?.inTransaction) {
        try { db.exec('ROLLBACK'); }
        catch (rollbackError: unknown) {
          // degradation-audit: optional-capability — preserve the original safe refusal if SQLite ended the transaction
        }
      }
      if (error instanceof ProviderAccountStoreError) throw error;
      if (/SQLITE_(BUSY|LOCKED)/.test(providerAccountErrorCode(error))) {
        throw new ProviderAccountStoreError('busy');
      }
      throw new ProviderAccountStoreError('unavailable-storage');
    }
  }

  private summary(profile: StoredProviderAccount): ProviderAccountSummary {
    try {
      let activeRunCount = 0;
      if (profile.provider === 'claude') {
        const row = this.connection.db.prepare('SELECT COUNT(*) AS count FROM provider_account_run_leases WHERE route_fingerprint = ?')
          .get(profile.route_fingerprint);
        activeRunCount = z.object({ count: z.number().int().nonnegative() }).parse(row).count;
      }
      return { profileId: profile.profile_id, provider: profile.provider, label: profile.label, state: profile.state,
        revision: profile.revision, owner: 'unknown', activeRunCount };
    } catch (error: unknown) {
      if (error instanceof ProviderAccountStoreError) throw error;
      throw new ProviderAccountStoreError('unavailable-storage');
    }
  }
}
