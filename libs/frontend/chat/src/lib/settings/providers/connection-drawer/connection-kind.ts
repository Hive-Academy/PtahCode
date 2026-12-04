import type { ProvidersConnection } from '@ptah-extension/core';
import { isProviderSessionProviderId } from '@ptah-extension/shared';
import type { NativeTab } from '@ptah-extension/ui';

/**
 * The CLI whose login a CLI-auth connection uses. A provider-session connection (Kimi Code,
 * GitHub Copilot, Antigravity) signs in through its own CLI, not the Claude CLI (#1587).
 */
export function cliLoginName(connection: Pick<ProvidersConnection, 'id' | 'name'>): string {
  return isProviderSessionProviderId(connection.id) ? `${connection.name} CLI` : 'Claude CLI';
}

/**
 * Models & Tiers note for a connection with no tier mapping. A provider-session CLI runs on the
 * model chosen in its own CLI; Ptah has no model control for it yet (#1587).
 */
export function nativeModelsNote(connection: Pick<ProvidersConnection, 'id' | 'name'>): string {
  if (isProviderSessionProviderId(connection.id)) {
    return `${connection.name} uses the model selected in the ${connection.name} CLI. Ptah cannot map model ` +
      `tiers for this connection yet.`;
  }
  return `${connection.name} uses Claude's own model defaults, so there are no tiers to map here. Choose the ` +
    `main agent's model on the Main agent card.`;
}

/**
 * What a connection is, for the connection drawer (design-spec §2.3). Derived only from
 * non-secret connection metadata, never from the provider id, so the drawer content is per
 * connection rather than Claude's content for every provider (the prototype's known defect).
 */
export type ConnectionKind = 'claude-cli' | 'api-key' | 'oauth' | 'local' | 'custom';

export type ConnectionDrawerTabId = 'overview' | 'accounts' | 'credentials' | 'models' | 'advanced';

export interface ConnectionDrawerTab extends NativeTab {
  readonly id: ConnectionDrawerTabId;
}

const OVERVIEW: ConnectionDrawerTab = { id: 'overview', label: 'Overview & Used By' };
/** Named Claude accounts (TASK_2026_719 P5); the drawer drops it on hosts without account support. */
const ACCOUNTS: ConnectionDrawerTab = { id: 'accounts', label: 'Accounts' };
const CREDENTIALS: ConnectionDrawerTab = { id: 'credentials', label: 'Credentials' };
const MODELS: ConnectionDrawerTab = { id: 'models', label: 'Models & Tiers' };
const ADVANCED: ConnectionDrawerTab = { id: 'advanced', label: 'Advanced' };

/** Only a custom endpoint has custom-only fields (models endpoint, help URL, pricing, delete). */
const TABS_BY_KIND: Readonly<Record<ConnectionKind, readonly ConnectionDrawerTab[]>> = {
  'claude-cli': [OVERVIEW, ACCOUNTS, CREDENTIALS, MODELS],
  'api-key': [OVERVIEW, CREDENTIALS, MODELS],
  oauth: [OVERVIEW, CREDENTIALS, MODELS],
  local: [OVERVIEW, CREDENTIALS, MODELS],
  custom: [OVERVIEW, CREDENTIALS, MODELS, ADVANCED],
};

/**
 * A user-defined entry is `custom` whatever its protocol, because it alone has the Advanced fields.
 * Otherwise the auth mode decides: a native CLI session, a provider sign-in, a local server, or a key.
 */
export function connectionKind(connection: Pick<ProvidersConnection, 'authMode' | 'custom'>): ConnectionKind {
  if (connection.custom || connection.authMode === 'custom') return 'custom';
  switch (connection.authMode) {
    case 'cli': return 'claude-cli';
    case 'oauth': return 'oauth';
    case 'local-native':
    case 'local-proxy': return 'local';
    case 'apiKey': return 'api-key';
    // An auth mode added later (or unexpected host data) must still yield a drawer: a key-based
    // connection is the safest reading (no custom-only fields, no session actions).
    default: return 'api-key';
  }
}

/** The drawer tabs that apply to `kind`, in display order. Inapplicable tabs are absent, not disabled. */
export function connectionDrawerTabs(kind: ConnectionKind): readonly ConnectionDrawerTab[] {
  return TABS_BY_KIND[kind];
}
