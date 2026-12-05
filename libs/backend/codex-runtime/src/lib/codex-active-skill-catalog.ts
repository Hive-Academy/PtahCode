import { normalizeCodexWorkspaceKey } from './codex-home-path';
import type { CodexContext } from './codex-runtime.types';

/** Active native chat contexts, registered for their exact workspace lifetime. */
export class CodexActiveSkillCatalog {
  private readonly contexts = new Map<CodexContext, string>();

  register(context: CodexContext, workspaceRoot: string): void {
    this.contexts.set(context, normalizeCodexWorkspaceKey(workspaceRoot, process.platform));
  }

  unregister(context: CodexContext): void {
    this.contexts.delete(context);
  }

  async list(workspaceRoot: string): Promise<readonly string[]> {
    const key = normalizeCodexWorkspaceKey(workspaceRoot, process.platform);
    for (const [context, root] of this.contexts) {
      if (root === key) return context.listSkillCommands?.(workspaceRoot) ?? [];
    }
    return [];
  }
}
