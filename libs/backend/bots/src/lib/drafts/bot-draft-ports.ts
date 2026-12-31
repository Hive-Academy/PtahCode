import type {
  BotDiagnostic,
  BotDraftOperation,
  BotDraftSessionKind,
  BotDraftStatus,
  BotDraftSurface,
  BotEditable,
  BotRecord,
  BotRuntime,
  BotScope,
} from '@ptah-extension/shared';

export type BotDraftRowStatus = BotDraftStatus | 'accepting';

export interface BotDraftRow {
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
  status: BotDraftRowStatus;
  draftRevision: number;
  clientKey: string | null;
  normalizedName: string;
  proposedJson: string;
  proposedHash: string;
  rationale: string | null;
  hintsJson: string;
  suggestedJson: string;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
  absoluteExpiresAt: number;
  supersededBy: string | null;
  acceptClaim: string | null;
  acceptClaimedAt: number | null;
  resultJson: string | null;
  editedByUser: boolean;
  finalName: string | null;
}

export interface BotDraftRepositoryPort {
  insert(row: BotDraftRow): void; // unique (sessionId, clientKey) when clientKey is set
  get(draftId: string): BotDraftRow | null;
  findByClientKey(sessionId: string, clientKey: string): BotDraftRow | null;
  findPendingCreateByName(
    sessionId: string,
    normalizedName: string,
  ): BotDraftRow[];
  countPending(filter: { rootSessionId?: string }): number;
  /** Conditional on status 'pending-review' and the expected revision. */
  replaceRevision(
    draftId: string,
    expectedRevision: number,
    patch: Pick<
      BotDraftRow,
      | 'draftRevision'
      | 'normalizedName'
      | 'proposedJson'
      | 'proposedHash'
      | 'rationale'
      | 'hintsJson'
      | 'suggestedJson'
      | 'updatedAt'
      | 'expiresAt'
    >,
  ): boolean;
  /** Conditional on the current status being one of `from`. */
  setStatus(
    draftId: string,
    from: readonly BotDraftRowStatus[],
    to: BotDraftRowStatus,
    patch?: Partial<
      Pick<
        BotDraftRow,
        | 'supersededBy'
        | 'updatedAt'
        | 'expiresAt'
        | 'draftRevision'
        | 'proposedHash'
      >
    >,
    expectedRevision?: number,
  ): boolean;
  claimAccept(
    draftId: string,
    draftRevision: number,
    proposedHash: string,
    claim: string,
    now: number,
    accepted?: { editedByUser: boolean; finalName: string },
  ): boolean;
  completeAccept(
    draftId: string,
    claim: string,
    status: 'created' | 'updated',
    resultJson: string,
    editedByUser: boolean,
    finalName: string,
    now: number,
  ): boolean;
  releaseAccept(draftId: string, claim: string): boolean;
  listStaleAccepting(claimedBefore: number): BotDraftRow[];
  expireDue(now: number): string[];
  expireSession(sessionId: string, now: number): string[];
}

export interface BotDraftDesktopControlPort {
  isAgentDesktopControlActive(): Promise<boolean>;
}

export type BotDraftChangeListener = (draftIds: readonly string[]) => void;

export interface BotDraftBotsPort {
  isHostDeniedTool(id: string): boolean;
  /** Unarchived workspace bots of `workspaceRoot` plus user bots. */
  listVisible(workspaceRoot: string | null): Promise<BotRecord[]>;
  get(id: string, workspaceRoot?: string): Promise<BotRecord | null>;
  catalog(
    scope: BotScope,
    selection?: Pick<BotEditable, 'runtime' | 'skills' | 'toolRequirements'>,
  ): Promise<{
    status: 'available' | 'partial' | 'unavailable';
    skillIds: readonly string[];
    toolIds: readonly string[];
    diagnostics?: readonly BotDiagnostic[];
    runtimeAvailable(runtime: BotRuntime): boolean;
  }>;
  create(input: {
    definition: BotEditable;
    enabled: boolean;
    draftId: string;
  }): Promise<{ id: string; revision: number; enabled: boolean }>;
  /** Throws BotDraftError('REVISION_CONFLICT') on a stale revision. Never changes enabled. */
  update(input: {
    id: string;
    expectedRevision: number;
    definition: BotEditable;
  }): Promise<{ id: string; revision: number; enabled: boolean }>;
  /** Throws BotDraftError('REVISION_CONFLICT') on a stale revision. */
  setEnabled(input: {
    id: string;
    expectedRevision: number;
    enabled: true;
  }): Promise<{ id: string; revision: number; enabled: boolean }>;
  findByOriginDraft(draftId: string): Promise<{
    id: string;
    revision: number;
    enabled: boolean;
    record?: BotRecord;
  } | null>;
}

export interface BotDraftCaller {
  sessionId: string;
  rootSessionId: string;
  sessionKind: BotDraftSessionKind;
  sessionTitle: string | null;
  workspaceRoot: string | null;
  surface: BotDraftSurface;
}

export interface BotDraftViewer {
  workspaceRoots: readonly string[];
}
