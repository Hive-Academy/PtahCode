import {
  piAgentOperation,
  PiInferenceQueue,
  PiSubagent,
  type PiDiscoverAgents,
} from './pi-subagent';
import { parsePiCommand } from './pi-command';
import type { PiHostOperation } from './pi-gate';
import { acceptsImages, thinkingLevel, thinkingMode } from './pi-capabilities';
import { RpcUserError } from '@ptah-extension/vscode-core';
import { redactDesktopToolInput } from '@ptah-extension/shared';
import { promptImages } from './pi-images';
import { piBillingBasis } from './pi-billing';
import type { PiHistoryBinding } from './pi-history';
import type {
  PiCompactionHookEvent,
  PiPromptExpansion,
  PiToolHookEvent,
  PiTurnEndHookEvent,
} from './pi-hooks';
import type { PiTokenCounts } from './pi-inference';
import { randomUUID } from 'node:crypto';
import type {
  PiChatRuntimePort,
  PiProviderSessionOpenRequest,
  ProviderSession,
  ProviderSessionEvent,
  ProviderSessionEventBody,
  ProviderTurnInput,
  ProviderTurnReceipt,
} from '@ptah-extension/provider-session-contracts';
import {
  PiOperationDeadline,
  deferred,
  failure,
  inferenceFailure,
  requireState,
  turnText,
  toolStarted,
  toolFailureReason,
  Turn,
  type Call,
  type PiOperation,
  type PiToolResult as BaseToolResult,
  PiEventSubscription,
  type PiProcess,
  type PiSpawnOptions,
} from './pi-isolation';
import {
  PiChannel,
  PI_CHUNK_BYTES,
  PI_INFERENCE_REQUEST_BYTES,
  PI_NATIVE_TOOLS,
  PI_RECORD_BYTES,
  PI_TOOL_REASON_BYTES,
  type PiToolImage,
  type PiHostMessage,
  type PiOpenMessage,
  type PiWorkerMessage,
} from './pi-protocol';

type Request = PiProviderSessionOpenRequest;
type Invoke = Extract<PiWorkerMessage, { type: 'invoke' }>;
type Inference = Extract<PiWorkerMessage, { type: 'inference' }>;
type Entry = Extract<PiWorkerMessage, { type: 'entry' }>;
export type { PiOperation } from './pi-isolation';
export type { PiToolImage } from './pi-protocol';
export type PiToolResult = BaseToolResult & {
  images?: PiToolImage[];
};
const PI_TURN_TRAFFIC_BYTES = 16 * PI_RECORD_BYTES;
const longTools = new Set([
  'Agent',
  'bash',
  'execute_code',
  'ptah_run_check',
  'ptah_run_check_wait',
  'ptah_agent_spawn',
  'ptah_agent_message',
]);
const quickTools = new Set([
  'read',
  'edit',
  'write',
  'tool_search',
  'TodoWrite',
]);
/** Browser approvals wait for the user, and an MCP server sets its own pace. */
const isLongTool = (name: string) =>
  longTools.has(name) ||
  name.includes('__') ||
  name.startsWith('ptah_browser_') ||
  !(name.startsWith('ptah_') || quickTools.has(name));
type Outcome = 'completed' | 'failed' | 'interrupted';
export interface PiJournalPort {
  create(request: Request, nativeId: string): PiHistoryBinding;
  delete?(binding: PiHistoryBinding): void;
  restore(request: Request): PiOpenMessage['history'];
  activeImageBytes?(nativeId: string): number;
  lastEffort?(nativeId: string): string | undefined;
  beginTurn(op: PiOperation): void;
  append(
    op: PiOperation,
    entry: Entry['entry'],
    displayText?: string,
    identity?: { clientMessageId?: string; peerLabel?: string },
  ): Promise<void>;
  endTurn(op: PiOperation, status: Outcome): void;
  pending(
    op: PiOperation,
    id: string,
    purpose: 'prompt' | 'continuation' | 'compaction',
  ): void;
  settle(op: PiOperation, id: string, counts: PiTokenCounts | null): void;
  close(nativeId: string): void;
}
export interface PiRuntimePorts {
  discoverAgents?: PiDiscoverAgents;
  /** A `commit` runs once the expanded turn was accepted by the runtime. */
  expandCommand?(
    request: Request,
    input: ProviderTurnInput,
  ): Promise<string | { text: string; commit?: () => void }>;
  generation: PiChatRuntimePort['generation'];
  selection: PiChatRuntimePort['selection'];
  describe(
    request: Request,
    context: {
      nativeSessionId: string;
      processGeneration: number;
      port: object;
      updateCatalog?(entries: PiOpenMessage['catalog']): void;
    },
    signal: AbortSignal,
  ): Promise<
    Pick<
      PiOpenMessage,
      'model' | 'catalog' | 'instructions' | 'toolProfile' | 'promptProfile'
    > & {
      readonly shellOwner?: string;
      readonly shellLedgerPath?: string;
    }
  >;
  isChatOpen?(runId: string): boolean;
  lifecycle?(event: {
    type: 'opened' | 'turn-started' | 'turn-ended' | 'turn-stopped' | 'closed';
    runId: string;
    nativeSessionId: string;
    processGeneration: number;
    turnId?: string;
    idle?: true;
  }): void;
  spawn(options?: PiSpawnOptions): PiProcess;
  gate(
    op: PiOperation,
    name: string,
    args: Invoke['args'],
    agent?: PiHostOperation<string>,
  ): Promise<PiToolResult>;
  inference(
    op: PiOperation,
    body: Inference['body'],
    onChunk: (sanitizedText: string) => Promise<void>,
  ): Promise<PiTokenCounts | undefined>;
  compacted?(native: string): void;
  /**
   * How long a cancelled turn waits for the worker to acknowledge before the
   * worker is stopped (default 2000 ms). A test on a slow runner can widen it;
   * the product keeps the default.
   */
  cancelAckMs?: number;
  journal: PiJournalPort;
  /** Remove stored keys from tool output before the chat shows it. */
  redact?(text: string): string;
  hooks?: {
    promptSubmitted(
      runId: string,
      prompt: string,
      expansion?: PiPromptExpansion,
    ): void;
    toolCompleted(runId: string, event: PiToolHookEvent): void;
    gateNotice?(runId: string, event: PiTurnEndHookEvent): string | void;
    turnEnded(runId: string, event: PiTurnEndHookEvent): void;
    compactionStarted(runId: string, event: PiCompactionHookEvent): void;
  };
}
export class PiLiveSession implements ProviderSession {
  readonly replay = [];
  private readonly opening = new AbortController();
  private idleRelease = false;
  private closeReported = false;
  private started = false;
  private child?: PiProcess;
  private readonly channel: PiChannel<'host'>;
  private readonly ready = deferred<void>();
  private readonly closed = deferred<void>();
  private closing = false;
  private exited = false;
  private readySeen = false;
  private journalClosed = false;
  private heartbeat?: ReturnType<typeof setInterval>;
  private deadline?: ReturnType<typeof setTimeout>;
  private killer?: ReturnType<typeof setTimeout>;
  private killDeadline?: ReturnType<typeof setTimeout>;
  private missed: string[] = [];
  private sequence = 0;
  private outputTurnId?: string;
  private bytes = 0;
  private sub?: PiEventSubscription;
  private turn?: Turn;
  private mode?: ReturnType<typeof thinkingMode>;
  private effort?: ReturnType<typeof thinkingLevel>;
  private effortRevision = 0;
  private lateSteer?: { turnId: string; requestId: string };
  private unlisten?: () => void;
  private unabort?: () => void;
  private rateSince = Date.now();
  private frames = 0;
  private descriptor?: Awaited<ReturnType<PiRuntimePorts['describe']>>;
  private pendingCatalog?: PiOpenMessage['catalog'];
  private catalogRevision = 0;
  private openCatalogRevision = 0;
  private lastPreTokens?: number;
  private readonly agents = new Set<Promise<string>>();

  constructor(
    private readonly ports: PiRuntimePorts,
    private readonly request: Request,
    readonly processGeneration: number,
    readonly nativeSessionId: string,
    readonly restoredContext: boolean,
    private readonly retired: () => void,
    private readonly enabledGeneration: number,
    private readonly delegate?: PiSubagent,
    private readonly queue = new PiInferenceQueue(),
  ) {
    this.channel = new PiChannel(
      'host',
      { generation: processGeneration, nonce: randomUUID() },
      (frame) => this.child?.post(frame),
      (bytes) => {
        this.bytes += bytes;
        if (this.turn) {
          this.turn.receivedBytes += bytes;
          requireState(this.turn.receivedBytes <= PI_TURN_TRAFFIC_BYTES);
        }
        requireState(this.bytes <= 2 * PI_RECORD_BYTES);
      },
    );
    // degradation-audit: reported — close() returns the original closed promise, including shutdown failures.
    void this.closed.promise.catch(() => undefined);
  }
  private notify(
    type: Parameters<NonNullable<PiRuntimePorts['lifecycle']>>[0]['type'],
    turnId?: string,
  ) {
    if (this.delegate) return;
    if (type === 'closed') {
      if (this.closeReported) return;
      this.closeReported = true;
    }
    try {
      this.ports.lifecycle?.({
        type,
        runId: this.request.runId,
        nativeSessionId: this.nativeSessionId,
        processGeneration: this.processGeneration,
        ...(turnId && { turnId }),
        ...(type === 'closed' && this.idleRelease && { idle: true }),
      });
    } catch {
      // Observers cannot block teardown.
    }
  }
  private hook(run: (hooks: NonNullable<PiRuntimePorts['hooks']>) => void) {
    if (this.delegate || !this.ports.hooks) return;
    try {
      run(this.ports.hooks);
    } catch {
      // degradation-audit: optional-capability — Hook observers must never fail a Pi turn or tool call.
    }
  }
  private async describe(signal: AbortSignal) {
    const cancelled = deferred<never>();
    const abort = () => cancelled.reject(failure('cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    let timedOut = false;
    const deadline = setTimeout(() => {
      timedOut = true;
      this.opening.abort();
    }, 30000);
    const monitor = setInterval(() => {
      try {
        if (this.ports.generation() === this.enabledGeneration) return;
      } catch {
        // degradation-audit: reported — A failed generation read aborts the pending open below.
      }
      this.opening.abort();
    }, 100);
    try {
      signal.throwIfAborted();
      const descriptor = await Promise.race([
        this.ports.describe(
          this.request,
          {
            nativeSessionId: this.nativeSessionId,
            processGeneration: this.processGeneration,
            port: this,
            updateCatalog: (entries) => {
              this.pendingCatalog = entries;
              this.catalogRevision++;
              if (this.descriptor) this.descriptor.catalog = entries;
              if (this.readySeen && !this.closing)
                this.send({ type: 'catalog', catalog: entries });
            },
          },
          signal,
        ),
        cancelled.promise,
      ]);
      requireState(
        !signal.aborted &&
          this.ports.generation() === this.enabledGeneration &&
          descriptor.model.id === this.request.model,
      );
      return descriptor;
    } catch {
      if (timedOut)
        throw Object.assign(Error('Pi tool setup timed out. Try again.'), {
          name: 'PiDescribeTimeout',
        });
      throw failure(signal.aborted ? 'cancelled' : 'request-failed');
    } finally {
      clearTimeout(deadline);
      clearInterval(monitor);
      signal.removeEventListener('abort', abort);
    }
  }
  async open(external?: AbortSignal) {
    requireState(!this.started);
    this.started = true;
    const signal = external
      ? AbortSignal.any([external, this.opening.signal])
      : this.opening.signal;
    const { request, nativeSessionId: nativeId } = this;
    const journal = this.ports.journal;
    let fresh: PiHistoryBinding | undefined;
    let acquired = false;
    try {
      const descriptor =
        this.delegate?.descriptor ?? (await this.describe(signal));
      this.descriptor = descriptor;
      if (this.pendingCatalog) descriptor.catalog = this.pendingCatalog;
      this.mode = thinkingMode(
        request.source.sourceId,
        request.model,
        descriptor.model.maxTokens,
      );
      requireState(
        !signal.aborted &&
          !this.closing &&
          this.ports.generation() === this.enabledGeneration,
      );
      const history = request.attach ? journal.restore(request) : [];
      if (request.attach)
        this.effort = thinkingLevel(this.mode, journal.lastEffort?.(nativeId));
      if (!request.attach && !this.delegate)
        fresh = journal.create(request, nativeId);
      acquired = true;
      this.child = this.ports.spawn({
        shellOwner: descriptor.shellOwner,
        shellLedgerPath: descriptor.shellLedgerPath,
        preserveOnCleanExit: () =>
          this.idleRelease && (this.ports.isChatOpen?.(request.runId) ?? true),
      });
      return await this.start(
        this.child,
        {
          type: 'open',
          nativeId,
          cwd: request.policy.cwd,
          history,
          model: { ...descriptor.model, images: this.capabilities().images },
          catalog: descriptor.catalog,
          instructions: descriptor.instructions,
          toolProfile: descriptor.toolProfile,
          promptProfile: descriptor.promptProfile,
        },
        signal,
      );
    } catch (error) {
      if (!this.child) {
        this.closing = true;
        this.retired();
        this.notify('closed');
        this.closed.resolve();
        if (acquired) this.closeJournal();
      }
      if (fresh) journal.delete?.(fresh);
      throw error;
    }
  }
  private async start(
    child: PiProcess,
    open: PiOpenMessage,
    signal: AbortSignal,
  ) {
    child.exited.then(
      () => this.onExit(),
      () => this.onExit(true),
    );

    try {
      this.unlisten = child.listen((frame) => this.receive(frame));
      const abort = () => this.stop('cancelled');
      signal.addEventListener('abort', abort, { once: true });
      this.unabort = () => signal.removeEventListener('abort', abort);
      this.deadline = setTimeout(() => this.stop('handshake-timeout'), 30_000);
      if (signal.aborted) abort();
      else {
        this.openCatalogRevision = this.catalogRevision;
        this.send(open);
      }
    } catch {
      this.stop();
    }
    try {
      await this.ready.promise;
      if (this.closing) throw failure();
    } catch (e) {
      try {
        await this.closed.promise;
      } finally {
        this.closeJournal();
      }
      throw e;
    }
    this.unabort?.();
    this.notify('opened');
    return this;
  }
  private send(
    message: PiHostMessage,
    guard?: { check(): void; refused(error: unknown): void },
  ) {
    try {
      this.channel.send(message, guard);
      return true;
    } catch {
      // degradation-audit: reported — stop() fails startup or the active turn and signals session closure.
      this.stop();
      return false;
    }
  }
  private receive(frame: unknown) {
    if (this.exited) return;
    try {
      if (Date.now() - this.rateSince >= 1000) {
        this.rateSince = Date.now();
        this.frames = this.bytes = 0;
      }
      requireState(++this.frames <= 16384);
      if (!this.closing)
        requireState(this.ports.generation() === this.enabledGeneration);
      const msg = this.channel.receive(frame);
      if (msg && !this.closing) this.handle(msg);
    } catch {
      this.unlisten?.();
      this.stop(
        this.turn && this.turn.receivedBytes > PI_TURN_TRAFFIC_BYTES
          ? 'turn-traffic-limit'
          : 'protocol-unsupported',
      );
    }
  }
  private handle(msg: PiWorkerMessage) {
    if (msg.type === 'ready') {
      requireState(!this.readySeen && msg.nativeId === this.nativeSessionId);
      this.readySeen = true;
      if (
        this.catalogRevision !== this.openCatalogRevision &&
        this.pendingCatalog
      )
        this.send({ type: 'catalog', catalog: this.pendingCatalog });
      clearTimeout(this.deadline);
      this.heartbeat = setInterval(() => {
        if (
          this.missed.length >= 3 ||
          this.ports.generation() !== this.enabledGeneration
        ) {
          this.stop();
          return;
        }
        const requestId = randomUUID();
        this.missed.push(requestId);
        this.send({ type: 'ping', requestId });
      }, 5000);
      this.ready.resolve();
      return;
    }
    requireState(this.readySeen);
    if (msg.type === 'pong') {
      requireState(this.missed.shift() === msg.requestId);
      return;
    }
    requireState('turnId' in msg);
    if (
      msg.type === 'rejected' &&
      this.lateSteer &&
      this.lateSteer.turnId === msg.turnId &&
      this.lateSteer.requestId === msg.requestId
    ) {
      this.lateSteer = undefined;
      return;
    }
    const turn = this.turn;
    requireState(turn && !turn.ending && turn.id === msg.turnId);
    this.watchIdle(turn);
    // Worker messages are FIFO. A previous steer rejection must precede this turn.
    this.lateSteer = undefined;
    if (msg.type === 'admitted' || msg.type === 'rejected') {
      const accepted = msg.type === 'admitted';
      if (msg.requestId !== undefined) {
        requireState(turn.steer?.id === msg.requestId);
        const receipt = turn.steer.receipt;
        const identity = turn.steer.identity;
        turn.steer = undefined;
        if (!accepted) {
          const index = turn.userIdentities.indexOf(identity);
          if (index >= 0) turn.userIdentities.splice(index, 1);
        }
        if (turn.cancelling) return;
        if (accepted) receipt.resolve({ turnId: turn.id });
        else receipt.reject(failure('request-failed'));
      } else {
        requireState(!turn.admitted);
        if (!accepted) {
          this.finish('failed', false);
          return;
        }
        turn.admitted = true;
        turn.admission.resolve({ turnId: turn.id });
        if (turn.kind === 'prompt') {
          const command = turn.typedCommand
            ? parsePiCommand(turn.typedCommand)
            : undefined;
          this.hook((h) =>
            h.promptSubmitted(
              this.request.runId,
              turn.promptText,
              command && {
                skillSlug: command.name,
                expansionType: 'slash_command',
                commandArgs: command.args,
              },
            ),
          );
        } else {
          this.hook((h) =>
            h.compactionStarted(this.request.runId, {
              trigger: 'manual',
              preTokens: this.lastPreTokens,
            }),
          );
        }
      }
      return;
    }
    requireState(turn.admitted);
    if (msg.type === 'settled') {
      requireState(
        turn.cancelling || (!turn.calls.size && msg.status !== 'interrupted'),
      );
      if (turn.steer)
        this.lateSteer = { turnId: turn.id, requestId: turn.steer.id };
      if (!turn.cancelling && msg.error === 'over-capacity')
        turn.overCapacity();
      if (msg.error === 'duplicate-tool-id')
        turn.modelFailure = {
          error: {
            code: 'turn-failed',
            message: 'The model repeated a tool call ID. Try again.',
          },
        };
      if (msg.error === 'length' || msg.error === 'incomplete')
        turn.modelFailure = {
          error: {
            code: 'turn-failed',
            message:
              msg.error === 'length'
                ? 'The answer was cut off at the model output limit. Ask Pi to continue.'
                : 'The model did not finish its answer.',
          },
        };
      this.finish(turn.cancelling ? 'interrupted' : msg.status, false);
      return;
    }
    if (msg.type === 'event') {
      requireState(turn.kind === 'prompt');
      if (turn.cancelling) return;
      if (msg.event === 'text') {
        if (turn.lastAssistantItemId !== msg.itemId) {
          turn.lastAssistantItemId = msg.itemId;
          turn.lastAssistantText = '';
        }
        turn.lastAssistantText += msg.text;
      }
      this.event(
        msg.event === 'text'
          ? { type: 'textDelta', itemId: msg.itemId, delta: msg.text }
          : {
              type: 'reasoning',
              itemId: msg.itemId,
              text: msg.text,
              phase: 'delta',
            },
      );
    } else if (msg.type === 'toolDone') {
      requireState(turn.requestIds.has(msg.requestId));
      const call = turn.calls.get(msg.requestId);
      // A timeout or a cancel already closed this call.
      if (!call) return;
      requireState(call.running);
      call.deadline.clear();
      call.abort.abort();
      turn.calls.delete(msg.requestId);
      const output = this.ports.redact?.(msg.output) ?? msg.output;
      this.send({
        type: 'toolResult',
        turnId: turn.id,
        requestId: msg.requestId,
        result: output,
      });
      this.toolEnd(
        call,
        msg.requestId,
        msg.isError ? 'failed' : 'completed',
        msg.isError
          ? { output, errorText: output.slice(-PI_TOOL_REASON_BYTES) }
          : { output },
      );
      this.watchIdle(turn);
    } else if (msg.type === 'replyCredit') {
      if (turn.expiredCredits.get(msg.requestId) === msg.index) {
        turn.expiredCredits.delete(msg.requestId);
        if (turn.revokedFinalCredits.delete(msg.requestId)) turn.revokedCalls--;
        return;
      }
      const call = turn.calls.get(msg.requestId);
      requireState(call?.credit && call.credit.index === msg.index);
      call.credit.ack.resolve();
      call.credit = undefined;
    } else {
      requireState(
        msg.type !== 'invoke' ||
          (turn.kind === 'prompt' && this.request.toolProfile !== 'disabled'),
      );
      requireState(
        !turn.requestIds.has(msg.requestId) &&
          turn.requestIds.size < 32_768 &&
          ((turn.cancelling && msg.type === 'entry') ||
            turn.calls.size +
              turn.revokedCalls +
              (turn.cancelling ? 0 : turn.entries) <
              4),
      );
      turn.requestIds.add(msg.requestId);
      if (msg.type === 'entry') {
        this.storeEntry(turn, msg);
        return;
      }
      if (turn.cancelling) {
        // Worker abort releases these calls locally. No reply can race its settlement.
        turn.revokedCalls++;
        return;
      }
      if (msg.type === 'inference') requireState(!turn.pending);
      if (msg.type === 'invoke') {
        const redactedArgs = redactDesktopToolInput(msg.name, msg.args);
        this.event({
          ...toolStarted({ ...msg, args: redactedArgs as typeof msg.args }),
          ...(msg.name === 'Agent' && { isTaskTool: true }),
        });
      }
      if (
        msg.type === 'inference' &&
        Buffer.byteLength(JSON.stringify(msg.body)) > PI_INFERENCE_REQUEST_BYTES
      ) {
        turn.overCapacity();
        this.send({
          type: 'refused',
          turnId: turn.id,
          requestId: msg.requestId,
        });
        return;
      }
      const call: Call = {
        abort: new AbortController(),
        deadline: new PiOperationDeadline(
          msg.type === 'inference' ||
            (msg.type === 'invoke' && isLongTool(msg.name))
            ? 660_000
            : 90_000,
          () => {
            if (msg.type === 'inference') this.settle(turn, null);
            turn.expireCall(msg.requestId, call, msg.type === 'inference');
            this.watchIdle(turn);
            this.send({
              type: 'refused',
              reason: msg.type === 'invoke' ? 'The tool timed out' : undefined,
              turnId: turn.id,
              requestId: msg.requestId,
            });
            this.toolEnd(call, msg.requestId, 'failed', {
              output: '',
              errorText: 'The tool timed out',
            });
          },
        ),
        toolName: msg.type === 'invoke' ? msg.name : undefined,
        toolInput:
          msg.type === 'invoke'
            ? redactDesktopToolInput(msg.name, msg.args)
            : undefined,
      };
      turn.calls.set(msg.requestId, call);
      this.watchIdle(turn);
      void this.broker(turn, call, msg);
    }
  }
  private watchIdle(turn: Turn) {
    clearTimeout(turn.idle);
    if (!turn.cancelling && !turn.ending && !turn.calls.size)
      turn.idle = setTimeout(() => this.stop('prompt-timeout'), 300_000);
  }
  private operation(turn: Turn, requestId: string = turn.id): PiOperation {
    return {
      request: this.request,
      nativeId: this.nativeSessionId,
      processGeneration: this.processGeneration,
      turnId: turn.id,
      kind: turn.kind,
      effort: turn.effort,
      signal: turn.abort.signal,
      requestId,
    };
  }
  private storeEntry(turn: Turn, msg: Entry) {
    turn.entries++;
    this.watchIdle(turn);
    turn.writes = turn.writes.then(async () => {
      if (turn.journalFailed || this.turn !== turn) return;
      try {
        const message = msg.entry['message'];
        const userEntry =
          msg.entry['type'] === 'message' &&
          typeof message === 'object' &&
          message !== null &&
          'role' in message &&
          message['role'] === 'user';
        const display =
          turn.typedCommand && userEntry ? turn.typedCommand : undefined;
        if (this.delegate) this.delegate.append(msg.entry);
        else
          await this.ports.journal.append(
            this.operation(turn, msg.requestId),
            msg.entry,
            display,
            userEntry ? turn.userIdentities.shift() : undefined,
          );
        if (display) turn.typedCommand = undefined;
        if (turn.summaryReceived && msg.entry['type'] === 'compaction')
          turn.summaryStored = true;
        if (!turn.cancelling && !turn.ending && !this.closing)
          this.send({
            type: 'stored',
            turnId: turn.id,
            requestId: msg.requestId,
          });
      } catch {
        turn.journalFailed = true;
        this.stop('journal-failed');
      } finally {
        turn.entries--;
        this.watchIdle(turn);
      }
    });
  }
  private settle(turn: Turn, counts: PiTokenCounts | null) {
    if (!turn.pending) return;
    if (counts === null) turn.usageIncomplete = true;
    const { id, op } = turn.pending;
    turn.pending = undefined;
    try {
      this.ports.journal.settle(op, id, counts);
      this.delegate?.usage(counts);
    } catch {
      turn.journalFailed = true;
      this.stop('journal-failed');
    }
  }
  private async broker(turn: Turn, call: Call, msg: Invoke | Inference) {
    const signal = AbortSignal.any([call.abort.signal, turn.abort.signal]);
    const local: PiOperation = {
      ...this.operation(turn, msg.requestId),
      async waitForUser(wait) {
        signal.throwIfAborted();
        call.deadline.enterQuestion();
        turn.timer?.enterQuestion();
        try {
          return await wait();
        } finally {
          turn.timer?.leaveQuestion();
          call.deadline.leaveQuestion();
        }
      },
      request:
        msg.type !== 'invoke'
          ? this.request
          : {
              ...this.request,
              approvals: turn.approvals(this.request.approvals, call, signal),
            },
      signal,
    };
    const op = this.delegate?.operation(local) ?? local;
    let release: (() => void) | undefined;
    const ids = { turnId: turn.id, requestId: msg.requestId };
    try {
      if (msg.type === 'inference') {
        call.deadline.enterQuestion();
        try {
          release = await this.queue.acquire(signal);
        } finally {
          call.deadline.leaveQuestion();
        }
        signal.throwIfAborted();
        const id = randomUUID();
        const summary = turn.kind === 'compact' || msg.compaction;
        if (msg.compaction && turn.kind === 'prompt' && !turn.compacting)
          this.hook((h) =>
            h.compactionStarted(this.request.runId, {
              trigger: 'auto',
              preTokens: this.lastPreTokens,
            }),
          );
        turn.compacting = !!msg.compaction;
        try {
          this.ports.journal.pending(
            op,
            id,
            summary
              ? 'compaction'
              : turn.prompted || this.delegate
                ? 'continuation'
                : 'prompt',
          );
        } catch {
          // degradation-audit: reported — stop('journal-failed') reports the failure through turn completion.
          turn.journalFailed = true;
          this.stop('journal-failed');
          return;
        }
        turn.pending = { id, op };
        if (!summary) turn.prompted = true;
        turn.inferred = true;
        let index = 0,
          bytes = 0;
        const chunk = async (data: string, end: boolean) => {
          op.signal.throwIfAborted();
          const size = Buffer.byteLength(data);
          bytes += size;
          requireState(
            size <= PI_CHUNK_BYTES &&
              bytes <= PI_RECORD_BYTES &&
              (end || size > 0),
          );
          call.deadline.renew(660_000);
          const ack = deferred<void>();
          // degradation-audit: reported — The chunk sender awaits the original ack promise after sending.
          void ack.promise.catch(() => undefined);
          call.credit = { index, ack, end };
          this.send({
            type: 'inferenceReply',
            ...ids,
            status: 200,
            index: index++,
            data,
            end,
          });
          await ack.promise;
        };
        op.signal.throwIfAborted();
        const counts = await this.ports.inference(op, msg.body, (data) =>
          chunk(data, false),
        );
        op.signal.throwIfAborted();
        this.settle(turn, counts ?? null);
        if (summary) turn.summaryReceived = true;
        op.signal.throwIfAborted();
        if (counts) {
          if (!summary && !this.delegate)
            this.lastPreTokens =
              counts.input + counts.cacheRead + counts.cacheWrite;
          const usage = turn.recordUsage(this.request, counts);
          this.event({
            type: 'usageProgress',
            provider: 'Pi',
            turnId: turn.id,
            usage,
          });
        }
        await chunk('', true);
      } else if (msg.type === 'invoke') {
        let result = await this.invoke(turn, op, msg);
        if (!op.signal.aborted) {
          if (result.outcome === 'completed') {
            call.running = PI_NATIVE_TOOLS.has(msg.name);
            const supported = this.capabilities().images;
            const images =
              !call.running && supported
                ? promptImages(true, result.images)?.map(
                    ({ mimeType, data }) => ({ mimeType, data }),
                  )
                : undefined;
            if (!call.running && !supported && result.images?.length)
              result = {
                ...result,
                output:
                  result.output +
                  '\n[Images omitted. This model accepts text only.]',
              };
            const mode = result.modeSignal;
            this.send(
              {
                type: 'toolResult',
                ...ids,
                result: result.output,
                ...(images && { images }),
              },
              call.running
                ? {
                    check: () =>
                      requireState(
                        this.turn === turn &&
                          !this.closing &&
                          !turn.cancelling &&
                          turn.calls.get(msg.requestId) === call &&
                          !op.signal.aborted &&
                          !mode?.aborted,
                      ),
                    // Cancellation and mode revocation already send their own record.
                    refused: () => undefined,
                  }
                : undefined,
            );
            if (call.running) {
              this.watchMode(turn, call, msg.requestId, result.modeSignal);
              return;
            }
          } else
            this.send({
              type: 'refused',
              ...ids,
              reason: toolFailureReason(result),
            });
          this.toolEnd(call, msg.requestId, result.outcome, {
            ...result,
            errorText:
              result.outcome === 'denied'
                ? 'Permission denied'
                : result.outcome === 'cancelled'
                  ? 'Approval cancelled'
                  : result.errorText,
          });
        }
      }
    } catch (error) {
      if (!op.signal.aborted) {
        if (msg.type === 'inference') {
          if (turn.pending?.op === op) this.settle(turn, null);
          turn.modelFailure = inferenceFailure(error);
        }
        this.send({
          type: 'refused',
          ...ids,
          reason: msg.type === 'invoke' ? 'Tool execution failed' : undefined,
        });
        this.toolEnd(call, msg.requestId, 'failed');
      }
    } finally {
      release?.();
      // An approved Pi tool stays open until the worker reports its end.
      if (!call.running) {
        call.deadline.clear();
        turn.calls.delete(msg.requestId);
      }
      if (this.turn === turn) this.watchIdle(turn);
    }
  }
  private async invoke(
    turn: Turn,
    op: PiOperation,
    msg: Invoke,
  ): Promise<PiToolResult> {
    if (this.delegate && !this.delegate.canInvoke(msg.name))
      return {
        outcome: 'failed',
        output: '',
        errorText: 'This tool is unavailable to sub-agents.',
      };
    if (msg.name !== 'Agent') return this.ports.gate(op, msg.name, msg.args);
    const descriptor = this.descriptor;
    if (!descriptor?.catalog.some((t) => t.name === 'Agent'))
      return {
        outcome: 'failed',
        output: '',
        errorText: 'Agent is unavailable in this chat.',
      };
    const agent = piAgentOperation(
      this.request.policy.cwd,
      this.ports.discoverAgents,
      async (instructions, prompt, signal, tools) => {
        signal.throwIfAborted();
        // From here the child supervisor owns the tool and model deadlines.
        // A sibling waiting for inference must not consume an Agent timeout.
        turn.calls.get(msg.requestId)?.deadline.clear();
        const delegate = new PiSubagent(
          op,
          descriptor,
          this.ports.redact?.(instructions) ?? instructions,
          (counts) => {
            turn.inferred = true;
            if (!counts) {
              turn.usageIncomplete = true;
              return;
            }
            turn.recordUsage(this.request, counts);
          },
          (event) => {
            if (this.turn === turn && !turn.ending && !turn.cancelling)
              this.event(event);
          },
          tools,
        );
        const running = this.runAgent(delegate, prompt, signal);
        this.agents.add(running);
        try {
          return await running;
        } finally {
          this.agents.delete(running);
        }
      },
    );
    return this.ports.gate(op, msg.name, msg.args, agent);
  }
  private async runAgent(
    delegate: PiSubagent,
    prompt: string,
    signal: AbortSignal,
  ) {
    const child = new PiLiveSession(
      this.ports,
      { ...delegate.parent.request, attach: undefined },
      this.processGeneration,
      randomUUID(),
      false,
      () => undefined,
      this.enabledGeneration,
      delegate,
      this.queue,
    );
    await child.open(signal);
    const stop = () => child.stop('cancelled');
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      child.effort = this.effort;
      const turn = child.begin('prompt', prompt);
      await turn.admission.promise;
      await turn.completion.promise;
      return delegate.answer;
    } finally {
      signal.removeEventListener('abort', stop);
      await child.close();
    }
  }
  /** Stop a running Pi tool when the permission mode that allowed it changes. */
  private watchMode(turn: Turn, call: Call, id: string, mode?: AbortSignal) {
    if (!mode) return;
    const end = () => {
      if (turn.calls.get(id) !== call) return;
      const reason = 'The permission mode changed. The tool was stopped.';
      turn.expireCall(id, call, false);
      this.watchIdle(turn);
      this.send({ type: 'refused', turnId: turn.id, requestId: id, reason });
      this.toolEnd(call, id, 'failed', { output: '', errorText: reason });
    };
    if (mode.aborted) end();
    else
      mode.addEventListener('abort', end, {
        once: true,
        signal: AbortSignal.any([call.abort.signal, turn.abort.signal]),
      });
  }
  private toolEnd(
    call: Call,
    id: string,
    outcome: PiToolResult['outcome'],
    details: Pick<PiToolResult, 'output' | 'exitCode' | 'errorText'> = {
      output: '',
    },
  ) {
    if (!call.toolName) return;
    const name = call.toolName;
    call.toolName = undefined;
    const desktopProbe: Record<string, unknown> = {};
    const isDesktopSecret =
      redactDesktopToolInput(name, desktopProbe) !== desktopProbe;
    const safeOutput = isDesktopSecret ? '' : details.output.slice(0, 65536);
    const errorText = isDesktopSecret
      ? outcome === 'denied'
        ? 'Permission denied'
        : outcome === 'cancelled'
          ? 'Approval cancelled'
          : outcome === 'failed'
            ? 'Tool execution failed'
            : undefined
      : (details.errorText?.slice(0, 65536) ??
        (outcome === 'failed' ? 'Tool execution failed' : undefined));
    try {
      this.event({
        type: 'toolCompleted',
        toolId: id,
        toolName: name,
        status: outcome === 'denied' ? 'cancelled' : outcome,
        output: safeOutput,
        exitCode: details.exitCode,
        errorText,
      });
    } catch {
      this.stop();
    }
    this.hook((h) =>
      h.toolCompleted(this.request.runId, {
        toolName: name,
        toolUseId: id,
        toolInput: redactDesktopToolInput(name, call.toolInput),
        outcome,
        output: isDesktopSecret ? '' : details.output,
        exitCode: details.exitCode,
        errorText,
      }),
    );
  }
  private revoke(turn: Turn) {
    this.settle(turn, null);
    for (const [id, call] of turn.calls) this.toolEnd(call, id, 'cancelled');
    turn.revoke();
  }
  private event(body: ProviderSessionEventBody) {
    requireState(this.turn);
    if (this.delegate) return this.delegate.forward(body);
    if (
      body.type === 'textDelta' ||
      body.type === 'reasoning' ||
      body.type === 'toolStarted' ||
      body.type === 'toolCompleted'
    )
      this.outputTurnId = this.turn.id;
    this.sub?.push({
      ...body,
      contextId: this.request.runId,
      sessionId: this.nativeSessionId,
      processGeneration: this.processGeneration,
      turnId: this.turn.id,
    });
  }
  private finish(
    status: 'completed' | 'failed' | 'interrupted',
    broken: boolean,
    code = 'turn-failed',
  ) {
    const turn = this.turn;
    if (!turn || turn.ending) return;
    turn.ending = true;
    clearTimeout(this.deadline);
    clearTimeout(turn.idle);
    turn.timer?.clear();
    this.revoke(turn);
    if (turn.entries > 0) {
      const timeout = setTimeout(() => {
        turn.journalFailed = true;
        this.complete(turn, 'failed', true, 'journal-failed');
      }, 2000);
      void turn.writes.then(() => {
        clearTimeout(timeout);
        if (this.turn === turn) this.complete(turn, status, broken, code);
      });
    } else this.complete(turn, status, broken, code);
  }
  private complete(turn: Turn, status: Outcome, broken: boolean, code: string) {
    if (
      turn.kind === 'compact' &&
      status === 'completed' &&
      !turn.summaryStored
    )
      status = 'failed';
    try {
      if (!this.delegate)
        this.ports.journal.endTurn(
          this.operation(turn),
          turn.journalFailed ? 'failed' : status,
        );
    } catch {
      turn.journalFailed = true;
    }
    if (turn.journalFailed) {
      status = 'failed';
      broken = true;
      code = 'journal-failed';
    }
    if (this.closing) broken = true;
    if (
      turn.admitted &&
      turn.kind === 'prompt' &&
      (status !== 'failed' || this.outputTurnId === turn.id)
    ) {
      this.hook((h) => {
        const notice = h.gateNotice?.(this.request.runId, {
          turnId: turn.id,
          status,
          lastAssistantMessage: turn.lastAssistantText || null,
          effortLevel: turn.effort ?? null,
          hasBackgroundWork: false,
        });
        if (notice)
          this.event({
            type: 'textDelta',
            itemId: 'pi-codex-gate/' + turn.id,
            delta: notice,
          });
      });
    }
    // Standalone usage completes an open assistant message. Keep it open
    // through the error and let the terminal carry the counts in that case.
    const usageOnTerminal =
      status === 'failed' && this.outputTurnId === turn.id;
    let usage = turn.usage;
    if (turn.admitted && turn.inferred) {
      if (turn.usageIncomplete)
        usage = {
          inputTokens: 0,
          outputTokens: 0,
          model: this.request.model,
          billingBasis: piBillingBasis(this.request.source.sourceId),
          ...turn.usage,
          incomplete: true,
        };
      if (!usageOnTerminal)
        this.event({ type: 'usage', provider: 'Pi', turnId: turn.id, usage });
    }
    if (turn.admitted && turn.kind === 'prompt') {
      const error =
        status === 'failed' ? turn.terminalError(broken, code) : undefined;
      this.event({
        ...(usageOnTerminal && usage ? { usage } : {}),
        type: 'terminal',
        status,
        disposition: broken ? 'broken' : 'reusable',
        ...(error ? { error } : {}),
      });
      this.hook((h) =>
        h.turnEnded(this.request.runId, {
          turnId: turn.id,
          status,
          lastAssistantMessage: turn.lastAssistantText || null,
          effortLevel: turn.effort ?? null,
          hasBackgroundWork: false,
        }),
      );
    } else if (!turn.admitted) turn.admission.reject(failure(code));
    if (status === 'completed') turn.completion.resolve();
    else
      turn.completion.reject(
        failure(
          this.delegate && turn.modelFailure?.reason === 'over-capacity'
            ? 'over-capacity'
            : code,
        ),
      );
    this.turn = undefined;
    if (!turn.cancelling) this.notify('turn-ended', turn.id);
    if (turn.journalFailed) this.stop(code);
    if (this.closing) this.sub?.end();
  }
  private stop(code = 'process-exited') {
    if (this.closing) return;
    this.closing = true;
    this.unabort?.();
    // Keep listening: the close can wait behind a frame that needs its ACK, and
    // the worker must get it to stop a running shell.
    clearTimeout(this.deadline);
    clearInterval(this.heartbeat);
    this.finish(
      this.turn?.cancelling || code === 'cancelled' ? 'interrupted' : 'failed',
      true,
      code,
    );
    // A full close revokes queued host actions even if the process never exits.
    // Wait for exit on idle release so a concurrent full close can supersede it.
    if (!this.idleRelease) this.notify('closed');
    if (!this.turn) this.sub?.end();
    this.ready.reject(failure(code));
    if (this.exited) return;
    const unconfirmed = () => {
      if (this.child?.hasExited) return;
      this.idleRelease = false;
      this.notify('closed');
      this.unlisten?.();
      // Release the journal for a replacement runtime. Late exit must not close its writer.
      try {
        this.closeJournal();
      } catch {
        /* The close already reports failure. */
      }
      this.retired();
      this.closed.reject(failure());
    };
    this.killer = setTimeout(() => {
      try {
        this.child?.kill({
          keepBackground:
            this.idleRelease &&
            (this.ports.isChatOpen?.(this.request.runId) ?? true),
        });
      } catch {
        // degradation-audit: reported — unconfirmed() rejects the session close promise on kill failure.
        unconfirmed();
        return;
      }
      this.killDeadline = setTimeout(unconfirmed, 1800);
    }, 2000);
    try {
      this.channel.send({ type: 'close' });
    } catch {
      /* kill deadline remains armed */
    }
  }
  private closeJournal() {
    if (this.journalClosed) return;
    this.journalClosed = true;
    if (!this.delegate) this.ports.journal.close(this.nativeSessionId);
  }
  private async onExit(cleanupFailed = false) {
    this.exited = true;
    this.unlisten?.();
    this.stop();
    clearTimeout(this.killer);
    clearTimeout(this.killDeadline);
    // degradation-audit: optional-capability — Exit waits for turn settlement solely to order journal cleanup.
    if (this.turn) await this.turn.completion.promise.catch(() => undefined);
    try {
      this.closeJournal();
    } catch {
      cleanupFailed = true;
    }
    await Promise.allSettled(this.agents);
    this.retired();
    if (cleanupFailed) this.idleRelease = false;
    this.notify('closed');
    if (cleanupFailed) this.closed.reject(failure());
    else this.closed.resolve();
  }
  get stopping() {
    return this.closing ? this.closed.promise : undefined;
  }
  close(options?: { readonly idle?: boolean }) {
    if (!options?.idle) {
      this.idleRelease = false;
      if (this.closing) this.notify('closed');
    } else if (!this.closing) this.idleRelease = !this.turn && this.readySeen;
    if (!this.child) {
      this.closing = true;
      this.opening.abort();
    } else this.stop('cancelled');
    return this.closed.promise;
  }
  getPid() {
    return this.child?.pid;
  }
  isTurnRunning() {
    return !!this.turn;
  }
  capabilities() {
    return {
      steer: true,
      interrupt: true,
      setModel: false,
      setEffort: !!this.mode,
      setMode: false,
      images: acceptsImages(this.request.source.sourceId, this.request.model),
      resume: true,
      load: false,
      modes: [],
    };
  }
  async listModels() {
    return [{ id: this.request.model }];
  }
  getPermission() {
    return this.request.policy.permission;
  }
  async setModel(): Promise<never> {
    throw failure('request-failed');
  }
  async setEffort(effort: string | undefined) {
    const next = thinkingLevel(this.mode, effort);
    if (next !== this.effort) {
      this.effort = next;
      this.effortRevision++;
    }
    return { timing: 'nextTurn' as const, revision: this.effortRevision };
  }
  async setPermission(): Promise<never> {
    throw failure('request-failed');
  }
  events(signal: AbortSignal) {
    if (this.closing) throw failure();
    requireState(!this.sub);
    const end = () => sub.end();
    const sub = new PiEventSubscription(
      () => {
        signal.removeEventListener('abort', end);
        if (this.sub === sub) this.sub = undefined;
      },
      () => ++this.sequence,
    );
    this.sub = sub;
    signal.addEventListener('abort', end, { once: true });
    if (signal.aborted) end();
    return this.readEvents(sub);
  }
  private async *readEvents(
    sub: PiEventSubscription,
  ): AsyncGenerator<ProviderSessionEvent> {
    for await (const event of sub.read()) {
      if (event.type !== 'terminal' || !event.error) {
        yield event;
        continue;
      }
      // The bounded queue can drop display events. Expand the protected
      // terminal here so even a slow reader sees the reason after output.
      const { contextId, sessionId, processGeneration, turnId, sequence } =
        event;
      yield {
        contextId,
        sessionId,
        processGeneration,
        turnId,
        sequence,
        type: 'error',
        error: event.error,
      };
      yield { ...event, sequence: ++this.sequence };
    }
  }
  private begin(
    kind: 'prompt' | 'compact',
    text = '',
    typedCommand?: string,
    checkBeforeDispatch?: () => void,
    images?: ReturnType<typeof promptImages>,
    identity?: Pick<ProviderTurnInput, 'clientMessageId' | 'inboundPeer'>,
  ) {
    if (this.closing) throw failure();
    if (!this.readySeen || this.turn || this.sub?.full)
      throw failure('request-failed');
    const turn = new Turn(kind, this.request.promptTimeoutMs, () =>
      this.stop('prompt-timeout'),
    );
    turn.effort = this.effort;
    try {
      if (!this.delegate) this.ports.journal.beginTurn(this.operation(turn));
    } catch (error) {
      turn.timer?.clear();
      const limit =
        error instanceof Error && 'reason' in error && error.reason === 'limit';
      if (!limit) this.stop('journal-failed');
      throw Object.assign(failure('request-failed'), {
        message: limit
          ? 'Pi chat history is full. Start a new chat.'
          : 'Pi could not start a history turn (journal-failed).',
      });
    }
    turn.typedCommand = typedCommand;
    if (kind === 'prompt')
      turn.userIdentities.push({
        clientMessageId: identity?.clientMessageId,
        peerLabel: identity?.inboundPeer?.label,
      });
    turn.promptText = typedCommand ?? text;
    this.turn = turn;
    this.notify('turn-started', turn.id);
    this.watchIdle(turn);
    this.send(
      kind === 'compact'
        ? { type: 'compact', turnId: turn.id }
        : { type: 'prompt', turnId: turn.id, text, images },
      checkBeforeDispatch
        ? {
            check: () => {
              if (
                this.closing ||
                this.turn !== turn ||
                turn.abort.signal.aborted
              )
                throw failure();
              checkBeforeDispatch();
            },
            refused: (error) => {
              if (this.turn !== turn) return;
              turn.admission.reject(
                error instanceof Error ? error : failure('request-failed'),
              );
              this.finish('failed', false);
            },
          }
        : undefined,
    );
    return turn;
  }
  effectiveRoute() {
    return this.closing
      ? undefined
      : {
          target: 'ptah-pi',
          model: this.request.model,
          network: 'allow' as const,
          permission: this.getPermission(),
        };
  }
  guardedPrompt(input: ProviderTurnInput, checkBeforeDispatch: () => void) {
    return this.prompt(input, checkBeforeDispatch);
  }
  private checkedImages(input: ProviderTurnInput) {
    const allowed = this.capabilities().images;
    const images = promptImages(allowed, input.images);
    const stored =
      allowed && this.ports.journal.activeImageBytes?.(this.nativeSessionId);
    if (
      stored &&
      stored +
        Buffer.byteLength(input.text) +
        (images?.reduce((sum, image) => sum + image.data.length, 0) ?? 0) >=
        PI_INFERENCE_REQUEST_BYTES
    )
      throw new RpcUserError(
        'Stored images make this request too large for the 4 MiB limit. Start a new chat or compact this one.',
        'PROVIDER_SESSION_UNSUPPORTED_OPTION',
      );
    return images;
  }
  async prompt(input: ProviderTurnInput, checkBeforeDispatch?: () => void) {
    const images = this.checkedImages(input);
    if (input.userTypedSlash) {
      if (!this.ports.expandCommand) throw failure('request-failed');
      const expanded = await this.ports.expandCommand(this.request, input);
      const text = typeof expanded === 'string' ? expanded : expanded.text;
      const turn = this.begin(
        'prompt',
        text,
        input.text,
        checkBeforeDispatch,
        images,
        input,
      );
      const admitted = await turn.admission.promise;
      if (typeof expanded !== 'string') expanded.commit?.();
      return admitted;
    }
    return this.begin(
      'prompt',
      turnText(input),
      undefined,
      checkBeforeDispatch,
      images,
      input,
    ).admission.promise;
  }
  async compact(
    hooks?: Parameters<NonNullable<ProviderSession['compact']>>[0],
  ) {
    const turn = this.begin('compact');
    await turn.admission.promise;
    hooks?.admitted(turn.id);
    try {
      await turn.completion.promise;
      this.ports.compacted?.(this.nativeSessionId);
    } finally {
      if (turn.usage) await hooks?.usage(turn.id, turn.usage);
    }
  }
  async steer(input: ProviderTurnInput, expectedTurnId: string) {
    const images = this.checkedImages(input);
    const text = turnText(input),
      turn = this.turn;
    requireState(
      turn?.admitted &&
        turn.kind === 'prompt' &&
        turn.id === expectedTurnId &&
        !turn.cancelling &&
        !turn.steer,
    );
    const steer = {
      id: randomUUID(),
      receipt: deferred<ProviderTurnReceipt>(),
      identity: {
        clientMessageId: input.clientMessageId,
        peerLabel: input.inboundPeer?.label,
      },
    };
    turn.steer = steer;
    turn.userIdentities.push(steer.identity);
    this.send({
      type: 'steer',
      text,
      images,
      requestId: steer.id,
      turnId: turn.id,
    });
    return steer.receipt.promise;
  }
  async interrupt(turnId: string) {
    const turn = this.turn;
    if (!turn?.admitted || turn.id !== turnId || turn.ending || turn.cancelling)
      return false;
    turn.cancelling = true;
    this.notify('turn-stopped', turn.id);
    clearTimeout(turn.idle);
    this.revoke(turn);
    turn.timer?.clear();
    clearTimeout(this.deadline);
    this.deadline = setTimeout(() => {
      if (this.turn === turn) this.stop('cancelled');
    }, this.ports.cancelAckMs ?? 2000);
    return this.send({ type: 'cancel', turnId });
  }
}

let processGeneration = 0;
export class PiChatRuntime implements PiChatRuntimePort {
  private readonly sessions = new Map<string, PiLiveSession>();
  private disposed = false;
  constructor(private readonly ports: PiRuntimePorts) {}
  generation() {
    return this.disposed ? undefined : this.ports.generation();
  }
  selection(input: Parameters<PiChatRuntimePort['selection']>[0]) {
    return this.generation() === undefined
      ? undefined
      : this.ports.selection(input);
  }
  /** Settles when a close in progress ends. Undefined for a session that is open. */
  stopping(runId: string) {
    return this.sessions.get(runId)?.stopping;
  }
  async open(request: Request, signal?: AbortSignal) {
    const stopped = this.stopping(request.runId);
    // degradation-audit: optional-capability — Reopening waits for prior shutdown to settle and checks session ownership again.
    if (stopped) await stopped.catch(() => undefined);
    if (signal?.aborted) throw failure('cancelled');
    requireState(
      request.profile === 'pi' &&
        request.consumer === 'chat' &&
        !this.sessions.has(request.runId),
    );
    const enabledGeneration = this.generation();
    requireState(enabledGeneration !== undefined);
    const selection = this.ports.selection({
      runId: request.runId,
      workspacePath: request.policy.cwd,
      model: request.model,
      nativeSessionId: request.attach?.nativeSessionId,
    });
    requireState(
      selection &&
        selection.model === request.model &&
        selection.source.sourceId === request.source.sourceId &&
        selection.source.connectionId === request.source.connectionId &&
        selection.source.keyRevision === request.source.keyRevision &&
        selection.source.consentRevision === request.source.consentRevision,
    );
    requireState(request.attach?.method !== 'load');
    const nativeId = request.attach?.nativeSessionId ?? randomUUID();
    const session = new PiLiveSession(
      this.ports,
      request,
      ++processGeneration,
      nativeId,
      !!request.attach,
      () => {
        if (this.sessions.get(request.runId) === session)
          this.sessions.delete(request.runId);
      },
      enabledGeneration,
    );
    this.sessions.set(request.runId, session);
    return session.open(signal);
  }
  async dispose() {
    this.disposed = true;
    await Promise.all(
      [...this.sessions.values()].map((session) => session.close()),
    );
  }
}
