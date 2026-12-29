import type {
  CliDetectionResult,
  CodexHomeSnapshot,
  PtahCliSummary,
} from '@ptah-extension/shared';
import type { ProviderConsumerId } from './provider-consumer-rows';

/** One consumer of a connection, for the drawer's "Used by" list and the card's count. */
export interface UsedBy {
  /** Stable key: `main-agent`, a background role id, `ptah-cli:{agent id}`, or a system CLI id. */
  readonly id:
    'main-agent' | ProviderConsumerId | `ptah-cli:${string}` | 'codex-cli';
  readonly label: string;
  readonly kind: 'main-agent' | 'background-role' | 'ptah-cli' | 'system-cli';
  /** Assigned by inheritance (no provider of its own): it uses whatever the main agent uses. */
  readonly followsMain: boolean;
}

/**
 * The reads a usage map is built from. A section that has not loaded (`null`; `undefined` for the
 * main provider) contributes nothing and makes the result incomplete. Inside loaded data, an empty
 * provider means the role follows the main agent.
 */
export interface ConnectionUsageSources {
  /**
   * `route.driverProviderId` of a resolved route. `undefined` = the route has not loaded;
   * `null` = loaded, and no main agent is configured (following roles are then used by nothing).
   */
  readonly mainProviderId: string | null | undefined;
  /** `memory.curatorProvider` (`''` or absent in loaded data = follows main). */
  readonly curatorProvider: string | null;
  /** `skills.enhancement.provider` (`''` = follows main). */
  readonly enhancementProvider: string | null;
  /** Remote clients skip the Enhancement preference read; omit it instead of waiting on it or assuming inheritance. */
  readonly enhancementUnavailable?: boolean;
  /** Ptah CLI agents; each uses its own provider connection. */
  readonly cliAgents:
    readonly Pick<PtahCliSummary, 'id' | 'name' | 'providerId'>[] | null;
  /**
   * Account kind determines attribution even when the connection needs repair.
   * `undefined` = the connections read that carries it has not loaded yet; `null` = loaded, and no
   * connection carries a Codex home at all (nobody has ever linked one) — a confirmed empty answer,
   * not a pending one, so it does not keep usage incomplete. A defined snapshot can itself be a
   * settled "no owner" answer (`homeAccount: 'homeMissing'`, the home does not exist; `'signedOut'`,
   * an existing home with nobody authenticated; or any other definitively-read state) rather than a
   * pending or failed read; see `codexHomeSettled`.
   */
  readonly codexHome?: CodexHomeSnapshot | null;
  readonly codexApiSaved?: boolean;
  /** The system CLIs' detection and on/off policy (`agent:getConfig`); `null` while it loads or after it failed. */
  readonly systemClis: {
    readonly detectedClis: readonly Pick<
      CliDetectionResult,
      'cli' | 'installed' | 'disabled'
    >[];
    readonly disabledClis: readonly string[];
  } | null;
}

function codexOwner(home?: CodexHomeSnapshot | null) {
  if (
    !home?.installed ||
    home.busy ||
    home.reason === 'stale' ||
    home.reason === 'unknown'
  )
    return null;
  return home.homeAccount === 'chatgpt' ? 'openai-codex' : null;
}

/**
 * A Codex home read that settled — not busy, not stale, not unknown — mirroring the exact
 * guard `codexOwner` uses before it decides there is no owner. A settled read is a final
 * answer even when it resolves to no owner (`'homeMissing'` (S1), `'signedOut'`, or any other
 * definitively-read state), so it must not keep usage incomplete.
 */
function codexHomeSettled(home?: CodexHomeSnapshot | null): boolean {
  return (
    !!home?.installed &&
    !home.busy &&
    home.homeAccount !== 'unknown' &&
    home.reason !== 'stale' &&
    home.reason !== 'unknown'
  );
}

/** The Codex CLI is installed and not switched off. */
function codexCliEnabled(
  systemClis: NonNullable<ConnectionUsageSources['systemClis']>,
  cli: 'codex' | 'codex-api',
): boolean {
  return (
    !(
      Array.isArray(systemClis.disabledClis) &&
      systemClis.disabledClis.includes(cli)
    ) &&
    Array.isArray(systemClis.detectedClis) &&
    systemClis.detectedClis.some(
      (entry) =>
        entry.cli === cli && entry.installed && entry.disabled !== true,
    )
  );
}

export interface ConnectionUsage {
  /** `{providerId → readonly UsedBy[]}`; a connection absent from it is used by nothing the sources describe. */
  readonly byProvider: Readonly<Record<string, readonly UsedBy[]>>;
  /**
   * Every source was loaded. Only then may an absent connection be shown as "Not used yet";
   * otherwise the caller shows a loading state.
   */
  readonly complete: boolean;
  /** The API lane does not need a settled subscription login. */
  readonly codexApiComplete: boolean;
  /** At least one usage source (e.g. Enhancement remotely) is unavailable and not shown. */
  readonly partial: boolean;
}

/**
 * Builds the usage map in a fixed order per connection: main agent, memory curator,
 * Enhancement, Ptah CLI agents in list order, then the Codex CLI.
 *
 * Only the enabled system Codex CLI follows the home. Literal assignments survive a switch.
 */
export function connectionUsage(
  sources: ConnectionUsageSources,
): ConnectionUsage {
  const usage = new Map<string, UsedBy[]>();
  const add = (providerId: string, entry: UsedBy): void => {
    const list = usage.get(providerId);
    if (list) list.push(entry);
    else usage.set(providerId, [entry]);
  };
  /** A role with its own provider uses it; an empty one follows the main agent, if there is one. */
  const addRole = (
    provider: string | null,
    id: ProviderConsumerId,
    label: string,
  ): void => {
    if (provider === null) return;
    const own = provider.trim();
    const target = own || sources.mainProviderId;
    if (target)
      add(target, { id, label, kind: 'background-role', followsMain: !own });
  };

  if (sources.mainProviderId) {
    add(sources.mainProviderId, {
      id: 'main-agent',
      label: 'Main agent',
      kind: 'main-agent',
      followsMain: false,
    });
  }
  addRole(sources.curatorProvider, 'memory-curator', 'Memory curator');
  if (!sources.enhancementUnavailable) {
    addRole(sources.enhancementProvider, 'enhancement', 'Enhancement');
  }
  for (const agent of Array.isArray(sources.cliAgents)
    ? sources.cliAgents
    : []) {
    const provider = agent.providerId.trim();
    if (provider) {
      add(provider, {
        id: `ptah-cli:${agent.id}`,
        label: `${agent.name} (Ptah CLI agent)`,
        kind: 'ptah-cli',
        followsMain: false,
      });
    }
  }
  const enabled =
    sources.systemClis && codexCliEnabled(sources.systemClis, 'codex');
  const owner = codexOwner(sources.codexHome);
  if (enabled && owner) {
    add(owner, {
      id: 'codex-cli',
      label: 'Codex CLI',
      kind: 'system-cli',
      followsMain: false,
    });
  }
  if (
    sources.codexApiSaved &&
    sources.systemClis &&
    codexCliEnabled(sources.systemClis, 'codex-api')
  ) {
    add('codex-api', {
      // IDs are scoped to one connection. Both lanes run the Codex CLI.
      id: 'codex-cli',
      label: 'Codex (API) CLI',
      kind: 'system-cli',
      followsMain: false,
    });
  }
  const partial = sources.enhancementUnavailable === true;
  const assignmentsReady =
    sources.mainProviderId !== undefined &&
    sources.curatorProvider !== null &&
    (partial || sources.enhancementProvider !== null) &&
    Array.isArray(sources.cliAgents) &&
    sources.systemClis !== null;
  return {
    byProvider: Object.fromEntries(usage),
    codexApiComplete: assignmentsReady && sources.codexApiSaved !== undefined,
    complete:
      assignmentsReady &&
      (!enabled ||
        owner !== null ||
        sources.codexHome === null ||
        codexHomeSettled(sources.codexHome)),
    partial,
  };
}

/**
 * The consumers the D-14 hint reads for one connection: its Used By entries plus the effective Setup pin,
 * which is not a "Used by" consumer of the card or the drawer. `null` while either source is incomplete.
 *
 * @param setupProvider the stored Setup pin (`''` = none); `null` while it loads or after it failed.
 */
export function siblingHintConsumers(
  usage: ConnectionUsage,
  connectionId: string,
  setupProvider: string | null,
): readonly Pick<UsedBy, 'kind'>[] | null {
  if (!usage.complete || setupProvider === null) return null;
  const users = usage.byProvider[connectionId] ?? [];
  return setupProvider.trim() === connectionId
    ? [...users, { kind: 'background-role' }]
    : users;
}
