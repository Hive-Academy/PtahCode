import { Injectable, signal } from '@angular/core';
import type { ThothActiveTabId } from '@ptah-extension/core';

import type { ThothTabView } from './thoth-destination';

export type ThothWorkspaceViewMap = Partial<
  Record<ThothActiveTabId, ThothTabView>
>;

/**
 * Session-scoped memory of the last settled sub-view per Thoth tab, partitioned
 * by workspace path.
 *
 * Root-provided so it survives `ThothShellComponent` remounts across
 * workspace switches (`SurfaceRouterService.remountActiveSurface()`). Writes
 * happen only on settled `NavigationEnd` events so cancelled navigations and
 * cross-workspace remounts never leak a view into another workspace.
 */
@Injectable({ providedIn: 'root' })
export class ThothViewMemoryService {
  private readonly byWorkspace = signal<
    ReadonlyMap<string | null, ThothWorkspaceViewMap>
  >(new Map());

  /** Return the remembered tab-to-view map for `workspacePath` (or `{}`). */
  public viewsFor(workspacePath: string | null): ThothWorkspaceViewMap {
    return this.byWorkspace().get(normalizeWorkspaceKey(workspacePath)) ?? {};
  }

  /** Record a settled `(tab, view)` for `workspacePath`. */
  public record(
    workspacePath: string | null,
    tab: ThothActiveTabId,
    view: ThothTabView,
  ): void {
    const key = normalizeWorkspaceKey(workspacePath);
    this.byWorkspace.update((current) => {
      const existing = current.get(key);
      if (existing?.[tab] === view) return current;
      const next = new Map(current);
      next.set(key, { ...existing, [tab]: view });
      return next;
    });
  }

  /** Remove a single remembered tab view for `workspacePath`, leaving other tabs intact. */
  public clearTab(workspacePath: string | null, tab: ThothActiveTabId): void {
    const key = normalizeWorkspaceKey(workspacePath);
    this.byWorkspace.update((current) => {
      const existing = current.get(key);
      if (!existing || existing[tab] === undefined) return current;
      const nextMap: ThothWorkspaceViewMap = { ...existing };
      delete nextMap[tab];
      const next = new Map(current);
      if (Object.keys(nextMap).length === 0) {
        next.delete(key);
      } else {
        next.set(key, nextMap);
      }
      return next;
    });
  }

  /** Clear remembered views for a closed or reset workspace. */
  public clearWorkspace(workspacePath: string | null): void {
    const key = normalizeWorkspaceKey(workspacePath);
    this.byWorkspace.update((current) => {
      if (!current.has(key)) return current;
      const next = new Map(current);
      next.delete(key);
      return next;
    });
  }
}

function normalizeWorkspaceKey(path: string | null | undefined): string | null {
  return path && path.length > 0 ? path : null;
}
