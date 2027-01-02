/**
 * Agent tool dispatcher — Phase 3 of TASK_2026_128.
 *
 * Routes the seven 1:1 wrapper MCP tools (`agent_spawn`, `agent_status`,
 * `agent_read`, `agent_message`, `agent_report`, `agent_stop`, `agent_list`)
 * to the underlying
 * `PtahAPI.agent` namespace, plus the blocking `run_check` (TASK_2026_597;
 * an Nx run in the host's working directory), plus `route_decide` and `outcome_report`
 * (TASK_2026_646). Eleven tools. Each route:
 *
 *   1. Parses the inbound `tools/call` arguments through a Zod schema.
 *   2. Delegates to the corresponding `PtahAPI.agent.*` method.
 *   3. Returns an MCP-compliant `{ content, isError?, structuredContent }`
 *      payload. Success text goes through the tool-result budget first —
 *      the same step, with the same per-tool budget, as the HTTP surface —
 *      and `structuredContent` is held to that budget too.
 *
 * On schema-validation failure, returns an MCP `result.isError: true` envelope
 * with `structuredContent.ptah_code = 'mcp_invalid_tool_args'` and the
 * `zod.flatten()` issues — keeps tool-level errors inside the MCP result shape
 * (per spec) rather than as JSON-RPC errors, which is the same convention the
 * HTTP server uses (`mcp-core/protocol-dispatcher.ts:1190-1201`).
 *
 * On underlying-call failure, returns the same envelope with the original
 * error message preserved so external hosts can surface it.
 *
 * Hexagonal: this file lives in the lib, depends only on the lib's own
 * `PtahAPI` + the shared types. It does NOT reach into `apps/ptah-cli/` —
 * `session_submit` lives in a sibling file that takes a CLI-supplied port.
 */

import {
  publicSpawnRouting,
  resolveSpawnRoute,
  SpawnRouteRefusal,
  droppedPinIsNowNamed,
  spawnRouteContext,
} from '../mcp-core/spawn-route-resolver';
import { markTransportDispatch } from '../namespace-builders/agent-namespace.builder';
import {
  auditSpawnRefusal,
  auditSpawnStart,
  owningSpawnWorkspace,
} from '../mcp-core/spawn-bypass-audit';
import { z } from 'zod';
import type { EvaluatedSpawnGate } from '../mcp-core/agent-spawn-limit-gate';
import {
  admitAndRaceSpawn,
  raceSpawnReply,
  SPAWN_REPLY_DEADLINE_MS,
} from '../mcp-core/agent-spawn-deadline';
import type { IOutputChannel } from '@ptah-extension/platform-core';
import {
  desktopApprovalGuard,
  RpcUserError,
  type Logger,
} from '@ptah-extension/vscode-core';
import type { CliDetectionResult } from '@ptah-extension/shared';
import type {
  MCPRequest,
  MCPResponse,
} from '../mcp-core/types/mcp-protocol.types';
import type { PtahAPI } from '../types';
import {
  formatAgentSpawn,
  formatIgnoredPinWarning,
  formatAgentStatus,
  formatAgentMessage,
  formatAgentReport,
  formatAgentStop,
  formatAgentList,
} from '../mcp-core/mcp-response-formatter';
import {
  resolveSpawnLimitTarget,
  spawnRequestTarget,
  type AgentLimitTarget,
} from '../mcp-core/agent-limit.formatter';
import {
  appendPendingSpawnLimits,
  evaluateSpawnLimitGate,
  formatAttemptedLimitSuffix,
  rowsWithSpawnModel,
  settledAgentLimits,
} from '../mcp-core/agent-spawn-limit-gate';
import { renderAgentRead } from '../mcp-core/agent-read.view';
import {
  AGENT_STATUS_REPEAT_WINDOW_MS,
  checkRepeatAgentStatus,
} from '../mcp-core/agent-status-throttle';
import {
  applyToolResultBudget,
  getToolResultBudget,
  spoolToolText,
} from '../mcp-core/tool-result-budget';
import {
  AgentMessageArgsSchema,
  AgentMessageStatusArgsSchema,
} from '../mcp-core/agent-message-args.schema';
import { agentMessageStatusView } from '../mcp-core/agent-message-status.view';
import {
  boundStructuredContent,
  structuredContentFits,
} from './bounded-structured-content';
import { agentToolBudgetName } from './tool-builders';
import { AgentSpawnArgsSchema } from '../mcp-core/agent-spawn-args.schema';
import { AgentSpawnDedupe } from '../mcp-core/agent-spawn-dedupe';
import { isSpawnReplayValid } from '../mcp-core/agent-spawn-replay-status';
import { RunCheckArgsSchema } from '../mcp-core/wait-tools-args.schema';
import { runCheck } from '../mcp-core/run-check.tool';
import { handleRouteToolCall } from '../mcp-core/route-tool-handlers';
import type { OutcomeReportDependencies } from '../mcp-core/tools/outcome-report.tool';
import { handleOutcomeReportToolCall } from '../mcp-core/tools/outcome-report.handler';
import {
  AgentMessageError,
  AgentRoleError,
  LaneSpawnPolicyError,
  CliCommandLineTooLongError,
  MAX_AGENT_REPORT_LENGTH,
} from '@ptah-extension/cli-agent-runtime';

const AgentStatusSchema = z
  .object({ agentId: z.string().min(1).optional() })
  .strict();

const AgentReadSchema = z
  .object({
    agentId: z.string().min(1),
    tail: z.number().int().positive().optional(),
    offset: z.number().int().nonnegative().optional(),
  })
  .strict();

/**
 * `agent_report` arguments. Deliberately NO `agentId` — the reporting agent is
 * identified by the transport, and `strict()` makes an attempt to supply one a
 * visible rejection rather than a silent self-report.
 */
const AgentReportSchema = z
  .object({
    message: z.string().min(1).max(MAX_AGENT_REPORT_LENGTH),
    summary: z.string().min(1).max(200).optional(),
    final: z.boolean().optional(),
  })
  .strict();

const AgentStopSchema = z.object({ agentId: z.string().min(1) }).strict();

const AgentListSchema = z.object({}).strict();

/**
 * MCP-compliant tool-level error response.
 *
 * Per MCP spec, tool execution failures (invalid args, underlying-call errors)
 * stay inside the JSON-RPC `result` field with `isError: true`. JSON-RPC
 * `error` is reserved for protocol-level failures (`Method not found`,
 * malformed request).
 */
function toolError(
  request: MCPRequest,
  text: string,
  ptahCode: string,
  extra: Record<string, unknown> = {},
): MCPResponse {
  return {
    jsonrpc: '2.0',
    id: request.id,
    result: {
      content: [{ type: 'text', text }],
      isError: true,
      structuredContent: { ptah_code: ptahCode, ...extra },
    },
  };
}

/**
 * The refusal of a call while an agent holds the desktop, or null when the
 * call may run. `guardName` is the name of the same tool on the in-process
 * server, so both surfaces refuse the same calls. With no `guardName` the
 * tool has no class, and during a grant it is refused (fail closed). The
 * grant state lives in the process that holds the desktop grant; a server
 * process that never binds it refuses nothing here.
 */
export function desktopGrantRefusal(
  request: MCPRequest,
  tool: string,
  guardName: string | undefined,
  args: unknown,
): MCPResponse | null {
  try {
    if (guardName === undefined) {
      desktopApprovalGuard.assertClassified(false);
    } else {
      desktopApprovalGuard.assert(guardName, args);
    }
    return null;
  } catch (error: unknown) {
    if (!(error instanceof RpcUserError)) throw error;
    return toolError(request, error.message, 'mcp_tool_failed', {
      tool,
      error_code: error.errorCode,
    });
  }
}

/** Budget-step diagnostics go to the dispatcher's logger at warn. */
function budgetOutputChannel(logger: Logger): IOutputChannel {
  const write = (line: string): void => {
    logger.warn(line);
  };
  return {
    name: 'McpStdio',
    appendLine: write,
    append: write,
    clear: () => undefined,
    show: () => undefined,
    dispose: () => undefined,
  };
}

function parseArgs<T>(
  schema: z.ZodType<T>,
  args: unknown,
):
  | { ok: true; data: T }
  | { ok: false; issues: ReturnType<z.ZodError['flatten']> } {
  const candidate = args !== null && typeof args === 'object' ? args : {};
  const result = schema.safeParse(candidate);
  if (result.success) {
    return { ok: true, data: result.data };
  }
  return { ok: false, issues: result.error.flatten() };
}

function describeIssues(issues: ReturnType<z.ZodError['flatten']>): string {
  const fieldEntries = Object.entries(
    issues.fieldErrors as Record<string, string[] | undefined>,
  );
  const fields = fieldEntries
    .map(([field, errs]) => `${field}: ${(errs ?? []).join('; ')}`)
    .join(' | ');
  const top = (issues.formErrors as string[]).join('; ');
  if (fields.length > 0 && top.length > 0) return `${top} | ${fields}`;
  if (fields.length > 0) return fields;
  if (top.length > 0) return top;
  return 'invalid tool arguments';
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Dispatch a single MCP `tools/call` invocation for one of the six agent
 * wrapper tools. Returns `null` when the tool name is not handled by this
 * dispatcher so the caller can try other dispatchers (e.g. `session_submit`).
 */
class StdioSpawnAttemptError extends Error {
  constructor(
    readonly original: unknown,
    readonly gate:
      Awaited<ReturnType<typeof evaluateSpawnLimitGate>> | undefined,
  ) {
    super('Agent spawn attempt failed');
  }
}
class StdioSpawnGateRefusal extends Error {
  constructor(readonly refusal: NonNullable<EvaluatedSpawnGate['refusal']>) {
    super(refusal.text);
  }
}

export class AgentToolDispatcher {
  private readonly spawnDedupe = new AgentSpawnDedupe<
    Awaited<ReturnType<PtahAPI['agent']['spawn']>>
  >();
  constructor(
    private readonly ptahAPI: PtahAPI,
    private readonly logger: Logger,
    private readonly callerSessionId?: string,
    /**
     * The agent this stdio server is serving, when the host that launched
     * `mcp-serve` declared one. The HTTP surface reads the equivalent off the
     * `/agent/{id}` URL segment; stdio has no URL, so the launching process
     * states it instead — same trust level as {@link callerSessionId}, and
     * equally not something the calling model can set.
     *
     * Absent is the normal case for an ordinary external host, and it makes
     * `agent_report` refuse with `unattributed-caller` rather than guess.
     */
    private readonly callerAgentId?: string,
    /** Clock (epoch ms) of the `agent_status` repeat throttle. */
    private readonly now: () => number = () => Date.now(),
    /**
     * Root of the result spool (`<root>/.ptah/tmp/mcp-out`): the full text of
     * an over-budget result and `agent_read`'s saved line ranges. The host
     * process's working directory: set by whoever launched `mcp-serve`, not
     * by the calling model — the stdio counterpart of the HTTP surface's
     * host-owned workspace folder.
     */
    private readonly spoolRoot: () => string = () => process.cwd(),
    /**
     * Outcome-report collaborators, read when the tool is called. Absent:
     * arguments are still parsed, and a valid call answers
     * `outcome store unavailable`.
     */
    private readonly resolveOutcomeReport?: () =>
      OutcomeReportDependencies | undefined,
    private readonly getWorkspaceFolders?: () => readonly string[],
  ) {}

  static readonly TOOL_NAMES: readonly string[] = [
    'agent_spawn',
    'agent_status',
    'agent_read',
    'agent_message',
    'agent_message_status',
    'agent_report',
    'agent_stop',
    'agent_list',
    'run_check',
    'route_decide',
    'outcome_report',
  ];

  handles(name: string): boolean {
    return AgentToolDispatcher.TOOL_NAMES.includes(name);
  }

  /**
   * Lane limits for the agent tool text: for `rows` when given (the list
   * tool), else for a fresh roster (the spawn tool). A named spawn passes its
   * target and model, so the lookup resolves the owner that model runs on.
   * Any failure yields `undefined`: no gate and no limit text, never a
   * changed outcome.
   */
  private async lookupAgentLimits(
    rows?: readonly CliDetectionResult[],
    spawn?: { readonly target: AgentLimitTarget; readonly model?: string },
    options?: { readonly includeLocalEvidence?: boolean },
  ) {
    try {
      if (!this.ptahAPI.agent.limits) return undefined;
      const listed = rows ?? (await this.ptahAPI.agent.list());
      const targetRows = spawn
        ? rowsWithSpawnModel(listed, spawn.target, spawn.model)
        : listed;
      // T6: the list and the spawn gate get local evidence, never the CLI
      // fallback, so the gate sees error-derived blocks and lane health.
      return await (options?.includeLocalEvidence
        ? this.ptahAPI.agent.limits(targetRows, { includeLocalEvidence: true })
        : this.ptahAPI.agent.limits(targetRows));
    } catch {
      // degradation-audit: optional-capability - limit fields only enrich the
      // tool result; LaneLimitLookupService logs its own lane failures, and the
      // result goes out without limits.
      return undefined;
    }
  }

  async dispatch(
    name: string,
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse | null> {
    switch (name) {
      case 'agent_spawn':
        return this.handleSpawn(request, args);
      case 'agent_status':
        return this.handleStatus(request, args);
      case 'agent_read':
        return this.handleRead(request, args);
      case 'agent_message':
        return this.handleMessage(request, args);
      case 'agent_message_status':
        return this.handleMessageStatus(request, args);
      case 'agent_report':
        return this.handleReport(request, args);
      case 'agent_stop':
        return this.handleStop(request, args);
      case 'agent_list':
        return this.handleList(request, args);
      case 'run_check':
        return this.handleRunCheck(request, args);
      case 'route_decide':
        return this.handleRouteDecide(request, args);
      case 'outcome_report':
        return this.handleOutcomeReport(request, args);
      default:
        return null;
    }
  }

  private routeOwner(): string | undefined {
    return (
      this.callerAgentId?.trim() || this.callerSessionId?.trim() || undefined
    );
  }

  private async handleRouteDecide(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const sessionKey = this.routeOwner();
    const reply = await handleRouteToolCall(
      args,
      this.ptahAPI.route,
      this.logger,
      sessionKey ? { sessionKey } : undefined,
    );
    return reply.isError
      ? toolError(request, reply.text, 'mcp_tool_failed', {
          tool: 'route_decide',
        })
      : this.toolSuccess(request, 'route_decide', reply.text);
  }

  private async handleOutcomeReport(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const reply = await handleOutcomeReportToolCall(
      args,
      this.resolveOutcomeReport,
      this.logger,
    );
    return reply.isError
      ? toolError(
          request,
          reply.text,
          reply.invalidArguments ? 'mcp_invalid_tool_args' : 'mcp_tool_failed',
          { tool: 'outcome_report' },
        )
      : this.toolSuccess(request, 'outcome_report', reply.text);
  }

  /**
   * A success result held to the tool's declared budget. The text goes
   * through the step the HTTP surface applies to every success
   * (`protocol-dispatcher.ts` `createToolSuccessResponse`): within the
   * budget it is returned byte-for-byte and nothing is spooled; over it the
   * text is cut to a prefix (the agent tools are hinted `preformatted`), the
   * raw text is spooled under {@link spoolRoot}, and a trailer names the
   * reducer and the spool file.
   *
   * `structuredContent` is held to the same budget, because a host may show
   * it to the model instead of the text: a value whose JSON fits is returned
   * unchanged; a larger one is saved whole as JSON and replaced by a bounded
   * object ({@link boundStructuredContent}). Error results are not budgeted,
   * as on the HTTP surface.
   */
  private async toolSuccess(
    request: MCPRequest,
    tool: string,
    text: string,
    structuredContent?: Record<string, unknown>,
  ): Promise<MCPResponse> {
    const toolName = agentToolBudgetName(tool);
    const budgeted = await applyToolResultBudget({
      text,
      toolName,
      requestId: request.id,
      spoolRoot: this.spoolRoot(),
      output: budgetOutputChannel(this.logger),
    });
    const structured =
      structuredContent === undefined
        ? undefined
        : await this.budgetStructured(
            request,
            toolName,
            structuredContent,
            budgeted.spoolPath,
          );
    return {
      jsonrpc: '2.0',
      id: request.id,
      result: {
        content: [{ type: 'text', text: budgeted.text }],
        ...(structured !== undefined ? { structuredContent: structured } : {}),
      },
    };
  }

  /** `value` when its JSON fits the tool's budget; else the bounded object. */
  private async budgetStructured(
    request: MCPRequest,
    toolName: string,
    value: Record<string, unknown>,
    textSpoolPath: string | undefined,
  ): Promise<Record<string, unknown>> {
    const budget = getToolResultBudget(toolName);
    if (structuredContentFits(value, budget)) {
      return value;
    }
    const spoolRoot = this.spoolRoot();
    const saved = await spoolToolText(
      JSON.stringify(value),
      spoolRoot,
      request.id,
    );
    return boundStructuredContent(value, budget, {
      structured: saved,
      spoolRoot,
      ...(textSpoolPath !== undefined ? { textSpoolPath } : {}),
    });
  }

  private async handleSpawn(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const refusal = desktopGrantRefusal(
      request,
      'agent_spawn',
      'ptah_agent_spawn',
      args,
    );
    if (refusal) return refusal;
    const parsed = parseArgs(AgentSpawnArgsSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_spawn: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_spawn', issues: parsed.issues },
      );
    }
    const p = parsed.data;
    const callerSessionId = this.callerSessionId?.trim() || undefined;
    const routeOwner = this.routeOwner();
    const auditContext = {
      sessionId: routeOwner,
      workspaceRoot: () => {
        const cwd = this.spoolRoot();
        return owningSpawnWorkspace(cwd, this.getWorkspaceFolders?.() ?? [cwd]);
      },
      debug: (message: string) => this.logger.debug(message),
    };
    this.logger.info('[McpStdio] agent_spawn invoked', {
      cli: p.cli ?? (p.ptahCliId ? 'ptah-cli' : 'auto-detect'),
      ptahCliId: p.ptahCliId,
      task: p.task.substring(0, 80) + (p.task.length > 80 ? '...' : ''),
      role: p.role,
      effort: p.effort,
    });
    // A named lane is checked before the spawn (bounded by SPAWN_GATE_WAIT_MS);
    // an auto-detected one bounds the lookup after `agent.spawn` settled.
    let resolvedTier: typeof p.modelTier;
    let target: ReturnType<typeof spawnRequestTarget>;
    const replyStartedAt = Date.now();
    let replyGate: EvaluatedSpawnGate | undefined;
    try {
      const root = this.spoolRoot();
      const scope = JSON.stringify([
        callerSessionId ?? root,
        this.callerAgentId?.trim() || null,
      ]);
      const deduped = await this.spawnDedupe.run(
        scope,
        root,
        p,
        async () => {
          let gate: EvaluatedSpawnGate | undefined;
          const resolution = await resolveSpawnRoute(parsed.data, {
            route: this.ptahAPI.route ?? {},
            resumeRecord: this.ptahAPI.agent.resumeRecord,
            spawnLimitModel: this.ptahAPI.agent.spawnLimitModel,
            limitedByChild:
              this.ptahAPI.agent.isLimitedChildCaller?.(callerSessionId),
            callerSessionId: routeOwner,
            transport: 'stdio',
            debug: (message) => this.logger.debug(message),
          });
          const {
            spawnArgs: p,
            routing,
            routingBypass,
            routingWarnings,
            refusal,
            audit,
          } = resolution;
          if (refusal) throw new SpawnRouteRefusal(refusal, audit);
          target = await resolveSpawnLimitTarget(
            p,
            this.ptahAPI.agent.resumeRecord,
          );
          resolvedTier = p.modelTier;
          const spawnRequest = {
            task: p.task,
            cli: p.cli,
            ptahCliId: p.ptahCliId,
            nativeConnectionId: p.nativeConnectionId,
            workingDirectory: p.workingDirectory,
            timeout: p.timeout,
            files: p.files,
            taskFolder: p.taskFolder,
            deliverables: p.deliverables,
            model: p.model,
            modelTier: p.modelTier,
            resumeSessionId: p.resume_session_id,
            parentSessionId: callerSessionId,
            externalOwner: request._externalOwner,
            role: p.role,
            phase: p.phase,
            skills: p.skills,
            effort: p.effort,
            taskKind: p.taskKind,
            routingSource: p.routingSource,
            route: p.route,
            accountSelection: p.accountSelection,
            permission: p.permission,
            network: p.network,
          };
          const force = p.force;
          const admitted = typeof this.ptahAPI.agent.beginSpawn === 'function';
          const ticket = admitted
            ? this.ptahAPI.agent.beginSpawn(spawnRequest)
            : undefined;
          const pipeline = (): ReturnType<PtahAPI['agent']['spawn']> =>
            spawnRouteContext.run(routing, async () => {
              try {
                const model = this.ptahAPI.agent.spawnLimitModel
                  ? this.ptahAPI.agent.spawnLimitModel(spawnRequest)
                  : spawnRequest.model;
                gate = await evaluateSpawnLimitGate(
                  target,
                  p.force,
                  (namedTarget) =>
                    this.lookupAgentLimits(
                      undefined,
                      { target: namedTarget, model },
                      { includeLocalEvidence: true },
                    ),
                  { model, alternative: routing?.alternative },
                );
                if (gate.refusal) throw new StdioSpawnGateRefusal(gate.refusal);
                markTransportDispatch(
                  ticket
                    ? this.ptahAPI.agent.executeSpawn
                    : this.ptahAPI.agent.spawn,
                  this.ptahAPI.route,
                  routeOwner,
                  spawnRequest,
                );
                const spawned = await (ticket
                  ? this.ptahAPI.agent.executeSpawn(ticket, spawnRequest, force)
                  : this.ptahAPI.agent.spawn(spawnRequest, force));
                if (spawned.status === 'running') {
                  auditSpawnStart(
                    this.ptahAPI.route,
                    auditContext,
                    audit,
                    spawned.agentId,
                    spawned.ptahCliId ?? spawned.cli,
                    routingWarnings,
                  );
                }
                return {
                  ...spawned,
                  routing: spawned.routing ?? publicSpawnRouting(routing),
                  routingBypass:
                    spawned.status === 'running' ? routingBypass : undefined,
                  routingWarnings:
                    spawned.status === 'running' ? routingWarnings : undefined,
                };
              } catch (error: unknown) {
                if (
                  ticket &&
                  (gate === undefined || error instanceof StdioSpawnGateRefusal)
                ) {
                  this.ptahAPI.agent.failSpawn(ticket, error);
                }
                // Callers that share this attempt need the gate of the caller that
                // started it, so each failure reply has the same limit text.
                throw new StdioSpawnAttemptError(error, gate);
              }
            });
          const spawned = ticket
            ? await admitAndRaceSpawn(
                () => ticket,
                () => pipeline(),
                (admission) => this.ptahAPI.agent.markSpawnReplied(admission),
                (
                  admission,
                ): Awaited<ReturnType<PtahAPI['agent']['spawn']>> => ({
                  agentId: admission.agentId,
                  cli: spawnRequest.cli ?? (p.ptahCliId ? 'ptah-cli' : 'codex'),
                  cliDetectionPending: !spawnRequest.cli && !p.ptahCliId,
                  ptahCliId: spawnRequest.ptahCliId,
                  routing: publicSpawnRouting(routing),
                  routingBypass,
                  routingWarnings,
                  status: 'starting' as const,
                  startedAt: admission.startedAt,
                  ...(admission.waitingForMemory && { waitingForMemory: true }),
                }),
              )
            : await pipeline();
          replyGate = gate;
          return spawned;
        },
        (spawned) =>
          !droppedPinIsNowNamed(
            parsed.data,
            spawned,
            this.ptahAPI.route,
            routeOwner,
          ) &&
          isSpawnReplayValid(
            spawned.agentId,
            (id) => this.ptahAPI.agent.status(id),
            (error) =>
              this.logger.warn(
                '[McpStdio] agent spawn replay status unavailable',
                {
                  agentId: spawned.agentId,
                  errorName: error instanceof Error ? error.name : 'unknown',
                },
              ),
          ),
      );
      const result = await deduped.promise;
      if (deduped.replay) {
        return this.toolSuccess(
          request,
          'agent_spawn',
          `Replay of earlier spawn: ${result.agentId}\n` +
            'An identical agent_spawn call started this lane less than 120 s ago, so no second lane was started. ' +
            'Use agent_status / agent_read with this agent ID. ' +
            'To start another identical lane on purpose, pass force: true or a distinct idempotencyKey.' +
            formatIgnoredPinWarning(result) +
            (callerSessionId
              ? ''
              : '\nExternal completion: check the next tool result for a Completion ID block, or re-check with agent_status / agent_read at most 5 times, each at least 60 s apart.'),
          {
            agentId: result.agentId,
            // A lost first reply must not lose its warning (e.g. pinned-at-limit).
            ...(result.routingWarnings && {
              routingWarnings: result.routingWarnings,
            }),
          },
        );
      }
      const forced = replyGate?.forced ?? false;
      if (!callerSessionId) {
        this.logger.warn('[MCP] Lane spawned without parent session', {
          transport: 'stdio',
          agentId: result.agentId,
        });
      }
      const remainingMs = Math.max(
        0,
        SPAWN_REPLY_DEADLINE_MS - (Date.now() - replyStartedAt),
      );
      const limitRace =
        result.status === 'starting' || remainingMs === 0
          ? undefined
          : replyGate &&
            (await raceSpawnReply(
              null,
              replyGate.resolveLimits(() => this.lookupAgentLimits()),
              remainingMs,
            ));
      const limits =
        limitRace?.kind === 'settled'
          ? limitRace.value
          : replyGate?.peekLimits();
      const formattedSpawn = appendPendingSpawnLimits(
        formatAgentSpawn(
          result,
          {
            modelTier: result.ptahCliId
              ? (resolvedTier ?? 'sonnet')
              : undefined,
            forced,
          },
          settledAgentLimits(limits),
        ),
        limits,
      );
      return await this.toolSuccess(
        request,
        'agent_spawn',
        formattedSpawn +
          (callerSessionId
            ? ''
            : '\nExternal completion: check the next tool result for a Completion ID block, or re-check with agent_status / agent_read at most 5 times, each at least 60 s apart.'),
        {
          agentId: result.agentId,
          cli: result.cli,
          status: result.status,
          startedAt: result.startedAt,
          ...(result.routing && { routing: result.routing }),
          ...(result.routingBypass && { routingBypass: result.routingBypass }),
          ...(result.routingWarnings && {
            routingWarnings: result.routingWarnings,
          }),
          ...(result.cliSessionId ? { cliSessionId: result.cliSessionId } : {}),
          ...(result.ptahCliId ? { ptahCliId: result.ptahCliId } : {}),
          ...(result.ptahCliName ? { ptahCliName: result.ptahCliName } : {}),
          ...(result.role ? { role: result.role } : {}),
          ...(result.roleDelivery ? { roleDelivery: result.roleDelivery } : {}),
          ...(result.roleChannel ? { roleChannel: result.roleChannel } : {}),
        },
      );
    } catch (caught: unknown) {
      const err =
        caught instanceof StdioSpawnAttemptError ? caught.original : caught;
      const replyGate =
        caught instanceof StdioSpawnAttemptError ? caught.gate : undefined;
      if (err instanceof SpawnRouteRefusal) {
        auditSpawnRefusal(
          this.ptahAPI.route,
          auditContext,
          err.audit,
          err.refusal,
          p,
        );
        return toolError(request, err.message, 'mcp_tool_failed', {
          tool: 'agent_spawn',
          state: err.refusal.code,
        });
      }
      if (err instanceof StdioSpawnGateRefusal) {
        const { verdict } = err.refusal;
        this.logger.info('[McpStdio] agent_spawn refused at limit', {
          cli: verdict.limit.row.cli,
          ptahCliId: verdict.limit.row.ptahCliId,
          reason: verdict.block.kind,
        });
        return toolError(request, err.refusal.text, 'mcp_tool_failed', {
          tool: 'agent_spawn',
          state: 'lane_at_limit',
          lane: {
            cli: verdict.limit.row.cli,
            ptahCliId: verdict.limit.row.ptahCliId,
          },
          reason: verdict.block.kind,
          ...(verdict.block.resetsAt !== undefined
            ? { resetsAt: new Date(verdict.block.resetsAt).toISOString() }
            : {}),
        });
      }
      // The lane the request named, so a failed spawn shows the same
      // `Limit state` a successful spawn on that lane would (design §5.2).
      const limits = await replyGate?.resolveLimits(() =>
        this.lookupAgentLimits(),
      );
      const limitBlock = formatAttemptedLimitSuffix(limits, target, {
        forced: replyGate?.forced,
      });
      this.logger.error(
        '[McpStdio] agent_spawn failed',
        err instanceof Error ? err : new Error(errorMessage(err)),
      );
      if (err instanceof LaneSpawnPolicyError) {
        return toolError(
          request,
          JSON.stringify(err.refusal),
          'mcp_tool_failed',
          { tool: 'agent_spawn', ...err.refusal },
        );
      }
      if (err instanceof AgentRoleError) {
        return toolError(
          request,
          `agent_spawn role ${err.code}: ${err.message}${limitBlock}`,
          'mcp_tool_failed',
          {
            tool: 'agent_spawn',
            state: err.code,
            availableRoles: err.availableRoles,
          },
        );
      }
      if (err instanceof CliCommandLineTooLongError) {
        return toolError(
          request,
          `agent_spawn command line too long (${err.measured} against a limit of ${err.limit}): ${err.message}${limitBlock}`,
          'mcp_tool_failed',
          {
            tool: 'agent_spawn',
            state: 'command_line_too_long',
            measured: err.measured,
            limit: err.limit,
          },
        );
      }
      return toolError(
        request,
        `agent_spawn failed: ${errorMessage(err)}${limitBlock}`,
        'mcp_tool_failed',
        { tool: 'agent_spawn' },
      );
    }
  }

  private async handleStatus(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentStatusSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_status: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_status', issues: parsed.issues },
      );
    }
    try {
      const result = await this.ptahAPI.agent.status(parsed.data.agentId);
      const now = this.now();
      const unchanged = checkRepeatAgentStatus(
        this.ptahAPI,
        { agentId: this.callerAgentId, sessionId: this.callerSessionId },
        parsed.data.agentId,
        result,
        now,
      );
      if (unchanged !== null) {
        // A stdio host does not receive `<agent-lane-completed>`; it is told
        // when a repeat call returns the full status again.
        const fullAgain = new Date(
          Date.parse(unchanged.since) + AGENT_STATUS_REPEAT_WINDOW_MS,
        ).toISOString();
        return await this.toolSuccess(
          request,
          'agent_status',
          `Status unchanged since ${unchanged.since} (${unchanged.status}). ` +
            `Repeat calls return this line until ${fullAgain}; a status ` +
            'change is reported at once.',
          {
            agentId: unchanged.agentId,
            status: unchanged.status,
            unchangedSince: unchanged.since,
          },
        );
      }
      return await this.toolSuccess(
        request,
        'agent_status',
        formatAgentStatus(result),
        { agents: Array.isArray(result) ? result : [result] },
      );
    } catch (err) {
      return toolError(
        request,
        `agent_status failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_status' },
      );
    }
  }

  private async handleRead(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentReadSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_read: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_read', issues: parsed.issues },
      );
    }
    try {
      const result = await this.ptahAPI.agent.read(
        parsed.data.agentId,
        parsed.data.tail,
        parsed.data.offset,
      );
      // The same budgeted window the HTTP surface returns. It already fits
      // the budget, so the budget step below returns it unchanged.
      const view = await renderAgentRead(
        result,
        parsed.data.offset,
        getToolResultBudget('ptah_agent_read'),
        (text) => spoolToolText(text, this.spoolRoot(), request.id),
      );
      return await this.toolSuccess(request, 'agent_read', view.text, {
        agentId: result.agentId,
        lineCount: view.shownLines,
        totalLines: result.totalLines,
        omittedLines: result.totalLines - view.shownLines,
        stdout: view.stdout,
        stderr: view.stderr,
        truncated: result.truncated,
      });
    } catch (err) {
      return toolError(
        request,
        `agent_read failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_read' },
      );
    }
  }

  private async handleMessage(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const refusal = desktopGrantRefusal(
      request,
      'agent_message',
      'ptah_agent_message',
      args,
    );
    if (refusal) return refusal;
    // The SAME schema the HTTP surface validates.
    const parsed = parseArgs(AgentMessageArgsSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_message: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_message', issues: parsed.issues },
      );
    }
    try {
      const outcome = await this.ptahAPI.agent.message(
        parsed.data.agentId,
        parsed.data.message,
        parsed.data.delivery,
        parsed.data.allowPartialTurnLoss,
        parsed.data.idempotencyKey,
      );
      return await this.toolSuccess(
        request,
        'agent_message',
        formatAgentMessage({ agentId: parsed.data.agentId, ...outcome }),
        {
          agentId: parsed.data.agentId,
          mode: outcome.mode,
          ...(outcome.messageId !== undefined
            ? { messageId: outcome.messageId }
            : {}),
          ...(outcome.detail !== undefined ? { detail: outcome.detail } : {}),
        },
      );
    } catch (err: unknown) {
      // `not_found` / `restored` / `not_running` are three different next
      // actions for the calling model, so the code travels with the message
      // instead of being flattened into one failure string.
      if (err instanceof AgentMessageError) {
        return toolError(
          request,
          `agent_message could not reach agent ${parsed.data.agentId} — ${err.code}: ${err.message}`,
          'mcp_tool_failed',
          { tool: 'agent_message', state: err.code },
        );
      }
      return toolError(
        request,
        `agent_message failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_message' },
      );
    }
  }

  private async handleMessageStatus(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentMessageStatusArgsSchema, args);
    if (!parsed.ok)
      return toolError(
        request,
        `Invalid arguments for agent_message_status: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_message_status', issues: parsed.issues },
      );
    try {
      const result = await this.ptahAPI.agent.messageStatus(
        parsed.data.agentId,
        parsed.data.messageId,
      );
      const view = agentMessageStatusView(
        parsed.data.agentId,
        parsed.data.messageId,
        result,
      );
      return await this.toolSuccess(
        request,
        'agent_message_status',
        JSON.stringify(view),
        view,
      );
    } catch {
      return toolError(
        request,
        'agent_message_status failed',
        'mcp_tool_failed',
        { tool: 'agent_message_status' },
      );
    }
  }

  private async handleReport(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentReportSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_report: ${describeIssues(
          parsed.issues,
        )}. There is no "agentId" argument — the reporting agent is identified by the connection it calls on.`,
        'mcp_invalid_tool_args',
        { tool: 'agent_report', issues: parsed.issues },
      );
    }
    // Identity from the transport, never from the arguments. A lane id wins;
    // without one, the launcher-provided host session id reports as a child
    // session (the router accepts only a registered child). No id at all means
    // the report is refused, not attributed to a guess.
    const callerAgentId = this.callerAgentId;
    const callerSessionId = this.callerSessionId?.trim() || undefined;
    const hasAgentId = callerAgentId !== undefined && callerAgentId.length > 0;
    if (!hasAgentId && callerSessionId === undefined) {
      const refusal = {
        delivered: false,
        reason: 'unattributed-caller' as const,
      };
      return this.toolSuccess(
        request,
        'agent_report',
        formatAgentReport(refusal),
        refusal,
      );
    }
    try {
      const { message, summary, final } = parsed.data;
      const report = {
        message,
        summary,
        ...(final !== undefined ? { final } : {}),
      };
      const delivery = await this.ptahAPI.agent.report(
        hasAgentId
          ? { agentId: callerAgentId, ...report }
          : { childSessionId: callerSessionId as string, ...report },
      );
      return await this.toolSuccess(
        request,
        'agent_report',
        formatAgentReport(delivery),
        {
          delivered: delivery.delivered,
          ...(delivery.pending !== undefined
            ? { pending: delivery.pending }
            : {}),
          ...(delivery.reason !== undefined ? { reason: delivery.reason } : {}),
          ...(delivery.parentSessionId !== undefined
            ? { parentSessionId: delivery.parentSessionId }
            : {}),
          ...(delivery.queued !== undefined ? { queued: delivery.queued } : {}),
          ...(delivery.receiptId !== undefined
            ? { receiptId: delivery.receiptId }
            : {}),
          ...(delivery.receiptState !== undefined
            ? { receiptState: delivery.receiptState }
            : {}),
        },
      );
    } catch (err: unknown) {
      return toolError(
        request,
        `agent_report failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_report' },
      );
    }
  }

  private async handleStop(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentStopSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_stop: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_stop', issues: parsed.issues },
      );
    }
    try {
      const result = await this.ptahAPI.agent.stop(parsed.data.agentId);
      return await this.toolSuccess(
        request,
        'agent_stop',
        formatAgentStop(result),
        {
          agentId: result.agentId,
          cli: result.cli,
          status: result.status,
          ...(result.exitCode !== undefined
            ? { exitCode: result.exitCode }
            : {}),
        },
      );
    } catch (err) {
      return toolError(
        request,
        `agent_stop failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_stop' },
      );
    }
  }

  private async handleList(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(AgentListSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for agent_list: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'agent_list', issues: parsed.issues },
      );
    }
    try {
      const agents = await this.ptahAPI.agent.list();
      const limits = await this.lookupAgentLimits(agents, undefined, {
        includeLocalEvidence: true,
      });
      const roles = await this.listRolesOrEmpty();
      return await this.toolSuccess(
        request,
        'agent_list',
        formatAgentList(agents, roles, limits),
        { agents, total: agents.length, roles },
      );
    } catch (err) {
      return toolError(
        request,
        `agent_list failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'agent_list' },
      );
    }
  }

  /**
   * `run_check`: the HTTP `ptah_run_check` handler on this surface. The
   * workspace root is {@link spoolRoot} — the directory the launching
   * process set — never an argument.
   */
  private async handleRunCheck(
    request: MCPRequest,
    args: unknown,
  ): Promise<MCPResponse> {
    const parsed = parseArgs(RunCheckArgsSchema, args);
    if (!parsed.ok) {
      return toolError(
        request,
        `Invalid arguments for run_check: ${describeIssues(parsed.issues)}`,
        'mcp_invalid_tool_args',
        { tool: 'run_check', issues: parsed.issues },
      );
    }
    try {
      // A peer cancel or the stdio stream ending kills the Nx tree.
      const outcome = await runCheck(parsed.data, {
        workspaceRoot: this.spoolRoot(),
        signal: request._abortSignal,
      });
      if (outcome.isError) {
        return toolError(request, outcome.text, 'mcp_tool_failed', {
          tool: 'run_check',
          cwd: outcome.structured.cwd,
        });
      }
      // `structured.cwd` names the folder the check ran in (S4-a review S1).
      return await this.toolSuccess(request, 'run_check', outcome.text, {
        ...outcome.structured,
      });
    } catch (err: unknown) {
      return toolError(
        request,
        `run_check failed: ${errorMessage(err)}`,
        'mcp_tool_failed',
        { tool: 'run_check' },
      );
    }
  }

  private async listRolesOrEmpty(): Promise<string[]> {
    try {
      return await this.ptahAPI.agent.listRoles();
    } catch (err: unknown) {
      // degradation-audit: optional-capability - the role roster is an
      // enrichment on top of the agent list, which still rejects the whole
      // call on failure; an unreadable roster logs a warning and lists no roles.
      this.logger.warn('[McpStdio] agent_list could not list roles', {
        error: errorMessage(err),
      });
      return [];
    }
  }
}
