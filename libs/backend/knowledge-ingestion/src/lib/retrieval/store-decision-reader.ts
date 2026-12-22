/**
 * The store side of {@link KnowledgeProjectDecisionReader} (batch B8).
 *
 * `KnowledgeDecisionResolver` takes a PORT rather than the store so its tests
 * need no database. This is the one production implementation of that port,
 * and it exists so the Setup Hub control is actually reachable from the gate:
 * without it, a user could set a decision state and retrieval would never read
 * it.
 *
 * The scope key is the workspace root in version 1 (U11 deferred pre-workspace
 * binding), which is why both methods take a root and pass it straight through.
 */
import type {
  KnowledgeDecisionArea,
  KnowledgeDecisionState,
  KnowledgeReleaseBranch,
} from '@ptah-extension/knowledge-contracts';
import type { KnowledgeStore } from '../store/knowledge.store';
import type { KnowledgeProjectDecisionReader } from './knowledge-decision.resolver';

export class KnowledgeStoreDecisionReader
  implements KnowledgeProjectDecisionReader
{
  constructor(private readonly store: KnowledgeStore) {}

  /**
   * The coarse, project-wide branch, from the enabled base's binding row.
   *
   * Read from the ENABLED binding specifically: a branch left on a base the
   * user turned off is not a statement about the project any more, and
   * honouring it would let a disabled base keep widening the gate.
   */
  decisionBranchFor(workspaceRoot: string): KnowledgeReleaseBranch | null {
    return this.store.enabledBinding(workspaceRoot)?.decisionBranch ?? null;
  }

  /** The per-area state, which wins over the branch above. */
  decisionStateFor(
    workspaceRoot: string,
    area: KnowledgeDecisionArea,
  ): KnowledgeDecisionState | null {
    return this.store.decisionState(workspaceRoot, area);
  }
}
