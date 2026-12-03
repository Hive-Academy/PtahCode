import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';
import { MARKETPLACE_RPC_TIMEOUTS } from '@ptah-extension/chat-ui';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  PTAH_CONNECTORS,
  normalizeMcpServerUrl,
  type McpDirectoryConnectOAuthParams,
  type McpOAuthConnectedRecord,
  type McpOAuthConnectionState,
  type PtahConnector,
} from '@ptah-extension/shared';
import { encodeServerRef, type ServerRef } from './server-ref';

/**
 * Rendered state of one catalogue connector.
 *
 * Deliberately narrower than the two wire enums it merges. A connector card
 * only has three actions, so it only needs the four states that pick between
 * them: `not-connected` → Connect, `needs-auth` → Authorize, `error` →
 * Authorize plus the reason, `connected` → Disconnect.
 */
export type ConnectorStatus =
  'not-connected' | 'connected' | 'needs-auth' | 'error';

/** What the store knows about one catalogue entry after the status merge. */
export interface ConnectorLink {
  readonly status: ConnectorStatus;
  /** The key every action addresses. Absent when nothing is connected yet. */
  readonly serverKey?: string;
  /** Reason text for `error`. */
  readonly detail?: string;
}

/** Load state of the connection picture. `ensure()` loads only from `idle`. */
export type ConnectorLinksState = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Live connection state for one installed server row: the OAuth state of an
 * `oauth` row. Decoration only — it never adds, drops or fails a row.
 */
export interface ConnectionDecoration {
  readonly source: 'oauth';
  readonly state: McpOAuthConnectionState;
}

/** Dates a detail page can show for one server key. */
export interface ConnectionDates {
  /** When the OAuth connection was made (`McpOAuthConnectedRecord`). */
  readonly connectedAt?: string;
}

/**
 * What an action did, for the caller that needs to react beyond the shared
 * {@link ConnectorLinksStore.actionError} text.
 *
 * - `needs-setup`: an `oauth-app` connector has no client yet. Nothing was
 *   called; the caller opens the custom-server form, pre-filled.
 * - `skipped`: nothing to do (busy, or no address).
 */
export type ConnectorActionOutcome =
  | { readonly kind: 'done' }
  | { readonly kind: 'needs-setup' }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'failed'; readonly error: string };

const LOAD_FAILURE = 'Failed to load connection status';

const DONE: ConnectorActionOutcome = { kind: 'done' };
const SKIPPED: ConnectorActionOutcome = { kind: 'skipped' };

/** One successful OAuth half: the records plus one state per record. */
interface OAuthRead {
  readonly records: readonly McpOAuthConnectedRecord[];
  readonly states: ReadonlyMap<string, McpOAuthConnectionState>;
}

/**
 * Who an OAuth round trip is for. `actionId` is the key of the busy set: the
 * catalogue connector id when the server is in the
 * catalogue, so a card and an installed row for the same server share one
 * in-flight guard.
 */
interface OAuthTarget {
  readonly actionId: string;
  readonly label: string;
  readonly serverUrl: string;
  readonly scope?: string;
}

/**
 * ConnectorLinksStore — connection state of the catalogue connectors and of
 * the OAuth servers, plus the connect lifecycle (plan C4).
 *
 * Lifted from `ConnectorsSurfaceComponent`. It merges two reads:
 *
 *  - `PTAH_CONNECTORS` — the curated catalogue in `libs/shared`.
 *  - `mcpDirectory:listOAuthConnected` + `mcpDirectory:oauthStatus` — every
 *    directly-connected OAuth server, matched to a catalogue entry by its
 *    `serverUrl` (compared through the shared `normalizeMcpServerUrl`).
 *
 * Connect routes by `kind`:
 *  - `oauth-dcr` → `mcpDirectory:connectOAuth`, one long-running await.
 *  - `oauth-app` → nothing is called. There is no client to authorize with
 *    yet, so {@link connect} answers `needs-setup` and the page pre-fills the
 *    custom-server form, where the client id and secret go.
 *
 * ## Loading
 *
 * Nothing is read until a page calls {@link ensure}; badges and the status
 * bar read what is already here and never load. A failed read is the `error`
 * state; the last answer stays on screen.
 *
 * ## Workspace switches without navigation
 *
 * TASK_2026_540 keeps configuration surfaces on screen across a workspace
 * switch, so nothing re-creates this store. It follows
 * `WorkspaceScopeService.generation` itself and re-reads once it has loaded.
 * The rows are NOT discarded first: OAuth records live in the user's home
 * directory, not the workspace, so the previous answer is the best one
 * available until the re-read lands.
 *
 * No `providedIn`: one instance per Marketplace visit, listed in the shell's
 * `providers`. Its `DestroyRef` marks the store destroyed, so a round trip
 * that lands after the shell is gone publishes nothing.
 */
// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- shell-scoped, provided by MarketplaceShellComponent; see the class note.
@Injectable()
export class ConnectorLinksStore {
  private readonly rpc = inject(ClaudeRpcService);
  private readonly scope = inject(WorkspaceScopeService);

  private readonly connectors: readonly PtahConnector[] = PTAH_CONNECTORS;

  private readonly _state = signal<ConnectorLinksState>('idle');
  private readonly _loadError = signal<string | null>(null);
  private readonly _oauthRecords = signal<readonly McpOAuthConnectedRecord[]>(
    [],
  );
  private readonly _oauthStates = signal<
    ReadonlyMap<string, McpOAuthConnectionState>
  >(new Map());
  private readonly _actionError = signal<string | null>(null);
  private readonly _busyIds = signal<ReadonlySet<string>>(new Set());

  /** Bumped per load; a load whose number is no longer current publishes nothing. */
  private loadGeneration = 0;
  private destroyed = false;
  private seenWorkspaceGeneration = this.scope.generation();

  public constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.destroyed = true;
    });
  }

  /** `idle` until a page calls {@link ensure}. */
  public readonly state: Signal<ConnectorLinksState> = this._state.asReadonly();
  public readonly loading: Signal<boolean> = computed(
    () => this._state() === 'loading',
  );
  /** Set when the read failed. */
  public readonly loadError: Signal<string | null> =
    this._loadError.asReadonly();
  public readonly oauthRecords: Signal<readonly McpOAuthConnectedRecord[]> =
    this._oauthRecords.asReadonly();
  /** The last action's failure text, cleared when the next action starts. */
  public readonly actionError: Signal<string | null> =
    this._actionError.asReadonly();
  /** Action ids (connector ids, or server refs) with an action in flight. */
  public readonly busyIds: Signal<ReadonlySet<string>> =
    this._busyIds.asReadonly();

  private readonly oauthByKey = computed(() => {
    const byKey = new Map<string, McpOAuthConnectedRecord>();
    for (const record of this._oauthRecords())
      byKey.set(record.serverKey, record);
    return byKey;
  });

  /**
   * The status merge: catalogue entry → what the OAuth read says about it.
   *
   * A `disconnected`/`expired` OAuth record means the app is listed but will
   * not answer, so it resolves to `needs-auth`.
   */
  public readonly links: Signal<ReadonlyMap<string, ConnectorLink>> = computed(
    () => {
      const oauthByUrl = new Map<string, McpOAuthConnectedRecord>();
      for (const record of this._oauthRecords()) {
        oauthByUrl.set(normalizeMcpServerUrl(record.serverUrl), record);
      }
      const states = this._oauthStates();
      const merged = new Map<string, ConnectorLink>();

      for (const connector of this.connectors) {
        const record = oauthByUrl.get(
          normalizeMcpServerUrl(connector.url ?? ''),
        );
        if (!record) {
          merged.set(connector.id, { status: 'not-connected' });
          continue;
        }
        const state = states.get(record.serverKey) ?? 'disconnected';
        merged.set(connector.id, {
          status: state === 'connected' ? 'connected' : 'needs-auth',
          serverKey: record.serverKey,
        });
      }
      return merged;
    },
  );

  /**
   * Re-read what a page already loaded when the active workspace changes. The
   * first run sees the generation captured at construction and does nothing,
   * so creating the store stays RPC-free, and an idle store stays idle.
   */
  private readonly workspaceEffect = effect(() => {
    const generation = this.scope.generation();
    if (generation === this.seenWorkspaceGeneration) return;
    this.seenWorkspaceGeneration = generation;
    untracked(() => {
      if (this._state() !== 'idle') void this.load();
    });
  });

  // ── Reads ──────────────────────────────────────────────────────────────────

  public linkOf(connector: PtahConnector): ConnectorLink {
    return this.links().get(connector.id) ?? { status: 'not-connected' };
  }

  /** True while an action is running for this connector. */
  public isBusy(connector: PtahConnector): boolean {
    return this.isActionBusy(connector.id);
  }

  /** {@link isBusy} for an installed server row ({@link reconnect}'s target). */
  public isServerBusy(server: ServerRef): boolean {
    return this.isActionBusy(this.serverActionId(server));
  }

  /**
   * Live state for an installed row: OAuth state for an `oauth` row, `null`
   * for every other origin or when this store has no answer for the key.
   * Never loads.
   */
  public statusFor(server: ServerRef): ConnectionDecoration | null {
    if (server.origin !== 'oauth') return null;
    const state = this._oauthStates().get(server.serverKey);
    return state === undefined ? null : { source: 'oauth', state };
  }

  /** OAuth `connectedAt` for one key, where known. */
  public datesFor(serverKey: string): ConnectionDates {
    const connectedAt = this.oauthByKey().get(serverKey)?.connectedAt;
    return connectedAt === undefined ? {} : { connectedAt };
  }

  // ── Loading ────────────────────────────────────────────────────────────────

  /** Load for the first time. A no-op unless the store is `idle`. */
  public ensure(): Promise<void> {
    if (this._state() !== 'idle') return Promise.resolve();
    return this.load();
  }

  /** Re-read now, superseding any read in flight. */
  public reload(): Promise<void> {
    return this.load();
  }

  public dismissActionError(): void {
    this._actionError.set(null);
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  /**
   * Primary action for a connector that is not connected yet, routed by
   * `kind`. An `oauth-app` connector answers `needs-setup` without a call.
   */
  public async connect(
    connector: PtahConnector,
  ): Promise<ConnectorActionOutcome> {
    if (this.isBusy(connector)) return SKIPPED;
    if (connector.kind === 'oauth-app') return { kind: 'needs-setup' };
    const target = oauthTargetOf(connector);
    return target === null ? SKIPPED : this.runOAuthConnect(target, undefined);
  }

  /**
   * Re-run authorization for a connector that is listed but not usable: the
   * same browser round trip against the existing serverKey.
   */
  public async authorize(
    connector: PtahConnector,
  ): Promise<ConnectorActionOutcome> {
    if (this.isBusy(connector)) return SKIPPED;
    const link = this.linkOf(connector);
    const target = oauthTargetOf(connector);
    return target === null
      ? SKIPPED
      : this.runOAuthConnect(target, link.serverKey);
  }

  /**
   * Reconnect for an installed `oauth` row (the server detail's
   * Reconnect). Addresses the row's own serverKey, and shares the busy guard
   * with the catalogue connector for the same server when there is one.
   */
  public async reconnect(server: ServerRef): Promise<ConnectorActionOutcome> {
    const actionId = this.serverActionId(server);
    if (this.isActionBusy(actionId)) return SKIPPED;

    if (server.origin === 'oauth') {
      const record = this.oauthByKey().get(server.serverKey);
      if (!record) {
        return this.fail(
          `No OAuth connection is recorded for ${server.serverKey}. Reload and try again.`,
        );
      }
      const connector = this.catalogueOAuthConnector(record.serverUrl);
      const scope = connector?.scopes?.join(' ');
      return this.runOAuthConnect(
        {
          actionId,
          label: connector?.label ?? record.name,
          serverUrl: record.serverUrl,
          ...(scope ? { scope } : {}),
        },
        server.serverKey,
      );
    }

    return SKIPPED;
  }

  /** Remove an OAuth connection. */
  public async disconnect(
    connector: PtahConnector,
  ): Promise<ConnectorActionOutcome> {
    const link = this.linkOf(connector);
    if (this.isBusy(connector) || !link.serverKey) return SKIPPED;
    const serverKey = link.serverKey;
    const fallback = `Failed to disconnect ${connector.label}`;
    this.addTo(this._busyIds, connector.id);
    this._actionError.set(null);
    try {
      const result = await this.rpc.call('mcpDirectory:disconnectOAuth', {
        serverKey,
      });
      if (this.destroyed) return SKIPPED;
      if (result.isSuccess() && result.data.success) {
        await this.load();
        return DONE;
      }
      return this.fail(
        (result.isSuccess() ? result.data.error : result.error) ?? fallback,
      );
    } catch (error: unknown) {
      return this.failThrown('disconnect', error, fallback);
    } finally {
      this.removeFrom(this._busyIds, connector.id);
    }
  }

  /** The shared `connectOAuth` path for Connect, Authorize and Reconnect. */
  private async runOAuthConnect(
    target: OAuthTarget,
    serverKey: string | undefined,
  ): Promise<ConnectorActionOutcome> {
    const fallback = `Failed to connect ${target.label}`;
    this.addTo(this._busyIds, target.actionId);
    this._actionError.set(null);
    try {
      const params: McpDirectoryConnectOAuthParams = {
        serverUrl: target.serverUrl,
        name: target.label,
      };
      if (serverKey !== undefined) params.serverKey = serverKey;
      if (target.scope) params.scope = target.scope;
      const result = await this.rpc.call('mcpDirectory:connectOAuth', params, {
        timeout: MARKETPLACE_RPC_TIMEOUTS.OAUTH_CONNECT_MS,
      });
      if (this.destroyed) return SKIPPED;
      if (result.isSuccess() && result.data.success) {
        await this.load();
        return DONE;
      }
      return this.fail(
        (result.isSuccess() ? result.data.error : result.error) ?? fallback,
      );
    } catch (error: unknown) {
      return this.failThrown('connectOAuth', error, fallback);
    } finally {
      this.removeFrom(this._busyIds, target.actionId);
    }
  }

  // ── Load ───────────────────────────────────────────────────────────────────

  /**
   * Read the OAuth connections. A failed read keeps the last answer and is
   * the `error` state.
   */
  private async load(): Promise<void> {
    const generation = ++this.loadGeneration;
    const workspace = this.scope.generation();
    this._state.set('loading');
    this._loadError.set(null);

    const oauth = await this.readOAuth();

    if (
      this.destroyed ||
      generation !== this.loadGeneration ||
      workspace !== this.scope.generation()
    ) {
      return;
    }
    if (oauth === null) {
      this._loadError.set(LOAD_FAILURE);
      this._state.set('error');
      return;
    }
    this._oauthRecords.set(oauth.records);
    this._oauthStates.set(oauth.states);
    this._state.set('ready');
  }

  private async readOAuth(): Promise<OAuthRead | null> {
    try {
      const result = await this.rpc.call('mcpDirectory:listOAuthConnected', {});
      if (!result.isSuccess()) return null;
      const records = result.data.servers;
      const entries = await Promise.all(
        records.map(async (record) => {
          const state = await this.readOAuthState(record.serverKey);
          return [record.serverKey, state] as const;
        }),
      );
      return { records, states: new Map(entries) };
    } catch {
      // degradation-audit: reported — a failed read keeps its last answer and
      // becomes the store's `error` state.
      return null;
    }
  }

  /** One record's state. An unreadable state is shown as `disconnected`. */
  private async readOAuthState(
    serverKey: string,
  ): Promise<McpOAuthConnectionState> {
    try {
      const status = await this.rpc.call('mcpDirectory:oauthStatus', {
        serverKey,
      });
      return status.isSuccess() ? status.data.state : 'disconnected';
    } catch {
      // degradation-audit: reported — the row renders `needs-auth` with an
      // Authorize action, which is what an unreadable state amounts to.
      return 'disconnected';
    }
  }

  // ── Internals ──────────────────────────────────────────────────────────────

  private isActionBusy(actionId: string): boolean {
    return this._busyIds().has(actionId);
  }

  /**
   * The busy key for an installed row: the catalogue connector's id
   * when the row is a catalogue server, so the card and the row cannot run
   * two round trips for one server; otherwise the row's server ref.
   */
  private serverActionId(server: ServerRef): string {
    if (server.origin === 'oauth') {
      const record = this.oauthByKey().get(server.serverKey);
      const connector = record
        ? this.catalogueOAuthConnector(record.serverUrl)
        : undefined;
      if (connector) return connector.id;
    }
    return encodeServerRef(server);
  }

  private catalogueOAuthConnector(
    serverUrl: string,
  ): PtahConnector | undefined {
    const wanted = normalizeMcpServerUrl(serverUrl);
    return this.connectors.find(
      (c) => c.url !== undefined && normalizeMcpServerUrl(c.url) === wanted,
    );
  }

  private fail(error: string): ConnectorActionOutcome {
    if (!this.destroyed) this._actionError.set(error);
    return { kind: 'failed', error };
  }

  /**
   * A thrown RPC/transport exception. Its text can carry a custom server URL
   * with embedded credentials, so it goes to the console only; the UI gets
   * the action's fixed user-facing string, as the old surface did.
   */
  private failThrown(
    action: string,
    error: unknown,
    fallback: string,
  ): ConnectorActionOutcome {
    console.warn(`[ConnectorLinksStore] ${action} threw:`, error);
    return this.fail(fallback);
  }

  private addTo(sig: WritableSignal<ReadonlySet<string>>, value: string): void {
    sig.update((set) => new Set([...set, value]));
  }

  private removeFrom(
    sig: WritableSignal<ReadonlySet<string>>,
    value: string,
  ): void {
    sig.update((set) => {
      if (!set.has(value)) return set;
      const next = new Set(set);
      next.delete(value);
      return next;
    });
  }
}

/** A catalogue OAuth connector as a round-trip target, or null without a URL. */
function oauthTargetOf(connector: PtahConnector): OAuthTarget | null {
  if (!connector.url) return null;
  const scope = connector.scopes?.join(' ');
  return {
    actionId: connector.id,
    label: connector.label,
    serverUrl: connector.url,
    ...(scope ? { scope } : {}),
  };
}
