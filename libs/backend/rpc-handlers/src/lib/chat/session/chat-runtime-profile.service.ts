import { realpathSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { inject, injectable } from 'tsyringe';
import {
  SDK_TOKENS,
  legacyClaudeSessionRuntimeIdentity,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  type ResolvedExecutionProfile,
  type WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import {
  PLATFORM_TOKENS,
  isUnsafeWorkspacePath,
  type IPlatformInfo,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  MESSAGE_TYPES,
  resolveNativeSessionProvider,
  type NativeSessionRestoreInput,
  type AgentSessionStartConfig,
  type AgentSessionResumeConfig,
  type FlatStreamEventUnion,
  type RuntimeHostCapabilities,
  type SessionRuntimeIdentity,
  type SessionId,
} from '@ptah-extension/shared';
import { TOKENS } from '@ptah-extension/vscode-core';
import { isAuthorizedWorkspace } from '../../utils/workspace-authorization';
import type { WebviewManager } from '../streaming/chat-stream-broadcaster.service';

export type ChatRuntimeConfig =
  AgentSessionStartConfig | AgentSessionResumeConfig;

export type ResolvedChatExecution =
  | Extract<ResolvedExecutionProfile, { runtime: 'claude-sdk' }>
  | (Extract<ResolvedExecutionProfile, { runtime: 'codex-app-server' }> & {
      readonly workspacePath: string;
      readonly cwd: string;
      /** Complete chat inputs for the host's validated Codex profile builder. */
      readonly config: ChatRuntimeConfig;
    })
  | (Extract<ResolvedExecutionProfile, { runtime: 'provider-session' }> & {
      readonly workspacePath: string;
      readonly cwd: string;
      /** Complete chat inputs for the provider-session adapter. */
      readonly config: ChatRuntimeConfig;
    });

/**
 * The Claude execution for a host with no bound runtime profile service. A
 * stored model that belongs to another provider falls back to that provider's
 * default (`resolveStoredModel`).
 */
export async function resolveClaudeExecution(
  resolver: Pick<
    WorkspaceProviderProfileResolver,
    'resolveStoredModel' | 'resolveProviderProfileForWorkspace'
  >,
  workspacePath: string,
  requestedModel: string,
  modelIsStored: boolean,
): Promise<Extract<ResolvedChatExecution, { runtime: 'claude-sdk' }>> {
  const model = modelIsStored
    ? resolver.resolveStoredModel(workspacePath, requestedModel)
    : requestedModel;
  return {
    runtime: 'claude-sdk',
    model,
    providerProfile: await resolver.resolveProviderProfileForWorkspace(
      workspacePath,
      model,
    ),
  };
}

/**
 * The stored native runtime binding, unresolved. A session without one runs on
 * the Claude SDK, whatever its provider id is.
 */
export function storedNativeBinding(
  metadata:
    | {
        codexExecution?: SessionRuntimeIdentity;
        providerSessionExecution?: SessionRuntimeIdentity;
      }
    | null
    | undefined,
): SessionRuntimeIdentity | undefined {
  return metadata?.codexExecution ?? metadata?.providerSessionExecution;
}

/**
 * Existing sessions without native metadata (Codex or provider session)
 * retain their Claude runtime.
 */
export function storedChatRuntimeIdentity(
  sessionId: SessionId,
  metadata:
    | {
        codexExecution?: SessionRuntimeIdentity;
        providerSessionExecution?: SessionRuntimeIdentity;
        credentialKind?: NativeSessionRestoreInput['credentialKind'];
        providerSessionSeed?: NativeSessionRestoreInput['originalSeed'];
        recordedBillingModes?: NativeSessionRestoreInput['recordedBillingModes'];
        providerId?: string;
        workspaceId?: string;
      }
    | null
    | undefined,
  workspaceId: string,
): SessionRuntimeIdentity {
  const identity = storedNativeBinding(metadata);
  if (!identity) {
    return legacyClaudeSessionRuntimeIdentity({
      sessionId,
      providerId: metadata?.providerId,
      workspaceId: metadata?.workspaceId ?? workspaceId,
    });
  }
  const restored = resolveNativeSessionProvider({
    identity,
    credentialKind: metadata?.credentialKind,
    originalSeed: metadata?.providerSessionSeed,
    recordedBillingModes: metadata?.recordedBillingModes,
  });
  if (!restored.ok) {
    throw new Error(
      'Cannot resume this session. Repair its provider binding or start a new session.',
    );
  }
  return restored.identity.providerId === identity.providerId
    ? identity
    : restored.identity;
}

/**
 * The Pi journal and consent have this spelling of a path. The native variants
 * can return another letter case or a long name on Windows and macOS.
 */
export function piRealPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    // degradation-audit: reported - the caller refuses a missing folder.
    return undefined;
  }
}

@injectable()
export class ChatRuntimeProfileService {
  private readonly publishedNotices = new WeakSet<ResolvedChatExecution>();

  constructor(
    @inject(AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER)
    private readonly resolver: Pick<
      WorkspaceProviderProfileResolver,
      'resolveExecutionProfile'
    >,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    @inject(PLATFORM_TOKENS.PLATFORM_INFO)
    private readonly platformInfo: Pick<
      IPlatformInfo,
      'extensionPath' | 'globalStoragePath'
    >,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: Pick<WebviewManager, 'broadcastMessage'>,
    @inject(SDK_TOKENS.RUNTIME_HOST_CAPABILITIES, { isOptional: true })
    private readonly hostCapabilities: RuntimeHostCapabilities = {
      nativeCodex: false,
    },
  ) {}

  /**
   * Call with the session's resolved workspace/cwd, including the existing resume
   * cwd helper's result. Never consult the focused workspace or global auth.
   * Native profile validation and process creation remain the adapter port's job.
   * Pass `modelIsStored` when `config.model` is the stored setting, not the
   * caller's choice: the Claude branch then checks it against the provider.
   */
  async prepare(
    config: ChatRuntimeConfig,
    identity?: SessionRuntimeIdentity,
    modelIsStored = false,
  ): Promise<ResolvedChatExecution> {
    const workspacePath =
      config.workspaceId ?? identity?.workspaceId ?? config.projectPath;
    const cwd = config.projectPath ?? workspacePath;
    this.authorize(workspacePath);
    this.authorize(cwd);
    const resolved = await this.resolver.resolveExecutionProfile({
      workspacePath,
      requestedModel: config.model ?? 'default',
      requestedModelIsStored: modelIsStored,
      existingIdentity: identity,
      consumer: config.consumer ?? 'chat',
      hostCapabilities: this.hostCapabilities,
    });
    if (resolved.runtime === 'claude-sdk') return resolved;
    return { ...resolved, workspacePath, cwd, config };
  }

  /** A child preview can precede worktree creation. Check the physical root at open. */
  async piWorkingDirectory(cwd: string): Promise<string> {
    this.authorize(cwd);
    const physical = piRealPath(cwd);
    // degradation-audit: optional-capability — a folder that cannot be read is refused below.
    if (
      !physical ||
      !(await stat(physical).catch(() => undefined))?.isDirectory()
    )
      throw new Error('The Pi working directory is missing or unavailable.');
    const roots = this.workspaceProvider.getWorkspaceFolders().map(piRealPath);
    if (!roots.includes(physical))
      throw new Error('The Pi working directory must be a registered folder.');
    if (!isUnsafeWorkspacePath(physical, this.platformInfo).ok)
      throw new Error('Cannot start a session in an unsafe workspace folder.');
    return physical;
  }

  /**
   * Call only after a successful launch. Each prepared result can publish once.
   * A notice is one ordinary chat message,
   * carried by the same CHAT_CHUNK start/text/complete protocol as the broadcaster.
   * It does not mark the turn idle or invent model usage.
   */
  async publishRuntimeNotices(
    execution: ResolvedChatExecution,
    target: { readonly tabId: string; readonly sessionId?: string },
  ): Promise<void> {
    if (
      execution.runtime !== 'codex-app-server' ||
      this.publishedNotices.has(execution)
    )
      return;
    const lines: string[] = [];
    if (execution.modelSubstitution) {
      const { requested, used } = execution.modelSubstitution;
      if (
        requested.trim() &&
        requested.trim().toLowerCase() !== 'default' &&
        requested !== used
      ) {
        lines.push(`Model notice: requested "${requested}"; using "${used}".`);
      }
    }
    const { config } = execution;
    if (
      typeof config.outputStyleName === 'string' &&
      config.outputStyleName.length > 0
    ) {
      lines.push(
        `Codex chat: output style '${config.outputStyleName}' is not applied`,
      );
    }
    if (lines.length === 0) return;
    this.publishedNotices.add(execution);
    const messageId = randomUUID();
    const base = {
      messageId,
      timestamp: Date.now(),
      sessionId: target.sessionId,
      source: 'complete' as const,
    };
    const events: FlatStreamEventUnion[] = [
      {
        ...base,
        id: randomUUID(),
        eventType: 'message_start',
        role: 'assistant',
      },
      {
        ...base,
        id: randomUUID(),
        eventType: 'text_delta',
        blockIndex: 0,
        delta: lines.join('\n'),
      },
      { ...base, id: randomUUID(), eventType: 'message_complete' },
    ];
    for (const event of events) {
      await this.webviewManager.broadcastMessage(MESSAGE_TYPES.CHAT_CHUNK, {
        ...target,
        event,
      });
    }
  }

  /**
   * The open-folder and safe-folder check `prepare` runs for a session
   * folder, alone: read-only, no profile build, no proxy. Throws when
   * `prepare` would refuse `folder`.
   */
  assertAuthorizedFolder(folder: string): void {
    this.authorize(folder);
  }

  private authorize(
    candidate: string | undefined,
  ): asserts candidate is string {
    if (
      !candidate ||
      !isAbsolute(candidate) ||
      !isAuthorizedWorkspace(candidate, this.workspaceProvider)
    ) {
      throw new Error(
        'Access denied: session workspace must be an absolute path inside an open folder.',
      );
    }
    const safety = isUnsafeWorkspacePath(candidate, this.platformInfo);
    if (!safety.ok) {
      throw new Error('Cannot start a session in an unsafe workspace folder.');
    }
  }
}
