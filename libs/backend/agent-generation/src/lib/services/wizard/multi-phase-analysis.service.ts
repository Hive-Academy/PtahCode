/**
 * MultiPhaseAnalysisService - Multi-phase workspace analysis orchestrator
 *
 * Executes 4 sequential LLM phases (project profile, architecture
 * assessment, quality audit, elevation plan).
 *
 * Architecture:
 * - Delegates SDK query execution to InternalQueryService (agent-sdk)
 * - Uses SdkStreamProcessor for UI-only stream events (throttled to 100 ms)
 * - Captures phase text from COMPLETE SDK assistant/result messages, never
 *   from the throttled UI emitter
 * - Checkpoints a version-4 manifest through AnalysisRunCheckpoint on every
 *   lifecycle transition, so a run survives a host restart and can resume
 * - Broadcasts progress via WebviewManager for real-time frontend updates
 * - Each phase is independent: a failed phase is recorded as `failed` with a
 *   non-empty error and the pipeline continues
 *
 * @module @ptah-extension/agent-generation
 */

import { injectable, inject } from 'tsyringe';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import { AnalysisClaudeMdLinker } from '../analysis-claude-md-linker';
import {
  FileType,
  PLATFORM_TOKENS,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import {
  Logger,
  TOKENS,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import { Result, MESSAGE_TYPES, WizardPhaseId } from '@ptah-extension/shared';
import type {
  AnalysisPhase,
  AnalysisStreamPayload,
  ModelPair,
  ScanProgressPayload,
  SetupPairState,
  FlatStreamEventUnion,
  MessageStartEvent,
  TextDeltaEvent,
  ThinkingDeltaEvent,
  ToolStartEvent,
  ToolDeltaEvent,
  ToolResultEvent,
  MessageCompleteEvent,
} from '@ptah-extension/shared';
import {
  BackgroundRunError,
  SDK_TOKENS,
  SdkStreamProcessor,
  isSystemInit,
} from '@ptah-extension/agent-sdk';
import type {
  BackgroundRunResult,
  IBackgroundModelRunner,
  InternalQueryService,
  IWorkspaceLlmResolver,
  OneShotAuthOverride,
  ResolvedSetupSnapshot,
  SetupLaunch,
  SDKMessage,
  StreamEventEmitter,
  StreamEvent,
} from '@ptah-extension/agent-sdk';
import type { AnalysisStorageService } from '../analysis-storage.service';
import {
  hashFileOrNull,
  normalizeEolBytes,
  sha256Hex,
} from '../analysis-fingerprint';
import { AGENT_GENERATION_TOKENS } from '../../di/tokens';
import type {
  MultiPhaseManifest,
  MultiPhaseAnalysisOptions,
  MultiPhaseId,
} from '../../types/multi-phase.types';
import { PHASE_CONFIGS } from '../../types/multi-phase.types';
import {
  AnalysisRunCheckpoint,
  type PhaseStatusSnapshot,
} from './analysis-run-checkpoint';
import {
  buildPhase1Prompts,
  buildPhase2Prompts,
  buildPhase3Prompts,
  buildPhase4Prompts,
  PHASE_1_REQUIRED_SECTIONS,
  PHASE_2_REQUIRED_SECTIONS,
  PHASE_3_REQUIRED_SECTIONS,
  PHASE_4_REQUIRED_SECTIONS,
  type PhasePrompts,
  type PhasePromptOutput,
} from './multi-phase-prompts';
import {
  discoverPluginSkills,
  formatSkillsForPrompt,
} from '@ptah-extension/agent-sdk';

const SERVICE_TAG = '[MultiPhaseAnalysis]';
/** Per-phase ceiling, covering the queue wait AND the stream. */
export const PER_PHASE_TIMEOUT_MS = 900_000; // 15 minutes per phase
export const DEFAULT_MAX_AGENT_TURNS = 50;
export const PHASE_MAX_AGENT_TURNS: Record<MultiPhaseId, number> = {
  'project-profile': 50,
  'architecture-assessment': 50,
  'quality-audit': 120,
  'elevation-plan': 50,
};
export const SUBSTANTIAL_PHASE_FILE_MIN_BYTES = 500;
const LLM_PHASE_COUNT = 4; // Phases 1-4 are LLM-based

/**
 * Prompt builder functions indexed by phase position (0-3).
 */
const PROMPT_BUILDERS = [
  buildPhase1Prompts,
  buildPhase2Prompts,
  buildPhase3Prompts,
  (slugDir: string, output: PhasePromptOutput, pluginSkillsContext?: string) =>
    buildPhase4Prompts(slugDir, pluginSkillsContext, output),
] as const;

const REQUIRED_SECTIONS = [
  PHASE_1_REQUIRED_SECTIONS,
  PHASE_2_REQUIRED_SECTIONS,
  PHASE_3_REQUIRED_SECTIONS,
  PHASE_4_REQUIRED_SECTIONS,
] as const;

const MAX_NATIVE_PHASE_BYTES = 1024 * 1024;

export type MultiPhaseAnalysisLaunchOptions = MultiPhaseAnalysisOptions & {
  readonly setupLaunch?: SetupLaunch;
};

type PhaseLaunch =
  | Extract<SetupLaunch, { kind: 'native' }>
  | { readonly kind: 'sdk'; readonly snapshot: ResolvedSetupSnapshot };

type PhaseCompletion =
  | { kind: 'sdk-session'; sessionId: string | null }
  | { kind: 'background-job'; jobId: string };

class SetupPhaseOutputConflictError extends Error {
  override readonly cause = 'output-conflict';
  constructor() {
    super('The Setup phase destination changed or is unsafe to write.');
    this.name = 'SetupPhaseOutputConflictError';
  }
}

/** A native job whose exit was not confirmed may still be running, so no checkpoint write is safe. */
class SetupSettlementUnconfirmedError extends Error {
  constructor(failure: string) {
    super(failure);
    this.name = 'SetupSettlementUnconfirmedError';
  }
}

const FENCE_MARKER = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function unwrapOuterMarkdownFence(text: string): string {
  const lines = text.trim().split(/(?<=\n)|(?<=\r)(?!\n)/);
  const opening = FENCE_MARKER.exec(lines[0].trimEnd());
  if (!opening || !/^(?:markdown|md)?$/i.test(opening[2].trim())) return text;

  let innerMarker: string | undefined;
  for (let index = 1; index < lines.length; index++) {
    const fence = FENCE_MARKER.exec(lines[index].trimEnd());
    if (!fence) continue;
    const [, marker, info] = fence;
    const bare = !info.trim();
    if (innerMarker) {
      if (bare && marker.startsWith(innerMarker)) innerMarker = undefined;
    } else if (bare && marker.startsWith(opening[1])) {
      return index === lines.length - 1 ? lines.slice(1, index).join('') : text;
    } else {
      // An info string also lets a same-length fence open an inner block.
      innerMarker = marker;
    }
  }
  return text;
}

export function canonicalizePhaseHeading(heading: string): string {
  return (
    heading
      .normalize('NFKC')
      .trim()
      .replace(/[ \t]*[:.]$/, '')
      .replace(/^(`+)([^`]+)\1$/, '$2')
      .replace(/^(\*\*|__|\*|_)(?![*_])(.+?)(?<![*_])\1$/, '$2')
      .replace(/^(`+)([^`]+)\1$/, '$2')
      .trim()
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&')
      .replace(/[\u2013\u2014\u2212]/g, '-')
      .replace(/^\d+(?:[.)]|[ \t]+-)\s+(?=\p{L})/u, '')
      .replace(/\s*([<+])\s*/g, '$1')
      .replace(/(\d)\s*-\s*(?=\d)/g, '$1-')
      // A trailing qualifier such as "(1-4 hours each)" is often reworded or left out.
      .replace(/\s*\([^()]*\)[ \t]*[:.]?$/, '')
      .replace(/\s+/g, ' ')
      .replace(/[:.]$/, '')
      .trim()
      .toLowerCase()
  );
}

type PhaseTextValidationFailure = {
  ok: false;
  check: 'empty' | 'done-only' | 'too-large' | 'missing-sections';
  missing?: number[];
};

function validatePhaseText(
  text: string,
  requiredSections: readonly string[],
): { ok: true } | PhaseTextValidationFailure {
  if (Buffer.byteLength(text, 'utf8') > MAX_NATIVE_PHASE_BYTES)
    return { ok: false, check: 'too-large' };
  const document = unwrapOuterMarkdownFence(text);
  const trimmed = document.trim();
  if (!trimmed) return { ok: false, check: 'empty' };
  if (/^done[.]?$/i.test(trimmed)) return { ok: false, check: 'done-only' };

  const headings = new Set<string>();
  let fence: string | undefined;
  for (const line of document.split(/\r\n|\n|\r/)) {
    const marker = FENCE_MARKER.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim())
        fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(line);
    if (heading)
      headings.add(
        canonicalizePhaseHeading(heading[1].replace(/[ \t]+#+[ \t]*$/, '')),
      );
  }
  const missing = requiredSections.flatMap((section, index) =>
    headings.has(canonicalizePhaseHeading(section)) ? [] : [index + 1],
  );
  return missing.length
    ? { ok: false, check: 'missing-sections', missing }
    : { ok: true };
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

const QUOTA_ASSISTANT_ERRORS = new Set([
  'rate_limit',
  'account_on_hold',
  'billing_error',
]);
const AUTH_ASSISTANT_ERRORS = new Set([
  'authentication_failed',
  'oauth_org_not_allowed',
  'verification_required',
  'cloud_credential_error',
]);
const TRANSPORT_ASSISTANT_ERRORS = new Set(['overloaded', 'server_error']);

/**
 * Classify an assistant message's SDK `error` code. Every named code is a
 * failure; the sets only decide which failure class it belongs to.
 */
function classifyAssistantError(error: unknown): PhaseProviderFailure | null {
  if (typeof error !== 'string' || error.length === 0) return null;
  if (QUOTA_ASSISTANT_ERRORS.has(error)) return 'quota';
  if (AUTH_ASSISTANT_ERRORS.has(error)) return 'auth';
  if (TRANSPORT_ASSISTANT_ERRORS.has(error)) return 'transport';
  return 'provider';
}

/** Classify an HTTP status carried by a result or retry envelope. */
function classifyHttpStatus(status: unknown): PhaseProviderFailure | null {
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 400) {
    return null;
  }
  if (status === 402 || status === 429) return 'quota';
  if (status === 401 || status === 403) return 'auth';
  if (status === 408 || status >= 500) return 'transport';
  return 'provider';
}

/** The failure class a terminal result subtype implies on its own. */
function classifyResultSubtype(subtype: string): PhaseProviderFailure | null {
  switch (subtype) {
    case 'success':
      return null;
    case 'error_max_turns':
      // The turn ceiling has its own partial-document handling.
      return null;
    case 'error_max_budget_usd':
      return 'quota';
    default:
      return 'provider';
  }
}

function describePhaseTextValidation(
  failure: PhaseTextValidationFailure,
): string {
  return `check=${failure.check}${failure.missing ? ` missing=${failure.missing.join(',')}` : ''}`;
}

/**
 * Limit-shaped wording a provider puts in an assistant/result text when it
 * refuses to serve. This is a FALLBACK for envelopes that carry no structured
 * metadata; it is never the only evidence (the SDK's own error fields are read
 * first), and it is only consulted when no phase file was written this run.
 */
const PROVIDER_LIMIT_TEXT = new RegExp(
  [
    String.raw`\b(?:hit|reached|exceeded|at)\b[^\n]{0,60}\b(?:weekly|daily|monthly|five[- ]hour|5[- ]hour|usage|rate|spend|plan)\b[^\n]{0,30}\blimit\b`,
    String.raw`\busage limit\b`,
    String.raw`\bout of (?:usage )?credits\b`,
    String.raw`\bcredit balance\b`,
    String.raw`\bquota (?:exceeded|exhausted|reached)\b`,
    String.raw`\btoo many requests\b`,
    String.raw`\brate limit(?:ed| reached| exceeded)?\b`,
    String.raw`\bbilling (?:error|issue)\b`,
  ].join('|'),
  'i',
);

function looksLikeProviderLimitText(text: string): boolean {
  return PROVIDER_LIMIT_TEXT.test(text);
}

function formatNativePhaseFailure(
  error: unknown,
  providerId: string,
  jobId?: string,
  validationFailure?: PhaseTextValidationFailure,
): string {
  const failure = error instanceof BackgroundRunError ? error : undefined;
  const cause =
    error instanceof SetupPhaseOutputConflictError
      ? error.cause
      : (failure?.cause ?? 'unreachable');
  const id = failure?.jobId ?? jobId;
  const validation =
    failure?.cause === 'bad-output' ? validationFailure : undefined;
  return [
    'setup_phase_failed',
    'reason=' + cause,
    'provider=' + providerId,
    ...(id ? ['jobId=' + id] : []),
    ...(failure?.stage ? ['stage=' + failure.stage] : []),
    ...(failure?.code ? ['code=' + failure.code] : []),
    ...(failure?.retryAfterMs !== undefined
      ? ['retryAfterMs=' + failure.retryAfterMs]
      : []),
    ...(validation ? ['check=' + validation.check] : []),
    ...(validation?.missing ? ['missing=' + validation.missing.join(',')] : []),
  ].join(' ');
}

/**
 * Why a provider stream cannot be a successful analysis. `quota` covers the
 * provider's usage/rate limits (weekly limit, out of credits, HTTP 429);
 * `auth`, `transport` and `provider` are the other terminal classes.
 */
export type PhaseProviderFailure = 'quota' | 'auth' | 'transport' | 'provider';

/**
 * What one phase execution produced, independent of any file on disk.
 */
export interface PhaseExecutionOutcome {
  /** A `result` message with subtype `success` arrived. */
  resultReceived: boolean;
  /** The per-phase timeout fired before a result arrived. */
  timedOut: boolean;
  /** Complete assistant text captured from SDK messages, or null. */
  assistantText: string | null;
  /** Last assistant or result text, used only for refusal detection. */
  lastMessageText?: string | null;
  sessionId: string | null;
  /** Non-empty when the phase cannot be `completed`. */
  error?: string;
  /**
   * Structured provider failure evidence from the SDK stream. A phase with
   * one is never `completed`, no matter how much text or which file exists.
   */
  providerFailure?: PhaseProviderFailure;
}

/** Mutable capture filled by the text-capturing stream wrapper. */
interface PhaseTextCapture {
  assistantTexts: string[];
  resultText: string | null;
  /** A `result` message arrived, successful or not. */
  resultSeen: boolean;
  resultReceived: boolean;
  resultError?: string;
  providerFailure?: PhaseProviderFailure;
  sessionId: string | null;
  /** The LAST assistant message's `error`; a later normal message clears it. */
  assistantError?: string;
  /** A `rate_limit_event` reported `status: 'rejected'` (exhaustion). */
  rateLimitRejected: boolean;
  /** The latest `system/api_retry` cause, used only when a result already failed. */
  retryFailure?: PhaseProviderFailure;
}

class PhaseSessionIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhaseSessionIdentityError';
  }
}

class PhaseSessionMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PhaseSessionMissingError';
  }
}

/** Snapshot of an actively executing in-process multi-phase analysis run. */
export interface ActiveMultiPhaseAnalysisInfo {
  readonly workspacePath: string;
  readonly runId: string | null;
  readonly slug: string | null;
  readonly startedAt: string;
}

interface ActiveRunRecord {
  readonly workspacePath: string;
  readonly normalizedWorkspacePath: string;
  readonly startedAt: string;
  readonly abortController: AbortController;
  promise: Promise<Result<MultiPhaseManifest, Error>> | null;
  runId: string | null;
  slug: string | null;
}

function normalizeWorkspacePath(workspacePath: string): string {
  const resolved = resolve(workspacePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * MultiPhaseAnalysisService
 *
 * Orchestrates a 4-phase workspace analysis pipeline:
 * - Phases 1-4: LLM-powered analysis via InternalQueryService
 *
 * Follows the established AgenticAnalysisService pattern for DI, streaming,
 * abort handling, and progress broadcasting.
 */
@injectable()
export class MultiPhaseAnalysisService {
  private activeRun: ActiveRunRecord | null = null;
  private readonly settlingByWorkspace = new Map<string, Promise<unknown>>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(SDK_TOKENS.SDK_INTERNAL_QUERY_SERVICE)
    private readonly internalQueryService: InternalQueryService,
    @inject(AGENT_GENERATION_TOKENS.ANALYSIS_STORAGE_SERVICE)
    private readonly storageService: AnalysisStorageService,
    @inject(SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER)
    private readonly workspaceLlm: IWorkspaceLlmResolver,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(AGENT_GENERATION_TOKENS.ANALYSIS_CLAUDE_MD_LINKER)
    private readonly claudeMdLinker: AnalysisClaudeMdLinker,
    @inject(SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER)
    private readonly backgroundRunner: IBackgroundModelRunner,
  ) {}

  /**
   * Return metadata for the currently active in-process analysis run,
   * optionally filtered to a specific workspace path.
   */
  getActiveRun(workspacePath?: string): ActiveMultiPhaseAnalysisInfo | null {
    const run = this.activeRun;
    if (!run || run.abortController.signal.aborted) {
      return null;
    }
    if (
      workspacePath !== undefined &&
      normalizeWorkspacePath(workspacePath) !== run.normalizedWorkspacePath
    ) {
      return null;
    }
    return {
      workspacePath: run.workspacePath,
      runId: run.runId,
      slug: run.slug,
      startedAt: run.startedAt,
    };
  }

  /**
   * Whether a non-aborted analysis run is currently active in-process for
   * the given workspace path.
   */
  isRunningForWorkspace(workspacePath: string): boolean {
    return this.getActiveRun(workspacePath) !== null;
  }

  /**
   * Execute the full multi-phase analysis pipeline.
   *
   * With `options.resume === true` a valid version-4 manifest is continued:
   * completed phases are skipped only after their inputs and output bytes
   * verify. A legacy v3 directory is archived before a fresh v4 run starts.
   *
   * When a non-aborted run is already active for the same workspace, callers
   * join and receive the active run's promise rather than aborting and wiping
   * its in-progress slug directory.
   *
   * @param workspacePath - Workspace root path to analyze
   * @param options - Pipeline configuration
   * @returns Result containing the manifest (lifecycle `completed`, `failed`
   *   or `paused`) on success, or an Error when persistence or setup failed
   */
  async analyzeWorkspace(
    workspacePath: string,
    options?: MultiPhaseAnalysisLaunchOptions,
  ): Promise<Result<MultiPhaseManifest, Error>> {
    const mcpServerRunning = options?.mcpServerRunning ?? false;
    const mcpPort = options?.mcpPort;
    const pluginPaths = options?.pluginPaths;
    const resume = options?.resume === true;

    if (!mcpServerRunning && options?.setupLaunch?.kind !== 'native') {
      return Result.err(
        new Error(
          `Multi-phase analysis requires the MCP server. mcpRunning=${mcpServerRunning}`,
        ),
      );
    }

    const normalizedWorkspacePath = normalizeWorkspacePath(workspacePath);
    const joinableBeforeSetup = this.findJoinableRun(normalizedWorkspacePath);
    if (joinableBeforeSetup) {
      this.logger.info(
        `${SERVICE_TAG} Joining active multi-phase analysis for workspace`,
        {
          workspace: workspacePath,
          runId: joinableBeforeSetup.runId,
          slug: joinableBeforeSetup.slug,
        },
      );
      return joinableBeforeSetup.promise;
    }

    // The handler supplies the launch-scoped Setup selection. Legacy SDK
    // callers can still pass a snapshot or use the strict SDK resolver.
    let launch: PhaseLaunch;
    if (options?.setupLaunch) {
      launch = options.setupLaunch;
    } else if (options?.setupSnapshot) {
      launch = { kind: 'sdk', snapshot: options.setupSnapshot };
    } else {
      const resolution = await this.workspaceLlm.resolveSetup(workspacePath);
      if (resolution.kind === 'invalid' || resolution.kind === 'unavailable') {
        const message = formatSetupResolutionError(resolution);
        this.logger.warn(
          `${SERVICE_TAG} Multi-phase analysis blocked by Setup resolution`,
          {
            workspace: workspacePath,
            source: resolution.source,
            kind: resolution.kind,
            cause: resolution.cause,
            provider: resolution.provider,
            model: resolution.model,
          },
        );
        return Result.err(new Error(message));
      }
      launch = { kind: 'sdk', snapshot: resolution.snapshot };
    }

    // Re-check after awaiting Setup resolution in case a concurrent call for
    // the same workspace started a run while this caller was resolving Setup.
    const joinableAfterSetup = this.findJoinableRun(normalizedWorkspacePath);
    if (joinableAfterSetup) {
      this.logger.info(
        `${SERVICE_TAG} Joining active multi-phase analysis for workspace`,
        {
          workspace: workspacePath,
          runId: joinableAfterSetup.runId,
          slug: joinableAfterSetup.slug,
        },
      );
      return joinableAfterSetup.promise;
    }

    const selected = launch.kind === 'native' ? launch.target : launch.snapshot;
    const analysisPair: ModelPair = {
      provider: selected.providerId,
      model: selected.model,
    };

    this.logger.info(`${SERVICE_TAG} Starting multi-phase analysis`, {
      workspace: workspacePath,
      provider: analysisPair.provider,
      model: analysisPair.model,
      mcpServerRunning,
      resume,
    });
    if (this.activeRun) {
      const previous = this.activeRun;
      this.activeRun = null;
      this.trackAbortedRunSettlement(previous);
      if (!previous.abortController.signal.aborted) {
        previous.abortController.abort('new_analysis_started');
      }
    }
    const masterAbortController = new AbortController();
    const resolvedWorkspacePath = resolve(workspacePath);
    const folderName = workspacePath.split(/[\\/]/).pop() || 'project';
    const initialSlug =
      typeof this.storageService.getRunDir === 'function'
        ? this.storageService.getRunDir(workspacePath, folderName).slug
        : null;
    const runRecord: ActiveRunRecord = {
      workspacePath: resolvedWorkspacePath,
      normalizedWorkspacePath,
      startedAt: new Date().toISOString(),
      abortController: masterAbortController,
      promise: null,
      runId: null,
      slug: initialSlug,
    };
    this.activeRun = runRecord;

    const runPromise = this.executeAnalysisRun(
      workspacePath,
      analysisPair,
      launch,
      mcpServerRunning,
      mcpPort,
      pluginPaths,
      resume,
      runRecord,
    );
    runRecord.promise = runPromise;
    return runPromise;
  }

  private trackAbortedRunSettlement(aborted: ActiveRunRecord): void {
    const { normalizedWorkspacePath, promise } = aborted;
    if (!promise) return;
    const settled = promise.then(
      () => undefined,
      () => undefined,
    );
    this.settlingByWorkspace.set(normalizedWorkspacePath, settled);
    void settled.finally(() => {
      if (this.settlingByWorkspace.get(normalizedWorkspacePath) === settled) {
        this.settlingByWorkspace.delete(normalizedWorkspacePath);
      }
    });
  }

  private findJoinableRun(normalizedWorkspacePath: string):
    | (ActiveRunRecord & {
        promise: Promise<Result<MultiPhaseManifest, Error>>;
      })
    | null {
    const run = this.activeRun;
    if (
      run &&
      !run.abortController.signal.aborted &&
      run.normalizedWorkspacePath === normalizedWorkspacePath &&
      run.promise !== null
    ) {
      return run as ActiveRunRecord & {
        promise: Promise<Result<MultiPhaseManifest, Error>>;
      };
    }
    return null;
  }

  private async executeAnalysisRun(
    workspacePath: string,
    analysisPair: ModelPair,
    launch: PhaseLaunch,
    mcpServerRunning: boolean,
    mcpPort: number | undefined,
    pluginPaths: string[] | undefined,
    resume: boolean,
    runRecord: ActiveRunRecord,
  ): Promise<Result<MultiPhaseManifest, Error>> {
    const masterAbortController = runRecord.abortController;
    let checkpoint: AnalysisRunCheckpoint | null = null;
    let nativeRoot = workspacePath;
    try {
      const priorSettling = this.settlingByWorkspace.get(
        runRecord.normalizedWorkspacePath,
      );
      if (priorSettling) {
        await priorSettling;
      }
      if (masterAbortController.signal.aborted) {
        return Result.err(new Error('Analysis cancelled before start'));
      }
      const folderName = workspacePath.split(/[\\/]/).pop() || 'project';
      if (launch.kind === 'native') {
        nativeRoot = await this.fs.realpath(workspacePath);
        for (const variant of ['primary', 'legacy-fallback'] as const) {
          const { slugDir } = this.storageService.getRunDir(
            workspacePath,
            folderName,
            variant,
          );
          await this.validateNativeCheckpointPath(
            workspacePath,
            nativeRoot,
            slugDir,
          );
        }
      }
      // A native job runs in automatic mode and can replace the checkpoint folder with a
      // link before the next manifest write, so every native write re-checks the path.
      const checkedRoot = nativeRoot;
      checkpoint = await AnalysisRunCheckpoint.open(
        this.storageService,
        this.fs,
        this.logger,
        workspacePath,
        folderName,
        analysisPair,
        resume,
        launch.kind === 'native'
          ? (directory) =>
              this.validateNativeCheckpointPath(
                workspacePath,
                checkedRoot,
                directory,
              )
          : undefined,
      );
      const { slugDir, manifest } = checkpoint;
      runRecord.runId = manifest.runId;
      runRecord.slug = manifest.slug;

      this.logger.info(`${SERVICE_TAG} Analysis run opened`, {
        runId: manifest.runId,
        slug: manifest.slug,
        slugDir,
        resumed: checkpoint.resumed,
      });

      let paused = false;
      let quotaBlocked = false;
      for (let i = 0; i < LLM_PHASE_COUNT; i++) {
        const phaseConfig = PHASE_CONFIGS[i];
        const phaseId = phaseConfig.id as MultiPhaseId;
        let pluginSkillsContext: string | undefined;
        if (pluginPaths?.length) {
          const skills = discoverPluginSkills(pluginPaths);
          if (skills.length)
            pluginSkillsContext = formatSkillsForPrompt(skills);
        }
        const prompts = PROMPT_BUILDERS[i](
          relative(workspacePath, slugDir).replace(/\\/g, '/'),
          launch.kind === 'native' ? 'answer' : 'write-file',
          pluginSkillsContext,
        );
        const promptSha256 = sha256Hex(
          JSON.stringify([prompts.systemPrompt, prompts.userPrompt]),
        );
        let priorPhaseSha256: string | null = null;
        if (i > 0) {
          const priorFile = PHASE_CONFIGS[i - 1].file;
          if (await this.storageService.phaseFileExists(slugDir, priorFile)) {
            priorPhaseSha256 = await hashFileOrNull(
              this.fs,
              join(slugDir, priorFile),
              manifest.workspaceFingerprint.algorithm === 'sha256-v2',
            );
          }
        }
        const input = checkpoint.input(promptSha256, priorPhaseSha256);

        if (await checkpoint.isCompleted(phaseId, input)) {
          this.logger.info(
            `${SERVICE_TAG} Phase ${phaseId} already completed, skipping`,
          );
          continue;
        }
        if (masterAbortController.signal.aborted) {
          await checkpoint.pause(null);
          paused = true;
          break;
        }

        await this.storageService.removeLinkedPhaseFile(
          slugDir,
          phaseConfig.file,
        );
        await checkpoint.markRunning(phaseId, input);
        this.broadcastPhaseProgress(
          phaseId as AnalysisPhase,
          i,
          LLM_PHASE_COUNT,
          checkpoint.statuses(),
          phaseConfig.label,
        );

        if (launch.kind === 'native') {
          const phaseFinished = await this.runNativePhase(
            checkpoint,
            i,
            phaseId,
            phaseConfig.file,
            workspacePath,
            nativeRoot,
            launch.target,
            masterAbortController.signal,
            prompts,
          );
          if (!phaseFinished) {
            await checkpoint.pause(phaseId);
            paused = true;
            break;
          }
        } else {
          // Snapshot the phase file BEFORE the agent runs. On resume the file a
          // previous FAILED or PAUSED run left behind is still on disk — nothing
          // deletes it — so a bare existence check after the run would let that
          // stale stub satisfy the file requirement and mark the phase
          // `completed`.
          const [priorFileContent, priorFileMtime] = await Promise.all([
            this.storageService.readPhaseFile(slugDir, phaseConfig.file),
            this.storageService.readPhaseFileMtime(slugDir, phaseConfig.file),
          ]);
          // Then REMOVE it, so that afterwards the file EXISTING is itself the
          // proof this run wrote it. Comparing the file to its own snapshot
          // cannot deliver that proof: a rewrite with identical bytes is
          // invisible to a content compare, and mtime granularity is not
          // guaranteed to be finer than the gap between this snapshot and the
          // agent's write, so a strict `>` reads a real write as no write. The
          // asymmetric cost of that mistake is what forces an exact answer —
          // `recordPhaseOutcome` OVERWRITES the file with the captured assistant
          // text when it believes nothing was written, and for these prompts
          // that text is often a bare "Done.".
          //
          // The content lives in `priorFileContent` for the whole phase and is
          // written back by `restorePriorPhaseFileIfMissing` on every exit that
          // did not produce a replacement — abort, pause, and both failure
          // paths. The residue is a crash window: the file is absent on disk for
          // the duration of the phase, so losing the process outright loses that
          // stale text. It is stale, lossy partial output whose only use is
          // diagnosis, and the phase re-runs from scratch after a crash anyway.
          //
          // A provider that refuses the delete reports `false` and the run keeps
          // the content/mtime fallback — worse, but exactly as good as before.
          const staleFileRemoved =
            priorFileContent !== null &&
            (await this.storageService.tryRemovePhaseFile(
              slugDir,
              phaseConfig.file,
            ));

          const phaseStart = Date.now();
          let outcome: PhaseExecutionOutcome;
          try {
            outcome = await this.executePhase(
              i,
              slugDir,
              workspacePath,
              // The launch snapshot's pair. A resumed manifest always records
              // the same pair: `AnalysisRunCheckpoint.open` starts fresh when
              // either provider or model differs.
              analysisPair,
              launch.snapshot.auth,
              mcpServerRunning,
              mcpPort,
              masterAbortController,
              prompts,
            );
          } catch (error: unknown) {
            if (masterAbortController.signal.aborted) {
              await this.restorePriorPhaseFileIfMissing(
                slugDir,
                phaseConfig.file,
                priorFileContent,
                staleFileRemoved,
              );
              await checkpoint.pause(phaseId);
              paused = true;
              break;
            }
            const rawMessage =
              error instanceof Error ? error.message : String(error);
            outcome = {
              resultReceived: false,
              timedOut: false,
              assistantText: null,
              sessionId: null,
              error: `${rawMessage} (${analysisPair.provider}/${analysisPair.model})`,
            };
          }
          if (!outcome.resultReceived && masterAbortController.signal.aborted) {
            this.logger.info(
              `${SERVICE_TAG} Phase ${phaseId} paused by user; partial file kept`,
            );
            await this.restorePriorPhaseFileIfMissing(
              slugDir,
              phaseConfig.file,
              priorFileContent,
              staleFileRemoved,
            );
            await checkpoint.pause(phaseId);
            paused = true;
            break;
          }

          const stopReason = await this.recordPhaseOutcome(
            checkpoint,
            phaseId,
            phaseConfig.file,
            outcome,
            Date.now() - phaseStart,
            priorFileContent,
            priorFileMtime,
            staleFileRemoved,
          );
          if (stopReason === 'quota') {
            // A confirmed quota failure will repeat for every later phase, so
            // the run stops here. Remaining phases stay `pending`, which keeps
            // the manifest resumable once the provider has room again.
            quotaBlocked = true;
            this.logger.warn(
              `${SERVICE_TAG} Phase ${phaseId} blocked by provider quota; stopping the run`,
            );
            break;
          }
        }

        const statuses = checkpoint.statuses();
        this.broadcastPhaseProgress(
          phaseId as AnalysisPhase,
          i,
          LLM_PHASE_COUNT,
          statuses,
          statuses[i].status === 'completed'
            ? `${phaseConfig.label.replace('...', '')} complete`
            : phaseConfig.label,
        );
        const nextPhaseIndex = i + 1;
        if (
          nextPhaseIndex < LLM_PHASE_COUNT &&
          !masterAbortController.signal.aborted
        ) {
          const nextPhase = PHASE_CONFIGS[nextPhaseIndex];
          this.broadcastStreamMessage({
            kind: 'status',
            content: `Preparing ${nextPhase.label}...`,
            timestamp: Date.now(),
          });
        }
      }

      if (!paused) {
        await checkpoint.finish();
        if (manifest.lifecycle === 'completed') {
          if (launch.kind === 'native') {
            // The sharing files live in the analysis folder a native job could have replaced.
            await this.validateNativeCheckpointPath(
              workspacePath,
              nativeRoot,
              checkpoint.slugDir,
            );
          }
          await this.storageService.ensureSharingFiles(workspacePath);
          const linked = await this.claudeMdLinker.link(workspacePath);
          if (linked.error) this.logger.warn(`${SERVICE_TAG} ${linked.error}`);
        }
      }

      this.logger.info(
        `${SERVICE_TAG} Multi-phase analysis ${paused ? 'paused' : 'finished'}`,
        {
          runId: manifest.runId,
          lifecycle: manifest.lifecycle,
          totalDurationMs: manifest.totalDurationMs,
          phases: Object.entries(manifest.phases).map(([id, r]) => ({
            id,
            status: r.status,
            durationMs: r.durationMs,
          })),
        },
      );
      this.broadcastPhaseProgress(
        'elevation-plan' as AnalysisPhase,
        PHASE_CONFIGS.length - 1,
        PHASE_CONFIGS.length,
        checkpoint.statuses(),
        paused
          ? 'Analysis paused'
          : quotaBlocked
            ? 'Analysis blocked: provider quota exhausted'
            : manifest.lifecycle === 'completed'
              ? 'Analysis complete'
              : 'Analysis failed',
      );

      return Result.ok(manifest);
    } catch (error: unknown) {
      const errorObj =
        launch.kind === 'native' &&
        !(error instanceof SetupPhaseOutputConflictError) &&
        !(error instanceof SetupSettlementUnconfirmedError)
          ? new Error(formatNativePhaseFailure(error, analysisPair.provider))
          : error instanceof Error
            ? error
            : new Error(String(error));
      if (
        checkpoint &&
        checkpoint.manifest.lifecycle === 'running' &&
        !(error instanceof SetupSettlementUnconfirmedError)
      ) {
        try {
          if (launch.kind === 'native') {
            await this.validateNativeCheckpointPath(
              workspacePath,
              nativeRoot,
              checkpoint.slugDir,
            );
          }
          await checkpoint.pause(null);
        } catch (pauseError) {
          this.logger.warn(
            `${SERVICE_TAG} Could not pause failed analysis run`,
            ...(launch.kind === 'sdk' ? [pauseError] : []),
          );
        }
      }
      this.logger.error(`${SERVICE_TAG} Multi-phase analysis failed`, errorObj);
      return Result.err(errorObj);
    } finally {
      if (this.activeRun === runRecord) {
        this.activeRun = null;
      }
    }
  }

  /**
   * Pause a running multi-phase analysis. The active phase returns to
   * `pending` (its partial file is kept) and the manifest is left resumable.
   */
  cancelAnalysis(): void {
    if (this.activeRun) {
      this.logger.info(`${SERVICE_TAG} Pausing active multi-phase analysis`);
      const aborted = this.activeRun;
      this.activeRun = null;
      this.trackAbortedRunSettlement(aborted);
      if (!aborted.abortController.signal.aborted) {
        aborted.abortController.abort('user_cancelled');
      }
    } else {
      this.logger.debug(
        `${SERVICE_TAG} cancelAnalysis called but no active analysis`,
      );
    }
  }

  private async validateNativeCheckpointPath(
    workspacePath: string,
    nativeRoot: string,
    slugDir: string,
  ): Promise<void> {
    const relativeDir = relative(workspacePath, slugDir);
    if (
      !relativeDir ||
      isAbsolute(relativeDir) ||
      relativeDir.split(sep)[0] === '..'
    ) {
      throw new SetupPhaseOutputConflictError();
    }
    if (relative(nativeRoot, await this.fs.realpath(workspacePath))) {
      throw new SetupPhaseOutputConflictError();
    }
    let directory = nativeRoot;
    for (const part of relativeDir.split(sep)) {
      directory = join(directory, part);
      const entry = await this.nativePathEntry(directory);
      if (!entry) return;
      if (
        entry.type !== FileType.Directory ||
        relative(directory, await this.fs.realpath(directory))
      ) {
        throw new SetupPhaseOutputConflictError();
      }
    }
    const manifestEntry = await this.nativePathEntry(
      join(directory, 'manifest.json'),
    );
    if (
      manifestEntry &&
      (manifestEntry.type !== FileType.File || (manifestEntry.nlink ?? 1) > 1)
    ) {
      throw new SetupPhaseOutputConflictError();
    }
  }

  private async nativePathEntry(path: string) {
    try {
      return await this.fs.lstat(path);
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw error;
    }
  }

  private async nativePhaseFileHash(path: string): Promise<string | null> {
    const entry = await this.nativePathEntry(path);
    if (!entry) return null;
    if (entry.type !== FileType.File || (entry.nlink ?? 1) > 1) {
      throw new SetupPhaseOutputConflictError();
    }
    const { bytes, truncated } = await this.fs.readFileBoundedNoFollow(
      path,
      MAX_NATIVE_PHASE_BYTES,
    );
    if (truncated) throw new SetupPhaseOutputConflictError();
    return sha256Hex(bytes);
  }

  /** Run a native phase and record its terminal state. False means user pause. */
  private async runNativePhase(
    checkpoint: AnalysisRunCheckpoint,
    phaseIndex: number,
    phaseId: MultiPhaseId,
    filename: string,
    workspacePath: string,
    nativeRoot: string,
    target: Extract<SetupLaunch, { kind: 'native' }>['target'],
    signal: AbortSignal,
    prompts: PhasePrompts,
  ): Promise<boolean> {
    const started = Date.now();
    const destination = join(checkpoint.slugDir, filename);
    let validationFailure: PhaseTextValidationFailure | undefined;
    const validateText = (text: string) => {
      const outcome = validatePhaseText(text, REQUIRED_SECTIONS[phaseIndex]);
      validationFailure = outcome.ok ? undefined : outcome;
      return outcome;
    };
    let result: BackgroundRunResult | undefined;
    let normalized: Uint8Array;

    try {
      await this.validateNativeCheckpointPath(
        workspacePath,
        nativeRoot,
        checkpoint.slugDir,
      );
      const before = await this.nativePhaseFileHash(destination);
      if (signal.aborted) return false;
      const maxTurns = PHASE_MAX_AGENT_TURNS[phaseId];
      result = await this.backgroundRunner.runWithResolution(
        {
          role: 'setup',
          providerId: target.providerId,
          model: target.model,
          scope: target.scope,
          workspaceRoot: resolve(workspacePath),
          cwd: resolve(workspacePath),
          prompt: prompts.userPrompt,
          systemPrompt: prompts.systemPrompt,
          toolPolicy: 'default',
          ptahMcp: 'required',
          validateText,
          maxCorrections: 1,
          maxTurns,
          maxToolEvents: maxTurns * 4,
          timeoutMs: PER_PHASE_TIMEOUT_MS,
          signal,
        },
        async (ownerSignal) => {
          ownerSignal.throwIfAborted();
          if (target.runtime === 'claude-sdk') {
            throw new BackgroundRunError('unsupported-on-host', {
              providerId: target.providerId,
            });
          }
          return target;
        },
      );
      if (!validateText(result.text).ok) {
        throw new BackgroundRunError('bad-output', {
          providerId: target.providerId,
          jobId: result.jobId,
          stage: 'turn',
        });
      }
      await this.validateNativeCheckpointPath(
        workspacePath,
        nativeRoot,
        checkpoint.slugDir,
      );
      if ((await this.nativePhaseFileHash(destination)) !== before) {
        throw new SetupPhaseOutputConflictError();
      }
      if (signal.aborted) return false;
      normalized = normalizeEolBytes(
        Buffer.from(unwrapOuterMarkdownFence(result.text), 'utf8'),
      );
      await this.storageService.writePhaseFile(
        checkpoint.slugDir,
        filename,
        Buffer.from(normalized).toString('utf8'),
      );
    } catch (error) {
      // degradation-audit: reported - a cancelled phase returns false to the caller, which
      // records the cancellation; every other failure is logged and written below.
      const jobId =
        error instanceof BackgroundRunError
          ? (error.jobId ?? result?.jobId)
          : result?.jobId;
      if (
        error instanceof BackgroundRunError &&
        error.code === 'settlement-timeout'
      ) {
        // The job's processes may still be running and could replace the checkpoint folder
        // between the path check and the write, so the run ends without another write.
        const failure = formatNativePhaseFailure(
          error,
          target.providerId,
          jobId,
          validationFailure,
        );
        this.logger.warn(
          `${SERVICE_TAG} Phase ${phaseId} failed: ${failure}; checkpoint left unchanged`,
        );
        throw new SetupSettlementUnconfirmedError(failure);
      }
      // An unsafe checkpoint destination cannot safely record even a failure.
      await this.validateNativeCheckpointPath(
        workspacePath,
        nativeRoot,
        checkpoint.slugDir,
      );
      if (signal.aborted) return false;
      const failure = formatNativePhaseFailure(
        error,
        target.providerId,
        jobId,
        validationFailure,
      );
      this.logger.warn(`${SERVICE_TAG} Phase ${phaseId} failed: ${failure}`);
      await checkpoint.markFailed(
        phaseId,
        Date.now() - started,
        failure,
        jobId ?? null,
      );
      return true;
    }

    await this.completeOrFailPhase(
      checkpoint,
      phaseId,
      filename,
      Date.now() - started,
      {
        kind: 'background-job',
        jobId: result.jobId,
      },
      normalized,
    );
    return true;
  }

  /**
   * Turn an execution outcome into the phase's terminal manifest state.
   *
   * `completed` requires a successful result AND a phase file THIS RUN wrote,
   * proven by removing a readable stale file before execution, or detected by
   * the prior content/mtime fallback when removal was unavailable. A stale
   * file left by an earlier failed or paused run does not count. Everything
   * else is `failed` with a non-empty error; captured text is still written
   * for diagnosis.
   *
   * A structured provider failure (quota, rate limit, auth, transport, SDK
   * error) never completes, however much text arrived or whichever file
   * exists. Its failure text is never persisted over a previous valid phase
   * file: missing output or pure failure text is replaced with prior content,
   * or removed when there was nothing to restore. New partial documents stay.
   * The returned `'quota'` stops the run before the next phase spends the same
   * exhausted quota.
   *
   * When a phase fails due to reaching the turn limit (`error_max_turns`),
   * `fileWrittenThisRun` is true, and the file is substantial (>= 500 UTF-8 bytes),
   * it is recorded as `completed` with a partial document warning. The on-disk file
   * is the primary deliverable containing usable findings for downstream consumers;
   * recording it as failed would cause consumers to ignore the findings, and a
   * subsequent resumed run would delete the file and start over.
   *
   * @param priorFileContent - The phase file's content immediately before this
   *   run executed the phase, or null when there was no readable file.
   * @param priorFileMtime - The phase file's modification time immediately
   *   before this run executed the phase, or null when unavailable.
   */
  private async recordPhaseOutcome(
    checkpoint: AnalysisRunCheckpoint,
    phaseId: MultiPhaseId,
    filename: string,
    outcome: PhaseExecutionOutcome,
    durationMs: number,
    priorFileContent: string | null,
    priorFileMtime: number | null,
    staleFileRemoved: boolean,
  ): Promise<'quota' | undefined> {
    const [currentFileContent, currentFileMtime] = await Promise.all([
      this.storageService.readPhaseFile(checkpoint.slugDir, filename),
      this.storageService.readPhaseFileMtime(checkpoint.slugDir, filename),
    ]);
    const fileWrittenThisRun =
      currentFileContent !== null &&
      (staleFileRemoved ||
        (priorFileMtime !== null &&
          currentFileMtime !== null &&
          currentFileMtime > priorFileMtime) ||
        currentFileContent !== priorFileContent);
    const succeeded =
      outcome.resultReceived && !outcome.timedOut && !outcome.error;

    const phaseIndex = PHASE_CONFIGS.findIndex(
      (config) => config.id === phaseId,
    );
    const promotedValidation =
      !fileWrittenThisRun && outcome.assistantText !== null
        ? validatePhaseText(
            outcome.assistantText,
            REQUIRED_SECTIONS[phaseIndex] ?? [],
          )
        : null;
    // Structured SDK metadata decides first. Limit-shaped text is only a
    // fallback for an envelope that carried none, and only when this run wrote
    // no file: an agent-written document wins over assistant chatter.
    const textLimitFailure =
      succeeded &&
      outcome.lastMessageText != null &&
      outcome.lastMessageText.length <= 500 &&
      promotedValidation !== null &&
      !promotedValidation.ok &&
      looksLikeProviderLimitText(outcome.lastMessageText);
    const providerFailure =
      outcome.providerFailure ?? (textLimitFailure ? 'quota' : undefined);

    if (providerFailure) {
      const error =
        outcome.error ??
        `provider_limit_output: the model returned a provider limit message instead of analysis (kind=${providerFailure})`;
      const isFailureText =
        currentFileContent !== null &&
        [outcome.assistantText, outcome.lastMessageText].some(
          (text) => text != null && currentFileContent.trim() === text.trim(),
        );
      if (
        priorFileContent !== null &&
        (currentFileContent === null || isFailureText)
      ) {
        if (currentFileContent !== priorFileContent) {
          await this.storageService.writePhaseFile(
            checkpoint.slugDir,
            filename,
            priorFileContent,
          );
          this.logger.warn(
            `${SERVICE_TAG} Phase ${phaseId}: restored the previous phase output over provider failure text`,
          );
        }
      } else if (isFailureText) {
        // The whole file is the failure message: keep nothing that could be
        // mistaken for analysis. A partial agent document stays for diagnosis.
        await this.storageService.tryRemovePhaseFile(
          checkpoint.slugDir,
          filename,
        );
      }
      this.logger.error(
        `${SERVICE_TAG} Phase ${phaseId} blocked after ${durationMs}ms: ${error}`,
        {
          phaseId,
          durationMs,
          providerFailure,
          ...(checkpoint.manifest.analysisPair
            ? { analysisPair: checkpoint.manifest.analysisPair }
            : {}),
        },
      );
      await checkpoint.markFailed(
        phaseId,
        durationMs,
        error,
        outcome.sessionId,
      );
      return providerFailure === 'quota' ? 'quota' : undefined;
    }

    if (succeeded) {
      if (!fileWrittenThisRun) {
        if (!outcome.assistantText) {
          this.logger.warn(
            `${SERVICE_TAG} Phase ${phaseId}: no file written and no text captured`,
          );
          await this.restorePriorPhaseFileIfMissing(
            checkpoint.slugDir,
            filename,
            priorFileContent,
            staleFileRemoved,
          );
          await checkpoint.markFailed(
            phaseId,
            durationMs,
            'Agent did not write the phase file and no text was captured',
            outcome.sessionId,
          );
          return;
        }
        if (promotedValidation && !promotedValidation.ok) {
          this.logger.warn(
            `${SERVICE_TAG} Phase ${phaseId}: captured text is not a valid phase document; not promoting it`,
          );
          await this.restorePriorPhaseFileIfMissing(
            checkpoint.slugDir,
            filename,
            priorFileContent,
            staleFileRemoved,
          );
          await checkpoint.markFailed(
            phaseId,
            durationMs,
            `analysis_invalid_output: captured text is not a valid phase document (${describePhaseTextValidation(promotedValidation)})`,
            outcome.sessionId,
          );
          return;
        }
        this.logger.warn(
          `${SERVICE_TAG} Phase ${phaseId}: agent did not write file this run, creating it from the complete captured text`,
        );
        await this.storageService.writePhaseFile(
          checkpoint.slugDir,
          filename,
          outcome.assistantText,
        );
      }
      await this.completeOrFailPhase(
        checkpoint,
        phaseId,
        filename,
        durationMs,
        { kind: 'sdk-session', sessionId: outcome.sessionId },
      );
      return;
    }

    const currentFileBytes =
      currentFileContent !== null
        ? Buffer.byteLength(currentFileContent, 'utf8')
        : 0;
    const hasSubstantialFile =
      currentFileBytes >= SUBSTANTIAL_PHASE_FILE_MIN_BYTES;
    const isMaxTurns = outcome.error?.includes('error_max_turns') ?? false;

    // Only the quality-audit phase is prompted to write incrementally, so only
    // its capped file is a partial document rather than an incomplete one.
    if (
      isMaxTurns &&
      outcome.sessionId !== null &&
      phaseId === 'quality-audit' &&
      fileWrittenThisRun &&
      hasSubstantialFile
    ) {
      this.logger.warn(
        `${SERVICE_TAG} Phase ${phaseId} hit max turns cap but produced a substantial file (${currentFileBytes} bytes); recording as completed with partial document`,
        { phaseId, durationMs, bytes: currentFileBytes },
      );
      await this.completeOrFailPhase(
        checkpoint,
        phaseId,
        filename,
        durationMs,
        { kind: 'sdk-session', sessionId: outcome.sessionId },
      );
      return;
    }

    const error =
      (outcome.resultReceived && outcome.sessionId === null
        ? 'Phase finished without an SDK session id'
        : outcome.error) ??
      (outcome.timedOut
        ? `analysis_timeout: phase exceeded ${PER_PHASE_TIMEOUT_MS} ms`
        : 'Stream ended without a result');

    if (
      (!fileWrittenThisRun || (isMaxTurns && !hasSubstantialFile)) &&
      outcome.assistantText
    ) {
      this.logger.warn(
        `${SERVICE_TAG} Phase ${phaseId}: keeping captured text as a diagnostic file (phase still failed)`,
      );
      await this.storageService.writePhaseFile(
        checkpoint.slugDir,
        filename,
        outcome.assistantText,
      );
    }
    await this.restorePriorPhaseFileIfMissing(
      checkpoint.slugDir,
      filename,
      priorFileContent,
      staleFileRemoved,
    );
    this.logger.error(
      `${SERVICE_TAG} Phase ${phaseId} failed after ${durationMs}ms: ${error}`,
      {
        phaseId,
        durationMs,
        timedOut: outcome.timedOut,
        ...(checkpoint.manifest.analysisPair
          ? { analysisPair: checkpoint.manifest.analysisPair }
          : {}),
      },
    );
    await checkpoint.markFailed(phaseId, durationMs, error, outcome.sessionId);
    return undefined;
  }

  private async completeOrFailPhase(
    checkpoint: AnalysisRunCheckpoint,
    phaseId: MultiPhaseId,
    filename: string,
    durationMs: number,
    completion: PhaseCompletion,
    nativeOutput?: Uint8Array,
  ): Promise<void> {
    const sessionId =
      completion.kind === 'sdk-session'
        ? completion.sessionId
        : completion.jobId;
    if (sessionId === null) {
      await checkpoint.markFailed(
        phaseId,
        durationMs,
        'Phase finished without an SDK session id',
      );
      return;
    }
    try {
      const bytes =
        nativeOutput ??
        (await this.fs.readFileBytes(join(checkpoint.slugDir, filename)));
      const normalized = normalizeEolBytes(bytes);
      if (
        completion.kind === 'sdk-session' &&
        !Buffer.from(bytes).equals(Buffer.from(normalized))
      ) {
        await this.storageService.writePhaseFile(
          checkpoint.slugDir,
          filename,
          Buffer.from(normalized).toString('utf8'),
        );
      }
      const outputSha256 = sha256Hex(normalized);
      await checkpoint.markCompleted(
        phaseId,
        durationMs,
        sessionId,
        outputSha256,
      );
    } catch (error) {
      await checkpoint.markFailed(
        phaseId,
        durationMs,
        completion.kind === 'background-job'
          ? formatNativePhaseFailure(
              error,
              checkpoint.manifest.analysisPair?.provider ?? '',
              sessionId,
            )
          : error instanceof Error
            ? error.message
            : String(error),
        sessionId,
      );
    }
  }

  private async restorePriorPhaseFileIfMissing(
    slugDir: string,
    filename: string,
    priorFileContent: string | null,
    staleFileRemoved: boolean,
  ): Promise<void> {
    if (
      !staleFileRemoved ||
      priorFileContent === null ||
      (await this.storageService.phaseFileExists(slugDir, filename))
    ) {
      return;
    }
    await this.storageService.writePhaseFile(
      slugDir,
      filename,
      priorFileContent,
    );
  }

  /**
   * Execute a single LLM phase (1-4).
   *
   * Creates a per-phase AbortController linked to the master, builds prompts,
   * calls InternalQueryService, processes the stream, and returns what the
   * stream produced. Throws only when the master controller aborted (a user
   * pause); every other failure is reported inside the outcome.
   */
  private async executePhase(
    phaseIndex: number,
    slugDir: string,
    cwd: string,
    analysisPair: ModelPair,
    auth: OneShotAuthOverride,
    mcpServerRunning: boolean,
    mcpPort: number | undefined,
    masterAbortController: AbortController,
    prompts: { systemPrompt: string; userPrompt: string },
  ): Promise<PhaseExecutionOutcome> {
    const phaseConfig = PHASE_CONFIGS[phaseIndex];

    // The prompts hand this path to the agent, and the agent reads earlier
    // phases through `ptah.files.read`, which REJECTS absolute paths outright
    // (`resolveWorkspacePath` — the sandbox is workspace-relative by design).
    // An absolute slugDir made every phase after the first fail to read its
    // predecessor's output. The agent's cwd is the workspace root, so the
    // relative form is also correct for the Write tool.
    const { systemPrompt, userPrompt } = prompts;

    const maxTurns =
      (PHASE_MAX_AGENT_TURNS as Record<string, number>)[phaseConfig.id] ??
      DEFAULT_MAX_AGENT_TURNS;

    this.logger.info(
      `${SERVICE_TAG} Executing phase ${phaseIndex + 1}/${LLM_PHASE_COUNT}: ${phaseConfig.id}`,
      {
        phaseId: phaseConfig.id,
        provider: analysisPair.provider,
        model: analysisPair.model,
        cwd,
        mcpServerRunning,
        mcpPort,
        maxTurns,
        systemPromptLength: systemPrompt.length,
        userPromptLength: userPrompt.length,
        slugDir,
      },
    );
    const phaseAbortController = new AbortController();
    const onMasterAbort = () => phaseAbortController.abort('master_cancelled');
    masterAbortController.signal.addEventListener('abort', onMasterAbort, {
      once: true,
    });
    // Arm the timeout BEFORE execute() so the budget covers the queue wait for
    // a concurrency slot, not just the stream after the handle resolves.
    const phaseTimeoutHandle = setTimeout(
      () => phaseAbortController.abort('analysis_timeout'),
      PER_PHASE_TIMEOUT_MS,
    );
    const capture: PhaseTextCapture = {
      assistantTexts: [],
      resultText: null,
      resultSeen: false,
      resultReceived: false,
      rateLimitRejected: false,
      sessionId: null,
    };

    try {
      const executeStartMs = Date.now();
      const handle = await this.internalQueryService.execute({
        cwd,
        model: analysisPair.model,
        prompt: userPrompt,
        systemPromptAppend: systemPrompt,
        mcpServerRunning,
        mcpPort,
        maxTurns,
        abortController: phaseAbortController,
        auth,
      });

      this.logger.info(
        `${SERVICE_TAG} Phase ${phaseConfig.id}: SDK handle obtained in ${Date.now() - executeStartMs}ms, processing stream...`,
      );

      try {
        await this.processPhaseStream(
          this.createTextCapturingStream(handle.stream, capture),
          phaseConfig.id as MultiPhaseId,
          capture,
        );
        if (capture.sessionId === null) {
          throw new PhaseSessionMissingError(
            'SDK stream did not provide a session_id',
          );
        }
      } finally {
        handle.close();
      }
    } catch (error: unknown) {
      if (masterAbortController.signal.aborted) {
        throw error;
      }
      if (!phaseAbortController.signal.aborted) {
        const reason =
          error instanceof PhaseSessionIdentityError ||
          error instanceof PhaseSessionMissingError
            ? `${error.name}: ${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        // The stream may have captured refusal evidence before it threw; keep
        // it visible in the recorded error instead of losing it to the text.
        capture.resultError =
          capture.providerFailure && !reason.includes(capture.providerFailure)
            ? `${reason} (providerFailure=${capture.providerFailure})`
            : reason;
      }
    } finally {
      masterAbortController.signal.removeEventListener('abort', onMasterAbort);
      clearTimeout(phaseTimeoutHandle);
    }

    const timedOut =
      phaseAbortController.signal.aborted &&
      phaseAbortController.signal.reason === 'analysis_timeout';
    const assistantText =
      capture.assistantTexts.length > 0
        ? capture.assistantTexts.join('\n\n')
        : null;
    const pairLabel = `${analysisPair.provider}/${analysisPair.model}`;
    const providerFailure = capture.providerFailure;
    const error = timedOut
      ? `analysis_timeout: phase exceeded ${PER_PHASE_TIMEOUT_MS} ms (${pairLabel})`
      : capture.resultError
        ? `${capture.resultError} (${pairLabel})`
        : undefined;

    if (capture.resultReceived && !error) {
      this.logger.info(`${SERVICE_TAG} Phase ${phaseConfig.id} completed`, {
        textLength: assistantText?.length ?? 0,
      });
    }

    return {
      resultReceived: capture.resultReceived && !timedOut,
      timedOut,
      assistantText,
      lastMessageText:
        capture.resultText ?? capture.assistantTexts.at(-1) ?? null,
      sessionId: capture.sessionId,
      ...(error ? { error } : {}),
      ...(providerFailure ? { providerFailure } : {}),
    };
  }

  /**
   * Feed the SDK message stream to the SdkStreamProcessor for live UI
   * updates. Persistence never reads from this path: the processor throttles
   * text deltas to 100 ms and is UI-only.
   */
  private async processPhaseStream(
    stream: AsyncIterable<SDKMessage>,
    phaseId: MultiPhaseId,
    capture: PhaseTextCapture,
  ): Promise<void> {
    const convCtx = {
      messageId: `wizard-phase-${phaseId}`,
      sessionId: WizardPhaseId.fromPhase(phaseId),
      counter: 0,
      textBlockIndex: 0,
      thinkingBlockIndex: 0,
      /** Track the active tool's callId so tool_input/tool_result correlate correctly */
      activeToolCallId: null as string | null,
      /** Whether a thinking_start has been emitted for the current thinking block */
      thinkingStartEmitted: false,
    };

    const emitter: StreamEventEmitter = {
      emit: (event: StreamEvent) => {
        const flatEvent = this.convertStreamEventToFlatEvent(
          event,
          phaseId,
          convCtx,
        );
        this.broadcastStreamMessage({
          ...event,
          flatEvent: flatEvent ?? undefined,
        });
      },
    };
    this.broadcastStreamMessage({
      kind: 'status',
      content: `Phase ${phaseId} starting...`,
      timestamp: Date.now(),
      flatEvent: {
        id: `${phaseId}-msg-start`,
        eventType: 'message_start',
        timestamp: Date.now(),
        sessionId: convCtx.sessionId,
        messageId: convCtx.messageId,
        role: 'assistant',
      } as MessageStartEvent,
    });

    const processor = new SdkStreamProcessor({
      emitter,
      logger: this.logger,
      serviceTag: `${SERVICE_TAG}:${phaseId}`,
      skipStructuredOutput: true, // Multi-phase produces markdown, not JSON
    });

    await processor.process(stream);
    if (convCtx.activeToolCallId) {
      const syntheticToolResult: FlatStreamEventUnion = {
        id: `${phaseId}-tool-result-${convCtx.counter++}`,
        eventType: 'tool_result',
        timestamp: Date.now(),
        sessionId: convCtx.sessionId,
        messageId: convCtx.messageId,
        toolCallId: convCtx.activeToolCallId,
        output: capture.resultText ?? '(completed)',
        isError: false,
      } as ToolResultEvent;

      this.broadcastStreamMessage({
        kind: 'tool_result',
        content: capture.resultText ?? '(completed)',
        toolCallId: convCtx.activeToolCallId,
        timestamp: Date.now(),
        flatEvent: syntheticToolResult,
      });

      convCtx.activeToolCallId = null;
    }
    this.broadcastStreamMessage({
      kind: 'status',
      content: `Phase ${phaseId} complete`,
      timestamp: Date.now(),
      flatEvent: {
        id: `${phaseId}-msg-complete`,
        eventType: 'message_complete',
        timestamp: Date.now(),
        sessionId: convCtx.sessionId,
        messageId: convCtx.messageId,
      } as MessageCompleteEvent,
    });
  }

  /**
   * Wrap an SDK message stream to capture complete text for persistence and
   * to separate real analysis from provider failures.
   *
   * - Every `assistant` message contributes the concatenation of its `text`
   *   content blocks, and its `error` code is remembered. The LAST message
   *   decides, so a retry that finally succeeded clears an earlier error and
   *   its retry cause.
   * - A rejected `rate_limit_event`, an assistant `error`, a non-success
   *   `result`, `result.is_error`, or a 4xx/5xx `api_error_status` makes the
   *   phase fail. Text never turns any of those into success.
   * - Only a result with no failure evidence marks the phase as received and
   *   contributes its `result` text.
   */
  private async *createTextCapturingStream(
    stream: AsyncIterable<SDKMessage>,
    capture: PhaseTextCapture,
  ): AsyncIterable<SDKMessage> {
    try {
      for await (const message of stream) {
        const sessionId =
          'session_id' in message && typeof message.session_id === 'string'
            ? message.session_id.trim()
            : '';
        if (sessionId) {
          if (isSystemInit(message)) {
            if (capture.sessionId && capture.sessionId !== sessionId) {
              capture.sessionId = null;
              throw new PhaseSessionIdentityError(
                'SDK system/init session_id disagrees with an earlier message',
              );
            }
            capture.sessionId = sessionId;
          } else if (capture.sessionId === null) {
            capture.sessionId = sessionId;
          }
        }
        if (message.type === 'assistant') {
          // The LAST assistant message decides, exactly like
          // QueryNetworkObserver: a retry that succeeded ends on a normal one.
          capture.assistantError = message.error;
          capture.retryFailure = undefined;
          if (!message.error) capture.rateLimitRejected = false;
          const text = extractAssistantText(message);
          if (text) capture.assistantTexts.push(text);
        } else if (message.type === 'rate_limit_event') {
          const info =
            message.rate_limit_info as typeof message.rate_limit_info & {
              isUsingOverage?: boolean;
              overageInUse?: boolean;
            };
          capture.rateLimitRejected =
            info?.status === 'rejected' &&
            !info.isUsingOverage &&
            !info.overageInUse;
        } else if (
          message.type === 'system' &&
          'subtype' in message &&
          message.subtype === 'api_retry'
        ) {
          capture.retryFailure =
            message.error_status === null
              ? 'transport'
              : (classifyHttpStatus(message.error_status) ??
                classifyAssistantError(message.error) ??
                undefined);
        } else if (message.type === 'result') {
          this.captureResultMessage(message, capture);
        }
        yield message;
      }
    } finally {
      // Runs after a normal end, an exception, AND a consumer return. Only an
      // unfinished stream needs the fallback classification: a result already
      // classified itself, and a throw must keep the evidence it captured
      // instead of losing it to the exception text.
      if (!capture.resultSeen) {
        this.classifyUnfinishedCapture(capture);
      }
    }
  }

  /**
   * Classify a stream that ended or threw before any `result`. The latest
   * evidence decides: a recovered retry was cleared by the later normal
   * assistant message, so only an unrecovered one is used here.
   */
  private classifyUnfinishedCapture(capture: PhaseTextCapture): void {
    const kind =
      (capture.rateLimitRejected
        ? 'quota'
        : classifyAssistantError(capture.assistantError)) ??
      capture.retryFailure;
    if (kind) {
      capture.providerFailure = kind;
      capture.resultError ??= `SDK stream ended without a result after a provider failure (kind=${kind})`;
    }
  }

  /**
   * Read one terminal result: only a result with no failure metadata counts as
   * success. `is_error` is read even on a `success` subtype, because the SDK
   * types allow a success-shaped result to carry it.
   */
  private captureResultMessage(
    message: Extract<SDKMessage, { type: 'result' }>,
    capture: PhaseTextCapture,
  ): void {
    capture.resultSeen = true;
    const result = message as {
      subtype: string;
      is_error?: boolean;
      api_error_status?: number | null;
      errors?: unknown;
      result?: unknown;
    };
    if (typeof result.result === 'string' && result.result.trim()) {
      capture.resultText = result.result;
    }
    const subtype = result.subtype;
    const status =
      typeof result.api_error_status === 'number'
        ? result.api_error_status
        : null;
    const hardKind =
      classifyHttpStatus(status) ??
      classifyAssistantError(capture.assistantError) ??
      (capture.rateLimitRejected ? 'quota' : null);
    const declaredError =
      result.is_error === true || subtype !== 'success' || hardKind !== null;
    if (!declaredError) {
      capture.resultReceived = true;
      const resultText = result.result;
      if (typeof resultText === 'string' && resultText.trim().length > 0) {
        const last = capture.assistantTexts.at(-1);
        if (last === undefined || last.trim() !== resultText.trim()) {
          capture.assistantTexts.push(resultText);
        }
      }
      return;
    }
    capture.resultReceived = false;
    // The turn ceiling keeps its own handling even though the real SDK sets
    // `is_error` on it; every other error-shaped result is a provider failure.
    // The latest retry cause outranks the generic subtype fallback: a 429 retry
    // followed by a bare error result is still quota evidence.
    const kind =
      hardKind ??
      (subtype === 'error_max_turns'
        ? null
        : (capture.retryFailure ??
          classifyResultSubtype(subtype) ??
          (result.is_error === true ? 'provider' : null)));
    if (kind) capture.providerFailure = kind;
    const details = Array.isArray(result.errors)
      ? `: ${result.errors.map(String).join('; ')}`
      : '';
    const evidence = [
      ...(kind ? [`kind=${kind}`] : []),
      ...(status !== null ? [`status=${status}`] : []),
      ...(capture.assistantError
        ? [`assistantError=${capture.assistantError}`]
        : []),
      ...(capture.rateLimitRejected ? ['rateLimit=rejected'] : []),
    ];
    const providerMessage = capture.resultText ?? capture.assistantTexts.at(-1);
    capture.resultError = `SDK result ${subtype}${details}${
      evidence.length ? ` (${evidence.join(' ')})` : ''
    }${providerMessage ? `: ${providerMessage.slice(0, 500)}` : ''}`;
  }

  /**
   * Broadcast phase-level progress to the frontend.
   */
  private broadcastPhaseProgress(
    currentPhase: AnalysisPhase,
    phaseIndex: number,
    totalPhases: number,
    phaseStatuses: PhaseStatusSnapshot,
    phaseLabel?: string,
  ): void {
    try {
      const payload: ScanProgressPayload = {
        filesScanned: 0,
        totalFiles: 0,
        detections: [],
        currentPhase,
        phaseLabel,
        currentPhaseNumber: phaseIndex + 1,
        totalPhaseCount: totalPhases,
        phaseStatuses: phaseStatuses.map((s) => ({
          id: s.id,
          status: s.status,
        })),
        completedPhases: phaseStatuses
          .filter((s) => s.status === 'completed')
          .map((s) => s.id) as AnalysisPhase[],
      };

      this.webviewManager.broadcastMessage(
        MESSAGE_TYPES.SETUP_WIZARD_SCAN_PROGRESS,
        payload,
      );
    } catch (error: unknown) {
      this.logger.debug(`${SERVICE_TAG} Failed to broadcast phase progress`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Convert a StreamEvent (kind-based) to a FlatStreamEventUnion (eventType-based)
   * for the ExecutionNode rendering pipeline.
   *
   * Maps each StreamEvent kind to the corresponding FlatStreamEventUnion
   * variant. Returns null for event kinds that have no FlatStreamEventUnion equivalent
   * (error, status).
   */
  private convertStreamEventToFlatEvent(
    event: StreamEvent,
    phaseId: MultiPhaseId,
    ctx: {
      messageId: string;
      sessionId: string;
      counter: number;
      textBlockIndex: number;
      thinkingBlockIndex: number;
      activeToolCallId: string | null;
      thinkingStartEmitted: boolean;
    },
  ): FlatStreamEventUnion | null {
    const baseFields = {
      id: `${phaseId}-${ctx.counter++}`,
      timestamp: event.timestamp,
      sessionId: ctx.sessionId,
      messageId: ctx.messageId,
    };

    switch (event.kind) {
      case 'text':
        return {
          ...baseFields,
          eventType: 'text_delta',
          delta: event.content,
          blockIndex: ctx.textBlockIndex,
        } as TextDeltaEvent;

      case 'thinking': {
        if (!ctx.thinkingStartEmitted) {
          ctx.thinkingStartEmitted = true;
          this.broadcastStreamMessage({
            kind: 'status',
            content: '',
            timestamp: event.timestamp,
            flatEvent: {
              ...baseFields,
              id: `${phaseId}-thinking-start-${ctx.thinkingBlockIndex}`,
              eventType: 'thinking_start',
              blockIndex: ctx.thinkingBlockIndex,
            } as FlatStreamEventUnion,
          });
          baseFields.id = `${phaseId}-${ctx.counter++}`;
        }
        return {
          ...baseFields,
          eventType: 'thinking_delta',
          delta: event.content,
          blockIndex: ctx.thinkingBlockIndex,
        } as ThinkingDeltaEvent;
      }

      case 'tool_start': {
        ctx.textBlockIndex++;
        ctx.thinkingBlockIndex++;
        ctx.thinkingStartEmitted = false;
        const toolCallId = event.toolCallId ?? `${phaseId}-tool-${ctx.counter}`;
        ctx.activeToolCallId = toolCallId;

        return {
          ...baseFields,
          eventType: 'tool_start',
          toolCallId,
          toolName: event.toolName ?? 'unknown',
          isTaskTool: false,
        } as ToolStartEvent;
      }

      case 'tool_input':
        return {
          ...baseFields,
          eventType: 'tool_delta',
          toolCallId:
            event.toolCallId ?? ctx.activeToolCallId ?? `${phaseId}-tool-unk`,
          delta: event.content,
        } as ToolDeltaEvent;

      case 'tool_result': {
        const toolResultId =
          event.toolCallId ?? ctx.activeToolCallId ?? `${phaseId}-tool-unk`;
        ctx.activeToolCallId = null;
        return {
          ...baseFields,
          eventType: 'tool_result',
          toolCallId: toolResultId,
          output: event.content,
          isError: event.isError ?? false,
        } as ToolResultEvent;
      }

      case 'error':
      case 'status':
        return null;

      default:
        return null;
    }
  }

  /**
   * Broadcast a stream event to the frontend for real-time transcript display.
   */
  private broadcastStreamMessage(payload: AnalysisStreamPayload): void {
    try {
      this.webviewManager.broadcastMessage(
        MESSAGE_TYPES.SETUP_WIZARD_ANALYSIS_STREAM,
        payload,
      );
    } catch (error: unknown) {
      this.logger.debug(`${SERVICE_TAG} Failed to broadcast stream message`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * Format a strict Setup resolution failure as a safe, actionable error
 * message that distinguishes stored Setup overrides from unset workspace
 * defaults without exposing credentials or raw provider errors.
 */
function formatSetupResolutionError(
  failure: Extract<SetupPairState, { kind: 'invalid' | 'unavailable' }>,
): string {
  const scopeLabel =
    failure.source === 'setup' ? 'Setup model' : 'Workspace model';
  const target =
    failure.provider && failure.model
      ? `${failure.provider}/${failure.model}`
      : (failure.provider ?? failure.model);

  switch (failure.cause) {
    case 'provider-missing':
      return `${scopeLabel} is missing a provider (${failure.cause}). Choose a provider.`;
    case 'provider-unknown':
      return `${scopeLabel} provider "${failure.provider ?? 'unknown'}" is not recognized (${failure.cause}). Choose a provider.`;
    case 'provider-unsupported':
      return `${scopeLabel} provider "${failure.provider ?? 'unknown'}" is not supported for analysis (${failure.cause}). Choose a provider.`;
    case 'model-missing':
      return `${scopeLabel}${failure.provider ? ` (${failure.provider})` : ''} is missing a model (${failure.cause}). Choose a model.`;
    case 'model-stale':
      return `${scopeLabel}${target ? ` (${target})` : ''} is not a valid concrete model (${failure.cause}). Choose a model.`;
    case 'not-signed-in':
      return `${scopeLabel} provider "${failure.provider ?? 'unknown'}" is not signed in (${failure.cause}). Sign in and try again.`;
    case 'provider-unavailable':
      return `${scopeLabel} (${target}) is unavailable (${failure.cause}). Retry when the provider is reachable.`;
    case 'deferred-provider':
      return `${scopeLabel} provider "${failure.provider}" is deferred for background analysis (${failure.cause}). Choose another provider.`;
    case 'role-exception':
      return `${scopeLabel} provider "${failure.provider}" does not support deep analysis (${failure.cause}). Choose another provider.`;
    case 'not-installed':
      return `${scopeLabel} provider "${failure.provider}" is not installed (${failure.cause}). Install it or choose a provider.`;
    case 'runtime-unavailable':
      return `${scopeLabel} provider "${failure.provider}" cannot start (${failure.cause}). Retry or choose a provider.`;
    case 'cooling-down':
      return `setup_model_invalid reason=${failure.cause} provider=${failure.provider} retryAfterMs=${failure.retryAfterMs}`;
  }
}

/**
 * Concatenate the `text` content blocks of a complete assistant message.
 */
function extractAssistantText(message: SDKMessage): string | null {
  const content = (message as { message?: { content?: unknown } }).message
    ?.content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      (block as { type?: unknown }).type === 'text' &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  const text = parts.join('');
  return text.trim().length > 0 ? text : null;
}
