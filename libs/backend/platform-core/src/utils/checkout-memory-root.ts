import { lstatSync } from 'fs';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import { linkedWorktreeOf } from './worktree-main-root';

/** A folder shared across branches must stay inside both checkout boundaries. */
function canShareFolder(
  worktree: string,
  main: string,
  offset: string,
): boolean {
  let source = worktree;
  let destination = main;
  try {
    for (const component of offset.split(sep)) {
      source = join(source, component);
      destination = join(destination, component);
      // linkedWorktreeOf already checked the source for nested Git markers.
      if (!lstatSync(source).isDirectory()) return false;
      const target = lstatSync(destination, { throwIfNoEntry: false });
      // A subfolder can exist only on this branch. Still check the rest of
      // the source for symlinks even when the destination is absent.
      if (!target) continue;
      if (!target.isDirectory()) return false;
      if (lstatSync(join(destination, '.git'), { throwIfNoEntry: false })) {
        return false;
      }
    }
    return true;
  } catch {
    // degradation-audit: optional-capability - retain the narrower workspace
    // when permissions or filesystem errors prevent checking either path.
    return false;
  }
}

/**
 * The folder whose memories belong to `cwd`. A linked git worktree maps to the
 * main checkout, and a sub-folder of it to the same sub-folder of the main
 * checkout, so a project keeps one key in both. Anything else, or any doubt,
 * keeps `cwd` unchanged (the narrower root; two projects never share memories).
 */
export function checkoutMemoryRoot(cwd: string): string {
  // A blank or relative path would resolve against the folder of this process,
  // which can be another project.
  if (!isAbsolute(cwd)) return cwd;
  const linked = linkedWorktreeOf(cwd);
  if (linked === null) return cwd;
  const offset = relative(linked.worktreeRoot, resolve(cwd));
  if (offset === '') return linked.mainRoot;
  if (offset === '..' || offset.startsWith(`..${sep}`) || isAbsolute(offset)) {
    return cwd;
  }
  return canShareFolder(linked.worktreeRoot, linked.mainRoot, offset)
    ? join(linked.mainRoot, offset)
    : cwd;
}

/** The storage keys of the memories that belong to one open folder. */
export interface CheckoutMemoryScope {
  /** The key that new memories get; see {@link checkoutMemoryRoot}. */
  readonly root: string;
  /**
   * The worktree folder itself, when it differs from `root`. Memories stored
   * before worktrees shared the key of the main checkout still have this key.
   */
  readonly legacyRoot?: string;
}

/** The keys to read and purge for the open folder `cwd`. */
export function checkoutMemoryScope(cwd: string): CheckoutMemoryScope {
  const root = checkoutMemoryRoot(cwd);
  return root === cwd ? { root } : { root, legacyRoot: cwd };
}
