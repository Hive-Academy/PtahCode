import { connectionDisplayName } from '@ptah-extension/shared';
import { credentialLabels, ProvidersConnectionSetupService } from '@ptah-extension/core';
import type {
  ProvidersEffectiveRoute,
  ProvidersConnection,
  ProvidersSettingsStateService,
  ProviderAccountChoice,
} from '@ptah-extension/core';
import type { AccountSelectorValue } from './accounts/account-presentation';
import type { EffortLevel, ProviderModelInfo } from '@ptah-extension/shared';
import { codexSignInLabels } from './codex-sign-in-mode';

export const ACTIVATABLE: ReadonlySet<string> = new Set([
  'connected',
  'reachable',
  'unknown',
  'skipped',
]);
export const EFFORT_LEVELS: readonly EffortLevel[] = [
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];
export const MODALITY: Readonly<Record<string, string>> = {
  apiKey: 'API key',
  cli: 'CLI login',
  oauth: 'OAuth',
  'local-native': 'Local server',
  'local-proxy': 'Local server',
  custom: 'Custom endpoint',
};

/** Keep a saved model selectable even when the provider's current catalogue omits it. */
export function mainAgentModelOptions(
  models: readonly ProviderModelInfo[],
  selected: string,
) {
  const options = models.map((model) => ({
    id: model.id,
    label: `${model.name || model.id} [Tool: ${model.supportsToolUse ? 'Yes' : 'No'}]`,
  }));
  return selected && !options.some((model) => model.id === selected)
    ? [
        { id: selected, label: `${selected} \u00b7 not in current catalog` },
        ...options,
      ]
    : options;
}

export interface ModelCatalogue {
  readonly status: 'loading' | 'ready' | 'error';
  readonly models: readonly ProviderModelInfo[];
  /** The saved-list disclosure when the host served a saved (`persisted`) list; `null` for a live one. */
  readonly notice: string | null;
}
export type MainAgentPatch = Parameters<
  ProvidersSettingsStateService['saveSettings']
>[0];
export interface AccountIntent {
  readonly value: AccountSelectorValue;
  readonly choice: ProviderAccountChoice;
  readonly selectionRevision: number;
  readonly profileRevision: number | null;
}

/** A blocked native driver can outlive its connection row. Keep it visible for recovery. */
export function mainAgentDriverId(route: ProvidersEffectiveRoute | null): string {
  const id = route?.driverProviderId;
  return id && (route.route !== 'unresolved' || credentialLabels(id)) ? id : '';
}

export function mainAgentProviderOptions(
  connections: readonly ProvidersConnection[],
  providers: readonly { readonly id: string; readonly status: string }[],
  driverId: string,
) {
  const statuses = new Map(
    providers.map((provider) => [provider.id, provider.status]),
  );
  const options = connections.flatMap((entry) => {
    const status = statuses.get(entry.id);
    const eligible = entry.id === 'gemini-api'
      ? ProvidersConnectionSetupService.canActivateGeminiApi(entry, status)
      : entry.configured && !entry.tokenStale && ACTIVATABLE.has(status ?? '');
    if (!eligible && entry.id !== driverId) return [];

    const labels = credentialLabels(entry.id);
    const modality = codexSignInLabels(entry.id, entry.signInMode)?.label ??
      MODALITY[entry.authMode] ?? entry.authMode;
    const name = connectionDisplayName(entry.id);
    const label = name ?? `${entry.name} · ${modality}`;
    const caveat = status === 'not-installed' && (labels || entry.authMode === 'cli')
      ? ' · Not installed'
      : labels && !eligible ? ' · Needs attention' : '';
    return [{
      id: entry.id,
      label: label + caveat,
      name: name ?? entry.name,
      eligible,
      deferred: entry.id === 'gemini-api' && status === 'authentication-deferred',
      uncheckable: status === 'unknown' || status === 'skipped',
    }];
  });
  const current = credentialLabels(driverId);
  if (current && !options.some(({ id }) => id === driverId)) {
    options.unshift({
      id: driverId,
      name: current.name,
      label: `${current.pickerOption} · Needs attention`,
      eligible: false,
      deferred: false,
      uncheckable: false,
    });
  }
  return options;
}
