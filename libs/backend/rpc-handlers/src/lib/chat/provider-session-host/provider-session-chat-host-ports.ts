/**
 * Host side of the provider-session main chat (Antigravity, Grok, OpenCode):
 * the `ProviderSessionChatPorts` the agent-sdk adapter is built from, over
 * the host's {@link ProviderSessionPool}. Mirrors `codex-host`: preparation
 * through the chat runtime profile service plus the session's Ptah context
 * (`provider-session-start-options.ts`), streaming through the chat
 * broadcaster, identity through the session metadata store. Electron binds
 * it to `SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS` (P8).
 */
import { piWorkingDirectory } from '@ptah-extension/provider-session-contracts';
import {
  ProviderSessionChatAdapterError,
  type HostAttentionCoordinator,
  type ProviderSessionChatPorts,
  type SessionApprovalRouter,
  type SessionMetadataStore,
} from '@ptah-extension/agent-sdk';
import {
  MESSAGE_TYPES,
  type PermissionLevel,
  type PermissionResponse,
  type ProviderInfo,
  type SessionId,
  type SessionRuntimeIdentity,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  createChatRuntimeProfileService,
  type ChatRuntimeAdmissionDeps,
} from '../session/chat-runtime-admission';
import { piRealPath } from '../session/chat-runtime-profile.service';
import type { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';
import { createProviderSessionApprovalPresentation } from './provider-session-approval-presentation';
import type { ProviderSessionOpenRequests } from './provider-session-open-request';
import type { ProviderSessionPool } from './provider-session-pool';
import {
  createProviderSessionStartOptions,
  type ProviderSessionStartOptionsDeps,
} from './provider-session-start-options';

export interface ProviderSessionChatHostPortsDeps
  extends
    ChatRuntimeAdmissionDeps,
    Pick<
      ProviderSessionStartOptionsDeps,
      'memory' | 'capabilityResolver' | 'harnessPolicySync' | 'customAcpAgents'
    > {
  readonly logger: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
  readonly info: ProviderInfo;
  readonly bindNativeSession?: (
    tabId: string,
    sessionId: string,
    nativeId: string,
  ) => void;
  readonly pool: Pick<
    ProviderSessionPool,
    'acquire' | 'release' | 'releaseAll' | 'holds'
  > &
    Partial<Pick<ProviderSessionPool, 'initialPermission'>>;
  /** Shared with the history port, so an adopted process routes approvals here. */
  readonly openRequests: ProviderSessionOpenRequests;
  readonly metadata: Pick<
    SessionMetadataStore,
    'get' | 'touch' | 'updateProviderSessionExecution'
  >;
  readonly approvals: Pick<SessionApprovalRouter, 'respond'>;
  /** The saved permission level of a workspace, for a start or resume without one. */
  readonly readSavedPermissionLevel?: (
    workspacePath: string,
  ) => PermissionLevel;
  readonly broadcaster: Pick<ChatStreamBroadcaster, 'streamEventsToWebview'>;
  readonly hostAttention?: Pick<HostAttentionCoordinator, 'resolve'>;
}

export interface ProviderSessionChatHostPorts extends ProviderSessionChatPorts {
  /** Host permission bridge must try this before the Claude permission handler. */
  handlePermissionResponse(response: PermissionResponse): boolean;
  /** The tab a session's stream and cards route to (the session id when unknown). */
  tabId(sessionId: SessionId): string;
}

export function createProviderSessionChatHostPorts(
  deps: ProviderSessionChatHostPortsDeps,
): ProviderSessionChatHostPorts {
  const service = createChatRuntimeProfileService(deps);
  const startOptions = createProviderSessionStartOptions(deps);
  const tabs = new Map<SessionId, string>();
  /** Sessions with a successful acquire; only `release` forgets their routing. */
  const acquired = new Set<SessionId>();
  /**
   * Acquires in flight. A final release (tab closed, session ended, reset)
   * during one marks it, so the acquire gives its process back and leaves no
   * routing behind instead of re-adding what the release removed.
   */
  const inFlight = new Map<SessionId, Set<{ released: boolean }>>();
  const markReleased = (sessionId?: SessionId) => {
    const sets = sessionId ? [inFlight.get(sessionId)] : [...inFlight.values()];
    for (const set of sets)
      for (const token of set ?? []) token.released = true;
  };
  const tabId = (sessionId: SessionId) => tabs.get(sessionId) ?? sessionId;
  const approval = createProviderSessionApprovalPresentation({
    logger: deps.logger,
    approvals: deps.approvals,
    tabId,
    webviewManager: deps.webviewManager,
    hostAttention: deps.hostAttention,
    setTimer: (callback, delay) => setTimeout(callback, delay),
    clearTimer: (timer) => clearTimeout(timer),
  });

  /** The stored binding of a resumed session; refuses a session without one. */
  const storedBinding = async (sessionId: SessionId) => {
    const stored = await deps.metadata.get(sessionId);
    const execution = stored?.providerSessionExecution;
    const nativeSessionId = stored?.providerSessionThread?.nativeSessionId;
    if (
      !stored ||
      execution?.runtime !== 'provider-session' ||
      execution.sessionId !== sessionId ||
      (execution.providerSession.profile === 'pi' && !stored.workspaceId) ||
      !nativeSessionId
    )
      throw new ProviderSessionChatAdapterError('resume-failed', 'prepare');
    const identity: SessionRuntimeIdentity = execution;
    const piConfig =
      execution.providerSession.profile === 'pi'
        ? {
            workspaceId: stored.workspaceId,
            projectPath: piWorkingDirectory(
              stored.workspaceId,
              stored.providerSessionThread,
            ),
          }
        : undefined;
    return {
      identity,
      nativeSessionId,
      piConfig,
      piCwd: piConfig ? stored.providerSessionThread?.piCwd : undefined,
    };
  };

  return {
    info: deps.info,
    readSavedPermissionLevel: deps.readSavedPermissionLevel,
    async prepare(config, sessionId) {
      // Refused before anything resolves or spawns.
      startOptions.check(config);
      const stored = sessionId ? await storedBinding(sessionId) : undefined;
      const execution = await service.prepare(
        stored?.piConfig ? { ...config, ...stored.piConfig } : config,
        stored?.identity,
      );
      if (execution.runtime !== 'provider-session')
        throw new ProviderSessionChatAdapterError('unavailable', 'prepare');
      const piCwd =
        execution.seed.profile === 'pi'
          ? await service.piWorkingDirectory(execution.cwd)
          : undefined;
      if (stored?.piCwd !== undefined && stored.piCwd !== piCwd)
        throw new Error('The saved Pi working directory has changed.');
      const workspaceAlias =
        piCwd &&
        piCwd !== execution.seed.workspacePath &&
        piRealPath(execution.seed.workspacePath) === piCwd
          ? execution.seed.workspacePath
          : undefined;
      const open = await startOptions.resolve(config, {
        workspacePath: piCwd ?? execution.seed.workspacePath,
        ...(execution.seed.profile === 'pi'
          ? { builtInPi: true }
          : execution.seed.profile === 'custom-acp'
            ? { customAcpProviderId: execution.seed.providerId }
            : { requirePtahMcp: true }),
      });
      // A process opened earlier (e.g. for a history read) keeps the level it
      // opened at, so a session without a level re-applies the saved one.
      const permission =
        config.permissionLevel === undefined
          ? deps.readSavedPermissionLevel?.(execution.seed.workspacePath)
          : undefined;
      return {
        seed: execution.seed,
        ...(stored
          ? { resume: { nativeSessionId: stored.nativeSessionId } }
          : {}),
        open: piCwd
          ? { ...open, piCwd, ...(workspaceAlias ? { workspaceAlias } : {}) }
          : open,
        ...(permission ? { permission } : {}),
      };
    },
    async acquire(request, signal) {
      const { sessionId, seed } = request;
      const token = { released: false };
      const tokens = inFlight.get(sessionId) ?? new Set();
      tokens.add(token);
      inFlight.set(sessionId, tokens);
      // A failed open of a session the pool holds nothing for leaves no
      // routing state behind (the adapter never releases an id it never got).
      if (request.tabId) tabs.set(sessionId, request.tabId);
      try {
        // Builds nothing yet: a live entry is reused without CLI detection.
        const poolRequest = deps.openRequests.request({
          sessionId,
          providerId: seed.providerId,
          profile: seed.profile,
          workspacePath: seed.workspacePath,
          ...(request.resume
            ? { nativeSessionId: request.resume.nativeSessionId }
            : {}),
          ...(seed.model ? { model: seed.model } : {}),
          ...(request.permission ? { permission: request.permission } : {}),
          ...(request.open ? { open: request.open } : {}),
          ...(request.open?.ptahMcp ? { requirePtahMcp: true } : {}),
        });
        // Before the open: the agent may ask for approval while it starts.
        deps.openRequests.attachApprovals(sessionId, request.approvals);
        const live = await deps.pool.acquire(sessionId, poolRequest, signal);
        if (token.released) {
          // Closed while it opened: the release ran before the pool held it.
          await deps.pool.release(sessionId, 'tab-closed');
          throw new ProviderSessionChatAdapterError('cancelled', 'acquire');
        }
        try {
          deps.bindNativeSession?.(
            tabId(sessionId),
            sessionId,
            live.nativeSessionId,
          );
        } catch {
          // Optional recording cannot interrupt a provider session.
        }
        acquired.add(sessionId);
        return live;
      } catch (error) {
        if (!acquired.has(sessionId) || token.released) {
          acquired.delete(sessionId);
          deps.openRequests.detachApprovals(sessionId);
          tabs.delete(sessionId);
        }
        throw error;
      } finally {
        tokens.delete(token);
        if (tokens.size === 0 && inFlight.get(sessionId) === tokens)
          inFlight.delete(sessionId);
      }
    },
    holds: (sessionId, session) => deps.pool.holds(sessionId, session),
    initialPermission: (sessionId, session) =>
      deps.pool.initialPermission?.(sessionId, session),
    async release(sessionId, reason) {
      if (reason !== 'broken') markReleased(sessionId);
      try {
        await deps.pool.release(sessionId, reason);
      } finally {
        // A broken session stays addressable: the next send re-acquires with
        // the same sink, and its broken-session notice still needs the tab.
        if (reason !== 'broken') {
          acquired.delete(sessionId);
          deps.openRequests.detachApprovals(sessionId);
          tabs.delete(sessionId);
        }
      }
    },
    async releaseAll() {
      markReleased();
      try {
        await deps.pool.releaseAll();
      } finally {
        deps.openRequests.detachAll();
        tabs.clear();
        acquired.clear();
      }
    },
    identity: {
      save: (sessionId, binding, title, questionCards) =>
        deps.metadata.updateProviderSessionExecution(
          sessionId,
          () => binding.execution,
          () => ({ ...binding.thread }),
          title,
          questionCards,
        ),
      recordActivity: (sessionId) => deps.metadata.touch(sessionId),
    },
    presentation: approval.presentation,
    handlePermissionResponse: approval.handlePermissionResponse,
    tabId,
    setTabId: (id, tab) => {
      if (tab) tabs.set(id, tab);
      else tabs.delete(id);
    },
    // The broadcaster must start iterating before the prompt can be admitted.
    // Use the proposed tab for this stream only until the adapter commits it.
    publish: (id, stream, target = tabId(id)) =>
      deps.broadcaster.streamEventsToWebview(id, stream, target),
    publishNotice: async (id, events) => {
      for (const event of events) {
        await deps.webviewManager.broadcastMessage(MESSAGE_TYPES.CHAT_CHUNK, {
          tabId: tabId(id),
          sessionId: id,
          event,
        });
      }
    },
  };
}
