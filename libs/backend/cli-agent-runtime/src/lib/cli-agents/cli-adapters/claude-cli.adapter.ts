import { randomUUID } from 'node:crypto';
import type { Logger } from '@ptah-extension/vscode-core';
import { EFFORT_LEVELS } from '@ptah-extension/shared';
import type {
  CliAdapterManifest,
  EffectiveCapabilitySet,
  CliOutputSegment,
  FlatStreamEventUnion,
  LanePermissionMode,
  LaneTurnInputCapabilities,
  PhaseDispatchV1,
} from '@ptah-extension/shared';
import type {
  ProviderAccountAdmissionPort,
  ProviderAccountPortRefusal,
} from '@ptah-extension/auth-providers-tokens';
import type {
  Options,
  SdkModuleLoader,
  SdkModelService,
  SdkPermissionHandler,
  UnattendedSessionPolicy,
  UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  limitSdkPermissionMode,
  readLimitedChildInstructions,
} from '@ptah-extension/agent-sdk';
import {
  buildClaudeLaneBootstrapOptions,
  buildClaudeSdkLaneOptions,
} from '../../claude/claude-sdk-lane-options';
import {
  ClaudeNamedLaneAdmission,
  claudeLaneRefusal,
  claudeLaneRefusalCode,
  claudeLaneForeignErrorClass,
  claudeSdkLanePrompts,
  claudeLaneTurnContent,
  CLAUDE_SDK_LANE_TURN_INPUT,
  type ClaudeLaneAccountPersistence,
  type ClaudeSdkLaneRunner,
  type ClaudeSdkLaneRunContext,
} from '../../claude/claude-sdk-lane-runner';
import type { PtahCliSpawnOptions } from '../../ptah-cli/helpers/ptah-cli-spawn-options.service';
import { createPromptMailbox } from '../../ptah-cli/helpers/ptah-cli-prompt-mailbox';
import { renderLaneCompletionContract } from '../lane-reporting-contract';
import type { ISdkProcessSpawner } from '../../spawn/sdk-process-spawner.port';
import {
  isReviewerOrTester,
  translateLaneSpawnPolicy,
} from '../lane-spawn-policy';
import { LANE_IMAGES_NAMED_RESUME_TEXT } from '../messaging/agent-effective-capabilities';
import { stripAnsiCodes } from './cli-adapter.utils';
import type {
  ClaudeCliAdapterContract,
  ClaudeCliCommandOptions,
  CliModelInfo,
  SdkHandle,
  LaneAccountBindingPort,
} from './cli-adapter.interface';

/** The native Claude lane's turn input: images also ride on a cold resume. */
export const CLAUDE_NATIVE_LANE_TURN_INPUT: LaneTurnInputCapabilities = {
  ...CLAUDE_SDK_LANE_TURN_INPUT,
  images: { ...CLAUDE_SDK_LANE_TURN_INPUT.images, onResume: true },
};

export function claudeLaneBashAllowlist(
  childAllowlist: readonly string[],
  limitedByChild = false,
): readonly string[] {
  const entries = childAllowlist.filter(
    (entry) => !/^git\s+(?:add|commit|push)/i.test(entry),
  );
  // A lane of a limited child gets no command its child could not run itself.
  if (limitedByChild) return [...new Set(entries)];
  return [...new Set([...entries, 'npx jest', 'npx tsc', 'npx eslint'])];
}

export interface ClaudeCliAdapterDependencies {
  readonly loader: Pick<
    SdkModuleLoader,
    'getQueryFunction' | 'getCliJsPath' | 'cachedCliVersionFor'
  >;
  readonly assembly: Pick<PtahCliSpawnOptions, 'assembleSpawnOptions'>;
  readonly unattended?: () => {
    registry: Pick<UnattendedSessionPolicyRegistry, 'register'>;
    bashAllowlist: UnattendedSessionPolicy['bashAllowlist'];
    permissionDenyWindowMs: number;
  };
  readonly runner: Pick<ClaudeSdkLaneRunner, 'run'>;
  readonly permissionHandler: Pick<
    SdkPermissionHandler,
    'getPermissionLevel' | 'createCallback'
  >;
  readonly processSpawner: ISdkProcessSpawner;
  readonly models: Pick<SdkModelService, 'getNativeClaudeModels'>;
  readonly policy: (cwd: string) => Promise<EffectiveCapabilitySet>;
  readonly syncHarness: (policy: EffectiveCapabilitySet) => Promise<void>;
  readonly planLimits: () => ClaudeSdkLaneRunContext['lanePlanLimits'];
  readonly admission: () => ProviderAccountAdmissionPort | null;
  /** Full persistence; the only port that may admit or persist a named lane. */
  readonly accountPersistence?: () => ClaudeLaneAccountPersistence | null;
  /**
   * Read-only binding authority used when full persistence is absent, so an
   * ambient continue of a never-bound session still resumes. It can never
   * admit, validate or persist a named binding.
   */
  readonly accountBindings?: () => LaneAccountBindingPort | null;
  readonly defaults: () => {
    model?: string;
    effort?: string;
    chatEffort?: string;
  };
}

/** Native Claude Agent SDK only. Construction and detection never start a query. */
export class ClaudeCliAdapter implements ClaudeCliAdapterContract {
  readonly name = 'claude' as const;
  readonly displayName = 'Claude';
  readonly roleChannel = 'system-prompt' as const;
  readonly supportsMcp = true;

  constructor(
    private readonly logger: Logger,
    private readonly deps: ClaudeCliAdapterDependencies,
  ) {}

  get accountBindings(): LaneAccountBindingPort | undefined {
    return (
      this.deps.accountPersistence?.() ??
      this.deps.accountBindings?.() ??
      undefined
    );
  }

  capabilities(permission?: LanePermissionMode): CliAdapterManifest {
    return {
      messaging: {
        steer: { state: 'supported' },
        interrupt: { state: 'supported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: this.roleChannel,
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'plan',
          networkModes: ['allow'],
        },
        ask: {
          state: 'supported',
          nativeMode: 'default',
          networkModes: ['allow'],
        },
        'auto-edit': {
          state: 'supported',
          nativeMode: 'acceptEdits',
          networkModes: ['allow'],
        },
        yolo: {
          state: 'supported',
          nativeMode: 'bypassPermissions',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: {
          state: 'unsupported',
          reason: 'The Claude SDK has no verified general network sandbox.',
        },
      },
      limitReader: { state: 'available', source: 'anthropic' },
      mcp: { state: 'supported' },
      // A cold resume starts a new SDK turn whose first prompt carries the
      // images (`runSdk` seeds the mailbox with image blocks).
      turnInput: CLAUDE_NATIVE_LANE_TURN_INPUT,
      usage: { timing: 'live' },
      prompts: claudeSdkLanePrompts(permission),
    };
  }

  async detect(): ReturnType<ClaudeCliAdapterContract['detect']> {
    const base = { cli: this.name, messagingMode: 'queue' as const };
    try {
      const path = await this.deps.loader.getCliJsPath();
      if (!path) return { ...base, installed: false };
      await this.deps.loader.getQueryFunction();
      return { ...base, installed: true, path };
    } catch {
      this.logger.debug(
        '[ClaudeCliAdapter] Claude SDK installation unavailable',
      );
      return { ...base, installed: false };
    }
  }

  parseOutput(raw: string): string {
    return stripAnsiCodes(raw);
  }

  /** Ptah fallback when the native model catalog has no effort metadata. */
  laneEfforts(): readonly string[] {
    return EFFORT_LEVELS;
  }

  async listModels(): Promise<CliModelInfo[]> {
    try {
      return (await this.deps.models.getNativeClaudeModels()).map((model) => {
        const entry = { id: model.value, name: model.displayName };
        if (model.supportsEffort === false) {
          return {
            ...entry,
            efforts: { provenance: 'native', supported: [], default: null },
          };
        }
        if (
          model.supportsEffort === true &&
          model.supportedEffortLevels?.length
        ) {
          return {
            ...entry,
            efforts: {
              provenance: 'native',
              supported: model.supportedEffortLevels,
              default: null,
            },
          };
        }
        return entry;
      });
    } catch {
      // degradation-audit: optional-capability - listing never runs inference;
      // an unreadable native catalog is the specified empty model list.
      this.logger.debug('[ClaudeCliAdapter] Native model catalog unavailable');
      return [];
    }
  }

  async runSdk(
    input: ClaudeCliCommandOptions & { readonly phase?: PhaseDispatchV1 },
  ): Promise<SdkHandle> {
    const lanePolicy = translateLaneSpawnPolicy(
      this.name,
      this.capabilities(),
      input,
    );
    // Built before any process exists: an image of unknown type rejects the
    // resume, it is never dropped. The named admission's first turn is text
    // only, so a named lane refuses images instead of losing them.
    const firstTurn = claudeLaneTurnContent(
      input.task,
      input.turnImages?.length ? { images: input.turnImages } : undefined,
    );
    if (input.turnImages?.length && input.accountAdmission)
      throw new Error(LANE_IMAGES_NAMED_RESUME_TEXT);
    const abortController = new AbortController();
    const named = await this.prepareNamed(input, abortController);
    let releasePolicy: (() => void) | undefined;
    let runnerOwnsPolicy = false;
    const disposePolicy = () => {
      abortController.signal.removeEventListener('abort', disposePolicy);
      releasePolicy?.();
      releasePolicy = undefined;
    };
    // Fixed word for the host step a named refusal happened in; the
    // admission reports its own sub-stage inside `bootstrap` and `launch`.
    let hostStep:
      | 'executable'
      | 'bootstrap'
      | 'assembly'
      | 'launch'
      | 'enqueue'
      | 'runner' = 'executable';
    // A launch refusal keeps its own error, also on a named lane. A named
    // lane runs the check inside `bootstrap` and `launch`, right before each
    // child starts and before the task prompt is released.
    let launchRefusal: unknown;
    const checkLaunch = (): void => {
      try {
        input.checkLaunch?.();
      } catch (error: unknown) {
        launchRefusal = error;
        throw error;
      }
    };
    try {
      const executable = await this.deps.loader.getCliJsPath();
      if (!executable) throw new Error('Claude executable is unavailable');
      const queryFn = await this.deps.loader.getQueryFunction();
      hostStep = 'bootstrap';
      if (named)
        await named.bootstrap(
          queryFn,
          buildClaudeLaneBootstrapOptions(
            named.route,
            named.certified,
            new AbortController(),
            this.deps.processSpawner,
          ),
          checkLaunch,
        );
      hostStep = 'assembly';
      const defaults = this.deps.defaults();
      const model = input.model?.trim() || defaults.model || '';
      const candidates = [input.reasoningEffort];
      if (!input.reasoningEffortResolved) {
        if (defaults.effort && defaults.effort !== 'inherit')
          candidates.push(defaults.effort);
        if (defaults.effort === 'inherit') candidates.push(defaults.chatEffort);
        if (isReviewerOrTester(input.role?.name, input.phaseKind))
          candidates.push('medium');
        candidates.push(defaults.chatEffort);
      }
      const effort = candidates.some(Boolean)
        ? await this.resolveEffort(candidates, model)
        : undefined;
      const policy = await this.deps.policy(input.workingDirectory);
      await this.deps.syncHarness(policy);
      const assembly = await this.deps.assembly.assembleSpawnOptions(
        {},
        input.workingDirectory,
        model || undefined,
        {
          parentSessionId: input.parentSessionId,
          ownSessionId: input.resumeSessionId,
          // An isolated lane gets no MCP servers and no saved memory.
          ...(input.attachMcp !== undefined
            ? { attachMcp: input.attachMcp }
            : {}),
        },
        input.agentId,
        input.role,
        policy,
        // A named child reads skills from its certified cwd, config dir and
        // setting sources; the built-in skill guard must scan those (R1, R2).
        named
          ? {
              cwd: named.certified?.cwd,
              claudeConfigDir: named.route.canonicalConfigDir,
              settingSources: named.certified?.settingSources,
            }
          : undefined,
        input.phase,
      );
      const agentIdHolder = { value: input.agentId };
      const routingId = `claude:${randomUUID()}`;
      // A limited lane does not load the project CLAUDE.md as a setting
      // source, so the host adds it as plain text. Text gives no permission.
      const limitedInstructions = input.limitedByChild
        ? await readLimitedChildInstructions(
            input.workingDirectory,
            (found, kept) =>
              this.logger.warn(
                '[ClaudeLane] Project instructions cut for a limited lane',
                { found, kept },
              ),
          )
        : undefined;
      const laneContract = renderLaneCompletionContract({
        taskFolder: input.taskFolder,
        deliverables: input.deliverables,
        canUsePtahMcp: !!input.agentId && !!assembly.mcpServers['ptah'],
        includeMessaging: true,
      });
      const agentName = input.role?.name ?? this.displayName;
      const unattended = this.deps.unattended;
      const options = buildClaudeSdkLaneOptions({
        assembly: {
          ...assembly,
          systemPromptContent: [
            assembly.systemPromptContent,
            laneContract,
            limitedInstructions,
          ]
            .filter(Boolean)
            .join('\n\n'),
        },
        ...(input.phase ? { phase: input.phase } : {}),
        authEnv: {},
        accountRoute: named?.route,
        launch: named?.certified,
        abortController,
        model,
        effort,
        cwd: input.workingDirectory,
        agentName,
        registerUnattended:
          unattended &&
          ((writableRoot) => {
            const { registry, bashAllowlist, permissionDenyWindowMs } =
              unattended();
            releasePolicy = registry.register(routingId, {
              bashAllowlist: claudeLaneBashAllowlist(
                bashAllowlist,
                input.limitedByChild === true,
              ),
              writableRoot,
              denyWindowMs: permissionDenyWindowMs,
              ownerLabel: 'the Claude CLI lane spawner',
              childLabel: agentName,
              ...(input.limitedByChild ? { limitedByChild: true } : {}),
            });
            abortController.signal.addEventListener('abort', disposePolicy, {
              once: true,
            });
            return { routingId, denyWindowMs: permissionDenyWindowMs };
          }),
        agentId: input.agentId,
        routingId,
        ...(input.limitedByChild ? { limitedByChild: true } : {}),
        resumeSessionId: input.resumeSessionId,
        parentSessionId: input.parentSessionId,
        cliAgentResolver: () => agentIdHolder.value,
        permissionHandler: this.deps.permissionHandler,
        // The callback follows the lane's resolved level, not the global chat level.
        lanePermissionLevel:
          lanePolicy.cli === 'claude' && lanePolicy.permissionMode
            ? lanePolicy.requested.permission
            : undefined,
        logger: this.logger,
        processSpawner: this.deps.processSpawner,
        executable,
        executableVersion: this.deps.loader.cachedCliVersionFor(executable),
        laneToolGate: input.laneToolGate,
      });
      if (lanePolicy.cli === 'claude' && lanePolicy.permissionMode) {
        // The translated mode is not limited-aware: `acceptEdits` would let
        // the CLI approve an in-root edit before `canUseTool` runs.
        options.permissionMode = limitSdkPermissionMode(
          lanePolicy.permissionMode,
          input.limitedByChild === true,
        );
        delete options.allowDangerouslySkipPermissions;
        if (lanePolicy.requested.permission === 'yolo') {
          options.allowDangerouslySkipPermissions = true;
          delete options.canUseTool;
        }
      }
      // An unresolved native model is the SDK default, never a tier alias.
      if (!model) delete options.model;
      if (named) {
        const now = Date.now();
        hostStep = 'launch';
        await named.launch(
          queryFn,
          options,
          {
            name: input.role?.name ?? this.displayName,
            workspaceId: input.workingDirectory,
            workingDirectory: input.workingDirectory,
            createdAt: now,
            lastActiveAt: now,
            totalCost: 0,
            totalTokens: { input: 0, output: 0 },
            isChildSession: true,
          },
          { message: input.task, sessionId: input.resumeSessionId },
          input.onAccountBinding,
          checkLaunch,
        );
      }
      hostStep = 'runner';
      // The named query owns its empty gate. The legacy mailbox remains seeded
      // only for ambient runs, including the configured native registry.
      const mailbox = createPromptMailbox(named ? '' : firstTurn);
      const outputCallbacks: Array<(data: string) => void> = [];
      const segmentCallbacks: Array<(segment: CliOutputSegment) => void> = [];
      const streamCallbacks: Array<(event: FlatStreamEventUnion) => void> = [];
      const segments: CliOutputSegment[] = [];
      const events: FlatStreamEventUnion[] = [];
      // handle.done settles the first turn. The runner disposes callbacks
      // only when the whole lane ends, including stream errors and aborts.
      const disposeCallbacks = () => {
        disposePolicy();
        outputCallbacks.length =
          segmentCallbacks.length =
          streamCallbacks.length =
            0;
        segments.length = events.length = 0;
      };
      const lanePlanLimits = this.deps.planLimits();
      try {
        // An ambient lane starts its query here. A named lane already started
        // its query and released its task prompt inside `launch` above, so
        // for it this check is only a backstop.
        checkLaunch();
        const handle = this.deps.runner.run({
          queryFn,
          named,
          options: { ...options, abortController },
          mailbox,
          providerId: 'claude-cli',
          agentName,
          agentIdHolder,
          lanePlanLimits,
          outputCallbacks,
          onSegment: (callback) => {
            segmentCallbacks.push(callback);
            for (const segment of segments.splice(0)) callback(segment);
          },
          onStreamEvent: (callback) => {
            streamCallbacks.push(callback);
            for (const event of events.splice(0)) callback(event);
          },
          emitOutput: (data) => {
            for (const callback of outputCallbacks) callback(data);
          },
          emitSegment: (segment) => {
            if (segmentCallbacks.length) {
              for (const callback of segmentCallbacks) callback(segment);
            } else {
              segments.push(segment);
            }
          },
          emitStreamEvent: (event) => {
            if (streamCallbacks.length) {
              for (const callback of streamCallbacks) callback(event);
            } else {
              if (events.length >= 5000) events.shift();
              events.push(event);
            }
          },
          disposeCallbacks,
          stopProxy: async () => undefined,
          // The runner exposes steer only when the manifest supports it.
          manifestSteer: this.capabilities().messaging.steer,
        }).handle;
        runnerOwnsPolicy = true;
        return {
          ...handle,
          ...(input.reasoningEffort !== undefined &&
            effort === undefined && {
              effortDelivery: { sent: null, disposition: 'lane-refused' },
            }),
          // The shared builder gated every tool path of this lane: the
          // PreToolUse hook (all permission modes) and `canUseTool`.
          ...(input.laneToolGate && { honorsLaneToolGate: true }),
          toolProfileApplied: Boolean(
            input.phase?.toolProfile.disallowedTools.length &&
            assembly.mcpServers['ptah'] &&
            input.phase.toolProfile.disallowedTools.every((name) =>
              options.disallowedTools?.includes(name),
            ),
          ),
        };
      } catch (error: unknown) {
        abortController.abort();
        throw error;
      }
    } catch (error: unknown) {
      if (named) {
        // Read before dispose: dispose aborts, and the diagnostic must name
        // the sub-stage the run stopped in, not the teardown.
        const diagnostic = named.launchDiagnostic;
        await named.dispose();
        if (launchRefusal !== undefined && error === launchRefusal) throw error;
        const code = claudeLaneRefusalCode(error);
        const errorClass = claudeLaneForeignErrorClass(error);
        this.logRefusal('launch', code, {
          hostStep,
          ...diagnostic,
          ...(errorClass ? { foreign: errorClass } : {}),
        });
        throw claudeLaneRefusal(code);
      }
      throw error;
    } finally {
      if (!runnerOwnsPolicy) disposePolicy();
    }
  }

  /**
   * Fixed-text refusal diagnostic: the code, a fixed stage word and, for the
   * launch stage, fixed sub-stage words, check booleans and a foreign error's
   * class name. No path, account value, error message or CLI text is logged.
   */
  private logRefusal(
    stage: 'request' | 'admission' | 'prepare' | 'timeout' | 'launch',
    code: ProviderAccountPortRefusal['code'],
    detail: Readonly<Record<string, unknown>> = {},
  ): void {
    this.logger.warn('[ClaudeCliAdapter] Named lane refused', {
      stage,
      code,
      ...detail,
    });
  }

  private async prepareNamed(
    input: ClaudeCliCommandOptions,
    abort: AbortController,
  ): Promise<ClaudeNamedLaneAdmission | undefined> {
    const request = input.accountAdmission;
    // Bound context must never silently downgrade through a direct caller.
    if (!request) {
      if (
        input.accountBinding !== undefined ||
        input.accountBindingId !== undefined
      )
        throw claudeLaneRefusal();
      return undefined;
    }
    const admission = this.deps.admission();
    if (!admission) {
      this.logRefusal('request', 'unavailable-storage');
      throw claudeLaneRefusal(
        'unavailable-storage',
        'Claude account admission is not available',
      );
    }
    const persistence = this.deps.accountPersistence?.();
    if (!persistence?.available) {
      this.logRefusal('request', 'unavailable-storage');
      throw claudeLaneRefusal('unavailable-storage');
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The admission port's own refusal code wins; otherwise the code the
    // failure carries (`identity-unproved` for any foreign error).
    let refusalCode: ProviderAccountPortRefusal['code'] | undefined;
    // The step a refusal came from, for the diagnostic log only.
    let stage: 'request' | 'admission' | 'prepare' | 'timeout' = 'request';
    const pending = (async () => {
      const lookup = input.resumeSessionId
        ? await persistence.lookupBySdkSession({
            provider: 'claude',
            sdkSessionId: input.resumeSessionId,
          })
        : undefined;
      if (input.resumeSessionId && lookup?.status !== 'bound')
        throw claudeLaneRefusal();
      const stored = lookup?.status === 'bound' ? lookup.binding : undefined;
      if (
        stored &&
        (stored.identity.kind !== 'known' ||
          (
            await persistence.validateResume({
              accountBinding: stored,
              accountBindingId: stored.runId,
            })
          ).code !== 'ok')
      )
        throw claudeLaneRefusal();
      // The stored binding is authoritative on resume. An explicit selection
      // must name the same account; omitted keeps the session's own account
      // (D27). Without a stored binding only an explicit named route is
      // admitted here.
      const selected = request.selection;
      if (
        stored &&
        (selected.kind === 'ambient' ||
          (selected.kind === 'named' &&
            selected.profileId !== stored.profileId))
      )
        throw claudeLaneRefusal('conflict');
      if (!stored && selected.kind !== 'named') throw claudeLaneRefusal();
      if (abort.signal.aborted) throw claudeLaneRefusal();
      stage = 'admission';
      const result = await admission.admitClaudeRoute({
        ...request,
        scope: 'lane',
        ...(stored
          ? {
              runId: stored.runId,
              selection: { kind: 'named', profileId: stored.profileId },
            }
          : {}),
      });
      if (result.code !== 'ok') {
        refusalCode = result.code;
        throw claudeLaneRefusal();
      }
      stage = 'prepare';
      if (result.resources.kind !== 'named') {
        await admission.releaseReservation({
          reservationId: result.reservation.reservationId,
          operationId: result.reservation.operationId,
          authEpoch: result.reservation.authEpoch,
          reason: 'startup-failure',
        });
        throw claudeLaneRefusal();
      }
      const named = new ClaudeNamedLaneAdmission(
        result.resources.route,
        result.resources.launch,
        result.reservation,
        admission,
        persistence,
        abort,
        this.logger,
        stored,
      );
      const route = named.route;
      if (
        abort.signal.aborted ||
        (stored &&
          (stored.provider !== route.provider ||
            stored.profileId !== route.profileId ||
            stored.routeFingerprint !== route.routeFingerprint ||
            stored.routeRevision !== route.routeRevision))
      ) {
        await named.dispose();
        throw claudeLaneRefusal();
      }
      return named;
    })();
    try {
      return await Promise.race([
        pending,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            stage = 'timeout';
            abort.abort();
            reject(claudeLaneRefusal());
          }, 15_000);
        }),
      ]);
    } catch (error: unknown) {
      const code = refusalCode ?? claudeLaneRefusalCode(error);
      this.logRefusal(stage, code);
      throw claudeLaneRefusal(code);
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolveEffort(
    candidates: readonly (string | undefined)[],
    model: string,
  ): Promise<Options['effort']> {
    try {
      const metadata = model
        ? (await this.deps.models.getNativeClaudeModels()).find(
            (entry) => entry.value === model,
          )
        : undefined;
      if (
        model &&
        (!metadata?.supportsEffort || !metadata.supportedEffortLevels?.length)
      )
        return undefined;
      for (const candidate of candidates) {
        // Installed SDK scale, without Codex's max -> xhigh conversion.
        if (
          (candidate === 'low' ||
            candidate === 'medium' ||
            candidate === 'high' ||
            candidate === 'xhigh' ||
            candidate === 'max') &&
          (!model || metadata?.supportedEffortLevels?.includes(candidate))
        )
          return candidate;
        if (candidate)
          this.logger.info(
            '[ClaudeCliAdapter] Not applied — configured precedence remains in effect',
          );
      }
    } catch {
      this.logger.debug(
        '[ClaudeCliAdapter] Effort metadata unavailable; retaining SDK default',
      );
    }
    return undefined;
  }
}
