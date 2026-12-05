import { realpath } from 'node:fs/promises';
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
    // Contexts register their resolved cwd; resolve a symlinked picker root
    // the same way so both sides compare the same key.
    const canonical = await realpath(workspaceRoot).catch(() => workspaceRoot);
    const key = normalizeCodexWorkspaceKey(canonical, process.platform);
    for (const [context, root] of this.contexts) {
      if (root === key) return context.listSkillCommands?.(workspaceRoot) ?? [];
    }
    return [];
  }
}
