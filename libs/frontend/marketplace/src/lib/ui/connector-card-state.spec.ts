/** Connector card state specs: the one card rule shared by every connector surface. */

import { PTAH_CONNECTORS, type PtahConnector } from '@ptah-extension/shared';

import {
  connectorCardState,
  connectorKindText,
  connectorMeta,
  connectorPillStatus,
  type ConnectorCardInput,
} from './connector-card-state';

function connectorById(id: string): PtahConnector {
  const found = PTAH_CONNECTORS.find((c) => c.id === id);
  if (!found) throw new Error(`Catalog entry '${id}' is missing`);
  return found;
}

const SENTRY = connectorById('sentry'); // oauth-dcr, devops
const GITHUB = connectorById('github'); // oauth-app

const input = (
  overrides: Partial<ConnectorCardInput> = {},
): ConnectorCardInput => ({
  status: 'not-connected',
  busy: false,
  ...overrides,
});

describe('connector card state', () => {
  it('maps connector states onto the shared status words', () => {
    expect(connectorPillStatus('connected')).toBe('connected');
    expect(connectorPillStatus('needs-auth')).toBe('needs-auth');
    expect(connectorPillStatus('error')).toBe('failed');
    expect(connectorPillStatus('not-connected')).toBeNull();
  });

  it('adds the step count to the hint of an oauth-app connector only', () => {
    const steps = GITHUB.setupSteps?.length ?? 0;
    expect(steps).toBeGreaterThan(0);
    expect(connectorKindText(GITHUB)).toBe(
      `Needs an app you create with the provider · ${steps} steps`,
    );
    expect(connectorKindText(SENTRY)).toBe('Signs in with your browser');
    expect(connectorMeta(SENTRY)).toEqual([
      'DevOps',
      'Signs in with your browser',
    ]);
  });

  it('offers Connect and no pill or status when not connected', () => {
    const state = connectorCardState(SENTRY, input());
    expect(state.pill).toBeNull();
    expect([state.canConnect, state.canAuthorize, state.canDisconnect]).toEqual(
      [true, false, false],
    );
    expect(state.hasStatus).toBe(false);
    expect(state.hasActions).toBe(true);
  });

  it('offers Disconnect with the Connected pill when connected', () => {
    const state = connectorCardState(SENTRY, input({ status: 'connected' }));
    expect(state.pill).toBe('connected');
    expect([state.canConnect, state.canAuthorize, state.canDisconnect]).toEqual(
      [false, false, true],
    );
  });

  it('offers Authorize plus the trimmed reason on error only', () => {
    const state = connectorCardState(
      SENTRY,
      input({ status: 'error', detail: ' The server reported an error. ' }),
    );
    expect(state.pill).toBe('failed');
    expect(state.canAuthorize).toBe(true);
    expect(state.detail).toBe('The server reported an error.');
    expect(
      connectorCardState(SENTRY, input({ status: 'needs-auth', detail: 'x' }))
        .detail,
    ).toBeNull();
  });

  it('locks every action while busy', () => {
    const busy = connectorCardState(SENTRY, input({ busy: true }));
    expect([busy.activity, busy.locked, busy.hasStatus]).toEqual([
      'busy',
      true,
      true,
    ]);
    const idle = connectorCardState(SENTRY, input());
    expect([idle.activity, idle.locked]).toEqual([null, false]);
  });

  it('ignores a blank error and shows a real one', () => {
    expect(connectorCardState(SENTRY, input({ error: '  ' })).error).toBeNull();
    expect(
      connectorCardState(SENTRY, input({ error: ' boom ' })).hasStatus,
    ).toBe(true);
  });
});
