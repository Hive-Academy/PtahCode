import { isAbsolute } from 'path';
import { worktreeMainRoot } from './worktree-main-root';

/**
 * The folder whose memories belong to `cwd`: the main checkout of a linked git
 * worktree, otherwise `cwd` unchanged.
 */
export function checkoutMemoryRoot(cwd: string): string {
  // `worktreeMainRoot` resolves a blank or relative path against the folder of
  // this process, which can be another project.
  if (!isAbsolute(cwd)) return cwd;
  return worktreeMainRoot(cwd) ?? cwd;
}
