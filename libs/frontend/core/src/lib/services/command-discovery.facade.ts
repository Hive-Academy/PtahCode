import { Injectable, inject, signal, computed } from '@angular/core';
import {
  isGeminiConnectionId,
  type AutocompleteCommandsInvalidatedPayload,
} from '@ptah-extension/shared';
import {
  type LucideIconData,
  Zap,
  Package,
  User,
  Plug,
  Puzzle,
  HelpCircle,
} from 'lucide-angular';
import { ClaudeRpcService } from './claude-rpc.service';
import { VSCodeService } from './vscode.service';
import { pickerWorkspaceScope } from './picker-workspace-scope.util';
import { AuthStateService } from './auth-state.service';
import { PtahCliStateService } from './ptah-cli-state.service';

export interface CommandDiscoveryScope {
  readonly sessionId?: string | null;
  readonly workspaceRoot?: string | null;
  readonly providerId?: string | null;
}

export interface CommandSuggestion {
  readonly name: string;
  readonly description: string;
  readonly scope: 'builtin' | 'project' | 'user' | 'mcp' | 'plugin';
  readonly argumentHint?: string;
  readonly icon: LucideIconData;
}

@Injectable({
  providedIn: 'root',
})
export class CommandDiscoveryFacade {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly vscodeService = inject(VSCodeService);
  private readonly authState = inject(AuthStateService);
  private readonly ptahCliState = inject(PtahCliStateService);
  private readonly _isLoading = signal(false);
  private readonly _commands = signal<CommandSuggestion[]>([]);
  private readonly _isCached = signal(false);
  private readonly _error = signal<string | null>(null);

  readonly isLoading = computed(() => this._isLoading());
  readonly commands = computed(() => this._commands());
  readonly isCached = computed(() => this._isCached());
  readonly error = computed(() => this._error());

  /**
   * Monotonic discovery generation, bumped by {@link clearCache}.
   *
   * The `_isCached`/`_isLoading` guards at the top of {@link fetchCommands} sit
   * ABOVE the `await`, while every write below it lands after — so before
   * TASK_2026_200 nothing checked between the RPC resolving and
   * `_commands`/`_isCached` being written. A response for workspace A landing
   * after a switch to B would repopulate A's project/plugin commands AND set
   * `_isCached = true`, which has no TTL — pinning the wrong workspace's `/`
   * menu for the rest of the process lifetime.
   *
   * Mirrors `AgentDiscoveryFacade._generation`; keep the two in step.
   */
  private _generation = 0;
  private inFlight: Promise<void> = Promise.resolve();
  private cachedProviderId: string | null = null;
  private cachedSessionId: string | null = null;
  private cachedScopeKey: string | null = null;
  private readonly invalidationListeners = new Set<
    (payload: AutocompleteCommandsInvalidatedPayload) => void
  >();

  private activeCatalogProviderId(): string {
    return this.ptahCliState.selectedAgentId()
      ? 'ptah-cli'
      : this.authState.activeProviderId();
  }

  private bypassesCache(providerId: string): boolean {
    return providerId === 'openai-codex' || isGeminiConnectionId(providerId);
  }

  onInvalidated(
    listener: (payload: AutocompleteCommandsInvalidatedPayload) => void,
  ): () => void {
    this.invalidationListeners.add(listener);
    return () => {
      this.invalidationListeners.delete(listener);
    };
  }

  invalidateCommands(payload: AutocompleteCommandsInvalidatedPayload): void {
    const matchesSession = this.cachedSessionId === payload.sessionId;
    const matchesProvider =
      !payload.providerId ||
      !this.cachedProviderId ||
      payload.providerId === this.cachedProviderId;
    if (matchesSession && matchesProvider) {
      this.clearCache();
    }
    for (const listener of [...this.invalidationListeners]) {
      listener(payload);
    }
  }

  /**
   * Fetch all commands from backend
   */
  async fetchCommands(scope?: CommandDiscoveryScope): Promise<void> {
    // A selected Ptah CLI agent keeps its own catalog, unless the tab belongs
    // to a provider with a live catalog.
    const tabProviderId =
      scope?.providerId &&
      (this.bypassesCache(scope.providerId) ||
        !this.ptahCliState.selectedAgentId())
        ? scope.providerId
        : undefined;
    const providerId = tabProviderId ?? this.activeCatalogProviderId();
    const sessionId =
      typeof scope?.sessionId === 'string' && scope.sessionId.trim().length > 0
        ? scope.sessionId.trim()
        : undefined;
    const workspaceScope = pickerWorkspaceScope(
      scope?.workspaceRoot !== undefined
        ? (scope.workspaceRoot ?? '')
        : this.vscodeService.config().workspaceRoot,
    );
    const scopeKey = JSON.stringify([
      sessionId ?? null,
      providerId,
      workspaceScope.workspaceRoot ?? null,
    ]);
    if (this.cachedScopeKey !== scopeKey) {
      this.clearCache();
      this.cachedScopeKey = scopeKey;
      this.cachedProviderId = providerId;
      this.cachedSessionId = sessionId ?? null;
    }
    // Codex and Antigravity own live catalogs that can change mid-session.
    if (this._isCached() && !this.bypassesCache(providerId)) {
      return;
    }
    // A caller that joins must see the result of the running request.
    if (this._isLoading()) {
      return this.inFlight;
    }
    this.inFlight = this.loadCommands(
      providerId,
      sessionId,
      workspaceScope,
      tabProviderId,
    );
    return this.inFlight;
  }

  private async loadCommands(
    providerId: string,
    sessionId: string | undefined,
    workspaceScope: ReturnType<typeof pickerWorkspaceScope>,
    tabProviderId: string | undefined,
  ): Promise<void> {
    this._isLoading.set(true);
    this._error.set(null);
    const generation = this._generation;

    try {
      const result = await this.rpc.call('autocomplete:commands', {
        query: '',
        maxResults: 100,
        providerId,
        ...(sessionId ? { sessionId } : {}),
        // Same workspace-scoping convention as the `@` file picker
        // (TASK_2026_200). Read at call time; blank root omits the field.
        ...workspaceScope,
      });

      // The workspace or session changed while this RPC was in flight — drop the result
      // rather than repopulating the cache that clearCache() just emptied.
      // Everything from here to the writes below is synchronous.
      if (generation !== this._generation) {
        return;
      }
      if (!tabProviderId && providerId !== this.activeCatalogProviderId()) {
        this.clearCache();
        return;
      }

      if (result.success && result.data?.commands) {
        this._commands.set(
          result.data.commands.map((c) => ({
            ...c,
            icon: this.getCommandIcon(c.scope),
          })),
        );
        if (
          !this.bypassesCache(providerId) &&
          result.data.commands.length > 0
        ) {
          this._isCached.set(true);
        }
      } else if (result.error) {
        console.warn(
          '[CommandDiscoveryFacade] Discovery failed:',
          result.error,
        );
        this._commands.set([]);
      }
    } catch (error: unknown) {
      if (
        generation === this._generation &&
        !tabProviderId &&
        providerId !== this.activeCatalogProviderId()
      ) {
        this.clearCache();
        return;
      }
      const message =
        error instanceof Error ? error.message : 'Failed to fetch commands';
      console.error(
        '[CommandDiscoveryFacade] Failed to fetch commands:',
        error,
      );
      // Same guard: a failure for the previous workspace must not surface as
      // the new one's error state.
      if (generation === this._generation) {
        this._error.set(message);
        this._commands.set([]);
      }
    } finally {
      // Guarded too — otherwise a stale fetch settling late clears the loading
      // flag of the post-switch fetch that is still in flight.
      if (generation === this._generation) {
        this._isLoading.set(false);
      }
    }
  }

  /**
   * Search commands by query
   */
  searchCommands(query: string): CommandSuggestion[] {
    const allCommands = this._commands();

    if (!query) {
      return allCommands;
    }

    const lowerQuery = query.toLowerCase();
    return allCommands.filter(
      (c) =>
        c.name.toLowerCase().includes(lowerQuery) ||
        c.description.toLowerCase().includes(lowerQuery),
    );
  }

  private getCommandIcon(scope: string): LucideIconData {
    switch (scope) {
      case 'builtin':
        return Zap;
      case 'project':
        return Package;
      case 'user':
        return User;
      case 'mcp':
        return Plug;
      case 'plugin':
        return Puzzle;
      default:
        return HelpCircle;
    }
  }

  /**
   * Clear cached commands and force refetch on next request.
   *
   * Called on workspace switch (`WorkspaceCoordinatorService.switchWorkspace`,
   * TASK_2026_200) and after a plugin install changes what is discoverable
   * (`chat-input`, `chat-empty-state`, `marketplace-hub`, `plugins-surface`).
   *
   * Invalidation happens FIRST: bumping {@link _generation} makes every
   * already-awaiting {@link fetchCommands} drop its result instead of
   * repopulating what is cleared below. Load-bearing for both callers — on a
   * switch it stops the previous workspace's commands returning, and after a
   * plugin install it stops a pre-install response re-pinning `_isCached`.
   *
   * `_isLoading` MUST be reset here: with the generation guard on
   * {@link fetchCommands}'s `finally`, a fetch in flight at clear time no
   * longer clears the flag itself, and a stuck `true` would make every future
   * `fetchCommands()` early-return forever.
   */
  clearCache(): void {
    this._generation++;
    this.cachedScopeKey = null;
    this.cachedSessionId = null;
    this.cachedProviderId = null;
    this._isCached.set(false);
    this._commands.set([]);
    this._error.set(null);
    this._isLoading.set(false);
  }
}
