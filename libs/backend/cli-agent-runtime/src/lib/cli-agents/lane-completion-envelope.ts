import type {
  AgentActionNotice,
  LaneCompletionSignal,
  LaneDeliverableCheck,
} from '@ptah-extension/shared';
import {
  formatAgentActionReason,
  formatAgentActorLabel,
  isAgentBudgetStopReason,
} from '@ptah-extension/shared';

function escape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function duration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** What the disk check found for one deliverable, as the machine-readable facts name it. */
/** Appended to the deliverable line of a file that only the working-directory fallback found. */
export const OUTSIDE_TASK_FOLDER_NOTE =
  ' (found outside the task folder, check by hand)';

function deliverableState(check: LaneDeliverableCheck): string {
  if (!check.exists) return 'missing';
  if ((check.bytes ?? 0) === 0) return 'empty';
  if (check.writtenAfterSpawn === false) return 'stale';
  return check.foundOutsideTaskFolder ? 'outside' : 'written';
}

/**
 * The `deliverable-checks` attribute: one `[declared, state, places]` triple per declared
 * deliverable, or nothing when the parallel lists do not match (a reader then has no fact).
 */
export function deliverableChecksAttribute(
  declared: readonly string[] | undefined,
  candidates: readonly (readonly string[])[] | undefined,
  checks: readonly LaneDeliverableCheck[],
): string | undefined {
  if (
    !declared ||
    !candidates ||
    declared.length === 0 ||
    declared.length !== checks.length ||
    declared.length !== candidates.length
  )
    return undefined;
  return `deliverable-checks="${escape(
    JSON.stringify(
      checks.map((check, index) => [declared[index], deliverableState(check), candidates[index]]),
    ),
  )}"`;
}

/**
 * Facts that a reader may rely on without parsing the text below: the CLI session, the host's
 * completion time and, per declared deliverable, what the disk check found. They sit in the
 * opening tag, escaped, so a quoted report in the body cannot forge them.
 */
function factAttributes(signal: LaneCompletionSignal): string[] {
  const checks = deliverableChecksAttribute(
    signal.declaredDeliverables,
    signal.deliverableCandidates,
    signal.deliverables,
  );
  return [
    ...(signal.cliSessionId
      ? [`cli-session-id="${escape(signal.cliSessionId)}"`]
      : []),
    `completed-at="${escape(signal.completedAt)}"`,
    ...(checks ? [checks] : []),
  ];
}

function deliverableLine(check: LaneDeliverableCheck): string {
  if (!check.exists) return `- ${check.path} — MISSING`;
  if ((check.bytes ?? 0) === 0) return `- ${check.path} — EMPTY`;
  const stale =
    check.writtenAfterSpawn === false ? ' (NOT written by this run)' : '';
  const outside = check.foundOutsideTaskFolder ? OUTSIDE_TASK_FOLDER_NOTE : '';
  return `- ${check.path} — ${check.bytes} bytes${stale}${outside}`;
}

/**
 * Who stopped the lane and why, for a lane the host stopped. Decodes historical
 * budget stop reasons and legacy repeat-call stops (written only by builds
 * before TASK_2026_2423).
 */
function hostStopLine(signal: LaneCompletionSignal): string | undefined {
  if (!signal.stopReason) return undefined;
  if (isAgentBudgetStop(signal))
    return `Stopped by Ptah (agent budget), not by the caller: ${signal.stopReason}; limit: ${signal.budgetLimit ?? 'configured limit'}.`;
  // Provider stops (usage-limit, auth, ...) are not host stops: keep the tool-call line.
  if (signal.stopReason !== 'repeat-call') return undefined;
  const calls =
    signal.toolCalls !== undefined ? ` (${signal.toolCalls} tool calls)` : '';
  const why =
    signal.repeatedCalls !== undefined
      ? `repeated the same call ${signal.repeatedCalls} times`
      : 'repeated the same call';
  return `Stopped by Ptah: ${why}${calls}. The caller did not stop it.`;
}

/**
 * The lane's last Ptah notice, in the past tense: the lane has already returned, so it is
 * context for the parent, not a live state.
 */
function actionNoticeLine(notice: AgentActionNotice, agentId: string): string {
  const actor = formatAgentActorLabel(notice);
  const because = formatAgentActionReason(notice);
  if (notice.action === 'asked-handoff')
    return `Ptah notice: ${actor} asked ${agentId} for a handoff because ${because}. The lane has since returned; check that its report covers the remaining work.`;
  if (notice.action === 'paused') {
    return `Ptah notice: ${actor} paused new work for ${agentId} because ${because}. The lane has since returned. Review its report before you resume it.`;
  }
  return `Ptah notice: ${actor} ended ${agentId} because ${because}.`;
}

function isAgentBudgetStop(signal: LaneCompletionSignal): boolean {
  return isAgentBudgetStopReason(signal.stopReason);
}

function nextAction(signal: LaneCompletionSignal): string {
  if (isAgentBudgetStop(signal))
    return 'Next: read the progress pointer and deliverables, then resume with the remaining work when a CLI Session ID is present.';
  switch (signal.verdict) {
    case 'delivered':
      if (signal.stopReason) {
        return 'Next: Ptah stopped this lane before it finished, so its deliverable files may be only a skeleton or partly filled. Read them and treat any missing section as NOT done; resume the lane with the gaps named when a CLI Session ID is present.';
      }
      return 'Next: read the deliverable files and verify the work yourself. A lane writing its file is not proof the content is right.';
    case 'no-deliverable':
      return 'Next: this lane exited without writing every deliverable it was given, so treat the task as NOT done. Read its output with ptah_agent_read to see how far it got, then resume it with the missing paths named, or do the work another way. Do not report this lane as complete.';
    case 'failed':
      return 'Next: the lane did not finish. Read its output with ptah_agent_read, then resume it when a CLI Session ID is present or respawn with a smaller task.';
    case 'stopped':
      return 'Next: the lane was stopped on request before it finished, so treat its work as unfinished. Read its output with ptah_agent_read; resume it only if the user still wants the task done.';
    case 'unverified':
      return 'Next: read the lane output and check its claims against the files and the project tests before you use them.';
  }
}

export function buildLaneCompletionEnvelope(
  signal: LaneCompletionSignal,
): string {
  const attrs = [
    `agent-id="${escape(signal.agentId)}"`,
    `agent="${escape(signal.agentLabel)}"`,
    `cli="${escape(signal.cli)}"`,
    `status="${escape(signal.status)}"`,
    `verdict="${escape(signal.verdict)}"`,
    ...(signal.stopReason ? [`stop-reason="${escape(signal.stopReason)}"`] : []),
    ...factAttributes(signal),
  ].join(' ');
  const lines: string[] = [
    `Lane ${signal.agentLabel} finished: ${signal.status}` +
      (signal.exitCode !== undefined ? ` (exit code ${signal.exitCode})` : '') +
      ` after ${duration(signal.durationMs)}.`,
    `Task: ${signal.taskHeadline || '(no task headline)'}`,
  ];
  const stopLine = hostStopLine(signal);
  if (stopLine) lines.push(stopLine);
  else if (signal.toolCalls !== undefined)
    lines.push(`Tool calls: ${signal.toolCalls}.`);
  if (signal.heldBudgetWarning && !isAgentBudgetStop(signal))
    lines.push('Budget warning: Ptah budget monitor asked this lane for a handoff, but the request had not reached the lane when it returned.');
  if (signal.queuedMessagesDropped)
    lines.push(
      `Queued messages dropped by the stop: ${signal.queuedMessagesDropped}. Send them again if they still matter.`,
    );
  if (signal.role) lines.push(`Role: ${signal.role}`);
  switch (signal.mcpAttachment) {
    case 'attached':
      lines.push('MCP attachment: attached.');
      break;
    case 'not-attached':
      lines.push(signal.mcpAttachmentWarning
        ? `MCP attachment: not attached (${signal.mcpAttachmentWarning}).`
        : 'MCP attachment: not attached.');
      break;
    case 'not-configured':
      lines.push('MCP attachment: not configured.');
      break;
    default:
      lines.push('MCP attachment: status unavailable.');
  }
  if (signal.taskFolder) lines.push(`Task folder: ${signal.taskFolder}`);
  if (signal.deliverables.length === 0) {
    lines.push(
      'Deliverables: none were declared at spawn, so nothing was checked. Read the lane output before you trust this result, and declare "deliverables" on the next spawn so the next signal can verify it.',
    );
  } else {
    lines.push('Deliverables:', ...signal.deliverables.map(deliverableLine));
  }
  lines.push(
    `Reports sent by this lane before it ended: ${signal.reportsDelivered}.`,
  );
  if (signal.cliSessionId)
    lines.push(`CLI Session ID: ${signal.cliSessionId} — pass it as resume_session_id to continue this lane instead of respawning it.`);
  if (isAgentBudgetStop(signal))
    lines.push(`Progress pointer: ${(signal.progressPointer ?? `CLI Session ID ${signal.cliSessionId ?? 'unavailable'}; inspect lane ${signal.agentId} output`).slice(0, 240)}`);
  // The latest action notice is context only: the lane's own ending is its cause.
  if (signal.actionNotice)
    lines.push(actionNoticeLine(signal.actionNotice, signal.agentId));
  lines.push(nextAction(signal));
  return `<agent-lane-completed ${attrs}>\n${lines.join('\n')}\n</agent-lane-completed>`;
}
