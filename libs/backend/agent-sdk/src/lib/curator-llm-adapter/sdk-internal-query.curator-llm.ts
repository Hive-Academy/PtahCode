import * as os from 'os';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import type {
  ICuratorLLM,
  CuratorCallOptions,
  CuratorExtraction,
  ExtractedMemoryDraft,
  ResolvedMemoryDraft,
} from '@ptah-extension/memory-contracts';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { IBackgroundTargetResolver } from '../auth/background-target-resolver.port';
import { BackgroundEligibilityService } from '../background-run/background-eligibility.service';
import {
  BackgroundRunError,
  isBackgroundRunError,
  type BackgroundRunErrorCause,
} from '../background-run/background-run.errors';
import type {
  BackgroundRunRequest,
  BackgroundRunResult,
  BackgroundRunTarget,
  IBackgroundModelRunner,
} from '../background-run/background-run.types';
import { SDK_TOKENS } from '../di/tokens';
import {
  MEMORY_CURATOR_QUERY_LANE,
  USER_ACTION_QUERY_LANE,
} from '../internal-query/internal-query-concurrency-gate';
import {
  buildExtractUserPrompt,
  EXTRACT_SYSTEM_PROMPT,
} from './extract-prompt';
import {
  ExtractedDraftSchema,
  ExtractedResponseSchema,
} from './extract.schema';
import {
  buildResolveUserPrompt,
  RESOLVE_SYSTEM_PROMPT,
} from './resolve-prompt';
import { ResolvedDraftSchema, ResolvedResponseSchema } from './resolve.schema';
import { CuratorLlmQueryError } from './curator-llm-query.error';
import type { ModelDispatchRoute } from './model-dispatch-provenance';

const CURATOR_MODEL_SECTION = 'ptah';
const CURATOR_MODEL_KEY = 'memory.curatorModel';
const CURATOR_PROVIDER_KEY = 'memory.curatorProvider';
// Bounds admission and native runs. The SDK query has its own queue timeout and turn ceiling.
const CURATOR_BACKGROUND_TIMEOUT_MS = 120_000;
const CURATOR_MAX_TOOL_EVENTS = 48;
/**
 * D-12: each native connection has one credential. A failed pin never moves to its
 * sibling, because the sibling bills another credential (CLI sign-in vs API key).
 */
const NATIVE_SIBLING: Readonly<Record<string, string>> = {
  'antigravity-cli': 'gemini-api',
  'gemini-api': 'antigravity-cli',
  'openai-codex': 'codex-api',
  'codex-api': 'openai-codex',
};

// Input schemas describe the JSON before the curator normalizes individual drafts.
const extractSchema = z.toJSONSchema(
  ExtractedResponseSchema.extend({
    memories: z.array(ExtractedDraftSchema),
  }),
  { io: 'input', unrepresentable: 'any' },
);
const resolveSchema = z.toJSONSchema(
  ResolvedResponseSchema.extend({
    memories: z.array(
      z.intersection(ExtractedDraftSchema, ResolvedDraftSchema),
    ),
  }),
  { io: 'input', unrepresentable: 'any' },
);

const CALLS = {
  extract: { systemPrompt: EXTRACT_SYSTEM_PROMPT, outputSchema: extractSchema },
  resolve: { systemPrompt: RESOLVE_SYSTEM_PROMPT, outputSchema: resolveSchema },
} as const;

type CallKind = keyof typeof CALLS;
type Stalled = Extract<CuratorExtraction, { status: 'stalled' }> & {
  readonly reasonKey: BackgroundRunErrorCause;
  readonly retryAfterMs?: number;
};
type NoOutput = Extract<CuratorExtraction, { status: 'no-output' }>;
type CuratorQueryOutcome =
  | Stalled
  | NoOutput
  | {
      readonly status: 'answered';
      readonly json: unknown;
      readonly runtime: BackgroundRunResult['runtime'];
      readonly toolCalls: BackgroundRunResult['toolCalls'];
    };

/** Keep the SDK model as a tier alias so its one-shot resolver applies the selected auth environment. */
export const CURATOR_DEFAULT_MODEL_TIER = 'haiku';
export const CURATOR_MAX_TURNS = 6;

@injectable()
export class SdkInternalQueryCuratorLlm implements ICuratorLLM {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER)
    private readonly runner: IBackgroundModelRunner,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspace: IWorkspaceProvider,
    @inject(SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER)
    private readonly targetResolver: Pick<
      IBackgroundTargetResolver,
      'resolveTarget' | 'resolveFallbackTarget'
    >,
    @inject(BackgroundEligibilityService)
    private readonly eligibility: Pick<
      BackgroundEligibilityService,
      'decideCell'
    >,
  ) {}

  async extract(
    transcript: string,
    signal?: AbortSignal,
    options: CuratorCallOptions = {},
  ): Promise<CuratorExtraction> {
    const outcome = await this.runQuery(
      'extract',
      buildExtractUserPrompt(transcript),
      signal,
      options,
    );
    if (outcome.status !== 'answered') return outcome;

    const drafts = this.parseDrafts(outcome.json, outcome.runtime);
    return drafts === null
      ? this.noOutput(outcome.toolCalls)
      : { status: 'extracted', drafts };
  }

  async resolve(
    drafts: readonly ExtractedMemoryDraft[],
    related: readonly { id: string; subject: string | null; content: string }[],
    signal?: AbortSignal,
    options: CuratorCallOptions = {},
  ): Promise<readonly ResolvedMemoryDraft[]> {
    if (drafts.length === 0) return [];
    if (related.length === 0)
      return drafts.map((draft) => ({ ...draft, mergeTargetId: null }));

    const outcome = await this.runQuery(
      'resolve',
      buildResolveUserPrompt(drafts, related),
      signal,
      options,
    );
    return outcome.status === 'answered'
      ? this.parseResolved(outcome.json, drafts)
      : drafts.map((draft) => ({ ...draft, mergeTargetId: null }));
  }

  private configuredModel(): string {
    try {
      const model = this.workspace.getConfiguration<string>(
        CURATOR_MODEL_SECTION,
        CURATOR_MODEL_KEY,
        '',
      );
      return typeof model === 'string' ? model.trim() : '';
    } catch {
      // degradation-audit: reported - logged below; the run continues on the provider default.
      this.logger.warn(
        '[memory-curator] curator model resolution failed; using the provider default',
      );
      return '';
    }
  }

  private async runQuery(
    callKind: CallKind,
    prompt: string,
    signal: AbortSignal = new AbortController().signal,
    options: CuratorCallOptions,
  ): Promise<CuratorQueryOutcome> {
    let providerId: string;
    try {
      const pin = this.workspace.getConfiguration<string>(
        CURATOR_MODEL_SECTION,
        CURATOR_PROVIDER_KEY,
        '',
      );
      providerId = typeof pin === 'string' ? pin.trim() : '';
    } catch {
      throw new CuratorLlmQueryError(
        'The memory curator could not read its provider setting.',
      );
    }
    const model = this.configuredModel();
    const root = options.workspaceRoot;
    const workspaceRoot = typeof root === 'string' && root.trim() ? root : '';
    const lane =
      options.userInitiated === true
        ? USER_ACTION_QUERY_LANE
        : MEMORY_CURATOR_QUERY_LANE;
    const request = {
      role: 'memory-curator',
      scope: 'mainAgent',
      providerId,
      model,
      workspaceRoot,
      cwd: workspaceRoot || os.homedir(),
      prompt,
      ...CALLS[callKind],
      // Curation works only from the text in the prompt.
      toolPolicy: 'none',
      ptahMcp: 'off',
      maxTurns: CURATOR_MAX_TURNS,
      timeoutMs: CURATOR_BACKGROUND_TIMEOUT_MS,
      maxToolEvents: CURATOR_MAX_TOOL_EVENTS,
      maxCorrections: 0,
      signal,
      lane,
      ...(options.governorAdmitted === true && options.userInitiated !== true
        ? { governorAdmitted: true }
        : {}),
    } satisfies BackgroundRunRequest;

    let originalPin: string | undefined;
    let result: BackgroundRunResult;
    try {
      try {
        result = await this.dispatch(request, null);
      } catch (error) {
        if (
          !providerId ||
          !isBackgroundRunError(error) ||
          error.cause !== 'auth' ||
          error.code === 'active-provider-changed'
        )
          throw error;
        originalPin = providerId;
        try {
          result = await this.dispatch(
            { ...request, providerId: '', model: '' },
            providerId,
          );
        } catch (fallbackError) {
          if (
            isBackgroundRunError(fallbackError) &&
            (fallbackError.cause === 'cancelled' ||
              fallbackError.code === 'queue-slot-timeout' ||
              fallbackError.code === 'sdk-query-failed')
          ) {
            throw fallbackError;
          }
          throw new BackgroundRunError('auth', {
            providerId,
            code: error.code,
            jobId: error.jobId,
          });
        }
      }
    } catch (error) {
      return this.failure(error, callKind, originalPin);
    }

    const { target, toolCalls, text } = result;
    if (result.hitTurnCeiling) {
      this.logger.warn(
        '[memory-curator] curator run stopped at its turn ceiling; the model had more tool work queued than the budget allows',
        {
          maxTurns: request.maxTurns,
          toolUses: toolCalls.length,
          toolNames: [
            ...new Set(toolCalls.map(({ name }) => name).filter(Boolean)),
          ],
        },
      );
    }
    this.logger.debug('[memory-curator] background query completed', {
      callKind,
      originalPin,
      target,
      confirmedProvider: result.providerId,
      confirmedModel: result.model,
      modelConfirmation: result.modelConfirmation,
    });

    const { runtime } = result;
    const json = runtime === 'claude-sdk' ? undefined : result.json;
    return json !== undefined || text.length
      ? {
          status: 'answered',
          json: json === undefined ? this.extractJsonObject(text) : json,
          runtime,
          toolCalls,
        }
      : this.noOutput(toolCalls);
  }

  private dispatch(
    request: BackgroundRunRequest & { readonly lane: string },
    /** The failed pin when this is the fallback run; null for the first run. */
    fallbackFrom: string | null,
  ): Promise<BackgroundRunResult> {
    const fallback = fallbackFrom !== null;
    // Only this job sees these options. The router reads them after its resolution callback.
    const launch = {
      ...request,
      outputSchema: request.outputSchema,
      dispatch: undefined as ModelDispatchRoute | undefined,
    };
    return this.runner.runWithResolution(launch, async (signal) => {
      const target = fallback
        ? await this.resolveFallback(request, fallbackFrom, signal)
        : await this.targetResolver.resolveTarget(request, signal);

      if (target.runtime !== 'claude-sdk') return target;

      // The SDK's existing text response and provenance are part of its curator config.
      launch.outputSchema = undefined;
      const route = {
        component: 'memory-curator',
        laneId: request.lane,
      } as const;
      launch.dispatch = target.auth
        ? {
            ...route,
            providerSource: 'override',
            overrideProviderId: target.providerId,
          }
        : { ...route, providerSource: 'ride-active' };
      if (fallback) return target;

      const model = request.model || CURATOR_DEFAULT_MODEL_TIER;
      const modelSource = request.model ? 'pinned' : 'tier';
      return model === target.model && modelSource === target.modelSource
        ? target
        : Object.freeze({ ...target, model, modelSource });
    });
  }

  private async resolveFallback(
    request: BackgroundRunRequest,
    pinnedProviderId: string,
    signal: AbortSignal,
  ): Promise<BackgroundRunTarget> {
    const target = await this.targetResolver.resolveFallbackTarget(
      request.role,
      request.workspaceRoot,
      signal,
    );
    signal.throwIfAborted();
    // The caller reports the original pinned auth failure for this refusal.
    if (NATIVE_SIBLING[pinnedProviderId] === target.providerId) {
      throw new BackgroundRunError('auth', { providerId: pinnedProviderId });
    }
    const admission = await this.eligibility.decideCell(
      'memory-curator',
      target.providerId,
      {
        workspaceRoot: request.workspaceRoot,
        signal,
      },
    );
    // Admission permits only authenticated and checked-on-open providers. The latter
    // carries this disclosure on every dispatchable decision.
    if (
      !admission.dispatchable ||
      admission.disclosures.includes('checked-on-open')
    ) {
      throw new BackgroundRunError('auth', { providerId: target.providerId });
    }
    return target;
  }

  private failure(
    error: unknown,
    callKind: CallKind,
    originalPin?: string,
  ): CuratorQueryOutcome {
    if (!isBackgroundRunError(error) || error.code === 'sdk-query-failed') {
      throw new CuratorLlmQueryError(
        'The memory curator could not complete its language-model query.',
      );
    }
    const { cause, providerId, retryAfterMs } = error;
    if (cause === 'cancelled')
      throw new DOMException('Memory curation was cancelled.', 'AbortError');
    if (error.code === 'queue-slot-timeout') {
      // CuratorWindowRunner recognizes this name in the error chain across package boundaries.
      const queueTimeout = new Error(
        'Internal query timed out waiting for a concurrency slot.',
      );
      queueTimeout.name = 'InternalQueryQueueTimeoutError';
      throw new CuratorLlmQueryError(
        'The memory curator could not complete its language-model query.',
        {
          cause: queueTimeout,
        },
      );
    }
    if (cause === 'bad-output') return this.noOutput([]);

    this.logger.warn('[memory-curator] background query stalled', {
      callKind,
      originalPin,
      providerId,
      reasonKey: cause,
      retryAfterMs,
      code: error.code,
    });
    const stalled = {
      status: 'stalled',
      providerId,
      reasonKey: cause,
    } as const;
    switch (cause) {
      case 'quota':
        return { ...stalled, reason: 'provider-cooling-down', retryAfterMs };
      case 'auth':
      case 'timeout':
      case 'unreachable':
        return { ...stalled, reason: 'provider-unreachable' };
      case 'not-installed':
      case 'unsupported-on-host':
      case 'deferred-provider':
      case 'role-exception':
      case 'phase-not-shipped':
      case 'model-unavailable':
        return { ...stalled, reason: 'provider-unsupported' };
    }
  }

  private noOutput(toolCalls: BackgroundRunResult['toolCalls']): NoOutput {
    const toolNames = [
      ...new Set(toolCalls.map(({ name }) => name).filter(Boolean)),
    ];
    if (toolCalls.length) {
      this.logger.info(
        '[memory-curator] curator pass worked through tools and returned no usable JSON',
        {
          toolUses: toolCalls.length,
          toolNames,
        },
      );
    } else {
      this.logger.warn('[memory-curator] curator pass produced no usable JSON');
    }
    return { status: 'no-output', usedTools: toolCalls.length > 0, toolNames };
  }

  private parseDrafts(
    json: unknown,
    runtime: BackgroundRunResult['runtime'],
  ): readonly ExtractedMemoryDraft[] | null {
    if (!json || typeof json !== 'object' || !('memories' in json)) return null;
    const env = ExtractedResponseSchema.safeParse(json);
    if (!env.success) return null;
    const out: ExtractedMemoryDraft[] = [];
    for (const item of env.data.memories) {
      const parsed = ExtractedDraftSchema.safeParse(item);
      if (parsed.success && parsed.data) out.push(parsed.data);
    }
    return runtime !== 'claude-sdk' &&
      env.data.memories.length > 0 &&
      out.length === 0
      ? null
      : out;
  }

  private parseResolved(
    json: unknown,
    fallback: readonly ExtractedMemoryDraft[],
  ): readonly ResolvedMemoryDraft[] {
    if (!json) return fallback.map((d) => ({ ...d, mergeTargetId: null }));
    const env = ResolvedResponseSchema.safeParse(json);
    if (!env.success)
      return fallback.map((d) => ({ ...d, mergeTargetId: null }));
    const out: ResolvedMemoryDraft[] = [];
    for (const item of env.data.memories) {
      const parsed = ResolvedDraftSchema.safeParse(item);
      if (!parsed.success) continue;
      const draft = parsed.data;
      if (draft) out.push(draft);
    }
    return out.length > 0
      ? out
      : fallback.map((d) => ({ ...d, mergeTargetId: null }));
  }

  private extractJsonObject(text: string): unknown | null {
    if (!text) return null;
    const start = text.indexOf('{');
    if (start < 0) return null;
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          const slice = text.slice(start, i + 1);
          try {
            return JSON.parse(slice);
          } catch {
            // degradation-audit: optional-capability - brace scanning over LLM
            // prose is a probe; a slice that does not parse is not the JSON
            // object, and null means "no JSON here" for the caller's fallback.
            return null;
          }
        }
      }
    }
    return null;
  }
}
