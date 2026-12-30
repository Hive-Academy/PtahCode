/**
 * SubagentMessageDispatcher — bidirectional messaging for running subagents.
 *
 * Provides three operations:
 *   - `sendToSubagent` — relay a user message toward a running subagent via
 *     a coordinator nudge on the session's streamInput channel.
 *   - `stopSubagent` — call Query.stopTask(taskId) to gracefully stop a
 *     running subagent and write its output file.
 *   - `backgroundTask` — call Query.backgroundTasks(toolUseId) to move an
 *     in-flight foreground task to the background.
 *
 * `pushParentMessage` streams a host-authored user turn (the subagent budget
 * monitor's handoff) through the same ordering lock as `sendToSubagent`.
 *
 * All of them surface typed errors when the session is not active, ensuring
 * the RPC boundary receives a clear, handleable error rather than an
 * untyped throw.
 *
 * @see libs/backend/rpc-handlers/src/lib/handlers/subagent-rpc.handlers.ts
 */

import { injectable, inject } from 'tsyringe';
import { randomUUID } from 'crypto';
import {
  Logger,
  TOKENS,
  RpcUserError,
  type SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from '../di/tokens';
import type {
  Query,
  SDKUserMessage,
  SessionLifecycleManager,
} from './session-lifecycle-manager';
import { getSessionBotMarker } from './session-lifecycle/bot-send-admission';
import { recordAbortSafely } from './session-lifecycle/false-cancellation-guard';
import type { SDKMessageOrigin } from '../types/sdk-types/claude-sdk.types';

/** Shown when a host sender targets a session that only the bot service drives. */
const BOT_SESSION_REFUSED_MESSAGE =
  'This session belongs to a bot conversation and cannot be modified from ordinary chat.';

/** DI token for SubagentMessageDispatcher */
export const SUBAGENT_DISPATCHER_TOKEN = Symbol.for(
  'SubagentMessageDispatcher',
);

/**
 * Per-session serialisation lock — prevents races when multiple pushes
 * arrive in the same tick. Tracks the tail of the promise chain so each
 * push awaits the previous one.
 */
const sessionPushLocks = new Map<string, Promise<void>>();

type ActiveSession = NonNullable<ReturnType<SessionLifecycleManager['find']>>;
type PeerOrigin = Extract<SDKMessageOrigin, { kind: 'peer' }>;
const MAX_PARENT_PEER_ECHOES = 64;
// A null entry remembers a rendered UUID in case the transport echoes it again.
type ParentPeerEchoes = Map<string, PeerOrigin | null>;
const parentPeerEchoes = new WeakMap<ActiveSession, ParentPeerEchoes>();

/** Direct pushes bypass the lifecycle queue. Match their echoes by SDK UUID. */
export function takeParentPeerEcho(
  session: ActiveSession | null | undefined,
  uuid: string | undefined,
): PeerOrigin | null | undefined {
  if (!session || !uuid) return undefined;
  const pending = parentPeerEchoes.get(session);
  const origin = pending?.get(uuid);
  if (origin) pending?.set(uuid, null);
  return origin;
}

/**
 * Upper bound on a single `streamInput` push toward a running session.
 *
 * The promise `Query.streamInput()` returns is NOT a delivery receipt. After
 * writing the last message of its input stream the SDK awaits
 * `waitForRunEnd()` whenever the query `hasBidirectionalNeeds()` — true for
 * every Ptah session, which always passes `canUseTool`, hooks and SDK MCP
 * servers — and the run ends only when the CLI reports `idle` after a
 * `result`. So the promise cannot settle while the parent turn is still
 * running, which is exactly when a user steers a running subagent. Waiting on
 * it reported `SEND_TIMEOUT` for sends that had already been delivered:
 * on 2026-12-06 a steer written to the CLI at 18:53:52 was relayed by the
 * coordinator at 18:53:57 and answered at 18:54:00, and the handler still
 * failed at 18:54:01 (TASK_2026_2419).
 *
 * {@link SubagentMessageDispatcher} therefore waits for the SDK to *read* the
 * message instead (see `pushUserMessage`), and this bound only covers a
 * transport that never reads at all. It stays because the RPC caller cannot
 * wait for the session watchdog — that watchdog measures stream silence in
 * minutes, while the RPC boundary must answer in seconds.
 */
export const SUBAGENT_SEND_TIMEOUT_MS = 10_000;

/**
 * Acquire a serialised push slot for the session and run `fn` inside it.
 * Releases the slot when `fn` completes (resolves or rejects).
 */
async function serialisedPush(
  sessionId: string,
  fn: () => Promise<void>,
): Promise<void> {
  const prev = sessionPushLocks.get(sessionId) ?? Promise.resolve();
  const next = prev.then(
    () => fn(),
    () => fn(),
  ); // run even if prev rejected
  sessionPushLocks.set(sessionId, next);
  try {
    await next;
  } finally {
    if (sessionPushLocks.get(sessionId) === next) {
      sessionPushLocks.delete(sessionId);
    }
  }
}

@injectable()
export class SubagentMessageDispatcher {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly sessionLifecycle: SessionLifecycleManager,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly registry: SubagentRegistryService,
  ) {}

  /**
   * Relay a user message toward a running subagent via the SDK's `SendMessage`
   * fabric, keyed by the subagent's `agentId`.
   *
   * Note on inbound routing: there is no direct parent→subagent input channel
   * over `streamInput`. `parent_tool_use_id` on an incoming `SDKUserMessage` is
   * output-labeling only — verified against the vendored CLI (claude.exe 2.1.150
   * in `@anthropic-ai/claude-agent-sdk` 0.3.150), the stdin ingest handler copies
   * `priority`/`shouldQuery`/`uuid`/`clientPlatform` off the incoming message but
   * never reads `parent_tool_use_id` and never assigns an `agentId`, so every
   * streamed message is enqueued into the ROOT coordinator conversation
   * regardless of that field. (On the OUTBOUND side the same
   * `parent_tool_use_id` labels forwarded subagent transcript text — see
   * `forwardSubagentText` in SdkQueryOptionsBuilder.)
   *
   * The real relay mechanism the SDK honours is the model-side `SendMessage`
   * tool, keyed by the SDK short-hex `agentId` (the same value the SubagentStart
   * hook stores in `SubagentRecord.agentId`). So we always push the user's text
   * to the root session as a normal `human` message (`parent_tool_use_id: null`)
   * and, when we know the live subagent's `agentId`, instruct the coordinator to
   * relay it verbatim via `SendMessage`. Without a record or agentId we fall back
   * to a generic reference the coordinator can act on.
   *
   * Pushes are serialised per session to avoid races with other input.
   *
   * @param sessionId - The parent session that owns the subagent
   * @param parentToolUseId - The Task tool_use ID that spawned the subagent
   * @param text - Message text from the user
   */
  async sendToSubagent(
    sessionId: string,
    parentToolUseId: string,
    text: string,
  ): Promise<void> {
    const session = this.sessionLifecycle.find(sessionId as string);
    if (!session) {
      throw new RpcUserError(
        `Session '${sessionId}' is not active — cannot deliver message`,
        'SESSION_NOT_FOUND',
      );
    }
    if (getSessionBotMarker(session)) {
      throw new RpcUserError(BOT_SESSION_REFUSED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    if (!session.query) {
      throw new RpcUserError(
        `Session '${sessionId}' query is not ready — cannot deliver message`,
        'SESSION_NOT_FOUND',
      );
    }

    const query = session.query;
    const record = this.registry.get(parentToolUseId);
    const agentType = record?.agentType ?? 'unknown';
    const agentId = record?.agentId;
    const teammateName = record?.teammateName;
    // Prefer an explicit SendMessage instruction keyed by the live subagent's
    // agentId — the only mechanism the CLI is PROVEN to honour, so it stays the
    // literal `to:` target. When the coordinator gave the teammate a
    // human-legible name we surface it in the prose so the instruction reads
    // naturally, but the addressing target is still the agentId. Fall back to a
    // generic reference when we have no record or no agentId to target.
    const humanRef = teammateName
      ? `the '${teammateName}' teammate (the running '${agentType}' subagent, id: ${agentId})`
      : `the running '${agentType}' subagent (id: ${agentId})`;
    const content = agentId
      ? `The user wants to steer ${humanRef}. Use the SendMessage tool with to: '${agentId}' to deliver this to it verbatim: ${text}`
      : `Regarding the running subagent (toolUseId=${parentToolUseId}): ${text}`;

    this.logger.debug('[SubagentMessageDispatcher] sendToSubagent', {
      sessionId,
      parentToolUseId,
      agentType,
      agentId,
      teammateName,
      mode: agentId ? 'sendmessage-instruction' : 'generic-nudge',
      textLength: text.length,
    });
    this.sessionLifecycle.recordSubagentSteering(session);
    await this.pushUserMessage(sessionId, query, content, { kind: 'human' });
  }

  /**
   * Push one host-authored user turn to the parent session (the subagent
   * budget monitor's handoff). It goes through the same per-session ordering
   * lock and send timeout as {@link sendToSubagent}, so a steer and
   * a handoff pushed in the same tick reach the CLI in call order.
   *
   * @throws RpcUserError `SESSION_NOT_FOUND` when the session or its query is
   *   not active, `SEND_TIMEOUT` when the session does not read its input in
   *   time, `SESSION_ENDED` when the push fails.
   */
  async pushParentMessage(
    sessionId: string,
    content: string,
    origin: SDKMessageOrigin = { kind: 'coordinator' },
  ): Promise<void> {
    const session = this.sessionLifecycle.find(sessionId);
    if (!session?.query) {
      throw new RpcUserError(
        `Session '${sessionId}' is not active — cannot deliver message`,
        'SESSION_NOT_FOUND',
      );
    }
    if (getSessionBotMarker(session)) {
      throw new RpcUserError(BOT_SESSION_REFUSED_MESSAGE, 'BOT_SESSION_OWNED');
    }
    this.logger.debug('[SubagentMessageDispatcher] pushParentMessage', {
      sessionId,
      contentLength: content.length,
    });
    await this.pushUserMessage(
      sessionId,
      session.query,
      content,
      origin,
      session,
    );
  }

  /**
   * Stream one user turn to `query` inside the session's ordering lock.
   *
   * Resolves when the SDK has read the message off the input stream — which
   * it does only after writing it to the CLI's stdin — and not when
   * `streamInput()` settles, because that waits for the run to end. The input
   * stream is deliberately left open so the SDK never closes stdin behind the
   * session's own input channel (see `single()` below).
   */
  private async pushUserMessage(
    sessionId: string,
    query: Pick<Query, 'streamInput'>,
    content: string,
    origin: SDKMessageOrigin,
    parentSession?: ActiveSession,
  ): Promise<void> {
    await serialisedPush(sessionId, async () => {
      const uuid = randomUUID();
      const msg: SDKUserMessage = {
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
        origin,
        ...(parentSession ? { priority: 'later' as const } : {}),
        shouldQuery: true,
        uuid,
        session_id: sessionId,
        timestamp: new Date().toISOString(),
      } as SDKUserMessage;
      let pending: ParentPeerEchoes | undefined;
      if (parentSession && origin.kind === 'peer') {
        pending = parentPeerEchoes.get(parentSession) ?? new Map();
        pending.set(uuid, origin);
        if (pending.size > MAX_PARENT_PEER_ECHOES) {
          const oldest = pending.keys().next().value;
          if (oldest !== undefined) pending.delete(oldest);
        }
        parentPeerEchoes.set(parentSession, pending);
      }
      let accept: () => void = () => undefined;
      const accepted = new Promise<void>((resolve) => {
        accept = resolve;
      });
      async function* single(): AsyncGenerator<SDKUserMessage> {
        yield msg;
        // The SDK's `for await` comes back for a next message only after it
        // has written this one to the CLI's stdin, so resuming here is the
        // acceptance signal — and the only one available. The promise
        // `streamInput()` returns waits for the whole run to end instead (see
        // SUBAGENT_SEND_TIMEOUT_MS).
        accept();
        // Never complete. `Query.streamInput` follows a completed input stream
        // with `transport.endInput()`, which ends the CLI's stdin for good;
        // `ProcessTransport.write` then SILENTLY drops every later write
        // ("Dropping write to ended stdin stream"), so the session would go
        // deaf without an error. The session's own long-lived `streamInput`
        // over the stream pump owns stdin's lifetime — a side-channel push
        // must never close it. The parked chain is unreachable once the
        // session drops its query.
        await new Promise<never>(() => undefined);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const push = query.streamInput(single());
        // The race below settles on `accepted` first in the normal case, so a
        // transport failure arriving afterwards has no waiter left and would
        // surface as an unhandled rejection. It is logged rather than dropped:
        // the push has already been reported as accepted by then, so this is
        // the only record that the run later failed.
        void push.catch((error: unknown) => {
          this.logger.warn(
            '[SubagentMessageDispatcher] streamInput failed after the message was accepted',
            {
              sessionId,
              uuid,
              error: error instanceof Error ? error.message : String(error),
            },
          );
        });
        await Promise.race([
          accepted,
          push,
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => {
              reject(
                new RpcUserError(
                  'Message not accepted within 10s — the session did not read its input channel',
                  'SEND_TIMEOUT',
                ),
              );
            }, SUBAGENT_SEND_TIMEOUT_MS);
          }),
        ]);
      } catch (error: unknown) {
        // The transport can still accept a timed-out push and echo its UUID.
        if (!(
          error instanceof RpcUserError && error.errorCode === 'SEND_TIMEOUT'
        )) {
          pending?.delete(uuid);
        }
        // The timeout above is already a typed RpcUserError — re-wrapping it as
        // SESSION_ENDED would report the wrong cause (the session is alive, it
        // just never read its input).
        if (error instanceof RpcUserError) {
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        throw new RpcUserError(
          `Session ended before message could be delivered: ${message}`,
          'SESSION_ENDED',
        );
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
      }
    });
  }

  /**
   * Stop a specific running subagent by its SDK task_id.
   *
   * The SDK writes the subagent's partial output to its output_file and
   * emits a task_notification with status='stopped'.
   *
   * @param sessionId - The parent session that owns the subagent
   * @param taskId - The SDK task_id from SDKTaskStartedMessage
   */
  async stopSubagent(sessionId: string, taskId: string): Promise<void> {
    const session = this.sessionLifecycle.find(sessionId as string);
    if (!session) {
      throw new RpcUserError(
        `Session '${sessionId}' is not active — cannot stop subagent`,
        'SESSION_NOT_FOUND',
      );
    }

    if (!session.query) {
      throw new RpcUserError(
        `Session '${sessionId}' query is not ready — cannot stop subagent`,
        'SESSION_NOT_FOUND',
      );
    }

    this.logger.debug('[SubagentMessageDispatcher] stopSubagent', {
      sessionId,
      taskId,
    });

    try {
      recordAbortSafely(this.logger, () =>
        this.sessionLifecycle.recordSubagentStop(session),
      );
      await session.query.stopTask(taskId);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RpcUserError(
        `Task already completed or not found: ${message}`,
        'TASK_NOT_FOUND',
      );
    }
  }

  /**
   * Move in-flight foreground task(s) to the background (Ctrl+B parity).
   *
   * Calls `Query.backgroundTasks(toolUseId)`. With no `toolUseId`, all
   * foreground tasks are backgrounded. With a `toolUseId`, only that task is
   * targeted and the SDK resolves to `false` when the id matched no foreground
   * task.
   *
   * @param sessionId - The session that owns the running task(s)
   * @param toolUseId - Optional SDK tool_use ID of a single foreground task
   * @returns Whether any foreground task was moved to the background
   */
  async backgroundTask(
    sessionId: string,
    toolUseId?: string,
  ): Promise<boolean> {
    const session = this.sessionLifecycle.find(sessionId as string);
    if (!session) {
      throw new RpcUserError(
        `Session '${sessionId}' is not active — cannot background task`,
        'SESSION_NOT_FOUND',
      );
    }
    // A bot run's work must stay inside its turn and its run policy.
    if (getSessionBotMarker(session)) {
      throw new RpcUserError(BOT_SESSION_REFUSED_MESSAGE, 'BOT_SESSION_OWNED');
    }

    if (!session.query) {
      throw new RpcUserError(
        `Session '${sessionId}' query is not ready — cannot background task`,
        'SESSION_NOT_FOUND',
      );
    }

    this.logger.debug('[SubagentMessageDispatcher] backgroundTask', {
      sessionId,
      toolUseId,
    });

    try {
      return await session.query.backgroundTasks(toolUseId);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      throw new RpcUserError(
        `Session ended before task could be backgrounded: ${message}`,
        'SESSION_ENDED',
      );
    }
  }
}
