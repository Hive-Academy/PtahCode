/**
 * The completion contract every lane is given (TASK_2026_515).
 *
 * One text, two prompt-assembly points, because a lane's prompt is built in
 * two different places and a second copy of these words would drift:
 *
 *  - `buildTaskPrompt` (`cli-adapters/cli-adapter.utils.ts`) — every rival CLI
 *    adapter.
 *  - the `ptahCliId` branch of `agent-namespace.builder.ts` — Ptah CLI lanes,
 *    whose task string is handed to the SDK verbatim and never passes through
 *    `buildTaskPrompt`.
 *
 * The contract asks the lane to write its deliverable before exit. The notifier
 * checks the file. Reports are for blockers, questions, partial work and
 * decisions that need parent action.
 */

import {
  DEFAULT_PTAH_MCP_DISPLAY_NAME,
  renderLaneMcpToolGuidance,
} from './ptah-mcp-tool-guidance.constant';

export const LANE_PLAN_MODE_INSTRUCTION = 'This lane runs in Plan mode (read-only). Do not wait for approval. If the task needs file writes, stop and say "BLOCKED: plan mode" with the reason in your final message.';

/**
 * Append the Plan instruction once when the RESOLVED lane permission is plan.
 * The spawn paths call this after the policy resolver, so a Plan that comes
 * from a saved lane default is covered too. A task that already carries the
 * instruction (for example from `renderLaneCompletionContract`) is returned
 * unchanged.
 */
export function withLanePlanModeInstruction(
  task: string,
  resolvedPermission: string | undefined,
): string {
  if (resolvedPermission !== 'plan' || task.includes(LANE_PLAN_MODE_INSTRUCTION)) {
    return task;
  }
  return `${task}\n\n${LANE_PLAN_MODE_INSTRUCTION}`;
}

const TWO_WAY_MESSAGING_GUIDANCE = [
  '- Call `ptah_agent_report` only for blockers, partial work, open decisions, or progress the parent must act on. Clean success uses the completion signal and deliverable file. A closing success report, if sent, sets `final: true` and may be held for completion. Do not retry pending reports.',
  '- Parent messages may arrive between turns and override this task.',
  '- Before spawning, read `ptah_agent_list`; names and capabilities vary by run.',
  '- `ptah_agent_message` queues by default. `delivery: now` steers if supported; interrupt-resume needs `allowPartialTurnLoss: true` and some lanes refuse it. Read mode and receipt id; accepted is not settled. Check `ptah_agent_message_status`.',
].join('\n');

export function renderLaneMessagingGuidance(
  displayName = DEFAULT_PTAH_MCP_DISPLAY_NAME,
): string {
  return [
    'Two-way messaging: your parent session can reach you.',
    '- ' + renderLaneMcpToolGuidance(displayName),
    TWO_WAY_MESSAGING_GUIDANCE,
  ].join('\n');
}

export interface LaneCompletionContractInput {
  readonly effectivePermission?: string;
  readonly canUsePtahMcp?: boolean;
  /** Standalone prompt assembly for Ptah CLI, which skips buildTaskPrompt. */
  readonly includeMessaging?: boolean;
  readonly taskFolder?: string;
  readonly deliverables?: readonly string[];
}

/**
 * Render the block appended to a lane's prompt.
 */
export function renderLaneCompletionContract(
  input: LaneCompletionContractInput,
): string {
  const { taskFolder, deliverables = [] } = input;
  const lines: string[] = ['## Before you exit'];
  if (input.effectivePermission === 'plan') {
    lines.push(LANE_PLAN_MODE_INSTRUCTION);
  }

  if (deliverables.length > 0) {
    lines.push(
      'Write every one of these files before your final message. The session ' +
        'that spawned you checks each path the moment you exit, and a clean ' +
        'exit with a missing or empty file is reported as work NOT done:',
      ...deliverables.map((path) => `- ${path}`),
    );
  } else if (taskFolder) {
    lines.push(
      `Write your deliverable under ${taskFolder} before your final message.`,
    );
  } else {
    lines.push(
      'State your deliverable in your final message before you exit.',
    );
  }

  if (input.canUsePtahMcp === false) {
    lines.push(
      'Put what you produced, the absolute path of each file, and anything you could not do in your final message; Ptah MCP reporting is unavailable.',
    );
  } else {
    lines.push('Summarize the outcome in your final message.');
  }
  lines.push('Never end a turn claiming success for a file you did not write.');

  const completion = lines.join('\n');
  return input.includeMessaging && input.canUsePtahMcp !== false
    ? `${renderLaneMessagingGuidance()}\n\n${completion}`
    : completion;
}
