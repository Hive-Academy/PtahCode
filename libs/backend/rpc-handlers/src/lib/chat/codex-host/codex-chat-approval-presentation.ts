import { randomUUID } from 'node:crypto';
import {
  UNROUTABLE_PERMISSION_TIMEOUT_MS,
  buildSystemAbortPermissionMessage,
  presentCodexApproval,
  type CodexChatAdapterPorts,
  type HostAttentionCoordinator,
  type PermissionPromptLifecycleEvent,
} from '@ptah-extension/agent-sdk';
import type { CodexApprovalRequest } from '@ptah-extension/codex-runtime';
import type { McpCallerBinding } from '@ptah-extension/platform-core';
import {
  MESSAGE_TYPES,
  SessionId,
  TabId,
  attentionRequestKey,
  type PermissionRequest,
  type PermissionResponse,
} from '@ptah-extension/shared';

export interface CodexApprovalPresentationPorts {
  logger: CodexChatAdapterPorts['logger'];
  approvals: Pick<CodexChatAdapterPorts['approvals'], 'respond'>;
  tabId(sessionId: SessionId): string;
  webviewManager: {
    broadcastMessage(type: string, payload: unknown): Promise<void>;
  };
  promptLifecycle?: { publish(event: PermissionPromptLifecycleEvent): void };
  hostAttention?: Pick<HostAttentionCoordinator, 'resolve'>;
  setTimer(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clearTimer(timer: ReturnType<typeof setTimeout>): void;
}

/** node:timers clamps a delay past this to a near-immediate fire (32-bit signed int). */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

type GatewayPrompt = Extract<
  McpCallerBinding['gatewayApproval'],
  { mode: 'per-call-callback' }
>['prompt'];
type GatewayPromptOutcome = Awaited<ReturnType<GatewayPrompt>>;

type PromptOutcome = 'allowed' | 'denied' | 'timed-out' | 'aborted';
interface PendingPrompt {
  sessionId: SessionId;
  request: CodexApprovalRequest;
  timestamp: number;
  correlationKey: string;
  promptTimer?: ReturnType<typeof setTimeout>;
  unroutable?: { routingHint: string; toolName: string; timeoutMs: number };
}

/** Correlates native requests with renderer cards and settles every terminal path. */
export function createCodexChatApprovalPresentation(
  ports: CodexApprovalPresentationPorts,
): Pick<CodexChatAdapterPorts, 'presentation'> & {
  handlePermissionResponse(response: PermissionResponse): boolean;
  gatewayPrompt(
    tabId: TabId | null,
    sessionId: SessionId | null,
  ): GatewayPrompt;
} {
  const pending = new Map<string, PendingPrompt>();
  const gatewayPrompts = new Map<string, (response: PermissionResponse) => void>();
  const wireIds = new Map<string, string>();
  const failed = (reason: unknown) => {
    ports.logger.error(
      'Codex chat presentation failed.',
      reason instanceof Error ? reason : new Error(String(reason)),
    );
  };
  const send = (type: string, payload: unknown) => {
    void ports.webviewManager.broadcastMessage(type, payload).catch(failed);
  };
  const publishLifecycle = (event: PermissionPromptLifecycleEvent): void => {
    try {
      ports.promptLifecycle?.publish(event);
    } catch (error: unknown) {
      ports.logger.warn('Codex prompt lifecycle listener threw.', {
        code: 'prompt-lifecycle-listener-threw',
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const publishResolved = (id: string, entry: PendingPrompt, outcome: PromptOutcome) => {
    if (!entry.unroutable) return;
    publishLifecycle({
      phase: 'resolved', requestId: id,
      routingHint: entry.unroutable.routingHint,
      toolName: entry.unroutable.toolName, outcome,
    });
  };
  // Remove state before native replies or lifecycle callbacks can reenter.
  const takePrompt = (id: string): PendingPrompt | undefined => {
    const entry = pending.get(id);
    if (!entry) return undefined;
    if (entry.promptTimer !== undefined) {
      ports.clearTimer(entry.promptTimer);
      entry.promptTimer = undefined;
    }
    pending.delete(id);
    wireIds.delete(entry.correlationKey);
    ports.hostAttention?.resolve(attentionRequestKey('permission', id), entry.timestamp);
    return entry;
  };
  const key = (sessionId: SessionId, request: CodexApprovalRequest) =>
    JSON.stringify([
      sessionId, request.contextId, request.processGeneration,
      request.threadId, request.turnId, request.requestId,
    ]);
  const respond = (
    entry: PendingPrompt,
    decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel',
    reason?: string,
    modifiedInput?: PermissionResponse['modifiedInput'],
    includeReplyFields = false,
  ) => {
    const { sessionId, request } = entry;
    return ports.approvals.respond(
      { sessionId, threadId: request.threadId, requestId: String(request.requestId) },
      { kind: 'codex', response: {
        sessionId, contextId: request.contextId,
        processGeneration: request.processGeneration,
        threadId: request.threadId, turnId: request.turnId,
        requestId: request.requestId, decision,
        ...(includeReplyFields
          ? { reason, modifiedInput }
          : reason === undefined ? {} : { reason }),
      } },
    );
  };
  const declineApproval = (entry: PendingPrompt, reason?: string) => {
    try {
      respond(entry, 'decline', reason);
    } catch {
      // degradation-audit: reported - coded warning omits request contents.
      ports.logger.warn('Codex approval delivery decline failed.', {
        code: 'approval-delivery-decline-failed',
      });
    }
  };
  return {
    gatewayPrompt: (tabId, sessionId) => (toolName, toolInput, signal) => {
      if (signal?.aborted) return Promise.resolve(false);
      const id = randomUUID();
      const timestamp = Date.now();
      const route = {
        ...(tabId && { tabId }),
        ...(sessionId && { sessionId }),
      };
      const payload: PermissionRequest = {
        ...route,
        id,
        timestamp,
        timeoutAt: timestamp + UNROUTABLE_PERMISSION_TIMEOUT_MS,
        toolName,
        toolInput,
        description: `Allow the workspace connector tool ${toolName} to run?`,
        canAlwaysAllow: false,
      };
      return new Promise<GatewayPromptOutcome>((resolve) => {
        const finish = (outcome: GatewayPromptOutcome) => {
          if (!gatewayPrompts.delete(id)) return false;
          ports.clearTimer(timer);
          signal?.removeEventListener('abort', cancel);
          resolve(outcome);
          ports.hostAttention?.resolve(
            attentionRequestKey('permission', id),
            timestamp,
          );
          return true;
        };
        const dismiss = (outcome: GatewayPromptOutcome) => {
          if (!finish(outcome)) return false;
          send(MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, { ...route, id, toolName });
          return true;
        };
        const cancel = () => dismiss(false);
        const timer = ports.setTimer(() => {
          if (!dismiss('timed-out')) return;
          ports.logger.warn('Codex connector approval prompt timed out.', {
            code: 'codex-gateway-approval-timed-out',
            ...route,
          });
        }, UNROUTABLE_PERMISSION_TIMEOUT_MS);
        gatewayPrompts.set(id, (response) => {
          finish(
            response.decision === 'allow' &&
              response.modifiedInput === undefined,
          );
        });
        signal?.addEventListener('abort', cancel, { once: true });
        void Promise.resolve()
          .then(() => {
            if (gatewayPrompts.has(id)) {
              // The manager's attention observer also receives this request.
              return ports.webviewManager.broadcastMessage(
                MESSAGE_TYPES.PERMISSION_REQUEST,
                payload,
              );
            }
            return undefined;
          })
          .catch(() => {
            if (!dismiss('unavailable')) return;
            ports.logger.warn(
              'Codex connector approval prompt could not be delivered.',
              { code: 'codex-gateway-approval-delivery-failed', ...route },
            );
          });
      });
    },
    presentation: {
      present(sessionId, request) {
        const correlationKey = key(sessionId, request);
        const previousId = wireIds.get(correlationKey);
        if (previousId) {
          const previous = takePrompt(previousId);
          if (previous) publishResolved(previousId, previous, 'aborted');
        }
        const id = randomUUID();
        const timestamp = Date.now();
        const tabId = ports.tabId(sessionId);
        const routable =
          TabId.safeParse(tabId) !== null || SessionId.safeParse(sessionId) !== null;
        const presented = presentCodexApproval(request);
        // A routable (webview-owned) card waits for an answer or turn end,
        // matching Claude's "No timeout" card (sdk-permission-handler.ts
        // classifyPermissionRoute: `denyWindowMs` is undefined for an owned
        // chat route) — bounded only by a native `expiresAt` Codex itself
        // supplied. An unroutable request keeps its 60s safety-net deadline
        // so it cannot hang forever with no UI able to answer it.
        const windowEnd = routable
          ? undefined : timestamp + UNROUTABLE_PERMISSION_TIMEOUT_MS;
        const boundedAt = routable
          ? request.expiresAt
          : request.expiresAt === undefined
            ? windowEnd : Math.min(request.expiresAt, windowEnd as number);
        const timeoutMs = boundedAt === undefined
          ? undefined
          : Math.min(Math.max(0, boundedAt - timestamp), MAX_TIMER_DELAY_MS);
        const entry: PendingPrompt = {
          sessionId, request, timestamp, correlationKey,
          ...(routable ? {} : { unroutable: {
            routingHint: tabId, toolName: presented.toolName,
            timeoutMs: timeoutMs as number,
          } }),
        };
        pending.set(id, entry);
        wireIds.set(correlationKey, id);
        const payload: PermissionRequest = routable
          ? {
              id, sessionId, ...(tabId === sessionId ? {} : { tabId }),
              ...presented, toolUseId: request.toolId, timestamp,
              timeoutAt: boundedAt ?? 0,
            }
          : {
              id, ...presented, toolUseId: request.toolId,
              timestamp, timeoutAt: boundedAt as number,
            };
        if (!routable) {
          publishLifecycle({
            phase: 'requested', requestId: id, routingHint: tabId,
            toolName: presented.toolName, description: presented.description,
            routable: false, timeoutMs: timeoutMs as number,
          });
          if (!pending.has(id)) return;
        }
        if (timeoutMs !== undefined) {
          entry.promptTimer = ports.setTimer(() => {
            const current = takePrompt(id);
            if (!current) return;
            const reason = current.unroutable
              ? buildSystemAbortPermissionMessage(
                  presented.toolName,
                  `Permission request timed out after ${timeoutMs}ms with no answer from the UI — denying to prevent a permanent hang.`,
                )
              : `Permission request timed out after ${timeoutMs}ms without an answer from the UI. This was a timeout, not a user denial.`;
            declineApproval(current, reason);
            publishResolved(id, current, 'timed-out');
          }, timeoutMs);
        }
        // The manager's attention observer raises the host notice.
        void ports.webviewManager
          .broadcastMessage(MESSAGE_TYPES.PERMISSION_REQUEST, payload)
          .catch((error: unknown) => {
            failed(error);
            const current = pending.get(id);
            if (current?.request !== request) return;
            const taken = takePrompt(id);
            if (!taken) return;
            declineApproval(taken);
            publishResolved(id, taken, 'denied');
          });
      },
      dismiss(sessionId, request) {
        const id = wireIds.get(key(sessionId, request));
        if (!id) return;
        const entry = takePrompt(id);
        if (!entry) return;
        send(MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, {
          id, sessionId, toolName: request.toolName ?? request.kind,
        });
        publishResolved(id, entry, 'aborted');
      },
      cancelPrompt(payload) {
        for (const [id, entry] of [...pending]) {
          if (entry.sessionId !== payload.sessionId ||
              String(entry.request.requestId) !== payload.requestId) continue;
          const taken = takePrompt(id);
          if (!taken) continue;
          send(MESSAGE_TYPES.PERMISSION_PROMPT_CANCELLED, {
            ...payload, requestId: id,
          });
          publishResolved(id, taken, 'aborted');
        }
      },
    },
    handlePermissionResponse(response) {
      const gatewayPrompt = gatewayPrompts.get(response.id);
      if (gatewayPrompt) {
        gatewayPrompt(response);
        return true;
      }
      const entry = pending.get(response.id);
      if (!entry) return false;
      const outcome: PromptOutcome =
        response.decision === 'allow' || response.decision === 'always_allow'
          ? 'allowed' : 'denied';
      const taken = takePrompt(response.id);
      if (!taken) return false;
      const { sessionId, request } = taken;
      const decision = {
        allow: 'accept', always_allow: 'acceptForSession',
        deny_with_message: 'decline', deny: 'cancel',
      } as const;
      // The sink may reenter dismiss; the wire id has already been removed.
      try {
        const accepted = respond(taken, decision[response.decision],
          response.reason, response.modifiedInput, true);
        if (accepted) {
          publishResolved(response.id, taken, outcome);
          return true;
        }
        ports.logger.warn('Codex approval response rejected.', {
          code: 'approval-response-rejected',
        });
      } catch {
        // degradation-audit: reported - coded warning omits sink error content.
        ports.logger.warn('Codex approval response failed.', {
          code: 'approval-response-failed',
        });
      }
      send(MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, {
        id: response.id, sessionId,
        toolName: request.toolName ?? request.kind,
      });
      publishResolved(response.id, taken, 'aborted');
      return true;
    },
  };
}
