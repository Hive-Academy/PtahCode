/**
 * VS Code-free entry point for worktree dependency-link and mutation
 * helpers. Host libraries that bundle without the `vscode` module
 * (platform-electron, platform-cli) import from here instead of the
 * package barrel, which pulls in the VS Code API wrappers.
 */
export {
  inspectWorktreeNodeModules,
  unlinkWorktreeNodeModules,
} from './utils/worktree-node-modules';
export type { WorktreeNodeModulesState } from './utils/worktree-node-modules';
export { withWorktreeMutationLease } from './utils/worktree-mutation';
export type { ExecGitResult } from './utils/exec-git';
