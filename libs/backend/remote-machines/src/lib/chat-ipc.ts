import { randomUUID } from 'node:crypto';
import {
  MESSAGE_TYPES,
  type ChatIPC,
  type ChatReply,
  type MachineCall,
  type PublicMethod,
} from '@ptah-extension/shared';
import {
  CardSchema,
  IdSchema,
  LiveSchema,
  Profile2CallError,
  SUPPORTED_PROTOCOL_RANGE,
  V2_METHOD_SCHEMAS,
  WorkerClientError,
  type Card,
  type EventFrame,
  type Failure,
  type Id,
  type Live,
  type ProtocolRange,
  type Push2,
  type Receipt,
  type V2,
  type Work,
} from '@ptah-extension/worker-protocol';
import {
  ChatConnection,
  type ChatCommandMethod,
  type ChatCommandParams,
  type ChatConnectionOptions,
  type ChatViewHandle,
} from './chat-connection';
import {
  ControllerLedgerError,
  ControllerReceiptsLedger,
  type ControllerLocation,
} from './controller-receipts';

/**
 * One loaded document of the main window. The host creates it from the trusted
 * IPC event, never from renderer input. A reload makes a new document.
 */
export interface ChatDocument {
  readonly webContentsId: number;
  readonly document: number;
  /** Returns false when this document is gone. */
  send(message: unknown): boolean;
  /** Calls `listener` once when the document goes, or now if it is gone. */
  onGone(listener: () => void): void;
}

export type LeaseOwner = Readonly<{
  webContentsId: number;
  document: number;
  ownerId: string;
}>;
export type LeaseKey = ControllerLocation & Readonly<{ sessionId: string }>;
export type Lease = Readonly<{
  key: LeaseKey;
  owner: LeaseOwner;
  leaseId: string;
}>;
export interface SessionLeases {
  /**
   * `leaseId` is the ID that the view allocated before its attach call. It
   * names one acquisition: a closed ID cannot be acquired again.
   */
  acquire(key: LeaseKey, owner: LeaseOwner, leaseId?: string): Promise<Lease>;
  release(lease: Lease): void;
  dropDocument(webContentsId: number, document: number): void;
}
export type Invoke = (sender: LeaseOwner, input: ChatIPC) => Promise<ChatReply>;

export interface MachineChatOptions {
  /** Holds the installation UUID and the command receipts. Never sent out. */
  readonly ledgerPath: string;
  /** The document that sent the RPC in progress. Null for any other caller. */
  readonly document: () => ChatDocument | null;
  /**
   * Protocol range of the chat connections. Without profile 2 in the range,
   * chat stays dormant: no connection, no ledger file and no push.
   */
  readonly protocolRange?: ProtocolRange;
  readonly createConnection?: (
    options: ChatConnectionOptions,
  ) => ChatConnection;
}

export type MachineChatTarget = Pick<
  ChatConnectionOptions,
  | 'alias'
  | 'token'
  | 'requirements'
  | 'createTransport'
  | 'ptahVersion'
  | 'logger'
> & {
  readonly machineId: string;
  readonly workerMachineId?: string;
  readonly label: string;
};

type SessionAttach = Extract<ChatReply, { method: 'session.attach' }>;
type PublicAttach = Extract<SessionAttach['response'], { ok: true }>['result'];

/** Pushes about a whole machine, sent as the `chat` key of `machines:state`. */
type StatePush =
  | {
      kind: 'state';
      connected: boolean;
      workerId: string | null;
      connectionGeneration: number;
      profile: 1 | 2 | null;
      workspaceIds: readonly string[];
    }
  | ({ kind: 'work' } & Extract<Push2, { type: 'work.changed' }>['payload'] &
      Origin)
  | ({ kind: 'capacity' } & {
      capacity: Extract<Push2, { type: 'capacity.changed' }>['payload'];
    } & Origin);
/** Pushes about one leased view, sent as the `chat` key of `machines:event`. */
type ViewPush =
  | (Pick<EventFrame, 'epoch' | 'seq' | 'type' | 'payload'> & { kind: 'event' })
  | { kind: 'snapshot'; attach: PublicAttach }
  | { kind: 'interrupted'; error: Failure };
type Origin = { workerId: string; connectionGeneration: number; profile: 2 };

interface Binding {
  readonly target: MachineChatTarget;
  connection?: ChatConnection;
  ledger?: ControllerReceiptsLedger;
  attempt?: number;
  generation: number;
  /** Last negotiated profile. Kept while the connection is down. */
  profile: 1 | 2 | null;
}

interface SessionView {
  readonly lease: Lease;
  readonly binding: Binding;
  readonly handle: ChatViewHandle;
  attaching: number;
  /** An attach call made this view, and no attach has succeeded yet. */
  provisional: boolean;
}

const UNAVAILABLE: Failure = {
  code: 'UNSUPPORTED',
  reason: 'Remote chat is unavailable.',
};
const STALE: Failure = {
  code: 'STALE',
  reason: 'The machine connection changed. Try again.',
};
const SUPERSEDED: Failure = {
  code: 'STALE',
  reason: 'This view was closed, or a newer request replaced this one.',
};
const NOT_PERMITTED: Failure = {
  code: 'NOT_PERMITTED',
  reason: 'This chat is not permitted to use the machine.',
};
const NOT_CONNECTED: Failure = {
  code: 'CLOSING',
  reason: 'The machine is not connected.',
};
/** Client errors that prove that the worker did not run the command. */
const REFUSED_BY_CLIENT: Partial<Record<string, Failure>> = {
  NOT_CONNECTED,
  PAIRING_REJECTED: STALE,
  TOO_MANY_IN_FLIGHT: {
    code: 'PRESSURE',
    reason: 'Too many requests are waiting for the machine.',
  },
  INVALID_PARAMS: {
    code: 'INVALID_PARAMS',
    reason: 'The chat request is invalid.',
  },
};

function reply(method: PublicMethod, result: unknown): ChatReply {
  // Both come from the same call. The DTO parity test in chat-ipc.spec.ts
  // checks that each worker result fits its public shape.
  return { method, response: { ok: true, result } } as ChatReply;
}

function refuse(method: PublicMethod, error: Failure): ChatReply {
  return { method, response: { ok: false, error } } as ChatReply;
}

/** Answers `machines:chat` while no profile 2 connection is bound. */
export function unavailableChat({ call }: ChatIPC): ChatReply {
  return refuse(call.method, UNAVAILABLE);
}

function workspaceOf({ params }: MachineCall): string | null {
  if ('target' in params) return params.target.workspaceId;
  return 'workspaceId' in params ? params.workspaceId : null;
}

function workerParams<K extends keyof V2>(
  method: K,
  params: unknown,
): V2[K][0] {
  const parsed = V2_METHOD_SCHEMAS[method].params.safeParse(params);
  if (!parsed.success) throw new WorkerClientError('INVALID_PARAMS');
  return parsed.data as V2[K][0];
}

/** A failure that proves the call did not run, or null when it is unknown. */
function definiteFailure(error: unknown): Failure | null {
  if (error instanceof Profile2CallError)
    return {
      code: error.code,
      reason: error.reason,
      ...(error.capacity ? { capacity: error.capacity } : {}),
    };
  if (error instanceof ControllerLedgerError) {
    // Ledger messages can contain a local path, so they are not passed on.
    if (error.code === 'DUPLICATE_OPERATION')
      return {
        code: 'ID_CONFLICT',
        reason: 'This request was already submitted.',
      };
    return error.code === 'INVALID_RECORD' ||
      error.code === 'INSTALLATION_MISMATCH'
      ? { code: 'INVALID_PARAMS', reason: 'The chat request is invalid.' }
      : {
          code: 'STORAGE',
          reason: 'The request could not be saved on this computer.',
        };
  }
  return error instanceof WorkerClientError
    ? (REFUSED_BY_CLIENT[error.code] ?? null)
    : null;
}

/** The RPC schema already applied the same limits. This adds the brand. */
const toId = (value: string): Id => IdSchema.parse(value);
const documentKey = (webContentsId: number, document: number) =>
  `${webContentsId}:${document}`;
const senderKey = (sender: LeaseOwner) =>
  documentKey(sender.webContentsId, sender.document);
const leaseKey = (sender: LeaseOwner, leaseId: string) =>
  JSON.stringify([sender.webContentsId, sender.document, leaseId]);
/** ChatConnection owner. Two documents can restore the same view owner ID. */
const viewOwner = (owner: LeaseOwner) =>
  JSON.stringify([owner.webContentsId, owner.document, owner.ownerId]) as Id;

function sameTarget(a: Lease, b: Pick<Lease, 'key' | 'owner'>): boolean {
  return (
    a.owner.webContentsId === b.owner.webContentsId &&
    a.owner.document === b.owner.document &&
    a.owner.ownerId === b.owner.ownerId &&
    a.key.machineId === b.key.machineId &&
    a.key.workerId === b.key.workerId &&
    a.key.workspaceId === b.key.workspaceId &&
    a.key.sessionId === b.key.sessionId
  );
}

/**
 * Host side of `machines:chat`. Owns the chat connection of each machine and
 * the session leases of the renderer documents. It checks the sender, worker,
 * connection generation, profile and grant before a call reaches the worker,
 * and sends each session event only to the document that leased the view.
 */
export class MachineChat implements SessionLeases {
  private readonly bindings = new Map<string, Binding>();
  private readonly documents = new Map<string, ChatDocument>();
  private readonly views = new Map<string, SessionView>();
  /**
   * Closed lease IDs of each live document. A repeated detach names only its
   * lease ID, so a new view with that ID could not be told from the closed one.
   */
  private readonly retired = new Map<string, Set<string>>();
  private ledger?: Promise<ControllerReceiptsLedger>;
  private lastGeneration = 0;
  private disposed = false;

  constructor(private readonly options: MachineChatOptions) {}

  static enabled(options: MachineChatOptions | undefined): boolean {
    return (options?.protocolRange ?? SUPPORTED_PROTOCOL_RANGE).max >= 2;
  }

  /** Bind one chat connection to a machine whose identity is verified. */
  async bind(target: MachineChatTarget): Promise<void> {
    if (this.disposed || this.bindings.has(target.machineId)) return;
    const binding: Binding = { target, generation: 0, profile: null };
    this.bindings.set(target.machineId, binding);
    let connection: ChatConnection;
    try {
      const ledger = await this.openLedger();
      if (this.bindings.get(target.machineId) !== binding) return;
      const { label: _label, workerMachineId, ...connectionTarget } = target;
      connection = (
        this.options.createConnection ??
        ((options) => new ChatConnection(options))
      )({
        ...connectionTarget,
        machineId: toId(target.machineId),
        workerMachineId: workerMachineId ? toId(workerMachineId) : undefined,
        ledger,
        protocolRange: this.options.protocolRange,
        onState: () => this.announce(binding, this.documents.values()),
        onPush: (push) => this.push(binding, push),
      });
      binding.ledger = ledger;
      binding.connection = connection;
    } catch (error) {
      // A binding without a connection would block each later bind.
      if (this.bindings.get(target.machineId) === binding)
        this.bindings.delete(target.machineId);
      throw error;
    }
    // A failed connect keeps its binding: the connection retries by itself.
    await connection.connect();
  }

  unbind(machineId: string): void {
    const binding = this.bindings.get(machineId);
    if (!binding) return;
    this.bindings.delete(machineId);
    for (const [key, view] of this.views)
      if (view.binding === binding) this.views.delete(key);
    binding.connection?.dispose();
    this.announce(binding, this.documents.values());
  }

  async retry(machineId: string): Promise<void> {
    await this.bindings.get(machineId)?.connection?.retry();
  }

  /** True once the worker negotiated profile 2, also while it is offline. */
  ownsDrive(machineId: string): boolean {
    return this.bindings.get(machineId)?.profile === 2;
  }

  /** Register the calling document, and tell it about each connection. */
  openDocument(): ChatDocument | null {
    const document = this.options.document();
    if (!document || this.disposed) return null;
    const key = documentKey(document.webContentsId, document.document);
    if (!this.documents.has(key)) {
      this.documents.set(key, document);
      document.onGone(() =>
        this.dropDocument(document.webContentsId, document.document),
      );
    }
    return this.documents.has(key) ? document : null;
  }

  announceTo(document: ChatDocument): void {
    for (const binding of this.bindings.values())
      this.announce(binding, [document]);
  }

  handle(input: ChatIPC): Promise<ChatReply> {
    const document = this.openDocument();
    if (!document)
      return Promise.resolve(refuse(input.call.method, NOT_PERMITTED));
    const { webContentsId, document: number } = document;
    return this.invoke(
      {
        webContentsId,
        document: number,
        ownerId: input.view?.ownerId ?? `document-${webContentsId}-${number}`,
      },
      input,
    );
  }

  readonly invoke: Invoke = async (sender, input) => {
    const { call } = input;
    const binding = this.bindings.get(input.machineId);
    const connection = binding?.connection;
    if (!binding || !connection) return unavailableChat(input);
    if (
      !this.documents.has(senderKey(sender)) ||
      (input.view && input.view.ownerId !== sender.ownerId)
    )
      return refuse(call.method, NOT_PERMITTED);
    if (input.view && call.method === 'session.detach') {
      // Local release works at each generation, so a late close leaks nothing.
      const { leaseId } = input.view;
      const view = this.views.get(leaseKey(sender, leaseId));
      const key = this.location(binding, call.params.workspaceId, input);
      if (!view) this.retire(sender, leaseId);
      else if (
        sameTarget(view.lease, {
          key: { ...key, sessionId: call.params.sessionId },
          owner: sender,
        })
      ) {
        this.retire(sender, leaseId);
        this.release(view.lease);
      }
      return reply(call.method, {});
    }
    if (connection.state !== 'connected')
      return refuse(call.method, NOT_CONNECTED);
    if (connection.profile !== 2 || !connection.controllerBound)
      return unavailableChat(input);
    if (
      input.workerId !== connection.verifiedWorkerId ||
      input.connectionGeneration !== this.generation(binding)
    )
      return refuse(call.method, STALE);
    const workspaces = connection.activeGrant?.workspaceIds ?? [];
    const workspaceId = workspaceOf(call);
    if (
      workspaces.length === 0 ||
      (workspaceId !== null && !workspaces.includes(workspaceId))
    )
      return refuse(call.method, NOT_PERMITTED);
    // Only a machine-wide command has no workspace. The ledger needs one from
    // the grant, and the recorded method shows that it applies to the machine.
    const location = this.location(
      binding,
      workspaceId ?? workspaces[0],
      input,
    );
    try {
      return reply(
        call.method,
        await this.execute(binding, connection, sender, location, input),
      );
    } catch (error) {
      const failure = definiteFailure(error);
      if (failure) return refuse(call.method, failure);
      if (error instanceof WorkerClientError)
        return refuse(call.method, {
          code: 'CLOSING',
          reason: 'The machine did not answer.',
        });
      throw error;
    }
  };

  private location(
    binding: Binding,
    workspaceId: string,
    { machineId, workerId }: ChatIPC,
  ): ControllerLocation {
    return {
      machineId: toId(machineId),
      workerId: toId(workerId),
      label: binding.target.label.slice(0, 256),
      workspaceId: toId(workspaceId),
      // The grant has no project names. The ledger only needs the ID.
      workspaceLabel: workspaceId.slice(0, 256),
    };
  }

  private async execute(
    binding: Binding,
    connection: ChatConnection,
    sender: LeaseOwner,
    location: ControllerLocation,
    { call, view }: ChatIPC,
  ): Promise<unknown> {
    const { method, params } = call;
    switch (method) {
      case 'session.attach':
        if (!view || params.cursor !== undefined)
          // ChatViewHandle has no page parameter, and the worker sends no page.
          throw new Profile2CallError(UNAVAILABLE);
        return this.attach(
          sender,
          { ...location, sessionId: params.sessionId },
          view.leaseId,
          workerParams(method, params),
        );
      case 'session.detach':
        // `invoke` answers a detach that has its view.
        throw new WorkerClientError('INVALID_PARAMS');
      case 'operation.get':
        return this.ownReceipt(
          binding,
          await connection.queryOperation(
            {
              machineId: location.machineId,
              workerId: location.workerId,
              workspaceId:
                params.workspaceId === null ? null : toId(params.workspaceId),
            },
            toId(params.operationId),
          ),
        );
      case 'work.list':
      case 'work.watch': {
        const page = await connection.callV2(
          method,
          workerParams(method, params),
          location.workerId,
        );
        const workspaces = connection.activeGrant?.workspaceIds ?? [];
        return {
          ...page,
          items: page.items
            .filter((work) => workspaces.includes(work.workspaceId))
            .map((work) => this.ownWork(binding, work)),
        };
      }
      case 'work.get':
        return this.ownWork(
          binding,
          await connection.callV2(
            method,
            workerParams(method, params),
            location.workerId,
          ),
        );
      case 'models.list':
      case 'capacity.get':
        return connection.callV2(
          method,
          workerParams(method, params),
          location.workerId,
        );
      default:
        return this.ownReceipt(
          binding,
          await this.command(connection, sender, location, method, params),
        );
    }
  }

  private async command<K extends ChatCommandMethod>(
    connection: ChatConnection,
    sender: LeaseOwner,
    location: ControllerLocation,
    method: K,
    params: Extract<MachineCall, { method: K }>['params'],
  ): Promise<Receipt> {
    // The schema wants the full command. `sendCommand` inserts the ID itself.
    const { controllerId: _controllerId, ...command } = workerParams(method, {
      ...params,
      controllerId: connection.installation,
    });
    const target: object =
      'target' in params ? (params.target as object) : params;
    const sessionId =
      'sessionId' in target && typeof target.sessionId === 'string'
        ? toId(target.sessionId)
        : null;
    try {
      return (await connection.sendCommand(
        method,
        location,
        command as ChatCommandParams<K>,
        {
          draftId: command.operationId,
          ownerId: toId(sender.ownerId),
          revision: 0,
          sessionId,
        },
      )) as Receipt;
    } catch (error) {
      if (definiteFailure(error)) throw error;
      // The worker may have run the command, so this is not a refusal. The
      // caller gets an unknown receipt and must read operation.get.
      return {
        operationId: command.operationId,
        state: 'unknown',
        work: null,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Leases
  // -------------------------------------------------------------------------

  async acquire(
    key: LeaseKey,
    owner: LeaseOwner,
    leaseId: string = randomUUID(),
  ): Promise<Lease> {
    const binding = this.bindings.get(key.machineId);
    const document = this.documents.get(senderKey(owner));
    if (!binding?.connection || !document)
      throw new WorkerClientError('NOT_CONNECTED');
    const id = leaseKey(owner, leaseId);
    const existing = this.views.get(id);
    if (existing) {
      if (sameTarget(existing.lease, { key, owner })) return existing.lease;
      throw new Profile2CallError({
        code: 'ID_CONFLICT',
        reason: 'This view is already attached to another session.',
      });
    }
    if (this.retired.get(senderKey(owner))?.has(leaseId))
      throw new Profile2CallError(SUPERSEDED);
    // A reopened view replaces its old lease. openView() fences the old handle,
    // so the old lease must not detach the session.
    for (const [viewId, view] of this.views)
      if (
        view.binding === binding &&
        view.lease.key.sessionId === key.sessionId &&
        viewOwner(view.lease.owner) === viewOwner(owner)
      ) {
        this.retire(owner, view.lease.leaseId);
        this.views.delete(viewId);
      }
    const lease: Lease = Object.freeze({
      key: Object.freeze({ ...key }),
      owner: Object.freeze({ ...owner }),
      leaseId,
    });
    const current = () => {
      const view = this.views.get(id);
      return view?.lease === lease ? view : undefined;
    };
    const send = (push: ViewPush) => {
      if (binding.connection?.profile !== 2 || !current()) return;
      document.send({
        type: MESSAGE_TYPES.MACHINES_EVENT,
        payload: {
          machineId: key.machineId,
          chat: {
            ...push,
            ...this.origin(binding),
            workspaceId: key.workspaceId,
            sessionId: key.sessionId,
            ownerId: owner.ownerId,
            leaseId,
          },
        },
      });
    };
    const interrupt = (error: Failure) => send({ kind: 'interrupted', error });
    const handle = binding.connection.openView(
      {
        ownerId: viewOwner(owner),
        workspaceId: key.workspaceId,
        sessionId: toId(key.sessionId),
        expectedWorkerId: key.workerId,
      },
      {
        onEvent: ({ epoch, seq, type, payload }) =>
          send({
            kind: 'event',
            epoch,
            seq,
            type,
            payload: this.ownEvent(binding, type, payload),
          }),
        onSnapshot: (attach) => {
          // An explicit attach returns its snapshot in the reply.
          if (attach.profile === 2 && !current()?.attaching)
            send({
              kind: 'snapshot',
              attach: this.ownAttach(binding, attach.result),
            });
        },
        onHistoryError: ({ code }) =>
          interrupt({
            code:
              code === 'HISTORY_FAILED'
                ? 'HISTORY_FAILED'
                : 'HISTORY_TOO_LARGE',
            reason: 'The session history could not be read.',
          }),
        onGap: () => interrupt(STALE),
        onError: (error) =>
          interrupt(
            definiteFailure(error) ?? {
              code: 'HISTORY_FAILED',
              reason: 'The session view stopped.',
            },
          ),
      },
    );
    this.views.set(id, {
      lease,
      binding,
      handle,
      attaching: 0,
      provisional: false,
    });
    return lease;
  }

  /**
   * Release one exact lease object, so an old lease cannot close a newer view
   * with the same fields. The connection forgets the view, and detaches the
   * session after the last one.
   */
  release(lease: Lease): void {
    const id = leaseKey(lease.owner, lease.leaseId);
    const view = this.views.get(id);
    if (view?.lease !== lease) return;
    this.views.delete(id);
    // close() handles a lost connection itself and does not reject.
    void view.handle.close();
  }

  private retire(owner: LeaseOwner, leaseId: string): void {
    const key = senderKey(owner);
    const ids = this.retired.get(key) ?? new Set<string>();
    this.retired.set(key, ids.add(leaseId));
  }

  dropDocument(webContentsId: number, document: number): void {
    const key = documentKey(webContentsId, document);
    this.documents.delete(key);
    this.retired.delete(key);
    for (const { lease } of [...this.views.values()])
      if (
        lease.owner.webContentsId === webContentsId &&
        lease.owner.document === document
      )
        this.release(lease);
  }

  private async attach(
    owner: LeaseOwner,
    key: LeaseKey,
    leaseId: string,
    { cursorPosition }: V2['session.attach'][0],
  ): Promise<PublicAttach> {
    const id = leaseKey(owner, leaseId);
    const known = this.views.has(id);
    const lease = await this.acquire(key, owner, leaseId);
    const view = this.views.get(id);
    if (view?.lease !== lease) throw new Profile2CallError(SUPERSEDED);
    if (!known) view.provisional = true;
    view.attaching++;
    try {
      const attached = await view.handle.attach({
        fromCursor: cursorPosition ?? null,
      });
      if (attached.profile !== 2) throw new Profile2CallError(UNAVAILABLE);
      view.provisional = false;
      return this.ownAttach(view.binding, attached.result);
    } catch (error) {
      // The connection runs the attaches of one view in order, so another
      // attach that still uses this view is a newer one.
      const superseded = this.views.get(id) !== view || view.attaching > 1;
      if (!superseded && view.provisional) {
        // A closed ID cannot be acquired again (SessionLeases.acquire).
        this.retire(owner, leaseId);
        this.release(lease);
      }
      if (
        superseded &&
        view.binding.connection?.state === 'connected' &&
        error instanceof WorkerClientError &&
        error.code === 'NOT_CONNECTED'
      )
        throw new Profile2CallError(SUPERSEDED);
      throw error;
    } finally {
      view.attaching--;
    }
  }

  // -------------------------------------------------------------------------
  // Ownership claims. A worker says `mine`, the local ledger must agree.
  // -------------------------------------------------------------------------

  private actor<A extends { mine: boolean } | null>(
    { target, ledger, connection }: Binding,
    actor: A,
    operationId: Id | null,
  ): A {
    const workerId = connection?.verifiedWorkerId;
    return actor?.mine &&
      !(
        operationId &&
        workerId &&
        ledger?.isMine(toId(target.machineId), workerId, operationId)
      )
      ? { ...actor, mine: false }
      : actor;
  }

  private ownCard(binding: Binding, card: Card): Card {
    const { outcome } = card;
    if (!outcome) return card;
    const by = this.actor(binding, outcome.by, outcome.operationId);
    return { ...card, outcome: { ...outcome, by } };
  }

  /**
   * Live settings do not name the operation that changed them. Without that ID
   * the ledger cannot confirm the claim, so `mine` becomes false.
   */
  private ownLive(
    binding: Binding,
    live: Live,
    operationId: Id | null = null,
  ): Live {
    return {
      ...live,
      changedBy: this.actor(binding, live.changedBy, operationId),
    };
  }

  private ownWork(binding: Binding, work: Work): Work {
    return {
      ...work,
      initiator: this.actor(binding, work.initiator, work.operationId),
      live: work.live && this.ownLive(binding, work.live),
      cards: work.cards.map((card) => this.ownCard(binding, card)),
    };
  }

  private ownReceipt(binding: Binding, receipt: Receipt): Receipt {
    if (receipt.state !== 'applied') return receipt;
    const { result } = receipt;
    if ('turnId' in result)
      return { ...receipt, result: this.ownWork(binding, result) };
    if ('requestId' in result)
      return { ...receipt, result: this.ownCard(binding, result) };
    if ('changedBy' in result)
      return {
        ...receipt,
        result: this.ownLive(binding, result, receipt.operationId),
      };
    return receipt;
  }

  private ownAttach(
    binding: Binding,
    attach: V2['session.attach'][1],
  ): V2['session.attach'][1] {
    return {
      ...attach,
      liveState: attach.liveState && this.ownLive(binding, attach.liveState),
      work: attach.work.map((work) => this.ownWork(binding, work)),
      outcomes: attach.outcomes.map((card) => this.ownCard(binding, card)),
    };
  }

  private ownEvent(binding: Binding, type: string, payload: unknown): unknown {
    switch (type) {
      case 'worker:question.request':
      case 'worker:question.outcome':
      case 'worker:permission.outcome':
        return this.ownCard(binding, CardSchema.parse(payload));
      case 'worker:settings.confirmed':
      case 'worker:planning.changed':
        return this.ownLive(binding, LiveSchema.parse(payload));
      default:
        return payload;
    }
  }

  // -------------------------------------------------------------------------
  // Machine pushes
  // -------------------------------------------------------------------------

  /**
   * Generation that the renderer must return with each call. It never repeats
   * in this process, also after a machine is bound again.
   */
  private generation(binding: Binding): number {
    const attempt = binding.connection?.connectionGeneration;
    if (binding.attempt !== attempt) {
      binding.attempt = attempt;
      binding.generation = ++this.lastGeneration;
    }
    return binding.generation;
  }

  private origin(binding: Binding): Origin {
    return {
      workerId: binding.connection?.verifiedWorkerId ?? '',
      connectionGeneration: this.generation(binding),
      profile: 2,
    };
  }

  private announce(binding: Binding, documents: Iterable<ChatDocument>): void {
    const { connection, target } = binding;
    if (!connection) return;
    const connected =
      this.bindings.get(target.machineId) === binding &&
      connection.state === 'connected';
    if (connected) binding.profile = connection.profile;
    this.toDocuments(target.machineId, documents, {
      kind: 'state',
      connected,
      workerId: (connected && connection.verifiedWorkerId) || null,
      connectionGeneration: this.generation(binding),
      profile: connected ? binding.profile : null,
      workspaceIds: connected
        ? (connection.activeGrant?.workspaceIds ?? [])
        : [],
    });
  }

  private push(binding: Binding, push: Push2): void {
    const { connection, target } = binding;
    if (!connection || this.bindings.get(target.machineId) !== binding) return;
    if (push.type === 'capacity.changed') {
      this.toDocuments(target.machineId, this.documents.values(), {
        kind: 'capacity',
        capacity: push.payload,
        ...this.origin(binding),
      });
      return;
    }
    const { workspaceId } = push.payload.ref;
    if (!connection.activeGrant?.workspaceIds.includes(workspaceId)) return;
    this.toDocuments(target.machineId, this.documents.values(), {
      kind: 'work',
      ...push.payload,
      ...this.origin(binding),
    });
  }

  private toDocuments(
    machineId: string,
    documents: Iterable<ChatDocument>,
    chat: StatePush,
  ): void {
    for (const document of documents)
      document.send({
        type: MESSAGE_TYPES.MACHINES_STATE,
        payload: { machineId, chat },
      });
  }

  private openLedger(): Promise<ControllerReceiptsLedger> {
    if (!this.ledger) {
      const opening = ControllerReceiptsLedger.open({
        ledgerPath: this.options.ledgerPath,
      });
      this.ledger = opening;
      // degradation-audit: reported - Each caller gets the rejection. This only
      // lets the next bind open the ledger again.
      opening.catch(() => {
        if (this.ledger === opening) this.ledger = undefined;
      });
    }
    return this.ledger;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.views.clear();
    this.retired.clear();
    this.documents.clear();
    for (const { connection } of this.bindings.values()) connection?.dispose();
    this.bindings.clear();
  }
}
