import type {
  Id,
  Scope,
  Ref,
  Machine,
  Location,
  Owner,
  TabOwner,
  Mode,
  Effort,
  Picked,
  Live,
  Permission,
  Answers,
  Card,
  Capacity,
  Receipt,
  Cursor,
} from './chat-target';

/** Local-only actions are opaque references, never callbacks or RPC payloads. */
export type Denied =
  | 'mentions'
  | 'commands'
  | 'attach'
  | 'pasteImage'
  | 'drop'
  | 'queue'
  | 'steer'
  | 'branch'
  | 'rewind'
  | 'rename'
  | 'pin'
  | 'delete'
  | 'tags'
  | 'task'
  | 'link'
  | 'changes'
  | 'git'
  | 'worktree'
  | 'mcp'
  | 'agentControl'
  | 'handoff'
  | 'messaging'
  | 'provider'
  | 'artifacts'
  | 'liveVoice'
  | 'localProbe'
  | 'localHistory'
  | 'localSettings';
export type Inputs = {
  readonly choose: Machine | null;
  readonly workspace: Scope;
  readonly catalog: null;
  readonly selectModel: {
    readonly model: string;
    readonly effort: Effort | null;
  };
  readonly selectMode: { readonly mode: Mode };
  readonly send: { readonly text: string; readonly draftRevision: number };
  readonly stop: { readonly work: Ref | null };
  readonly permission: {
    readonly requestId: Id;
    readonly work: Ref | null;
    readonly value: Permission;
  };
  readonly question: {
    readonly requestId: Id;
    readonly work: Ref | null;
    readonly answers: Answers;
  };
  readonly list: null;
  readonly open: null;
  readonly refresh: null;
  readonly subscribe: null;
  readonly replay: Cursor;
  readonly expand: { readonly eventId: Id };
  readonly detach: null;
  readonly close: null;
  readonly retryConnection: null;
  readonly copy: { readonly text: string };
  readonly dictate: { readonly text: string };
  readonly layout: null;
} & { readonly [K in Denied]: { readonly localActionId: Id } };
export type Op = keyof Inputs;
export type Intent<K extends Op = Op> = {
  [P in K]: Readonly<{
    owner: Owner;
    op: P;
    input: Inputs[P];
  }>;
}[K];
export type Route = 'local' | 'machine' | 'presentation' | 'shell';
export type Decision =
  | { readonly allowed: false; readonly reason: string }
  | { readonly allowed: true; readonly route: Route };
export type Delivery =
  | { readonly state: 'done' }
  | { readonly state: 'blocked' | 'unknown'; readonly reason: string };
/** Delivery is separate from worker confirmation. Abort only cancels the view. */
export interface Dispatcher {
  check(intent: Intent): Decision;
  dispatch(intent: Intent, signal?: AbortSignal): Promise<Delivery>;
}
export type Policy = { readonly [K in Op]: (intent: Intent<K>) => Decision };

export type Blocker =
  | 'connection'
  | 'profile'
  | 'catchup'
  | 'lock'
  | 'provider'
  | 'busy'
  | 'mode'
  | 'catalog'
  | 'capacity';
export type Banner = {
  readonly state:
    | 'checking'
    | 'offline'
    | 'reconnecting'
    | 'syncing'
    | 'ready'
    | 'repair'
    | 'changed'
    | 'older'
    | 'incompatible'
    | 'removed'
    | 'held'
    | 'unchecked'
    | 'full'
    | 'starting'
    | 'unknown'
    | 'ended-no-id';
  readonly reason: string;
  readonly primary: Blocker | null;
  readonly holder?: string;
  readonly lastContact?: number;
  readonly retryAt?: number;
  readonly replayed?: number;
  readonly capacity?: Capacity;
};
export type Compose = {
  readonly owner: TabOwner;
  readonly text: string;
  readonly draftRevision: number;
  readonly confirmed: Live | null;
  readonly chosen: Picked | null;
  readonly requested: Mode | null;
  readonly modeState: 'stable' | 'pending' | 'refused' | 'unknown';
  readonly send: Decision;
};
export type RenderRow = {
  readonly eventId: Id;
  readonly kind: string;
  readonly safeText: string;
};
export type ChatSurface = {
  readonly composer: Compose;
  readonly rows: readonly RenderRow[];
  readonly cards: readonly Card[];
  readonly banner: Banner;
};
export type Bind<T> = {
  readonly remote?: T;
  readonly intent: (value: Intent) => void;
};
export type RemoteAttention = Ref &
  Machine & { readonly requestId: Id | null; readonly sessionId: Id | null };
export type CapacityAction = {
  readonly machine: Machine;
  readonly limit: number;
  readonly confirmedRevision: number;
};

export type ExitDefault = 'ask' | 'stop' | 'keep';
export type ExitItem = Readonly<{
  readonly location: Location;
  readonly title: string;
  readonly work: Ref | null;
  readonly operationId: Id;
  readonly uncertain: boolean;
}>;
export type DraftRef = {
  readonly tabId: Id;
  readonly revision: number;
  readonly dirty: boolean;
};
export type ExitChoice =
  | { readonly choice: 'cancel' }
  | { readonly choice: 'stop' | 'keep'; readonly remember: boolean };
export type RemovalDecision = 'stop' | 'leave' | 'cancel';
export type StopResult = {
  readonly item: ExitItem;
  readonly status: 'ended' | 'already-ended' | 'refused' | 'unknown';
};
export type RemoteExit = {
  readonly kind: 'close' | 'quit';
  readonly items: readonly ExitItem[];
  readonly drafts: readonly DraftRef[];
  readonly preference: ExitDefault;
};
export type QuitRequest = {
  readonly id: Id;
  readonly revision: number;
  readonly snapshot: RemoteExit;
  readonly results: readonly StopResult[];
};
export type QuitReply = {
  readonly id: Id;
  readonly revision: number;
  readonly draftsProtected: boolean;
  readonly result: ExitChoice | 'retry' | 'stay' | 'quit-anyway';
};
export interface ShellActions {
  repair(machine: Machine): Promise<Delivery>;
  openCapacity(machine: Machine): Promise<Delivery>;
  restartWarned(owner: TabOwner, operationId: Id): Promise<Delivery>;
  decide(snapshot: RemoteExit): Promise<ExitChoice>;
  remove(
    machine: Machine,
    items: readonly ExitItem[],
  ): Promise<RemovalDecision>;
  capacity(action: CapacityAction): Promise<Receipt>;
  quit(request: QuitRequest): Promise<QuitReply>;
}

export type SendIntent = Intent<'send'>;
export type RemoteUI = {
  readonly surface: ChatSurface;
  readonly dispatch: Dispatcher;
  readonly shell: ShellActions;
};
