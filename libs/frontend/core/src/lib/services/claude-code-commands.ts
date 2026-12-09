/**
 * The Claude Code install and sign-in commands (TASK_2026_ONBOARDING).
 *
 * One source for every surface that tells the user what to type in a
 * terminal (settings credentials tab, the provider setup message and
 * onboarding), so the copies cannot drift. Values are the official commands
 * from the Claude Code setup docs (`CLAUDE_CODE_SETUP_DOCS_URL`), read
 * from the shared `CLI_SETUP_CATALOG` (TASK_2026_2421).
 *
 * Data only: no Angular, no I/O.
 */
import { cliSetupEntry, type CliManualCommand } from '@ptah-extension/shared';

const CLAUDE = cliSetupEntry('claude-cli');

/** Signs in: running `claude` and following the browser prompts. */
export const CLAUDE_CODE_SIGN_IN_COMMAND = CLAUDE.startCommand;

/** The official install guide, opened in the system browser. */
export const CLAUDE_CODE_SETUP_DOCS_URL = CLAUDE.docsUrl;

/** The operating-system tab an install command is listed under. */
export type ClaudeCodeInstallTab = 'unix' | 'windows' | 'npm';

/** One install command row: what to type, and who it is for. */
export interface ClaudeCodeInstallCommand {
  readonly id: 'unix' | 'powershell' | 'cmd' | 'npm';
  readonly tab: ClaudeCodeInstallTab;
  /** Who the command is for, shown above it. */
  readonly label: string;
  /** The exact command to paste into a terminal. */
  readonly command: string;
}

const CLAUDE_ROW_IDS: readonly string[] = ['unix', 'powershell', 'cmd', 'npm'];
const CLAUDE_TABS: readonly string[] = ['unix', 'windows', 'npm'];

function isClaudeCodeInstallCommand(
  row: CliManualCommand,
): row is ClaudeCodeInstallCommand {
  return CLAUDE_ROW_IDS.includes(row.id) && CLAUDE_TABS.includes(row.tab);
}

/** The install commands, in display order. */
export const CLAUDE_CODE_INSTALL_COMMANDS: readonly ClaudeCodeInstallCommand[] =
  CLAUDE.manualCommands.filter(isClaudeCodeInstallCommand);

/** The npm install, for any system with Node.js 22 or later. */
export const CLAUDE_CODE_NPM_INSTALL_COMMAND =
  CLAUDE_CODE_INSTALL_COMMANDS.find((row) => row.id === 'npm')?.command ??
  'npm install -g @anthropic-ai/claude-code';
