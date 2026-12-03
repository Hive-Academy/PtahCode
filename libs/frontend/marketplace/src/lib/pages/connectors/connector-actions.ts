import {
  Injectable,
  computed,
  inject,
  signal,
  type Signal,
} from '@angular/core';
import type { PtahConnector } from '@ptah-extension/shared';

import {
  ConnectorLinksStore,
  type ConnectorActionOutcome,
} from '../../data/connector-links.store';
import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import type { ConnectorCardAction } from '../../ui/connector-card-state';
import type {
  ConnectorActionOrigin,
  TrackedActionError,
} from './connector-cards';

/**
 * ConnectorActionsTracker — the Connectors page's view of the actions it
 * runs on `ConnectorLinksStore`.
 *
 * The store keeps one global `actionError` string; a page needs more than
 * that, so this collaborator adds two things without growing the store:
 *
 * - **Errors attributed on completion, per connector.** Each `run()` records
 *   its OWN outcome's error under its own connector id when it settles, so
 *   two overlapping actions on different connectors can never swap messages
 *   (the store's single `actionError` reflects whichever finished last).
 *   A connector's error clears when a new action starts on it or it is
 *   dismissed; other connectors' errors are untouched ({@link actionErrors}).
 * - **"Already connected" is not a failure** (Batch 6 follow-up 1). When a
 *   Connect or Authorize "fails" but the store already shows the connector
 *   `connected` (a re-read landed meanwhile), no error is recorded and the
 *   card shows the connected state.
 *
 * Successful actions also tell the inventory store its content changed, so a
 * loaded installed-servers list picks up the new connection (idle slices stay
 * idle; no RPC on a Connectors-only visit).
 *
 * Provided by `ConnectorsPageComponent`, so the connector detail rendered in
 * the page's outlet shares it with the grid.
 */
// eslint-disable-next-line @angular-eslint/use-injectable-provided-in -- page-scoped, provided by ConnectorsPageComponent; see the class note.
@Injectable()
export class ConnectorActionsTracker {
  private readonly links = inject(ConnectorLinksStore);
  private readonly inventory = inject(MarketplaceInventoryStore);

  private readonly _errors = signal<ReadonlyMap<string, TrackedActionError>>(
    new Map(),
  );

  /** Every connector's last failed action, oldest first. */
  public readonly actionErrors: Signal<readonly TrackedActionError[]> =
    computed(() => [...this._errors().values()]);

  /** This connector's last failed action, or null. */
  public errorFor(connectorId: string): TrackedActionError | null {
    return this._errors().get(connectorId) ?? null;
  }

  /**
   * Run one card action. Resolves with the store's outcome; `needs-setup`
   * (an `oauth-app` Connect) is for the caller to act on — the page opens
   * the connector's detail, where the setup form lives.
   */
  public async run(
    action: ConnectorCardAction,
    connector: PtahConnector,
    origin: ConnectorActionOrigin,
  ): Promise<ConnectorActionOutcome> {
    this.clearError(connector.id);

    const outcome = await this.dispatch(action, connector);
    switch (outcome.kind) {
      case 'done':
        this.inventory.notifyContentChanged();
        break;
      case 'failed':
        if (
          action !== 'disconnect' &&
          this.links.linkOf(connector).status === 'connected'
        ) {
          // Already connected: the store's re-read settled it. Not an error.
          this.links.dismissActionError();
          this.inventory.notifyContentChanged();
        } else {
          this.recordError(connector.id, outcome.error, origin);
        }
        break;
      default:
        break;
    }
    return outcome;
  }

  public dismissError(connectorId: string): void {
    this.clearError(connectorId);
    this.links.dismissActionError();
  }

  private dispatch(
    action: ConnectorCardAction,
    connector: PtahConnector,
  ): Promise<ConnectorActionOutcome> {
    switch (action) {
      case 'connect':
        return this.links.connect(connector);
      case 'authorize':
        return this.links.authorize(connector);
      case 'disconnect':
        return this.links.disconnect(connector);
    }
  }

  private recordError(
    connectorId: string,
    message: string,
    origin: ConnectorActionOrigin,
  ): void {
    const text = message.trim();
    if (text.length === 0) return;
    this._errors.update((errors) => {
      const next = new Map(errors);
      next.delete(connectorId);
      next.set(connectorId, { connectorId, message: text, origin });
      return next;
    });
  }

  private clearError(connectorId: string): void {
    this._errors.update((errors) => {
      if (!errors.has(connectorId)) return errors;
      const next = new Map(errors);
      next.delete(connectorId);
      return next;
    });
  }
}
