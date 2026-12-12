/**
 * How Ptah installs and signs in to each provider CLI (TASK_2026_2421).
 *
 * One data catalog for every surface that installs a CLI or tells the user
 * what to type: the backend install runner picks the native installer from
 * here (never from RPC params), and the renderer shows the next steps, the
 * account requirement, the manual commands and the troubleshooting tips.
 * Values come from each vendor's official install docs (see `docsUrl`).
 *
 * Data only: no I/O.
 */
import { CLAUDE_CLI_PROVIDER_ID } from './claude-connection-ids';
import type { SystemCliType } from '../types/agent-process.types';

/** The CLI providers Ptah can install and sign in to. Keys are registry ids. */
export const CLI_SETUP_PROVIDER_IDS = [
  CLAUDE_CLI_PROVIDER_ID,
  'openai-codex',
  'antigravity-cli',
  'copilot-cli',
  'kimi-cli',
] as const;

export type CliSetupProviderId = (typeof CLI_SETUP_PROVIDER_IDS)[number];

/** The operating systems the catalog has installers for (Node `process.platform`). */
export type CliSetupPlatform = 'win32' | 'darwin' | 'linux';

export type CliInstallerKind =
  | 'posix-curl-bash'
  | 'posix-curl-sh'
  | 'windows-irm-iex'
  | 'windows-winget';

/** A vendor install script fetched from a constant HTTPS URL. */
export interface CliScriptInstaller {
  readonly kind: 'posix-curl-bash' | 'posix-curl-sh' | 'windows-irm-iex';
  readonly scriptUrl: string;
  /** The equivalent command a user would type, for display only. */
  readonly displayCommand: string;
}

/** A winget package installed by its constant id (Windows only). */
export interface CliWingetInstaller {
  readonly kind: 'windows-winget';
  readonly wingetId: string;
  /** The equivalent command a user would type, for display only. */
  readonly displayCommand: string;
}

export type CliNativeInstaller = CliScriptInstaller | CliWingetInstaller;

/** A directory an installer puts the binary in, relative to a base folder. */
export interface CliInstallDir {
  readonly base: 'home' | 'localAppData';
  readonly segments: readonly string[];
}

/** One copyable command for installing by hand. */
export interface CliManualCommand {
  readonly id: string;
  /** The group the command is listed under, e.g. `unix`, `windows`, `npm`. */
  readonly tab: string;
  /** Who the command is for, shown above it. */
  readonly label: string;
  /** The exact command to paste into a terminal. */
  readonly command: string;
}

/** One troubleshooting tip; `platform` limits it to one operating system. */
export interface CliTroubleshootingTip {
  readonly text: string;
  readonly platform?: CliSetupPlatform;
}

export interface CliSetupEntry {
  readonly providerId: CliSetupProviderId;
  readonly displayName: string;
  /** The detection row (`agent:detectClis`) that tells whether it is installed. */
  readonly cliType: SystemCliType;
  /** The command that starts the CLI; its first run handles sign-in. */
  readonly startCommand: string;
  readonly installers: Partial<Record<CliSetupPlatform, CliNativeInstaller>>;
  readonly installDirs: readonly CliInstallDir[];
  readonly manualCommands: readonly CliManualCommand[];
  readonly docsUrl: string;
  readonly signIn: {
    /** `in-app`: Ptah drives sign-in itself; the terminal is the secondary option. */
    readonly primary: 'terminal' | 'in-app';
    /** What happens after Sign in, one plain step per item, in order. */
    readonly nextSteps: readonly string[];
  };
  readonly accountRequirement: string;
  readonly troubleshooting: readonly CliTroubleshootingTip[];
}

const LOCAL_BIN: CliInstallDir = { base: 'home', segments: ['.local', 'bin'] };

const LAST_STEP =
  "When you're done, close the terminal — Ptah updates the status here automatically.";

function commonTips(command: string): readonly CliTroubleshootingTip[] {
  return [
    {
      text: 'Installs are per-user: Ptah installs into your own user folder and never asks for administrator rights.',
    },
    {
      text: `If Ptah still cannot find ${command} after the install finished, restart Ptah.`,
    },
    {
      text: 'If nothing opened, allow Ptah to control Terminal in System Settings → Privacy & Security → Automation.',
      platform: 'darwin',
    },
  ];
}

const CLAUDE: CliSetupEntry = {
  providerId: CLAUDE_CLI_PROVIDER_ID,
  displayName: 'Claude Code',
  cliType: 'claude',
  startCommand: 'claude',
  installers: {
    darwin: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://claude.ai/install.sh',
      displayCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    },
    linux: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://claude.ai/install.sh',
      displayCommand: 'curl -fsSL https://claude.ai/install.sh | bash',
    },
    win32: {
      kind: 'windows-irm-iex',
      scriptUrl: 'https://claude.ai/install.ps1',
      displayCommand: 'irm https://claude.ai/install.ps1 | iex',
    },
  },
  installDirs: [LOCAL_BIN],
  manualCommands: [
    {
      id: 'unix',
      tab: 'unix',
      label: 'macOS, Linux, WSL (Terminal)',
      command: 'curl -fsSL https://claude.ai/install.sh | bash',
    },
    {
      id: 'powershell',
      tab: 'windows',
      label: 'Windows PowerShell (prompt starts with PS)',
      command: 'irm https://claude.ai/install.ps1 | iex',
    },
    {
      id: 'cmd',
      tab: 'windows',
      label: 'Windows CMD (prompt has no PS)',
      command:
        'curl -fsSL https://claude.ai/install.cmd -o install.cmd && install.cmd && del install.cmd',
    },
    {
      id: 'npm',
      tab: 'npm',
      label: 'Any system with Node.js 22 or later (do not use sudo)',
      command: 'npm install -g @anthropic-ai/claude-code',
    },
  ],
  docsUrl: 'https://code.claude.com/docs/en/setup',
  signIn: {
    primary: 'terminal',
    nextSteps: [
      'A terminal window opens and starts Claude Code.',
      'If it asks you to pick a colour theme, use the arrow keys and press Enter.',
      'Choose to sign in with your Claude account. Your browser opens.',
      'Sign in in the browser and allow access.',
      'Back in the terminal, if Claude Code asks whether you trust the folder, press Enter.',
      LAST_STEP,
    ],
  },
  accountRequirement:
    'Needs a paid Claude plan (Pro, Max, Team or Enterprise) or a Claude Console account. The free Claude.ai plan does not include Claude Code.',
  troubleshooting: commonTips('claude'),
};

const CODEX: CliSetupEntry = {
  providerId: 'openai-codex',
  displayName: 'Codex',
  cliType: 'codex',
  startCommand: 'codex',
  installers: {
    darwin: {
      kind: 'posix-curl-sh',
      scriptUrl: 'https://chatgpt.com/codex/install.sh',
      displayCommand: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    },
    linux: {
      kind: 'posix-curl-sh',
      scriptUrl: 'https://chatgpt.com/codex/install.sh',
      displayCommand: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    },
    win32: {
      kind: 'windows-irm-iex',
      scriptUrl: 'https://chatgpt.com/codex/install.ps1',
      displayCommand: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    },
  },
  installDirs: [LOCAL_BIN],
  manualCommands: [
    {
      id: 'unix',
      tab: 'unix',
      label: 'macOS and Linux (Terminal)',
      command: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh',
    },
    {
      id: 'powershell',
      tab: 'windows',
      label: 'Windows PowerShell',
      command:
        'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"',
    },
    { id: 'npm', tab: 'npm', label: 'npm', command: 'npm install -g @openai/codex' },
    { id: 'brew', tab: 'brew', label: 'Homebrew', command: 'brew install --cask codex' },
  ],
  docsUrl: 'https://learn.chatgpt.com/docs/codex/cli',
  signIn: {
    primary: 'in-app',
    nextSteps: [
      'A terminal window opens and starts Codex.',
      'Choose "Sign in with ChatGPT". Your browser opens.',
      'Sign in in the browser and allow access.',
      LAST_STEP,
    ],
  },
  accountRequirement:
    'Needs a ChatGPT Plus, Pro, Business, Edu or Enterprise plan, or an OpenAI API key.',
  troubleshooting: commonTips('codex'),
};

const ANTIGRAVITY: CliSetupEntry = {
  providerId: 'antigravity-cli',
  displayName: 'Antigravity',
  cliType: 'antigravity',
  startCommand: 'agy',
  installers: {
    darwin: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://antigravity.google/cli/install.sh',
      displayCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
    linux: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://antigravity.google/cli/install.sh',
      displayCommand: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
    win32: {
      kind: 'windows-irm-iex',
      scriptUrl: 'https://antigravity.google/cli/install.ps1',
      displayCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
    },
  },
  installDirs: [LOCAL_BIN, { base: 'localAppData', segments: ['agy', 'bin'] }],
  manualCommands: [
    {
      id: 'unix',
      tab: 'unix',
      label: 'macOS and Linux',
      command: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    },
    {
      id: 'powershell',
      tab: 'windows',
      label: 'Windows PowerShell',
      command: 'irm https://antigravity.google/cli/install.ps1 | iex',
    },
    {
      id: 'cmd',
      tab: 'windows',
      label: 'Windows CMD',
      command:
        'curl -fsSL https://antigravity.google/cli/install.cmd -o install.cmd && install.cmd && del install.cmd',
    },
  ],
  docsUrl: 'https://antigravity.google/docs/install/',
  signIn: {
    primary: 'terminal',
    nextSteps: [
      'A terminal window opens and starts Antigravity.',
      'It may ask you to pick a theme and whether you trust the folder. Use the arrow keys and press Enter.',
      'Choose to sign in with Google. Your browser opens.',
      'Sign in with your Google account and allow access.',
      LAST_STEP,
    ],
  },
  accountRequirement:
    'Needs a Google account. Personal accounts work; Google Workspace accounts need Gemini Enterprise.',
  troubleshooting: commonTips('agy'),
};

const COPILOT: CliSetupEntry = {
  providerId: 'copilot-cli',
  displayName: 'GitHub Copilot',
  cliType: 'copilot',
  startCommand: 'copilot',
  installers: {
    darwin: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://gh.io/copilot-install',
      displayCommand: 'curl -fsSL https://gh.io/copilot-install | bash',
    },
    linux: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://gh.io/copilot-install',
      displayCommand: 'curl -fsSL https://gh.io/copilot-install | bash',
    },
    win32: {
      kind: 'windows-winget',
      wingetId: 'GitHub.Copilot',
      displayCommand: 'winget install GitHub.Copilot',
    },
  },
  // winget links a portable package's command into `WinGet\Links` (user
  // scope) and adds that folder to PATH for new shells only.
  installDirs: [LOCAL_BIN, { base: 'localAppData', segments: ['Microsoft', 'WinGet', 'Links'] }],
  manualCommands: [
    {
      id: 'unix',
      tab: 'unix',
      label: 'macOS and Linux (Terminal)',
      command: 'curl -fsSL https://gh.io/copilot-install | bash',
    },
    {
      id: 'winget',
      tab: 'windows',
      label: 'Windows (winget)',
      command: 'winget install GitHub.Copilot',
    },
    {
      id: 'brew',
      tab: 'brew',
      label: 'Homebrew',
      command: 'brew install --cask copilot-cli',
    },
    {
      id: 'npm',
      tab: 'npm',
      label: 'Any system with Node.js 22 or later',
      command: 'npm install -g @github/copilot',
    },
  ],
  docsUrl: 'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
  signIn: {
    primary: 'terminal',
    nextSteps: [
      'A terminal window opens and starts GitHub Copilot.',
      'If it asks whether you trust the folder, press Enter.',
      'Type /login and press Enter.',
      'Follow the GitHub sign-in in your browser. If it shows a code, enter that code on the GitHub page.',
      LAST_STEP,
    ],
  },
  accountRequirement:
    'Needs a GitHub account with an active Copilot subscription. Your organisation may need to allow Copilot CLI.',
  troubleshooting: [
    ...commonTips('copilot'),
    {
      text: 'If winget reports that the install needs administrator rights, run the winget command yourself in a terminal opened as administrator.',
      platform: 'win32',
    },
    {
      text: 'If winget is missing, install "App Installer" from the Microsoft Store or use the npm command.',
      platform: 'win32',
    },
  ],
};

const KIMI: CliSetupEntry = {
  providerId: 'kimi-cli',
  displayName: 'Kimi Code',
  cliType: 'kimi',
  startCommand: 'kimi',
  installers: {
    darwin: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://code.kimi.ai/kimi-code/install.sh',
      displayCommand: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash',
    },
    linux: {
      kind: 'posix-curl-bash',
      scriptUrl: 'https://code.kimi.ai/kimi-code/install.sh',
      displayCommand: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash',
    },
    win32: {
      kind: 'windows-irm-iex',
      scriptUrl: 'https://code.kimi.ai/kimi-code/install.ps1',
      displayCommand: 'irm https://code.kimi.ai/kimi-code/install.ps1 | iex',
    },
  },
  // The Kimi installer's default binary folder (`KimiCliAdapter` fallback).
  installDirs: [LOCAL_BIN, { base: 'home', segments: ['.kimi-code', 'bin'] }],
  manualCommands: [
    {
      id: 'unix',
      tab: 'unix',
      label: 'macOS and Linux (Terminal)',
      command: 'curl -fsSL https://code.kimi.ai/kimi-code/install.sh | bash',
    },
    {
      id: 'powershell',
      tab: 'windows',
      label: 'Windows PowerShell',
      command: 'irm https://code.kimi.ai/kimi-code/install.ps1 | iex',
    },
    {
      id: 'npm',
      tab: 'npm',
      label: 'Any system with Node.js 22.19 or later',
      command: 'npm install -g @moonshot-ai/kimi-code',
    },
  ],
  docsUrl: 'https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started',
  signIn: {
    primary: 'terminal',
    nextSteps: [
      'A terminal window opens and starts Kimi Code.',
      'Type /login and press Enter.',
      'Choose Kimi Code and follow the sign-in in your browser.',
      LAST_STEP,
    ],
  },
  accountRequirement: 'Needs a Kimi account, or a Kimi Platform API key.',
  troubleshooting: [
    ...commonTips('kimi'),
    {
      text: 'Kimi Code needs Git for Windows before its first start. Install it from https://git-scm.com/download/win, then sign in again.',
      platform: 'win32',
    },
  ],
};

/** Every CLI provider's setup data, keyed by provider id. */
export const CLI_SETUP_CATALOG: Readonly<Record<CliSetupProviderId, CliSetupEntry>> = {
  [CLAUDE_CLI_PROVIDER_ID]: CLAUDE,
  'openai-codex': CODEX,
  'antigravity-cli': ANTIGRAVITY,
  'copilot-cli': COPILOT,
  'kimi-cli': KIMI,
};

export function isCliSetupProviderId(value: unknown): value is CliSetupProviderId {
  return (
    typeof value === 'string' &&
    (CLI_SETUP_PROVIDER_IDS as readonly string[]).includes(value)
  );
}

export function isCliSetupPlatform(value: unknown): value is CliSetupPlatform {
  return value === 'win32' || value === 'darwin' || value === 'linux';
}

export function cliSetupEntry(id: CliSetupProviderId): CliSetupEntry {
  return CLI_SETUP_CATALOG[id];
}

/** The native installer Ptah can run for `id` on `platform`, or null. */
export function nativeInstallerFor(
  id: CliSetupProviderId,
  platform: CliSetupPlatform,
): CliNativeInstaller | null {
  return CLI_SETUP_CATALOG[id].installers[platform] ?? null;
}

/** The troubleshooting tips that apply on `platform` (all tips when null). */
export function troubleshootingFor(
  id: CliSetupProviderId,
  platform: CliSetupPlatform | null,
): readonly string[] {
  return CLI_SETUP_CATALOG[id].troubleshooting
    .filter((tip) => !tip.platform || platform === null || tip.platform === platform)
    .map((tip) => tip.text);
}
