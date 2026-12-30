import type { SessionMetadataStore } from '@ptah-extension/agent-sdk';
import type { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';
import type { BotDraftSessionLookup } from '@ptah-extension/vscode-lm-tools';

export interface BotDraftSessionLookupDeps {
  readonly resolveChildRegistry: () => Pick<
    SessionChildRegistry,
    'isChild' | 'get'
  > | null;
  readonly resolveMetadataStore: () => Pick<SessionMetadataStore, 'get'> | null;
}

/**
 * Lazy, optional session lineage and title lookup over `SessionChildRegistry`
 * and `SessionMetadataStore`.
 */
export class BotDraftSessionLookupAdapter implements BotDraftSessionLookup {
  constructor(private readonly deps: BotDraftSessionLookupDeps) {}

  async isChildCaller(sessionId: string): Promise<boolean> {
    const id = sessionId.trim();
    if (id.length === 0) return false;

    const registry = this.deps.resolveChildRegistry();
    if (registry?.isChild(id)) {
      return true;
    }

    const store = this.deps.resolveMetadataStore();
    if (!store) {
      return false;
    }
    const metadata = await store.get(id);
    return metadata?.isChildSession === true;
  }

  getParentSessionId(sessionId: string): string | null {
    const id = sessionId.trim();
    if (id.length === 0) return null;

    const registry = this.deps.resolveChildRegistry();
    return registry?.get(id)?.parentSessionId ?? null;
  }

  async getSessionTitle(sessionId: string): Promise<string | null> {
    const id = sessionId.trim();
    if (id.length === 0) return null;

    const store = this.deps.resolveMetadataStore();
    if (!store) {
      return null;
    }
    const metadata = await store.get(id);
    const title = metadata?.name?.trim();
    return title && title.length > 0 ? title : null;
  }
}
