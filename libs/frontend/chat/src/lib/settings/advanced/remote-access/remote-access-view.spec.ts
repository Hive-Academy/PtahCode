import {
  ORIGIN_ERRORS,
  deriveDisplayState,
  portInUse,
  presentStatus,
  serveCommandOf,
  showsDevicesRow,
  signOutReasonText,
  spellPairingCode,
  storePathOf,
  validateTailnetOrigin,
} from './remote-access-view';
import { makeStatus, offStatus, suspendedStatus } from './testing/remote-access-status.fixture';

describe('remote-access-view', () => {
  describe('deriveDisplayState (design 3.2, 3.3, 7.1)', () => {
    it.each([
      ['S0 off', offStatus(), 'S0'],
      ['S1 checking', makeStatus({ state: 'checking' }), 'S1'],
      ['S3 managed tailnet', makeStatus(), 'S3'],
      ['S10 only with newConnectionsPaused', makeStatus({ newConnectionsPaused: true }), 'S10'],
      ['S10 in the host shape (local-only, no tailnet URL)', suspendedStatus(), 'S10'],
      [
        'S10C wins over a pause',
        suspendedStatus({ conflict: { port: 8443 } }),
        'S10C',
      ],
      ['S5 manual tailnet', makeStatus({ mode: 'manual' }), 'S5'],
      ['S2 managed setup pending', makeStatus({ state: 'local-only', mode: 'managed' }), 'S2'],
      ['S2F setup ended without authority', makeStatus({ state: 'local-only', mode: null }), 'S2F'],
      [
        'S4 not installed',
        makeStatus({
          state: 'local-only',
          mode: null,
          tailscale: { state: 'not-installed', version: null, consentUrl: null },
        }),
        'S4',
      ],
      [
        'S6 permission denied',
        makeStatus({
          state: 'local-only',
          mode: null,
          tailscale: { state: 'permission-denied', version: null, consentUrl: null },
        }),
        'S6',
      ],
      [
        'S4M discovered mapping',
        makeStatus({
          state: 'local-only',
          mode: null,
          manual: { origin: null, exclusiveConfirmed: false, discovered: { port: 8443 }, serveCommand: null },
        }),
        'S4M',
      ],
      ['S10C conflict', makeStatus({ state: 'local-only', conflict: { port: 8443 } }), 'S10C'],
      ['S8 exposure', makeStatus({ state: 'exposure-unresolved' }), 'S8'],
      [
        'S8-off exposure while off',
        offStatus({ exposure: { tailnetPort: 8443, localPort: 51901, whileOff: true } }),
        'S8-off',
      ],
      ['S9A funnel on port', makeStatus({ state: 'blocked', blockedReason: 'funnel-ptah-port' }), 'S9A'],
      [
        'S9B funnel elsewhere',
        makeStatus({ state: 'blocked', blockedReason: 'funnel-local-target', funnelPort: 443 }),
        'S9B',
      ],
      [
        'S9AB funnel port unknown',
        makeStatus({ state: 'blocked', blockedReason: 'funnel-local-target', funnelPort: null }),
        'S9AB',
      ],
      ['S9C root', makeStatus({ state: 'blocked', blockedReason: 'root' }), 'S9C'],
      ['S15A store unreadable', makeStatus({ state: 'blocked', blockedReason: 'store-unreadable' }), 'S15A'],
      ['S1 blocked with no cause yet', makeStatus({ state: 'blocked' }), 'S1'],
      [
        'S15B sign-out not saved',
        offStatus({ storeError: { kind: 'signout-not-saved', path: '/x/devices.json' } }),
        'S15B',
      ],
      [
        'S15C both saves failed',
        offStatus({
          storeError: {
            kind: 'signout-and-settings-not-saved',
            devicesPath: '/x/devices.json',
            settingsPath: '/x/settings.json',
          },
        }),
        'S15C',
      ],
      [
        'S15U uploads root could not be wiped',
        offStatus({ storeError: { kind: 'uploads-unreadable', path: '/x/uploads' } }),
        'S15U',
      ],
    ])('%s', (_name, status, expected) => {
      expect(deriveDisplayState(status, null)).toBe(expected);
    });

    it('routes S15U from the startup cause too, distinct from S15S, and keeps the uploads path', () => {
      const blocked = makeStatus({ state: 'blocked' });
      expect(
        deriveDisplayState(blocked, { kind: 'uploads-unreadable', path: '/x/uploads' }),
      ).toBe('S15U');
      const status = offStatus({ storeError: { kind: 'uploads-unreadable', path: '/x/uploads' } });
      expect(deriveDisplayState(status, null)).not.toBe('S15S');
      expect(storePathOf(status, null)).toBe('/x/uploads');
    });

    it('routes a blocked status by the startup cause when the reason field is absent', () => {
      const blocked = makeStatus({ state: 'blocked' });
      expect(
        deriveDisplayState({ ...blocked, startupCause: { kind: 'root' } }, null),
      ).toBe('S9C');
      expect(
        deriveDisplayState(blocked, { kind: 'funnel', funnelPort: null, target: 'local-target' }),
      ).toBe('S9AB');
      expect(
        deriveDisplayState(blocked, { kind: 'store-unreadable', path: '/x/devices.json' }),
      ).toBe('S15A');
    });

    it('shows S11 with the configured local port, from the enable result or the startup cause', () => {
      const off = offStatus();
      expect(deriveDisplayState(off, { kind: 'port-in-use', port: 51901 })).toBe('S11');
      expect(portInUse(off, { kind: 'port-in-use', port: 51999 })).toBe(51999);
      expect(portInUse(off, null)).toBe(51901);
    });
  });

  it('maps "Suspended" only from newConnectionsPaused, never from timestamps (DS-5, DS-6)', () => {
    expect(presentStatus('S10', makeStatus()).badge?.label).toBe('Suspended');
    expect(presentStatus('S3', makeStatus()).badge?.label).toBe('Available on your tailnet');
  });

  it('keeps the Devices row away from off, blocked and store-error states', () => {
    for (const state of ['S0', 'S1', 'S8-off', 'S9A', 'S9C', 'S11', 'S15A', 'S15C'] as const) {
      expect(showsDevicesRow(state)).toBe(false);
    }
    for (const state of ['S2', 'S3', 'S4', 'S5', 'S8', 'S10', 'S10C'] as const) {
      expect(showsDevicesRow(state)).toBe(true);
    }
  });

  it('builds the serve command from the configured ports', () => {
    expect(serveCommandOf(makeStatus())).toBe(
      'tailscale serve --bg --https=8443 http://127.0.0.1:51901',
    );
  });

  it('names the sign-out reasons with the instance ports, and none for the manual sign-out', () => {
    const status = makeStatus({ ports: { local: 51999, tailnet: 47812 } });
    expect(signOutReasonText('foreign-handler', status)).toBe(
      'something else is serving on port 47812',
    );
    expect(signOutReasonText('port-held', status)).toBe(
      'port 51999 is in use by another program',
    );
    expect(signOutReasonText('manual', status)).toBeNull();
  });

  it('spells the pairing code for screen readers', () => {
    expect(spellPairingCode('7K3M-Q9XD')).toBe('Pairing code 7 K 3 M dash Q 9 X D');
  });

  describe('validateTailnetOrigin (design 3.4, R-P1-29)', () => {
    it.each([
      ['http://my-laptop.tail1234.ts.net:8443', ORIGIN_ERRORS.scheme],
      ['https://user@my-laptop.tail1234.ts.net:8443', ORIGIN_ERRORS.userInfo],
      ['https://100.64.0.1:8443', ORIGIN_ERRORS.ip],
      ['https://127.1:8443', ORIGIN_ERRORS.ip],
      ['https://2130706433', ORIGIN_ERRORS.ip],
      ['https://0x7f.1', ORIGIN_ERRORS.ip],
      ['https://[::1]:8443', ORIGIN_ERRORS.ip],
      ['https://My-Laptop.tail1234.ts.net', ORIGIN_ERRORS.uppercase],
      ['https://my-laptop.tail1234.ts.net.', ORIGIN_ERRORS.trailingDot],
      ['https://localhost:8443', ORIGIN_ERRORS.labels],
      ['https://my_laptop.ts.net', ORIGIN_ERRORS.labels],
      ['https://my-laptop.tail1234.ts.net:8443/', ORIGIN_ERRORS.path],
      ['https://my-laptop.tail1234.ts.net:8443/x?y#z', ORIGIN_ERRORS.path],
      ['https://my-laptop.tail1234.ts.net:0', ORIGIN_ERRORS.port],
      ['https://my-laptop.tail1234.ts.net:65536', ORIGIN_ERRORS.port],
      ['https://my-laptop.tail1234.ts.net:', ORIGIN_ERRORS.port],
    ])('refuses %s', (raw, error) => {
      expect(validateTailnetOrigin(raw)).toEqual({ ok: false, error });
    });

    it('accepts a valid origin and keeps its port', () => {
      expect(validateTailnetOrigin(' https://my-laptop.tail1234.ts.net:8443 ')).toEqual({
        ok: true,
        origin: 'https://my-laptop.tail1234.ts.net:8443',
        host: 'my-laptop.tail1234.ts.net',
        port: 8443,
      });
    });

    it('shows port 443 without the port (canonical form)', () => {
      const explicit = validateTailnetOrigin('https://my-laptop.tail1234.ts.net:443');
      const implicit = validateTailnetOrigin('https://my-laptop.tail1234.ts.net');
      expect(explicit).toEqual(implicit);
      expect(explicit.ok && explicit.origin).toBe('https://my-laptop.tail1234.ts.net');
    });
  });
});
