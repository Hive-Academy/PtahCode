import { parseOrigin } from '../http/origin-policy';
import {
  MESSAGE_TYPES,
  type RemoteAccessCreatePairingCodeResult,
  type RemoteAccessStatusView as View,
  type RemoteAccessPushPayloads,
  type StartupCause,
} from '@ptah-extension/shared';
import type { Clock, DesktopNotifier } from '../ports';
import { PAIRING } from '../remote-access.constants';
import type {
  PairingCancelReason,
  PairingCodeManager,
} from '../pairing/pairing-code-manager';
import type { HttpHostOptions } from '../http/http-host';

import { localTarget, manualServeCommand } from '../tailscale/tailscale-cli';

export function initialStatus(ports: View['ports']): View {
  return {
    revision: 0,
    enabled: false,
    state: 'stopped',
    mode: null,
    ports: { ...ports },
    tailscale: { state: 'unknown', version: null, consentUrl: null },
    urls: { loopback: null, tailnet: null },
    newConnectionsPaused: false,
    hostRewritten: false,
    conflict: null,
    blockedReason: null,
    funnelPort: null,
    startupCause: null,
    exposure: null,
    manual: {
      origin: null,
      exclusiveConfirmed: false,
      discovered: null,
      serveCommand: null,
    },
    storeError: null,
    removal: null,
    pairing: {
      state: 'none',
      kind: null,
      expiresAt: null,
      canceledBy: null,
      storePath: null,
    },
    pause: null,
    lastPaired: null,
    counts: { pairedDevices: 0, connectedSockets: 0 },
    notice: null,
  };
}

export function statusView(
  source: View,
  live: {
    bound: boolean;
    admitting: boolean;
    tailnet: string | null;
    counts: View['counts'];
    now: number;
  },
): View {
  const v = structuredClone(source);
  v.counts = live.counts;
  const visible = live.bound && live.admitting;
  v.urls.loopback = visible ? localTarget(v.ports.local) : null;
  v.urls.tailnet = visible && !v.hostRewritten ? live.tailnet : null;
  v.newConnectionsPaused =
    visible &&
    v.mode === 'managed' &&
    v.state === 'tailnet-available' &&
    !v.urls.tailnet;
  if (v.newConnectionsPaused) v.state = 'local-only';
  if (v.pause && v.pause.resumesAt <= live.now) v.pause = null;
  if (
    v.pairing.state === 'active' &&
    v.pairing.expiresAt !== null &&
    v.pairing.expiresAt <= live.now
  )
    v.pairing.state = 'expired';
  if (
    visible &&
    !v.conflict &&
    !v.exposure &&
    !v.hostRewritten &&
    !v.urls.tailnet &&
    !v.newConnectionsPaused
  )
    v.manual.serveCommand = manualServeCommand(v.ports.tailnet, v.ports.local);
  return v;
}
export function startupFailure(v: View, cause: StartupCause) {
  v.enabled = false;
  v.startupCause = cause;
  v.state = 'blocked';
  if (cause.kind === 'funnel') {
    v.funnelPort = cause.funnelPort;
    v.blockedReason =
      cause.target === 'ptah-port' ? 'funnel-ptah-port' : 'funnel-local-target';
  } else if (cause.kind === 'root' || cause.kind === 'store-unreadable') {
    v.blockedReason = cause.kind;
    if (cause.kind === 'store-unreadable')
      v.storeError = { kind: 'devices-unreadable', path: cause.path };
  } else if (cause.kind === 'port-in-use') v.state = 'stopped';
  else v.storeError = cause;
}
type EndReason =
  RemoteAccessPushPayloads[typeof MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED]['reason'];
export class PairingStatus {
  constructor(
    private readonly view: View,
    private readonly clock: Clock,
    private readonly desktop: DesktopNotifier,
    private readonly manager: PairingCodeManager,
    private readonly changed: () => void,
  ) {}
  expire() {
    if (
      this.view.pairing.state === 'active' &&
      this.view.pairing.expiresAt !== null &&
      this.view.pairing.expiresAt <= this.clock.now()
    )
      this.end('expired');
  }
  private end(
    reason: EndReason,
    canceledBy: View['pairing']['canceledBy'] = null,
  ) {
    if (this.view.pairing.state !== 'active') return;
    Object.assign(this.view.pairing, {
      state: canceledBy ? 'canceled' : reason,
      canceledBy,
    });
    this.desktop.notify(MESSAGE_TYPES.REMOTE_ACCESS_PAIRING_CODE_ENDED, {
      reason,
    });
    this.changed();
  }
  cancel(reason: PairingCancelReason) {
    this.manager.cancel(reason);
    this.end(
      reason === 'disable'
        ? 'disabled'
        : reason === 'trust-loss'
          ? 'trust-lost'
          : 'cancelled',
      reason === 'trust-loss' ? 'trust-lost' : reason,
    );
  }
  issue(
    url: string,
    tailnet: boolean,
    ttlSec?: number,
  ): RemoteAccessCreatePairingCodeResult {
    const authority = parseOrigin(url);
    if (!authority) return { ok: false, reason: 'not-running' };
    const kind = tailnet ? 'tailnet' : 'loopback';
    const code = this.manager.create(
      ttlSec,
      kind === 'tailnet' ? { kind, authority } : { kind },
    );
    this.view.pairing = {
      state: 'active',
      kind,
      expiresAt: code.expiresAt,
      canceledBy: null,
      storePath: null,
    };
    this.changed();
    return { ok: true, kind, url, ...code };
  }
  callbacks(): Pick<
    HttpHostOptions,
    'onPairingChanged' | 'onExchangeRejected' | 'onSaveFailed' | 'onPaired'
  > {
    return {
      onExchangeRejected: () => this.end('consumed'),
      onPairingChanged: () => {
        if (this.manager.paused)
          this.view.pause = { resumesAt: this.clock.now() + PAIRING.pauseMs };
        if (!this.manager.active && this.view.pairing.state === 'active') {
          if ((this.view.pairing.expiresAt ?? 0) <= this.clock.now())
            this.end('expired');
          else this.view.pairing.state = 'locked';
        }
        this.changed();
      },
      onSaveFailed: (path) => {
        if (!this.manager.active) {
          this.view.pairing.storePath = path;
          this.end('save-failed');
        }
      },
      onPaired: (label) => {
        this.view.lastPaired = { label };
        if (!this.manager.active) this.end('consumed');
        this.desktop.notify(MESSAGE_TYPES.REMOTE_ACCESS_DEVICE_PAIRED, {
          label,
        });
        this.changed();
      },
    };
  }
}
export function safeNotifier(
  notifier: DesktopNotifier,
  failed: () => void,
): DesktopNotifier {
  const desktop: DesktopNotifier = {
    notify: (type, payload) => {
      try {
        notifier.notify(type, payload);
      } catch {
        failed();
      }
    },
  };
  return desktop;
}
