/**
 * Asks a person with the permission card of the caller's own chat tab.
 *
 * It never reads the stored permission rules or the permission mode, so an
 * "always allow" rule, autopilot or YOLO cannot answer for the person.
 */

import {
  attentionRequestKey,
  MESSAGE_TYPES,
  type PermissionResponse,
} from '@ptah-extension/shared';
import {
  MCP_PERMISSION_TIMED_OUT_REASON,
  type PermissionPromptService,
} from '../../permission/permission-prompt.service';
import type {
  BrowserApprovalOutcome,
  BrowserApprovalPort,
  BrowserApprovalRequest,
} from './browser-policy-guard';

/** A person must have the time to read a long script. */
export const BROWSER_APPROVAL_TIMEOUT_MS = 5 * 60_000;

export interface BrowserApprovalCardDeps {
  readonly permissionPrompts: Pick<
    PermissionPromptService,
    'createRequest' | 'setPendingResolver' | 'resolveRequest'
  >;
  readonly webviewManager: {
    /** Undefined while the host has no window. */
    sendMessage(
      viewType: string,
      type: string,
      payload: unknown,
    ): Promise<boolean> | undefined;
  };
  /** Removes the desktop notice that the card caused. */
  readonly hostAttention?: {
    resolve(key: string, generation: number): void;
  };
}

function outcomeOf(response: PermissionResponse): BrowserApprovalOutcome {
  if (
    response.decision === 'allow' ||
    // One approval only: the request has `canAlwaysAllow: false`.
    response.decision === 'always_allow'
  ) {
    return 'approved';
  }
  // The host adds `origin` when it closes a card that nobody answered.
  return 'origin' in response ||
    response.reason === MCP_PERMISSION_TIMED_OUT_REASON
    ? 'unavailable'
    : 'rejected';
}

export class BrowserApprovalCard implements BrowserApprovalPort {
  constructor(private readonly deps: BrowserApprovalCardDeps) {}

  async prompt(
    request: BrowserApprovalRequest,
  ): Promise<BrowserApprovalOutcome> {
    const { permissionPrompts, webviewManager, hostAttention } = this.deps;
    const { signal, summary } = request;
    if (signal?.aborted) return 'unavailable';

    const toolName = `ptah_browser_${request.tool}`;
    const card = {
      ...permissionPrompts.createRequest(
        { tool_name: toolName, input: { origin: request.origin, summary } },
        request.sessionId,
        BROWSER_APPROVAL_TIMEOUT_MS,
      ),
      description: summary,
      canAlwaysAllow: false,
    };
    const answered = new Promise<BrowserApprovalOutcome>((resolve) => {
      permissionPrompts.setPendingResolver(
        card.id,
        (response) => resolve(outcomeOf(response)),
        card,
      );
    });
    let closedByHost = false;
    const close = (reason: string): void => {
      closedByHost = true;
      permissionPrompts.resolveRequest({
        id: card.id,
        decision: 'deny',
        reason,
      });
    };
    const onAbort = (): void => close('The caller stopped waiting.');
    const removeCard = (): void => {
      webviewManager
        .sendMessage('ptah.main', MESSAGE_TYPES.PERMISSION_AUTO_RESOLVED, {
          id: card.id,
          toolName,
        })
        ?.catch((_sendError: unknown) => {
          // degradation-audit: optional-capability - the request is already
          // denied; a late answer to the old card finds no pending request.
        });
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      let delivered: boolean | undefined;
      try {
        delivered = await webviewManager.sendMessage(
          'ptah.main',
          MESSAGE_TYPES.PERMISSION_REQUEST,
          card,
        );
      } catch {
        // degradation-audit: reported - not delivered, so the action is denied.
        delivered = false;
      }
      if (delivered !== true) close('Permission window unavailable');
      const answer = await answered;
      const outcome = closedByHost ? 'unavailable' : answer;
      // A card without an owner must not stay on the screen.
      if (delivered === true && outcome === 'unavailable') removeCard();
      return outcome;
    } finally {
      signal?.removeEventListener('abort', onAbort);
      hostAttention?.resolve(
        attentionRequestKey('permission', card.id),
        card.timestamp,
      );
    }
  }
}
