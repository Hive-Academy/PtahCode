/**
 * The contract a child session receives with its task (TASK_2026_584).
 *
 * Pure text. Separate from `renderLaneCompletionContract`
 * (`lane-reporting-contract.ts`), whose wording is about a CLI process that
 * exits; a child session never exits on its own, it goes idle in its tab.
 */

export interface SessionChildContractInput {
  /** How the parent is named to the child (its label or tab id). */
  readonly parentLabel: string;
  readonly label: string;
  readonly branch: string;
  readonly worktreePath: string;
  readonly bashAllowlist: readonly string[];
  readonly denyWindowMs: number;
  /** Absolute task folder, when one was given. */
  readonly taskFolder?: string;
  /** Absolute deliverable paths. */
  readonly deliverables: readonly string[];
  /**
   * The level of the child tab. `yolo` means the child has no extra limit.
   * Any other value, or none, is a limited child (fail closed).
   */
  readonly permissionLevel?: string;
}

/** The contract text, opened and closed by a marker line the child can quote. */
export function renderSessionChildContract(
  input: SessionChildContractInput,
): string {
  const allowlist =
    input.bashAllowlist.length > 0
      ? input.bashAllowlist.map((entry) => `\`${entry}\``).join(', ')
      : '(none: every Bash command needs approval)';
  const limited = input.permissionLevel !== 'yolo';
  const lines: string[] = [
    '<ptah-session-contract>',
    `You are child session "${input.label}", started by the parent session ` +
      `${input.parentLabel} with ptah_session_start.`,
    `You work on branch ${input.branch} in the git worktree ${input.worktreePath}. ` +
      'Stay inside that worktree.',
    'You run unattended in your tab but users may type there. You can enter ' +
      'plan mode. AskUserQuestion and plan approval (ExitPlanMode) await user ' +
      'replies under your name in the parent tab. With no live parent, ' +
      'AskUserQuestion is refused. Decide, note your assumption and continue.',
    'MCP server `ptah` provides ptah_agent_report, ptah_agent_list, ' +
      'ptah_agent_spawn and ptah_agent_message. ' +
      (limited
        ? 'At ask or auto-edit, ptah_agent_message needs approval: give each ' +
          'lane a complete brief at the start. '
        : '') +
      'Use exact listed names (bare ' +
      'or prefixed). For deferred tools, search `ptah` and call there with the ' +
      'returned identifier. Never guess prefixes.',
    'Send progress, decisions and blockers to the parent via ' +
      'ptah_agent_report. Use `final: true` for a closing report so it joins ' +
      'the settle signal; blockers and questions without it go at once. If ' +
      '`ptah` is missing or an offline parent causes refusal, include the ' +
      'full report in this turn’s final message and continue the task.',
    'Child sessions cannot start sessions (ptah_session_start is refused).',
    'For initial and later parent fixes, delegate edits to a permitted lane with ' +
      'write paths, read ranges and a focused verify command unless one bounded edit is allowed.',
    'Runtime and usage budget warnings are advice. Finish your current task or milestone. ' +
      'If the whole task is complete, report the result and stay idle. If substantial work remains ' +
      'after the milestone, write HANDOFF.md and call ptah_session_handoff at that boundary. ' +
      'A successor session then continues the task in the same worktree.',
    `Bash commands that start with one of ${allowlist} run without asking. ` +
      'Any other command waits for approval in your tab and is denied after ' +
      `${formatWindow(input.denyWindowMs)}; prefer the allowed commands.`,
    'Commit your work on this branch only. Never merge, rebase onto, or push ' +
      'another branch, and never remove the worktree: the user owns merge, PR ' +
      'and worktree cleanup.',
  ];
  if (limited) {
    lines.push(
      'Your permission mode limits file and command rights, but it is not a ' +
        'sandbox. An allowed command such as `npm run`, `npx nx`, `npm test`, ' +
        '`npx jest` or a git hook runs project code, and you can write that ' +
        'code. Do not use it to go beyond your limits. Lanes you start are ' +
        'limited the same way.',
    );
  }
  if (input.taskFolder) {
    lines.push(`Task folder: ${input.taskFolder}`);
  }
  if (input.deliverables.length > 0) {
    lines.push(
      'Write every one of these deliverables before you go idle; the parent ' +
        'is told which are missing, empty, or not written by you:',
      ...input.deliverables.map((path) => `- ${path}`),
    );
  } else {
    lines.push(
      'No deliverables were declared; end each turn with a short summary of ' +
        'what you did and what is left.',
    );
  }
  lines.push('</ptah-session-contract>');
  return lines.join('\n');
}

/**
 * The prompt the child's SDK session receives. A task that starts with a
 * slash command (`/orchestrate TASK_...`) must stay first, or the SDK would
 * not expand it; the contract then follows as the command's trailing text.
 * Any other task follows the contract.
 */
export function composeSessionChildPrompt(
  contract: string,
  task: string,
): string {
  const trimmed = task.trim();
  return trimmed.startsWith('/')
    ? `${trimmed}\n\n${contract}`
    : `${contract}\n\n${trimmed}`;
}

function formatWindow(ms: number): string {
  if (ms <= 0) return 'no wait (denied at once)';
  if (ms % 60_000 === 0) {
    const minutes = ms / 60_000;
    return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  }
  const seconds = Math.ceil(ms / 1000);
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}
