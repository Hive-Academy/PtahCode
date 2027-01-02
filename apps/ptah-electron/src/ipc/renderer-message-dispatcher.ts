import { z } from 'zod';
import {
  isSafeRemoteId,
  type MessageSource,
  type RpcCall,
} from '@ptah-extension/remote-access';
import type { DependencyContainer } from 'tsyringe';
import {
  clientIdReference,
  type CodexChatHostPorts,
  type ProviderSessionChatHostPorts,
} from '@ptah-extension/rpc-handlers';
import { SDK_TOKENS } from '@ptah-extension/agent-sdk';
import type { PermissionPromptService } from '@ptah-extension/vscode-lm-tools';
import {
  desktopApprovalGuard,
  RpcUserError,
  TOKENS,
  type RpcHandler,
  type RpcResponse,
} from '@ptah-extension/vscode-core';
import {
  formatPermissionHostClosure,
  MESSAGE_TYPES,
  type ISdkPermissionHandler,
  type PermissionDecisionOrigin,
  type PermissionResponse,
} from '@ptah-extension/shared';
import {
  PermissionClosureRequestSchema,
  PermissionResponseSchema,
} from '@ptah-extension/shared/schemas';

/**
 * Renderer permission answers cross a process boundary, so they are parsed,
 * not cast. Unknown fields are stripped; a missing or empty id, an unknown
 * decision or a malformed `reason`/`modifiedInput` is refused before any
 * Codex, MCP or SDK resolver sees it.
 */
const RendererPermissionResponseSchema = PermissionResponseSchema.extend({
  id: PermissionResponseSchema.shape.id.min(1),
});
const RendererQuestionResponseSchema = z.object({
  id: z.string().min(1),
  answers: z.record(z.string(), z.string()),
});
const RendererAgentPermissionResponseSchema = z.object({
  requestId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  reason: z.string().optional(),
});

const SDK_PERMISSION_HANDLER = Symbol.for('SdkPermissionHandler');

function logReference(id: unknown): string {
  return isSafeRemoteId(id) ? clientIdReference(id) : '<unsafe>';
}

/**
 * Only the desktop renderer is the host. Remote and display clients are not,
 * so a bot run's prompt refuses their answers and stays pending.
 */
function answerSource(source: MessageSource): 'host' | 'remote' {
  return source.kind === 'desktop' ? 'host' : 'remote';
}

export interface PromptAnswerLog {
  info(message: string): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string): void;
}

export class RendererMessageDispatcher {
  private monitorId = 0;
  private readonly winners = new Map<
    string,
    { source: string; expires: number }
  >();

  constructor(
    private readonly container: DependencyContainer,
    private readonly rpcHandler: Pick<RpcHandler, 'handleMessage'>,
    private readonly sendToRenderer: (message: unknown) => boolean,
    private readonly logger: PromptAnswerLog = console,
  ) {
    desktopApprovalGuard.registerSite('renderer-dispatcher');
  }

  private answer(
    kind: 'agent' | 'question' | 'closure' | 'permission',
    id: unknown,
    source: MessageSource,
    applied: boolean,
  ): void {
    const ref = logReference(id);
    const caller =
      source.kind === 'remote' ? 'device:' + source.deviceId : 'desktop';
    const now = Date.now();
    if (applied && ref !== '<unsafe>') {
      this.winners.delete(ref);
      if (this.winners.size >= 256) {
        const oldest = this.winners.keys().next().value;
        if (oldest) this.winners.delete(oldest);
      }
      this.winners.set(ref, { source: caller, expires: now + 60_000 });
    }
    const previous = this.winners.get(ref);
    const winner = applied
      ? caller
      : previous && previous.expires > now
        ? previous.source
        : 'none';
    this.logger.info(
      `[remote-access] prompt-answer kind=${kind} id=${ref} source=${caller} outcome=${applied ? 'applied' : 'ignored'} winner=${winner}`,
    );
  }

  async dispatchRpc(
    received: RpcCall,
    {
      source,
      diagnostics,
    }: { source: MessageSource; diagnostics: 'default' | 'redacted' },
  ): Promise<RpcResponse> {
    let call = received;
    try {
      // During a grant a plain deny comes back rebuilt to its minimal shape,
      // so no text or input of the caller reaches the agent.
      const params = desktopApprovalGuard.guardRpcParams(
        received.method,
        received.params,
      );
      if (params !== received.params) call = { ...received, params };
    } catch (error: unknown) {
      if (!(error instanceof RpcUserError)) throw error;
      return {
        success: false,
        error: error.message,
        errorCode: error.errorCode,
        correlationId: received.correlationId,
      };
    }
    const response =
      diagnostics === 'redacted'
        ? await this.rpcHandler.handleMessage(call, { diagnostics })
        : await this.rpcHandler.handleMessage(call);
    if (call.method === 'agent:permissionResponse') {
      const params = call.params;
      const id =
        params && typeof params === 'object' && 'requestId' in params
          ? params.requestId
          : undefined;
      const result = response.data;
      const applied =
        response.success === true &&
        !!result &&
        typeof result === 'object' &&
        'success' in result &&
        result.success === true;
      this.answer('agent', id, source, applied);
    }
    return response;
  }

  async dispatchFireAndForget(
    type: string,
    received: Record<string, unknown>,
    source: MessageSource,
  ): Promise<void> {
    // The renderer already removed the card. During a grant a refused
    // approval therefore goes on as a deny of the same request, and a refused
    // question answer declines the question, so the request settles. A plain
    // deny is rebuilt to its minimal shape; a closure passes unchanged. Only
    // a type without a deny shape is dropped.
    const responseField =
      type === MESSAGE_TYPES.SDK_PERMISSION_RESPONSE &&
      received['response'] != null
        ? 'response'
        : 'payload';
    const guarded = desktopApprovalGuard.guardAnswer(
      type,
      received[responseField],
    );
    if (guarded.outcome === 'drop') {
      this.logger.warn(
        '[IpcBridge] Prompt answer refused: an agent controls the desktop',
        { type },
      );
      return;
    }
    if (guarded.outcome === 'decline') {
      let declined = false;
      try {
        if (this.container.isRegistered(SDK_PERMISSION_HANDLER)) {
          declined =
            this.container
              .resolve<ISdkPermissionHandler>(SDK_PERMISSION_HANDLER)
              .declineQuestion?.(guarded.id) === true;
        }
      } catch {
        // degradation-audit: reported - the error line below names the
        // failure; the question stays pending until its timer declines it.
        this.logger.error(
          '[IpcBridge] Declining a refused question answer failed',
        );
      }
      this.logger.warn(
        declined
          ? '[IpcBridge] Prompt answer refused: an agent controls the desktop; declined the question'
          : '[IpcBridge] Prompt answer refused: an agent controls the desktop; no question waited',
        { type },
      );
      this.answer('question', guarded.id, source, declined);
      return;
    }
    let msg = received;
    if (guarded.outcome === 'deny') {
      if (guarded.refused) {
        this.logger.warn(
          '[IpcBridge] Prompt answer refused: an agent controls the desktop; sent a deny',
          { type },
        );
      }
      msg = { [responseField]: guarded.answer };
    }
    try {
      switch (type) {
        case MESSAGE_TYPES.SDK_PERMISSION_CLOSE:
        case MESSAGE_TYPES.SDK_PERMISSION_RESPONSE: {
          const closing = type === MESSAGE_TYPES.SDK_PERMISSION_CLOSE;
          const raw = closing
            ? msg['payload']
            : (msg['response'] ?? msg['payload']);
          if (!closing && raw == null) {
            this.logger.warn(
              '[IpcBridge] SDK permission response missing payload',
            );
            return;
          }
          const parsed = closing
            ? PermissionClosureRequestSchema.safeParse(raw)
            : RendererPermissionResponseSchema.safeParse(raw);
          if (!parsed.success) {
            this.logger.warn(
              closing
                ? '[IpcBridge] SDK permission closure failed validation'
                : '[IpcBridge] SDK permission response failed validation',
              {
                issues: parsed.error.issues.map(
                  (issue) => issue.path[0] ?? '(root)',
                ),
              },
            );
            return;
          }
          const data = parsed.data;
          let response: PermissionResponse;
          let origin: PermissionDecisionOrigin | undefined;
          if ('kind' in data) {
            origin =
              data.kind === 'expired' ? 'host-timeout' : 'host-delivery-failed';
            const closure = {
              id: data.id,
              decision: 'deny' as const,
              reason: formatPermissionHostClosure(origin),
              origin,
            };
            response = closure;
          } else {
            response = data;
          }
          const applied = this.resolvePermission(response, origin, source);
          this.answer(
            closing ? 'closure' : 'permission',
            response.id,
            source,
            applied,
          );
          break;
        }

        case MESSAGE_TYPES.ASK_USER_QUESTION_RESPONSE: {
          const parsed = RendererQuestionResponseSchema.safeParse(
            msg['payload'],
          );
          if (!parsed.success) {
            this.logger.warn(
              '[IpcBridge] AskUserQuestion response failed validation',
            );
            return;
          }
          const payload = parsed.data;
          const applied =
            this.container.isRegistered(SDK_PERMISSION_HANDLER) &&
            this.container
              .resolve<ISdkPermissionHandler>(SDK_PERMISSION_HANDLER)
              .handleQuestionResponse(payload, answerSource(source));
          this.answer('question', payload.id, source, applied);
          break;
        }

        case MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE: {
          // CLI-agent lanes (Ptah CLI, Copilot) answer through the same RPC the
          // VS Code host forwards this message to; without this case the answer
          // was dropped while the renderer cleared the prompt locally.
          const parsed = RendererAgentPermissionResponseSchema.safeParse(
            msg['payload'],
          );
          if (!parsed.success) {
            this.logger.warn(
              '[IpcBridge] Agent permission response failed validation',
            );
            return;
          }
          const payload = parsed.data;
          const response = await this.dispatchRpc(
            {
              method: 'agent:permissionResponse',
              params: payload,
              correlationId: `m-${++this.monitorId}`,
            },
            {
              source,
              diagnostics: source.kind === 'remote' ? 'redacted' : 'default',
            },
          );
          if (!response.success) {
            this.logger.warn('[IpcBridge] Agent permission response failed', {
              requestId: logReference(payload.requestId),
            });
          }
          break;
        }
      }
    } catch (error: unknown) {
      if (
        source.kind === 'desktop' &&
        type === MESSAGE_TYPES.SDK_PERMISSION_RESPONSE
      ) {
        console.error(
          '[IpcBridge] Failed to process SDK permission response',
          error,
        );
        return;
      }
      this.logger.error('[IpcBridge] Failed to process prompt answer');
    }
  }

  private resolvePermission(
    response: PermissionResponse,
    origin: PermissionDecisionOrigin | undefined,
    source: MessageSource,
  ): boolean {
    const dismissClosedPrompt = () => {
      if (origin) {
        this.sendToRenderer({
          type: MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED,
          payload: { id: response.id },
        });
      }
    };
    // Codex host ports first (null when native Codex is not bound).
    const codexPorts = this.container.isRegistered(
      SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS,
      true,
    )
      ? this.container.resolve<Pick<
          CodexChatHostPorts,
          'handlePermissionResponse'
        > | null>(SDK_TOKENS.CODEX_CHAT_ADAPTER_PORTS)
      : null;
    if (codexPorts?.handlePermissionResponse(response) === true) {
      dismissClosedPrompt();
      return true;
    }
    // Then provider-session host ports (null when none are bound).
    const providerSessionPorts = this.container.isRegistered(
      SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS,
      true,
    )
      ? this.container.resolve<Pick<
          ProviderSessionChatHostPorts,
          'handlePermissionResponse'
        > | null>(SDK_TOKENS.PROVIDER_SESSION_CHAT_PORTS)
      : null;
    if (providerSessionPorts?.handlePermissionResponse(response) === true) {
      dismissClosedPrompt();
      return true;
    }
    if (this.container.isRegistered(TOKENS.PERMISSION_PROMPT_SERVICE, true)) {
      const promptService = this.container.resolve<PermissionPromptService>(
        TOKENS.PERMISSION_PROMPT_SERVICE,
      );
      if (promptService.resolveRequest(response)) {
        dismissClosedPrompt();
        return true;
      }
    }
    if (this.container.isRegistered(SDK_PERMISSION_HANDLER)) {
      const handler = this.container.resolve<ISdkPermissionHandler>(
        SDK_PERMISSION_HANDLER,
      );
      return origin
        ? handler.cancelRequest?.(response.id, origin) === true
        : handler.handleResponse(response.id, response, answerSource(source));
    }
    return false;
  }
}
