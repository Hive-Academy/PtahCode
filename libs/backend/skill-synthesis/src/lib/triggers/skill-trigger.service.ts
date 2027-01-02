import { inject, injectable } from 'tsyringe';
import { blankToUndefined } from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  type IFileSystemProvider,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  SDK_TOKENS,
  type SubagentStopCallbackRegistry,
  type SessionBackgroundUseReader,
  type SubagentStopPayload,
  type PostToolUseCallbackRegistry,
  type PostToolUsePayload,
  type UserPromptExpansionCallbackRegistry,
  type UserPromptExpansionPayload,
} from '@ptah-extension/agent-sdk';
import { subagentRunId } from '@ptah-extension/lane-outcomes';
import { deriveWorkspaceFingerprint } from '@ptah-extension/memory-curator';
import { SKILL_SYNTHESIS_TOKENS } from '../di/tokens';
import { SkillInvocationRecorder } from '../skill-invocation-recorder';
import type {
  SubagentMetricsExtractor,
  ExtractedSubagentRun,
} from '../subagent-metrics-extractor';
import type { SubagentRunMetrics } from '../types';

@injectable()
export class SkillTriggerService {
  private started = false;
  private subagentStopDisposer: (() => void) | null = null;
  private postToolUseDisposer: (() => void) | null = null;
  private userPromptExpansionDisposer: (() => void) | null = null;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER)
    private readonly fs: IFileSystemProvider,
    @inject(SDK_TOKENS.SDK_SUBAGENT_STOP_CALLBACK_REGISTRY)
    private readonly subagentStopRegistry: SubagentStopCallbackRegistry,
    @inject(SDK_TOKENS.SDK_POST_TOOL_USE_CALLBACK_REGISTRY)
    private readonly postToolUseRegistry: PostToolUseCallbackRegistry,
    @inject(SDK_TOKENS.SDK_USER_PROMPT_EXPANSION_REGISTRY)
    private readonly userPromptExpansionRegistry: UserPromptExpansionCallbackRegistry,
    @inject(SKILL_SYNTHESIS_TOKENS.SKILL_INVOCATION_RECORDER)
    private readonly recorder: SkillInvocationRecorder,
    @inject(SKILL_SYNTHESIS_TOKENS.SUBAGENT_METRICS_EXTRACTOR)
    private readonly metricsExtractor: SubagentMetricsExtractor,
    /** Unbound: no session is closed to background use. */
    @inject(SDK_TOKENS.SESSION_BACKGROUND_USE, { isOptional: true })
    private readonly backgroundUse?: Pick<
      SessionBackgroundUseReader,
      'isBackgroundUseOff'
    >,
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.subagentStopDisposer = this.subagentStopRegistry.register(
      (payload) => {
        this.onSubagentStop(payload);
      },
    );
    this.postToolUseDisposer = this.postToolUseRegistry.register((payload) => {
      this.onPostToolUse(payload);
    });
    this.userPromptExpansionDisposer =
      this.userPromptExpansionRegistry.register((payload) => {
        this.onUserPromptExpansion(payload);
      });
    this.logger.info('[skill-synthesis] trigger service started');
  }

  stop(): void {
    if (!this.started) return;
    this.subagentStopDisposer?.();
    this.postToolUseDisposer?.();
    this.userPromptExpansionDisposer?.();
    this.subagentStopDisposer = null;
    this.postToolUseDisposer = null;
    this.userPromptExpansionDisposer = null;
    this.started = false;
    this.logger.info('[skill-synthesis] trigger service stopped');
  }

  private onSubagentStop(payload: SubagentStopPayload): void {
    if (
      this.readSkillInvocationTelemetryEnabled() &&
      payload.agentType &&
      payload.subagentSessionId &&
      payload.transcriptPath &&
      payload.workspaceRoot
    ) {
      void this.recordInvocation({
        slug: payload.agentType,
        sessionId: payload.parentSessionId || payload.subagentSessionId,
        workspaceRoot: payload.workspaceRoot,
        isError: false,
        invokedAt: payload.timestamp,
        source: 'subagent',
        // The lane recorder writes this run as `subagentRunId(agentId)`
        // (`lane-outcome-recorder.service.ts`), so the bare agent id never
        // joined to its lane row and every subagent event stayed ungraded
        // (TASK_2026_2554). Use the one shared helper on both sides.
        runId: subagentRunId(payload.agentId),
        transcriptPath: payload.transcriptPath,
      });
    }
  }

  private onPostToolUse(payload: PostToolUsePayload): void {
    if (!this.readSkillInvocationTelemetryEnabled()) return;
    if (blankToUndefined(payload.sessionId) === undefined) return;
    if (payload.toolName === 'Skill') {
      const slug = this.extractSkillSlug(payload.toolInput);
      if (slug)
        void this.recordInvocation({
          slug,
          sessionId: payload.sessionId,
          workspaceRoot: payload.workspaceRoot,
          isError: !payload.success,
          invokedAt: payload.timestamp,
          source: 'tool-use',
          toolUseId: payload.toolUseId,
        });
    } else if (payload.toolName === 'Task') {
      const slug = this.extractSubagentType(payload.toolInput);
      if (slug)
        void this.recordInvocation({
          slug,
          sessionId: payload.sessionId,
          workspaceRoot: payload.workspaceRoot,
          isError: !payload.success,
          invokedAt: payload.timestamp,
          source: 'subagent',
          toolUseId: payload.toolUseId,
        });
    }
  }
  private onUserPromptExpansion(payload: UserPromptExpansionPayload): void {
    if (!this.readSkillInvocationTelemetryEnabled()) return;
    if (!payload.skillSlug || payload.skillSlug.length === 0) return;
    if (blankToUndefined(payload.sessionId) === undefined) return;
    void this.recordInvocation({
      slug: payload.skillSlug,
      sessionId: payload.sessionId,
      workspaceRoot: payload.workspaceRoot,
      isError: false,
      invokedAt: payload.timestamp,
      source:
        payload.expansionType === 'slash_command'
          ? 'slash-command'
          : 'prompt-expansion',
    });
  }

  private async recordInvocation(input: {
    slug: string;
    sessionId: string;
    workspaceRoot: string;
    isError: boolean;
    invokedAt: number;
    source: 'tool-use' | 'slash-command' | 'prompt-expansion' | 'subagent';
    runId?: string;
    /** The hook's `toolUseId`, forwarded so the recorder can key one exact call. */
    toolUseId?: string;
    /**
     * Subagent transcript path (SubagentStop only). When present, per-invocation
     * metrics + exact task_id are derived here â€” off the hot path. Extraction
     * failure never aborts the invocation record (metrics stay all-null).
     */
    transcriptPath?: string;
  }): Promise<void> {
    try {
      if (
        this.backgroundUse &&
        (await this.backgroundUse.isBackgroundUseOff(input.sessionId))
      ) {
        this.logger.debug('[skill-synthesis] skipped; background use is off', {
          sessionId: input.sessionId,
        });
        return;
      }
      let contextId: string | null = null;
      try {
        const { fp } = await deriveWorkspaceFingerprint(
          input.workspaceRoot,
          this.fs,
        );
        contextId = fp;
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          '[skill-synthesis] fingerprint failed for skill event',
          { source: input.source, error: message },
        );
      }

      let metrics: SubagentRunMetrics | null = null;
      let taskId: string | null = null;
      if (input.transcriptPath) {
        try {
          const extracted: ExtractedSubagentRun =
            await this.metricsExtractor.extract(input.transcriptPath);
          metrics = extracted.metrics;
          taskId = extracted.taskId;
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          this.logger.warn(
            '[skill-synthesis] subagent metrics extraction failed',
            { source: input.source, error: message },
          );
        }
      }

      this.recorder.recordSkillEvent({
        slug: input.slug,
        runId: input.runId ?? null,
        toolUseId: input.toolUseId ?? null,
        sessionId: input.sessionId,
        workspaceRoot: input.workspaceRoot,
        contextId,
        isError: input.isError,
        invokedAt: input.invokedAt,
        source: input.source,
        metrics,
        taskId,
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn('[skill-synthesis] recordInvocation failed', {
        source: input.source,
        error: message,
      });
    }
  }

  /**
   * The slug of a `Skill` tool call.
   *
   * The tool input is `{ skill, args? }`. It is NOT a slash command: reading
   * `command` here recorded nothing for the whole life of this hook, because
   * the key never exists. The memory curator registers on the same
   * `PostToolUseCallbackRegistry` and stores the unmodified payload, so
   * `observation_queue` holds the proof — every `tool_name = 'Skill'` row
   * carries `$.skill` and none carries `$.command` (TASK_2026_2554).
   *
   * `command` stays as a fallback for a host that still delivers the
   * slash-command form, and ONLY that branch strips a leading `/` and takes
   * the first word. A `skill` value is used as given, because a slug may
   * legitimately contain `:` (`plugin:skill`, `apps/web:deploy`).
   */
  private extractSkillSlug(toolInput: unknown): string | null {
    if (typeof toolInput !== 'object' || toolInput === null) return null;
    const { skill, command } = toolInput as {
      skill?: unknown;
      command?: unknown;
    };
    if (typeof skill === 'string') {
      const slug = skill.trim();
      return slug.length > 0 ? slug : null;
    }
    if (typeof command !== 'string') return null;
    const first = command.trim().split(/\s+/)[0] ?? '';
    const slug = first.startsWith('/') ? first.slice(1) : first;
    return slug.length > 0 ? slug : null;
  }

  private extractSubagentType(toolInput: unknown): string | null {
    if (
      typeof toolInput !== 'object' ||
      toolInput === null ||
      !('subagent_type' in toolInput)
    ) {
      return null;
    }
    const raw = (toolInput as { subagent_type?: unknown }).subagent_type;
    if (typeof raw !== 'string') return null;
    const slug = raw.trim();
    return slug.length > 0 ? slug : null;
  }

  private readSkillInvocationTelemetryEnabled(): boolean {
    const enabled = this.workspace.getConfiguration<boolean>(
      'ptah',
      'skills.telemetry.enabled',
      true,
    );
    return typeof enabled === 'boolean' ? enabled : true;
  }
}
