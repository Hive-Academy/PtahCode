/**
 * Cursor CLI Adapter
 *
 * Runs in-process via the official `@cursor/sdk` (Agent.create → send →
 * run.stream()) instead of spawning the `cursor-agent` binary. Uses a
 * cached dynamic ESM import and a typed SDKMessage
 * event loop, AbortSignal → run.cancel().
 *
 * Auth: requires a Cursor API key. Resolved from CURSOR_API_KEY, falling back
 * to the injected resolver (backed by AuthSecretsService's provider secret for
 * `cursor`). Detection is gated on key presence — without a key the adapter
 * reports not-installed so Cursor does not surface as an available CLI agent.
 *
 * MCP: configured inline via the SDK's `mcpServers` option (no .cursor/mcp.json
 * file writes). Session resume: Agent.resume(agentId).
 */
import type {
  CliDetectionResult,
  CliOutputSegment,
  LaneTurnContent,
  LaneTurnSettings,
} from '@ptah-extension/shared';
import {
  completedTurnTelemetry,
  redactDesktopToolInput,
  turnIdentity,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  LaneTurnSettingRefusal,
  type CliAdapterManifest,
  type CliAdapter,
  type CliCommandOptions,
  type CliModelInfo,
  type ContinuationOutcome,
  type LaneTurnOptionsCatalog,
  type LaneTurnSettingsResult,
  type SdkHandle,
} from './cli-adapter.interface';
import { bestMessagingCapability } from './cli-adapter.interface';
import { validateLaneSpawnPolicy } from '../lane-spawn-policy';
import {
  stripAnsiCodes,
  buildTaskPrompt,
  createBufferedEmitter,
  fullPromptPreambles,
  type ResumeDeliveredPreambles,
} from './cli-adapter.utils';
import { ptahMcpServerUrl } from './ptah-mcp-url';
import { summarizeCliSdkError, redactSecrets } from './sdk-error-summary';

/**
 * Minimal local types for the dynamically imported `@cursor/sdk` package.
 * These mirror the actual SDK exports (v1.0.13) but avoid importing the
 * ESM module at module-evaluation time.
 */
interface CursorModelSelection {
  id: string;
  params?: Array<{ id: string; value: string }>;
}

interface CursorMcpServerConfig {
  type?: 'http' | 'sse';
  url: string;
  headers?: Record<string, string>;
}

/** `SettingSource` from `@cursor/sdk` (`dist/esm/agent/options.d.ts`). */
type CursorSettingSource =
  'project' | 'user' | 'team' | 'mdm' | 'plugins' | 'all';

interface CursorAgentOptions {
  apiKey?: string;
  model?: CursorModelSelection;
  local?: {
    cwd?: string;
    settingSources?: CursorSettingSource[];
    sandboxOptions?: { enabled: boolean };
  };
  mode?: 'agent' | 'plan';
  mcpServers?: Record<string, CursorMcpServerConfig>;
}

interface CursorTextBlock {
  type: 'text';
  text: string;
}
interface CursorToolUseBlock {
  type: 'tool_use';
  id: string;
  name: string;
  input: unknown;
}

/** SDKMessage union from @cursor/sdk (see dist/esm/messages.d.ts). */
type CursorSdkMessage =
  | {
      type: 'system';
      subtype?: 'init';
      model?: CursorModelSelection;
      tools?: string[];
    }
  | { type: 'user' }
  | {
      type: 'assistant';
      message: {
        role: 'assistant';
        content: Array<CursorTextBlock | CursorToolUseBlock>;
      };
    }
  | {
      type: 'tool_call';
      call_id: string;
      name: string;
      status: 'running' | 'completed' | 'error';
      args?: unknown;
      result?: unknown;
    }
  | { type: 'thinking'; text: string; thinking_duration_ms?: number }
  | {
      type: 'status';
      status:
        'CREATING' | 'RUNNING' | 'FINISHED' | 'ERROR' | 'CANCELLED' | 'EXPIRED';
      message?: string;
    }
  | { type: 'request'; request_id: string }
  | { type: 'task'; status?: string; text?: string }
  | {
      type: 'usage';
      agent_id: string;
      run_id: string;
      usage: {
        inputTokens: number;
        outputTokens: number;
        cacheReadTokens: number;
        cacheWriteTokens: number;
        totalTokens: number;
      };
    };

interface CursorRun {
  readonly id: string;
  readonly agentId: string;
  stream(): AsyncGenerator<CursorSdkMessage, void>;
  wait(): Promise<{
    usage?: Extract<CursorSdkMessage, { type: 'usage' }>['usage'];
    model?: CursorModelSelection;
  }>;
  readonly usage?: Extract<CursorSdkMessage, { type: 'usage' }>['usage'];
  cancel(): Promise<void>;
}

/** `@cursor/sdk` `SDKUserMessage`: text plus inline images (`options.d.ts`). */
interface CursorUserMessage {
  readonly text: string;
  readonly images?: readonly {
    readonly data: string;
    readonly mimeType: string;
  }[];
}

interface CursorSdkAgent {
  readonly agentId: string;
  /** A8: `send({ model })` overrides the agent's model for this send (`agent.d.ts` SendOptions). */
  send(
    message: string | CursorUserMessage,
    options?: { readonly model?: CursorModelSelection },
  ): Promise<CursorRun>;
  close(): void;
}

interface CursorSdkModule {
  Agent: {
    create(options: CursorAgentOptions): Promise<CursorSdkAgent>;
    resume(
      agentId: string,
      options?: Partial<CursorAgentOptions>,
    ): Promise<CursorSdkAgent>;
  };
  Cursor: {
    models: {
      list(options?: {
        apiKey?: string;
      }): Promise<Array<{ id: string; displayName?: string }>>;
    };
  };
}

/**
 * Default Cursor model id used when the caller does not specify one.
 * Local agents require an explicit model selection.
 */
const DEFAULT_CURSOR_MODEL = 'composer-2.5';
/** Bound on the Cursor model list read by `applyTurnSettings` (m3), as Grok's 8 s. */
const CURSOR_MODELS_TIMEOUT_MS = 8_000;

/**
 * Cached successful import of the ESM-only @cursor/sdk package.
 * Only successful imports are cached so a transient failure can be retried.
 * The string literal in import() lets esbuild statically bundle the package.
 */
let cursorSdkModule: CursorSdkModule | null = null;

async function getCursorSdk(): Promise<CursorSdkModule> {
  if (cursorSdkModule) {
    return cursorSdkModule;
  }
  const mod = (await import('@cursor/sdk')) as unknown as CursorSdkModule;
  cursorSdkModule = mod;
  return mod;
}

/**
 * Redact every text field of a stream segment: `content`, `toolArgs`, and the
 * raw `toolInput`. The input is round-tripped through JSON only when its JSON
 * text contains a secret; a value that cannot be serialised is dropped rather
 * than emitted unchecked (the redacted `toolArgs` preview still renders).
 */
function redactSegment(
  value: CliOutputSegment,
  secrets: readonly string[],
): CliOutputSegment {
  if (!secrets.some((secret) => secret.trim().length > 0)) return value;
  const redacted: CliOutputSegment = {
    ...value,
    content: redactSecrets(value.content, secrets),
    ...(value.toolArgs === undefined
      ? {}
      : { toolArgs: redactSecrets(value.toolArgs, secrets) }),
  };
  if (value.toolInput === undefined) return redacted;
  try {
    const json = JSON.stringify(value.toolInput);
    const clean = redactSecrets(json, secrets);
    return clean === json
      ? redacted
      : {
          ...redacted,
          toolInput: JSON.parse(clean) as Record<string, unknown>,
        };
  } catch {
    // Not serialisable, so it cannot be checked: drop it instead of leaking it.
    return { ...redacted, toolInput: undefined };
  }
}

export class CursorCliAdapter implements CliAdapter {
  readonly name = 'cursor' as const;
  readonly displayName = 'Cursor';
  readonly roleChannel = 'task-prompt' as const;
  /** MCP is configured inline via the SDK's mcpServers option. */
  readonly supportsMcp = true;

  /**
   * @param logger - Optional; when supplied it receives the FULL SDK rejection
   *   text, which the stream deliberately no longer carries.
   * @param resolveApiKey - Async source for the provider secret, supplied by
   *   the owner (CliDetectionService wires it to AuthSecretsService's
   *   `getProviderKey('cursor')`). The key is never read from disk here.
   */
  constructor(
    private readonly logger?: Logger,
    private readonly resolveApiKey?: () => Promise<string | undefined>,
  ) {}

  /**
   * Resolve the Cursor API key.
   *
   * Order: CURSOR_API_KEY env var, then the injected resolver's secret.
   * Resolved lazily (per call) so changes applied after construction are
   * honoured. A resolver failure is
   * the ordinary "not configured" state: the fixed-text log line deliberately
   * carries no error detail, which may embed secret material.
   */
  private async resolveCursorApiKey(): Promise<string | undefined> {
    const envKey = process.env['CURSOR_API_KEY'];
    if (envKey && envKey.trim()) {
      return envKey.trim();
    }
    try {
      const key = this.resolveApiKey ? await this.resolveApiKey() : undefined;
      return key && key.trim() ? key.trim() : undefined;
    } catch {
      // degradation-audit: optional-capability - resolver failure means no key configured; error detail may contain secrets.
      this.logger?.debug(
        '[CursorCliAdapter] Cursor API key resolver failed; treating as no key',
      );
      return undefined;
    }
  }

  /**
   * Detect Cursor availability. The SDK is bundled, so availability is gated
   * on API key presence rather than a binary on PATH.
   */
  async detect(): Promise<CliDetectionResult> {
    const apiKey = await this.resolveCursorApiKey();
    if (!apiKey) {
      return {
        cli: 'cursor',
        installed: false,
        messagingMode: bestMessagingCapability(this.capabilities()),
      };
    }
    return {
      cli: 'cursor',
      installed: true,
      version: 'sdk',
      messagingMode: bestMessagingCapability(this.capabilities()),
    };
  }

  /**
   * Confirm a Cursor API key is available. Used by CliDetectionService at
   * startup to prime detection. Returns true when a key is resolvable.
   */
  async ensureTokensFresh(): Promise<boolean> {
    return (await this.resolveCursorApiKey()) !== undefined;
  }

  /**
   * `@cursor/sdk` rejects a concurrent `send` on a busy agent, so there is no
   * mid-turn steer — but the run is cancellable without ending the agent, which
   * makes interrupt-then-resume on the SAME agent id the best mechanism here.
   */
  capabilities(): CliAdapterManifest {
    const unverified = (reason: string) => ({
      state: 'unsupported' as const,
      reason,
      networkModes: [],
    });
    return {
      messaging: {
        steer: {
          state: 'unsupported',
          reason: 'Cursor SDK has no live steer channel.',
        },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: unverified(
          'Cursor SDK plan mode has no local no-mutation proof.',
        ),
        ask: unverified('Cursor SDK exposes no verified ask policy binding.'),
        'auto-edit': unverified(
          'Cursor SDK exposes no verified scoped edit policy binding.',
        ),
        yolo: {
          state: 'supported',
          nativeMode: 'agent with sandbox disabled',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: {
          state: 'unsupported',
          reason: 'No verified general network sandbox exists.',
        },
      },
      limitReader: {
        state: 'no-reliable-source',
        reason: 'No reliable noninteractive limit source exists.',
      },
      mcp: { state: 'supported' },
      turnInput: {
        // Per send (A8): the agent and its session stay; the next send carries the model.
        model: { state: 'supported', appliesAt: 'next-turn' },
        effort: {
          state: 'unsupported',
          reason: 'Cursor model effort parameters are not known to Ptah.',
        },
        images: { state: 'supported', onSteer: false },
        files: {
          state: 'unsupported',
          reason: 'Cursor lanes take no attached files per turn.',
        },
        commands: {
          state: 'unsupported',
          reason: 'Cursor lanes take no slash commands.',
        },
        skills: {
          state: 'unsupported',
          reason: 'Cursor lanes do not expose skills to the composer.',
        },
      },
      usage: {
        timing: 'turn-end',
        reason: 'Cursor reports usage once, when the turn ends.',
      },
      prompts: {
        approvals: {
          state: 'unsupported',
          reason: 'Cursor SDK exposes no verified ask policy binding.',
        },
        questions: {
          state: 'unsupported',
          reason: 'Cursor SDK lane questions do not reach Ptah.',
        },
      },
    };
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw);
  }

  laneEfforts(): readonly string[] {
    return [];
  }

  /**
   * List models available to the authenticated key via Cursor.models.list(),
   * the only source. No key means the lane is not configured and lists
   * nothing. A failed request throws a redacted error; callers report it and
   * omit the CLI (`CliDetectionService.listModelsForAll`).
   */
  async listModels(): Promise<CliModelInfo[]> {
    const apiKey = await this.resolveCursorApiKey();
    if (!apiKey) {
      this.logger?.debug(
        '[CursorCliAdapter] No Cursor API key; the lane is not configured and lists no models',
      );
      return [];
    }
    let models: Array<{ id: string; displayName?: string }>;
    try {
      const sdk = await getCursorSdk();
      models = await sdk.Cursor.models.list({ apiKey });
    } catch (error: unknown) {
      this.logger?.debug('[CursorCliAdapter] Cursor models.list() failed', {
        error: redactSecrets(
          error instanceof Error ? error.message : String(error),
          [apiKey],
        ),
      });
      // No `cause`: the SDK error may carry the key; its redacted text is logged above.
      throw new Error('Cursor models.list() failed');
    }
    const mapped = models
      .filter((m) => typeof m.id === 'string' && m.id.length > 0)
      .map((m) => ({ id: m.id, name: m.displayName ?? m.id }));
    if (mapped.length === 0) {
      this.logger?.warn(
        '[CursorCliAdapter] Cursor models.list() returned no models',
      );
    }
    return mapped;
  }

  /**
   * Run task via the Cursor SDK.
   *
   * Creates (or resumes) a local agent, sends the prompt, and iterates the
   * run's typed SDKMessage stream. Abort cancels the in-flight run.
   */
  async runSdk(options: CliCommandOptions): Promise<SdkHandle> {
    validateLaneSpawnPolicy(this.name, this.capabilities(), options);
    // This handle has no record of what an external resumed thread received.
    const taskPrompt = buildTaskPrompt(
      { ...options, lanePolicyDelivery: 'task-prompt' },
      this.name,
    );
    const firstTurnPreambles: ResumeDeliveredPreambles = fullPromptPreambles({
      ...options,
      lanePolicyDelivery: 'task-prompt',
    });
    const abortController = new AbortController();
    let capturedAgentId: string | undefined;
    let activeRun: CursorRun | undefined;
    let activeTurn: Promise<number> | undefined;
    let agent: CursorSdkAgent | undefined;
    // Secrets redacted from every error path in this handle's scope. Set by
    // the turn that resolved the key, so `interrupt` — which runs outside the
    // turn — still redacts with the same value (551).
    let secretRedactions: readonly string[] = [];

    const output = createBufferedEmitter<string>();
    const segment = createBufferedEmitter<CliOutputSegment>();
    // Streamed run text (status errors, thinking, tool calls and results,
    // assistant text) gets the same redaction as the error paths: the SDK that
    // echoes the request in a rejection can echo it in a stream message too.
    const emitStreamOutput = (data: string): void =>
      output.emit(redactSecrets(data, secretRedactions));
    const emitStreamSegment = (value: CliOutputSegment): void =>
      segment.emit(redactSegment(value, secretRedactions));

    const onAbort = (): void => {
      if (activeRun) {
        // degradation-audit: optional-capability - abort is best-effort
        // cancellation cleanup; the run is being torn down regardless, so a
        // failed cancel request has nothing left for the caller to act on.
        void activeRun.cancel().catch(() => {
          /* non-fatal */
        });
      }
      if (agent) {
        agent.close();
      }
    };
    abortController.signal.addEventListener('abort', onAbort);

    /** Model the next send carries (`applyTurnSettings`, per send). */
    let sendModel: string | undefined;
    /** True once the first send started; later turns are not a launch. */
    let launched = false;
    /** The launch refusal, reported as it is rather than as an SDK error. */
    let launchRefusal: unknown;
    const checkLaunch = (): void => {
      try {
        options.checkLaunch?.();
      } catch (error: unknown) {
        launchRefusal = error;
        throw error;
      }
    };
    const runTurn = async (
      prompt: string,
      images: LaneTurnContent['images'] = [],
    ): Promise<number> => {
      const apiKey = await this.resolveCursorApiKey();
      if (abortController.signal.aborted) {
        return 1;
      }
      if (!apiKey) {
        const msg =
          'Cursor API key not found. Set CURSOR_API_KEY or save the key in Ptah settings (stored in the secrets store).';
        output.emit(`\n[Cursor SDK Error] ${msg}\n`);
        segment.emit({ type: 'error', content: msg });
        return 1;
      }
      secretRedactions = [apiKey];

      try {
        if (!agent) {
          const sdk = await getCursorSdk();
          const agentOptions: CursorAgentOptions = {
            apiKey,
            model: { id: options.model ?? DEFAULT_CURSOR_MODEL },
            local: {
              cwd: options.workingDirectory,
              // No ambient Cursor settings layers: the SDK then loads no
              // project or user `.cursor/mcp.json` and no plugin MCP, so the
              // lane sees only the inline `ptah` server, whose gateway serves
              // the user's enabled servers (TASK_2026_979 A5). `[]` is the SDK
              // default today; it is explicit so a default change cannot
              // bring duplicate servers back.
              settingSources: [],
              ...(options.permission === 'yolo'
                ? { sandboxOptions: { enabled: false } }
                : {}),
            },
            ...(options.permission === 'yolo'
              ? { mode: 'agent' as const }
              : {}),
          };
          if (options.mcpPort && options.mcpToken) {
            agentOptions.mcpServers = {
              ptah: {
                type: 'http',
                // Scoped to the spawn's working directory so the server
                // attributes this agent's calls to the right workspace
                // (TASK_2026_364).
                url: ptahMcpServerUrl(
                  options.mcpPort,
                  options.workingDirectory,
                  options.agentId,
                ),
                headers: { Authorization: `Bearer ${options.mcpToken}` },
              },
            };
          }

          // The key read and the SDK load awaited after runSdk returned.
          if (!launched) checkLaunch();
          agent = options.resumeSessionId
            ? await sdk.Agent.resume(options.resumeSessionId, agentOptions)
            : await sdk.Agent.create(agentOptions);
          capturedAgentId = agent.agentId;
        }

        if (abortController.signal.aborted) {
          agent.close();
          return 1;
        }

        if (!launched) {
          // Agent creation awaited after the check above.
          try {
            checkLaunch();
          } catch (error: unknown) {
            agent.close();
            agent = undefined;
            throw error;
          }
          launched = true;
        } else {
          // A later turn awaited the key read above: a grant that began
          // meanwhile refuses the send. The agent stays open.
          checkLaunch();
        }
        const run = await agent.send(
          images.length > 0
            ? {
                text: prompt,
                images: images.map((image) => ({
                  data: image.data,
                  mimeType: image.mediaType,
                })),
              }
            : prompt,
          ...(sendModel ? [{ model: { id: sendModel } }] : []),
        );
        activeRun = run;

        const textTracker = { last: '' };
        const seenToolCalls = new Set<string>();
        let reportedModel = 'cursor/unknown';
        let latestUsage:
          Extract<CursorSdkMessage, { type: 'usage' }> | undefined;

        for await (const message of run.stream()) {
          if (abortController.signal.aborted) {
            return 1;
          }
          if (message.type === 'system' && message.model?.id)
            reportedModel = message.model.id;
          if (message.type === 'usage') {
            latestUsage = message;
            continue;
          }
          this.handleMessage(
            message,
            emitStreamOutput,
            emitStreamSegment,
            textTracker,
            seenToolCalls,
          );
        }

        if (!abortController.signal.aborted) {
          let settled: Awaited<ReturnType<typeof run.wait>> | undefined;
          try {
            settled = await run.wait();
          } catch {
            // degradation-audit: optional-capability - the completed stream already has usage;
            // a failed SDK wait cannot invalidate a completed turn.
            this.logger?.warn(
              '[CursorCliAdapter] run.wait failed after stream completion',
            );
          }
          const usage = latestUsage?.usage ?? settled?.usage ?? run.usage;
          reportedModel = settled?.model?.id ?? reportedModel;
          emitStreamSegment({
            type: 'info',
            content: usage
              ? 'Cursor turn usage.'
              : 'Cursor turn telemetry unavailable.',
            ...(usage
              ? {
                  usageScope: 'turn' as const,
                  usage: {
                    model: reportedModel,
                    inputTokens: usage.inputTokens,
                    outputTokens: usage.outputTokens,
                    cacheReadTokens: usage.cacheReadTokens,
                    cacheWriteTokens: usage.cacheWriteTokens,
                    totalTokens: usage.totalTokens,
                  },
                }
              : {}),
            turnTelemetry: completedTurnTelemetry({
              ...turnIdentity({
                provider: 'cursor',
                turnId: latestUsage?.run_id ?? run.id,
                modelId: reportedModel,
                source: 'sdk',
              }),
              usage,
            }),
          });
        }

        return abortController.signal.aborted ? 1 : 0;
      } catch (error: unknown) {
        if (abortController.signal.aborted) {
          return 1;
        }
        if (launchRefusal !== undefined && error === launchRefusal) {
          // A later turn ran nothing: `done` rejects with the refusal so the
          // manager puts the message back, as it does for the other lanes.
          if (launched) throw error;
          const message =
            error instanceof Error ? error.message : String(error);
          output.emit(`\n${message}\n`);
          segment.emit({ type: 'error', content: message });
          return 1;
        }
        // 551: the SDK error text can echo the request and carry the key, so
        // the log detail and the streamed summary both get the redacted text.
        const errorMessage = redactSecrets(
          error instanceof Error ? error.message : String(error),
          secretRedactions,
        );
        this.logger?.error('[CursorCliAdapter] SDK run failed', {
          detail: errorMessage,
        });
        const summary = summarizeCliSdkError(error, 'Cursor', secretRedactions);
        output.emit(`\n${summary}\n`);
        segment.emit({ type: 'error', content: summary });
        return 1;
      }
    };

    /**
     * Start a turn and keep a handle on it, so `interrupt` can wait for the
     * stream consumer to unwind before the caller resumes on the same agent.
     */
    const startTurn = (
      prompt: string,
      images?: LaneTurnContent['images'],
    ): Promise<number> => {
      const turn = runTurn(prompt, images);
      activeTurn = turn;
      const clearSlots = (): void => {
        // Only the newest turn clears the slots — an older turn settling after
        // a follow-up already started must not erase the live run.
        if (activeTurn === turn) {
          activeTurn = undefined;
          activeRun = undefined;
        }
      };
      // The caller owns a rejection of `turn`; this branch must not add one.
      turn.then(clearSlots, clearSlots);
      return turn;
    };

    /**
     * Cancel the CURRENT run only. The `agent` object stays open and its
     * `agentId` stays addressable, so `continue` lands the follow-up on the same
     * agent and session. Deliberately touches neither `abortController` nor
     * `agent.close()` — that is the whole-agent abort path above, and racing it
     * would end the session this is trying to preserve.
     */
    const interrupt = async (): Promise<void> => {
      const run = activeRun;
      if (!run) {
        // Nothing in flight: the caller falls through to a next-turn delivery,
        // which is the honest outcome rather than a fabricated interrupt.
        return;
      }
      activeRun = undefined;
      const turn = activeTurn;
      try {
        await run.cancel();
      } catch (error: unknown) {
        // 551: cancel failures can echo the request and carry the key. The
        // logged detail and the rethrown message both carry the redacted
        // text; a fresh Error also keeps the leaked text out of the stack.
        const detail = redactSecrets(
          error instanceof Error ? error.message : String(error),
          secretRedactions,
        );
        this.logger?.error('[CursorCliAdapter] run.cancel() failed', {
          detail,
        });
        // Rethrow: the router must report `unsupported` with this reason rather
        // than a false `interrupt-resume` for a turn that is still running.
        throw new Error(detail);
      }
      if (turn) {
        await turn;
      }
    };

    const done = startTurn(taskPrompt);

    return {
      abort: abortController,
      done,
      onOutput: output.subscribe,
      onSegment: segment.subscribe,
      getSessionId: () => capturedAgentId,
      setAgentId: () => {},
      supportsContinuation: () => true,
      continue: (
        message: string,
        content?: LaneTurnContent,
      ): Promise<ContinuationOutcome> =>
        Promise.resolve({
          done: startTurn(
            buildTaskPrompt(
              {
                ...options,
                task: message,
                files: undefined,
                resumeSessionId: capturedAgentId,
                resumeRestoresContext: !!capturedAgentId,
                resumeDeliveredPreambles: firstTurnPreambles,
                lanePolicyDelivery: 'task-prompt',
              },
              this.name,
            ),
            content?.images,
          ),
        }),
      applyTurnSettings: async (
        settings: LaneTurnSettings,
      ): Promise<LaneTurnSettingsResult> => {
        if (settings.reasoningEffort !== undefined)
          throw new LaneTurnSettingRefusal(
            'reasoningEffort',
            'Cursor model effort parameters are not known to Ptah.',
          );
        const { model } = settings;
        if (model !== undefined) {
          let known: CliModelInfo[];
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            // Bounded (m3): `models.list()` is a network call with no timeout of its own.
            known = await Promise.race([
              this.listModels(),
              new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                  () => reject(new Error('Cursor models timed out.')),
                  CURSOR_MODELS_TIMEOUT_MS,
                );
              }),
            ]);
          } catch {
            // degradation-audit: reported - the refusal tells the user the model was not changed; listModels logs the redacted cause.
            throw new LaneTurnSettingRefusal(
              'model',
              'Cursor models could not be read; the model was not changed.',
            );
          } finally {
            clearTimeout(timer);
          }
          if (known.length > 0 && !known.some((entry) => entry.id === model))
            throw new LaneTurnSettingRefusal(
              'model',
              `Cursor has no model "${model}".`,
            );
          sendModel = model;
        }
        return {
          ...(model !== undefined ? { model } : {}),
          appliesAt: 'next-turn',
        };
      },
      // Images ride on every send (`SDKUserMessage.images`).
      turnInputSupport: () => ({
        images: { state: 'supported', onSteer: false },
      }),
      listTurnOptions: async (): Promise<LaneTurnOptionsCatalog> => {
        const currentModel = sendModel ?? options.model;
        return {
          models: await this.listModels(),
          efforts: [],
          ...(currentModel ? { currentModel } : {}),
          commands: [],
        };
      },
      supportsInterrupt: () => true,
      interrupt,
      outcomeUsageIsTurnTotal: true,
      usageScope: 'turn',
      getObservedNativeThreadId: () => capturedAgentId,
    };
  }

  /**
   * Process a single Cursor SDKMessage and emit readable output + structured
   * segments. Tool calls are deduplicated by call_id so a tool surfaced both
   * as an assistant tool_use block and a tool_call event renders once.
   */
  private handleMessage(
    message: CursorSdkMessage,
    emitOutput: (data: string) => void,
    emitSegment: (segment: CliOutputSegment) => void,
    textTracker: { last: string },
    seenToolCalls: Set<string>,
  ): void {
    switch (message.type) {
      case 'system': {
        if (message.model?.id) {
          emitOutput(`[Model: ${message.model.id}]\n`);
          emitSegment({ type: 'info', content: `Model: ${message.model.id}` });
        }
        break;
      }

      case 'assistant': {
        for (const block of message.message.content) {
          if (block.type === 'text') {
            this.emitTextDelta(
              block.text,
              emitOutput,
              emitSegment,
              textTracker,
            );
          } else if (
            block.type === 'tool_use' &&
            !seenToolCalls.has(block.id)
          ) {
            seenToolCalls.add(block.id);
            this.emitToolCall(
              block.id,
              block.name,
              block.input,
              emitOutput,
              emitSegment,
            );
          }
        }
        break;
      }

      case 'tool_call': {
        if (message.status === 'running') {
          if (!seenToolCalls.has(message.call_id)) {
            seenToolCalls.add(message.call_id);
            this.emitToolCall(
              message.call_id,
              message.name,
              message.args,
              emitOutput,
              emitSegment,
            );
          }
        } else if (
          message.status === 'completed' ||
          message.status === 'error'
        ) {
          const output = this.stringifyResult(message.result);
          const truncated =
            output.length > 2000
              ? output.substring(0, 2000) + '\n... [truncated]'
              : output;
          if (truncated) {
            emitOutput(
              `\n<details><summary>Tool result</summary>\n\n\`\`\`\n${truncated}\n\`\`\`\n</details>\n\n`,
            );
          }
          emitSegment({
            type:
              message.status === 'error' ? 'tool-result-error' : 'tool-result',
            content: truncated,
            toolCallId: message.call_id,
          });
        }
        break;
      }

      case 'thinking': {
        if (message.text) {
          emitSegment({ type: 'info', content: `[thinking] ${message.text}` });
        }
        break;
      }

      case 'status': {
        if (message.status === 'ERROR') {
          const msg = message.message ?? 'Agent run errored';
          emitOutput(`\n**Error:** ${msg}\n`);
          emitSegment({ type: 'error', content: msg });
        } else if (message.message) {
          emitSegment({ type: 'info', content: message.message });
        }
        break;
      }

      case 'task': {
        if (message.text) {
          emitSegment({ type: 'info', content: message.text });
        }
        break;
      }

      case 'request': {
        emitSegment({
          type: 'info',
          content: 'Agent requested input (not available in headless mode)',
        });
        break;
      }

      default:
        break;
    }
  }

  /**
   * Emit only the newly-appended portion of streamed assistant text. Falls
   * back to emitting the full text when it is not a continuation of the
   * previously-emitted buffer (a new assistant message).
   */
  private emitTextDelta(
    text: string,
    emitOutput: (data: string) => void,
    emitSegment: (segment: CliOutputSegment) => void,
    textTracker: { last: string },
  ): void {
    if (text.startsWith(textTracker.last)) {
      const delta = text.slice(textTracker.last.length);
      if (delta) {
        emitOutput(delta);
        emitSegment({ type: 'text', content: delta });
      }
    } else {
      emitOutput(text);
      emitSegment({ type: 'text', content: text });
    }
    textTracker.last = text;
  }

  /** Emit a tool-call segment with a summarized argument preview. */
  private emitToolCall(
    callId: string,
    name: string,
    input: unknown,
    emitOutput: (data: string) => void,
    emitSegment: (segment: CliOutputSegment) => void,
  ): void {
    const safeInput = redactDesktopToolInput(name, input);
    const inputObj =
      safeInput && typeof safeInput === 'object'
        ? (safeInput as Record<string, unknown>)
        : undefined;
    const summary = inputObj ? this.summarizeToolInput(name, inputObj) : '';
    emitOutput(`\n**Tool:** \`${name}\`${summary ? ` ${summary}` : ''}\n`);
    emitSegment({
      type: 'tool-call',
      content: '',
      toolName: name,
      toolArgs: summary || undefined,
      toolInput: inputObj,
      toolCallId: callId,
    });
  }

  /** Coerce a tool result of unknown shape into a display string. */
  private stringifyResult(result: unknown): string {
    if (result === undefined || result === null) return '';
    if (typeof result === 'string') return result;
    try {
      return JSON.stringify(result, null, 2);
    } catch {
      return String(result);
    }
  }

  /**
   * Summarize tool input for concise display.
   * Shows key details without dumping full JSON.
   */
  private summarizeToolInput(
    toolName: string,
    input: Record<string, unknown>,
  ): string {
    switch (toolName) {
      case 'read_file':
      case 'write_file':
        return input['path'] ? `\`${input['path']}\`` : '';
      case 'run_terminal_command':
      case 'run_shell_command':
        return input['command'] ? `\`${input['command']}\`` : '';
      case 'search_files':
      case 'search_file_content':
        return input['pattern'] ? `pattern: "${input['pattern']}"` : '';
      case 'list_directory':
        return input['path'] ? `\`${input['path']}\`` : '';
      case 'web_fetch':
        return input['url'] ? `${input['url']}` : '';
      default: {
        const firstStr = Object.entries(input).find(
          ([, v]) => typeof v === 'string',
        );
        return firstStr
          ? `${firstStr[0]}: "${String(firstStr[1]).substring(0, 60)}"`
          : '';
      }
    }
  }
}
