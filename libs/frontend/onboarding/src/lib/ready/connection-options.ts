import { InjectionToken, computed, type Signal } from '@angular/core';
import {
  CLI_SETUP_PROVIDER_IDS,
  cliSetupEntry,
  type CliSetupProviderId,
} from '@ptah-extension/shared';
import type { ProviderKind } from './provider-readiness.derive';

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
  /** `data-testid` of the detail card. */
  readonly panelTestId: string;
}

/** Whether a card is the saved main connection, another option, or neither is known. */
export type ConnectionRole = 'main' | 'information' | 'neutral';

const PRESENTATION: Record<
  CliSetupProviderId,
  Pick<ConnectionOption, 'description' | 'panelTestId'>
> = {
  'claude-cli': {
    description: "Anthropic's coding agent",
    panelTestId: 'ready-claude-panel',
  },
  'openai-codex': {
    description: "OpenAI's coding agent",
    panelTestId: 'ready-codex-panel',
  },
  'antigravity-cli': {
    description: "Google's coding agent",
    panelTestId: 'ready-antigravity-panel',
  },
  'copilot-cli': {
    description: "GitHub's coding agent",
    panelTestId: 'ready-copilot-panel',
  },
  'kimi-cli': {
    description: "Moonshot AI's coding agent",
    panelTestId: 'ready-kimi-panel',
  },
};

function buildOption(id: CliSetupProviderId): ConnectionOption {
  const entry = cliSetupEntry(id);
  const look = PRESENTATION[id];
  return {
    id,
    name: entry.displayName,
    description: look.description,
    commandName: entry.startCommand,
    panelTestId: look.panelTestId,
  };
}

/** The main-connection choices, in catalog order. */
export const CONNECTION_OPTIONS: readonly ConnectionOption[] =
  CLI_SETUP_PROVIDER_IDS.map(buildOption);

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
