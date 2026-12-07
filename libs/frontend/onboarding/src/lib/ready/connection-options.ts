import { InjectionToken, computed, type Signal } from '@angular/core';
import {
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  type CliManualCommand,
  type CliSetupProviderId,
} from '@ptah-extension/shared';
import {
  Bot,
  Code,
  Github,
  Orbit,
  Terminal,
  type LucideIconData,
} from 'lucide-angular';
import type { ProviderKind } from './provider-readiness.derive';

/** One copyable install command inside an install guide. */
export interface ConnectionInstallCommand {
  readonly id: string;
  /** The tab the command is listed under. */
  readonly tab: string;
  /** Who the command is for, shown above it. */
  readonly label: string;
  readonly command: string;
  /** The Copy button's accessible name. */
  readonly copyLabel: string;
}

/** What the "How to install" dialog shows for one provider. */
export interface ConnectionInstallGuide {
  readonly title: string;
  readonly intro: string;
  /** Accessible name of the tab list. */
  readonly tablistLabel: string;
  readonly tabs: readonly { readonly id: string; readonly label: string }[];
  readonly commands: readonly ConnectionInstallCommand[];
  readonly docsUrl: string;
  readonly docsLabel: string;
}

/**
 * One main-connection choice on the Get ready step. The radio cards and the
 * detail cards are both built from {@link CONNECTION_OPTIONS}, which follows
 * the shared CLI setup catalog (`CLI_SETUP_PROVIDER_IDS`), so adding a
 * provider there and a presentation row here adds its card.
 */
export interface ConnectionOption {
  readonly id: ProviderKind;
  readonly name: string;
  /** One line under the name, the same on the radio card and the detail card. */
  readonly description: string;
  /** The terminal command Ptah looks for. */
  readonly commandName: string;
  readonly icon: LucideIconData;
  /** `data-testid` of the detail card. */
  readonly panelTestId: string;
  readonly install: ConnectionInstallGuide;
}

/** Whether a card is the saved main connection, another option, or neither is known. */
export type ConnectionRole = 'main' | 'information' | 'neutral';

/** What the catalog does not hold: the card's look and the dialog's wording. */
interface OptionPresentation {
  readonly description: string;
  readonly icon: LucideIconData;
  readonly panelTestId: string;
  readonly intro: string;
  readonly tablistLabel: string;
  readonly docsLabel: string;
  /** Adds a "Sign in" tab that shows the start command. */
  readonly signInTab?: true;
}

const PRESENTATION: Record<CliSetupProviderId, OptionPresentation> = {
  'claude-cli': {
    description: "Anthropic's coding agent",
    icon: Terminal,
    panelTestId: 'ready-claude-panel',
    intro:
      'Open a terminal, paste the command for your system, press Enter. The installer prints nothing while it downloads. When the prompt returns, press Re-check.',
    tablistLabel: 'Operating system',
    docsLabel: 'Open the official install guide',
  },
  'openai-codex': {
    description: "OpenAI's coding agent",
    icon: Code,
    panelTestId: 'ready-codex-panel',
    intro:
      'Open a terminal, paste the command for your system or the tool you use, press Enter. When the prompt returns, press Re-check.',
    tablistLabel: 'Install method for Codex',
    docsLabel: 'Open the official Codex install guide',
  },
  'antigravity-cli': {
    description: "Google's coding agent",
    icon: Orbit,
    panelTestId: 'ready-antigravity-panel',
    intro:
      'Open a terminal, paste the command for your system, press Enter. Then run agy once to sign in with your Google account. When the prompt returns, press Re-check.',
    tablistLabel: 'Install steps for Antigravity',
    docsLabel: 'Open the official Antigravity install guide',
    signInTab: true,
  },
  'copilot-cli': {
    description: "GitHub's coding agent",
    icon: Github,
    panelTestId: 'ready-copilot-panel',
    intro:
      'Open a terminal, paste the command for your system or the tool you use, press Enter. Then run copilot once and type /login to sign in. When the prompt returns, press Re-check.',
    tablistLabel: 'Install method for GitHub Copilot',
    docsLabel: 'Open the official GitHub Copilot install guide',
    signInTab: true,
  },
  'kimi-cli': {
    description: "Moonshot AI's coding agent",
    icon: Bot,
    panelTestId: 'ready-kimi-panel',
    intro:
      'Open a terminal, paste the command for your system, press Enter. Then run kimi once and type /login to sign in. When the prompt returns, press Re-check.',
    tablistLabel: 'Install method for Kimi Code',
    docsLabel: 'Open the official Kimi Code install guide',
    signInTab: true,
  },
};

const TAB_LABELS: Record<string, string> = {
  unix: 'macOS / Linux',
  windows: 'Windows',
  npm: 'npm',
  brew: 'Homebrew',
  'sign-in': 'Sign in',
};

const COPY_LABELS: Record<string, string> = {
  unix: 'Copy macOS and Linux install command',
  powershell: 'Copy Windows PowerShell install command',
  cmd: 'Copy Windows CMD install command',
  winget: 'Copy Windows winget install command',
  npm: 'Copy npm install command',
  brew: 'Copy Homebrew install command',
};

function installCommand(row: CliManualCommand): ConnectionInstallCommand {
  return {
    ...row,
    copyLabel: COPY_LABELS[row.id] ?? `Copy ${row.label} install command`,
  };
}

/**
 * The copyable rows of one provider's install dialog: the catalog's manual
 * commands, then (for CLIs that sign in on first start) the start command.
 */
export function installCommandsFor(
  id: CliSetupProviderId,
): readonly ConnectionInstallCommand[] {
  const entry = cliSetupEntry(id);
  const rows = entry.manualCommands.map(installCommand);
  if (!PRESENTATION[id].signInTab) return rows;
  return [
    ...rows,
    {
      id: 'sign-in',
      tab: 'sign-in',
      label: 'Run once in a terminal and follow the prompts',
      command: entry.startCommand,
      copyLabel: `Copy ${entry.displayName} sign-in command`,
    },
  ];
}

/** One tab per command group, in the order the catalog lists them. */
function tabsFor(
  commands: readonly ConnectionInstallCommand[],
): ConnectionInstallGuide['tabs'] {
  const ids = [...new Set(commands.map((row) => row.tab))];
  return ids.map((id) => ({ id, label: TAB_LABELS[id] ?? id }));
}

function buildOption(id: CliSetupProviderId): ConnectionOption {
  const entry = cliSetupEntry(id);
  const look = PRESENTATION[id];
  const commands = installCommandsFor(id);
  return {
    id,
    name: entry.displayName,
    description: look.description,
    commandName: entry.startCommand,
    icon: look.icon,
    panelTestId: look.panelTestId,
    install: {
      title: `Install ${entry.displayName}`,
      intro: look.intro,
      tablistLabel: look.tablistLabel,
      tabs: tabsFor(commands),
      commands,
      docsUrl: entry.docsUrl,
      docsLabel: look.docsLabel,
    },
  };
}

/** The main-connection choices, in catalog order. */
export const CONNECTION_OPTIONS: readonly ConnectionOption[] =
  CLI_SETUP_PROVIDER_IDS.map(buildOption);

/** Antigravity's install dialog rows, from the shared catalog. */
export const ANTIGRAVITY_INSTALL_COMMANDS: readonly ConnectionInstallCommand[] =
  installCommandsFor('antigravity-cli');

export const ANTIGRAVITY_SETUP_DOCS_URL = cliSetupEntry('antigravity-cli').docsUrl;

/** The descriptor for a provider; every {@link ProviderKind} has one. */
export function connectionOption(id: ProviderKind): ConnectionOption {
  const option = CONNECTION_OPTIONS.find((entry) => entry.id === id);
  if (!option) throw new Error(`No connection option for ${id}`);
  return option;
}

/** True when `kind` names one of the options. */
export function isConnectionOptionId(kind: string): kind is ProviderKind {
  return CONNECTION_OPTIONS.some((entry) => entry.id === kind);
}

/** The card role of `id` given the provider of the saved main connection. */
export function connectionRole(
  mainProvider: ProviderKind | null,
  id: ProviderKind,
): ConnectionRole {
  return mainProvider === id
    ? 'main'
    : mainProvider === null
      ? 'neutral'
      : 'information';
}

/**
 * The option list the Get ready step renders. Components inject it rather
 * than importing the constant, so a spec can render a different list. The
 * step runs only in Electron (`onboardingReadyHostGuard`), where every CLI
 * provider in the catalog gets a card, installed or not, so the user can
 * install it from here.
 */
export const CONNECTION_OPTION_LIST = new InjectionToken<
  Signal<readonly ConnectionOption[]>
>('CONNECTION_OPTION_LIST', {
  providedIn: 'root',
  factory: () => computed(() => CONNECTION_OPTIONS),
});

/** The most connection cards shown side by side. */
export const MAX_CONNECTION_COLUMNS = 3;

/** The `--connection-cols` value for a list of `count` options. */
export function connectionColumns(count: number): number {
  return Math.max(1, Math.min(count, MAX_CONNECTION_COLUMNS));
}
