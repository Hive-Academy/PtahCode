/** Answers U9 limit 1 — which base a project may use — from the store. */
import type { IKnowledgeProjectBinding } from '@ptah-extension/knowledge-contracts';
import type { KnowledgeStore } from '../store/knowledge.store';

export class StoreKnowledgeProjectBinding implements IKnowledgeProjectBinding {
  constructor(private readonly store: KnowledgeStore) {}

  async enabledBaseId(input: {
    readonly workspaceRoot: string | null;
    readonly sessionId: string | null;
  }): Promise<string | null> {
    // Must match the key `knowledge:setBinding` writes (`scopeKey` in
    // `knowledge-rpc.handlers.ts`), or an enabled base would never be found.
    const scopeKey =
      input.workspaceRoot ??
      (input.sessionId ? `session:${input.sessionId}` : 'global');
    return this.store.enabledBinding(scopeKey)?.baseId ?? null;
  }
}
