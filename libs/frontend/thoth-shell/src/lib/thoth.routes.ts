import { inject } from '@angular/core';
import {
  Router,
  type CanMatchFn,
  type RedirectFunction,
  type Routes,
} from '@angular/router';
import { AppStateManager, VSCodeService } from '@ptah-extension/core';

import { ThothShellComponent } from './components/thoth-shell.component';
import {
  isThothTabId,
  isThothTabView,
  resolveThothDestination,
} from './thoth-destination';
import { ThothViewMemoryService } from './thoth-view-memory.service';

/**
 * `/thoth` with no tab: the tab the active workspace last settled on.
 *
 * The memory is per workspace (`AppStateManager.thothActiveTab`) and the shell
 * writes it on every settled navigation, so a plain Thoth open lands where
 * the user left Thoth in this workspace.
 */
const restoreThothTab: RedirectFunction = () => {
  const appState = inject(AppStateManager);
  const vscode = inject(VSCodeService, { optional: true });
  const viewMemory = inject(ThothViewMemoryService);
  const workspacePath = appState.workspaceInfo?.()?.path ?? null;
  const dest = resolveThothDestination(
    {},
    {
      rememberedTab: appState.thothActiveTab(),
      rememberedViews: viewMemory.viewsFor(workspacePath),
      isRemoteClient: vscode?.isRemoteClient ?? false,
    },
  );
  return dest.commands.join('/');
};

/** Legacy `/thoth/memory/boards` and `/thoth/memory/library` redirects. */
function redirectLegacyMemoryView(
  view: 'boards' | 'library',
): RedirectFunction {
  return () => {
    const vscode = inject(VSCodeService, { optional: true });
    const router = inject(Router);
    const dest = resolveThothDestination(
      { tab: 'memory', view },
      { isRemoteClient: vscode?.isRemoteClient ?? false },
    );
    return router.createUrlTree(['/thoth', ...dest.commands]);
  };
}

/**
 * Bare `/thoth/memory` with a legacy remembered Memory view (`'boards'` or
 * `'library'`) goes to the matching Knowledge view. Otherwise the route does
 * not match and `:tab` shows Memory.
 */
const redirectLegacyRememberedMemory: CanMatchFn = (_route, segments) => {
  if (segments.length !== 1 || segments[0]?.path !== 'memory') return false;
  const appState = inject(AppStateManager);
  const viewMemory = inject(ThothViewMemoryService);
  const workspacePath = appState.workspaceInfo?.()?.path ?? null;
  const rememberedViews = viewMemory.viewsFor(workspacePath);
  if (
    rememberedViews.memory !== 'boards' &&
    rememberedViews.memory !== 'library'
  ) {
    return false;
  }
  const vscode = inject(VSCodeService, { optional: true });
  const dest = resolveThothDestination(
    { tab: 'memory' },
    { rememberedViews, isRemoteClient: vscode?.isRemoteClient ?? false },
  );
  return inject(Router).createUrlTree(['/thoth', ...dest.commands]);
};

/** Only a single known tab segment matches `:tab`. */
const thothTabSegment: CanMatchFn = (_route, segments) =>
  segments.length === 1 && isThothTabId(segments[0]?.path);

/** Only a valid `(tab, view)` pair matches `:tab/:view`. */
const thothTabViewSegment: CanMatchFn = (_route, segments) =>
  segments.length === 2 && isThothTabView(segments[0]?.path, segments[1]?.path);

/**
 * Redirect `/thoth/memory/<unknown>` and `/thoth/knowledge/<unknown>` through
 * `resolveThothDestination` to the explicit default (`graph` / `boards`),
 * ignoring stored views.
 */
function redirectUnknownViewOnKnownTab(
  tab: 'memory' | 'knowledge',
): RedirectFunction {
  return (snapshot) => {
    const vscode = inject(VSCodeService, { optional: true });
    const router = inject(Router);
    const view = snapshot.params['view'] ?? snapshot.url[1]?.path;
    const dest = resolveThothDestination(
      { tab, view },
      { isRemoteClient: vscode?.isRemoteClient ?? false },
    );
    return router.createUrlTree(['/thoth', ...dest.commands]);
  };
}

/**
 * The Thoth hub's route tree, mounted by the app through `loadChildren` under
 * `thoth`.
 *
 * Explicit one- and two-segment routes without optional segments:
 * - `''` -> remembered tab
 * - `'memory/boards'` & `'memory/library'` -> `/thoth/knowledge/<view>`
 * - `':tab'` -> valid Thoth tab
 * - `':tab/:view'` -> valid Memory (`graph|list|timeline|code|health`) or
 *   Knowledge (`boards|library`) view
 * - `'**'` -> `'memory'`
 */
export const THOTH_ROUTES: Routes = [
  {
    path: '',
    component: ThothShellComponent,
    children: [
      { path: '', pathMatch: 'full', redirectTo: restoreThothTab },
      {
        path: 'memory/boards',
        pathMatch: 'full',
        redirectTo: redirectLegacyMemoryView('boards'),
      },
      {
        path: 'memory/library',
        pathMatch: 'full',
        redirectTo: redirectLegacyMemoryView('library'),
      },
      {
        path: 'memory',
        pathMatch: 'full',
        canMatch: [redirectLegacyRememberedMemory],
        children: [],
      },
      { path: ':tab', canMatch: [thothTabSegment], children: [] },
      { path: ':tab/:view', canMatch: [thothTabViewSegment], children: [] },
      {
        path: 'memory/:view',
        pathMatch: 'full',
        redirectTo: redirectUnknownViewOnKnownTab('memory'),
      },
      {
        path: 'knowledge/:view',
        pathMatch: 'full',
        redirectTo: redirectUnknownViewOnKnownTab('knowledge'),
      },
      { path: '**', redirectTo: 'memory' },
    ],
  },
];
