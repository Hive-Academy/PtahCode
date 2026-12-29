export type Id = string;
export type Scope = Readonly<{ workspaceId: Id }>;
export type Session = Scope & Readonly<{ sessionId: Id }>;
export type Ref = Scope & Readonly<{ workId: Id; generation: number }>;
export type Machine = Readonly<{ machineId: Id; workerId: Id; label: string }>;
export type Location = Machine & Scope & Readonly<{ workspaceLabel: string }>;
/** Binding advances independently of local Claude session identity. */
export type Binding =
  | { readonly phase: 'draft' }
  | { readonly phase: 'starting'; readonly operationId: Id }
  | { readonly phase: 'unbound'; readonly work: Ref }
  | { readonly phase: 'bound'; readonly sessionId: Id };
export type Target =
  | Readonly<{ kind: 'local'; workspaceKey: Id | null; sessionId: Id | null }>
  | Readonly<{ kind: 'choosing'; machine: Machine }>
  | Readonly<{ kind: 'remote'; location: Location; binding: Binding }>
  | Readonly<{ kind: 'quarantined'; reason: string }>;
export type Owner = Readonly<{ ownerId: Id; revision: number; target: Target }>;
export type TabOwner = Owner & Readonly<{ tabId: Id }>;
export type Mode = 'ask' | 'auto-edit' | 'plan' | 'yolo';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Wait = Readonly<{ questionMs: number | null; hookMs: number }>;
export type Picked = Readonly<{
  mode: Mode;
  model: string;
  effort: Effort | null;
  catalogRevision: number;
}>;

export type Live = {
  readonly generation: number;
  readonly revision: number;
  readonly confirmed: Picked;
  readonly planning: boolean;
  readonly changedBy: Actor | null;
};
export type Lock =
  | { readonly state: 'free' }
  | { readonly state: 'held'; readonly holder: string }
  | { readonly state: 'unknown' };
export type Permission =
  | { readonly decision: 'allow' | 'always' }
  | { readonly decision: 'deny'; readonly reason?: string };
export type Answers = Readonly<Record<string, string>>;
export type Question = {
  readonly question: string;
  readonly header: string;
  readonly multiSelect: boolean;
  readonly options: readonly {
    readonly label: string;
    readonly description: string;
  }[];
};
export type Actor = Readonly<{ mine: boolean; displayName: string }>;
export type Outcome = {
  readonly by: Actor;
  readonly operationId: Id | null;
  readonly source: 'client' | 'engine' | 'operator' | 'rule' | 'system';
} & (
  | { readonly kind: 'permission'; readonly value: Permission }
  | { readonly kind: 'question'; readonly answers: Answers }
  | {
      readonly kind: 'cancelled' | 'unknown' | 'overflow' | 'expired';
      readonly reason: string;
    }
);
export type Card = Ref & {
  readonly requestId: Id;
  readonly deadline: number | null;
  readonly cause: 'hook' | 'legacy' | 'cli' | 'route' | 'question' | null;
  readonly outcome: Outcome | null;
} & (
    | {
        readonly kind: 'permission';
        readonly tool: string;
        readonly argumentsJson: string;
        readonly always: boolean;
      }
    | {
        readonly kind: 'question';
        readonly questions: readonly Question[];
        readonly answerable: boolean;
      }
  );
export type Work = Ref & {
  readonly sessionId: Id | null;
  readonly turnId: Id;
  readonly operationId: Id;
  readonly initiator: Actor | null;
  readonly origin: 'chat' | 'legacy' | 'operator';
  readonly stopOwnership: 'container' | 'recorded-tree' | 'unconfirmed';
  readonly revision: number;
  readonly title: string;
  readonly live: Live | null;
  readonly wait: Wait;
  readonly lock: Lock;
  readonly state:
    | 'starting'
    | 'running'
    | 'waiting'
    | 'background'
    | 'sleeping'
    | 'stopping'
    | 'ended'
    | 'failed'
    | 'interrupted'
    | 'unknown';
  readonly cards: readonly Card[];
  readonly reason: string | null;
};
export type Capacity = {
  readonly limit: number;
  readonly used: number;
  readonly revision: number;
};
export type Failure = {
  readonly code:
    | 'FULL'
    | 'PRESSURE'
    | 'CLOSING'
    | 'TURN_IN_FLIGHT'
    | 'HELD'
    | 'LOCK_UNKNOWN'
    | 'STALE'
    | 'UNSUPPORTED'
    | 'NOT_PERMITTED'
    | 'ALREADY_ANSWERED'
    | 'EXPIRED'
    | 'NOT_FOUND'
    | 'INVALID_PARAMS'
    | 'ID_CONFLICT'
    | 'SETTINGS_REFUSED'
    | 'STOP_FAILED'
    | 'STORAGE'
    | 'HISTORY_TOO_LARGE'
    | 'HISTORY_FAILED';
  readonly reason: string;
  readonly capacity?: Capacity;
};
export type Receipt = { readonly operationId: Id } & (
  | { readonly state: 'refused'; readonly error: Failure }
  | { readonly state: 'unknown'; readonly work: Ref | null }
  | {
      readonly state: 'accepted' | 'submitted' | 'ended';
      readonly work: Ref;
      readonly sessionId: Id | null;
    }
  | {
      readonly state: 'applied';
      readonly result: Live | Work | Card | Capacity;
    }
);
export type Cursor = { readonly epoch: Id; readonly afterSeq: number };
