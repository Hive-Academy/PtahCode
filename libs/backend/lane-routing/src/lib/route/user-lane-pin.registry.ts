import { SYSTEM_CLI_TYPES } from '@ptah-extension/shared';

export interface UserLaneIdentity {
  readonly id: string;
  readonly cli?: string;
  readonly displayName?: string;
  readonly name?: string;
}

export interface UserLaneMessage {
  readonly tabId: string;
  readonly sessionId?: string;
  readonly nativeSessionId?: string;
  readonly text: string;
}

/**
 * Known lanes without detection: recording runs before dispatch and cannot await it.
 * Recording and verification must use this same list, or a genuine pin does not match.
 */
export function userLaneInventory(
  ptahCliAgents: readonly { readonly id: string; readonly name?: string }[],
): readonly UserLaneIdentity[] {
  return [
    ...SYSTEM_CLI_TYPES.map((cli) => ({ id: cli, cli })),
    ...ptahCliAgents.map(({ id, name }) => ({ id, name })),
  ];
}

type Mentions = ReadonlyMap<string, string>;

function laneNames(lane: UserLaneIdentity): string[] {
  const names = [lane.id, lane.cli, lane.displayName, lane.name];
  if (lane.cli?.toLowerCase() === 'antigravity' || lane.id.toLowerCase() === 'antigravity') {
    names.push('gemini');
  }
  return names.flatMap((name) => name?.trim() ? [name.trim().toLowerCase()] : []);
}

function nameOwners(inventory: readonly UserLaneIdentity[]): Map<string, string | null> {
  const owners = new Map<string, string | null>();
  for (const lane of inventory) {
    for (const name of laneNames(lane)) {
      owners.set(name, owners.has(name) && owners.get(name) !== lane.id ? null : lane.id);
    }
  }
  return owners;
}

function mentions(text: string, inventory: readonly UserLaneIdentity[]): Mentions {
  const owners = nameOwners(inventory);
  const names = [...owners.keys()].sort((a, b) => b.length - a.length);
  const matched = new Map<string, string>();
  if (!names.length) return matched;
  const alternatives = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?<![a-z0-9_-])(?:${alternatives.join('|')})(?![a-z0-9_-])`, 'g');
  // A plain mention counts, including a negated one.
  for (const [name] of text.toLowerCase().matchAll(pattern)) {
    const owner = owners.get(name);
    if (owner !== null && owner !== undefined) matched.set(name, owner);
  }
  return matched;
}

interface TabEntry {
  sessionId?: string;
  nativeSessionId?: string;
  names: Mentions;
  revision: symbol;
}

const MAX_SESSIONS = 256;

export class UserLanePinRegistry {
  private readonly tabs = new Map<string, TabEntry>();

  private owner(id: string): string | undefined {
    if (!id) return undefined;
    if (this.tabs.has(id)) return id;
    for (const [tabId, entry] of this.tabs) {
      if (entry.sessionId === id || entry.nativeSessionId === id) return tabId;
    }
    return undefined;
  }

  setHostRouteSession(tabId: string, sessionId?: string, nativeSessionId?: string): void {
    if (tabId) this.bindSession(tabId, sessionId, nativeSessionId);
  }

  private bindSession(tabId: string, sessionId?: string, nativeSessionId?: string): TabEntry {
    const entry: TabEntry = this.tabs.get(tabId) ?? { names: new Map(), revision: Symbol() };
    for (const alias of [tabId, sessionId, nativeSessionId]) {
      if (!alias) continue;
      const previousTab = this.owner(alias);
      const previous = previousTab === undefined ? undefined : this.tabs.get(previousTab);
      if (previous && previous !== entry) {
        if (previous.sessionId === alias) delete previous.sessionId;
        if (previous.nativeSessionId === alias) delete previous.nativeSessionId;
      }
    }
    entry.sessionId = sessionId;
    entry.nativeSessionId = nativeSessionId;
    this.tabs.delete(tabId);
    this.tabs.set(tabId, entry);
    if (this.tabs.size > MAX_SESSIONS) {
      const oldest = this.tabs.keys().next();
      if (!oldest.done) this.clearSession(oldest.value);
    }
    return entry;
  }

  noteUserMessage(message: UserLaneMessage, inventory: readonly UserLaneIdentity[]): { undo(): void } {
    if (!message.tabId) return { undo: () => undefined };
    const names = mentions(message.text, inventory);
    const current = this.tabs.get(message.tabId);
    const entry = this.bindSession(
      message.tabId, message.sessionId ?? current?.sessionId, message.nativeSessionId ?? current?.nativeSessionId,
    );
    const previous = entry.names;
    const revision = Symbol();
    entry.names = names;
    entry.revision = revision;
    return {
      undo: () => {
        if (entry.revision === revision) {
          entry.names = previous;
          entry.revision = Symbol();
        }
      },
    };
  }

  verify(callerIds: readonly string[], lane: UserLaneIdentity, inventory: readonly UserLaneIdentity[]): 'named' | 'not-named' {
    const tabIds = new Set(callerIds.map((id) => this.owner(id)));
    const [tabId] = tabIds;
    const entry = tabIds.size === 1 && tabId !== undefined ? this.tabs.get(tabId) : undefined;
    if (!entry) return 'not-named';
    const owners = nameOwners(inventory);
    return laneNames(lane).some((name) => entry.names.get(name) === lane.id && owners.get(name) === lane.id)
      ? 'named' : 'not-named';
  }

  clearSession(id: string): void {
    const tabId = this.owner(id);
    if (tabId !== undefined) this.tabs.delete(tabId);
  }
}
