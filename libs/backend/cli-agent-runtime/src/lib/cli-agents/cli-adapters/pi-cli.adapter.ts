import type { CliWindowsJobDependencies } from './cli-windows-job';
/**
 * Pi CLI Adapter (`pi`) — RPC mode (mid-run steering + continuation)
 *
 * Spawn-based, structured-JSONL adapter for Pi — the Earendil "Pi Coding Agent"
 * CLI (npm package `@earendil-works/pi-coding-agent`, bin `pi`). This adapter
 * drives Pi's **`--mode rpc`** channel rather than the one-shot `--mode json`
 * run, upgrading it to two SDK-grade capabilities over a killable subprocess:
 *
 *   1. **Mid-run steering** — a `{"type":"steer","message":...}` request written
 *      to the still-running child's stdin. Pi delivers it "after the current
 *      turn's tool calls, before the next LLM call", extending the run.
 *   2. **Continuation (multi-turn)** — `continue()` re-spawns Pi with the prior
 *      session id so the next user turn resumes the same conversation. Each
 *      re-spawn re-points `activeChild`, so steering targets the live turn.
 *
 * This deliberately does NOT use the in-process `@earendil-works/pi-coding-agent`
 * SDK: this repo already proved in-process agent SDKs fail to load under
 * Node/Electron's ESM loader (see `copilot-sdk.adapter.ts:5-13`). RPC mode gives
 * the same capabilities over a spawned binary the manager already owns and kills.
 *
 * Launch:  pi --mode rpc -a [--model <provider/model>] [--thinking <effort>]
 *                        [--session <id>]
 *
 * Protocol (JSONL over stdin/stdout, one object per line, LF-delimited):
 * - Requests (stdin): `{"type":"prompt","message":"...","id":"p1"}` (INITIAL
 *   prompt only — the agent is idle at spawn), `{"type":"get_state","id":"s0"}`
 *   (to capture the session id), `{"type":"steer","message":"..."}` (mid-run),
 *   `{"type":"abort"}` (best-effort graceful stop). A bare `prompt` mid-run is
 *   NEVER sent — Pi errors on it unless streamingBehavior is set; steering uses
 *   the dedicated `steer` request instead.
 * - Responses (stdout): `{"type":"response","command":"get_state","success":true,
 *   "id":"s0","data":{"sessionId":"...","sessionFile":"..."}}` — session id source.
 * - Events (stdout): same union as `--mode json`
 *   (`session` header / `message_update` text_delta|thinking_delta /
 *   `tool_execution_start` / `tool_execution_end`{isError} / structural
 *   `agent_start`/`turn_start`/`turn_end`/`agent_end`{willRetry}), PLUS the
 *   RPC-only **`agent_settled`** event = fully idle, nothing queued.
 *
 * Lifecycle (settle-then-kill — no process leak):
 * - The turn's `done` promise resolves on **`agent_settled`** (final idle), NOT
 *   on `agent_end` (an `agent_end` with `willRetry:true` means a retry follows).
 * - On resolve (or abort / fatal error), the child is killed best-effort
 *   (`{"type":"abort"}` write then `child.kill()`). The manager's `stop()` only
 *   kills agents whose status is still `running`, so a persistent RPC child left
 *   alive after settle would leak — hence the adapter owns teardown itself.
 *
 * Notes / known limitations (unchanged from the json-mode adapter):
 * - `-a`/`--approve` trusts project-local `.pi/` config for the run (config
 *   trust, NOT tool gating) so repo-level Pi skills/extensions are respected.
 * - Pi has NO tool-approval/permission gate by design ("no permission popups"),
 *   so `options.autoApprove` has nothing to map to — tool execution is always
 *   auto-approved by Pi itself; `autoApprove:false` cannot be honoured.
 * - MCP is NOT supported (`supportsMcp = false`); `options.mcpPort` is ignored.
 *
 * UNVERIFIED (no live `pi` in this environment — same defensive posture as the
 * antigravity adapter): that `--mode rpc` honours the `--model` / `--thinking` /
 * `--session` CLI flags (documented in Pi's flag table for the interactive/json
 * modes). If `--session` is not honoured in rpc mode, continuation would need a
 * post-spawn `{"type":"switch_session","sessionFile":<path>}` request instead —
 * captured `sessionFile` from get_state is available for that fallback.
 *
 * See: https://pi.dev/docs/latest/rpc , https://pi.dev/docs/latest/json ,
 *      https://github.com/earendil-works/pi
 */
import type {
  CliDetectionResult,
  CliOutputSegment,
  LaneTurnSettings,
} from '@ptah-extension/shared';
import type { IAuthSecretsService, Logger } from '@ptah-extension/vscode-core';
import {
  PI_REASONING_EFFORT_VALUES,
  completedTurnTelemetry,
  turnIdentity,
} from '@ptah-extension/shared';
import { z } from 'zod';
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

/** `pi --thinking` levels a lane may pick; `''` and `inherit` are spawn-time settings only. */
const PI_LANE_EFFORTS: readonly string[] = PI_REASONING_EFFORT_VALUES.filter(
  (value) => value !== '' && value !== 'inherit',
);
import { bestMessagingCapability } from './cli-adapter.interface';
import { validateLaneSpawnPolicy } from '../lane-spawn-policy';
import {
  stripAnsiCodes,
  buildTaskPrompt,
  PTAH_LANE_POLICY,
  renderRoleBlock,
  fullPromptPreambles,
  probeCliVersion,
  probeCliVersionDetailed,
  resolveCliPath,
  resolveDirectSpawn,
  spawnCli,
  createBufferedEmitter,
} from './cli-adapter.utils';
import { probeCliStdout } from './cli-stdout-probe';
import {
  killProcessTree,
  type IProcessSpawner,
} from '@ptah-extension/platform-core';
import { classifyCliStderr } from './cli-stderr-severity';
import { UnverifiedLaneModel } from './lane-unverified-model';

/**
 * Provider API-key env vars treated as a "credentials present" signal
 * alongside `pi auth check` (see `ensureTokensFresh`). Non-exhaustive — Pi
 * supports many providers via env vars; these are the common ones.
 *
 * Exported for the test that the lane child actually **receives** every key
 * this list reports a sign-in from (#1715, B9). Derived from this list rather
 * than restated, so the day a name is added here the agreement is still
 * checked instead of silently narrowing.
 */
export const PI_PROVIDER_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'DEEPSEEK_API_KEY',
  'GEMINI_API_KEY',
  'MISTRAL_API_KEY',
  'GROQ_API_KEY',
  'XAI_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

/** Common provider IDs accepted by `pi auth check --provider <id>`. */
const PI_PROVIDER_CANDIDATES = PI_PROVIDER_ENV_KEYS.map((key) =>
  key === 'GEMINI_API_KEY'
    ? 'google'
    : key.replace(/_API_KEY$/, '').toLowerCase(),
);

/** Bound on one `pi auth check --provider <id>` probe (run in parallel per candidate). */
const PI_AUTH_CHECK_TIMEOUT_MS = 8000;

/**
 * `pi auth check`'s per-provider result (docs.pi.dev/latest/cli): exit 0 is
 * `ready`, exit 1 is a confident `not-ready` (Pi recognises the provider and
 * has no usable credential for it). Everything else — exit 2 (`invalid`, e.g.
 * an id Pi does not recognise), a timeout, a spawn error, or an older Pi
 * without `auth check`/`--provider` at all — is `'unknown'`.
 */
type PiAuthCheckResult = 'ready' | 'not-ready' | 'unknown';

/** A `message_update` event's inner assistant-message delta. */
interface PiAssistantMessageEvent {
  readonly type?: string;
  readonly contentIndex?: number;
  readonly delta?: string;
}

/** A single line of `pi --mode rpc` output (event OR response). */
interface PiEvent {
  readonly type?: string;
  /** Session header only: the session UUID. */
  readonly id?: string;
  readonly version?: number;
  readonly cwd?: string;
  /** `response` lines: which request they answer (e.g. 'get_state'). */
  readonly command?: string;
  readonly success?: boolean;
  readonly data?: unknown;
  readonly assistantMessageEvent?: PiAssistantMessageEvent;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly args?: unknown;
  readonly result?: unknown;
  readonly isError?: boolean;
  /** `agent_end` only: a retry follows when true — do NOT settle on it. */
  readonly willRetry?: boolean;
  /** Error text or the assistant message on a completion event. */
  readonly message?: unknown;
}

// Zod `.catch(undefined)` below is a schema default, not a promise handler:
// a malformed field reads as unknown and the rest of the state stays usable.
const piSessionStateSchema = z.object({
  // degradation-audit: optional-capability - Zod fallback, a bad field reads as unknown.
  sessionId: z.string().optional().catch(undefined),
  // degradation-audit: optional-capability - Zod fallback, a bad field reads as unknown.
  sessionFile: z.string().optional().catch(undefined),
  // degradation-audit: optional-capability - Zod fallback, a bad field reads as unknown.
  model: z
    .object({
      provider: z.string().min(1),
      id: z.string().min(1),
    })
    .optional()
    .catch(undefined),
  // degradation-audit: optional-capability - Zod fallback, a bad field reads as unknown.
  thinkingLevel: z.string().min(1).optional().catch(undefined),
});

const piMessageUsageSchema = z
  .object({
    role: z.literal('assistant'),
    model: z.string().optional(),
    usage: z
      .object({
        input: z.number().int().nonnegative(),
        output: z.number().int().nonnegative(),
        cacheRead: z.number().int().nonnegative().optional(),
        cacheWrite: z.number().int().nonnegative().optional(),
        cost: z
          .object({ total: z.number().finite().nonnegative() })
          .passthrough()
          .optional(),
      })
      .passthrough(),
  })
  .passthrough();

type PiMessageUsage = z.infer<typeof piMessageUsageSchema>;
const piCompletionUsageSchema = z
  .object({
    type: z.enum(['message_end', 'turn_end']),
    message: piMessageUsageSchema,
  })
  .passthrough();

/** Cap on the un-newlined stdout buffer before we discard it (runaway line). */
const LINE_BUF_CAP = 1024 * 1024;

/**
 * Parse `pi --list-models` stdout into `--model` values.
 *
 * Pi 0.80 prints a table: a `provider  model  context  max-out ...` header,
 * then one row per model. Each row becomes `provider/model`, the
 * "provider/id" form `--model` accepts. Older builds printed one model id per
 * line with no header; those lines are kept as they are.
 */
export function parsePiModelList(stdout: string): CliModelInfo[] {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const header = lines[0]?.split(/\s+/) ?? [];
  if (header[0] !== 'provider' || header[1] !== 'model') {
    return lines.map((id) => ({ id, name: id }));
  }
  const seen = new Set<string>();
  const models: CliModelInfo[] = [];
  for (const line of lines.slice(1)) {
    const [provider, model] = line.split(/\s+/);
    if (!provider || !model) continue;
    const id = `${provider}/${model}`;
    if (seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: id });
  }
  return models;
}

export class PiCliAdapter implements CliAdapter {
  readonly name = 'pi' as const;
  readonly displayName = 'Pi';
  readonly roleChannel = 'system-prompt' as const;
  /** Pi has no MCP support — its extensibility is code-based (registerTool). */
  readonly supportsMcp = false;

  /**
   * @param spawner - Off-thread process spawner. Supplied by
   *   `CliDetectionService` from `SDK_TOKENS.SDK_PROCESS_SPAWNER`. Without it
   *   every spawn below runs `cross-spawn` inline, which on Windows is a
   *   synchronous `CreateProcessW` that cost 300-900 ms of event-loop lag per
   *   rival-CLI launch (TASK_2026_367).
   * @param logger - Optional; used only to log an `ensureTokensFresh` probe
   *   that could not be read as ready/not-ready (never logs a credential).
   * @param authSecrets - Reads the OpenRouter key the user stored in Ptah
   *   (`llm:setApiKey`), which this lane receives in its own spawn env. Until
   *   GitHub issue #1715 that key arrived because `llm:setApiKey` wrote it
   *   into the host's `process.env` and every child inherited it — including
   *   lanes on unrelated providers. Read per lane, so a key set or removed
   *   later applies to the next lane. Absent or no stored key: Pi uses its
   *   own credentials.
   */
  constructor(
    private readonly spawner?: IProcessSpawner,
    private readonly windowsJob?: CliWindowsJobDependencies,
    private readonly logger?: Logger,
    private readonly authSecrets?: Pick<IAuthSecretsService, 'getProviderKey'>,
  ) {}

  /**
   * The provider key this lane is allowed to carry, as spawn env.
   *
   * **OpenRouter only, by design.** `PI_PROVIDER_ENV_KEYS` lists eight
   * provider variables, but only `OPENROUTER_API_KEY` was ever delivered here
   * by Ptah, so only it is replaced. Ptah's *Anthropic* key is deliberately
   * not threaded: forwarding a user's Anthropic credential to a third-party
   * CLI is the removal Gate 2 kept out by default (O-5). An empty or missing
   * stored key contributes nothing rather than an empty variable, which
   * `pi auth check` would read as a configured credential.
   */
  private async laneProviderEnv(): Promise<NodeJS.ProcessEnv> {
    const key = (
      (await this.authSecrets?.getProviderKey('openrouter')) ?? ''
    ).trim();
    return key ? { OPENROUTER_API_KEY: key } : {};
  }

  async detect(): Promise<CliDetectionResult> {
    try {
      const binaryPath = await resolveCliPath('pi');
      if (!binaryPath) {
        return {
          cli: 'pi',
          installed: false,
          messagingMode: bestMessagingCapability(this.capabilities()),
        };
      }
      const version = await probeCliVersion(
        binaryPath,
        undefined,
        undefined,
        this.spawner,
      );

      return {
        cli: 'pi',
        installed: true,
        path: binaryPath,
        version,
        messagingMode: bestMessagingCapability(this.capabilities()),
      };
    } catch {
      return {
        cli: 'pi',
        installed: false,
        messagingMode: bestMessagingCapability(this.capabilities()),
      };
    }
  }

  /**
   * RPC mode exposes a live stdin channel, so a message can be injected into a
   * turn already in flight. `continue` is on the handle too, but steering wins.
   * No run-scoped abort exists that keeps the agent alive.
   */
  capabilities(): CliAdapterManifest {
    const unverified = (reason: string) => ({
      state: 'unsupported' as const,
      reason,
      networkModes: [],
    });
    return {
      messaging: {
        steer: { state: 'supported' },
        interrupt: {
          state: 'unsupported',
          reason: 'Pi has no run-scoped abort that keeps its agent alive.',
        },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: unverified(
          'Pi has no native permission flag; sandboxing requires an opt-in extension.',
        ),
        ask: unverified(
          'Pi has no native permission flag; sandboxing requires an opt-in extension.',
        ),
        'auto-edit': unverified(
          'Pi has no native permission flag; sandboxing requires an opt-in extension.',
        ),
        yolo: unverified(
          'Pi has no native permission flag; sandboxing requires an opt-in extension.',
        ),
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
      mcp: {
        state: 'unsupported',
        reason: 'Pi RPC adapter does not configure Ptah MCP.',
      },
      turnInput: {
        // `--model` / `--thinking` are spawn flags; each turn spawns a new `pi --mode rpc`.
        model: { state: 'supported', appliesAt: 'next-spawn' },
        effort: { state: 'supported', appliesAt: 'next-spawn' },
        // A7: `images` on the RPC `prompt`/`steer` is known from Pi's docs only (Pi not installed).
        images: {
          state: 'unsupported',
          reason: 'Pi image input over RPC is not confirmed.',
        },
        files: {
          state: 'unsupported',
          reason: 'Pi lanes take no attached files per turn.',
        },
        commands: {
          state: 'unsupported',
          reason: 'Pi lanes take no slash commands over RPC.',
        },
        skills: {
          state: 'unsupported',
          reason: 'Pi lanes do not expose skills to the composer.',
        },
      },
      usage: { timing: 'live' },
      prompts: {
        approvals: {
          state: 'unsupported',
          reason: 'Pi has no core permission events.',
        },
        questions: {
          state: 'unsupported',
          reason: 'Pi has no core question events.',
        },
      },
    };
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw);
  }

  /**
   * List available models from `pi --list-models` (see parsePiModelList).
   * Falls back to an empty list when the probe fails.
   */
  /** Ptah fallback effort list, also available for a stopped lane. */
  laneEfforts(): readonly string[] {
    return PI_LANE_EFFORTS;
  }

  async listModels(): Promise<CliModelInfo[]> {
    const binaryPath = (await resolveCliPath('pi')) ?? 'pi';
    const raw = await this.probeModels(binaryPath);
    if (!raw) {
      return [];
    }
    return parsePiModelList(stripAnsiCodes(raw));
  }

  /**
   * Run `pi --list-models` and capture stdout. Never throws — resolves undefined
   * on timeout/error/no output.
   */
  private probeModels(
    binary: string,
    timeoutMs = 8000,
  ): Promise<string | undefined> {
    return probeCliStdout(binary, ['--list-models'], {
      spawner: this.spawner,
      timeoutMs,
    });
  }

  /**
   * Probe `pi auth check --provider <provider>` for one candidate id, bounded
   * by PI_AUTH_CHECK_TIMEOUT_MS. Reuses `probeCliVersionDetailed`'s generic
   * spawn/timeout/kill-tree/exit-code shape (its "version" field is unused
   * here — it is just this command's stdout, which `auth check` is not
   * documented to require parsing). Never throws.
   */
  private async checkProviderAuth(
    binaryPath: string,
    provider: string,
  ): Promise<PiAuthCheckResult> {
    const { exitCode } = await probeCliVersionDetailed(
      binaryPath,
      ['auth', 'check', '--provider', provider],
      PI_AUTH_CHECK_TIMEOUT_MS,
      this.spawner,
    ).catch(() => ({ exitCode: null }));
    if (exitCode === 0) return 'ready';
    if (exitCode === 1) return 'not-ready';
    return 'unknown';
  }

  /**
   * Check whether Pi credentials are usable, via Pi's own documented
   * `pi auth check --provider <provider>` (docs.pi.dev/latest/cli) instead of
   * parsing the undocumented `~/.pi/agent/auth.json` layout. No active
   * refresh — Pi refreshes its own OAuth tokens internally.
   *
   * This call site has no chosen provider/model in scope (it runs standalone,
   * e.g. at extension startup), so every PI_PROVIDER_CANDIDATES id is probed
   * in parallel and the most confident signal wins:
   *  - any candidate `ready`                        -> signed in (true).
   *  - otherwise a known provider API-key env var    -> signed in (true);
   *    Pi can read some providers straight from the environment, which
   *    `auth check` may not reflect. This covers the user's **own** exports
   *    only: a key stored in Ptah is no longer written to this process's
   *    environment (GitHub issue #1715, B7) and reaches the lane through
   *    `laneProviderEnv()` instead. Unlike opencode, that costs nothing here,
   *    because every path below still answers `true`.
   *  - otherwise auth is unknown: the shortlist cannot rule out other providers.
   *    Keep unknown usable under the adapter's boolean contract.
   */
  async ensureTokensFresh(): Promise<boolean> {
    const binaryPath = (await resolveCliPath('pi')) ?? 'pi';
    const results = await Promise.all(
      PI_PROVIDER_CANDIDATES.map((provider) =>
        this.checkProviderAuth(binaryPath, provider),
      ),
    );
    if (results.some((result) => result === 'ready')) {
      return true;
    }
    if (PI_PROVIDER_ENV_KEYS.some((key) => !!process.env[key])) {
      return true;
    }
    this.logger?.debug(
      '[PiCliAdapter] pi auth status unknown after checking common providers',
    );
    return true;
  }

  /**
   * Run the task via `pi --mode rpc` over a persistent-during-run subprocess.
   *
   * Mirrors the copilot-sdk adapter's `runTurn(prompt, resumeSessionId)` closure
   * over a mutable `activeChild`: each turn spawns Pi, keeps stdin open, writes
   * the initial `prompt` + a `get_state` request, streams JSONL events into
   * `CliOutputSegment`s, resolves on `agent_settled`, then kills the child so no
   * persistent process leaks. `steer()` and `continue()` target `activeChild`.
   */
  async runSdk(options: CliCommandOptions): Promise<SdkHandle> {
    validateLaneSpawnPolicy(this.name, this.capabilities(), options);
    let spawnedChildrenSequence = 0;
    // options.mcpPort is intentionally ignored — Pi has no MCP support.
    // options.autoApprove is a no-op — Pi has no tool-approval gate to skip;
    // tool execution is always auto-approved by Pi itself, so `false` cannot be
    // honoured. Surfaced as a known limitation rather than silently pretended.

    const abortController = new AbortController();
    const binary = options.binaryPath ?? 'pi';
    // Resolved once per lane, before any turn spawns: every turn of this lane
    // carries the same credential, and a later `llm:setApiKey` applies to the
    // next lane rather than changing one mid-run.
    const laneEnv = await this.laneProviderEnv();
    const fileChannel = !!options.instructionFileStore && !!options.agentId;
    const instructionContent = [
      options.projectGuidance,
      options.role ? renderRoleBlock(options.role, this.name) : undefined,
      PTAH_LANE_POLICY,
    ]
      .filter((part): part is string => !!part)
      .join('\n\n');
    const writeInstruction = (): Promise<string> =>
      options.instructionFileStore!.write(
        options.workingDirectory,
        options.agentId!,
        'pi-append-system.md',
        instructionContent,
      );
    let instructionPath: string | undefined;
    if (fileChannel) {
      try {
        instructionPath = await writeInstruction();
      } catch {
        // A missing instruction file is safe only when the policy is in text.
      }
    }
    const promptOptions: CliCommandOptions = instructionPath
      ? {
          ...options,
          projectGuidance: undefined,
          role: undefined,
          lanePolicyDelivery: 'system-prompt',
        }
      : options;
    let capturedSessionId: string | undefined;
    let capturedSessionFile: string | undefined;
    let reportedModel: string | null = null;
    let reportedEffort: string | null = null;
    let activeChild: ReturnType<typeof spawnCli> | undefined;

    const output = createBufferedEmitter<string>();
    const segment = createBufferedEmitter<CliOutputSegment>();

    /** Write one JSONL request to a child's stdin, only if still writable. */
    const writeRequest = (
      child: ReturnType<typeof spawnCli>,
      request: Record<string, unknown>,
    ): void => {
      try {
        if (child.stdin?.writable) {
          child.stdin.write(JSON.stringify(request) + '\n');
        }
      } catch {
        // stdin closed / EPIPE mid-write — the run is already tearing down.
      }
    };

    /** Best-effort graceful stop then hard tree-kill (settle-then-kill
     *  lifecycle). The `{"type":"abort"}` write gives Pi a chance to unwind its
     *  own tool subprocesses first; the tree-kill then reaps whatever survives
     *  (bash grandchildren, dev servers) instead of orphaning them. */
    const killChild = (child: ReturnType<typeof spawnCli>): void => {
      writeRequest(child, { type: 'abort' });
      // `pid` is known synchronously for an inline spawn and NOT for an
      // off-thread one, where the child is created on a worker. `whenSpawned`
      // is the one read that works for both; it settles to null if the child
      // never started, so this can never hang (TASK_2026_367).
      void child.whenSpawned.then((pid) => {
        if (pid && !child.killed) {
          void killProcessTree(pid);
        }
      });
    };

    // Registered ONCE for the lifetime of the handle. `activeChild` is re-pointed
    // on every turn (initial + each continue()), so abort always targets the
    // live child. The manager's killProcess() calls abort for SDK handles.
    const onAbort = (): void => {
      if (activeChild) {
        killChild(activeChild);
      }
    };
    abortController.signal.addEventListener('abort', onAbort);

    // On Windows, `pi` is typically an npm `.cmd` shim; cross-spawn would run it
    // through cmd.exe, making child.pid the shim PID (killing it orphans the real
    // agent). resolveDirectSpawn points spawn at the real node entrypoint/binary
    // so child.pid is the process taskkill /T should walk from. No-op off-Windows.
    const spawnDescriptor = await resolveDirectSpawn(binary);

    /** Model and thinking level of the next spawned turn (`applyTurnSettings`, next-spawn). */
    const nextTurn: { model?: string; reasoningEffort?: string } = {};
    const unverifiedModel = new UnverifiedLaneModel('Pi', (item) =>
      segment.emit(item),
    );
    const runTurn = (
      message: string,
      resumeSessionId?: string,
      turnInstructionPath?: string,
    ): Promise<number> => {
      const args: string[] = ['--mode', 'rpc', '-a'];
      if (turnInstructionPath)
        args.push('--append-system-prompt', turnInstructionPath);
      const appliedModel = nextTurn.model;
      const spawnModel = appliedModel ?? options.model;
      if (spawnModel) {
        args.push('--model', spawnModel);
      }
      const spawnEffort = nextTurn.reasoningEffort ?? options.reasoningEffort;
      if (spawnEffort) {
        // Pi's thinking scale: off | minimal | low | medium | high | xhigh | max.
        args.push('--thinking', spawnEffort);
      }
      if (resumeSessionId) {
        // See UNVERIFIED note in the header: assumes --mode rpc honours --session.
        args.push('--session', resumeSessionId);
      }

      const child = spawnCli(
        spawnDescriptor.command,
        [...spawnDescriptor.prefixArgs, ...args],
        {
          cwd: options.workingDirectory,
          detached: true,
          cleanupOrphanDescendants: true,
          windowsJobPolicy: 'job',
          windowsJob: this.windowsJob,
          spawner: this.spawner,
          env: laneEnv,
        },
      );
      activeChild = child;
      reportedModel = null;
      reportedEffort = null;
      const onSessionId = (id: string | undefined): void => {
        if (id && !capturedSessionId) capturedSessionId = id;
      };
      const capture = {
        onSessionId,
        onState: ({
          sessionId,
          sessionFile,
          model,
          thinkingLevel,
        }: z.infer<typeof piSessionStateSchema>) => {
          onSessionId(sessionId);
          if (sessionFile && !capturedSessionFile)
            capturedSessionFile = sessionFile;
          if (activeChild !== child) return;
          reportedModel = model ? `${model.provider}/${model.id}` : null;
          reportedEffort = thinkingLevel ?? null;
        },
      };
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      // Defensive no-op: an async EPIPE/ERR_STREAM_DESTROYED on a write into a
      // dying child emits an 'error' event on stdin; without a listener Node
      // rethrows it and can crash the host process.
      child.stdin?.on('error', () => {});

      // Persistent channel: DO NOT end stdin — it stays open for steering.
      // The INITIAL prompt is safe (agent idle); get_state captures the session.
      writeRequest(child, { type: 'prompt', message, id: 'p1' });
      writeRequest(child, { type: 'get_state', id: 's0' });

      let lineBuf = '';
      let stderrBuf = '';
      let turnModel = spawnModel;
      const messageUsage: PiMessageUsage[] = [];
      const endUsage: PiMessageUsage[] = [];
      let incompleteUsage = false;
      const turnSequence = spawnedChildrenSequence++;

      return new Promise<number>((resolve) => {
        let settled = false;

        /** Resolve the turn exactly once, then tear the child down. */
        const finish = (code: number): void => {
          if (settled) return;
          settled = true;
          killChild(child);
          // Invalidate the steer target so a late steer() (guarded on
          // `if (activeChild)`) becomes a guaranteed no-op instead of writing
          // into the just-killed child. onAbort reading undefined is a safe
          // no-op; continue()'s runTurn re-assigns activeChild on re-spawn.
          activeChild = undefined;
          // A failed turn drops its unchecked model (M3); an aborted one proves nothing.
          if (
            !abortController.signal.aborted &&
            unverifiedModel.settle(appliedModel, code === 0)
          )
            nextTurn.model = undefined;
          resolve(code);
        };

        child.stdout?.on('data', (data: string) => {
          lineBuf += stripAnsiCodes(data);
          const lines = lineBuf.split(/\r?\n/);
          lineBuf = lines.pop() ?? '';
          if (lineBuf.length > LINE_BUF_CAP) {
            segment.emit({
              type: 'info',
              content: `Line buffer exceeded ${LINE_BUF_CAP} bytes without a newline; resetting.`,
            });
            lineBuf = '';
          }
          for (const line of lines) {
            const completion = this.readCompletionUsage(line);
            if (completion) {
              if (!completion.usage) incompleteUsage = true;
              else {
                if (completion.type === 'message_end') {
                  messageUsage.push(completion.usage);
                  // Live (B9): each message's usage is a `message` increment;
                  // the turn total below corrects the running sum.
                  const { usage: counts } = completion.usage;
                  segment.emit({
                    type: 'info',
                    content: 'Pi message usage.',
                    usageScope: 'message',
                    usage: {
                      ...(completion.usage.model
                        ? { model: completion.usage.model }
                        : {}),
                      inputTokens: counts.input,
                      outputTokens: counts.output,
                      ...(counts.cacheRead !== undefined
                        ? { cacheReadTokens: counts.cacheRead }
                        : {}),
                      ...(counts.cacheWrite !== undefined
                        ? { cacheWriteTokens: counts.cacheWrite }
                        : {}),
                    },
                  });
                } else endUsage.push(completion.usage);
                turnModel = completion.usage.model || turnModel;
              }
            }
            const isSettled = this.handleLine(
              line,
              output.emit,
              segment.emit,
              capture,
            );
            if (isSettled) {
              const records = messageUsage.length ? messageUsage : endUsage;
              const usage =
                !incompleteUsage && records.length
                  ? {
                      inputTokens: records.reduce(
                        (total, record) => total + record.usage.input,
                        0,
                      ),
                      outputTokens: records.reduce(
                        (total, record) => total + record.usage.output,
                        0,
                      ),
                      cacheReadTokens: records.every(
                        (record) => record.usage.cacheRead !== undefined,
                      )
                        ? records.reduce(
                            (total, record) =>
                              total + (record.usage.cacheRead ?? 0),
                            0,
                          )
                        : undefined,
                      cacheWriteTokens: records.every(
                        (record) => record.usage.cacheWrite !== undefined,
                      )
                        ? records.reduce(
                            (total, record) =>
                              total + (record.usage.cacheWrite ?? 0),
                            0,
                          )
                        : undefined,
                      costUsd: records.every(
                        (record) => record.usage.cost?.total !== undefined,
                      )
                        ? records.reduce(
                            (total, record) =>
                              total + (record.usage.cost?.total ?? 0),
                            0,
                          )
                        : undefined,
                    }
                  : undefined;
              segment.emit({
                type: 'info',
                content: usage
                  ? 'Pi turn usage.'
                  : 'Pi turn telemetry unavailable.',
                ...(usage
                  ? {
                      usage: { model: turnModel, ...usage },
                      usageScope: 'turn' as const,
                    }
                  : {}),
                turnTelemetry: completedTurnTelemetry({
                  ...turnIdentity({
                    provider: 'pi',
                    sessionId: resumeSessionId ?? capturedSessionId,
                    runId: options.agentId,
                    sequence: turnSequence,
                    modelId: turnModel,
                    source: 'sdk',
                  }),
                  usage,
                }),
              });
              finish(0);
            }
          }
        });

        child.stderr?.on('data', (data: string) => {
          stderrBuf += stripAnsiCodes(data);
          const lines = stderrBuf.split(/\r?\n/);
          stderrBuf = lines.pop() ?? '';
          for (const raw of lines) {
            const cleaned = raw.trim();
            if (!cleaned) continue;
            output.emit(`[stderr] ${cleaned}\n`);
            segment.emit({
              type: classifyCliStderr(cleaned),
              content: cleaned,
            });
          }
        });

        child.on('close', (code, signal) => {
          if (settled) return;
          // The process exited before an `agent_settled` — flush any trailing
          // line, then resolve with the exit code as a fallback.
          if (lineBuf.trim()) {
            this.handleLine(lineBuf, output.emit, segment.emit, capture);
            lineBuf = '';
          }
          const exitCode = code ?? (signal ? 1 : 0);
          if (exitCode !== 0 && !abortController.signal.aborted) {
            segment.emit({
              type: 'error',
              content: `Pi CLI exited with code ${exitCode}`,
            });
          }
          finish(exitCode);
        });

        child.on('error', (err: Error) => {
          output.emit(`\n[Pi CLI Error] ${err.message}\n`);
          segment.emit({
            type: 'error',
            content: `Pi CLI Error: ${err.message}`,
          });
          finish(1);
        });
      });
    };

    const firstPrompt = buildTaskPrompt(
      {
        ...promptOptions,
        mcpToken: undefined,
        resumeRestoresContext: !!options.resumeSessionId && !!instructionPath,
        resumeDeliveredPreambles:
          options.resumeSessionId && instructionPath
            ? fullPromptPreambles({ ...promptOptions, mcpToken: undefined })
            : undefined,
      },
      this.name,
    );
    // No await between this check and the first spawnCli in runTurn. A
    // refusal leaves no child, so only the abort listener is removed.
    try {
      options.checkLaunch?.();
    } catch (error: unknown) {
      abortController.signal.removeEventListener('abort', onAbort);
      throw error;
    }
    const done = runTurn(firstPrompt, options.resumeSessionId, instructionPath);

    return {
      abort: abortController,
      done,
      onOutput: output.subscribe,
      onSegment: segment.subscribe,
      getSessionId: () => capturedSessionId,
      getPid: () => activeChild?.pid,
      getLanePolicyDelivery: () =>
        instructionPath ? 'system-prompt' : 'task-prompt',
      // Pi's channel is shared: the role rides the same system-prompt file
      // (or the same task prompt) as the policy.
      getRoleDelivery: () =>
        instructionPath ? 'system-prompt' : 'task-prompt',
      steer: (message: string): void => {
        // Mid-run steering targets the CURRENT child's stdin. NEVER a bare
        // `prompt` (Pi errors on that mid-run) — the dedicated `steer` request.
        if (activeChild) {
          writeRequest(activeChild, { type: 'steer', message });
        }
      },
      supportsContinuation: () => capturedSessionId != null,
      continue: async (message: string): Promise<ContinuationOutcome> => {
        // Every child that receives the append argument must find the file.
        // If rewriting fails, deliver the policy in the RPC prompt instead.
        let turnPath: string | undefined;
        if (fileChannel) {
          try {
            turnPath = await writeInstruction();
          } catch {
            turnPath = undefined;
          }
        }
        const turnMessage =
          fileChannel && !turnPath
            ? buildTaskPrompt(
                {
                  ...options,
                  task: message,
                  files: undefined,
                  mcpToken: undefined,
                },
                this.name,
              )
            : message;
        // The instruction write above awaits. A grant that began meanwhile
        // refuses the turn here; nothing awaits before the child spawns.
        options.checkLaunch?.();
        return { done: runTurn(turnMessage, capturedSessionId, turnPath) };
      },
      applyTurnSettings: async (
        settings: LaneTurnSettings,
      ): Promise<LaneTurnSettingsResult> => {
        const { model, reasoningEffort } = settings;
        if (
          reasoningEffort !== undefined &&
          !PI_LANE_EFFORTS.includes(reasoningEffort)
        )
          throw new LaneTurnSettingRefusal(
            'reasoningEffort',
            `Pi has no thinking level "${reasoningEffort}".`,
          );
        if (model !== undefined) {
          // An empty list (failed probe) takes the model unchecked and says so (M3).
          unverifiedModel.accept(model, await this.listModels());
          nextTurn.model = model;
        }
        if (reasoningEffort !== undefined)
          nextTurn.reasoningEffort = reasoningEffort;
        return {
          ...(model !== undefined ? { model } : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          appliesAt: 'next-spawn',
        };
      },
      listTurnOptions: async (): Promise<LaneTurnOptionsCatalog> => {
        const currentModel = nextTurn.model ?? options.model;
        const currentEffort =
          nextTurn.reasoningEffort ?? options.reasoningEffort;
        return {
          models: await this.listModels(),
          efforts: [...PI_LANE_EFFORTS],
          ...(currentModel ? { currentModel } : {}),
          ...(currentEffort ? { currentEffort } : {}),
          commands: [],
        };
      },
      outcomeUsageIsTurnTotal: true,
      usageScope: 'turn',
      getObservedNativeThreadId: () => capturedSessionId,
      reportedSession: () => ({
        model: reportedModel,
        effort: reportedEffort,
        efforts: { provenance: 'unknown' },
      }),
    };
  }

  /**
   * Parse one JSONL line and emit its raw text + structured segment(s).
   * Non-JSON / partial lines are skipped defensively. Returns `true` when the
   * line is the RPC-only `agent_settled` event (the caller resolves the turn).
   *
   * The `session` header carries the session id. The `get_state` response
   * carries session identity and native model and effort values.
   */
  private handleLine(
    line: string,
    emitOutput: (data: string) => void,
    emitSegment: (segment: CliOutputSegment) => void,
    capture: {
      onSessionId: (id: string | undefined) => void;
      onState: (state: z.infer<typeof piSessionStateSchema>) => void;
    },
  ): boolean {
    const trimmed = line.trim();
    if (!trimmed) return false;

    let event: PiEvent;
    try {
      event = JSON.parse(trimmed) as PiEvent;
    } catch {
      // degradation-audit: optional-capability - not a complete JSON object
      // (partial line / non-JSON banner); pi's stream output is interleaved
      // with plain text, so skipping the line is the documented defensive
      // behaviour, not a hidden parse bug.
      return false;
    }

    switch (event.type) {
      case 'session':
        // Session header line: capture the id, emit no segment.
        capture.onSessionId(event.id);
        return false;
      case 'response':
        if (event.command === 'get_state' && event.success === true) {
          const state = piSessionStateSchema.safeParse(event.data);
          if (state.success) capture.onState(state.data);
        }
        return false;
      case 'agent_settled':
        // RPC-only: fully idle, nothing queued — the turn is complete.
        return true;
      case 'agent_end':
        // Structural end of one agent pass. A retry follows when willRetry is
        // true, so we do NOT settle here — we wait for `agent_settled`.
        return false;
      case 'message_update':
        this.handleMessageUpdate(event, emitOutput, emitSegment);
        return false;
      case 'tool_execution_start':
        emitOutput(`[Tool] ${event.toolName ?? 'tool'}\n`);
        emitSegment({
          type: 'tool-call',
          toolName: event.toolName ?? 'tool',
          toolArgs:
            event.args !== undefined ? JSON.stringify(event.args) : undefined,
          content: '',
          toolCallId: event.toolCallId,
        });
        return false;
      case 'tool_execution_end': {
        const content =
          event.result !== undefined
            ? typeof event.result === 'string'
              ? event.result
              : JSON.stringify(event.result)
            : '';
        emitSegment({
          type: event.isError ? 'tool-result-error' : 'tool-result',
          toolName: event.toolName,
          content,
          toolCallId: event.toolCallId,
        });
        return false;
      }
      case 'error': {
        const message =
          typeof event.message === 'string'
            ? event.message
            : 'Unknown Pi error';
        emitOutput(`\n[Pi CLI Error] ${message}\n`);
        emitSegment({ type: 'error', content: message });
        return false;
      }
      default:
        // agent_start/turn_start/turn_end/queue_update/etc. are structural.
        return false;
    }
  }

  private readCompletionUsage(
    line: string,
  ): { type: 'message_end' | 'turn_end'; usage?: PiMessageUsage } | undefined {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      // degradation-audit: optional-capability - a non-JSON text line is not a
      // completion event; the normal output handler processes it.
      return undefined;
    }
    const assistantCompletion = z
      .object({
        type: z.enum(['message_end', 'turn_end']),
        message: z.object({ role: z.literal('assistant') }),
      })
      .safeParse(event);
    if (!assistantCompletion.success) return undefined;
    const parsed = piCompletionUsageSchema.safeParse(event);
    return parsed.success
      ? { type: parsed.data.type, usage: parsed.data.message }
      : { type: assistantCompletion.data.type };
  }

  /**
   * Map a `message_update` event to a text/thinking delta segment based on its
   * inner `assistantMessageEvent.type` (`text_delta` / `thinking_delta`).
   */
  private handleMessageUpdate(
    event: PiEvent,
    emitOutput: (data: string) => void,
    emitSegment: (segment: CliOutputSegment) => void,
  ): void {
    const inner = event.assistantMessageEvent;
    const delta = inner?.delta;
    if (!delta) return;

    if (inner?.type === 'thinking_delta') {
      emitOutput(delta);
      emitSegment({ type: 'thinking', content: delta });
    } else if (inner?.type === 'text_delta') {
      emitOutput(delta);
      emitSegment({ type: 'text', content: delta });
    }
  }
}
