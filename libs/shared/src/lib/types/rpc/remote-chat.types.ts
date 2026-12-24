import type { FlatStreamEventUnion } from '../execution/stream-background';

/** Public chat data only. Main owns installation identity and worker authentication. */
export type Id = string;
export type Scope = Readonly<{ workspaceId: Id }>;
export type Session = Scope & Readonly<{ sessionId: Id }>;
export type Ref = Scope & Readonly<{ workId: Id; generation: number }>;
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
export type Catalog = {
  readonly revision: number;
  readonly defaultModel: string | null;
  readonly models: readonly {
    readonly id: string;
    readonly label: string;
    readonly efforts: readonly Effort[];
    readonly defaultEffort: Effort | null;
  }[];
};
export type Page = { readonly cursor?: Id };
export type WorkPage = {
  readonly epoch: Id;
  readonly revision: number;
  readonly items: readonly Work[];
  readonly next: Id | null;
};

// Snapshot events have already been assembled and validated by main.
export type Attach = {
  readonly lock: Lock;
  readonly liveState: Live | null;
  readonly work: readonly Work[];
  readonly outcomes: readonly Card[];
  readonly watermark: number;
  readonly next: Id | null;
} & (
  | {
      readonly mode: 'log';
      readonly epoch: Id;
      readonly fromSeq: number;
      readonly headSeq: number;
    }
  | {
      readonly mode: 'snapshot';
      readonly events: readonly FlatStreamEventUnion[];
      readonly live: false;
      readonly drivenBy?: string;
    }
);

type Command = { operationId: Id };
type Turn = Command & Scope & { prompt: string; wait: Wait; settings: Picked };
type Empty = Record<string, never>;

/** Renderer parameters and successful results, paired by public method. */
type ChatMethods = {
  'session.start': [Turn, Receipt];
  'session.continue': [Turn & Session, Receipt];
  'session.attach': [Session & Page & { cursorPosition?: Cursor }, Attach];
  'session.detach': [Session, Empty];
  'models.list': [Scope, Catalog];
  'session.mode.set': [
    Command & { target: Ref | Session; revision: number; mode: Mode },
    Receipt,
  ];
  'operation.get': [Command & { workspaceId: Id | null }, Receipt];
  'work.list': [Page, WorkPage];
  'work.watch': [{ epoch: Id; revision: number }, WorkPage];
  'work.get': [Ref, Work];
  'work.policy.set': [Command & Ref & { questionMs: number | null }, Receipt];
  'work.stop': [Command & Ref, Receipt];
  'permission.respond': [
    Command & Ref & { requestId: Id; value: Permission },
    Receipt,
  ];
  'question.respond': [
    Command & Ref & { requestId: Id; answers: Answers },
    Receipt,
  ];
  'capacity.get': [Empty, Capacity];
  'capacity.set': [Command & { limit: number }, Receipt];
};

export type PublicMethod = keyof ChatMethods;
export type MachineCall = {
  [K in PublicMethod]: { method: K; params: ChatMethods[K][0] };
}[PublicMethod];
export type Result2<K extends PublicMethod> =
  { ok: true; result: ChatMethods[K][1] } | { ok: false; error: Failure };

export type ChatIPC = {
  machineId: Id;
  workerId: Id;
  connectionGeneration: number;
} & (
  | {
      call: Extract<
        MachineCall,
        { method: 'session.attach' | 'session.detach' }
      >;
      view: { ownerId: Id; leaseId: Id };
    }
  | {
      call: Exclude<
        MachineCall,
        { method: 'session.attach' | 'session.detach' }
      >;
      view?: never;
    }
);
export type ChatReply = {
  [K in PublicMethod]: { method: K; response: Result2<K> };
}[PublicMethod];
