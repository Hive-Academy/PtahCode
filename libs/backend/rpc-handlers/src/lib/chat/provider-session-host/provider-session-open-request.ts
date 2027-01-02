/**
 * Builds the pool request of one provider-session open, shared by the chat
 * host ports (send) and the history port (load): the binary from CLI
 * detection, the policy from the saved permission level, the Ptah MCP
 * attachment from the token the pool mints, and the session's own open
 * options (instructions, user MCP servers, tool profile). Detection and the
 * permission read run only when the pool opens a process: a send to a live
 * entry builds nothing. It also owns the approval relay:
 * a process opened for a history read is adopted by the next send, so the
 * runtime's approval sink forwards to whichever chat sink currently owns the
 * session instead of the sink present at open time.
 */
import { createHash } from 'node:crypto';
import {
  PTAH_MCP_PORT,
  ProviderSessionChatAdapterError,
} from '@ptah-extension/agent-sdk';
import type { CliDetectionService } from '@ptah-extension/cli-agent-runtime';
import { ptahMcpSessionUrl } from '@ptah-extension/codex-runtime';
import type {
  PiChatRuntimePort,
  ProviderApprovalSink,
  ProviderMcpAttachment,
} from '@ptah-extension/provider-session-contracts';
import {
  hasConsistentPiSessionPair,
  isCustomAcpProviderId,
  type PermissionLevel,
  type ProviderSessionProfileId,
  type SessionId,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { CustomAcpAgentsPort } from './custom-acp-agents-port';
import {
  customAcpBaseEnv,
  customAcpProcessFields,
  requireCustomAcpEntry,
  resolveCustomAcpOpen,
} from './custom-acp-open';
import type {
  ProviderSessionPoolOpenContext,
  ProviderSessionPoolRequest,
} from './provider-session-pool';
import type { ProviderSessionOpenOptions } from './provider-session-start-options';
import { PTAH_NATIVE_TOOL_POLICY } from '../ptah-native-tool-policy';

export interface ProviderSessionOpenRequestDeps {
  /** Each profile id is also the CLI type its binary is detected under. */
  readonly piRuntime?: Pick<PiChatRuntimePort, 'generation' | 'selection'>;
  readonly cliDetection: Pick<CliDetectionService, 'getDetection'>;
  /** Absent: this host offers no custom agents, and an open of one is refused. */
  readonly customAcpAgents?: CustomAcpAgentsPort;
  readSavedPermissionLevel(workspacePath: string): PermissionLevel;
  /** Whether the Ptah MCP server is running now (read at each open). */
  mcpServerRunning(): boolean;
  /**
   * Environment the provider process starts from. Electron passes
   * `laneAcpBaseEnv`, the same base every CLI lane gets: the host environment
   * with every provider credential, route and tier variable stripped and the
   * user's **own** exports of those restored from the captured ambient seed
   * (#1715, B9). Non-provider host variables still reach the agent as they
   * reach a lane. Ptah's MCP bearer is never put in it.
   */
  baseEnv(): Readonly<Record<string, string | undefined>>;
  /**
   * What the profile's agent puts in front of each Ptah MCP tool name (agy:
   * `mcp_ptah_lane_`), so the hint names the tools as the model sees them.
   * Absent, or `undefined` for a profile: the hint names no prefix.
   */
  ptahMcpToolPrefix?(profile: ProviderSessionProfileId): string | undefined;
  /**
   * The name the profile's agent gives Ptah's attachment (agy: `ptah_lane`).
   * A user server is never given it, and the hint names the server by it.
   */
  ptahMcpServerName?(profile: ProviderSessionProfileId): string | undefined;
  /** Non-secret revision for reuse. Only a new Gemini API process reads the key. */
  keyRevision?(providerId: 'gemini-api'): number | undefined;
  apiKeyEnv?(
    providerId: 'gemini-api',
    expectedRevision: number,
  ): Promise<Readonly<Record<string, string>> | undefined>;
  readonly logger: Pick<Logger, 'debug' | 'info'>;
}

/**
 * Added to the instructions only when Ptah's MCP attachment is part of the
 * open (a credential was minted and the server runs), so the model is never
 * told about tools it does not have.
 */
export function providerSessionPtahMcpHint(
  toolPrefix?: string,
  serverName?: string,
  toolProfile: 'coding' | 'apps' = 'coding',
): string {
  const names = toolPrefix
    ? `its tools (named \`${toolPrefix}<tool>\`, for example \`${toolPrefix}ptah_workspace_analyze\`)`
    : 'its ptah_* tools';
  const hint =
    toolProfile === 'coding'
      ? `Ptah's MCP server is attached. Its available tools appear as ${names}.\n\n${PTAH_NATIVE_TOOL_POLICY}`
      : `Ptah's MCP server is attached. Prefer ${names} listed for this session over native tools for supported operations.`;
  // Ptah keeps no persistent `ptah` entry in agy's shared config any more
  // (TASK_2026_2297), so the session's attachment is the only Ptah server
  // the agent lists. The hint names it so the model finds its tools.
  if (!serverName || serverName === 'ptah') return hint;
  return `${hint}\n\nPtah's server for this session is \`${serverName}\`.`;
}

export interface ProviderSessionOpenInput {
  readonly sessionId: SessionId;
  readonly providerId: string;
  readonly profile: ProviderSessionProfileId;
  /** Workspace identity for provider settings and the pool. Pi can open in a separate cwd. */
  readonly workspacePath: string;
  /** Stored native id; the pool attaches with `resume` or `load`. */
  readonly nativeSessionId?: string;
  readonly model?: string;
  readonly permission?: PermissionLevel;
  /** Main-chat send requires a live Ptah attachment; history reads do not. */
  readonly requirePtahMcp?: boolean;
  /**
   * The chat session's open options. Absent (a history read): the options
   * the chat last acquired this session with while it still owns it, so the
   * next send adopts the history process without a reopen; else Ptah MCP
   * whenever the server runs, no user servers, no instructions.
   */
  readonly open?: ProviderSessionOpenOptions;
}

export interface ProviderSessionOpenRequests {
  /** The pool request for one open; its build resolves the binary. */
  request(input: ProviderSessionOpenInput): ProviderSessionPoolRequest;
  /** Route the session's runtime approvals to this chat sink. */
  attachApprovals(sessionId: SessionId, sink: ProviderApprovalSink): void;
  /** The chat gave the session up: drop its sink and its remembered open options. */
  detachApprovals(sessionId: SessionId): void;
  detachAll(): void;
}

/** The Ptah MCP header name the ACP runtime forwards to the agent. */
const PTAH_MCP_AUTHORIZATION_HEADER = 'Authorization';

export function piRequestedModel(model?: string) {
  return model === 'default' ? undefined : model;
}

function piPoolRequest(
  input: ProviderSessionOpenInput,
  deps: ProviderSessionOpenRequestDeps,
  approvals: ProviderApprovalSink,
): Extract<ProviderSessionPoolRequest, { profile: 'pi' }> {
  const runtime = deps.piRuntime;
  const generation = runtime?.generation();
  if (!runtime || generation === undefined)
    throw new ProviderSessionChatAdapterError('unavailable', 'pi-runtime');
  // Chat start sends 'default' when no model is selected. Pi then uses its own selection.
  const requested = piRequestedModel(input.model);
  const cwd = input.open?.piCwd ?? input.workspacePath;
  const binding = {
    runId: input.sessionId,
    workspacePath: cwd,
    ...(input.open?.workspaceAlias
      ? { workspaceAlias: input.open.workspaceAlias }
      : {}),
    model: requested,
    nativeSessionId: input.nativeSessionId,
  };
  const selected = runtime.selection(binding);
  if (!selected?.model.trim() || (requested && requested !== selected.model))
    throw new ProviderSessionChatAdapterError('unavailable', 'pi-source');
  const { model, source } = selected;
  if (
    !['anthropic', 'unsloth-local'].includes(source.sourceId) ||
    !source.connectionId.trim() ||
    (source.sourceId === 'anthropic' && source.connectionId !== 'anthropic') ||
    !Number.isSafeInteger(source.keyRevision) ||
    source.keyRevision < 0 ||
    !Number.isSafeInteger(source.consentRevision) ||
    source.consentRevision < 0
  )
    throw new ProviderSessionChatAdapterError('unavailable', 'pi-source');
  const snapshot = {
    sourceId: source.sourceId,
    connectionId: source.connectionId,
    keyRevision: source.keyRevision,
    consentRevision: source.consentRevision,
  };
  const toolProfile = input.open?.piToolProfile ?? 'disabled';
  const instructions = input.open?.instructions;
  const openOptionsKey = createHash('sha256')
    .update(
      JSON.stringify([
        generation,
        input.workspacePath,
        cwd,
        snapshot,
        model,
        toolProfile,
        input.open?.piPolicyFingerprint,
        instructions,
      ]),
    )
    .digest('hex');
  return {
    profile: 'pi',
    providerId: 'ptah-pi',
    workspaceRoot: input.workspacePath,
    nativeSessionId: input.nativeSessionId,
    openOptionsKey,
    assertCurrent() {
      if (runtime.generation() !== generation)
        throw new ProviderSessionChatAdapterError('unavailable', 'pi-runtime');
      const current = runtime.selection(binding);
      if (
        current?.model !== model ||
        current.source.sourceId !== snapshot.sourceId ||
        current.source.connectionId !== snapshot.connectionId ||
        current.source.keyRevision !== snapshot.keyRevision ||
        current.source.consentRevision !== snapshot.consentRevision
      )
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'pi-source-changed',
        );
    },
    build: ({ attach }) => ({
      profile: 'pi',
      consumer: 'chat',
      ...(binding.workspaceAlias
        ? { workspaceAlias: binding.workspaceAlias }
        : {}),
      model,
      source: snapshot,
      toolProfile,
      instructions,
      attach,
      runId: input.sessionId,
      approvals,
      policy: {
        cwd,
        permission:
          input.permission ??
          deps.readSavedPermissionLevel(input.workspacePath),
      },
    }),
  };
}

export function createProviderSessionOpenRequests(
  deps: ProviderSessionOpenRequestDeps,
): ProviderSessionOpenRequests {
  const sinks = new Map<SessionId, ProviderApprovalSink>();
  /** The open options of each session a chat owns, for its history reads. */
  const chatOpen = new Map<
    SessionId,
    NonNullable<ProviderSessionOpenInput['open']>
  >();

  const relay = (sessionId: SessionId): ProviderApprovalSink => ({
    request(request, signal) {
      const sink = sinks.get(sessionId);
      if (sink) return sink.request(request, signal);
      // No chat owns the session (a history-only open): an approval is never
      // granted without a user, so the runtime's request is cancelled.
      deps.logger.debug('Provider-session approval has no chat owner.', {
        code: 'provider-session-approval-unowned',
      });
      return Promise.resolve('cancel');
    },
  });

  const ptahMcp = (
    input: ProviderSessionOpenInput,
    context: ProviderSessionPoolOpenContext,
  ): readonly ProviderMcpAttachment[] => {
    if (input.open?.ptahMcp === false) return [];
    if (!context.mcpToken || !deps.mcpServerRunning()) return [];
    // The routing segment is the session id: the pool binds the credential
    // to it, so the URL and the token name the same caller.
    const sessionUrl = ptahMcpSessionUrl(
      PTAH_MCP_PORT,
      input.sessionId,
      input.workspacePath,
    );
    // Same suffix as Claude chat; the credential carries the same profile.
    const url =
      input.open?.mcpToolProfile === 'apps'
        ? `${sessionUrl}/profile/apps`
        : sessionUrl;
    // Pathname only: the token travels in the header, never in a log line.
    deps.logger.info('Ptah MCP is attached to the provider session.', {
      code: 'ptah-mcp-attached',
      path: new URL(url).pathname,
    });
    return [
      {
        name: 'ptah',
        url,
        headers: [
          {
            name: PTAH_MCP_AUTHORIZATION_HEADER,
            value: `Bearer ${context.mcpToken}`,
          },
        ],
      },
    ];
  };

  /**
   * User servers in attach order; a user server never takes Ptah's name nor
   * the name the agent gives Ptah's attachment (agy `ptah_lane`, review
   * moderate 7), which the narrower-mode grants trust.
   */
  const userMcp = (input: ProviderSessionOpenInput) => {
    const reserved = new Set([
      'ptah',
      deps.ptahMcpServerName?.(input.profile) ?? 'ptah',
    ]);
    return (input.open?.userMcp ?? []).filter(
      (server) => !reserved.has(server.name),
    );
  };

  /** Ptah's entry first and authoritative: a user server never takes its name. */
  const mcp = (
    input: ProviderSessionOpenInput,
    context: ProviderSessionPoolOpenContext,
  ): readonly ProviderMcpAttachment[] => [
    ...ptahMcp(input, context),
    ...userMcp(input),
  ];

  /**
   * What a running process cannot change: whether Ptah MCP is attached, its
   * tool profile, and the user servers. Hashed, so header and env values are
   * not kept as text. A history read keys with the owning chat's options,
   * or as Ptah MCP only when no chat owns the session.
   */
  const openOptionsKey = (
    input: ProviderSessionOpenInput,
    keyRevision?: number,
    customAcp?: object,
  ): string =>
    createHash('sha256')
      .update(
        JSON.stringify({
          providerId: input.providerId,
          keyRevision,
          ptahMcp: input.open?.ptahMcp !== false,
          toolProfile: input.open?.mcpToolProfile === 'apps' ? 'apps' : null,
          userMcp: userMcp(input),
          customAcp,
        }),
      )
      .digest('hex');

  /**
   * The session's instructions plus the Ptah MCP hint, the hint only when
   * Ptah's attachment is part of this open.
   */
  const instructionsOf = (
    input: ProviderSessionOpenInput,
    attachments: readonly ProviderMcpAttachment[],
  ): string | undefined => {
    const ptahAttached = attachments.some(
      (attachment) => attachment.name === 'ptah',
    );
    const parts = [
      input.open?.instructions ?? '',
      ptahAttached
        ? providerSessionPtahMcpHint(
            deps.ptahMcpToolPrefix?.(input.profile),
            deps.ptahMcpServerName?.(input.profile),
            input.open?.mcpToolProfile === 'apps' ? 'apps' : 'coding',
          )
        : '',
    ].filter((part) => part.length > 0);
    return parts.length > 0 ? parts.join('\n\n') : undefined;
  };

  /** A chat request is remembered; a history read borrows the chat's options. */
  const withChatOpen = (
    input: ProviderSessionOpenInput,
  ): ProviderSessionOpenInput => {
    if (input.open) {
      chatOpen.set(input.sessionId, input.open);
      return input;
    }
    const open = chatOpen.get(input.sessionId);
    return open ? { ...input, open } : input;
  };

  /**
   * A custom agent gets the user's content and nothing else from Ptah: no
   * instructions, no Ptah MCP hint, no user servers, and Ptah's tools only
   * when its entry and the chat's open options both turn them on. A history read
   * that no chat owns has no options, because nobody read the workspace policy
   * for it, so it attaches none. Its program comes from the entry, never from CLI detection.
   */
  const customAcpPoolRequest = (
    requested: ProviderSessionOpenInput,
    approvals: ProviderApprovalSink,
  ): ProviderSessionPoolRequest => {
    const port = deps.customAcpAgents;
    const { providerId } = requested;
    if (!port)
      throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
    const entry = requireCustomAcpEntry(port, providerId);
    const ptahTools =
      entry.ptahTools === 'on' && requested.open?.ptahMcp === true;
    const input: ProviderSessionOpenInput = {
      ...requested,
      open: {
        ptahMcp: ptahTools,
        userMcp: [],
        ...(requested.open?.mcpToolProfile
          ? { mcpToolProfile: requested.open.mcpToolProfile }
          : {}),
      },
    };
    const processFields = customAcpProcessFields(port, entry);
    const started = JSON.stringify(processFields);
    const model = piRequestedModel(input.model);
    return {
      profile: 'custom-acp',
      providerId,
      workspaceRoot: input.workspacePath,
      ...(input.nativeSessionId
        ? { nativeSessionId: input.nativeSessionId }
        : {}),
      ptahMcp: ptahTools,
      ...(ptahTools && input.requirePtahMcp ? { requirePtahMcp: true } : {}),
      ...(input.open?.mcpToolProfile === 'apps'
        ? { toolProfile: 'apps' as const }
        : {}),
      keyRevision: port.revision(entry.id),
      openOptionsKey: openOptionsKey(input, undefined, processFields),
      // The user may edit or delete the agent or its secrets while the open waits.
      assertCurrent() {
        const now = requireCustomAcpEntry(port, providerId);
        if (JSON.stringify(customAcpProcessFields(port, now)) !== started)
          throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      },
      resolveCustomAcp: () => resolveCustomAcpOpen(port, entry),
      build: (context) => {
        if (!context.customAcp)
          throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
        return {
          profile: 'custom-acp',
          binaryPath: context.customAcp.binaryPath,
          policy: {
            permission:
              input.permission ??
              deps.readSavedPermissionLevel(input.workspacePath),
            cwd: input.workspacePath,
          },
          ...(model ? { model } : {}),
          mcp: mcp(input, context),
          ...(context.attach ? { attach: context.attach } : {}),
          approvals,
          baseEnv: customAcpBaseEnv(deps.baseEnv()),
          consumer: 'chat',
          runId: input.sessionId,
        };
      },
    };
  };

  return {
    request(requested) {
      const profile = requested.profile;
      if (!hasConsistentPiSessionPair(requested.providerId, profile))
        throw new ProviderSessionChatAdapterError(
          'unavailable',
          'provider-profile-mismatch',
        );
      if (
        isCustomAcpProviderId(requested.providerId) !==
        (profile === 'custom-acp')
      )
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      const input = withChatOpen(requested);
      const approvals = relay(input.sessionId);
      if (profile === 'pi') return piPoolRequest(input, deps, approvals);
      if (profile === 'custom-acp')
        return customAcpPoolRequest(input, approvals);
      const api = input.providerId === 'gemini-api';
      const agy = input.profile === 'antigravity';
      if (agy !== (api || input.providerId === 'antigravity-cli'))
        throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      const keyRevision = api ? deps.keyRevision?.('gemini-api') : undefined;
      const assertCurrent = (): void => {
        if (
          api &&
          (keyRevision === undefined ||
            deps.keyRevision?.('gemini-api') !== keyRevision)
        )
          throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
      };
      return {
        profile,
        workspaceRoot: input.workspacePath,
        ...(input.nativeSessionId
          ? { nativeSessionId: input.nativeSessionId }
          : {}),
        ...(input.open?.ptahMcp === false ? { ptahMcp: false } : {}),
        ...(input.requirePtahMcp ? { requirePtahMcp: true } : {}),
        ...(input.open?.mcpToolProfile === 'apps'
          ? { toolProfile: 'apps' as const }
          : {}),
        providerId: input.providerId,
        ...(api ? { keyRevision, assertCurrent } : {}),
        openOptionsKey: openOptionsKey(input, keyRevision),
        build: async (context) => {
          const detection = await deps.cliDetection.getDetection(profile);
          if (!detection?.installed || !detection.path)
            throw new ProviderSessionChatAdapterError('unavailable', 'acquire');
          const attachments = mcp(input, context);
          const instructions = instructionsOf(input, attachments);
          const baseEnv = { ...deps.baseEnv() };
          for (const name of Object.keys(baseEnv)) {
            if (name.toUpperCase() === 'GEMINI_API_KEY') delete baseEnv[name];
          }
          let apiKeyEnv: { GEMINI_API_KEY: string } | undefined;
          if (api) {
            assertCurrent();
            try {
              const env =
                keyRevision === undefined
                  ? undefined
                  : await deps.apiKeyEnv?.('gemini-api', keyRevision);
              const key = env?.['GEMINI_API_KEY']?.trim();
              if (key) apiKeyEnv = { GEMINI_API_KEY: key };
            } catch {
              // Store exceptions may contain the credential. Fail closed below.
            }
            if (!apiKeyEnv)
              throw new ProviderSessionChatAdapterError(
                'unavailable',
                'acquire',
              );
            assertCurrent();
          }
          return {
            profile,
            binaryPath: detection.path,
            policy: {
              permission:
                input.permission ??
                deps.readSavedPermissionLevel(input.workspacePath),
              cwd: input.workspacePath,
            },
            ...(input.model ? { model: input.model } : {}),
            mcp: attachments,
            // On every open, an attach too: the runtime decides per profile
            // whether a restored session is sent them again.
            ...(instructions ? { instructions } : {}),
            ...(context.attach ? { attach: context.attach } : {}),
            approvals,
            baseEnv,
            ...(agy
              ? {
                  credentialKind: api
                    ? ('api-key' as const)
                    : ('cli-sign-in' as const),
                }
              : {}),
            ...(apiKeyEnv ? { apiKeyEnv } : {}),
            consumer: 'chat',
            runId: input.sessionId,
          };
        },
      };
    },
    attachApprovals(sessionId, sink) {
      sinks.set(sessionId, sink);
    },
    detachApprovals(sessionId) {
      sinks.delete(sessionId);
      chatOpen.delete(sessionId);
    },
    detachAll() {
      sinks.clear();
      chatOpen.clear();
    },
  };
}
