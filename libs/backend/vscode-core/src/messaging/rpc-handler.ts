/**
 * RPC Handler - Routes RPC method calls to registered handlers.
 *
 * Uses simple Map-based method routing instead of the legacy event-based bus.
 *
 * Features:
 * - Map-based method routing (registerMethod/handleMessage)
 * - Correlation ID support for request/response matching
 * - Graceful error handling with try/catch
 * - Logger integration for debugging
 * - Dependency injection via TSyringe
 *
 * Usage:
 *   rpcHandler.registerMethod('session:list', async (params) => { ... });
 *   const response = await rpcHandler.handleMessage({
 *     method: 'session:list',
 *     params: {},
 *     correlationId: '123'
 *   });
 */

import { injectable, inject } from 'tsyringe';
import { performance } from 'node:perf_hooks';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type { ITracer } from '@ptah-extension/platform-core';
import {
  BACKGROUND_PIN_SAVE_REFUSAL,
  REMOTE_ACCESS_RPC_PREFIX,
  SPACE_PREFIX,
  parseBackgroundAdmissionCause,
  parseBackgroundRoleCell,
  type BackgroundPinSaveRefusal,
} from '@ptah-extension/shared';
import { TOKENS } from '../di/tokens';
import type { Logger } from '../logging/logger';
import { RepeatedWarningLimiter } from '../logging/repeated-warning-limiter';
import type { SentryService } from '../services/sentry.service';
import { readMsEnv, roundMs } from '../diagnostics/env-thresholds';
import { hangBreadcrumbs } from '../diagnostics/hang-breadcrumbs';
import {
  RemoteCallerRefusal,
  RpcUserError,
  type RpcMessage,
  type RpcResponse,
  type RpcMethodHandler,
  type BaseRpcMethodHandler,
} from './rpc-types';

/**
 * Allowed RPC method prefixes for security validation
 * Only methods starting with these prefixes can be registered
 *
 * Security: Prevents unauthorized method registration and injection attacks
 */
export const ALLOWED_METHOD_PREFIXES = [
  'artifacts:',
  'attention:',
  'usage:',
  'displayWindow:',
  'gitWindow:',
  'session:',
  'chat:',
  'file:',
  'editor:',
  'workspace:',
  'analytics:',
  'provider:',
  'config:',
  'context:',
  'autocomplete:',
  'permission:',
  'auth:',
  'setup-status:',
  'llm:', // LLM provider management (API keys, provider status)
  'wizard:', // Setup wizard analysis and skill selection
  'command:', // Webview command execution (ptah.* commands only)
  'enhancedPrompts:', // Enhanced Prompts system (status, wizard, regenerate)
  'quality:', // Quality Dashboard (assessment, history, export)
  'plugins:', // Plugin configuration (list, get-config, save-config)
  'agent:', // Agent orchestration (getConfig, setConfig, detectClis)
  'bots:', // Bot management
  'ptahCli:', // Ptah CLI agent management (list, create, update, delete, testConnection, listModels)
  'skillsSh:', // Skills.sh marketplace (search, install, recommend)
  'settings:', // Settings export/import (Electron desktop)
  'git:', // Git info and worktree management
  'webSearch:', // Web search provider configuration (API key status)
  'harness:', // Harness setup builder (initialize, suggest-config, apply, presets, chat)
  'mcpDirectory:', // MCP Server Directory (search, getDetails, install, uninstall, listInstalled, getPopular)
  'capabilities:', // Capability toggles for MCP servers, skills and plugins (getState, getEffective, setEnabled)
  'outputStyle:', // Claude Code output styles (list, get, activate, save, delete, diagnose)
  'cron:', // Scheduled cron jobs (list, get, create, update, delete, toggle, runNow, runs, nextFire)
  'review:', // Local PR review runs and settings
  'gateway:', // MCP gateway status, bindings, and messages
  'voice:', // Voice input transcription (chat input mic → Whisper)
  'memory:', // Memory curator (list, search, get, pin, unpin, forget, rebuildIndex, stats)
  'mem:', // Progressive disclosure memory search (searchIndex, timeline, getObservations)
  'corpus:', // Knowledge corpus (list, get, build, prime, query, reprime, rebuild, delete)
  'knowledge:', // Ingested knowledge bases (bases, sources, prepare, review, binding, search)
  'skillSynthesis:', // Skills Library (listClones, getClone, saveCloneBody, invocationStats, scorecards, models, telemetry)
  'db:', // DB health + reset — maintenance commands
  'embedder:', // Embedder status + retry (lazy ONNX download recovery)
  'subagent:', // Bidirectional subagent messaging (send-message, stop, interrupt)
  'indexing:', // Workspace indexing control
  'update:', // Desktop update dialog (get-state, check-now, mark-downloaded)
  'tasks:', // Task specs board (list, get, create, updateStatus, generateRegistry, board, reindex)
  'boot:', // Boot readiness probe (getReadiness) — the renderer's first read
  'peerSession:', // Other Claude Code sessions on this machine (list, send)
  'surface:', // TASK_2026_538 surface state RPC
  'diagnostics:', // Per-workspace `go vet` consent (go-vet-consent-get, go-vet-consent-set)
  'machines:', // Remote Ptah workers over SSH (list, pair, readiness, session.*) — TASK_2026_858
  'browserProfile:', // Real browser profile policy (desktop only)
  'github:', // GitHub setup of the Project step (desktop main window only)
  SPACE_PREFIX, // App connections of the Spaces (desktop only)
  REMOTE_ACCESS_RPC_PREFIX,
] as const;

/** A `space:` call can carry an app key, so these calls are always redacted. */
function isPrivateMethod(method: string): boolean {
  return method.startsWith(SPACE_PREFIX);
}

/** Only fixed messages may cross the redacted rewind boundary. */
export class RemoteRewindRefusal extends RpcUserError {
  constructor(reason: 'inactive' | 'conflict') {
    super(
      reason === 'inactive'
        ? 'session-not-active: This rewind is not possible. Check the host for details.'
        : 'Files changed since the agent edited them.',
      reason === 'inactive'
        ? 'PROVIDER_SESSION_UNAVAILABLE'
        : 'PROVIDER_SESSION_RUNTIME_FAILED',
    );
  }
}

/** Keep the call site without forwarding the message, cause or custom fields. */
function remoteHandlerError(error: Error, method: string): Error {
  const safe = new Error(`Remote RPC handler failed: ${method}`);
  safe.name = error.name;
  // A multiline message can itself contain lines that look like V8 frames.
  const stack = error.stack ?? '';
  const header = error.toString();
  const frames = stack.startsWith(header)
    ? stack
        .slice(header.length)
        .split('\n')
        .filter((line) => /^\s+at /.test(line))
    : [];
  safe.stack = [safe.toString(), ...frames].join('\n');
  return safe;
}

function isBackgroundPinSaveRefusal(
  error: RpcUserError,
): error is RpcUserError & BackgroundPinSaveRefusal {
  return (
    (error.errorCode === 'AUTH_REQUIRED' ||
      error.errorCode === 'MODEL_NOT_AVAILABLE') &&
    BACKGROUND_PIN_SAVE_REFUSAL in error &&
    error[BACKGROUND_PIN_SAVE_REFUSAL] === true
  );
}

export const RPC_SLOW_WARN_MS_ENV = 'PTAH_RPC_SLOW_WARN_MS';

/**
 * 2000 ms. Deliberately under the renderer's 30 s RPC budget
 * (`libs/frontend/core/.../rpc-call.util.ts`) — by the time that timeout fires
 * the app has been unusable for half a minute and the log says only that ONE
 * call gave up. Warning at 2 s names the slow handler while the process is
 * still alive, which is the difference between "Ptah hung" and "`memory:search`
 * took 9 s" (TASK_2026_323).
 */
export const DEFAULT_RPC_SLOW_WARN_MS = 2000;

/**
 * RPC Handler service for routing RPC method calls
 * Manages registration and execution of RPC methods with security validation
 */
@injectable()
export class RpcHandler {
  private handlers = new Map<string, BaseRpcMethodHandler>();

  /**
   * Resolved once. The threshold cannot change within a process lifetime, and
   * `handleMessage` is the single hottest path in the backend — re-reading
   * `process.env` per call would be measurable instrumentation overhead on the
   * exact path this instrumentation exists to keep honest.
   */
  private readonly slowWarnMs =
    readMsEnv(RPC_SLOW_WARN_MS_ENV) ?? DEFAULT_RPC_SLOW_WARN_MS;

  /**
   * Repeats of the same refusal — an unknown method, or one method returning
   * the same user error — are written once per minute with a count. A caller
   * retrying a stale request every second otherwise floods the log (fix-13).
   */
  private readonly repeatedWarnings = new RepeatedWarningLimiter();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.SENTRY_SERVICE, { isOptional: true })
    private readonly sentryService: SentryService | undefined,
    @inject(PLATFORM_TOKENS.TRACER, { isOptional: true })
    private readonly tracer: ITracer | undefined,
  ) {
    this.logger.debug('RpcHandler: Initialized');
  }

  /**
   * Register an RPC method handler with security validation
   * Validates method name against whitelist before registration
   * Overwrites existing handler if method name already registered
   *
   * @param name - Method name (e.g., 'session:list', 'chat:sendMessage')
   * @param handler - Async function to handle the method (type-safe with generics)
   * @throws Error if method name doesn't match allowed prefixes
   *
   * @example
   * // Type-safe handler with explicit types
   * rpcHandler.registerMethod<SessionListParams, SessionListResult>(
   *   'session:list',
   *   async (params) => {
   *     // params is typed as SessionListParams
   *     const sessions = await sessionManager.listSessions(params.workspacePath);
   *     return { sessions }; // must match SessionListResult
   *   }
   * );
   *
   * // Invalid - throws Error
   * rpcHandler.registerMethod('malicious:hack', async () => { ... });
   * // Error: Invalid method name "malicious:hack" - must start with allowed prefix
   */
  registerMethod<TParams = unknown, TResult = unknown>(
    name: string,
    handler: RpcMethodHandler<TParams, TResult>,
  ): void {
    if (!this.isValidMethodName(name)) {
      const error = `Invalid method name "${name}" - must start with allowed prefix: ${ALLOWED_METHOD_PREFIXES.join(
        ', ',
      )}`;
      this.logger.error(`RpcHandler: ${error}`);
      throw new Error(error);
    }
    if (this.handlers.has(name)) {
      this.logger.warn(`RpcHandler: Overwriting method "${name}"`);
    }
    this.handlers.set(name, handler as BaseRpcMethodHandler);
    this.logger.debug(`RpcHandler: Registered method "${name}"`);
  }

  /**
   * Handle an RPC message from the frontend
   * Routes the message to the appropriate handler and returns a response
   *
   * @param message - RPC message with method, params, correlationId
   * @returns RPC response with success/error state
   *
   * @example
   * const response = await rpcHandler.handleMessage({
   *   method: 'session:list',
   *   params: {},
   *   correlationId: 'abc-123'
   * });
   *
   * if (response.success) {
   *   console.log('Sessions:', response.data);
   * } else {
   *   console.error('Error:', response.error);
   * }
   */
  async handleMessage(
    message: RpcMessage,
    options?: { diagnostics?: 'default' | 'redacted' },
  ): Promise<RpcResponse> {
    const { method, params, correlationId } = message;
    const isPrivate = isPrivateMethod(method);
    const redacted = isPrivate || options?.diagnostics === 'redacted';

    this.logger.debug(`RpcHandler: Handling method "${method}"`, {
      correlationId,
    });

    const handler = this.handlers.get(method);
    if (!handler) {
      const suppressed = this.repeatedWarnings.admit(`not-found|${method}`);
      const message = `RpcHandler: Method not found: "${method}"`;
      if (redacted && suppressed !== null) {
        this.logger.warn(message, { correlationId });
      } else if (suppressed !== null && suppressed > 0) {
        this.logger.warn(message, { suppressedRepeats: suppressed });
      } else if (suppressed !== null) {
        this.logger.warn(message);
      }
      return {
        success: false,
        error: `Method not found: ${method}`,
        correlationId,
      };
    }

    // Timed in a `finally` rather than only on the success path: a handler that
    // throws after 40 seconds is the MOST interesting case, and an error return
    // gives no hint that the failure was preceded by a long block.
    const startedAt = performance.now();
    // Before the handler's synchronous part runs: a block that starts in this
    // very tick must already name its method in the hang log.
    const breadcrumb = hangBreadcrumbs.begin('rpc', method);
    try {
      const data = await handler(params);
      this.logger.debug(`RpcHandler: Method "${method}" succeeded`, {
        correlationId,
      });
      return { success: true, data, correlationId };
    } catch (error) {
      if (error instanceof RpcUserError) {
        // WARN, not debug. This is the branch every deliberate refusal takes
        // — "session not active", "task already completed", "invalid params" —
        // and debug is off in a shipping log. A user reporting "the button did
        // nothing" then produced a log with no record that the call was ever
        // made, let alone why it was refused (TASK_2026_331). An identical
        // refusal repeated within a minute is counted instead of re-written.
        const suppressed = this.repeatedWarnings.admit(
          redacted
            ? `remote-user-error|${method}`
            : `user-error|${method}|${error.errorCode}|${error.message}`,
        );
        if (redacted && suppressed !== null) {
          this.logger.warn(
            `RpcHandler: Method "${method}" returned user error`,
            {
              correlationId,
            },
          );
        } else if (suppressed !== null) {
          this.logger.warn(
            `RpcHandler: Method "${method}" returned user error (${error.errorCode}): ${error.message}`,
            suppressed > 0
              ? { correlationId, suppressedRepeats: suppressed }
              : { correlationId },
          );
        }
        const refusal = isBackgroundPinSaveRefusal(error) ? error : undefined;
        const cause = parseBackgroundAdmissionCause(refusal?.cause);
        const blockingCell = parseBackgroundRoleCell(refusal?.blockingCell);
        return {
          success: false,
          error: isPrivate
            ? 'RPC refused'
            : redacted &&
                !(
                  error instanceof RemoteCallerRefusal ||
                  error instanceof RemoteRewindRefusal
                )
              ? 'Remote RPC refused'
              : error.message,
          errorCode: error.errorCode,
          ...(cause !== undefined ? { cause } : {}),
          ...(blockingCell !== undefined ? { blockingCell } : {}),
          correlationId,
        };
      }
      if (isPrivate) {
        this.logger.error(`RpcHandler: Method "${method}" failed`, {
          correlationId,
        });
        return {
          success: false,
          error: `RPC handler failed: ${method}`,
          correlationId,
        };
      }
      const original =
        error instanceof Error ? error : new Error(String(error));
      const errorObj = redacted
        ? remoteHandlerError(original, method)
        : original;
      this.logger.error(
        `RpcHandler: Method "${method}" failed`,
        redacted ? { correlationId, errorName: errorObj.name } : errorObj,
      );
      this.reportToSentry(errorObj, {
        errorSource: 'rpc-handler',
        extra: { method, correlationId },
      });
      return {
        success: false,
        error: errorObj.message,
        correlationId,
      };
    } finally {
      hangBreadcrumbs.end(breadcrumb);
      this.warnIfSlow(
        method,
        performance.now() - startedAt,
        correlationId,
        redacted,
      );
    }
  }

  /**
   * Emit a warning when a handler occupied the backend for too long.
   *
   * The tracer breadcrumb is best-effort and separately guarded: Sentry being
   * unhappy must never turn a slow RPC into a failed RPC.
   */
  private warnIfSlow(
    method: string,
    elapsedMs: number,
    correlationId: string | undefined,
    redacted: boolean,
  ): void {
    if (elapsedMs < this.slowWarnMs) return;
    const durationMs = roundMs(elapsedMs);

    this.logger.warn('[RPC] slow handler', { method, durationMs });

    if (!this.tracer) return;
    try {
      this.tracer.addBreadcrumb('rpc', 'slow handler', {
        method,
        durationMs,
        correlationId,
      });
    } catch (error: unknown) {
      this.logger.debug(
        '[RPC] slow-handler breadcrumb failed',
        redacted
          ? { method, correlationId }
          : { reason: error instanceof Error ? error.message : String(error) },
      );
    }
  }

  /**
   * Unregister an RPC method handler
   * No-op if method was not registered
   *
   * @param name - Method name to unregister
   *
   * @example
   * rpcHandler.unregisterMethod('session:list');
   */
  unregisterMethod(name: string): void {
    if (this.handlers.delete(name)) {
      this.logger.debug(`RpcHandler: Unregistered method "${name}"`);
    }
  }

  /**
   * Get list of registered method names
   * Useful for debugging and introspection
   *
   * @returns Array of method names
   *
   * @example
   * const methods = rpcHandler.getRegisteredMethods();
   * // ['session:list', 'chat:sendMessage', 'provider:getStatus']
   */
  getRegisteredMethods(): string[] {
    return Array.from(this.handlers.keys());
  }

  /**
   * Validate method name against whitelist
   * Security check to prevent unauthorized method registration
   *
   * @param name - Method name to validate
   * @returns True if method name starts with allowed prefix
   *
   * @example
   * isValidMethodName('session:list')      // true
   * isValidMethodName('chat:sendMessage')  // true
   * isValidMethodName('malicious:hack')    // false
   * isValidMethodName('invalid')           // false
   */
  private isValidMethodName(name: string): boolean {
    return ALLOWED_METHOD_PREFIXES.some((prefix) => name.startsWith(prefix));
  }

  /**
   * Report a handler exception to Sentry at the single RPC chokepoint.
   *
   * Resolved lazily via the container so RpcHandler's constructor signature
   * stays unchanged and tests without Sentry registered keep working. The
   * reporting path is itself wrapped in try/catch so a Sentry failure can
   * never break the RPC response flow.
   */
  private reportToSentry(
    error: Error,
    context: { errorSource: string; extra: Record<string, unknown> },
  ): void {
    if (!this.sentryService) return;
    this.sentryService.captureException(error, context);
  }
}
