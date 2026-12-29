import {
  DestroyRef,
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import type { RpcResult } from '@ptah-extension/core';
import { resolveMachineSecurityProfile } from '@ptah-extension/shared';
import type {
  MachineDraft,
  MachineDraftRef,
  MachinePairingSelection,
  MachineSecurityField,
  MachineSecurityProfile,
  MachineSecurityState,
  MachinesDraftSaveResult,
  MachinesHostKeyConfirmResult,
  MachinesHostKeyObserveParams,
  MachinesHostKeyObserveResult,
  MachinesInventoryResult,
  MachinesProfileApplyResult,
  MachinesProfilePairResult,
  MachinesProfileRemoveResult,
  MachinesStoragePreflightResult,
  MachinesTunnelCleanupParams,
  MachinesTunnelCleanupResult,
  MachinesTunnelInstallResult,
  ResolvedMachineSecurityProfile,
  MachineConnectionState,
  MachineStateReason,
  MachineSummary,
  MachinesEventPayload,
  MachinesReadinessResult,
  MachinesSessionAttachResult,
  MachinesStatePayload,
  PermissionRequest,
  RemoteMachineSessionSummary,
  RemoteMachineWorkspace,
  RpcUserErrorCode,
} from '@ptah-extension/shared';
import { MachinesApi } from './machines-api';
import { MachinesFeed } from './machines-feed';
import {
  initialSessionEventState,
  isCaughtUp,
  reduceSessionEvent,
  type SessionEventAction,
  type SessionEventState,
} from './session-event-reducer';

/** One registered machine as the view shows it. */
export interface RemoteMachine extends MachineSummary {
  /** Why it is in its state, when Electron main named an actionable cause. */
  readonly reason?: MachineStateReason;
}

/** A failed call, as the view reports it. */
export interface MachinesError {
  readonly message: string;
  readonly code?: RpcUserErrorCode;
}

export type MachineSecurityOperation =
  | 'draft-create'
  | 'draft-update'
  | 'draft-save'
  | 'draft-cancel'
  | 'host-key-observe'
  | 'host-key-confirm'
  | 'tunnel-install'
  | 'tunnel-cleanup'
  | 'inventory'
  | 'storage'
  | 'pairing'
  | 'profile-apply';

export type MachineSecurityOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MachinesError }
  | { readonly ok: false; readonly refused: 'stale' | 'busy' | 'blocked' };

export interface MachineSecurityFocusIntent {
  readonly machineId: string | null;
  readonly generation: number;
  readonly operationId: number;
  readonly target: 'storage-result' | 'retry-install' | 'retry-cleanup';
}

export interface MachineSecurityCleanupViewModel {
  readonly alias: string;
  readonly machineId: string | null;
  readonly outcome: Extract<MachinesTunnelCleanupResult, { status: 'pending' }>;
}

export interface MachineSecurityViewModel {
  readonly machine: RemoteMachine;
  readonly revision: number | null;
  readonly profile: MachineSecurityProfile | null;
  readonly effectiveProfile: ResolvedMachineSecurityProfile | null;
  readonly hostTrust: MachineSecurityState['trust'] | null;
  readonly fingerprint: string | null;
  readonly tunnelKey: MachineSecurityState['tunnel'] | null;
  readonly cleanupOperationId: string | null;
  readonly credentialStorage: {
    readonly protection: MachineSecurityState['credentialStorage'];
    readonly keyring: MachineSecurityState['keyring'];
  } | null;
  readonly connectivity: MachineConnectionState | 'blocked';
  readonly pairing: MachineSecurityState['pairing'] | null;
  readonly currentGrant: readonly RemoteMachineWorkspace[] | null;
}

export interface MachineSecurityEditorViewModel {
  readonly saved: MachineSecurityProfile | null;
  readonly draft: MachineSecurityProfile | null;
  readonly effective: ResolvedMachineSecurityProfile | null;
  readonly changed: boolean;
  readonly applyResult: MachinesProfileApplyResult | null;
}

export type MachineSecurityFlowInput =
  | { readonly kind: 'add'; readonly machineId?: never }
  | { readonly kind: 'repair' | 'fix' | 'editor'; readonly machineId: string };

export interface MachineSecurityFlowViewModel {
  readonly kind: MachineSecurityFlowInput['kind'];
  readonly generation: number;
  readonly machineId: string | null;
  readonly alias: string;
  readonly aliasLocked: boolean;
  readonly draft: MachineDraft | null;
  readonly editor: MachineSecurityEditorViewModel;
  readonly hostKey: {
    readonly expectedFingerprint: string;
    readonly observation: MachinesHostKeyObserveResult | null;
    readonly confirmation: MachinesHostKeyConfirmResult | null;
    readonly stale: boolean;
    readonly editorMatch: 'unchecked' | 'match' | 'mismatch';
    readonly editorConfirmed?: boolean;
  };
  readonly tunnel: {
    readonly installed: MachinesTunnelInstallResult | null;
    readonly cleanup: MachinesTunnelCleanupResult | null;
    readonly skipped: boolean;
  };
  readonly workspaces: {
    readonly inventory: MachinesInventoryResult | null;
    readonly selection: MachinePairingSelection | null;
  };
  readonly storage: MachinesStoragePreflightResult | null;
  readonly pairing: MachinesProfilePairResult | null;
  readonly summary: RemoteMachine | null;
  readonly pending: readonly MachineSecurityOperation[];
  readonly error: MachinesError | null;
  readonly draftCancelFailed?: boolean;
}

const SECURITY_READ_OPERATIONS: ReadonlySet<MachineSecurityOperation> = new Set(
  ['inventory', 'storage', 'host-key-observe'],
);

const STALE_SECURITY = { ok: false, refused: 'stale' } as const;
const BUSY_SECURITY = { ok: false, refused: 'busy' } as const;
const BLOCKED_SECURITY = { ok: false, refused: 'blocked' } as const;

function draftRef({ draftId, revision }: MachineDraft): MachineDraftRef {
  return { draftId, revision };
}

function hasProfileChange(
  saved: MachineSecurityProfile | null,
  draft: MachineSecurityProfile,
): boolean {
  return (
    draft.preset !== saved?.preset ||
    Object.entries(draft.overrides).some(
      ([field, value]) =>
        saved?.overrides[field as MachineSecurityField] !== value,
    ) ||
    Object.keys(draft.overrides).length !==
      Object.keys(saved?.overrides ?? {}).length
  );
}

function editorModel(
  saved: MachineSecurityProfile | null,
  draft: MachineSecurityProfile | null,
): MachineSecurityEditorViewModel {
  return {
    saved,
    draft,
    effective: draft && resolveMachineSecurityProfile(draft),
    changed: !!draft && hasProfileChange(saved, draft),
    applyResult: null,
  };
}

function isPreparedDraft(
  flow: MachineSecurityFlowViewModel | null,
): flow is MachineSecurityFlowViewModel & { readonly draft: MachineDraft } {
  const draft = flow?.draft;
  const profile = flow?.editor.draft;
  return (
    !!draft &&
    !!profile &&
    draft.alias === flow.alias &&
    !hasProfileChange(draft.profile, profile)
  );
}

function emptyHostKey(): MachineSecurityFlowViewModel['hostKey'] {
  return {
    expectedFingerprint: '',
    observation: null,
    confirmation: null,
    stale: false,
    editorMatch: 'unchecked',
    editorConfirmed: false,
  };
}

/** Sessions of one workspace, in the order the worker listed them. */
export interface RemoteWorkspaceSessions {
  readonly workspace: RemoteMachineWorkspace;
  readonly sessions: readonly RemoteMachineSessionSummary[];
}

/** An opened remote session: reducer state plus what the view derives. */
export interface RemoteSessionView extends SessionEventState {
  readonly machineId: string;
  /** The machine's state, or `null` once the machine is gone from the list. */
  readonly machineState: MachineConnectionState | null;
  /**
   * The machine is not connected: what is shown is the last known state, not
   * a failure (design 3.4). Session states are never changed because of it.
   */
  readonly stale: boolean;
  /**
   * Nothing can be acted on: the attach returned a saved snapshot (another
   * process drives the session, or it has no log), or the lock check failed.
   * Phase 1 watch-only (design 4.9, Q1 (a)).
   */
  readonly watchOnly: boolean;
  /** The worker could not check the driver lock (design 4.9 9c). */
  readonly lockUnavailable: boolean;
  /** A replay or attach is outstanding ("Catching up..." / "Fetching missing events"). */
  readonly catchingUp: boolean;
  readonly error: MachinesError | null;
}

/** Why the store refused an action without calling the machine. */
export type MachinesRefusal = 'watch-only' | 'not-connected' | 'not-open';

export type MachinesOutcome<T = void> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MachinesError }
  | { readonly ok: false; readonly refused: MachinesRefusal };

/** One tool approval that waits in an opened session of a machine. */
export interface MachinePendingApproval {
  readonly sessionId: string;
  readonly request: PermissionRequest;
  /**
   * Whether the session of the request accepts an answer, by the rules of the
   * session view: `cached` when the lock check failed or the session is not
   * open, `watch-only` for a saved snapshot, `answerable` otherwise. The
   * connection of the machine is not part of it.
   */
  readonly mode: MachineApprovalMode;
}

/** Same values as the `mode` input of the approval block. */
export type MachineApprovalMode = 'answerable' | 'watch-only' | 'cached';

function approvalMode(entry: SessionEntry): MachineApprovalMode {
  if (entry.lockUnavailable || entry.reducer.mode === 'detached') {
    return 'cached';
  }
  return entry.reducer.mode === 'snapshot' ? 'watch-only' : 'answerable';
}

interface SessionEntry {
  readonly machineId: string;
  readonly reducer: SessionEventState;
  readonly lockUnavailable: boolean;
  readonly error: MachinesError | null;
}

const LOCK_UNAVAILABLE_CODES: ReadonlySet<RpcUserErrorCode> = new Set([
  'SESSION_DRIVER_LOCK_UNAVAILABLE',
]);

function sessionKey(machineId: string, sessionId: string): string {
  return `${machineId}\u0000${sessionId}`;
}

function toError<T>(result: RpcResult<T>): MachinesError {
  return {
    message: result.error ?? 'The request failed.',
    ...(result.errorCode !== undefined ? { code: result.errorCode } : {}),
  };
}

/**
 * Signal store of the Machines view: registered machines with their
 * connection state, the workspaces and sessions each machine lists, and one
 * {@link reduceSessionEvent} state per opened remote session.
 *
 * Rules it keeps:
 *
 * - Machine state comes only from `machines:state` and machine RPC results,
 *   never from session state; a machine going offline marks its views
 *   `stale` and changes nothing else (design 3.4, 7).
 * - Events apply per session by (epoch, seq) through the reducer; a gap or a
 *   reconnect that left a view behind sends `machines:session.replay` with
 *   the reducer's `afterSeq`.
 * - Watch-only sessions (a snapshot attach) refuse send, stop and permission
 *   answers locally. A send refused with `SESSION_DRIVEN_ELSEWHERE`
 *   re-attaches to learn the holder (design 4.9 9d). Freedom is learned only
 *   by {@link openSession} again (Refresh); there is no timer.
 */
@Injectable({ providedIn: 'root' })
export class MachinesStore {
  private readonly api = inject(MachinesApi);
  private readonly feed = inject(MachinesFeed);

  private readonly _machines = signal<readonly RemoteMachine[]>([]);
  private readonly _loading = signal(false);
  private readonly _error = signal<MachinesError | null>(null);
  private readonly _workspaces = signal<
    ReadonlyMap<string, readonly RemoteMachineWorkspace[]>
  >(new Map());
  private readonly _sessions = signal<
    ReadonlyMap<
      string,
      ReadonlyMap<string, readonly RemoteMachineSessionSummary[]>
    >
  >(new Map());
  private readonly _views = signal<ReadonlyMap<string, SessionEntry>>(
    new Map(),
  );
  /** Latest attach/replay request per session; older answers are ignored. */
  private readonly requestTokens = new Map<string, number>();
  /** In-flight detach calls per session; a replacement open waits before attach. */
  private readonly pendingDetaches = new Map<string, Promise<void>>();
  private nextToken = 1;
  private listRequest = 0;
  private readonly workspaceRequests = new Map<string, number>();
  private readonly _securityFlow = signal<MachineSecurityFlowViewModel | null>(
    null,
  );
  private readonly _securityFocusIntent =
    signal<MachineSecurityFocusIntent | null>(null);
  private readonly _pendingTunnelCleanup = signal<
    ReadonlyMap<string, MachineSecurityCleanupViewModel>
  >(new Map());
  private storageFlight: {
    readonly generation: number;
    readonly targetKey: string;
    readonly promise: Promise<
      MachineSecurityOutcome<MachinesStoragePreflightResult>
    >;
  } | null = null;

  public readonly securityFlow = this._securityFlow.asReadonly();
  public readonly securityFocusIntent = this._securityFocusIntent.asReadonly();
  public readonly pendingTunnelCleanup =
    this._pendingTunnelCleanup.asReadonly();
  public readonly selectedMachineSecurity = computed(() => {
    const id = this._securityFlow()?.machineId;
    return id ? this.securityView(id) : null;
  });
  private readonly securityEditorPolicyChanged = computed(() => {
    const flow = this._securityFlow();
    return (
      flow?.kind === 'editor' &&
      flow.editor.effective?.effective.hostKey !==
        this.selectedMachineSecurity()?.effectiveProfile?.effective.hostKey
    );
  });
  public readonly securityEditorNeedsHostKey = computed(() => {
    const flow = this._securityFlow();
    return (
      flow?.kind === 'editor' &&
      (flow.hostKey.stale ||
        flow.hostKey.observation !== null ||
        this.securityEditorPolicyChanged())
    );
  });
  public readonly canApplySecurityProfile = computed(() => {
    const flow = this._securityFlow();
    if (
      flow?.kind !== 'editor' ||
      !flow.editor.changed ||
      !flow.editor.draft ||
      this.selectedMachineSecurity()?.revision == null ||
      flow.pending.length > 0
    )
      return false;
    if (!this.securityEditorNeedsHostKey()) return true;
    const { observation, stale, editorMatch, editorConfirmed } = flow.hostKey;
    if (stale || observation?.status !== 'observed') return false;
    switch (flow.editor.effective?.effective.hostKey) {
      case 'paste':
        return editorMatch === 'match';
      case 'confirm':
        return editorConfirmed === true;
      case 'auto-pin':
        return true;
      default:
        return false;
    }
  });

  public readonly machines: Signal<readonly RemoteMachine[]> =
    this._machines.asReadonly();
  public readonly loading = this._loading.asReadonly();
  public readonly error = this._error.asReadonly();

  public readonly connectedCount = computed(
    () => this._machines().filter((m) => m.state === 'connected').length,
  );

  /** Pending tool approvals across opened sessions, per machine. */
  public readonly pendingApprovalsByMachine = computed(() => {
    const counts = new Map<string, number>();
    for (const entry of this._views().values()) {
      const pending = entry.reducer.pendingPermissions.length;
      if (pending === 0) continue;
      counts.set(entry.machineId, (counts.get(entry.machineId) ?? 0) + pending);
    }
    return counts as ReadonlyMap<string, number>;
  });

  /** The waiting approval requests of opened sessions, per machine. */
  public readonly pendingApprovalRequestsByMachine = computed(() => {
    const byMachine = new Map<string, MachinePendingApproval[]>();
    for (const [key, entry] of this._views()) {
      const pending = entry.reducer.pendingPermissions;
      if (pending.length === 0) continue;
      const sessionId = key.slice(key.indexOf('\u0000') + 1);
      const list = byMachine.get(entry.machineId) ?? [];
      const mode = approvalMode(entry);
      for (const request of pending) list.push({ sessionId, request, mode });
      byMachine.set(entry.machineId, list);
    }
    return byMachine as ReadonlyMap<string, readonly MachinePendingApproval[]>;
  });

  public readonly pendingApprovalCount = computed(() => {
    let total = 0;
    for (const count of this.pendingApprovalsByMachine().values())
      total += count;
    return total;
  });

  public constructor() {
    const stopEvents = this.feed.onEvent((event) => this.onEvent(event));
    const stopState = this.feed.onState((state) => this.onState(state));
    inject(DestroyRef).onDestroy(() => {
      stopEvents();
      stopState();
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  public machine(machineId: string): Signal<RemoteMachine | null> {
    return computed(
      () => this._machines().find((m) => m.machineId === machineId) ?? null,
    );
  }

  public workspaces(
    machineId: string,
  ): Signal<readonly RemoteMachineWorkspace[]> {
    return computed(() => this._workspaces().get(machineId) ?? []);
  }

  /** Sessions grouped by workspace, in the worker's workspace order. */
  public sessionsByWorkspace(
    machineId: string,
  ): Signal<readonly RemoteWorkspaceSessions[]> {
    return computed(() => {
      const lists = this._sessions().get(machineId);
      return (this._workspaces().get(machineId) ?? []).map((workspace) => ({
        workspace,
        sessions: lists?.get(workspace.workspaceId) ?? [],
      }));
    });
  }

  public sessionView(
    machineId: string,
    sessionId: string,
  ): Signal<RemoteSessionView | null> {
    const key = sessionKey(machineId, sessionId);
    return computed(() => {
      const entry = this._views().get(key);
      if (entry === undefined) return null;
      const machine =
        this._machines().find((m) => m.machineId === machineId) ?? null;
      return this.toView(entry, machine);
    });
  }

  // -------------------------------------------------------------------------
  // Machines
  // -------------------------------------------------------------------------

  public async loadMachines(): Promise<void> {
    const request = ++this.listRequest;
    const atStart = this._machines();
    this._loading.set(true);
    // degradation-audit: reported - The current request exposes a refresh error through the store's error signal.
    const result = await this.api.list().catch(() => null);
    if (request !== this.listRequest) return;
    this._loading.set(false);
    if (!result) {
      this._error.set({ message: 'Could not refresh the machines list.' });
      return;
    }
    if (!result.isSuccess()) {
      this._error.set(toError(result));
      return;
    }
    this._error.set(null);
    const original = new Map(atStart.map((row) => [row.machineId, row]));
    const current = new Map(
      this._machines().map((row) => [row.machineId, row]),
    );
    const loaded = result.data.machines.map((summary) => {
      const latest = current.get(summary.machineId);
      current.delete(summary.machineId);
      const latestRevision = latest?.security?.revision;
      const loadedRevision = summary.security?.revision;
      if (
        latest &&
        latestRevision !== undefined &&
        (loadedRevision === undefined ||
          latestRevision > loadedRevision ||
          (latestRevision === loadedRevision &&
            original.get(summary.machineId) !== latest))
      )
        return latest;
      this.invalidateMachineChecks(
        summary.machineId,
        latestRevision,
        loadedRevision,
      );
      return latest?.reason !== undefined && latestRevision === loadedRevision
        ? { ...summary, reason: latest.reason }
        : summary;
    });
    // An Add result can populate a row while the older list snapshot is in flight.
    const added = [...current.values()].filter(
      (row) => !original.has(row.machineId),
    );
    this._machines.set([...loaded, ...added]);
  }

  public add(alias: string): Promise<MachinesOutcome<RemoteMachine>> {
    return this.machineCall(this.api.add(alias));
  }

  /** Compatibility entry point for the legacy pane until it supplies a prepared grant. */
  public async pair(
    machineId: string,
    code: string,
  ): Promise<MachinesOutcome<RemoteMachine>> {
    return this.compatiblePair(machineId, 'code', code);
  }

  public async pairViaSsh(
    machineId: string,
  ): Promise<MachinesOutcome<RemoteMachine>> {
    return this.compatiblePair(machineId, 'ssh');
  }

  private async compatiblePair(
    machineId: string,
    method: 'ssh' | 'code',
    code?: string,
  ): Promise<MachinesOutcome<RemoteMachine>> {
    if (this._securityFlow()?.machineId === machineId) {
      const outcome = await this.enroll(method, code);
      if (outcome.ok && outcome.value.status === 'paired') {
        return { ok: true, value: outcome.value.machine };
      }
      if (!outcome.ok && 'error' in outcome) return outcome;
    }
    return {
      ok: false,
      error: {
        message:
          'Prepare a current machine and workspace selection before pairing.',
      },
    };
  }

  public retry(machineId: string): Promise<MachinesOutcome<RemoteMachine>> {
    return this.machineCall(this.api.retry(machineId));
  }

  /** `Host` aliases from `~/.ssh/config`, for the add form's suggestions. */
  public async sshAliases(): Promise<MachinesOutcome<readonly string[]>> {
    const result = await this.api.sshAliases();
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    return { ok: true, value: result.data.aliases };
  }

  /** One readiness run; nothing is cached, "Check again" runs it anew. */
  public async readiness(
    machineId: string,
  ): Promise<MachinesOutcome<MachinesReadinessResult>> {
    const result = await this.api.readiness(machineId);
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    return { ok: true, value: result.data };
  }

  public async remove(machineId: string): Promise<MachinesOutcome> {
    const outcome = await this.removeWithProfile(machineId, 'standard');
    if (!outcome.ok)
      return 'error' in outcome
        ? outcome
        : {
            ok: false,
            error: { message: 'Refresh the machine before removing it.' },
          };
    return outcome.value.status === 'removed'
      ? { ok: true, value: undefined }
      : { ok: false, error: { message: 'Machine removal needs attention.' } };
  }

  public async removeWithProfile(
    machineId: string,
    mode: 'standard' | 'local-only',
  ): Promise<MachineSecurityOutcome<MachinesProfileRemoveResult>> {
    let machine = this._machines().find((row) => row.machineId === machineId);
    // A legacy list row can omit security, but the host requires a revision
    // for standard removal. Refresh the row before submitting the request.
    if (machine && !machine.security && mode === 'standard') {
      await this.loadMachines();
      machine = this._machines().find((row) => row.machineId === machineId);
    }
    if (!machine?.security) return BLOCKED_SECURITY;
    const flow = this._securityFlow();
    if (
      flow?.machineId === machineId &&
      (flow.draftCancelFailed || flow.pending.includes('draft-cancel'))
    )
      return BLOCKED_SECURITY;
    const revision = machine.security.revision;
    const result = await this.callSecurity(() =>
      this.api.remove({ machineId, revision, mode }),
    );
    if (!result.ok) return result;
    const value = result.value;
    if (value.status === 'cleanup-pending')
      this.trackCleanup(machine.alias, machineId, value.cleanup);
    if (value.status !== 'removed') return result;
    this.trackCleanup(machine.alias, machineId, value.tunnelCleanup);
    const current = this._securityFlow();
    if (
      current?.machineId === machineId &&
      !current.draftCancelFailed &&
      !current.pending.includes('draft-cancel')
    ) {
      this._securityFlow.set(null);
      this._securityFocusIntent.set(null);
    }
    this.forgetMachine(machineId);
    return result;
  }

  private forgetMachine(machineId: string): void {
    ++this.listRequest;
    this._loading.set(false);
    this._machines.update((list) =>
      list.filter((m) => m.machineId !== machineId),
    );
    this.workspaceRequests.delete(machineId);
    this._workspaces.update((map) => without(map, machineId));
    this._sessions.update((map) => without(map, machineId));
    this._views.update((views) => {
      const next = new Map(views);
      for (const [key, entry] of views) {
        if (entry.machineId === machineId) {
          next.delete(key);
          this.requestTokens.delete(key);
        }
      }
      return next;
    });
  }

  public machineSecurity(
    machineId: string,
  ): Signal<MachineSecurityViewModel | null> {
    return computed(() => this.securityView(machineId));
  }

  private securityView(machineId: string): MachineSecurityViewModel | null {
    const machine = this._machines().find((row) => row.machineId === machineId);
    if (!machine) return null;
    const security = machine.security;
    const profile = security?.profile ?? null;
    const effectiveProfile = profile && resolveMachineSecurityProfile(profile);
    const blocked =
      security &&
      (security.trust === 'changed' ||
        security.tunnel === 'cleanup-pending' ||
        (effectiveProfile &&
          (security.trust !== 'verified' ||
            (effectiveProfile.effective.tunnelKey === 'required' &&
              security.tunnel !== 'verified') ||
            (effectiveProfile.effective.tokenStorage === 'keyring-required' &&
              (security.keyring !== 'available' ||
                security.credentialStorage === 'plaintext')))));
    return {
      machine,
      profile,
      effectiveProfile,
      revision: security?.revision ?? null,
      hostTrust: security?.trust ?? null,
      fingerprint: security?.fingerprint ?? null,
      tunnelKey: security?.tunnel ?? null,
      cleanupOperationId: security?.cleanupOperationId ?? null,
      credentialStorage: security
        ? { protection: security.credentialStorage, keyring: security.keyring }
        : null,
      connectivity: blocked ? 'blocked' : machine.state,
      pairing: security?.pairing ?? null,
      currentGrant: this._workspaces().get(machineId) ?? null,
    };
  }

  public openSecurityFlow(input: MachineSecurityFlowInput): boolean {
    const machine = this._machines().find(
      (row) => row.machineId === input.machineId,
    );
    if (input.kind !== 'add' && !machine) return false;
    if (this._securityFlow()?.draft || this.cannotCloseSecurityFlow())
      return false;
    this._securityFocusIntent.set(null);
    const saved = machine?.security?.profile ?? null;
    this._securityFlow.set({
      kind: input.kind,
      generation: this.nextToken++,
      machineId: machine?.machineId ?? null,
      alias: machine?.alias ?? '',
      aliasLocked: input.kind !== 'add',
      draft: null,
      editor: editorModel(saved, saved),
      hostKey: emptyHostKey(),
      tunnel: { installed: null, cleanup: null, skipped: false },
      workspaces: { inventory: null, selection: null },
      storage: null,
      pairing: null,
      summary: null,
      pending: [],
      error: null,
    });
    return true;
  }

  public async closeSecurityFlow(): Promise<
    MachineSecurityOutcome<MachinesTunnelCleanupResult>
  > {
    const flow = this._securityFlow();
    if (this.cannotCloseSecurityFlow()) return BUSY_SECURITY;
    this._securityFocusIntent.set(null);
    if (!flow?.draft) {
      this._securityFlow.set(null);
      return { ok: true, value: { status: 'not-needed' } };
    }
    // Retire outstanding reads and installs while retaining the draft for retry.
    this.patchSecurityFlow({
      generation: this.nextToken++,
      pending: ['draft-cancel'],
    });
    // Host cancellation is serialized with installation and owns rollback,
    // including when the install result was never delivered to this renderer.
    const draft = draftRef(flow.draft);
    const result = await this.callSecurity(() => this.api.draftCancel(draft));
    if (result.ok) {
      this.trackCleanup(
        flow.alias,
        flow.machineId,
        result.value,
        this.ownedTunnelOperation(flow) ?? undefined,
      );
    }
    await this.loadMachines();
    if (result.ok) this._securityFlow.set(null);
    else this.patchSecurityFlow({ pending: [], draftCancelFailed: true });
    return result;
  }

  private cannotCloseSecurityFlow(): boolean {
    return (
      this._securityFlow()?.pending.some(
        (operation) =>
          operation === 'draft-create' ||
          operation === 'draft-update' ||
          operation === 'draft-save' ||
          operation === 'draft-cancel' ||
          operation === 'pairing' ||
          operation === 'profile-apply',
      ) ?? false
    );
  }

  public async prepareSecurityDraft(
    alias: string,
    profile: MachineSecurityProfile,
  ): Promise<MachineSecurityOutcome<MachineDraft>> {
    const flow = this._securityFlow();
    if (!flow) return STALE_SECURITY;
    if (flow.kind === 'editor' || flow.draftCancelFailed)
      return BLOCKED_SECURITY;
    if (flow.aliasLocked && alias !== flow.alias) return BLOCKED_SECURITY;
    if (
      flow.pending.some((operation) => !SECURITY_READ_OPERATIONS.has(operation))
    )
      return BUSY_SECURITY;
    const registered = this._machines().find((row) => row.alias === alias);
    if (
      flow.kind === 'add' &&
      registered &&
      registered.machineId !== flow.machineId
    )
      return BLOCKED_SECURITY;

    const previousDraft = flow.draft;
    if (previousDraft) {
      if (
        previousDraft.alias === alias &&
        !hasProfileChange(previousDraft.profile, profile)
      ) {
        if (!isPreparedDraft(flow)) {
          this.invalidateSecurityChecks({
            alias,
            editor: editorModel(flow.editor.saved, profile),
          });
        }
        return { ok: true, value: previousDraft };
      }
      const rolledBack = await this.rollbackSecurityTunnel();
      if (!rolledBack.ok) return rolledBack;
      if (rolledBack.value.status === 'pending') return BLOCKED_SECURITY;
      if (this._securityFlow()?.generation !== flow.generation)
        return STALE_SECURITY;
    }

    this.invalidateSecurityChecks({
      alias,
      editor: editorModel(flow.editor.saved, profile),
      workspaces: { inventory: null, selection: null },
      pairing: null,
      summary: null,
    });
    const operation = previousDraft ? 'draft-update' : 'draft-create';
    return this.runSecurity(
      operation,
      () =>
        previousDraft
          ? this.api.draftUpdate({ ...draftRef(previousDraft), alias, profile })
          : this.api.draftCreate({
              alias,
              profile,
              ...(flow.machineId ? { machineId: flow.machineId } : {}),
            }),
      (draft) => ({ draft, machineId: draft.machineId ?? null }),
      (draft) =>
        draft.alias === alias &&
        !hasProfileChange(draft.profile, profile) &&
        (previousDraft
          ? draft.draftId === previousDraft.draftId &&
            draft.revision > previousDraft.revision &&
            (!flow.aliasLocked || draft.machineId === previousDraft.machineId)
          : draft.machineId === (flow.machineId ?? undefined)),
    );
  }

  public async saveSecurityDraft(): Promise<
    MachineSecurityOutcome<MachinesDraftSaveResult>
  > {
    const flow = this._securityFlow();
    if (!isPreparedDraft(flow)) return STALE_SECURITY;
    if (flow.pending.length) return BUSY_SECURITY;
    if (flow.tunnel.cleanup?.status === 'pending') return BLOCKED_SECURITY;
    const ref = draftRef(flow.draft);
    const result = await this.runSecurity(
      'draft-save',
      () => this.api.draftSave(ref),
      (value, current) =>
        value.status === 'saved'
          ? {
              draft: value.draft,
              machineId: value.draft.machineId ?? null,
              storage: null,
              tunnel: { ...current.tunnel, installed: null },
            }
          : {},
      (value) =>
        value.status !== 'saved' ||
        (value.draft.draftId === ref.draftId &&
          value.draft.revision > ref.revision &&
          !!value.draft.machineId &&
          (!flow.machineId || value.draft.machineId === flow.machineId)),
    );
    if (result.ok && result.value.status === 'saved') await this.loadMachines();
    return this._securityFlow()?.generation === flow.generation
      ? result
      : STALE_SECURITY;
  }

  public setSecurityProfile(profile: MachineSecurityProfile): void {
    const flow = this._securityFlow();
    if (flow?.kind !== 'editor' || this.cannotCloseSecurityFlow()) return;
    this.invalidateSecurityChecks({
      editor: editorModel(flow.editor.saved, profile),
      hostKey: { ...this.retiredEditorHostKey(flow), expectedFingerprint: '' },
    });
  }

  public setExpectedFingerprint(expectedFingerprint: string): void {
    const flow = this._securityFlow();
    if (!flow || flow.hostKey.expectedFingerprint === expectedFingerprint)
      return;
    if (
      flow.pending.some(
        (operation) =>
          operation !== 'host-key-observe' && operation !== 'host-key-confirm',
      )
    )
      return;
    if (flow.kind === 'editor') {
      this.invalidateSecurityChecks({
        editor: { ...flow.editor, applyResult: null },
        hostKey: { ...this.retiredEditorHostKey(flow), expectedFingerprint },
      });
      return;
    }
    this.invalidateSecurityChecks({
      hostKey: {
        ...flow.hostKey,
        expectedFingerprint,
        confirmation: null,
        editorMatch: 'unchecked',
        stale: !!flow.hostKey.observation || flow.pending.length > 0,
      },
    });
  }

  public observeSecurityHostKey(): Promise<
    MachineSecurityOutcome<MachinesHostKeyObserveResult>
  > {
    const flow = this._securityFlow();
    const target = this.securityTarget();
    if (!flow || !target) return Promise.resolve(STALE_SECURITY);
    if (
      flow.pending.some(
        (operation) =>
          operation !== 'host-key-observe' && operation !== 'host-key-confirm',
      )
    ) {
      return Promise.resolve(BUSY_SECURITY);
    }
    const params =
      'draftId' in target ||
      !this.securityEditorPolicyChanged() ||
      !flow.editor.draft
        ? target
        : { ...target, proposedProfile: flow.editor.draft };
    this.invalidateSecurityChecks(
      flow.kind === 'editor'
        ? {
            editor: { ...flow.editor, applyResult: null },
            hostKey: { ...this.retiredEditorHostKey(flow), stale: true },
          }
        : {
            hostKey: {
              ...emptyHostKey(),
              expectedFingerprint: flow.hostKey.expectedFingerprint,
            },
          },
    );
    return this.runSecurity(
      'host-key-observe',
      () => this.api.hostKeyObserve(params),
      (observation, current) => ({
        hostKey: { ...current.hostKey, observation, stale: false },
      }),
      undefined,
      () => this.matchesSecurityTarget(target),
    );
  }

  public confirmSecurityHostKey(): Promise<
    MachineSecurityOutcome<MachinesHostKeyConfirmResult>
  > {
    const flow = this._securityFlow();
    const target = this.securityTarget();
    const observation = flow?.hostKey.observation;
    if (
      !flow ||
      flow.kind === 'editor' ||
      !target ||
      flow.hostKey.stale ||
      observation?.status !== 'observed'
    )
      return Promise.resolve(BLOCKED_SECURITY);
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    const needsPaste = flow.editor.effective?.effective.hostKey === 'paste';
    const expected = flow.hostKey.expectedFingerprint.trim();
    if (needsPaste && expected === '') return Promise.resolve(BLOCKED_SECURITY);
    return this.runSecurity(
      'host-key-confirm',
      () =>
        this.api.hostKeyConfirm({
          target,
          observationId: observation.observationId,
          ...(needsPaste ? { expectedFingerprint: expected } : {}),
        }),
      (confirmation, current) => ({
        hostKey: { ...current.hostKey, confirmation, stale: false },
      }),
    );
  }

  public installSecurityTunnel(
    operationId?: string,
  ): Promise<MachineSecurityOutcome<MachinesTunnelInstallResult>> {
    const flow = this._securityFlow();
    if (!isPreparedDraft(flow)) return Promise.resolve(STALE_SECURITY);
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    if (
      flow.tunnel.installed?.status === 'verified' ||
      (flow.tunnel.cleanup?.status === 'pending' &&
        flow.tunnel.cleanup.operationId !== operationId) ||
      this.selectedMachineSecurity()?.tunnelKey === 'verified'
    )
      return Promise.resolve(BLOCKED_SECURITY);
    const draft = draftRef(flow.draft);
    return this.runSecurity(
      'tunnel-install',
      () =>
        this.api.tunnelInstall({
          ...draft,
          ...(operationId ? { operationId } : {}),
        }),
      (installed, current) => {
        const cleanup =
          installed.status === 'failed' ? installed.cleanup : null;
        if (cleanup)
          this.trackCleanup(
            current.alias,
            current.machineId,
            cleanup,
            operationId,
          );
        if (installed.status === 'verified') {
          this.trackCleanup(
            current.alias,
            current.machineId,
            { status: 'not-needed' },
            operationId,
          );
        }
        if (installed.status === 'failed') {
          this.setSecurityFocus(
            current,
            cleanup?.status === 'pending' ? 'retry-cleanup' : 'retry-install',
          );
        }
        return {
          tunnel: { installed, cleanup, skipped: false },
          workspaces: { inventory: null, selection: null },
          storage: null,
        };
      },
    );
  }

  public skipSecurityTunnel(): boolean {
    const flow = this._securityFlow();
    if (
      !flow ||
      flow.pending.length ||
      flow.tunnel.installed?.status === 'verified' ||
      flow.tunnel.cleanup?.status === 'pending' ||
      flow.editor.effective?.effective.tunnelKey === 'required'
    )
      return false;
    if (this.selectedMachineSecurity()?.tunnelKey === 'verified') return true;
    this.patchSecurityFlow({ tunnel: { ...flow.tunnel, skipped: true } });
    return true;
  }

  public rollbackSecurityTunnel(): Promise<
    MachineSecurityOutcome<MachinesTunnelCleanupResult>
  > {
    const flow = this._securityFlow();
    if (!flow) return Promise.resolve(STALE_SECURITY);
    if (
      flow.pending.some((operation) => !SECURITY_READ_OPERATIONS.has(operation))
    ) {
      return Promise.resolve(BUSY_SECURITY);
    }
    const operationId = this.ownedTunnelOperation(flow);
    if (!flow.draft || !operationId)
      return Promise.resolve({ ok: true, value: { status: 'not-needed' } });
    return this.cleanupSecurityTunnel({
      target: draftRef(flow.draft),
      operationId,
    });
  }

  private ownedTunnelOperation(
    flow: MachineSecurityFlowViewModel,
  ): string | null {
    const { installed, cleanup } = flow.tunnel;
    if (cleanup?.status === 'pending') return cleanup.operationId;
    return installed?.status === 'verified' ? installed.operationId : null;
  }

  public cleanupSecurityTunnel(
    params: MachinesTunnelCleanupParams,
  ): Promise<MachineSecurityOutcome<MachinesTunnelCleanupResult>> {
    const { target, operationId } = params;
    const tracked = this._pendingTunnelCleanup().get(operationId);
    if ('orphaned' in target) {
      return tracked?.machineId !== target.machineId
        ? Promise.resolve(STALE_SECURITY)
        : this.retryOrphanedCleanup(params, tracked);
    }
    const flow = this._securityFlow();
    if (!flow) return Promise.resolve(STALE_SECURITY);
    const selected = this.selectedMachineSecurity();
    const matches =
      'machineId' in target
        ? selected?.machine.machineId === target.machineId &&
          selected.revision === target.revision &&
          selected.cleanupOperationId === operationId
        : this.matchesSecurityTarget(target) &&
          this.ownedTunnelOperation(flow) === operationId;
    if (!matches) {
      return Promise.resolve(STALE_SECURITY);
    }
    if (
      flow.pending.some((operation) => !SECURITY_READ_OPERATIONS.has(operation))
    ) {
      return Promise.resolve(BUSY_SECURITY);
    }
    const machineId = 'machineId' in target ? target.machineId : flow.machineId;
    return this.runSecurity(
      'tunnel-cleanup',
      async () => {
        const result = await this.api.tunnelCleanup(params);
        if (result.isSuccess()) {
          this.trackCleanup(
            tracked?.alias ?? flow.alias,
            machineId,
            result.data,
            operationId,
          );
        }
        return result;
      },
      (cleanup, current) => {
        if (cleanup.status === 'pending')
          this.setSecurityFocus(current, 'retry-cleanup');
        return {
          tunnel: { installed: null, cleanup, skipped: false },
          workspaces: { inventory: null, selection: null },
          storage: null,
        };
      },
    );
  }

  private async retryOrphanedCleanup(
    params: MachinesTunnelCleanupParams,
    tracked: MachineSecurityCleanupViewModel,
  ): Promise<MachineSecurityOutcome<MachinesTunnelCleanupResult>> {
    const result = await this.callSecurity(() =>
      this.api.tunnelCleanup(params),
    );
    if (result.ok)
      this.trackCleanup(
        tracked.alias,
        tracked.machineId,
        result.value,
        params.operationId,
      );
    return result;
  }

  public loadSecurityInventory(): Promise<
    MachineSecurityOutcome<MachinesInventoryResult>
  > {
    const flow = this._securityFlow();
    if (!isPreparedDraft(flow)) return Promise.resolve(STALE_SECURITY);
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    const ref = draftRef(flow.draft);
    this.patchSecurityFlow({
      workspaces: { inventory: null, selection: null },
    });
    return this.runSecurity(
      'inventory',
      () => this.api.inventory(ref),
      (inventory) => ({ workspaces: { inventory, selection: null } }),
      (inventory) =>
        inventory.draftId === ref.draftId &&
        inventory.revision === ref.revision,
    );
  }

  public setSecurityWorkspaceSelection(
    selection: MachinePairingSelection | null,
  ): boolean {
    const flow = this._securityFlow();
    if (!flow || flow.pending.length) return false;
    const inventory = flow.workspaces.inventory;
    if (selection) {
      const available = inventory?.status === 'available' ? inventory : null;
      const ids = new Set(selection.workspaceIds);
      if (!ids.size || ids.size !== selection.workspaceIds.length) return false;
      if (
        available &&
        [...ids].some(
          (id) => !available.workspaces.some((row) => row.workspaceId === id),
        )
      )
        return false;
      if (
        selection.mode === 'all' &&
        (!available ||
          selection.inventoryId !== available.inventoryId ||
          ids.size !== available.workspaces.length ||
          flow.editor.effective?.effective.workspaceScope !== 'all-allowed')
      )
        return false;
    }
    this.patchSecurityFlow({
      workspaces: { ...flow.workspaces, selection },
      pairing: null,
    });
    return true;
  }

  public checkSecurityStorage(): Promise<
    MachineSecurityOutcome<MachinesStoragePreflightResult>
  > {
    const flow = this._securityFlow();
    const target = this.securityTarget();
    if (!flow || !target) return Promise.resolve(STALE_SECURITY);
    const revision = this.selectedMachineSecurity()?.revision;
    const targetKey = JSON.stringify([
      this.securityTargetKey(target),
      revision,
    ]);
    const flight = this.storageFlight;
    if (
      flight?.generation === flow.generation &&
      flight.targetKey === targetKey
    )
      return flight.promise;
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    this._securityFocusIntent.set(null);
    this.patchSecurityFlow({ storage: null });
    const promise = this.runSecurity(
      'storage',
      () => this.api.storagePreflight(target),
      (storage, current) => {
        this.setSecurityFocus(current, 'storage-result');
        return { storage };
      },
      undefined,
      () =>
        this.matchesSecurityTarget(target) &&
        this.selectedMachineSecurity()?.revision === revision,
    ).finally(() => {
      if (this.storageFlight?.promise === promise) this.storageFlight = null;
    });
    this.storageFlight = { generation: flow.generation, targetKey, promise };
    return promise;
  }

  public consumeSecurityFocus(intent: MachineSecurityFocusIntent): boolean {
    if (this._securityFocusIntent() !== intent) return false;
    this._securityFocusIntent.set(null);
    return (
      this._securityFlow()?.generation === intent.generation &&
      this._securityFlow()?.machineId === intent.machineId
    );
  }

  public enroll(
    method: 'ssh' | 'code',
    code?: string,
    acknowledgePlaintext = false,
  ): Promise<MachineSecurityOutcome<MachinesProfilePairResult>> {
    const flow = this._securityFlow();
    const security = this.selectedMachineSecurity();
    const selection = flow?.workspaces.selection;
    if (
      !flow?.machineId ||
      !security ||
      security.revision === null ||
      !selection ||
      (flow.draft && !isPreparedDraft(flow))
    )
      return Promise.resolve(BLOCKED_SECURITY);
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    if (
      security.tunnelKey === 'cleanup-pending' ||
      flow.tunnel.cleanup?.status === 'pending' ||
      !flow.storage ||
      flow.storage.decision === 'blocked' ||
      (flow.storage.decision === 'acknowledgement-required' &&
        !acknowledgePlaintext) ||
      (method === 'code' && !code)
    )
      return Promise.resolve(BLOCKED_SECURITY);
    const params = {
      machineId: flow.machineId,
      revision: security.revision,
      selection,
      ...(flow.draft ? { draft: draftRef(flow.draft) } : {}),
      ...(acknowledgePlaintext ? { acknowledgePlaintext } : {}),
    };
    return this.runSecurity(
      'pairing',
      () =>
        method === 'code' && code
          ? this.api.pair({ ...params, code })
          : this.api.pairViaSsh(params),
      (pairing, current) => {
        const summary =
          pairing.status === 'paired'
            ? this.upsertMachine(pairing.machine)
            : null;
        if (summary) {
          this._workspaces.update((rows) => without(rows, summary.machineId));
          void this.loadWorkspaces(summary.machineId);
        }
        return {
          pairing,
          summary,
          workspaces:
            pairing.status === 'inventory-changed'
              ? { inventory: null, selection: null }
              : current.workspaces,
        };
      },
      // Pairing itself publishes a revision before returning. Keep the outcome
      // for this request and let upsertMachine preserve any newer row.
      (pairing) =>
        pairing.status !== 'paired' ||
        (pairing.machine.machineId === params.machineId &&
          !!pairing.machine.security &&
          pairing.machine.security.revision >= params.revision),
      () => {
        const current = this._securityFlow();
        return (
          current?.machineId === params.machineId &&
          current.draft?.draftId === params.draft?.draftId &&
          current.draft?.revision === params.draft?.revision
        );
      },
    );
  }

  public checkEditorFingerprint(): boolean {
    const flow = this._securityFlow();
    if (flow?.kind !== 'editor' || flow.pending.length) return false;
    const { observation, expectedFingerprint, stale } = flow.hostKey;
    if (
      stale ||
      observation?.status !== 'observed' ||
      !expectedFingerprint.trim()
    )
      return false;
    const match = expectedFingerprint.trim() === observation.fingerprint;
    this.patchSecurityFlow({
      hostKey: {
        ...flow.hostKey,
        editorMatch: match ? 'match' : 'mismatch',
        stale: false,
      },
    });
    return match;
  }

  public confirmEditorFingerprint(): boolean {
    const flow = this._securityFlow();
    if (
      flow?.kind !== 'editor' ||
      flow.pending.length ||
      flow.editor.effective?.effective.hostKey !== 'confirm' ||
      flow.hostKey.stale ||
      flow.hostKey.observation?.status !== 'observed'
    )
      return false;
    this.patchSecurityFlow({
      hostKey: { ...flow.hostKey, editorConfirmed: true },
    });
    return true;
  }

  public applySecurityProfile(): Promise<
    MachineSecurityOutcome<MachinesProfileApplyResult>
  > {
    const flow = this._securityFlow();
    const security = this.selectedMachineSecurity();
    const profile = flow?.editor.draft;
    if (
      !flow ||
      flow.kind !== 'editor' ||
      !flow.machineId ||
      !profile ||
      !flow.editor.changed ||
      security?.revision == null
    )
      return Promise.resolve(BLOCKED_SECURITY);
    if (flow.pending.length) return Promise.resolve(BUSY_SECURITY);
    if (!this.canApplySecurityProfile())
      return Promise.resolve(BLOCKED_SECURITY);
    const { observation, expectedFingerprint } = flow.hostKey;
    const observationId =
      observation?.status === 'observed'
        ? observation.observationId
        : undefined;
    const paste = flow.editor.effective?.effective.hostKey === 'paste';
    const machineId = flow.machineId;
    const revision = security.revision;
    return this.runSecurity(
      'profile-apply',
      () =>
        this.api.profileApply({
          machineId,
          revision,
          profile,
          ...(observationId !== undefined ? { observationId } : {}),
          ...(paste && observationId !== undefined
            ? { expectedFingerprint: expectedFingerprint.trim() }
            : {}),
        }),
      (applyResult, current) => {
        if (applyResult.status === 'applied')
          this.upsertMachine(applyResult.machine);
        const editor =
          applyResult.status === 'applied'
            ? editorModel(profile, profile)
            : current.editor;
        const retire =
          applyResult.status === 'fingerprint-mismatch' ||
          applyResult.status === 'stale' ||
          (applyResult.status === 'trust-required' &&
            observationId !== undefined);
        return {
          editor: { ...editor, applyResult },
          ...(retire
            ? {
                hostKey: { ...this.retiredEditorHostKey(current), stale: true },
              }
            : applyResult.status === 'applied'
              ? { hostKey: emptyHostKey() }
              : {}),
        };
      },
      (result) =>
        result.status !== 'applied' ||
        this.matchesMachineResult(result.machine, machineId),
    );
  }

  private retiredEditorHostKey(
    flow: MachineSecurityFlowViewModel,
  ): MachineSecurityFlowViewModel['hostKey'] {
    return {
      ...emptyHostKey(),
      expectedFingerprint: flow.hostKey.expectedFingerprint,
      stale:
        flow.hostKey.stale ||
        flow.hostKey.observation !== null ||
        flow.pending.includes('host-key-observe'),
    };
  }

  private matchesMachineResult(
    machine: MachineSummary,
    machineId: string,
  ): boolean {
    const latest = this.selectedMachineSecurity()?.revision;
    return (
      machine.machineId === machineId &&
      !!machine.security &&
      (latest == null || machine.security.revision >= latest)
    );
  }

  private securityTarget(): MachinesHostKeyObserveParams | null {
    const flow = this._securityFlow();
    if (flow?.draft) return isPreparedDraft(flow) ? draftRef(flow.draft) : null;
    const selected = this.selectedMachineSecurity();
    return selected?.revision != null
      ? { machineId: selected.machine.machineId, revision: selected.revision }
      : null;
  }

  private securityTargetKey(target: MachinesHostKeyObserveParams): string {
    return JSON.stringify(
      'draftId' in target
        ? ['draft', target.draftId, target.revision]
        : ['machine', target.machineId, target.revision],
    );
  }

  private matchesSecurityTarget(target: MachinesHostKeyObserveParams): boolean {
    const current = this.securityTarget();
    return (
      current !== null &&
      this.securityTargetKey(target) === this.securityTargetKey(current)
    );
  }

  private invalidateSecurityChecks(
    patch: Partial<MachineSecurityFlowViewModel>,
  ): void {
    this._securityFocusIntent.set(null);
    this.patchSecurityFlow({
      generation: this.nextToken++,
      hostKey: emptyHostKey(),
      storage: null,
      pending: [],
      error: null,
      ...patch,
    });
  }

  private patchSecurityFlow(
    patch: Partial<MachineSecurityFlowViewModel>,
  ): void {
    this._securityFlow.update((current) => current && { ...current, ...patch });
  }

  private setSecurityFocus(
    flow: MachineSecurityFlowViewModel,
    target: MachineSecurityFocusIntent['target'],
  ): void {
    this._securityFocusIntent.set({
      machineId: flow.machineId,
      generation: flow.generation,
      operationId: this.nextToken++,
      target,
    });
  }

  private trackCleanup(
    alias: string,
    machineId: string | null,
    outcome: MachinesTunnelCleanupResult,
    previousId?: string,
  ): void {
    this._pendingTunnelCleanup.update((current) => {
      const next = new Map(current);
      if (previousId) next.delete(previousId);
      if (outcome.status === 'pending')
        next.set(outcome.operationId, { alias, machineId, outcome });
      return next;
    });
  }

  private async callSecurity<T>(
    request: () => Promise<RpcResult<T>>,
  ): Promise<MachineSecurityOutcome<T>> {
    try {
      const result = await request();
      if (result.isSuccess()) return { ok: true, value: result.data };
      return {
        ok: false,
        error: {
          message: 'The machine security request failed.',
          ...(result.errorCode !== undefined ? { code: result.errorCode } : {}),
        },
      };
    } catch {
      return {
        ok: false,
        error: { message: 'The machine security request failed.' },
      };
    }
  }

  private async runSecurity<T>(
    operation: MachineSecurityOperation,
    request: () => Promise<RpcResult<T>>,
    settle: (
      value: T,
      current: MachineSecurityFlowViewModel,
    ) => Partial<MachineSecurityFlowViewModel>,
    accept?: (value: T) => boolean,
    isCurrent?: () => boolean,
  ): Promise<MachineSecurityOutcome<T>> {
    const flow = this._securityFlow();
    if (!flow) return STALE_SECURITY;
    if (flow.draftCancelFailed) return BLOCKED_SECURITY;
    if (
      flow.pending.includes('draft-cancel') ||
      flow.pending.includes(operation)
    )
      return BUSY_SECURITY;
    this.patchSecurityFlow({
      pending: [...flow.pending, operation],
      error: null,
    });
    const result = await this.callSecurity(request);
    const current = this._securityFlow();
    if (!current || current.generation !== flow.generation)
      return STALE_SECURITY;
    const pending = current.pending.filter((entry) => entry !== operation);
    if (
      (isCurrent && !isCurrent()) ||
      (result.ok && accept && !accept(result.value))
    ) {
      this.patchSecurityFlow({ pending });
      return STALE_SECURITY;
    }
    const patch = result.ok
      ? settle(result.value, current)
      : {
          error: 'error' in result ? result.error : null,
        };
    this.patchSecurityFlow({ ...patch, pending });
    return result;
  }

  public async loadWorkspaces(machineId: string): Promise<MachinesOutcome> {
    const token = this.nextToken++;
    this.workspaceRequests.set(machineId, token);
    const result = await this.api.workspaces(machineId);
    if (this.workspaceRequests.get(machineId) !== token)
      return { ok: false, refused: 'not-open' };
    this.workspaceRequests.delete(machineId);
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    this._workspaces.update((map) =>
      new Map(map).set(machineId, result.data.workspaces),
    );
    return { ok: true, value: undefined };
  }

  public async loadSessions(
    machineId: string,
    workspaceId: string,
  ): Promise<MachinesOutcome> {
    const result = await this.api.sessions(machineId, workspaceId);
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    this._sessions.update((map) => {
      const lists = new Map(map.get(machineId) ?? []);
      lists.set(workspaceId, result.data.sessions);
      return new Map(map).set(machineId, lists);
    });
    return { ok: true, value: undefined };
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  /**
   * Attach to a session, or re-check it (the 4.9 "Refresh"). A cached view
   * stays visible until the answer arrives.
   */
  public async openSession(
    machineId: string,
    sessionId: string,
  ): Promise<MachinesOutcome> {
    const key = sessionKey(machineId, sessionId);
    const existing = this._views().get(key);
    this.setEntry(key, {
      machineId,
      reducer: existing?.reducer ?? initialSessionEventState(sessionId),
      lockUnavailable: existing?.lockUnavailable ?? false,
      error: null,
    });
    this.dispatch(key, { kind: 'attach-started' });
    const token = this.issueToken(key);
    const pendingDetach = this.pendingDetaches.get(key);
    if (pendingDetach !== undefined) {
      await pendingDetach;
      if (this.requestTokens.get(key) !== token) {
        return { ok: true, value: undefined };
      }
    }
    const result = await this.api.attach(machineId, sessionId);
    if (this.requestTokens.get(key) !== token)
      return { ok: true, value: undefined };
    return this.settleAttach(key, result);
  }

  public async closeSession(
    machineId: string,
    sessionId: string,
  ): Promise<MachinesOutcome> {
    const key = sessionKey(machineId, sessionId);
    this._views.update((views) => without(views, key));
    this.requestTokens.delete(key);
    const detachCall = this.api.detach(machineId, sessionId);
    const tracked = detachCall.then(
      () => undefined,
      () => undefined,
    );
    this.pendingDetaches.set(key, tracked);
    try {
      const result = await detachCall;
      return result.isSuccess()
        ? { ok: true, value: undefined }
        : { ok: false, error: toError(result) };
    } finally {
      if (this.pendingDetaches.get(key) === tracked) {
        this.pendingDetaches.delete(key);
      }
    }
  }

  /** Start a session on a workspace and open it. */
  public async startSession(
    machineId: string,
    workspaceId: string,
    prompt: string,
    name?: string,
  ): Promise<MachinesOutcome<string>> {
    if (!this.isConnected(machineId))
      return { ok: false, refused: 'not-connected' };
    const result = await this.api.start({
      machineId,
      workspaceId,
      prompt,
      ...(name !== undefined ? { name } : {}),
    });
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    const sessionId = result.data.sessionId;
    void this.openSession(machineId, sessionId);
    return { ok: true, value: sessionId };
  }

  public async sendPrompt(
    machineId: string,
    sessionId: string,
    prompt: string,
  ): Promise<MachinesOutcome> {
    const refusal = this.refusal(machineId, sessionId);
    if (refusal !== null) return { ok: false, refused: refusal };
    const result = await this.api.continue(machineId, sessionId, prompt);
    if (result.isSuccess()) return { ok: true, value: undefined };
    const error = toError(result);
    this.onSessionError(machineId, sessionId, error);
    return { ok: false, error };
  }

  public async stopSession(
    machineId: string,
    sessionId: string,
  ): Promise<MachinesOutcome> {
    const refusal = this.refusal(machineId, sessionId);
    if (refusal !== null) return { ok: false, refused: refusal };
    const result = await this.api.stop(machineId, sessionId);
    if (result.isSuccess()) return { ok: true, value: undefined };
    const error = toError(result);
    this.onSessionError(machineId, sessionId, error);
    return { ok: false, error };
  }

  public async respondPermission(
    machineId: string,
    sessionId: string,
    requestId: string,
    decision: 'allow' | 'deny',
  ): Promise<MachinesOutcome> {
    const refusal = this.refusal(machineId, sessionId);
    if (refusal !== null) return { ok: false, refused: refusal };
    const result = await this.api.respondPermission({
      machineId,
      sessionId,
      requestId,
      decision,
    });
    if (result.isSuccess()) return { ok: true, value: undefined };
    const error = toError(result);
    this.onSessionError(machineId, sessionId, error);
    return { ok: false, error };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private async machineCall(
    call: Promise<RpcResult<{ readonly machine: MachineSummary }>>,
  ): Promise<MachinesOutcome<RemoteMachine>> {
    const result = await call;
    if (!result.isSuccess()) return { ok: false, error: toError(result) };
    const machine = result.data.machine;
    return { ok: true, value: this.upsertMachine(machine) };
  }

  private upsertMachine(machine: MachineSummary): RemoteMachine {
    const current = this._machines().find(
      (row) => row.machineId === machine.machineId,
    );
    if (
      current?.security &&
      (!machine.security ||
        machine.security.revision < current.security.revision)
    ) {
      return current;
    }
    this.invalidateMachineChecks(
      machine.machineId,
      current?.security?.revision,
      machine.security?.revision,
    );
    this._machines.update((list) =>
      current
        ? list.map((row) =>
            row.machineId === machine.machineId ? machine : row,
          )
        : [...list, machine],
    );
    return machine;
  }

  private invalidateMachineChecks(
    machineId: string,
    previous?: number,
    revision?: number,
  ): void {
    const flow = this._securityFlow();
    if (!flow || flow.machineId !== machineId || previous === revision) return;
    if (this._securityFocusIntent()?.target === 'storage-result')
      this._securityFocusIntent.set(null);
    this.patchSecurityFlow({
      storage: null,
      ...(flow.draft
        ? {}
        : {
            hostKey: {
              ...emptyHostKey(),
              expectedFingerprint: flow.hostKey.expectedFingerprint,
              stale: flow.hostKey.stale || !!flow.hostKey.observation,
            },
          }),
    });
  }

  private onState(push: MachinesStatePayload): void {
    const previous = this._machines().find(
      (m) => m.machineId === push.machineId,
    );
    // A push for a machine the list does not have yet waits for the list.
    if (previous === undefined) return;
    const staleSecurity =
      push.security &&
      previous.security &&
      push.security.revision < previous.security.revision;
    const security = staleSecurity
      ? previous.security
      : (push.security ?? previous.security);
    this.invalidateMachineChecks(
      push.machineId,
      previous.security?.revision,
      security?.revision,
    );
    const next: RemoteMachine = {
      machineId: previous.machineId,
      alias: previous.alias,
      displayName: previous.displayName,
      state: push.state,
      ...(security ? { security } : {}),
      ...(push.nextRetryAt !== undefined
        ? { nextRetryAt: push.nextRetryAt }
        : {}),
      ...((push.versions ?? previous.versions) !== undefined
        ? { versions: push.versions ?? previous.versions }
        : {}),
      ...((push.lastSeenAt ?? previous.lastSeenAt) !== undefined
        ? { lastSeenAt: push.lastSeenAt ?? previous.lastSeenAt }
        : {}),
      ...(push.reason !== undefined ? { reason: push.reason } : {}),
    };
    this._machines.update((list) =>
      list.map((m) => (m.machineId === push.machineId ? next : m)),
    );

    if (push.state !== 'connected') return;
    const reattachFailed = push.reason === 'session-reattach-failed';
    const reconnected = previous.state !== 'connected';
    if (!reconnected && !reattachFailed) return;
    for (const [key, entry] of this._views()) {
      if (entry.machineId !== push.machineId) continue;
      if (
        entry.reducer.mode === 'detached' ||
        entry.reducer.mode === 'attaching'
      ) {
        // The last attach failed or was still in flight before reconnect
        // (often: opened while offline). Attach once per reconnect; a failed
        // attach while connected waits for Refresh or the next reconnect, so no
        // push can start a retry loop.
        if (reconnected) {
          void this.openSession(entry.machineId, entry.reducer.sessionId);
        }
        continue;
      }
      this.dispatch(key, { kind: 'connected', force: reattachFailed });
    }
  }

  private onEvent(event: MachinesEventPayload): void {
    const key = sessionKey(event.machineId, event.sessionId);
    if (!this._views().has(key) || this.pendingDetaches.has(key)) return;
    this.dispatch(key, { kind: 'event', event });
  }

  /** Apply one action and send the replay it asks for. */
  private dispatch(key: string, action: SessionEventAction): void {
    const entry = this._views().get(key);
    if (entry === undefined) return;
    const step = reduceSessionEvent(entry.reducer, action);
    if (step.state !== entry.reducer) {
      this.setEntry(key, { ...entry, reducer: step.state });
    }
    if (step.replay !== null) {
      void this.runReplay(key, entry.machineId, step.replay.afterSeq);
    }
  }

  private async runReplay(
    key: string,
    machineId: string,
    afterSeq: number,
  ): Promise<void> {
    const entry = this._views().get(key);
    if (entry === undefined) return;
    const token = this.issueToken(key);
    const result = await this.api.replay(
      machineId,
      entry.reducer.sessionId,
      afterSeq,
    );
    if (this.requestTokens.get(key) !== token) return;
    if (result.isSuccess()) {
      this.settleAttach(key, result);
      return;
    }
    this.dispatch(key, { kind: 'replay-failed' });
    this.patchEntry(key, { error: toError(result) });
  }

  private settleAttach(
    key: string,
    result: RpcResult<MachinesSessionAttachResult>,
  ): MachinesOutcome {
    if (!result.isSuccess()) {
      const error = toError(result);
      const lockUnavailable =
        error.code !== undefined && LOCK_UNAVAILABLE_CODES.has(error.code);
      // Keep any cached transcript so the view can show the failure next to
      // it; a later Refresh attaches again.
      this.dispatch(key, { kind: 'attach-failed' });
      this.patchEntry(key, { error, lockUnavailable });
      return { ok: false, error };
    }
    this.dispatch(key, { kind: 'attach-succeeded', result: result.data });
    this.patchEntry(key, { error: null, lockUnavailable: false });
    return { ok: true, value: undefined };
  }

  private onSessionError(
    machineId: string,
    sessionId: string,
    error: MachinesError,
  ): void {
    const key = sessionKey(machineId, sessionId);
    if (!this._views().has(key)) return;
    if (error.code === 'SESSION_DRIVEN_ELSEWHERE') {
      // Another process won the lock: re-attach to show its snapshot and label.
      void this.openSession(machineId, sessionId);
      return;
    }
    this.patchEntry(key, {
      error,
      ...(error.code !== undefined && LOCK_UNAVAILABLE_CODES.has(error.code)
        ? { lockUnavailable: true }
        : {}),
    });
  }

  private refusal(
    machineId: string,
    sessionId: string,
  ): MachinesRefusal | null {
    const entry = this._views().get(sessionKey(machineId, sessionId));
    if (entry === undefined || entry.reducer.mode === 'detached') {
      return 'not-open';
    }
    if (!this.isConnected(machineId)) return 'not-connected';
    const machine = this._machines().find((m) => m.machineId === machineId);
    return this.toView(entry, machine ?? null).watchOnly ? 'watch-only' : null;
  }

  private isConnected(machineId: string): boolean {
    return (
      this._machines().find((m) => m.machineId === machineId)?.state ===
      'connected'
    );
  }

  private toView(
    entry: SessionEntry,
    machine: RemoteMachine | null,
  ): RemoteSessionView {
    const reducer = entry.reducer;
    return {
      ...reducer,
      machineId: entry.machineId,
      machineState: machine?.state ?? null,
      stale: machine?.state !== 'connected',
      watchOnly: reducer.mode === 'snapshot' || entry.lockUnavailable,
      lockUnavailable: entry.lockUnavailable,
      catchingUp:
        reducer.mode === 'log' &&
        (reducer.recovery !== 'none' || !isCaughtUp(reducer)),
      error: entry.error,
    };
  }

  private issueToken(key: string): number {
    const token = this.nextToken;
    this.nextToken += 1;
    this.requestTokens.set(key, token);
    return token;
  }

  private setEntry(key: string, entry: SessionEntry): void {
    this._views.update((views) => new Map(views).set(key, entry));
  }

  private patchEntry(
    key: string,
    patch: Partial<Pick<SessionEntry, 'error' | 'lockUnavailable'>>,
  ): void {
    const entry = this._views().get(key);
    if (entry === undefined) return;
    this.setEntry(key, { ...entry, ...patch });
  }
}

function without<K, V>(map: ReadonlyMap<K, V>, key: K): ReadonlyMap<K, V> {
  if (!map.has(key)) return map;
  const next = new Map(map);
  next.delete(key);
  return next;
}
