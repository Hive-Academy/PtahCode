import {
  isGatewayRoutingId,
  type McpCallerBinding,
  type McpCallerCapability,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';

export type AgentProposalCallerFailureCode =
  'NO_REVIEW_SURFACE' | 'BOT_SESSION_REFUSED';

export type AgentProposalSessionKind = 'top-level' | 'child';

export interface AgentProposalCallerGateInput {
  readonly sessionId?: string;
  readonly agentId?: string;
  readonly binding?: McpCallerBinding;
  readonly capability?: McpCallerCapability;
  readonly workspaceRoot?: string | null;
  readonly sessionTitle?: string | null;
  /**
   * Optional host check for whether `sessionId` is a child session (for
   * example via `SessionMetadataStore` `isChildSession` or
   * `ISessionSpawner.isChildSession`). When absent, only `resolveParentSessionId`
   * determines child status; throwing or returning a non-boolean fails closed.
   */
  readonly isChildSession?: (sessionId: string) => boolean | Promise<boolean>;
  /**
   * Required host lookup returning the direct parent session id of a child
   * session so `rootSessionId` resolves to the top-level session of the child
   * tree. Absent, throwing, a parent cycle, or a known child without a parent
   * fails closed.
   */
  readonly resolveParentSessionId?: (
    sessionId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * Optional host lookup returning the tab title of `sessionId`, or
   * `null`/`undefined` when unknown. Throwing fails closed.
   */
  readonly resolveSessionTitle?: (
    sessionId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /**
   * Host probe for restricted autonomous sessions (or their children) that
   * cannot propose changes. Absent, throwing, or returning anything other than
   * `false` fails closed with `BOT_SESSION_REFUSED`.
   */
  readonly isRestrictedSession?: (
    sessionId: string,
  ) => boolean | Promise<boolean>;
  readonly messages?: {
    readonly noReviewSurface?: string;
    readonly restrictedSession?: string;
  };
  readonly logger?: Pick<Logger, 'warn'>;
}

export type AgentProposalCallerGateResult =
  | {
      readonly ok: true;
      readonly sessionId: string;
      readonly rootSessionId: string;
      readonly sessionKind: AgentProposalSessionKind;
      readonly sessionTitle: string | null;
      readonly workspaceRoot: string | null;
    }
  | {
      readonly ok: false;
      readonly code: AgentProposalCallerFailureCode;
      readonly message: string;
    };

export const DEFAULT_NO_REVIEW_SURFACE_MESSAGE =
  'Proposals need a chat session the user can see.';

export const DEFAULT_RESTRICTED_SESSION_MESSAGE =
  'This session cannot propose changes.';

const MAX_PARENT_TREE_DEPTH = 64;

function trimmedNonEmpty(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function reject(
  code: AgentProposalCallerFailureCode,
  message: string,
): AgentProposalCallerGateResult {
  return { ok: false, code, message };
}

async function checkRestrictedSession(
  targetSessionId: string,
  probe: ((sessionId: string) => boolean | Promise<boolean>) | undefined,
  restrictedMessage: string,
  logger: Pick<Logger, 'warn'> | undefined,
): Promise<boolean> {
  if (typeof probe !== 'function') {
    return false;
  }
  try {
    const result = await probe(targetSessionId);
    return result === false;
  } catch (error: unknown) {
    // degradation-audit: reported — logged as a warning, and the caller is refused.
    logger?.warn(
      '[MCP] restricted session probe failed; refusing proposal caller',
      {
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return false;
  }
}

/**
 * Reusable fail-closed caller gate for agent proposal MCP tools.
 *
 * Allows privileged top-level chat sessions and ordinary child sessions with
 * their own tab (`kind: 'session'`). Refuses limited capabilities, CLI lanes,
 * non-session bindings, missing or mismatched host-bound session ids, gateway
 * (`gw-`) sessions, restricted sessions and their children, and any probe
 * failure. Resolves `rootSessionId` across parent links up to the top-level
 * session of the child tree, plus `sessionKind` and `sessionTitle`.
 */
export async function checkAgentProposalCaller(
  input: AgentProposalCallerGateInput,
): Promise<AgentProposalCallerGateResult> {
  const noReviewSurfaceMessage =
    input.messages?.noReviewSurface ?? DEFAULT_NO_REVIEW_SURFACE_MESSAGE;
  const restrictedSessionMessage =
    input.messages?.restrictedSession ?? DEFAULT_RESTRICTED_SESSION_MESSAGE;

  if (
    (input.capability !== undefined && input.capability !== 'privileged') ||
    (input.binding?.capability !== undefined &&
      input.binding.capability !== 'privileged')
  ) {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }

  // CLI lanes (agent bindings or /agent/{id} callers) and non-session bindings have no interactive chat review surface.
  if (
    input.binding?.kind === 'agent' ||
    trimmedNonEmpty(input.binding?.agentId) !== undefined ||
    trimmedNonEmpty(input.agentId) !== undefined
  ) {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }
  if (input.binding !== undefined && input.binding.kind !== 'session') {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }

  const contextSessionId = trimmedNonEmpty(input.sessionId);
  const bindingSessionId =
    input.binding?.kind === 'session'
      ? trimmedNonEmpty(input.binding.sessionId)
      : undefined;

  if (input.binding !== undefined) {
    if (bindingSessionId === undefined) {
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
    if (
      contextSessionId !== undefined &&
      contextSessionId !== bindingSessionId
    ) {
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
  }

  const effectiveSessionId = bindingSessionId ?? contextSessionId;
  if (
    effectiveSessionId === undefined ||
    isGatewayRoutingId(effectiveSessionId)
  ) {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }

  const callerAllowed = await checkRestrictedSession(
    effectiveSessionId,
    input.isRestrictedSession,
    restrictedSessionMessage,
    input.logger,
  );
  if (!callerAllowed) {
    return reject('BOT_SESSION_REFUSED', restrictedSessionMessage);
  }

  let flaggedAsChild = false;
  if (input.isChildSession !== undefined) {
    if (typeof input.isChildSession !== 'function') {
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
    try {
      const result = await input.isChildSession(effectiveSessionId);
      if (typeof result !== 'boolean') {
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      flaggedAsChild = result;
    } catch (error: unknown) {
      input.logger?.warn(
        '[MCP] child session probe failed; refusing proposal caller',
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
  }

  // The parent lookup is required: without it a child session would count as
  // its own root, skip the ancestor probe, and get its own proposal limits.
  if (typeof input.resolveParentSessionId !== 'function') {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }
  const ancestors: string[] = [];
  let rootSessionId = effectiveSessionId;
  {
    const visited = new Set<string>([effectiveSessionId]);
    let current = effectiveSessionId;
    for (let hop = 0; hop < MAX_PARENT_TREE_DEPTH; hop += 1) {
      let rawParent: string | null | undefined;
      try {
        rawParent = await input.resolveParentSessionId(current);
      } catch (error: unknown) {
        input.logger?.warn(
          '[MCP] parent session lookup failed; refusing proposal caller',
          {
            error: error instanceof Error ? error.message : String(error),
          },
        );
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      if (
        rawParent !== undefined &&
        rawParent !== null &&
        typeof rawParent !== 'string'
      ) {
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      const parentId = trimmedNonEmpty(rawParent);
      if (parentId === undefined) {
        break;
      }
      if (visited.has(parentId)) {
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      if (isGatewayRoutingId(parentId)) {
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      visited.add(parentId);
      ancestors.push(parentId);
      rootSessionId = parentId;
      current = parentId;
    }
    if (ancestors.length >= MAX_PARENT_TREE_DEPTH) {
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
  }

  // A known child whose parent link is lost (for example after a restart)
  // cannot be checked against its ancestors or its root limits: fail closed.
  if (flaggedAsChild && ancestors.length === 0) {
    return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
  }

  for (const ancestorId of ancestors) {
    const ancestorAllowed = await checkRestrictedSession(
      ancestorId,
      input.isRestrictedSession,
      restrictedSessionMessage,
      input.logger,
    );
    if (!ancestorAllowed) {
      return reject('BOT_SESSION_REFUSED', restrictedSessionMessage);
    }
  }

  const sessionKind: AgentProposalSessionKind =
    flaggedAsChild || ancestors.length > 0 ? 'child' : 'top-level';

  let sessionTitle = trimmedNonEmpty(input.sessionTitle) ?? null;
  if (sessionTitle === null && input.resolveSessionTitle !== undefined) {
    if (typeof input.resolveSessionTitle !== 'function') {
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
    try {
      const resolvedTitle = await input.resolveSessionTitle(effectiveSessionId);
      if (
        resolvedTitle !== undefined &&
        resolvedTitle !== null &&
        typeof resolvedTitle !== 'string'
      ) {
        return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
      }
      sessionTitle = trimmedNonEmpty(resolvedTitle) ?? null;
    } catch (error: unknown) {
      input.logger?.warn(
        '[MCP] session title lookup failed; refusing proposal caller',
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return reject('NO_REVIEW_SURFACE', noReviewSurfaceMessage);
    }
  }

  return {
    ok: true,
    sessionId: effectiveSessionId,
    rootSessionId,
    sessionKind,
    sessionTitle,
    workspaceRoot: trimmedNonEmpty(input.workspaceRoot) ?? null,
  };
}
