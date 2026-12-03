/**
 * ConnectorActionsTracker specs — the page-side answer to Batch 6
 * follow-up 1 ("already connected" is not a failure), plus per-connector
 * error attribution on completion.
 *
 * Built on the REAL `ConnectorLinksStore` (only the RPC is mocked), so the
 * follow-up is pinned against the store's actual behaviour.
 */

import { EnvironmentInjector, createEnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ClaudeRpcService } from '@ptah-extension/core';
import {
  PTAH_CONNECTORS,
  type McpOAuthConnectedRecord,
  type McpOAuthConnectionState,
  type PtahConnector,
} from '@ptah-extension/shared';

import { ConnectorLinksStore } from '../../data/connector-links.store';
import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import { ConnectorActionsTracker } from './connector-actions';

function ok<T>(data: T) {
  return {
    success: true,
    data,
    error: undefined as string | undefined,
    isSuccess(): boolean {
      return true;
    },
  };
}

function fail(error: string) {
  return {
    success: false,
    data: undefined,
    error,
    isSuccess(): boolean {
      return false;
    },
  };
}

function connectorById(id: string): PtahConnector {
  const found = PTAH_CONNECTORS.find((c) => c.id === id);
  if (!found) throw new Error(`Catalog entry '${id}' is missing`);
  return found;
}

const SENTRY = connectorById('sentry'); // oauth-dcr
const GITHUB = connectorById('github'); // oauth-app
const LINEAR = connectorById('linear'); // oauth-dcr

const SENTRY_RECORD: McpOAuthConnectedRecord = {
  serverKey: 'oauth_sentry',
  name: 'Sentry',
  serverUrl: SENTRY.url ?? '',
  connectedAt: '2026-09-01T00:00:00.000Z',
};

describe('ConnectorActionsTracker', () => {
  let responders: Map<string, (params: unknown) => unknown>;
  let calls: string[];
  let injector: EnvironmentInjector;
  let links: ConnectorLinksStore;
  let tracker: ConnectorActionsTracker;
  let inventory: { notifyContentChanged: jest.Mock };

  const setResponder = (
    method: string,
    factory: (params: unknown) => unknown,
  ): void => {
    responders.set(method, factory);
  };
  const setSentry = (state: McpOAuthConnectionState): void => {
    setResponder('mcpDirectory:listOAuthConnected', () =>
      ok({ servers: [SENTRY_RECORD] }),
    );
    setResponder('mcpDirectory:oauthStatus', () => ok({ state }));
  };

  beforeEach(async () => {
    responders = new Map();
    calls = [];
    inventory = { notifyContentChanged: jest.fn() };
    setResponder('mcpDirectory:listOAuthConnected', () => ok({ servers: [] }));

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn((method: string, params: unknown) => {
              calls.push(method);
              const factory = responders.get(method);
              return Promise.resolve(
                factory ? factory(params) : fail(`No responder for ${method}`),
              );
            }),
          },
        },
        { provide: MarketplaceInventoryStore, useValue: inventory },
      ],
    });
    injector = createEnvironmentInjector(
      [ConnectorLinksStore, ConnectorActionsTracker],
      TestBed.inject(EnvironmentInjector),
    );
    links = injector.get(ConnectorLinksStore);
    tracker = injector.get(ConnectorActionsTracker);
    await links.ensure();
  });

  afterEach(() => {
    injector.destroy();
  });

  describe('action errors', () => {
    it('pins a failure to its connector and the place it was pressed', async () => {
      setResponder('mcpDirectory:connectOAuth', () =>
        ok({ success: false, error: 'Consent was denied' }),
      );

      const outcome = await tracker.run('connect', SENTRY, 'featured');

      expect(outcome.kind).toBe('failed');
      expect(tracker.errorFor('sentry')).toEqual({
        connectorId: 'sentry',
        message: 'Consent was denied',
        origin: 'featured',
      });
    });

    it('shows nothing for an error this page did not start', () => {
      expect(links.actionError()).toBeNull();
      expect(tracker.actionErrors()).toEqual([]);
    });

    it('attributes overlapping failures by completion, each to its own connector', async () => {
      const pending = new Map<string, (value: unknown) => void>();
      setResponder(
        'mcpDirectory:connectOAuth',
        (params) =>
          new Promise((resolve) => {
            const url = (params as { serverUrl: string }).serverUrl;
            pending.set(url, resolve);
          }),
      );
      const runA = tracker.run('connect', SENTRY, 'grid');
      const runB = tracker.run('connect', LINEAR, 'featured');

      // B fails first, then A.
      pending.get(LINEAR.url ?? '')?.(
        ok({ success: false, error: 'B failed' }),
      );
      await runB;
      expect(tracker.errorFor('linear')?.message).toBe('B failed');
      expect(tracker.errorFor('sentry')).toBeNull();

      pending.get(SENTRY.url ?? '')?.(
        ok({ success: false, error: 'A failed' }),
      );
      await runA;

      expect(tracker.errorFor('sentry')).toEqual({
        connectorId: 'sentry',
        message: 'A failed',
        origin: 'grid',
      });
      expect(tracker.errorFor('linear')).toEqual({
        connectorId: 'linear',
        message: 'B failed',
        origin: 'featured',
      });
    });

    it('clears one connector with dismissError and a new action, leaving others', async () => {
      setResponder('mcpDirectory:connectOAuth', () =>
        ok({ success: false, error: 'nope' }),
      );
      await tracker.run('connect', SENTRY, 'grid');
      await tracker.run('connect', LINEAR, 'grid');

      tracker.dismissError('sentry');
      expect(tracker.actionErrors().map((e) => e.connectorId)).toEqual([
        'linear',
      ]);

      setResponder('mcpDirectory:connectOAuth', () => ok({ success: true }));
      await tracker.run('connect', LINEAR, 'grid');
      expect(tracker.actionErrors()).toEqual([]);
    });

    it('tells the inventory its content changed after a successful connect', async () => {
      setResponder('mcpDirectory:connectOAuth', () => ok({ success: true }));

      const outcome = await tracker.run('connect', SENTRY, 'grid');

      expect(outcome.kind).toBe('done');
      expect(inventory.notifyContentChanged).toHaveBeenCalledTimes(1);
    });

    it('passes needs-setup through for an oauth-app Connect without a call', async () => {
      const before = calls.length;

      const outcome = await tracker.run('connect', GITHUB, 'grid');

      expect(outcome.kind).toBe('needs-setup');
      expect(calls.length).toBe(before);
      expect(tracker.actionErrors()).toEqual([]);
    });
  });

  describe('Batch 6 follow-up 1 — "already connected" is not a failure', () => {
    it('shows the connected state, not an error, when the connector is already connected', async () => {
      setSentry('connected');
      await links.reload();
      setResponder('mcpDirectory:connectOAuth', () =>
        ok({ success: false, error: 'Already connected' }),
      );

      const outcome = await tracker.run('authorize', SENTRY, 'grid');

      expect(outcome.kind).toBe('failed');
      expect(links.linkOf(SENTRY).status).toBe('connected');
      expect(tracker.actionErrors()).toEqual([]);
      expect(links.actionError()).toBeNull();
      expect(inventory.notifyContentChanged).toHaveBeenCalled();
    });

    it('still reports a failed Authorize when the connector is not connected', async () => {
      setSentry('expired');
      await links.reload();
      setResponder('mcpDirectory:connectOAuth', () =>
        ok({ success: false, error: 'Consent was denied' }),
      );

      await tracker.run('authorize', SENTRY, 'grid');

      expect(tracker.errorFor('sentry')?.message).toBe('Consent was denied');
    });

    it('keeps a failed Disconnect as an error even while connected', async () => {
      setSentry('connected');
      await links.reload();
      setResponder('mcpDirectory:disconnectOAuth', () =>
        ok({ success: false, error: 'Server refused' }),
      );

      await tracker.run('disconnect', SENTRY, 'detail');

      expect(tracker.errorFor('sentry')).toEqual({
        connectorId: 'sentry',
        message: 'Server refused',
        origin: 'detail',
      });
    });
  });
});
