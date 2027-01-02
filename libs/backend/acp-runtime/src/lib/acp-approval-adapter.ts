/**
 * The approval adapter: an ACP `session/request_permission` request asked of a
 * {@link ProviderApprovalSink} (the chat's approval UI), and the sink's
 * decision turned back into the ACP answer.
 *
 * Options are chosen by `kind`, never by id or position (ids and order differ
 * per agent):
 * - `accept` -> `allow_once`;
 * - `acceptForSession` -> `allow_once` only. ACP `allow_always` asks the agent
 *   to remember the grant with a scope and duration the agent chooses, which
 *   can outlive this session; a session-scoped approval must not widen into
 *   that (PR #1445 review). Ptah keeps no allow-list of its own (A17), so the
 *   agent asks again next time;
 * - `decline` -> `reject_once`;
 * - `cancel`, an abort, a sink that rejects, or a decision with no matching
 *   option -> `cancelled`. Nothing but an explicit accept ever allows.
 */
import type {
  RequestPermissionRequest,
  RequestPermissionResponse,
} from '@agentclientprotocol/sdk';
import type {
  ProviderApprovalDecision,
  ProviderApprovalRequest,
  ProviderApprovalSink,
} from '@ptah-extension/provider-session-contracts';
import {
  extractAcpMcpArguments,
  isUnresolvedAcpWrapper,
  maskAcpDesktopFields,
  maskAcpWrapperArguments,
  redactAcpDesktopInput,
} from '@ptah-extension/shared';
import { acpDesktopIdentityOfFrames } from './acp-desktop-call-identities';
import {
  cancelledResponse,
  firstOptionIdOfKind,
  offeredOptions,
  selectedResponse,
  toolTitleOf,
} from './acp-permission-policy';
import { isRecord } from './acp-session-helpers';
import type { AcpPermissionCallIdentity } from './acp-session-update-mapper';

const FALLBACK_TITLE = 'a tool call';
/** The desktop tool whose mask an input gets that no field mask can read. */
const TYPED_TEXT_TOOL = 'mcp__ptah__ptah_desktop_type_text';

/** The option kinds tried for a decision, in order. */
const KIND_LADDER: Readonly<
  Record<ProviderApprovalDecision, readonly string[]>
> = {
  accept: ['allow_once'],
  acceptForSession: ['allow_once'],
  decline: ['reject_once'],
  cancel: [],
};

export interface AcpApprovalOutcome {
  readonly decision: ProviderApprovalDecision;
  readonly response: RequestPermissionResponse;
  /** True unless an allow option was selected. */
  readonly refused: boolean;
}

/**
 * The neutral request a sink is shown. Never throws. `callIdentity` is what
 * all frames of the call, this request included, said about it (a request
 * may omit the tool an earlier frame named); without it the request is read
 * alone by the same rule. When any frame named a desktop tool, the input is
 * masked: a call whose fixed MCP label names another tool
 * (`conflictingToolName`) keeps that tool's input with only the desktop typed
 * fields (`text`, `keys`) masked, through {@link maskAcpDesktopFields}, which
 * falls back to the full mask for an input it cannot mask field by field;
 * any other desktop call gets the full mask of {@link redactAcpDesktopInput}.
 * While a desktop grant is active, wrapper arguments of a tool that no frame
 * named yet may be typed text too: their values are hidden and the keys, the
 * tool name and the other fields stay readable, with a note that says why.
 * With no grant the input is shown as it came.
 */
export function toProviderApprovalRequest(
  request: RequestPermissionRequest,
  requestId: string,
  callIdentity?: AcpPermissionCallIdentity,
): ProviderApprovalRequest {
  const toolCall: unknown = isRecord(request) ? request.toolCall : undefined;
  const call = isRecord(toolCall) ? toolCall : {};
  const rawTitle = toolTitleOf(request);
  const callName = typeof call['name'] === 'string' ? call['name'] : undefined;
  const rawInput: unknown = call['rawInput'];
  const labels = { title: rawTitle, name: callName, input: rawInput };
  const {
    desktopToolName: desktopIdentity,
    conflictingToolName: conflictingTool,
  } = callIdentity ?? acpDesktopIdentityOfFrames(labels);
  const isUnresolvedWrapper = callIdentity
    ? callIdentity.isUnresolvedWrapper === true
    : isUnresolvedAcpWrapper(labels);
  const hasRawInput = rawInput !== undefined;
  const safeInput = !desktopIdentity
    ? isUnresolvedWrapper
      ? (maskAcpWrapperArguments(rawInput) ??
        maskAcpDesktopFields(
          TYPED_TEXT_TOOL,
          extractAcpMcpArguments(rawInput) ?? rawInput,
        ))
      : rawInput
    : conflictingTool
      ? maskAcpDesktopFields(desktopIdentity, rawInput)
      : redactAcpDesktopInput(desktopIdentity, rawInput);
  return {
    requestId,
    ...(typeof call['toolCallId'] === 'string'
      ? { toolCallId: call['toolCallId'] }
      : {}),
    title: rawTitle ?? FALLBACK_TITLE,
    ...(typeof call['kind'] === 'string' ? { kind: call['kind'] } : {}),
    ...(hasRawInput || desktopIdentity ? { input: safeInput } : {}),
    ...(desktopIdentity ? { desktopToolName: desktopIdentity } : {}),
    ...(conflictingTool ? { conflictingToolName: conflictingTool } : {}),
  };
}

/** The ACP answer for a decision. Never throws. */
export function acpResponseForDecision(
  request: RequestPermissionRequest,
  decision: ProviderApprovalDecision,
): { response: RequestPermissionResponse; refused: boolean } {
  const offered = offeredOptions(request);
  const ladder = Object.prototype.hasOwnProperty.call(KIND_LADDER, decision)
    ? KIND_LADDER[decision]
    : [];
  for (const kind of ladder) {
    const optionId = firstOptionIdOfKind(offered, kind);
    if (optionId !== undefined) {
      return {
        response: selectedResponse(optionId),
        refused: !kind.startsWith('allow_'),
      };
    }
  }
  return { response: cancelledResponse(), refused: true };
}

/**
 * Ask the sink and map its answer. Resolves `cancel` when `signal` aborts
 * first or the sink rejects; never rejects itself.
 */
export async function requestAcpApproval(
  sink: ProviderApprovalSink,
  request: RequestPermissionRequest,
  approval: ProviderApprovalRequest,
  signal: AbortSignal,
): Promise<AcpApprovalOutcome> {
  let decision: ProviderApprovalDecision = 'cancel';
  if (!signal.aborted) {
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<'cancel'>((resolve) => {
      onAbort = () => resolve('cancel');
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      decision = await Promise.race([sink.request(approval, signal), aborted]);
    } catch {
      // degradation-audit: optional-capability - a failing sink never authorizes;
      // the request is answered `cancelled`.
      decision = 'cancel';
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    // A sink that aborted synchronously and then returned an already settled
    // `accept` can win the race above; an abort always wins (PR #1445 review).
    if (signal.aborted) decision = 'cancel';
  }
  // Own keys only: a sink answer such as `toString` is no decision.
  if (!Object.prototype.hasOwnProperty.call(KIND_LADDER, decision))
    decision = 'cancel';
  return { decision, ...acpResponseForDecision(request, decision) };
}
