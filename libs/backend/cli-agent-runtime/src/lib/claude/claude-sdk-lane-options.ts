import { tmpdir } from 'node:os';
import {
  includesUserSettingSource,
  SessionId,
  type AuthEnv,
  type LanePermissionMode,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  ClaudeAccountRoute,
  ClaudeAccountNamedRoute,
  ClaudeCertifiedLaunchContext,
} from '@ptah-extension/auth-providers-tokens';
import {
  ClaudeCertifiedLaunchRefusal,
  assertCertifiedLaunch,
  buildFlagSettingsArg,
  buildSafeEnv,
  buildSessionName,
  certifiedNamedEnv,
  deriveWorkspaceLabel,
  secureMcpServersDelivery,
  type ClaudeActualLaunch,
  type Options,
  type SdkPermissionHandler,
} from '@ptah-extension/agent-sdk';
// Type-only: a value import would load agent-generation and its ESM-only
// workspace-intelligence chain into every registry spec.
import type { PtahSpawnAssembly } from '../ptah-cli/helpers/ptah-cli-spawn-options.service';
import { blankToUndefined } from '../ptah-cli/helpers/ptah-cli-registry.utils';
import { stripAnsiCodes } from '../cli-agents/cli-adapters/cli-adapter.utils';
import { classifyCliStderr } from '../cli-agents/cli-adapters/cli-stderr-severity';
import type { ISdkProcessSpawner } from '../spawn/sdk-process-spawner.port';
import type { LaneToolGate } from '../cli-agents/cli-adapters/cli-adapter.interface';
import { withLaneToolGate } from './lane-admission-gate';

/**
 * Child env for a lane. Ambient lanes keep the safe env. A named lane gets the
 * certified env only: no safe-env or auth-env entry reaches it, and a named
 * route without a certified launch throws `identity-unproved`.
 */
export function buildClaudeLaneEnv(
  authEnv: AuthEnv,
  accountRoute?: ClaudeAccountRoute,
  launch?: ClaudeCertifiedLaunchContext,
): Record<string, string | undefined> {
  if (accountRoute?.kind === 'named')
    return certifiedNamedEnv(accountRoute, launch);
  return buildSafeEnv(authEnv);
}

/** The launch values an SDK child would start with, as the certified check reads them. */
export function claudeActualLaunch(options: Options): ClaudeActualLaunch {
  const settings = options.settings;
  return {
    executablePath: options.pathToClaudeCodeExecutable,
    env: options.env ?? {},
    cwd: options.cwd,
    settingSources: options.settingSources,
    flagSettings:
      settings === undefined || typeof settings === 'string'
        ? settings
        : JSON.stringify(settings),
    managedSettings: options.managedSettings,
    extraArgs: options.extraArgs,
  };
}

/**
 * Control-only bootstrap; no workspace, role, resume, hooks or task material.
 * The executable is the certified one: it is the CLI JS path only on a
 * direct-execution installation, and the installation path otherwise.
 * Throws `ClaudeCertifiedLaunchRefusal` unless the options match the certified
 * launch in `bootstrap` mode.
 */
export function buildClaudeLaneBootstrapOptions(
  accountRoute: ClaudeAccountNamedRoute,
  launch: ClaudeCertifiedLaunchContext | undefined,
  abortController: AbortController,
  processSpawner: ISdkProcessSpawner,
): Options {
  if (!launch) throw new ClaudeCertifiedLaunchRefusal('identity-unproved');
  const options: Options = {
    cwd: tmpdir(),
    abortController,
    pathToClaudeCodeExecutable: launch.executable.sdkExecutablePath,
    env: buildClaudeLaneEnv({}, accountRoute, launch),
    systemPrompt: '',
    settingSources: [],
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    mcpServersDelivery: 'argv',
    persistSession: false,
    maxTurns: 1,
    canUseTool: async () => ({
      behavior: 'deny',
      message: 'Account admission pending.',
    }),
    spawnClaudeCodeProcess: (spawnOptions) =>
      processSpawner.spawn(spawnOptions, {}),
  };
  assertCertifiedLaunch(launch, claudeActualLaunch(options), 'bootstrap');
  return options;
}

interface LanePolicyRegistration {
  routingId: string;
  denyWindowMs: number;
}

export interface ClaudeSdkLaneOptionsInput {
  assembly: PtahSpawnAssembly;
  authEnv: AuthEnv;
  accountRoute?: ClaudeAccountRoute;
  /** Certified launch of a named route; a named route without it throws. */
  launch?: ClaudeCertifiedLaunchContext;
  abortController: AbortController;
  model: string;
  effort?: Options['effort'];
  cwd: string;
  agentName: string;
  agentId?: string;
  routingId: string;
  resumeSessionId?: string;
  parentSessionId?: string;
  cliAgentResolver?: () => string | undefined;
  permissionHandler: Pick<
    SdkPermissionHandler,
    'getPermissionLevel' | 'createCallback'
  >;
  /** Effective lane permission, when a lane policy was resolved. */
  lanePermissionLevel?: LanePermissionMode;
  /** Install a lane-local policy and return its unique callback routing hint. */
  registerUnattended?: (cwd: string) => LanePolicyRegistration;
  /**
   * The lane runs for a child session below yolo. It always gets its own
   * policy under its own routing key; without one, the lane does not start.
   */
  limitedByChild?: boolean;
  logger: Logger;
  processSpawner: ISdkProcessSpawner;
  /** Ambient executable; a named lane uses the certified one instead. */
  executable?: string;
  /** `--version` of the ambient executable, when known. */
  executableVersion?: string;
  /** Phase tool profile. Its denials are appended to the built-in preset. */
  phase?: {
    readonly toolProfile?: { readonly disallowedTools?: readonly string[] };
  };
  /**
   * Manager pause probe. When present, new tool calls are denied while it
   * returns a notice (see `withLaneToolGate`); absent leaves the options as is.
   */
  laneToolGate?: LaneToolGate;
}

/**
 * Preset names stay in their order. Phase names that are not already in the
 * preset are appended, once each. Blank names are ignored. No phase, or an
 * empty list, is the preset copy.
 */
export function mergePhaseDisallowedTools(
  preset: readonly string[],
  phase: ClaudeSdkLaneOptionsInput['phase'],
): string[] {
  const merged = [...preset];
  const seen = new Set(preset);
  const extra = phase?.toolProfile?.disallowedTools;
  if (!extra) return merged;
  for (const name of extra) {
    if (
      typeof name !== 'string' ||
      name.trim().length === 0 ||
      seen.has(name)
    ) {
      continue;
    }
    seen.add(name);
    merged.push(name);
  }
  return merged;
}

/** Complete effective options for both configured and native Claude lanes. */
export function buildClaudeSdkLaneOptions(
  input: ClaudeSdkLaneOptionsInput,
): Options {
  const {
    assembly,
    authEnv,
    accountRoute,
    launch,
    abortController,
    model,
    effort,
    cwd,
    agentName,
    agentId,
    routingId,
    resumeSessionId,
    parentSessionId,
    cliAgentResolver,
    permissionHandler,
    lanePermissionLevel,
    registerUnattended,
    limitedByChild,
    logger,
    processSpawner,
    executable,
  } = input;
  // First: a named route without a certified launch throws here, before any
  // other option is assembled.
  const env = buildClaudeLaneEnv(authEnv, accountRoute, launch);
  const certified = accountRoute?.kind === 'named' ? launch : undefined;
  const handleChildStderr = (data: string) => {
    if (accountRoute?.kind === 'named') {
      logger.debug('[ClaudeLane] Child diagnostic received.');
      return;
    }
    const isError = classifyCliStderr(stripAnsiCodes(data).trim()) === 'error';
    const message = `[PtahCliRegistry] Agent "${agentName}" stderr: ${data}`;
    if (isError) {
      logger.warn(message);
    } else {
      logger.debug(message);
    }
  };

  const extraArgs: Record<string, string | null> = {
    'replay-user-messages': null,
  };
  const sessionName = buildSessionName({
    role: agentName,
    workspaceLabel: deriveWorkspaceLabel(cwd),
    uniqueSuffix: (agentId ?? '').slice(0, 6),
  });
  if (sessionName) {
    extraArgs['name'] = sessionName;
  } else if (agentId) {
    logger.warn(
      '[PtahCliRegistry] Could not compose a session name — spawning without ' +
        '--name, so the CLI derives one',
      { agentConfigId: routingId },
    );
  } else {
    logger.debug(
      '[PtahCliRegistry] No reserved agent id for this spawn — the CLI ' +
        'derives the session name',
      { agentConfigId: routingId },
    );
  }

  if (limitedByChild && certified) {
    // A certified launch fixes its setting sources, so it cannot drop the
    // project and local ones. Fail closed.
    throw new Error(
      'A lane of a limited child session cannot use a named account route, because that route loads project and local settings.',
    );
  }
  const effectiveCwd = certified ? certified.cwd : cwd;
  const options: Options = {
    abortController,
    model,
    effort: effort || undefined,
    cwd: effectiveCwd,
    systemPrompt:
      assembly.systemPromptMode === 'standalone' && assembly.systemPromptContent
        ? assembly.systemPromptContent
        : {
            type: 'preset' as const,
            preset: 'claude_code' as const,
            append: assembly.systemPromptContent,
          },
    tools: {
      type: 'preset' as const,
      preset: 'claude_code' as const,
    },
    // Claude built-ins off unless opted in (TASK_2026_853). An SDK option, so
    // it holds on ambient, named and proxied routes and on either policy path.
    // Phase denials follow the preset and do not reorder it.
    disallowedTools: mergePhaseDisallowedTools(
      assembly.builtinPolicy.disallowedTools,
      input.phase,
    ),
    mcpServers: assembly.mcpServers,
    settings: buildFlagSettingsArg(
      { outputStyleName: assembly.outputStyleName },
      'accept',
      logger,
      assembly.autoCompact,
      assembly.capabilityFlags,
      undefined,
      undefined,
      true,
    ),
    ...assembly.capabilityIsolation,
    extraArgs,
    ...resolveClaudeLanePermissionOptions(
      permissionHandler,
      logger,
      // The owner has the prompt tab. The SDK still resumes the lane's own session.
      blankToUndefined(parentSessionId) ??
        blankToUndefined(resumeSessionId) ??
        routingId,
      cliAgentResolver,
      lanePermissionLevel,
      registerUnattended && (() => registerUnattended(effectiveCwd)),
      limitedByChild === true,
    ),
    // A limited lane takes no permission rules, hooks or tool servers from
    // project or local files: the child can write those files.
    settingSources: certified
      ? [...certified.settingSources]
      : limitedByChild
        ? includesUserSettingSource(authEnv['ANTHROPIC_BASE_URL'])
          ? (['user'] as const)
          : ([] as const)
        : (['user', 'project', 'local'] as const),
    includePartialMessages: true,
    persistSession: true,
    ...(resumeSessionId && { resume: resumeSessionId }),
    env,
    stderr: handleChildStderr,
    spawnClaudeCodeProcess: (spawnOptions) =>
      processSpawner.spawn(spawnOptions, {
        onStderr: handleChildStderr,
      }),
    hooks: assembly.hooks,
    pathToClaudeCodeExecutable: certified
      ? certified.executable.sdkExecutablePath
      : executable,
  };
  // Keep the MCP bearer token off argv (TASK_2026_2392). A certified env is
  // digest-checked, so a certified launch on an old Claude Code is refused.
  // `env` above is always set on `options` already; pass it through
  // explicitly rather than let this widen to the live host env (#1715, B12).
  secureMcpServersDelivery(options, {
    claudeVersion: certified
      ? certified.executable.version
      : input.executableVersion,
    envLocked: certified !== undefined,
    env: options.env ?? {},
  });
  // Last, so the gate sees the final hooks and permission callback.
  return withLaneToolGate(options, input.laneToolGate);
}

export function resolveClaudeLanePermissionOptions(
  permissionHandler: Pick<
    SdkPermissionHandler,
    'getPermissionLevel' | 'createCallback'
  >,
  logger: Logger,
  routingId: string,
  cliAgentResolver?: () => string | undefined,
  lanePermissionLevel?: LanePermissionMode,
  registerUnattended?: () => LanePolicyRegistration,
  limitedByChild = false,
): {
  permissionMode: Options['permissionMode'];
  canUseTool?: ReturnType<SdkPermissionHandler['createCallback']>;
  allowDangerouslySkipPermissions?: boolean;
} {
  const level = lanePermissionLevel ?? permissionHandler.getPermissionLevel();
  const LEVEL_TO_SDK_MODE: Record<
    string,
    NonNullable<Options['permissionMode']>
  > = {
    yolo: 'bypassPermissions',
    'auto-edit': 'acceptEdits',
    ask: 'default',
    plan: 'plan',
  };

  // `acceptEdits` approves an edit in the working directory in the CLI's own
  // check, before `canUseTool` runs. A limited lane uses `default` so its
  // policy sees every call.
  const sdkMode =
    limitedByChild && level === 'auto-edit'
      ? 'default'
      : (LEVEL_TO_SDK_MODE[level] ?? 'default');

  if (limitedByChild && (sdkMode === 'bypassPermissions' || !registerUnattended)) {
    // Fail closed: a limited lane never runs without its own policy.
    throw new Error(
      'A lane of a limited child session needs its own permission policy, and none can be registered.',
    );
  }

  if (sdkMode === 'bypassPermissions') {
    logger.info(
      '[PtahCliRegistry] YOLO mode: using bypassPermissions for subagent',
    );
    return {
      permissionMode: sdkMode,
      allowDangerouslySkipPermissions: true,
    };
  }

  const routableSessionId = SessionId.safeParse(routingId) ?? undefined;
  // Never share a policy across lanes with the same malformed session id.
  // A limited lane always registers, whatever its level or session id.
  const policy = limitedByChild || (!routableSessionId && level === 'auto-edit')
    ? registerUnattended?.()
    : undefined;
  if (policy) {
    const { denyWindowMs } = policy;
    const outcome = denyWindowMs > 0
      ? `prompt for up to ${denyWindowMs} ms, then deny without approval (deny earlier if delivery fails)`
      : 'deny immediately without a prompt (0 ms)';
    logger.info(`[ClaudeLane] Unattended policy for out-of-policy calls: ${outcome}`, {
      routingHint: policy.routingId, sdkMode, level, denyWindowMs,
    });
  } else if (!routableSessionId) {
    logger.warn(
      `[PtahCliRegistry] Spawned agent has no routable session id — tool prompts reach the agent monitor panel only, and auto-deny on timeout if that panel is not listening`,
      { routingHint: routingId, sdkMode, level },
    );
  }
  logger.info(
    `[PtahCliRegistry] Permission mode for subagent: ${sdkMode} (level: ${level})`,
    { sessionId: routableSessionId ?? null, hasCanUseTool: true },
  );
  return {
    permissionMode: sdkMode,
    canUseTool: permissionHandler.createCallback(
      routableSessionId,
      cliAgentResolver,
      undefined,
      // A limited lane keeps its start level; a later global yolo cannot lift it.
      lanePermissionLevel === undefined && !limitedByChild
        ? undefined
        : () => lanePermissionLevel ?? level,
      policy?.routingId ?? routingId,
    ),
  };
}
