import { cliSetupEntry, type CliManualCommand } from '@ptah-extension/shared';

/** Commands and documentation shown in the Codex setup surfaces, read from `CLI_SETUP_CATALOG`. */
const CODEX = cliSetupEntry('openai-codex');

export const CODEX_SIGN_IN_COMMAND = 'codex login';
export const CODEX_SETUP_DOCS_URL = CODEX.docsUrl;
export type CodexInstallTab = 'unix' | 'windows' | 'npm' | 'brew';
export interface CodexInstallCommand {
  readonly id: 'unix' | 'powershell' | 'npm' | 'brew';
  readonly tab: CodexInstallTab;
  readonly label: string;
  readonly command: string;
}

const CODEX_ROW_IDS: readonly string[] = ['unix', 'powershell', 'npm', 'brew'];
const CODEX_TABS: readonly string[] = ['unix', 'windows', 'npm', 'brew'];

function isCodexInstallCommand(row: CliManualCommand): row is CodexInstallCommand {
  return CODEX_ROW_IDS.includes(row.id) && CODEX_TABS.includes(row.tab);
}

/** Native installer rows first, then npm and Homebrew. */
export const CODEX_INSTALL_COMMANDS: readonly CodexInstallCommand[] =
  CODEX.manualCommands.filter(isCodexInstallCommand);

/** A copyable terminal command for the selected binary; null means offer no command sentence. */
export function codexTerminalLoginCommand(
  binary: { readonly path: string; readonly source: 'installed' | 'bundled' },
  platform: string,
): string | null {
  if (platform === 'win32' || !binary.path || binary.path.includes('"')) return null;
  if (binary.source === 'installed') return CODEX_SIGN_IN_COMMAND;
  return `'${binary.path.replace(/'/g, "'\\''")}' login`;
}
