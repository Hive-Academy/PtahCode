import { acpDesktopFrameEvidence } from '@ptah-extension/shared';
import { isRecord } from './acp-session-helpers';

/** More open calls than one turn can have; the oldest one goes first. */
const MAX_TRACKED_CALLS = 512;

/** What one ACP frame says about a tool call. */
type AcpCallLabels = Parameters<typeof acpDesktopFrameEvidence>[0];

/** What all frames of one tool call say about its identity. */
export interface AcpDesktopCallIdentity {
  /** The desktop secret tool whose typed fields are masked. */
  readonly desktopToolName?: string;
  /**
   * A fixed `mcp_<server>_<tool>` label of another tool, seen for a call that
   * also has desktop evidence. It names the operation to show; the typed
   * fields stay masked.
   */
  readonly conflictingToolName?: string;
}

/** The evidence kept for one call; the first of each kind wins. */
interface CallEvidence {
  /** A desktop tool that a label or the arguments named. */
  readonly desktop?: string;
  /** A fixed label of another MCP tool. */
  readonly foreign?: string;
}

function addFrames(
  evidence: CallEvidence,
  frames: readonly AcpCallLabels[],
): CallEvidence {
  let { desktop, foreign } = evidence;
  for (const frame of frames) {
    const seen = acpDesktopFrameEvidence(frame);
    desktop ??= seen.desktopTool;
    foreign ??= seen.foreignTool;
  }
  return {
    ...(desktop ? { desktop } : {}),
    ...(foreign ? { foreign } : {}),
  };
}

/**
 * One rule for every frame order: any desktop evidence masks the call; a
 * foreign label only names the operation, and is reported when the call is
 * masked.
 */
function identityOf({
  desktop,
  foreign,
}: CallEvidence): AcpDesktopCallIdentity {
  if (!desktop) return {};
  return {
    desktopToolName: desktop,
    ...(foreign ? { conflictingToolName: foreign } : {}),
  };
}

/** The identity that these frames alone give a call; nothing is kept. */
export function acpDesktopIdentityOfFrames(
  ...frames: readonly AcpCallLabels[]
): AcpDesktopCallIdentity {
  return identityOf(addFrames({}, frames));
}

/**
 * The open tool calls of one session with desktop or foreign-tool evidence,
 * by `toolCallId`. ACP frames omit unchanged fields, so a later update or a
 * permission request may carry the typed text without naming the tool, and
 * an earlier frame may have named another tool.
 *
 * For masking only: agent-supplied arguments can set an identity, so it must
 * never feed a permission grant.
 */
export interface AcpDesktopCallIdentities {
  /**
   * Add what the frames say about the call. Returns the desktop tool whose
   * typed fields are masked, by {@link AcpDesktopCallIdentity}'s rule.
   */
  observe(
    toolCallId: string,
    ...frames: readonly AcpCallLabels[]
  ): string | undefined;
  /** {@link observe} for the untrusted `toolCall` of a permission request. */
  observePermission(request: unknown): string | undefined;
  /** What all frames of the call said so far. */
  identityOf(toolCallId: string): AcpDesktopCallIdentity;
  /** The call completed, failed or was cancelled. */
  release(toolCallId: string): void;
  /** The turn or the agent process was replaced. */
  clear(): void;
}

export function createAcpDesktopCallIdentities(): AcpDesktopCallIdentities {
  const calls = new Map<string, CallEvidence>();
  const identity = (toolCallId: string): AcpDesktopCallIdentity => {
    const evidence = calls.get(toolCallId);
    return evidence ? identityOf(evidence) : {};
  };
  const observe: AcpDesktopCallIdentities['observe'] = (
    toolCallId,
    ...frames
  ) => {
    const known = calls.get(toolCallId);
    const evidence = addFrames(known ?? {}, frames);
    if (known || Object.keys(evidence).length > 0) {
      if (!known && calls.size >= MAX_TRACKED_CALLS) {
        const oldest = calls.keys().next();
        if (!oldest.done) calls.delete(oldest.value);
      }
      calls.set(toolCallId, evidence);
    }
    return identity(toolCallId).desktopToolName;
  };
  return {
    observe,
    observePermission(request) {
      const call = isRecord(request) ? request['toolCall'] : undefined;
      if (!isRecord(call) || typeof call['toolCallId'] !== 'string') {
        return undefined;
      }
      const { title, name } = call;
      return observe(call['toolCallId'], {
        title: typeof title === 'string' ? title : undefined,
        name: typeof name === 'string' ? name : undefined,
        input: call['rawInput'],
      });
    },
    identityOf: identity,
    release: (toolCallId) => void calls.delete(toolCallId),
    clear: () => calls.clear(),
  };
}
