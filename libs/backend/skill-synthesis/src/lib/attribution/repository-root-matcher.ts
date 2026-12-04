import { existsSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';

export interface RepositoryRootMatcherOptions {
  readonly realpath?: (path: string) => string;
  /** True when `directory` is itself a git repository root (has `.git`). */
  readonly isRepositoryRoot?: (directory: string) => boolean;
}

export class RepositoryRootMatcher {
  private readonly roots: readonly { root: string; key: string }[];
  private readonly realpath: (path: string) => string;
  private readonly isRepositoryRoot: (directory: string) => boolean;

  constructor(roots: readonly string[], options?: RepositoryRootMatcherOptions) {
    this.realpath = options?.realpath ?? realpathSync.native;
    this.isRepositoryRoot = options?.isRepositoryRoot ?? ((directory) => existsSync(join(directory, '.git')));
    this.roots = roots.filter((root) => root.length > 0)
      .map((root) => ({ root, key: this.comparisonKey(this.canonicalPath(root)) }))
      .sort((a, b) => b.key.length - a.key.length);
  }

  /** The known root that owns `candidate`, or null. */
  match(candidate: string): string | null {
    if (candidate.length === 0 || this.roots.length === 0) return null;

    const directory = this.canonicalPath(candidate);
    const key = this.comparisonKey(directory);
    const match = this.roots.find(({ key: root }) =>
      key === root || key.startsWith(root.endsWith(sep) ? root : root + sep));
    if (!match) return null;

    for (let ancestor = directory; this.comparisonKey(ancestor) !== match.key; ancestor = dirname(ancestor)) {
      if (this.isRepositoryRoot(ancestor)) return null;
    }
    return match.root;
  }

  private canonicalPath(path: string): string {
    const normalized = resolve(path);
    try {
      return resolve(this.realpath(normalized));
    } catch {
      return normalized;
    }
  }

  private comparisonKey(path: string): string {
    return process.platform === 'win32' ? path.toLowerCase() : path;
  }
}
