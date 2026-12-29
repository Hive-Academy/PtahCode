import type { CliType } from '@ptah-extension/shared';

/** Badge colour slot. Colour goes on the badge only; the copy stays `text-base-content` (deviation 6). */
export type CliPermissionTone = 'warning' | 'info' | 'error' | 'neutral';

/** What the Permissions & Safety cell shows for one CLI: a short badge and the ℹ popover text. */
export interface CliPermissionNote {
  readonly badge: string;
  readonly tone: CliPermissionTone;
  readonly detail: string;
}

/**
 * CLI ids whose copy is new in this task and still needs the user's review (shown with the
 * Orchestration visual review, Batch 36). The other ids reuse the pre-#575 wording (#70).
 */
export const PENDING_USER_REVIEW_IDS: readonly CliType[] = [
  'copilot',
  'ptah-cli',
  'grok',
  'claude',
];

/**
 * Wording from the pre-#575 Orchestration tab (`git show 7ecdefa45^1:…/agent-orchestration-config.component.ts`
 * :350-359, :530-540, :580-590, :631-641, :701-711). Badges follow `prototypes/final/orchestration.html`.
 */
const FIXED_NOTES: Readonly<
  Record<CliType, CliPermissionNote>
> = {
  copilot: {
    badge: 'Follows lane policy',
    tone: 'info',
    detail: 'Copilot tool approvals follow the lane permission policy.',
  },
  codex: {
    badge: 'Full auto',
    tone: 'warning',
    detail: 'Full auto — Codex runs headless with full access.',
  },
  'codex-api': {
    badge: 'Full auto',
    tone: 'warning',
    detail: 'Full auto — Codex (API) runs headless with full access.',
  },
  cursor: {
    badge: 'Full auto',
    tone: 'warning',
    detail: 'Full auto — Cursor runs headless with full access.',
  },
  antigravity: {
    badge: 'Full auto',
    tone: 'warning',
    detail: 'Full auto — Antigravity runs headless with full access.',
  },
  opencode: {
    badge: '--auto flag',
    tone: 'info',
    detail: 'Full auto — opencode runs headless with --auto.',
  },
  pi: {
    badge: 'No MCP / gate',
    tone: 'error',
    detail:
      'No approval gate and no MCP support — Pi always runs tools with full process permissions.',
  },
  // NEW copy, pending user review. Ptah CLI agents take the chat's permission level
  // (`ptah-cli-registry.ts` resolvePermissionOptions: yolo → bypassPermissions, auto-edit → acceptEdits,
  // plan → plan, otherwise default with a prompt per tool call).
  'ptah-cli': {
    badge: 'Follows Autopilot',
    tone: 'info',
    detail:
      "Uses the chat's Autopilot setting. With Autopilot off, each tool call waits for your approval; " +
      'Auto-edit approves file edits only; Plan Mode is read-only; Full Auto approves every action.',
  },
  // NEW copy (TASK_2026_617), pending user review. The ACP permission policy (`acp-permission-policy.ts`)
  // approves a `session/request_permission` whenever an allow option is offered: it selects the allow-once
  // option when the request offers one, and otherwise accepts the only allow option offered — a persistent
  // grant, noted with an info line. A request with no allow option gets reject-once (or is cancelled). It is an auto-approve CLI, so it carries the same warning tone as "Full auto".
  kimi: {
    badge: 'Auto-approve',
    tone: 'warning',
    detail:
      'Ptah approves Kimi Code tool requests, shell commands and file edits included. ' +
      'Kimi Code has no native approval-bypass flag, so every request goes through the ACP ' +
      'permission round trip, and Ptah answers it as allow.',
  },
  grok: {
    badge: 'Auto-approve',
    tone: 'warning',
    detail:
      'Ptah approves Grok tool requests, shell commands and file edits included. ' +
      'It answers allow-once when Grok offers it; if a request offers only a persistent grant, ' +
      'Ptah accepts that grant and shows an info line. A request with no allow option is declined.',
  },
  // NEW copy (TASK_2026_712 Batch 26d), pending user review. The system Claude lane runs on the Claude
  // Agent SDK and maps the chat permission level the same way Ptah CLI agents do (`claude-sdk-lane-options.ts`
  // resolveClaudeLanePermissionOptions: yolo → bypassPermissions, auto-edit → acceptEdits, plan → plan,
  // otherwise default with the per-tool approval callback).
  claude: {
    badge: 'Follows Autopilot',
    tone: 'info',
    detail:
      "Uses the chat's Autopilot setting. With Autopilot off, each tool call waits for your approval; " +
      'Auto-edit approves file edits only; Plan Mode is read-only; Full Auto approves every action.',
  },
};

/** The permission note for a CLI. */
export function cliPermissionNote(cli: CliType): CliPermissionNote {
  return FIXED_NOTES[cli];
}
