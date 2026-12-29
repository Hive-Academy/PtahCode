/**
 * JobRunner — claims a slot, dispatches to a handler, and records the outcome.
 *
 * The runner owns NO scheduling logic; it is a pure executor invoked by
 * {@link CronScheduler} (for the next-fire path) and {@link CatchupCoordinator}
 * (for missed slots after resume).
 *
 * Concurrency: a global semaphore (max = `CronSchedulerOptions.maxConcurrentJobs`)
 * gates entry. Slots that can't acquire the semaphore are persisted as
 * `skipped` with reason `concurrency-limit` so the operator sees them in
 * `cron:runs` instead of vanishing silently.
 *
 * Dispatch:
 *   - `prompt` starting with `handler:NAME[:SUB]` → look up `IHandlerRegistry`.
 *     If unregistered → mark failed (this is a config bug, not a transient).
 *   - otherwise → forward the prompt to `SDK_INTERNAL_QUERY_SERVICE` and
 *     drain the stream until a `result` message lands. The result message's
 *     summary (or "ok") is stored. The first `session_id` the stream reports is
 *     written to the run row once, so run history can name the SDK session.
 *
 * Abort: every run is wrapped in an `AbortController` linked to the optional
 * caller `signal`. Aborts are recorded as `skipped` with reason `aborted`
 * and the source of the cancellation.
 *
 * Outcome: a handler that returns `{ outcome: 'skipped', reason }` is recorded
 * as `skipped` too — it ran and deliberately did nothing (see
 * {@link JobHandlerResult.outcome}). So `job_runs` carries three distinct
 * terminal answers for a handler that was actually entered: `succeeded` (work
 * happened), `skipped` (a gate closed, nothing to retry) and `failed` (it
 * threw).
 *
 * A prompt run that the SDK reports as a success is not automatically a
 * success of the RUN: when a tool call was refused (issue #1687), the model
 * receives the rejection, may give up, and the SDK still reports `success`.
 * Such a run is recorded `failed` with the refusals in `error_message`, the
 * model's full summary in `result_summary`, and the terminal facts (turns,
 * stop reason) already written by `setTerminalFacts`.
 */
import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { CRON_TOKENS } from './di/tokens';
import { CronConfigError } from './errors';
import { CRON_JOB_MAX_TURNS_CEILING } from './cron-job.service';
import type { IJobStore } from './job.store';
import type { IRunStore } from './run.store';
import { SlotAlreadyClaimedError } from './run.store';
import { serializeRedactedJson, ToolTrace } from './tool-trace';
import type {
  RunId,
  ScheduledModelCapPort,
  ScheduledModelCapResult,
} from '@ptah-extension/shared';
import type { IHandlerRegistry, JobHandlerResult, ScheduledJob } from './types';
import {
  SDK_TOKENS,
  redactMcpErrorText,
  isNativeRuntimeRefusal,
} from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  internalQueryGatewayScope,
  resolveMcpSessionWiring,
  type IMcpGateway,
  type IMcpServerStatus,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type {
  InternalQueryConfig,
  InternalQueryHandle,
  IWorkspaceLlmResolver,
  WorkspaceLlmSnapshot,
} from '@ptah-extension/agent-sdk';

/**
 * SDK_INTERNAL_QUERY_SERVICE has a single relevant method: `execute(config)`.
 * Importing the concrete class would couple us to the SDK module's heavy
 * graph, so we declare just the slice we use.
 */
interface IInternalQueryService {
  execute(config: InternalQueryConfig): Promise<InternalQueryHandle>;
}

const HANDLER_PREFIX = 'handler:';
const SUMMARY_CAP = 500;
/** High safety cap on full stored run summaries (32 KB). */
export const STORED_SUMMARY_CAP = 32_768;
/** One refusal reason inside the stopped-early error message. */
const REFUSAL_REASON_CAP = 300;
const MCP_WARNING_CAP = 300;
const MODEL_CAP_NOTE_CAP = 200;

/** One MCP server the run could not use, as named in the run summary. */
interface UnavailableMcpServer {
  readonly name: string;
  readonly status: string;
  readonly detail?: string;
}

/**
 * The `system`/`init` message lists every MCP server the CLI loaded. Returns
 * the entries that are neither `connected` nor deliberately `disabled`, with
 * the CLI's error text, redacted, as detail when it gives one.
 */
function readUnavailableInitServers(msg: unknown): UnavailableMcpServer[] {
  if (!msg || typeof msg !== 'object') return [];
  const m = msg as { type?: unknown; subtype?: unknown; mcp_servers?: unknown };
  if (m.type !== 'system' || m.subtype !== 'init') return [];
  if (!Array.isArray(m.mcp_servers)) return [];
  const out: UnavailableMcpServer[] = [];
  for (const entry of m.mcp_servers as unknown[]) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { name?: unknown; status?: unknown; error?: unknown };
    if (typeof e.name !== 'string' || typeof e.status !== 'string') continue;
    if (e.status === 'connected' || e.status === 'disabled') continue;
    out.push({
      name: e.name,
      status: e.status,
      ...(typeof e.error === 'string' && e.error.length > 0
        ? { detail: redactMcpErrorText(e.error) }
        : {}),
    });
  }
  return out;
}

/**
 * One warning line naming every MCP server the run could not use, capped at
 * 300 characters, or `''` when there is none. Details are already redacted.
 * The warning never changes the run status (decision 6): the job reached its
 * own verdict either way.
 */
function mcpWarningLine(unavailable: readonly UnavailableMcpServer[]): string {
  if (unavailable.length === 0) return '';
  const names = unavailable
    .map((s) =>
      s.detail
        ? `${s.name}(${s.status}: ${s.detail})`
        : `${s.name}(${s.status})`,
    )
    .join(', ');
  return `\n[warning] MCP unavailable: ${names}`.slice(0, MCP_WARNING_CAP);
}

/** `base` capped at 500 characters, then the MCP warning line. */
function withMcpWarning(
  base: string,
  unavailable: readonly UnavailableMcpServer[],
): string {
  return base.slice(0, SUMMARY_CAP) + mcpWarningLine(unavailable);
}

/**
 * One trailing note line recording when routing rules clamped the cron run's
 * model, or `''` when uncapped.
 */
function formatModelCapNote(
  originalModel: string,
  resolvedModel: string,
  cappedAlias: string,
): string {
  const target =
    resolvedModel !== cappedAlias
      ? `${resolvedModel} (${cappedAlias})`
      : resolvedModel;
  return `\n[model-cap] capped ${originalModel} -> ${target}`.slice(
    0,
    MODEL_CAP_NOTE_CAP,
  );
}

/**
 * Every SDK message carries the id of the session that produced it; the
 * `system`/`init` message is the first one. Returns it when present.
 */
function readSessionId(msg: unknown): string | undefined {
  if (!msg || typeof msg !== 'object') return undefined;
  const sessionId = (msg as { session_id?: unknown }).session_id;
  return typeof sessionId === 'string' && sessionId.length > 0
    ? sessionId
    : undefined;
}

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file);
  return (
    relative !== '..' &&
    !relative.startsWith('..' + path.sep) &&
    !path.isAbsolute(relative)
  );
}

async function hasOutputFile(
  root: string | null,
  file: string,
  runStartedAt: number,
): Promise<boolean> {
  if (!root || path.win32.parse(file).root || path.posix.isAbsolute(file)) {
    return false;
  }
  const candidate = path.resolve(root, file);
  if (!inside(root, candidate)) return false;
  try {
    const [actualRoot, actualFile] = await Promise.all([
      realpath(root),
      realpath(candidate),
    ]);
    if (!inside(actualRoot, actualFile)) return false;
    const info = await stat(actualFile);
    return (
      info.isFile() && info.size > 0 && info.mtimeMs >= runStartedAt - 2000
    );
  } catch {
    // degradation-audit: reported - unavailable files are named in the failed run.
    return false;
  }
}

class MissingOutputsError extends Error {
  constructor(
    readonly outputs: string[],
    readonly tail?: string,
  ) {
    super('missing required outputs: ' + outputs.join(', '));
  }
}

export function lineMatchesMarker(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed === marker ||
    (trimmed.startsWith(marker) && /^[\s:]/.test(trimmed.slice(marker.length)))
  );
}

async function verifyOutputs(
  job: ScheduledJob,
  text: string,
  runStartedAt: number,
): Promise<void> {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const missing: string[] = [];
  for (const output of job.requiredOutputs ?? []) {
    if (output.kind === 'file') {
      if (!(await hasOutputFile(job.workspaceRoot, output.path, runStartedAt)))
        missing.push(output.path);
    } else if (!lines.some((line) => lineMatchesMarker(line, output.marker))) {
      missing.push(output.marker);
    }
  }
  if (missing.length) {
    const tail = redactedTail(text);
    throw new MissingOutputsError(missing, tail);
  }
}

/**
 * Bare provider API tokens (`sk-ant-...`, `sk-...`, `ghp_...`, `AKIA...`) that
 * do not sit behind a header or `key=` assignment handled by `redactMcpErrorText`.
 */
const BARE_PROVIDER_TOKEN =
  /(?<![A-Za-z0-9_-])(?:sk-ant-[A-Za-z0-9_-]{6,}|sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|AKIA[0-9A-Z]{16})(?![A-Za-z0-9_-])/g;

function redactRunOutput(text: string): string {
  return redactMcpErrorText(text).replace(
    BARE_PROVIDER_TOKEN,
    '***redacted***',
  );
}

function storedSummary(text: string): string {
  const redacted = redactRunOutput(text);
  return redacted.length > STORED_SUMMARY_CAP
    ? redacted.slice(0, STORED_SUMMARY_CAP)
    : redacted;
}

function redactedTail(text: string): string | undefined {
  if (!text) return undefined;
  const redacted = redactRunOutput(text);
  return redacted.slice(-SUMMARY_CAP) || undefined;
}

function terminalText(value: unknown): string | null {
  return typeof value === 'string'
    ? redactRunOutput(value).slice(0, SUMMARY_CAP)
    : null;
}

function extractHandlerName(prompt: string): string | undefined {
  if (!prompt.startsWith(HANDLER_PREFIX)) return undefined;
  const rest = prompt.slice(HANDLER_PREFIX.length).trim();
  return rest.length > 0 ? rest : undefined;
}

/**
 * One refused tool call of a run (issue #1687).
 *
 * The rejection reaches the model as an error tool result and the run can end
 * "successfully" afterwards, so it is collected from every source the SDK
 * gives: the `system`/`permission_denied` message (which carries the rejection
 * text), the authoritative `permission_denials` list on the terminal result,
 * and the error tool result itself (through the tool trace).
 */
interface ToolRefusal {
  readonly toolName: string;
  readonly toolUseId?: string;
  /** Rejection text returned to the model. */
  readonly message?: string;
  /** Human-readable reason from the deciding component, when given. */
  readonly decisionReason?: string;
  /** Discriminator of the deciding component (`rule`, `mode`, ...). */
  readonly decisionReasonType?: string;
  /** Redacted, capped JSON of the refused call's input. */
  readonly input?: string;
}

function refusalReasonText(text: string): string {
  return redactRunOutput(text).slice(0, SUMMARY_CAP);
}

/** `system`/`permission_denied`: the CLI's own record of a refused call. */
function readPermissionDenied(msg: unknown): ToolRefusal | undefined {
  if (!msg || typeof msg !== 'object') return undefined;
  const m = msg as {
    type?: unknown;
    subtype?: unknown;
    tool_name?: unknown;
    tool_use_id?: unknown;
    message?: unknown;
    decision_reason?: unknown;
    decision_reason_type?: unknown;
  };
  if (m.type !== 'system' || m.subtype !== 'permission_denied')
    return undefined;
  if (typeof m.tool_name !== 'string' || m.tool_name.length === 0) {
    return undefined;
  }
  return {
    toolName: m.tool_name,
    ...(typeof m.tool_use_id === 'string' ? { toolUseId: m.tool_use_id } : {}),
    ...(typeof m.message === 'string' ? { message: m.message } : {}),
    ...(typeof m.decision_reason === 'string'
      ? { decisionReason: m.decision_reason }
      : {}),
    ...(typeof m.decision_reason_type === 'string'
      ? { decisionReasonType: m.decision_reason_type }
      : {}),
  };
}

/**
 * The terminal result's `permission_denials` list. The CLI documents it as the
 * authoritative record: an advisory event can be lost, this list cannot.
 */
function readResultDenials(result: {
  permission_denials?: unknown;
}): ToolRefusal[] {
  if (!Array.isArray(result.permission_denials)) return [];
  const out: ToolRefusal[] = [];
  for (const entry of result.permission_denials) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as {
      tool_name?: unknown;
      tool_use_id?: unknown;
      tool_input?: unknown;
    };
    if (typeof e.tool_name !== 'string' || e.tool_name.length === 0) continue;
    let input: string | undefined;
    if (e.tool_input !== undefined) {
      try {
        const serialized = serializeRedactedJson(e.tool_input, redactRunOutput);
        input =
          serialized !== undefined
            ? serialized.slice(0, SUMMARY_CAP)
            : undefined;
      } catch {
        // degradation-audit: reported - a non-serializable input drops only
        // the input text; the refusal itself is still recorded and logged.
        input = undefined;
      }
    }
    out.push({
      toolName: e.tool_name,
      ...(typeof e.tool_use_id === 'string'
        ? { toolUseId: e.tool_use_id }
        : {}),
      ...(input !== undefined ? { input } : {}),
    });
  }
  return out;
}

function refusalKey(refusal: ToolRefusal, fallbackIndex: number): string {
  return refusal.toolUseId ?? `${refusal.toolName}#${fallbackIndex}`;
}

/**
 * Merges `next` into the refusal it belongs to (by tool-use id) and returns
 * the merged record plus whether it was new. The permission message arrives
 * with the rejection text, the result list with the tool input; the run wants
 * both on one line.
 */
function mergeRefusal(
  refusals: Map<string, ToolRefusal>,
  next: ToolRefusal,
): { key: string; refusal: ToolRefusal; isNew: boolean } {
  const key = refusalKey(next, refusals.size);
  const known = refusals.get(key);
  if (!known) {
    refusals.set(key, next);
    return { key, refusal: next, isNew: true };
  }
  const merged: ToolRefusal = {
    toolName: known.toolName,
    ...((known.toolUseId ?? next.toolUseId)
      ? { toolUseId: known.toolUseId ?? next.toolUseId }
      : {}),
    ...((known.message ?? next.message)
      ? { message: known.message ?? next.message }
      : {}),
    ...((known.decisionReason ?? next.decisionReason)
      ? { decisionReason: known.decisionReason ?? next.decisionReason }
      : {}),
    ...((known.decisionReasonType ?? next.decisionReasonType)
      ? {
          decisionReasonType:
            known.decisionReasonType ?? next.decisionReasonType,
        }
      : {}),
    ...((known.input ?? next.input)
      ? { input: known.input ?? next.input }
      : {}),
  };
  refusals.set(key, merged);
  return { key, refusal: merged, isNew: false };
}

/**
 * Thrown when the SDK ended the run successfully but tool calls were refused.
 * It carries the model's full final summary so `markFailed` can store it.
 */
class RunStoppedEarlyError extends Error {
  constructor(
    readonly refusals: readonly ToolRefusal[],
    readonly summary: string | undefined,
    readonly missingOutputs?: string[],
  ) {
    super(
      'run stopped early after ' +
        `${refusals.length} refused tool call(s): ` +
        refusals
          .map((refusal) => {
            const reason = refusal.message ?? refusal.decisionReason;
            return reason
              ? `${refusal.toolName} (${refusalReasonText(reason).slice(0, REFUSAL_REASON_CAP)})`
              : refusal.toolName;
          })
          .join('; ') +
        (missingOutputs?.length
          ? `; missing required outputs: ${missingOutputs.join(', ')}`
          : ''),
    );
    this.name = 'RunStoppedEarlyError';
  }
}

export interface JobRunnerRunOptions {
  /** Caller-provided abort signal (e.g. from `runNow` or shutdown). */
  signal?: AbortSignal;
  /**
   * Reserved for catchup: when true, the runner will *not* update
   * `lastRunAt`/`nextRunAt` on the job (the coordinator drives those for
   * batched replays). Default false.
   */
  suppressJobTimestamps?: boolean;
}

@injectable()
export class JobRunner {
  /** In-flight count — guarded by `maxConcurrent`. */
  private inFlight = 0;
  /** Resolved at construction; the scheduler can call `setMaxConcurrent`. */
  private maxConcurrent = 3;

  constructor(
    @inject(CRON_TOKENS.CRON_RUN_STORE)
    private readonly runs: IRunStore,
    @inject(CRON_TOKENS.CRON_JOB_STORE)
    private readonly jobs: IJobStore,
    @inject(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE)
    private readonly internalQuery: IInternalQueryService,
    @inject(CRON_TOKENS.CRON_HANDLER_REGISTRY)
    private readonly handlers: IHandlerRegistry,
    @inject(TOKENS.LOGGER)
    private readonly logger: Logger,
    /** Provider + model for the job's own workspace (never the active one's). */
    @inject(SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER)
    private readonly workspaceLlm: IWorkspaceLlmResolver,
    /**
     * Optional: a host with no in-process MCP server (the CLI) resolves
     * nothing and every job runs exactly as it did before.
     */
    @inject(PLATFORM_TOKENS.MCP_SERVER_STATUS, { isOptional: true })
    private readonly mcpServerStatus: IMcpServerStatus | null = null,
    /**
     * Optional: a host without auth secrets binds no gateway. Read only for
     * the run-summary warning about connectors that were not available.
     */
    @inject(PLATFORM_TOKENS.MCP_GATEWAY, { isOptional: true })
    private readonly mcpGateway?: IMcpGateway,
    /**
     * Optional: workspace settings provider used to read `cron.defaultModel`.
     * Omitted on hosts without settings; absent behaves like an empty setting.
     */
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspaceSettings: IWorkspaceProvider | null = null,
    /**
     * Optional: clamps the resolved cron model down to the active global
     * `routingRules` `maxTier` cap (including `job.model` pins). Omitted on
     * CLI hosts so `cli-engine`/`platform-cli` need no lane-routing binding.
     */
    @inject(CRON_TOKENS.CRON_MODEL_CAP, { isOptional: true })
    private readonly modelCap: ScheduledModelCapPort | null = null,
  ) {}

  /**
   * Set the global concurrency cap. Called by `CronScheduler` after it reads
   * `cron.maxConcurrentJobs` from settings; defaults to 3 if never called.
   */
  setMaxConcurrent(n: number): void {
    if (!Number.isFinite(n) || n < 1) {
      throw new CronConfigError(
        `JobRunner.setMaxConcurrent: expected positive integer, got ${n}`,
      );
    }
    this.maxConcurrent = Math.floor(n);
  }

  /** Read-only view for tests / metrics. */
  get currentInFlight(): number {
    return this.inFlight;
  }

  /**
   * Claim a slot and execute the job. Returns when the run terminates
   * (succeeded / failed / skipped). Never throws — all errors are recorded
   * on the run row so the scheduler loop continues.
   */
  async run(
    job: ScheduledJob,
    scheduledFor: number,
    opts: JobRunnerRunOptions = {},
  ): Promise<void> {
    let runId: RunId;
    try {
      const claimed = this.runs.tryClaim(job.id, scheduledFor);
      runId = claimed.id;
    } catch (err) {
      // degradation-audit: reported - a lost slot race is logged at debug and
      // any other claim failure at error (logWithContext) here; the run is
      // skipped and the scheduler loop continues.
      if (err instanceof SlotAlreadyClaimedError) {
        this.logger.debug('[cron-scheduler] slot already claimed', {
          jobId: job.id,
          scheduledFor,
        });
        return;
      }
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.logWithContext('error', '[cron-scheduler] tryClaim failed', {
        error,
        metadata: {
          jobId: job.id,
          scheduledFor,
          handler: extractHandlerName(job.prompt),
        },
      });
      return;
    }
    if (this.inFlight >= this.maxConcurrent) {
      this.runs.markSkipped(runId, 'concurrency-limit');
      this.logger.warn('[cron-scheduler] skipped: concurrency cap reached', {
        jobId: job.id,
        scheduledFor,
        max: this.maxConcurrent,
      });
      return;
    }
    const localCtl = new AbortController();
    const onCallerAbort = (): void => localCtl.abort();
    if (opts.signal) {
      if (opts.signal.aborted) localCtl.abort();
      else opts.signal.addEventListener('abort', onCallerAbort, { once: true });
    }

    this.inFlight += 1;
    const runStartedAt = Date.now();
    this.runs.markStarted(runId);

    try {
      localCtl.signal.throwIfAborted();
      const result = await this.dispatch(
        job,
        scheduledFor,
        localCtl,
        runId,
        runStartedAt,
      );
      localCtl.signal.throwIfAborted();
      // A handler that ran to completion and deliberately did nothing is not a
      // success. `markSucceeded` used to be unconditional here, so a skill
      // drain that stopped at its daily token budget wrote "succeeded" into
      // `cron:runs` roughly once a minute (TASK_2026_315 / C2) — the history a
      // user reads to find out why background work stopped was the one place
      // that denied it had. `outcome` is the handler's own verdict; absent
      // still means succeeded.
      if (result.outcome === 'skipped') {
        this.runs.markSkipped(
          runId,
          result.reason ?? result.summary ?? 'handler-skipped',
        );
      } else {
        this.runs.markSucceeded(runId, result.summary);
      }
      // `lastRunAt` records that the HANDLER executed, which is true of both
      // branches above and of the failure branch below — the job fired on
      // schedule and reached a verdict. The runner's own two skips
      // (concurrency cap, abort) deliberately leave it alone: there the
      // handler never ran at all.
      if (!opts.suppressJobTimestamps) {
        this.jobs.update(job.id, { lastRunAt: Date.now() });
      }
      if (result.outcome === 'skipped') {
        this.logger.debug('[cron-scheduler] run skipped by handler', {
          jobId: job.id,
          runId,
          reason: result.reason,
        });
      } else {
        this.logger.debug('[cron-scheduler] run succeeded', {
          jobId: job.id,
          runId,
        });
      }
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if (localCtl.signal.aborted) {
        this.runs.markSkipped(
          runId,
          'aborted',
          undefined,
          opts.signal?.aborted ? 'caller-signal' : 'runner-abort',
        );
        this.logger.info('[cron-scheduler] run aborted', {
          jobId: job.id,
          runId,
        });
      } else {
        if (error instanceof MissingOutputsError) {
          this.runs.markFailed(
            runId,
            error.message,
            undefined,
            error.outputs,
            error.tail,
          );
        } else if (error instanceof RunStoppedEarlyError) {
          // The SDK called the run a success, but a refused tool call stopped
          // it. Keep the model's own summary on the row beside the refusals.
          this.runs.markFailed(
            runId,
            error.message,
            undefined,
            error.missingOutputs,
            error.summary,
          );
        } else {
          this.runs.markFailed(runId, error.message);
        }
        if (!opts.suppressJobTimestamps) {
          this.jobs.update(job.id, { lastRunAt: Date.now() });
        }
        this.logger.logWithContext('error', '[cron-scheduler] run failed', {
          error,
          metadata: {
            jobId: job.id,
            runId,
            handler: extractHandlerName(job.prompt),
          },
        });
      }
    } finally {
      this.inFlight -= 1;
      if (opts.signal) {
        opts.signal.removeEventListener('abort', onCallerAbort);
      }
    }
  }
  private async dispatch(
    job: ScheduledJob,
    scheduledFor: number,
    ctl: AbortController,
    runId: RunId,
    runStartedAt: number,
  ): Promise<JobHandlerResult> {
    if (job.requiredOutputsInvalid)
      throw new Error('required outputs unreadable');
    if (job.prompt.startsWith(HANDLER_PREFIX)) {
      const name = job.prompt.slice(HANDLER_PREFIX.length).trim();
      if (!name) {
        throw new Error(`Empty handler name in prompt for job ${job.id}`);
      }
      const handler = this.handlers.resolve(name);
      if (!handler) {
        throw new Error(`No handler registered under '${name}'`);
      }
      const result = await handler({ job, scheduledFor, signal: ctl.signal });
      if (job.requiredOutputs?.length && result.outcome !== 'skipped') {
        await verifyOutputs(job, result.summary ?? '', runStartedAt);
      }
      return result;
    }
    // Provider and model of ONE snapshot for the job's workspace: the job runs
    // on that workspace's files, so it runs on that workspace's provider too,
    // whichever workspace is active when it fires. A rootless job resolves the
    // app/global provider and model explicitly.
    //
    // Model precedence: `job.providerId`/`job.model` > `cron.defaultModel`
    // setting (non-empty and no `job.model`) > workspace default. If a global
    // `routingRules` `maxTier` cap is bound, `modelCap` clamps the resolved
    // model down only (including `job.model`) and re-resolves the capped alias
    // through the same resolver path so the provider gets a concrete model id.
    const workspaceRoot = job.workspaceRoot ?? undefined;
    const jobModel = job.model?.trim() || undefined;
    const initialRequestedModel = job.providerId
      ? jobModel
      : (jobModel ?? this.readDefaultModel());
    const resolveSnapshot = async (
      requestedModel?: string,
    ): Promise<WorkspaceLlmSnapshot | undefined> => {
      if (job.providerId) {
        return this.workspaceLlm.resolveForProvider?.(
          job.providerId,
          workspaceRoot,
          requestedModel,
        );
      }
      return requestedModel
        ? this.workspaceLlm.resolveForPath(workspaceRoot, { requestedModel })
        : this.workspaceLlm.resolveForPath(workspaceRoot);
    };

    let model: string;
    let auth: WorkspaceLlmSnapshot['auth'];
    try {
      // A job that pins its own provider (#1531 Phase A) resolves THAT
      // provider's credentials instead of the workspace's active one;
      // `providerId` was validated at save time to be a `claude-sdk`-runtime
      // provider (never Codex / a provider-session id, never direct
      // Anthropic — see `assertProviderId` in `cron-job.service.ts`), so
      // `resolveForProvider` is always defined when `job.providerId` is set.
      const resolved = await resolveSnapshot(initialRequestedModel);
      if (!resolved) {
        throw new Error(
          `[cron-scheduler] workspaceLlm.resolveForProvider is unavailable on this host for job ${job.id}`,
        );
      }
      model = resolved.model;
      auth = resolved.auth;
    } catch (error: unknown) {
      // Codex and provider-session chat have no background route: only an
      // interactive session can reach their native runtime (#1530). That is
      // true of every host, so retrying this job gains nothing — the job is
      // skipped, not failed, so the run history reads as a clear warning
      // instead of a recurring crash every time the job fires.
      if (isNativeRuntimeRefusal(error)) {
        this.logger.warn(
          '[cron-scheduler] job workspace provider cannot run in the background; run skipped',
          { jobId: job.id, providerId: error.providerId },
        );
        return {
          outcome: 'skipped',
          reason: `provider '${error.providerId}' needs an interactive session and cannot run scheduled jobs in the background`,
        };
      }
      throw error;
    }

    let modelCapNote = '';
    if (this.modelCap) {
      let capResult: ScheduledModelCapResult | undefined;
      try {
        capResult = await this.modelCap.capModel(model, workspaceRoot);
      } catch (capError: unknown) {
        // degradation-audit: reported - a failing model cap leaves the resolved
        // model uncapped so scheduled runs do not stall on a cap-reader fault.
        this.logger.warn('[cron-scheduler] model cap check failed', {
          jobId: job.id,
          runId,
          model,
          error:
            capError instanceof Error ? capError.message : String(capError),
        });
      }
      if (capResult?.capped) {
        const originalModel = model;
        const cappedAlias = capResult.model;
        try {
          const cappedSnapshot = await resolveSnapshot(cappedAlias);
          if (cappedSnapshot) {
            model = cappedSnapshot.model;
            auth = cappedSnapshot.auth;
          } else {
            // Re-resolution returned no snapshot (e.g. resolveForProvider
            // unavailable): keep the original concrete
            // model rather than sending a bare tier alias to the provider.
            this.logger.warn(
              '[cron-scheduler] could not re-resolve capped model alias; keeping original model',
              {
                jobId: job.id,
                runId,
                originalModel,
                cappedAlias,
              },
            );
          }
        } catch (reResolveError: unknown) {
          // degradation-audit: reported - if re-resolving the capped alias
          // throws, keep the original resolved model rather than sending a bare
          // alias to an unknown provider.
          this.logger.warn(
            '[cron-scheduler] failed to re-resolve capped model alias; keeping original model',
            {
              jobId: job.id,
              runId,
              originalModel,
              cappedAlias,
              error:
                reResolveError instanceof Error
                  ? reResolveError.message
                  : String(reResolveError),
            },
          );
        }
        if (model !== originalModel) {
          this.logger.info(
            '[cron-scheduler] cron model capped by routing rules',
            {
              jobId: job.id,
              runId,
              originalModel,
              cappedAlias,
              resolvedModel: model,
            },
          );
          modelCapNote = formatModelCapNote(originalModel, model, cappedAlias);
        }
      }
    }
    const cwd = job.workspaceRoot ?? process.cwd();
    const handle = await this.internalQuery.execute({
      cwd,
      model,
      ...(auth ? { auth } : {}),
      // `null`/unset keeps the one-shot runner's own default (25). Capped
      // again here (not just at `CronJobService` save time): `JobStore`
      // also serves `upsert`, the system-job path that bypasses that
      // validation.
      ...(job.maxTurns
        ? { maxTurns: Math.min(job.maxTurns, CRON_JOB_MAX_TURNS_CEILING) }
        : {}),
      prompt: job.prompt,
      // A cron job used to run with MCP hard-disabled, so it could not call a
      // single Ptah tool on a host where the server was listening the whole
      // time (defect 13). Derived now, from the live port.
      ...resolveMcpSessionWiring(this.mcpServerStatus),
      // A scheduled job is the user's own automation, so it sees the user's
      // connectors through the gateway. It is the only one-shot caller that
      // opts in (#1466).
      includeConnectors: true,
      abortController: ctl,
    });

    let sawResult = false;
    let summary: string | undefined;
    let sessionRecorded = false;
    const unavailable: UnavailableMcpServer[] = [];
    // What the run actually did, kept bounded and persisted even when it ends
    // early: the SDK transcript of a one-shot is not stored anywhere.
    const trace = new ToolTrace(redactRunOutput);
    const refusals = new Map<string, ToolRefusal>();
    const reportedRefusals = new Set<string>();
    const reportRefusal = (key: string, refusal: ToolRefusal): void => {
      if (reportedRefusals.has(key)) return;
      reportedRefusals.add(key);
      this.logToolRefusal(job, runId, refusal);
    };
    const recordRefusal = (next: ToolRefusal): void => {
      const { key, refusal, isNew } = mergeRefusal(refusals, next);
      if (isNew) reportRefusal(key, refusal);
      const reason = refusal.message ?? refusal.decisionReason;
      trace.recordRefusal(
        refusal.toolUseId,
        refusal.toolName,
        reason,
        refusal.input,
      );
    };
    try {
      for await (const msg of handle.stream) {
        if (ctl.signal.aborted) break;
        trace.record(msg);
        const denied = readPermissionDenied(msg);
        if (denied) recordRefusal(denied);
        if (!sessionRecorded) {
          const sessionId = readSessionId(msg);
          if (sessionId) {
            sessionRecorded = true;
            this.recordSessionId(job, runId, sessionId);
          }
        }
        unavailable.push(...readUnavailableInitServers(msg));
        if (
          msg &&
          typeof msg === 'object' &&
          (msg as { type?: unknown }).type === 'result'
        ) {
          sawResult = true;
          const r = msg as {
            subtype?: unknown;
            result?: unknown;
            errors?: unknown;
            is_error?: unknown;
            num_turns?: unknown;
            stop_reason?: unknown;
            permission_denials?: unknown;
          };
          // The result list is authoritative, even when the advisory message
          // was lost. It arrives with the tool input, the message with the
          // rejection text; both land on one refusal record.
          for (const denial of readResultDenials(r)) recordRefusal(denial);
          const subtype = terminalText(r.subtype);
          const turns =
            typeof r.num_turns === 'number' &&
            Number.isSafeInteger(r.num_turns) &&
            r.num_turns >= 0
              ? r.num_turns
              : null;
          try {
            this.runs.setTerminalFacts(
              runId,
              subtype,
              turns,
              terminalText(r.stop_reason),
            );
          } catch (error) {
            // degradation-audit: reported - metadata failures are logged without changing the verdict.
            this.logger.warn(
              '[cron-scheduler] could not record terminal facts',
              { runId, error: terminalText(String(error)) },
            );
          }
          if (typeof r.subtype === 'string' && r.subtype.startsWith('error')) {
            const detail = Array.isArray(r.errors)
              ? r.errors
                  .filter((entry: unknown) => typeof entry === 'string')
                  .join('\n')
              : '';
            const message = terminalText(detail || r.result);
            throw new Error(
              'SDK reported ' + subtype + (message ? ': ' + message : ''),
            );
          }
          if (r.is_error === true) {
            throw new Error(
              'SDK reported error result: ' + (terminalText(r.result) ?? ''),
            );
          }
          if (r.subtype !== 'success') {
            throw new Error(
              'SDK reported unknown terminal subtype ' +
                (subtype ?? '<missing>'),
            );
          }
          if (typeof r.result === 'string') summary = r.result;
        }
      }
    } catch (err) {
      // degradation-audit: reported - rethrown, not swallowed: the run still
      // fails with the same error, now naming the MCP servers it could not use.
      throw this.withFailureMcpWarning(err, job, runId, cwd, unavailable);
    } finally {
      this.persistToolTrace(job, runId, trace);
      handle.close();
    }
    this.addGatewayUnavailable(job, runId, cwd, unavailable);
    ctl.signal.throwIfAborted();
    if (!sawResult)
      throw new Error(
        withMcpWarning('stream ended without a terminal result', unavailable),
      );
    let missingOutputs: string[] | undefined;
    if (job.requiredOutputs?.length) {
      try {
        await verifyOutputs(job, summary ?? '', runStartedAt);
      } catch (err) {
        if (refusals.size > 0 && err instanceof MissingOutputsError) {
          missingOutputs = err.outputs;
        } else {
          throw err;
        }
      }
    }
    if (refusals.size > 0) {
      throw new RunStoppedEarlyError(
        [...refusals.values()],
        summary !== undefined ? storedSummary(summary) : undefined,
        missingOutputs,
      );
    }
    return {
      // The full summary (redacted and safety-capped), not a 500-character
      // slice (issue #1687): the run history is where a stopped run is
      // investigated, and a summary cut mid-sentence is what made it
      // unreadable. The MCP warning and the model cap note keep their own caps.
      summary:
        storedSummary(summary ?? 'ok') +
        mcpWarningLine(unavailable) +
        modelCapNote,
    };
  }

  private readDefaultModel(): string | undefined {
    if (!this.workspaceSettings) return undefined;
    try {
      const raw = this.workspaceSettings.getConfiguration<unknown>(
        'ptah',
        'cron.defaultModel',
      );
      if (typeof raw !== 'string') return undefined;
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    } catch (error: unknown) {
      // degradation-audit: reported - unreadable settings fall back to the
      // workspace default model.
      this.logger.warn(
        '[cron-scheduler] could not read cron.defaultModel setting',
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return undefined;
    }
  }

  /**
   * `err` with the MCP warning appended to its message, the original as its
   * `cause`. With nothing to warn about, `err` itself, unchanged.
   */
  private withFailureMcpWarning(
    err: unknown,
    job: ScheduledJob,
    runId: RunId,
    cwd: string,
    unavailable: UnavailableMcpServer[],
  ): unknown {
    this.addGatewayUnavailable(job, runId, cwd, unavailable);
    const warning = mcpWarningLine(unavailable);
    if (!warning) return err;
    const message = err instanceof Error ? err.message : String(err);
    return new Error(message + warning, { cause: err });
  }

  /** Adds the gateway's unavailable servers not already named by the CLI. */
  private addGatewayUnavailable(
    job: ScheduledJob,
    runId: RunId,
    cwd: string,
    unavailable: UnavailableMcpServer[],
  ): void {
    for (const server of this.readGatewayUnavailable(job, runId, cwd)) {
      if (!unavailable.some((u) => u.name === server.name)) {
        unavailable.push(server);
      }
    }
  }

  /**
   * Gateway servers the run's scope could see but that were not connected,
   * including a cold-start `pending` server with its timeout detail. Reads
   * the gateway's cache only; it never connects.
   */
  private readGatewayUnavailable(
    job: ScheduledJob,
    runId: RunId,
    workspaceRoot: string,
  ): UnavailableMcpServer[] {
    if (!this.mcpGateway) return [];
    try {
      return this.mcpGateway
        .status(internalQueryGatewayScope(workspaceRoot, true))
        .filter((s) => s.status !== 'connected')
        .map((s) => ({
          name: s.display,
          status: s.status,
          ...(s.detail ? { detail: redactMcpErrorText(s.detail) } : {}),
        }));
    } catch (err) {
      // degradation-audit: reported - the gateway status only feeds the
      // run-summary warning; a failed read is logged at warn and the run keeps
      // its own verdict and summary.
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.logWithContext(
        'warn',
        '[cron-scheduler] could not read MCP gateway status',
        { error, metadata: { jobId: job.id, runId } },
      );
      return [];
    }
  }

  /**
   * Links the run row to its SDK session. The link is run-history metadata:
   * a failed write must not fail a run whose agent is already working, so the
   * error is logged and the run continues with `session_id` NULL.
   */
  private recordSessionId(
    job: ScheduledJob,
    runId: RunId,
    sessionId: string,
  ): void {
    try {
      this.runs.setSessionId(runId, sessionId);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.logWithContext(
        'warn',
        '[cron-scheduler] could not record the run session id',
        { error, metadata: { jobId: job.id, runId } },
      );
    }
  }

  /**
   * One refused tool call, with the tool use and the rejection text (issue
   * #1687). A scheduled run is unattended and runs under `bypassPermissions`:
   * a refusal there is never a user's live decision, so it is always worth a
   * warning line. Input and text are redacted and capped like every other run
   * output.
   */
  private logToolRefusal(
    job: ScheduledJob,
    runId: RunId,
    refusal: ToolRefusal,
  ): void {
    this.logger.warn(
      '[cron-scheduler] tool call refused under bypassPermissions',
      {
        jobId: job.id,
        runId,
        tool: refusal.toolName,
        ...(refusal.toolUseId ? { toolUseId: refusal.toolUseId } : {}),
        ...(refusal.decisionReasonType
          ? { decisionReasonType: refusal.decisionReasonType }
          : {}),
        ...(refusal.decisionReason
          ? { decisionReason: refusalReasonText(refusal.decisionReason) }
          : {}),
        ...(refusal.message
          ? { message: refusalReasonText(refusal.message) }
          : {}),
        ...(refusal.input ? { input: refusal.input } : {}),
      },
    );
  }

  /**
   * Writes the run's bounded tool trace. Like the session id it is run-history
   * metadata: a failed write is logged and never changes the run's verdict.
   */
  private persistToolTrace(
    job: ScheduledJob,
    runId: RunId,
    trace: ToolTrace,
  ): void {
    const serialized = trace.serialize();
    if (!serialized) return;
    try {
      this.runs.setToolTrace(runId, serialized);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.logger.logWithContext(
        'warn',
        '[cron-scheduler] could not record the run tool trace',
        { error, metadata: { jobId: job.id, runId } },
      );
    }
  }
}
