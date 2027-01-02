import type { SpawnedProcessHandle } from '@ptah-extension/platform-core';
import { z } from 'zod';
import { isCodexSpawnRefusal } from './codex-spawn-gate';
import { CodexContextStateError } from './codex-context-state-error';
import { CodexTurnTooLargeError } from './codex-turn-too-large-error';
import {
  CodexApiOpenError,
  CodexAppServerProcess,
  CodexHomeMismatchError,
  CodexRequestRejectedError,
  CodexUnsupportedMethodError,
  CODEX_OUTBOUND_FRAME_BYTES,
  type CodexAppServerHandlers,
} from './codex-app-server-process';
import {
  CodexApprovalBridge,
  type CodexApprovalBridgeOptions,
} from './codex-approval-bridge';
import { CodexEventTranslator } from './codex-event-translator';
import { knownItem } from './codex-protocol-schemas';
import {
  codexProfileFingerprint,
  resolveCodexLevelPolicy,
} from './codex-execution-profile';
import type {
  CodexPermissionRuleStore,
  CodexPermissionRuleTarget,
} from './codex-permission-rule-store';
import type { CodexSelectionSnapshotPort } from './select-codex-executable';
import {
  codexNotificationSchemas,
  codexRequestSchemas,
  type CodexRequestParams,
} from './codex-protocol-validator';
import type {
  ApprovalSink,
  Clock,
  CodexExecutableSource,
  CodexRuntimeLogger,
  CodexThreadIdentityStore,
  IProcessSpawner,
} from './codex-runtime-ports';
import type {
  AppliedSettings,
  CodexContext,
  CodexApiLaunchCredentialPort,
  CodexApprovalRequest,
  CodexModelInfo,
  CodexExecutionProfile,
  CodexPermissionLevel,
  CodexJsonValue,
  CodexRuntimeEvent,
  CodexSessionHistory,
  CodexThreadIdentity,
  CodexTurnInput,
  CodexTurnReceipt,
  CodexTurnSettings,
  CodexUserInputAnswer,
} from './codex-runtime.types';

/** Reserve space for turn metadata before checking the complete frame. */
const CODEX_MAX_TURN_INPUT_BYTES = CODEX_OUTBOUND_FRAME_BYTES - 256 * 1024;

function isTurnRefusal(error: unknown): boolean {
  return (
    error instanceof CodexTurnTooLargeError ||
    error instanceof CodexRequestRejectedError ||
    error instanceof CodexUnsupportedMethodError
  );
}

export interface CodexRuntimeOptions {
  readonly spawner: IProcessSpawner;
  readonly selectionSnapshot: CodexSelectionSnapshotPort;
  readonly store: CodexThreadIdentityStore;
  readonly sink: ApprovalSink;
  readonly clock: Clock;
  readonly logger: CodexRuntimeLogger;
  readonly requestUserInput?: CodexApprovalBridgeOptions['requestUserInput'];
  readonly deliverUserInputAnswer?: (
    answer: CodexUserInputAnswer,
  ) => Promise<void>;
}

export interface CodexContextProcessOptions extends CodexRuntimeOptions {
  readonly executable: CodexExecutableSource;
  readonly apiCredential?: CodexApiLaunchCredentialPort;
  readonly modelProvider?: 'ptah-api';
}

interface Subscriber {
  readonly queue: CodexRuntimeEvent[];
  wake: () => void;
  closed: boolean;
  release: () => void;
}

/** Undefined means the root thread; null means an unrelated thread. */
export function childEventParent(
  threadId: string,
  rootThreadId: string,
  childTools: ReadonlyMap<string, string>,
): string | null | undefined {
  return threadId === rootThreadId
    ? undefined
    : (childTools.get(threadId) ?? null);
}

const MAX_EARLY_CHILD_EVENTS = 512;
const MAX_EARLY_CHILD_THREADS = 8;
const MAX_ORPHAN_EVENTS_PER_CHILD = 128;
const MAX_NATIVE_CHILDREN = 256;
// The card can only settle as failed with a message, so the text must say
// that Ptah stopped tracking the child, not that the child failed.
const NATIVE_CHILD_LIMIT_MESSAGE = `Not tracked: native child limit (${MAX_NATIVE_CHILDREN}) reached; the child may still be running.`;
const TERMINAL_TURN_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'interrupted',
]);
const PASSIVE_ITEM_TYPES = new Set([
  'userMessage',
  'agentMessage',
  'reasoning',
  'contextCompaction',
]);
const BACKGROUND_TERMINAL_CODES = new Set([
  'unauthorized',
  'usageLimitExceeded',
  'rateLimitExceeded',
  'modelNotFound',
]);
const backgroundHttpError = z.union([
  z
    .object({ httpConnectionFailed: z.object({ httpStatusCode: z.number() }) })
    .transform((error) => error.httpConnectionFailed),
  z
    .object({
      responseStreamConnectionFailed: z.object({ httpStatusCode: z.number() }),
    })
    .transform((error) => error.responseStreamConnectionFailed),
  z
    .object({
      responseStreamDisconnected: z.object({ httpStatusCode: z.number() }),
    })
    .transform((error) => error.responseStreamDisconnected),
  z
    .object({
      responseTooManyFailedAttempts: z.object({ httpStatusCode: z.number() }),
    })
    .transform((error) => error.responseTooManyFailedAttempts),
]);

function backgroundTerminalCode(info: unknown): string | undefined {
  if (typeof info === 'string' && BACKGROUND_TERMINAL_CODES.has(info))
    return info;
  if (typeof info !== 'object' || info === null) return undefined;
  const parsed = backgroundHttpError.safeParse(info);
  if (parsed.success && parsed.data.httpStatusCode === 401)
    return 'unauthorized';
  if (parsed.success && parsed.data.httpStatusCode === 429)
    return 'rateLimitExceeded';
  return undefined;
}

interface BackgroundProcessObserver {
  onBackgroundProcess?(process: {
    readonly exited: Promise<void>;
    forceKill(): Promise<void>;
  }): void;
}

interface NativeChildState {
  cardToolCallId: string;
  parentThreadId: string;
  agentPath: string;
  lastActivityKind: 'started' | 'interacted' | 'completed' | 'interrupted';
  cycleOrdinal: number;
  cycleId: string;
  lastTerminalKey?: string;
  lastActivityKey?: string;
  seenActivityKeys: Set<string>;
  turnCycleByTurnId: Map<string, string>;
}

/** Operations serialize RPC admission, never the lifetime of a running turn. */
class RuntimeContext implements CodexContext {
  /** The live thread identity, also kept in memory for ephemeral threads. */
  private committedIdentity?: CodexThreadIdentity;
  private verifiedModelProvider?: string;
  private readonly process: CodexAppServerProcess;
  private readonly translator: CodexEventTranslator;
  private bridge?: CodexApprovalBridge;
  private child?: SpawnedProcessHandle;
  private state: 'opening' | 'idle' | 'running' | 'interrupting' | 'closed' =
    'opening';
  private activeTurn?: string;
  private turnController = new AbortController();
  private contextController = new AbortController();
  private asyncInputController = new AbortController();
  private userInputAnswerHandler?: (
    answer: CodexUserInputAnswer,
  ) => Promise<void>;
  private readonly terminalTurns = new Set<string>();
  private readonly childTools = new Map<string, string>();
  private readonly knownChildParents = new Map<string, string>();
  private readonly childParentThreads = new Map<string, string>();
  private readonly childTurns = new Map<string, string>();
  private readonly pendingSpawns = new Map<string, Set<string>>();
  private readonly pendingChildParents = new Map<string, string>();
  private readonly unlinkedMethodsLogged = new Set<string>();
  private readonly earlyChildEvents = new Map<string, CodexRuntimeEvent[]>();
  private readonly nativeChildren = new Map<string, NativeChildState>();
  /** Native children shown as not tracked at the cache limit; never linked. */
  private readonly limitedNativeChildren = new Set<string>();
  private readonly pendingNativeTerminals: CodexRuntimeEvent[] = [];
  private pendingNativeOverflowLogged = false;
  private earlyChildCount = 0;
  private earlyChildOverflowLogged = false;
  private rootTerminalPending = false;
  private rootTerminalTimer?: ReturnType<typeof setTimeout>;
  private sequence = 0;
  private revision = 0;
  private turnRevision = 0;
  private sentInitialInput = false;
  private reportedModel: string | null = null;
  private reportedEffort: string | null = null;
  private turnHistory = false;
  private preserveTurnSettings = false;
  private settings: CodexTurnSettings;
  private levelPolicy: Pick<
    CodexExecutionProfile,
    'approvalPolicy' | 'sandboxPolicy'
  >;
  private wirePermissionLevel: CodexPermissionLevel;
  private activeTurnPermissionLevel?: CodexPermissionLevel;
  private operation: Promise<unknown> = Promise.resolve();
  private closing?: Promise<void>;
  private persistence?: Promise<void>;
  private readonly subscribers = new Set<Subscriber>();
  private readonly followUps = new Set<ReturnType<typeof setImmediate>>();
  private releaseTurnSignal?: () => void;
  private compacting?: Promise<void>;
  private finishCompact?: () => void;
  private compactTimer?: ReturnType<typeof setTimeout>;
  private interruptTimer?: ReturnType<typeof setTimeout>;
  private readonly targets = new Map<string, CodexPermissionRuleTarget>();
  /** Item ids already presented during the active turn. */
  private readonly asyncQuestionItems = new Set<string>();

  constructor(
    private readonly options: CodexContextProcessOptions,
    private readonly rules: CodexPermissionRuleStore,
    private readonly profile: CodexExecutionProfile & {
      /** Required for every API consumer and for subscription chat. */
      readonly admitChatDispatch?: (
        home: string,
        providerId: string,
      ) => Promise<boolean>;
    },
    private readonly generation: number,
    /** Consumer-specific thread config; dropped once the start/resume frame is sent. */
    private threadConfig: Record<string, CodexJsonValue> | undefined,
    private readonly release: () => void,
  ) {
    this.settings = {
      model: profile.model,
      effort: profile.effort,
      permissionLevel: profile.permissionLevel,
    };
    this.levelPolicy = {
      approvalPolicy: profile.approvalPolicy,
      sandboxPolicy: profile.sandboxPolicy,
    };
    this.wirePermissionLevel = profile.permissionLevel;
    this.translator = new CodexEventTranslator(profile.contextId, generation);
    const spawner: IProcessSpawner = {
      spawnProcess: (request) => {
        const child = options.spawner.spawnProcess(request);
        this.child = child;
        child.on('exit', this.onFailure);
        child.on('close', this.onFailure);
        child.on('error', this.onFailure);
        // Internal protocol failures close stdin even when no turn RPC is outstanding.
        child.stdin?.on('finish', this.onFailure);
        return child;
      },
    };
    this.process = new CodexAppServerProcess(
      spawner,
      options.executable,
      profile,
      {
        onNotification: (frame) => this.onNotification(frame),
        onRequest: async (frame, signal) => {
          if (
            !this.bridge ||
            !this.activeTurn ||
            (this.state !== 'running' && this.state !== 'interrupting')
          )
            throw new Error('Codex approval has no live turn');
          const requestedTurn = z
            .object({
              threadId: z.string(),
              turnId: z.string(),
            })
            .safeParse(frame.params);
          const approvalTurnId =
            requestedTurn.success &&
            this.childTools.has(requestedTurn.data.threadId) &&
            this.childTurns.get(requestedTurn.data.threadId) ===
              requestedTurn.data.turnId
              ? requestedTurn.data.turnId
              : this.activeTurn;
          const result = await this.bridge.handle(
            frame,
            approvalTurnId,
            AbortSignal.any([signal, this.turnController.signal]),
          );
          if (result.followUpMessage !== undefined) {
            const text = result.followUpMessage;
            const turnId = approvalTurnId;
            // dispatchApproval writes the returned response in its promise continuation.
            // The next event-loop check phase is strictly after that microtask writer.
            const handle = setImmediate(() => {
              this.followUps.delete(handle);
              if (this.state === 'closed' || signal.aborted) return;
              void this.steer({ text }).catch((error: unknown) => {
                if (isTurnRefusal(error)) {
                  this.emitFollowUpRejected(turnId);
                } else this.onFailure();
              });
            });
            this.followUps.add(handle);
          }
          if (result.denialFeedback !== undefined) {
            const text = result.denialFeedback;
            const turnId = this.activeTurn;
            // Same ordering as an edit follow-up: the returned decline is written
            // before this check-phase steer. A refused or finished turn is logged
            // without the user's reason and never fails this reply.
            const handle = setImmediate(() => {
              this.followUps.delete(handle);
              if (
                this.state === 'closed' ||
                signal.aborted ||
                turnId === undefined
              )
                return;
              void this.deliverDenialFeedback(text, turnId);
            });
            this.followUps.add(handle);
          }
          return result.response;
        },
      },
      options.logger,
      undefined,
      undefined,
      options.apiCredential,
    );
    if (this.ephemeral) {
      const observer = profile as CodexExecutionProfile &
        BackgroundProcessObserver;
      observer.onBackgroundProcess?.(this.process);
    }
  }

  stderrTail(maxBytes?: number): string {
    return this.process.stderrTail(maxBytes);
  }

  get exited(): Promise<void> {
    return this.process.exited;
  }

  setUserInputAnswerHandler(
    handler: ((answer: CodexUserInputAnswer) => Promise<void>) | undefined,
  ): void {
    this.userInputAnswerHandler = handler;
  }

  cancelPendingUserInput(): void {
    this.ensureAsyncInputController().abort();
    if (this.state !== 'closed') {
      this.asyncInputController = new AbortController();
    }
  }

  private ensureContextController(): AbortController {
    this.contextController ??= new AbortController();
    return this.contextController;
  }

  private ensureAsyncInputController(): AbortController {
    this.asyncInputController ??= new AbortController();
    return this.asyncInputController;
  }

  private asyncQuestionSignal(): AbortSignal {
    return AbortSignal.any([
      this.ensureContextController().signal,
      this.ensureAsyncInputController().signal,
    ]);
  }

  get identity(): CodexThreadIdentity {
    if (!this.committedIdentity)
      throw new Error('Codex identity is not committed');
    return this.committedIdentity;
  }

  get hasTurnHistory(): boolean {
    return this.turnHistory;
  }

  reportedSettings(): { model: string | null; effort: string | null } {
    return { model: this.reportedModel, effort: this.reportedEffort };
  }

  effectiveRoute() {
    if (this.state !== 'idle' || this.ephemeral || !this.settings.model)
      return undefined;
    const sandbox = this.levelPolicy.sandboxPolicy;
    return {
      target: this.identity.providerId,
      model: this.settings.model,
      permission: this.turnPermissionLevel,
      network:
        sandbox.mode === 'danger-full-access' ||
        (sandbox.mode === 'workspace-write' && sandbox.networkAccess)
          ? ('allow' as const)
          : ('deny' as const),
    };
  }

  get turnPermissionLevel(): CodexPermissionLevel {
    if (this.state === 'running' || this.state === 'interrupting')
      return (
        this.activeTurnPermissionLevel ??
        this.settings.permissionLevel ??
        this.profile.permissionLevel
      );
    return this.settings.permissionLevel ?? this.profile.permissionLevel;
  }

  private get ephemeral(): boolean {
    return this.profile?.consumer === 'background';
  }

  private get toolsOff(): boolean {
    return this.ephemeral && this.profile.background?.toolPolicy === 'none';
  }

  private checkBackgroundItems(
    items: readonly { readonly type: string }[],
  ): void {
    if (
      this.toolsOff &&
      items.some((item) => !PASSIVE_ITEM_TYPES.has(item.type))
    ) {
      throw new Error('Codex tools-off thread reported tool activity');
    }
  }

  private resolveLevelPolicy(level: CodexPermissionLevel) {
    return resolveCodexLevelPolicy(
      this.profile.consumer,
      level,
      this.profile.cwd,
      this.profile.codexSandboxMode,
      this.profile.background?.toolPolicy,
    );
  }

  async open(
    resume?: CodexThreadIdentity,
    preserveTurnSettings = false,
  ): Promise<void> {
    const api = this.profile.providerId === 'codex-api';
    if (
      resume &&
      (resume.providerId !== this.profile.providerId ||
        resume.apiTransport !== (api ? 'env-key' : undefined))
    )
      throw new Error(
        'This thread was created under a different Codex provider or legacy login. Start a new thread to continue.',
      );
    if (this.options.modelProvider !== (api ? 'ptah-api' : undefined))
      throw new CodexApiOpenError('codexApiProviderUnsupported');
    if (resume && this.ephemeral)
      throw new Error('Codex background threads require a fresh open');
    this.turnHistory = resume !== undefined;
    this.preserveTurnSettings = this.turnHistory && preserveTurnSettings;
    await this.process.start();
    if (this.process.verifiedCodexHome !== this.profile.normalizedHome) {
      if (api) this.onFailure();
      throw new CodexHomeMismatchError();
    }
    const instructions = [
      this.profile.developerPrompt,
      this.profile.outputStyle,
      ...this.profile.instructionSources.map((source) => source.content),
    ]
      .filter(Boolean)
      .join('\n\n');
    const threadConfig = this.threadConfig;
    const threadPolicy = this.ephemeral
      ? this.resolveLevelPolicy(this.profile.permissionLevel)
      : this.profile;
    const params = codexRequestSchemas['thread/start'].params.parse({
      cwd: this.profile.cwd,
      ...(this.profile.model === undefined
        ? {}
        : { model: this.profile.model }),
      ...(this.options.modelProvider
        ? { modelProvider: this.options.modelProvider }
        : {}),
      approvalPolicy: threadPolicy.approvalPolicy,
      approvalsReviewer: 'user',
      sandbox: threadPolicy.sandboxPolicy.mode,
      ...(this.profile.systemPrompt !== undefined
        ? { baseInstructions: this.profile.systemPrompt }
        : {}),
      ...(instructions ? { developerInstructions: instructions } : {}),
      ...(threadConfig && Object.keys(threadConfig).length > 0
        ? { config: threadConfig }
        : {}),
      ...(this.ephemeral ? { ephemeral: true } : {}),
    });
    this.threadConfig = undefined;
    if (this.requiresAdmission) await this.requireChatPayer();
    const result = resume
      ? await this.process.request('thread/resume', {
          ...params,
          threadId: resume.threadId,
        })
      : await this.process.request('thread/start', params);
    // The protocol requires modelProvider. API admission additionally needs
    // positive confirmation even if a transport omits that field.
    if (
      (api && result.modelProvider !== 'ptah-api') ||
      (this.profile.providerId === 'openai-codex' &&
        result.modelProvider !== undefined &&
        result.modelProvider !== 'openai')
    ) {
      this.onFailure();
      throw new CodexApiOpenError('codexApiProviderUnsupported');
    }
    this.verifiedModelProvider = result.modelProvider;
    if (resume && result.thread.id !== resume.threadId)
      throw new Error('Codex resumed a different thread');
    if (this.isClosed()) throw new Error('Codex context closed');
    this.translator.setThreadModel(result.thread.id, result.model);
    this.reportedModel = result.model;
    this.reportedEffort = result.reasoningEffort ?? null;
    const identity: CodexThreadIdentity = Object.freeze({
      threadId: result.thread.id,
      contextId: this.profile.contextId,
      processGeneration: this.generation,
      normalizedHome: this.profile.normalizedHome,
      workspaceId: this.profile.workspaceId,
      providerId: this.profile.providerId,
      ...(api ? { apiTransport: 'env-key' as const } : {}),
      profileFingerprint: this.profile.profileFingerprint,
    });
    if (this.ephemeral) {
      this.committedIdentity = identity;
    } else {
      this.persistence = this.options.store.persist(identity).then(() => {
        this.committedIdentity = identity;
      });
      await this.persistence;
    }
    if (this.isClosed()) throw new Error('Codex context closed');
    if (resume)
      this.seedSubagentActivity({
        rootThreadId: result.thread.id,
        threads: [result.thread],
      });
    this.bridge = new CodexApprovalBridge({
      identity,
      sink: this.options.sink,
      rules: this.rules,
      clock: this.options.clock,
      permissionLevel: () => this.turnPermissionLevel,
      isCurrent: (correlation) =>
        this.state === 'running' &&
        (correlation.turnId === this.activeTurn ||
          [...this.childTurns.values()].includes(correlation.turnId)) &&
        correlation.processGeneration === this.generation,
      isWritable: () => this.state !== 'closed',
      isChildTurn: (threadId, turnId) =>
        this.childTools.has(threadId) &&
        this.childTurns.get(threadId) === turnId &&
        !this.terminalTurns.has(turnId),
      close: this.onFailure,
      logger: this.options.logger,
      requestUserInput: this.options.requestUserInput,
      resolveTarget: (request) =>
        typeof request.details['itemId'] === 'string'
          ? this.targets.get(request.details['itemId'])
          : undefined,
    });
    this.state = 'idle';
  }

  events(signal: AbortSignal): AsyncIterable<CodexRuntimeEvent> {
    const subscriber: Subscriber = {
      queue: [],
      wake: () => undefined,
      closed: false,
      release: () => undefined,
    };
    subscriber.release = () => {
      subscriber.closed = true;
      signal.removeEventListener('abort', abort);
      this.subscribers.delete(subscriber);
      subscriber.wake();
    };
    const abort = () => {
      subscriber.queue.length = 0;
      subscriber.release();
    };
    if (!signal.aborted && this.state !== 'closed') {
      this.subscribers.add(subscriber);
      signal.addEventListener('abort', abort, { once: true });
      for (const event of this.pendingNativeTerminals)
        subscriber.queue.push({ ...event, sequence: ++this.sequence });
      this.pendingNativeTerminals.length = 0;
    } else subscriber.closed = true;
    // Registration happens above, before the first next() call.
    return {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          while (!signal.aborted) {
            const event = subscriber.queue.shift();
            if (event) return { value: event, done: false };
            if (subscriber.closed) break;
            await new Promise<void>((resolve) => {
              subscriber.wake = resolve;
            });
          }
          subscriber.release();
          return { value: undefined, done: true };
        },
        return: async () => {
          subscriber.queue.length = 0;
          subscriber.release();
          return { value: undefined, done: true };
        },
      }),
    };
  }

  private emit(event: CodexRuntimeEvent): void {
    const ordered = { ...event, sequence: ++this.sequence };
    if (
      event.type === 'terminal' &&
      event.native &&
      this.subscribers.size === 0
    ) {
      if (this.pendingNativeTerminals.length < 64)
        this.pendingNativeTerminals.push(ordered);
      else if (!this.pendingNativeOverflowLogged) {
        this.pendingNativeOverflowLogged = true;
        this.options.logger.error('Codex pending native terminal overflow', {
          reason:
            'No subscriber received a native child terminal within the buffer limit',
        });
      }
    }
    for (const subscriber of this.subscribers) {
      if (subscriber.queue.length >= 1024) {
        subscriber.queue.length = 0;
        subscriber.queue.push({
          ...ordered,
          type: 'error',
          error: {
            code: 'codexSubscriberOverflow',
            message: 'Codex event subscription exceeded its buffer limit.',
            retryable: true,
          },
        });
        subscriber.release();
        continue;
      }
      subscriber.queue.push(ordered);
      subscriber.wake();
    }
  }

  private onNotification(
    frame: Parameters<CodexAppServerHandlers['onNotification']>[0],
  ): void {
    if (this.state === 'closed') return;
    if (
      this.toolsOff &&
      (frame.method === 'item/started' || frame.method === 'item/completed')
    ) {
      this.checkBackgroundItems([
        codexNotificationSchemas[frame.method].parse(frame.params).item,
      ]);
    }
    const backgroundTurn =
      this.ephemeral &&
      (frame.method === 'turn/started' || frame.method === 'turn/completed')
        ? codexNotificationSchemas[frame.method].parse(frame.params).turn
        : undefined;
    if (backgroundTurn) this.checkBackgroundItems(backgroundTurn.items);
    if (!this.committedIdentity) return;
    if (frame.method === 'thread/started') {
      const started = z
        .object({
          thread: z.object({
            id: z.string(),
            parentThreadId: z.string().nullish(),
            model: z.string().nullish(),
          }),
        })
        .safeParse(frame.params);
      if (started.success && started.data.thread.model)
        this.translator.setThreadModel(
          started.data.thread.id,
          started.data.thread.model,
        );
      if (started.success && started.data.thread.parentThreadId) {
        const parentId = started.data.thread.parentThreadId;
        if (this.pendingChildParents.size >= 256) {
          const oldest = this.pendingChildParents.keys().next().value;
          if (oldest) this.pendingChildParents.delete(oldest);
        }
        this.pendingChildParents.set(started.data.thread.id, parentId);
        const candidates = this.pendingSpawns.get(parentId);
        if (candidates?.size === 1) {
          const toolId = [...candidates][0];
          if (toolId) this.linkChild(started.data.thread.id, toolId, parentId);
        }
      }
    }
    const params = frame.params;
    if (
      typeof params === 'object' &&
      params !== null &&
      !Array.isArray(params) &&
      typeof params['threadId'] === 'string' &&
      params['threadId'] !== this.identity.threadId
    ) {
      const threadId = params['threadId'];
      const trailingUsage =
        frame.method === 'thread/tokenUsage/updated' &&
        typeof params['turnId'] === 'string' &&
        this.terminalTurns.has(params['turnId']);
      const native = this.nativeChildren?.get(threadId);
      if (native && !this.childTools.has(threadId))
        this.linkChild(threadId, native.cardToolCallId, native.parentThreadId);
      // A parent hint means the native activity can still provide the card id.
      if (
        !this.childTools.has(threadId) &&
        !trailingUsage &&
        !this.pendingChildParents.has(threadId) &&
        (!this.activeTurn ||
          this.pendingSpawns.get(this.identity.threadId)?.size)
      )
        this.linkChild(threadId, threadId);
      if (
        this.unlinkedMethodsLogged.size < 32 &&
        !this.unlinkedMethodsLogged.has(frame.method)
      ) {
        this.unlinkedMethodsLogged.add(frame.method);
        this.options.logger.debug('Codex child thread notification', {
          method: frame.method,
          fields: Object.keys(params).sort().join(','),
        });
      }
    }
    if (frame.method === 'thread/settings/updated') {
      const settings = z
        .object({
          threadId: z.string(),
          threadSettings: z.object({
            model: z.string().min(1),
            effort: z.string().nullish(),
            reasoningEffort: z.string().nullish(),
          }),
        })
        .safeParse(frame.params);
      if (settings.success) {
        const { threadId, threadSettings } = settings.data;
        this.translator.setThreadModel(threadId, threadSettings.model);
        if (threadId === this.identity.threadId) {
          this.reportedModel = threadSettings.model;
          if (
            'effort' in threadSettings ||
            'reasoningEffort' in threadSettings
          ) {
            this.reportedEffort =
              threadSettings.effort?.trim() ||
              threadSettings.reasoningEffort?.trim() ||
              null;
          }
        }
      }
    }
    // Compaction owns admission, so thread item activity belongs to its work.
    if (
      this.finishCompact &&
      typeof frame.params === 'object' &&
      frame.params !== null &&
      !Array.isArray(frame.params) &&
      frame.params['threadId'] === this.identity.threadId &&
      (frame.method.startsWith('item/') || frame.method.startsWith('turn/'))
    )
      this.resetCompactWatchdog();
    if (frame.method === 'item/started' || frame.method === 'item/completed') {
      const parsed = codexNotificationSchemas[frame.method].parse(frame.params);
      // Native activity links its child after admission, under the canonical
      // card id; a pending spawn guess could flush buffered events to a wrong card.
      if (
        (parsed.threadId === this.identity.threadId &&
          parsed.turnId === this.activeTurn) ||
        this.childTools.has(parsed.threadId)
      ) {
        if (this.childTools.has(parsed.threadId))
          this.bindChildTurn(parsed.threadId, parsed.turnId);
        const item = parsed.item;
        if (item.type === 'fileChange' && 'changes' in item)
          this.targets.set(item.id, {
            kind: 'fileChange',
            paths: item.changes.map((change) => change.path),
          });
        if (item.type === 'mcpToolCall' && 'server' in item && 'tool' in item)
          this.targets.set(item.id, {
            kind: 'mcpElicitation',
            server: item.server,
            tool: item.tool,
          });
      }
    }
    if (frame.method === 'turn/started') {
      const parsed = codexNotificationSchemas['turn/started'].parse(
        frame.params,
      );
      const knownParent = this.knownChildParents.get(parsed.threadId);
      if (knownParent && !this.childTools.has(parsed.threadId))
        this.linkChild(parsed.threadId, knownParent);
      if (
        parsed.threadId === this.identity.threadId &&
        !this.terminalTurns.has(parsed.turn.id)
      ) {
        if (this.state === 'idle')
          this.activeTurnPermissionLevel = this.wirePermissionLevel;
        this.activeTurn = parsed.turn.id;
        this.state = 'running';
      }
      if (this.childTools.has(parsed.threadId))
        this.bindChildTurn(parsed.threadId, parsed.turn.id);
    }
    for (let event of this.translator.translate(frame)) {
      if (event.type === 'terminal' && event.error && backgroundTurn?.error) {
        const code = backgroundTerminalCode(
          backgroundTurn.error.codexErrorInfo,
        );
        if (code) event = { ...event, error: { ...event.error, code } };
      }
      // Events of an untracked child are dropped; its card says so.
      if (this.limitedNativeChildren.has(event.threadId)) continue;
      let linkNative = false;
      if (event.type === 'subagentActivity') {
        const activity = this.applyNativeActivity(event);
        if (!activity) continue;
        event = activity;
        // A limited child is not tracked, so its own events stay unlinked.
        linkNative =
          activity.limitMessage === undefined &&
          this.childTools.get(event.agentThreadId) !== event.cardToolCallId;
      }
      let parentToolUseId = childEventParent(
        event.threadId,
        this.identity.threadId,
        this.childTools,
      );
      if (
        parentToolUseId === null &&
        event.type === 'usage' &&
        this.terminalTurns.has(event.turnId)
      )
        parentToolUseId = this.knownChildParents.get(event.threadId) ?? null;
      if (parentToolUseId === null) {
        this.bufferEarlyChild(event);
        continue;
      }
      if (parentToolUseId === undefined && this.terminalTurns.has(event.turnId))
        continue;
      if (event.type === 'toolStarted' && event.toolName === 'spawnAgent') {
        const pending =
          this.pendingSpawns.get(event.threadId) ?? new Set<string>();
        pending.add(event.toolId);
        this.pendingSpawns.set(event.threadId, pending);
        for (const [childId, parentId] of this.pendingChildParents)
          if (parentId === event.threadId && pending.size === 1)
            this.linkChild(childId, event.toolId, event.threadId);
      }
      if (event.type === 'toolCompleted')
        this.pendingSpawns.get(event.threadId)?.delete(event.toolId);
      this.admitEvent(event, parentToolUseId);
      if (linkNative && event.type === 'subagentActivity')
        this.linkChild(
          event.agentThreadId,
          event.cardToolCallId,
          event.threadId,
        );
      if (
        (event.type === 'toolStarted' || event.type === 'toolCompleted') &&
        event.agentThreadIds
      ) {
        for (const childId of event.agentThreadIds) {
          if (childId !== this.identity.threadId && childId !== event.threadId)
            this.linkChild(childId, event.toolId);
        }
      }
    }
  }

  /** Prime canonical child links before admitting resumed child notifications. */
  seedSubagentActivity(history: CodexSessionHistory): void {
    const root = history.threads.find(
      (thread) => thread.id === history.rootThreadId,
    );
    if (!root) return;
    const cycles = new Map<string, string[]>();
    for (const thread of history.threads)
      for (const turn of thread.turns) {
        for (const item of turn.items) {
          const parsed = knownItem.safeParse(item);
          if (!parsed.success || parsed.data.type !== 'subAgentActivity')
            continue;
          const nativeItem = parsed.data;
          const activity: Extract<
            CodexRuntimeEvent,
            { type: 'subagentActivity' }
          > = {
            type: 'subagentActivity',
            contextId: this.profile.contextId,
            processGeneration: this.generation,
            threadId: thread.id,
            turnId: turn.id,
            sequence: 0,
            activityId: nativeItem.id,
            cardToolCallId: nativeItem.id,
            agentThreadId: nativeItem.agentThreadId,
            agentPath: nativeItem.agentPath,
            kind: nativeItem.kind,
            cycleOrdinal: 0,
            cycleId: '',
            ...(nativeItem.model == null ? {} : { model: nativeItem.model }),
            ...(nativeItem.reasoningEffort == null
              ? {}
              : { reasoningEffort: nativeItem.reasoningEffort }),
          };
          const applied = this.applyNativeActivity(activity);
          if (
            applied &&
            applied.limitMessage === undefined &&
            (applied.kind === 'started' || applied.kind === 'interacted')
          ) {
            const childCycles = cycles.get(applied.agentThreadId) ?? [];
            childCycles.push(applied.cycleId);
            cycles.set(applied.agentThreadId, childCycles);
          }
        }
      }
    for (const child of history.threads) {
      const state = this.nativeChildren.get(child.id);
      if (!state) continue;
      let current: (typeof child.turns)[number] | undefined;
      for (const [index, turn] of child.turns.entries()) {
        const cycle = cycles.get(child.id)?.[index] ?? state.cycleId;
        state.turnCycleByTurnId.set(turn.id, cycle);
        if (cycle === state.cycleId) current = turn;
      }
      // Only the current cycle decides eviction; an older terminal turn must
      // not mark a later active cycle terminal.
      if (current)
        state.lastTerminalKey = TERMINAL_TURN_STATUSES.has(current.status)
          ? JSON.stringify([
              child.id,
              state.cycleId,
              current.status,
              current.id,
            ])
          : undefined;
      this.linkChild(child.id, state.cardToolCallId, state.parentThreadId);
    }
    for (const [childId, state] of this.nativeChildren)
      if (!this.childTools.has(childId))
        this.linkChild(childId, state.cardToolCallId, state.parentThreadId);
  }

  private applyNativeActivity(
    event: Extract<CodexRuntimeEvent, { type: 'subagentActivity' }>,
  ): Extract<CodexRuntimeEvent, { type: 'subagentActivity' }> | undefined {
    const key = JSON.stringify([
      event.threadId,
      event.turnId,
      event.activityId,
      event.kind,
    ]);
    // The card of a limited child already settled as not tracked; later
    // activity must not reopen it as a tracked cycle.
    if (this.limitedNativeChildren.has(event.agentThreadId)) return undefined;
    let state = this.nativeChildren.get(event.agentThreadId);
    if (!state) {
      if (event.kind !== 'started') {
        this.options.logger.debug('Codex native activity for unknown child', {
          agentThreadId: event.agentThreadId,
          kind: event.kind,
        });
        return undefined;
      }
      if (this.nativeChildren.size >= MAX_NATIVE_CHILDREN) {
        const oldest = [...this.nativeChildren].find(
          ([, child]) => child.lastTerminalKey,
        )?.[0];
        if (!oldest) {
          // Every tracked child is active. Keep them, and show the new child
          // as limited instead of dropping it without a card.
          this.options.logger.warn('Codex native child cache overflow', {
            agentThreadId: event.agentThreadId,
            reason:
              'All tracked children are active; the new child is shown as limited',
          });
          this.markNativeChildLimited(event.agentThreadId);
          return {
            ...event,
            cardToolCallId: event.activityId,
            cycleOrdinal: 1,
            cycleId: `${event.agentThreadId}:1`,
            limitMessage: NATIVE_CHILD_LIMIT_MESSAGE,
          };
        }
        this.nativeChildren.delete(oldest);
      }
      state = {
        cardToolCallId: event.activityId,
        parentThreadId: event.threadId,
        agentPath: event.agentPath,
        lastActivityKind: event.kind,
        cycleOrdinal: 0,
        cycleId: '',
        seenActivityKeys: new Set(),
        turnCycleByTurnId: new Map(),
      };
      this.nativeChildren.set(event.agentThreadId, state);
    }
    if (state.seenActivityKeys.has(key)) return undefined;
    state.seenActivityKeys.add(key);
    state.lastActivityKey = key;
    state.lastActivityKind = event.kind;
    if (event.kind === 'started' || event.kind === 'interacted') {
      state.cycleOrdinal++;
      state.cycleId = `${event.agentThreadId}:${state.cycleOrdinal}`;
      state.lastTerminalKey = undefined;
    }
    state.agentPath = event.agentPath;
    if (event.kind === 'completed' || event.kind === 'interrupted')
      state.lastTerminalKey = JSON.stringify([
        event.agentThreadId,
        state.cycleId,
        event.kind,
      ]);
    return {
      ...event,
      cardToolCallId: state.cardToolCallId,
      cycleOrdinal: state.cycleOrdinal,
      cycleId: state.cycleId,
    };
  }

  /** Remove any tentative link of an untracked child and block later links. */
  private markNativeChildLimited(threadId: string): void {
    if (this.limitedNativeChildren.size >= MAX_NATIVE_CHILDREN) {
      const oldest = this.limitedNativeChildren.values().next().value;
      if (oldest !== undefined) this.limitedNativeChildren.delete(oldest);
    }
    this.limitedNativeChildren.add(threadId);
    this.childTools.delete(threadId);
    this.childParentThreads.delete(threadId);
    this.knownChildParents.delete(threadId);
    this.pendingChildParents.delete(threadId);
    this.childTurns.delete(threadId);
    const buffered = this.earlyChildEvents.get(threadId);
    if (buffered) {
      this.earlyChildEvents.delete(threadId);
      this.earlyChildCount -= buffered.length;
    }
  }

  private bindChildTurn(threadId: string, turnId: string): void {
    this.childTurns.set(threadId, turnId);
    const state = this.nativeChildren?.get(threadId);
    if (state && !state.turnCycleByTurnId.has(turnId))
      state.turnCycleByTurnId.set(turnId, state.cycleId);
  }

  private linkChild(
    threadId: string,
    toolId: string,
    parentThreadId = this.identity.threadId,
  ): void {
    if (threadId === this.identity.threadId) return;
    if (this.limitedNativeChildren.has(threadId)) return;
    const native = this.nativeChildren?.get(threadId);
    if (native && toolId === threadId) return;
    if (!this.knownChildParents.has(threadId))
      this.options.logger.info('Codex child linked', {
        parentThreadId,
        childThreadId: threadId,
      });
    else if (!this.childParentThreads.has(threadId))
      this.options.logger.debug('Codex child relinked', {
        childThreadId: threadId,
      });
    this.childParentThreads.set(threadId, parentThreadId);
    this.pendingChildParents.delete(threadId);
    if (
      !this.knownChildParents.has(threadId) &&
      this.knownChildParents.size >= 256
    ) {
      const oldest = this.knownChildParents.keys().next().value;
      if (oldest) {
        this.knownChildParents.delete(oldest);
        this.childParentThreads.delete(oldest);
        this.childTools.delete(oldest);
      }
      this.options.logger.error(
        'Codex child thread linkage cache limit reached',
        { reason: 'Oldest inactive child linkage was removed' },
      );
    }
    this.knownChildParents.set(threadId, toolId);
    this.childTools.set(threadId, toolId);
    const buffered = this.earlyChildEvents.get(threadId) ?? [];
    this.earlyChildEvents.delete(threadId);
    this.earlyChildCount -= buffered.length;
    for (const event of buffered) {
      const parentToolUseId = this.childTools.get(threadId);
      if (parentToolUseId) {
        this.bindChildTurn(threadId, event.turnId);
        this.admitEvent(event, parentToolUseId);
      }
    }
  }

  private bufferEarlyChild(event: CodexRuntimeEvent): void {
    // High-volume deltas are superseded by completed items; keep the bounded
    // buffer for terminal, usage and complete item events needed for accounting.
    if (
      event.type === 'textDelta' ||
      (event.type === 'reasoning' && event.phase === 'delta')
    )
      return;
    const current = this.earlyChildEvents.get(event.threadId);
    if (
      (current?.length ?? 0) >= MAX_ORPHAN_EVENTS_PER_CHILD ||
      this.earlyChildCount >= MAX_EARLY_CHILD_EVENTS ||
      (!current && this.earlyChildEvents.size >= MAX_EARLY_CHILD_THREADS)
    ) {
      // One report per root turn: a still-running unlinked child keeps
      // dropping events, and per-event logging would flood the log.
      if (!this.earlyChildOverflowLogged) {
        this.earlyChildOverflowLogged = true;
        this.options.logger.error('Codex early child event buffer overflow', {
          reason:
            'Native child linkage was not reported within the buffer limit',
        });
      }
      return;
    }
    const buffer = current ?? [];
    buffer.push(event);
    this.earlyChildEvents.set(event.threadId, buffer);
    this.earlyChildCount++;
  }

  private dropUnlinkedOrphans(): void {
    const dropped = [...this.earlyChildEvents].filter(
      ([id]) => !this.childTools.has(id),
    );
    if (dropped.length)
      this.options.logger.warn('Codex unlinked child events dropped', {
        threadIds: JSON.stringify(dropped.map(([id]) => id)),
        count: dropped.reduce((count, [, events]) => count + events.length, 0),
      });
    for (const [id, events] of dropped) {
      this.earlyChildEvents.delete(id);
      this.earlyChildCount -= events.length;
    }
    this.earlyChildOverflowLogged = false;
  }

  private admitEvent(
    event: CodexRuntimeEvent,
    parentToolUseId: string | undefined,
  ): void {
    const parentThreadId = this.childParentThreads.get(event.threadId);
    if (parentThreadId) event = { ...event, parentThreadId };
    if (
      parentThreadId &&
      (event.type === 'usage' || event.type === 'terminal') &&
      event.evidence
    )
      event = { ...event, evidence: { ...event.evidence, parentThreadId } };
    if (event.type === 'terminal') {
      if (parentToolUseId !== undefined) {
        const native = this.nativeChildren?.get(event.threadId);
        if (native) {
          const cycle = native.turnCycleByTurnId.get(event.turnId);
          if (!cycle || cycle !== native.cycleId) {
            this.options.logger.debug(
              'Codex stale or unknown native child terminal',
              {
                agentThreadId: event.threadId,
                turnId: event.turnId,
                cycleId: cycle ?? 'unknown',
              },
            );
            return;
          }
          const key = JSON.stringify([
            event.threadId,
            cycle,
            event.status,
            event.turnId,
          ]);
          if (native.lastTerminalKey === key) return;
          if (
            native.lastTerminalKey &&
            event.status !== 'failed' &&
            native.lastTerminalKey.startsWith(
              JSON.stringify([event.threadId, cycle]).slice(0, -1),
            )
          )
            return;
          native.lastTerminalKey = key;
          this.emit({
            ...event,
            parentToolUseId,
            native: {
              agentThreadId: event.threadId,
              activityId: native.cardToolCallId,
              cycleId: native.cycleId,
              cycleOrdinal: native.cycleOrdinal,
              kind: native.lastActivityKind,
            },
          });
          this.terminalTurns.add(event.turnId);
          return;
        }
        this.emit({ ...event, parentToolUseId });
        this.terminalTurns.add(event.turnId);
        this.childTools.delete(event.threadId);
        this.childParentThreads.delete(event.threadId);
        this.childTurns.delete(event.threadId);
        this.pendingSpawns.delete(event.threadId);
        if (
          this.rootTerminalPending &&
          ![...this.childTools.keys()].some(
            (id) => !this.nativeChildren.has(id),
          )
        )
          this.finishActiveTurn();
        return;
      }
      this.terminalTurns.add(event.turnId);
      if (event.turnId === this.activeTurn) {
        if (
          [...this.childTools.keys()].some(
            (id) => !this.nativeChildren?.has(id),
          ) &&
          event.status === 'completed'
        ) {
          this.rootTerminalPending = true;
          this.rootTerminalTimer = setTimeout(
            () => this.finishActiveTurn(),
            30_000,
          );
        } else this.finishActiveTurn();
      }
      this.finishCompact?.();
      this.dropUnlinkedOrphans();
      this.earlyChildOverflowLogged = false;
    }
    if (
      parentToolUseId === undefined &&
      event.type === 'compaction' &&
      event.phase !== 'started'
    )
      this.finishCompact?.();
    if (
      event.type === 'userInputAsync' &&
      (this.profile.consumer === 'chat' || this.profile.consumer === 'gateway')
    ) {
      const questionKey = `${event.threadId}:${event.itemId}`;
      if (this.asyncQuestionItems.has(questionKey)) {
        this.warnAsyncQuestion('duplicate');
        return;
      }
      this.asyncQuestionItems.add(questionKey);
      const card =
        event.presentation !== 'text' && this.askAsyncUserInput(event);
      if (!card)
        this.warnAsyncQuestion(
          event.presentation === 'text'
            ? 'already-streamed'
            : 'card-unavailable',
        );
      this.emit({
        ...event,
        ...(parentToolUseId === undefined ? {} : { parentToolUseId }),
        presentation: card ? 'card' : 'text',
        text:
          event.text ||
          event.questions.map((question) => question.title).join('\n'),
      });
    } else
      this.emit(
        parentToolUseId === undefined ? event : { ...event, parentToolUseId },
      );
  }

  private finishActiveTurn(): void {
    clearTimeout(this.rootTerminalTimer);
    this.rootTerminalTimer = undefined;
    this.rootTerminalPending = false;
    this.asyncQuestionItems.clear();
    this.activeTurn = undefined;
    this.activeTurnPermissionLevel = undefined;
    this.targets.clear();
    this.childTools.clear();
    this.childTurns.clear();
    this.pendingSpawns.clear();
    this.pendingChildParents.clear();
    this.dropUnlinkedOrphans();
    this.turnController.abort();
    this.releaseTurnSignal?.();
    this.releaseTurnSignal = undefined;
    clearTimeout(this.interruptTimer);
    this.interruptTimer = undefined;
    if (this.state !== 'closed') this.state = 'idle';
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operation.then(() => {
      this.assertOpen();
      return operation();
    });
    // degradation-audit: reported - The original next promise is returned to the caller with its rejection intact; only the admission queue recovers.
    this.operation = next.catch(() => undefined);
    return next;
  }

  private assertOpen(): void {
    if (this.state === 'closed' || this.state === 'opening')
      throw new CodexContextStateError(this.state);
  }

  private isClosed(): boolean {
    return this.state === 'closed';
  }

  async resolveSkillCommand(
    command: string,
    options?: { readonly forceReload?: boolean; readonly timeoutMs?: number },
  ): Promise<CodexTurnInput['skill']> {
    const token = command.trimStart().split(/\s/, 1)[0];
    if (!token?.startsWith('/') || token.length < 2) return undefined;
    const name = token.slice(1).toLowerCase();
    const entry = (
      await this.skillCommands(
        this.profile.cwd,
        options?.timeoutMs,
        options?.forceReload,
      )
    ).find(({ names }) => names.some((alias) => alias.toLowerCase() === name));
    return entry?.skill;
  }

  async listSkillCommands(
    cwd?: string,
    timeoutMs?: number,
  ): Promise<readonly string[]> {
    return [
      ...new Set(
        (await this.skillCommands(cwd, timeoutMs)).flatMap(
          ({ names }) => names,
        ),
      ),
    ];
  }

  private async skillCommands(
    cwd = this.profile.cwd,
    timeoutMs?: number,
    forceReload = false,
  ): Promise<
    { names: string[]; skill: NonNullable<CodexTurnInput['skill']> }[]
  > {
    this.assertOpen();
    try {
      const { data } = await this.process.request(
        'skills/list',
        {
          cwds: [cwd],
          ...(forceReload ? { forceReload: true } : {}),
        },
        timeoutMs,
      );
      return data
        .flatMap(({ skills }) => skills)
        .filter(({ enabled }) => enabled)
        .map(({ name, path, pluginId }) => {
          const names = [name];
          if (pluginId)
            names.push(
              `${pluginId}:${name}`,
              `${pluginId.split('@')[0]}:${name}`,
            );
          return { names, skill: { type: 'skill', name, path } };
        });
    } catch (error) {
      // Older app-server binaries may lack skill discovery.
      if (error instanceof CodexUnsupportedMethodError) return [];
      throw error;
    }
  }

  startTurn(input: CodexTurnInput): Promise<CodexTurnReceipt> {
    return this.serialize(() => this.start(input));
  }

  private wireInput(
    input: CodexTurnInput,
    method: 'turn/start' | 'turn/steer',
  ): CodexRequestParams<'turn/start'>['input'] {
    if (input.signal?.aborted) throw new Error('Codex turn aborted');
    if (typeof input.text !== 'string') throw new Error('Invalid Codex input');
    const initial = method === 'turn/start' && !this.sentInitialInput;
    const text =
      initial &&
      this.profile.enhancedPrompt &&
      this.profile.enhancedPrompt !== input.text
        ? `${this.profile.enhancedPrompt}\n\n${input.text}`
        : input.text;
    const items = [
      { type: 'text' as const, text },
      ...(input.skill ? [input.skill] : []),
      ...(input.attachments ?? (initial ? this.profile.attachments : [])).map(
        (attachment) =>
          attachment.type === 'image'
            ? {
                type: 'image' as const,
                url: `data:${attachment.mediaType};base64,${attachment.data}`,
              }
            : {
                type: 'mention' as const,
                name: attachment.path,
                path: attachment.path,
              },
      ),
    ];
    // Give input-specific guidance before the process checks the whole frame.
    const wireBytes = Buffer.byteLength(JSON.stringify(items));
    if (wireBytes > CODEX_MAX_TURN_INPUT_BYTES) {
      const imageBytes = items.reduce(
        (sum, item) => (item.type === 'image' ? sum + item.url.length : sum),
        0,
      );
      const category = imageBytes > wireBytes / 2 ? 'images' : 'text';
      this.options.logger.warn('Codex turn refused', {
        method,
        stage: 'input',
        byteSize: wireBytes,
        limitBytes: CODEX_MAX_TURN_INPUT_BYTES,
        category,
      });
      throw new CodexTurnTooLargeError(category, CODEX_MAX_TURN_INPUT_BYTES);
    }
    return items;
  }

  private async start(
    input: CodexTurnInput & { checkBeforeDispatch?: () => void },
  ): Promise<CodexTurnReceipt> {
    if (this.state !== 'idle') throw new Error('Codex turn is already active');
    const level = this.settings.permissionLevel ?? this.profile.permissionLevel;
    const levelPolicy = this.ephemeral
      ? this.resolveLevelPolicy(level)
      : this.levelPolicy;
    const params = codexRequestSchemas['turn/start'].params.parse({
      threadId: this.identity.threadId,
      input: this.wireInput(input, 'turn/start'),
      ...(this.settings.model === undefined
        ? {}
        : { model: this.settings.model }),
      // A lookup-only resume inherits thread effort until a turn selects one.
      ...(this.preserveTurnSettings && this.settings.effort === undefined
        ? {}
        : { effort: this.settings.effort ?? null }),
      approvalPolicy: levelPolicy.approvalPolicy,
      approvalsReviewer: 'user',
      cwd: this.profile.cwd,
      ...(input.outputSchema === undefined
        ? {}
        : { outputSchema: input.outputSchema }),
      sandboxPolicy:
        levelPolicy.sandboxPolicy.mode === 'workspace-write'
          ? {
              type: 'workspaceWrite',
              networkAccess: levelPolicy.sandboxPolicy.networkAccess,
              writableRoots: [...levelPolicy.sandboxPolicy.writableRoots],
              ...(this.ephemeral
                ? { excludeSlashTmp: true, excludeTmpdirEnvVar: true }
                : {}),
            }
          : levelPolicy.sandboxPolicy.mode === 'danger-full-access'
            ? { type: 'dangerFullAccess' }
            : { type: 'readOnly', networkAccess: false },
    });
    if (this.requiresAdmission) {
      await this.requireChatPayer();
      this.assertOpen();
      if (input.signal?.aborted) throw new Error('Codex turn aborted');
    }
    const checkDispatch:
      | ((actual: {
          target: string;
          model?: string;
          cwd?: string;
          permission: string;
          network: boolean;
        }) => void)
      | undefined = input.checkBeforeDispatch;
    checkDispatch?.({
      target: this.identity.providerId,
      model: params.model ?? undefined,
      cwd: params.cwd ?? undefined,
      permission: level,
      network: levelPolicy.sandboxPolicy.networkAccess,
    });
    input.beforeSubmit?.();
    const previousWirePermissionLevel = this.wirePermissionLevel;
    const previousTurnController = this.turnController;
    const previousTurnRevision = this.turnRevision;
    this.activeTurnPermissionLevel = level;
    this.state = 'running';
    this.turnController = new AbortController();
    this.turnRevision = this.revision;
    const previousThreadModel = this.translator.threadModel(
      this.identity.threadId,
    );
    try {
      this.wirePermissionLevel = level;
      // Usage notifications may arrive before the turn/start response. The
      // validated request is the effective model for this accepted turn.
      if (params.model)
        this.translator.setThreadModel(this.identity.threadId, params.model);
      const result = await this.process.request('turn/start', params);
      this.checkBackgroundItems(result.turn.items);
      if (!input.preservePendingUserInput) this.cancelPendingUserInput();
      const turnId = result.turn.id;
      if (params.model)
        this.translator.setTurnModel(
          this.identity.threadId,
          turnId,
          params.model,
        );
      this.sentInitialInput = true;
      this.turnHistory = true;
      this.assertOpen();
      if (!this.terminalTurns.has(turnId)) {
        this.activeTurn = turnId;
        this.bindTurnSignal(input.signal, turnId);
      }
      if (result.turn.status !== 'inProgress')
        this.onNotification({
          method: 'turn/completed',
          params: { threadId: this.identity.threadId, turn: result.turn },
        });
      return {
        threadId: this.identity.threadId,
        turnId,
        revision: this.turnRevision,
      };
    } catch (error) {
      if (isTurnRefusal(error)) {
        if (!this.activeTurn && !this.isClosed()) {
          // The rejected turn never ran, so later usage must not use its model.
          if (params.model)
            this.translator.restoreThreadModel(
              this.identity.threadId,
              previousThreadModel,
            );
          this.wirePermissionLevel = previousWirePermissionLevel;
          this.turnController.abort();
          this.turnController = previousTurnController;
          this.turnRevision = previousTurnRevision;
          this.state = 'idle';
          this.activeTurnPermissionLevel = undefined;
        }
        throw error;
      }
      this.onFailure();
      throw new Error('Codex turn start failed');
    }
  }

  /** Report a refused live follow-up once to the event stream. */
  private emitFollowUpRejected(turnId: string): void {
    // A late rejection must not follow the turn's terminal event.
    if (this.state === 'closed' || this.terminalTurns.has(turnId)) return;
    this.emit({
      ...this.identity,
      turnId,
      sequence: 0,
      type: 'error',
      error: {
        code: 'codexFollowUpRejected',
        message: 'Codex rejected the follow-up instruction.',
        retryable: true,
      },
    });
  }

  /** Deliver denial feedback or a question answer to the same live turn. */
  private deliverDenialFeedback(
    text: string,
    turnId: string,
    kind: 'denial' | 'user-input' = 'denial',
  ): Promise<boolean> {
    return this.serialize(async () => {
      if (
        this.state !== 'running' ||
        this.activeTurn !== turnId ||
        this.terminalTurns.has(turnId)
      ) {
        this.warnDenialFeedback('turn-ended', kind);
        return false;
      }
      try {
        if (this.requiresAdmission) {
          await this.requireChatPayer();
          if (this.activeTurn !== turnId) return false;
        }
        const steered = await this.process.request('turn/steer', {
          threadId: this.identity.threadId,
          expectedTurnId: turnId,
          input: this.wireInput({ text }, 'turn/steer'),
        });
        if (steered.turnId !== turnId) {
          this.warnDenialFeedback('failed', kind);
          if (kind === 'user-input') this.emitFollowUpRejected(turnId);
        }
        return true;
      } catch (error) {
        // degradation-audit: reported - A failed steer is logged without exposing the user's text.
        this.warnDenialFeedback(
          error instanceof CodexRequestRejectedError ||
            error instanceof CodexUnsupportedMethodError
            ? 'refused'
            : 'failed',
          kind,
        );
        if (
          kind === 'user-input' &&
          (error instanceof CodexRequestRejectedError ||
            error instanceof CodexUnsupportedMethodError)
        )
          this.emitFollowUpRejected(turnId);
        return true;
      }
    }).catch(() => {
      // degradation-audit: reported - A closed context cannot receive feedback; report the delivery failure.
      this.warnDenialFeedback('failed', kind);
      return false;
    });
  }

  /** Native async questions outlive their asking turn and are answered by steering or starting a follow-up turn. */
  private askAsyncUserInput(
    event: Extract<CodexRuntimeEvent, { type: 'userInputAsync' }>,
  ): boolean {
    const ask = this.options.requestUserInput;
    if (
      !ask ||
      this.state !== 'running' ||
      this.activeTurn !== event.turnId ||
      this.isClosed() ||
      this.turnController.signal.aborted
    )
      return false;
    const ids = event.questions.map((_, index) => `${event.itemId}:${index}`);
    const request: CodexApprovalRequest = {
      ...this.identity,
      turnId: event.turnId,
      requestId: event.itemId,
      kind: 'userInput',
      normalizedHome: this.profile.normalizedHome,
      workspaceId: this.profile.workspaceId,
      providerId: this.profile.providerId,
      message: event.text,
      details: {
        questions: event.questions.map((question, index) => ({
          id: ids[index],
          header: '',
          question: question.title,
          options: (question.options ?? []).map((label) => ({
            label,
            description: '',
          })),
        })),
      },
    };
    const signal = this.asyncQuestionSignal();
    let response: ReturnType<
      NonNullable<CodexRuntimeOptions['requestUserInput']>
    >;
    try {
      response = ask(request, signal);
    } catch {
      // degradation-audit: reported - the failure is logged by
      // warnDenialFeedback and false sends the question to the text fallback.
      this.warnDenialFeedback('failed', 'user-input');
      return false;
    }
    void response
      .then((answers) => {
        if (signal.aborted || this.isClosed()) {
          this.warnDenialFeedback('turn-ended', 'user-input');
          return;
        }
        if (!answers) {
          this.warnDenialFeedback('dismissed', 'user-input');
          return;
        }
        const pairs = event.questions.flatMap((question, index) => {
          const answer = answers[ids[index]]?.answers[0];
          return answer === undefined
            ? []
            : [`${JSON.stringify(question.title)}=${JSON.stringify(answer)}`];
        });
        if (!pairs.length) {
          this.warnDenialFeedback('dismissed', 'user-input');
          return;
        }
        const text = `User has answered your questions: ${pairs.join(', ')}. You can now continue with the user's answers in mind.`;
        void this.deliverAsyncUserInputAnswer({
          threadId: event.threadId,
          turnId: event.turnId,
          itemId: event.itemId,
          text,
        });
      })
      .catch(() => {
        if (!signal.aborted) this.warnDenialFeedback('failed', 'user-input');
      });
    return true;
  }

  private async deliverAsyncUserInputAnswer(
    answer: CodexUserInputAnswer,
  ): Promise<void> {
    const custom =
      this.userInputAnswerHandler ?? this.options.deliverUserInputAnswer;
    if (custom) {
      try {
        await custom(answer);
      } catch (error: unknown) {
        // degradation-audit: reported - consumer follow-up failures are logged without exposing user text.
        this.warnDenialFeedback(
          error instanceof CodexRequestRejectedError ||
            error instanceof CodexUnsupportedMethodError
            ? 'refused'
            : 'failed',
          'user-input',
        );
      }
      return;
    }
    const activeTurnId = this.activeTurn;
    if (
      this.state === 'running' &&
      activeTurnId !== undefined &&
      !this.terminalTurns.has(activeTurnId)
    ) {
      if (
        await this.deliverDenialFeedback(
          answer.text,
          activeTurnId,
          'user-input',
        )
      )
        return;
    }
    if (this.isClosed()) {
      this.warnDenialFeedback('turn-ended', 'user-input');
      return;
    }
    try {
      await this.startTurn({
        text: answer.text,
        preservePendingUserInput: true,
      });
    } catch (error: unknown) {
      // degradation-audit: reported - standalone post-turn answer delivery failures are logged without exposing user text.
      this.warnDenialFeedback(
        error instanceof CodexRequestRejectedError ||
          error instanceof CodexUnsupportedMethodError
          ? 'refused'
          : 'failed',
        'user-input',
      );
    }
  }

  private warnAsyncQuestion(
    cause: 'duplicate' | 'already-streamed' | 'card-unavailable',
  ): void {
    this.options.logger.warn(
      'Codex async question used text presentation or was already presented.',
      {
        code: 'codex-user-input-text-fallback',
        cause,
      },
    );
  }

  private warnDenialFeedback(
    cause: 'turn-ended' | 'refused' | 'failed' | 'dismissed',
    kind: 'denial' | 'user-input' = 'denial',
  ): void {
    this.options.logger.warn(
      kind === 'denial'
        ? 'Codex denial feedback was not delivered.'
        : 'Codex user answer was not delivered.',
      {
        code:
          kind === 'denial'
            ? 'codex-denial-feedback-undelivered'
            : 'codex-user-input-undelivered',
        cause,
      },
    );
  }

  steer(
    input: CodexTurnInput,
    expectedTurnId?: string,
  ): Promise<CodexTurnReceipt> {
    return this.serialize(async () => {
      if (
        expectedTurnId &&
        (this.state !== 'running' || this.activeTurn !== expectedTurnId)
      )
        throw new CodexRequestRejectedError(
          'turn/steer',
          -1,
          'codexTurnNoLongerActive',
        );
      if (this.state === 'idle') return this.start(input);
      if (this.state !== 'running' || !this.activeTurn)
        throw new Error('Codex turn cannot be steered');
      const activeTurnId = this.activeTurn;
      const wireInput = this.wireInput(input, 'turn/steer');
      if (this.requiresAdmission) {
        await this.requireChatPayer();
        if (input.signal?.aborted) throw new Error('Codex turn aborted');
        if (this.activeTurn !== activeTurnId)
          throw new CodexRequestRejectedError(
            'turn/steer',
            -1,
            'codexTurnNoLongerActive',
          );
      }
      input.beforeSubmit?.();
      try {
        const result = await this.process.request('turn/steer', {
          threadId: this.identity.threadId,
          expectedTurnId: activeTurnId,
          input: wireInput,
          ...(input.clientUserMessageId === undefined
            ? {}
            : { clientUserMessageId: input.clientUserMessageId }),
        });
        if (result.turnId !== activeTurnId)
          throw new Error('Codex steer identity mismatch');
        this.assertOpen();
        return {
          threadId: this.identity.threadId,
          turnId: result.turnId,
          revision: this.turnRevision,
        };
      } catch (error) {
        if (isTurnRefusal(error)) throw error;
        this.onFailure();
        throw new Error('Codex steer failed');
      }
    });
  }

  private bindTurnSignal(
    signal: AbortSignal | undefined,
    turnId: string,
  ): void {
    if (!signal) return;
    const abort = () => {
      void this.interrupt(turnId).catch((error: unknown) => {
        if (!(
          error instanceof CodexRequestRejectedError ||
          error instanceof CodexUnsupportedMethodError
        ))
          this.onFailure();
      });
    };
    signal.addEventListener('abort', abort, { once: true });
    this.releaseTurnSignal = () => signal.removeEventListener('abort', abort);
    if (signal.aborted) abort();
  }

  interrupt(turnId: string): Promise<boolean> {
    return this.serialize(async () => {
      if (this.activeTurn !== turnId) return false;
      this.state = 'interrupting';
      clearTimeout(this.interruptTimer);
      this.interruptTimer = setTimeout(() => this.onFailure(), 30_000);
      // Invalidate pending UI answers before asking the server to interrupt.
      this.turnController.abort();
      this.cancelPendingUserInput();
      try {
        await this.process.request('turn/interrupt', {
          threadId: this.identity.threadId,
          turnId,
        });
        // An RPC acknowledgement is not proof of terminal state. Admission remains blocked.
        return true;
      } catch (error) {
        if (
          error instanceof CodexRequestRejectedError ||
          error instanceof CodexUnsupportedMethodError
        ) {
          clearTimeout(this.interruptTimer);
          this.interruptTimer = undefined;
          if (this.activeTurn === turnId) {
            this.state = 'running';
            this.turnController = new AbortController();
          }
          if (error instanceof CodexUnsupportedMethodError) return false;
          throw error;
        }
        this.onFailure();
        return false;
      }
    });
  }

  updateNextTurn(patch: CodexTurnSettings): Promise<AppliedSettings> {
    return this.serialize(async () => {
      const parsed = z
        .strictObject({
          model: z.string().trim().min(1).optional(),
          effort: z.string().trim().min(1).optional(),
          permissionLevel: z
            .enum(['ask', 'plan', 'auto-edit', 'yolo'])
            .optional(),
        })
        .safeParse(patch);
      if (!parsed.success) throw new Error('Invalid Codex turn settings');
      const level = parsed.data.permissionLevel;
      if (level !== undefined && level !== this.settings.permissionLevel) {
        const nextPolicy = this.resolveLevelPolicy(level);
        const nextIdentity: CodexThreadIdentity = Object.freeze({
          ...this.identity,
          profileFingerprint: codexProfileFingerprint({
            providerId: this.profile.providerId,
            permissionLevel: level,
            codexSandboxMode: this.profile.codexSandboxMode,
            ...nextPolicy,
          }),
        });
        const nextSettings: CodexTurnSettings = {
          ...this.settings,
          ...(parsed.data.model !== undefined
            ? { model: parsed.data.model }
            : {}),
          ...('effort' in patch ? { effort: parsed.data.effort } : {}),
          permissionLevel: level,
        };
        const applySettings = () => {
          this.committedIdentity = nextIdentity;
          this.settings = nextSettings;
          this.levelPolicy = nextPolicy;
        };
        if (this.ephemeral) {
          applySettings();
        } else {
          this.persistence = this.options.store
            .persist(nextIdentity)
            .then(async () => {
              if (this.isClosed()) {
                try {
                  await this.options.store.markInactive(nextIdentity);
                } catch {
                  this.options.logger.error(
                    'Codex identity could not be marked inactive',
                  );
                }
                throw new Error('Codex context closed');
              }
              applySettings();
            });
          await this.persistence;
          if (this.isClosed()) throw new Error('Codex context closed');
        }
      } else {
        this.settings = {
          ...this.settings,
          ...(parsed.data.model !== undefined
            ? { model: parsed.data.model }
            : {}),
          ...('effort' in patch ? { effort: parsed.data.effort } : {}),
          ...(level !== undefined ? { permissionLevel: level } : {}),
        };
      }
      return { timing: 'nextTurn', revision: ++this.revision };
    });
  }

  private get requiresAdmission(): boolean {
    return (
      this.profile.providerId === 'codex-api' ||
      !!this.profile.admitChatDispatch
    );
  }

  private async requireChatPayer(): Promise<void> {
    const { normalizedHome, providerId, admitChatDispatch } = this.profile;
    if (providerId === 'codex-api') {
      // Before start/resume only the host and initialized child can be checked.
      const admitted =
        this.state === 'opening'
          ? await this.admitApiDispatch(true)
          : (await this.readBillingMode()) === 'api-key';
      if (admitted && !this.isClosed()) return;
      this.onFailure();
      throw new CodexApiOpenError('codexApiKeyUnavailable');
    }
    let admitted = false;
    let gateRefusal: Error | undefined;
    try {
      // Probe the actual child first. A transition during the probe must
      // still be refused by the host immediately before submitting.
      const mode = await this.readBillingMode();
      const matches = providerId === 'openai-codex' && mode === 'subscription';
      if (matches && admitChatDispatch && !this.isClosed())
        admitted = await admitChatDispatch(normalizedHome, providerId);
    } catch (error: unknown) {
      // Never propagate account probe or admission diagnostics to chat. A
      // refusal of the host spawn gate is no answer about the account: it
      // goes to the caller, and the context stays alive.
      if (isCodexSpawnRefusal(error)) gateRefusal = error;
    }
    if (gateRefusal) throw gateRefusal;
    const identity = this.committedIdentity;
    if (
      admitted &&
      !this.isClosed() &&
      this.process.verifiedCodexHome === normalizedHome &&
      (identity
        ? identity.processGeneration === this.generation &&
          identity.normalizedHome === normalizedHome &&
          identity.providerId === providerId
        : this.state === 'opening')
    )
      return;
    this.onFailure();
    throw new Error('Codex account unavailable for the selected connection.');
  }

  private async admitApiDispatch(opening: boolean): Promise<boolean> {
    const { normalizedHome, providerId, admitChatDispatch } = this.profile;
    const current = () => {
      if (this.isClosed() || this.process.verifiedCodexHome !== normalizedHome)
        return false;
      if (opening) return this.state === 'opening' && !this.committedIdentity;
      const identity = this.committedIdentity;
      return (
        this.state !== 'opening' &&
        this.verifiedModelProvider === 'ptah-api' &&
        identity?.processGeneration === this.generation &&
        identity.normalizedHome === normalizedHome &&
        identity.providerId === providerId &&
        identity.apiTransport === 'env-key'
      );
    };
    try {
      return (
        !!admitChatDispatch &&
        current() &&
        (await admitChatDispatch(normalizedHome, providerId)) &&
        current()
      );
    } catch {
      // degradation-audit: reported - host errors may include private data; they are treated as revocation.
      // Host errors may include sensitive details. Treat them as revocation.
      return false;
    }
  }

  async readBillingMode(): Promise<'api-key' | 'subscription' | 'unknown'> {
    if (this.profile?.providerId === 'codex-api') {
      if (await this.admitApiDispatch(false)) return 'api-key';
      if (this.state !== 'opening') this.onFailure();
      return 'unknown';
    }
    const { account } = await this.process.request(
      'account/read',
      { refreshToken: false },
      10_000,
      { timeoutScope: 'request' },
    );
    if (account?.type === 'apiKey') return 'api-key';
    if (account?.type === 'chatgpt') return 'subscription';
    return 'unknown';
  }

  listModels(): Promise<readonly CodexModelInfo[]> {
    return this.serialize(async () => {
      const models: CodexModelInfo[] = [];
      const cursors = new Set<string>();
      let cursor: string | undefined;
      try {
        for (let page = 0; page < 100; page++) {
          const result = await this.process.request('model/list', {
            limit: 100,
            ...(cursor !== undefined ? { cursor } : {}),
          });
          this.assertOpen();
          // Keep the public catalog shape stable as newer servers omit metadata.
          models.push(
            ...result.data.map((model) => ({
              id: model.id,
              model: model.model,
              displayName: model.displayName || model.model,
              description: model.description,
              isDefault: model.isDefault ?? false,
              ...(model.supportedReasoningEfforts === undefined
                ? {}
                : {
                    supportedEfforts: model.supportedReasoningEfforts.map(
                      (effort) => effort.reasoningEffort,
                    ),
                  }),
              ...(model.defaultReasoningEffort === undefined
                ? {}
                : {
                    defaultEffort: model.defaultReasoningEffort,
                  }),
            })),
          );
          if (result.nextCursor == null) return models;
          if (cursors.has(result.nextCursor)) break;
          cursors.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        throw new Error('Codex model pagination limit reached');
      } catch (error: unknown) {
        if (error instanceof CodexUnsupportedMethodError) throw error;
        throw new Error('Codex model listing failed', { cause: error });
      }
    });
  }

  private resetCompactWatchdog(): void {
    clearTimeout(this.compactTimer);
    // Summarization can be silent for a long time; only a long quiet period means a hang.
    this.compactTimer = setTimeout(() => this.onFailure(), 120_000);
  }

  compact(): Promise<void> {
    if (this.compacting) return this.compacting;
    this.compacting = this.serialize(async () => {
      if (this.state !== 'idle')
        throw new Error('Codex compaction requires an idle context');
      if (this.requiresAdmission) await this.requireChatPayer();
      const completed = new Promise<void>((resolve) => {
        this.finishCompact = resolve;
      });
      this.resetCompactWatchdog();
      try {
        await this.process.request('thread/compact/start', {
          threadId: this.identity.threadId,
        });
        await completed;
        this.assertOpen();
      } catch (error) {
        if (
          error instanceof CodexRequestRejectedError ||
          error instanceof CodexUnsupportedMethodError
        )
          throw error;
        this.onFailure();
        throw new Error('Codex compaction failed');
      } finally {
        clearTimeout(this.compactTimer);
        this.compactTimer = undefined;
        this.finishCompact = undefined;
      }
    }).finally(() => {
      this.compacting = undefined;
    });
    return this.compacting;
  }

  private readonly onFailure = (): void => {
    if (this.state !== 'closed') void this.close();
  };

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.state = 'closed';
    clearTimeout(this.compactTimer);
    clearTimeout(this.rootTerminalTimer);
    this.rootTerminalTimer = undefined;
    this.compactTimer = undefined;
    clearTimeout(this.interruptTimer);
    this.interruptTimer = undefined;
    this.turnController.abort();
    this.ensureContextController().abort();
    this.ensureAsyncInputController().abort();
    this.userInputAnswerHandler = undefined;
    this.finishCompact?.();
    this.bridge?.dispose();
    this.releaseTurnSignal?.();
    this.releaseTurnSignal = undefined;
    for (const timer of this.followUps) clearImmediate(timer);
    this.followUps.clear();
    if (this.activeTurn && !this.terminalTurns.has(this.activeTurn)) {
      this.terminalTurns.add(this.activeTurn);
      this.emit({
        ...this.identity,
        turnId: this.activeTurn,
        sequence: 0,
        type: 'terminal',
        status: 'failed',
        error: {
          code: 'codexContextClosed',
          message: 'Codex execution ended before completion.',
          retryable: false,
        },
      });
    }
    this.activeTurn = undefined;
    this.activeTurnPermissionLevel = undefined;
    this.translator.dispose();
    this.targets.clear();
    this.childTools.clear();
    this.childTurns.clear();
    this.knownChildParents.clear();
    this.pendingSpawns.clear();
    this.pendingChildParents.clear();
    this.earlyChildEvents.clear();
    this.earlyChildCount = 0;
    this.earlyChildOverflowLogged = false;
    for (const subscriber of this.subscribers) subscriber.release();
    this.closing = this.finishClose();
    return this.closing;
  }

  private async finishClose(): Promise<void> {
    await this.process.close();
    this.child?.off('exit', this.onFailure);
    this.child?.off('close', this.onFailure);
    this.child?.off('error', this.onFailure);
    this.child?.stdin?.off('finish', this.onFailure);
    try {
      await this.persistence;
    } catch {
      /* Failed persistence never adopts the orphan. */
    }
    if (this.committedIdentity && !this.ephemeral) {
      try {
        await this.options.store.markInactive(this.committedIdentity);
      } catch {
        this.options.logger.error(
          'Codex identity could not be marked inactive',
        );
      }
    }
    this.release();
  }
}

export { RuntimeContext };
