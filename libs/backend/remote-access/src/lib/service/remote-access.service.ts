import { clientIdReference } from '@ptah-extension/rpc-handlers';
import {
  type RemoteAccessStatusView as View,
  type RemoteAccessEnableResult,
  type RemoteAccessSignOutResult,
  type RemoteAccessSetManualOriginParams,
  type RemoteAccessSetManualOriginResult,
  type RemoteAccessCreatePairingCodeResult,
  type RemoteAccessConfirmManualMappingTargetParams,
  type SignOutReason,
  type StartupCause,
} from '@ptah-extension/shared';
import { StoreQueue } from '../atomic-file';
import { HttpHost, type HttpHostOptions } from '../http/http-host';
import { AllowedAuthorities } from '../http/origin-policy';
import { createRemoteLog, type RemoteLog } from '../log';
import { PairingCodeManager } from '../pairing/pairing-code-manager';
import type {
  RemoteAccessPlatform,
  RemoteRendererGateway,
  DesktopNotifier,
} from '../ports';
import {
  REMOTE_ACCESS_PORTS,
  SERVE_HOST_HEADER,
  REMOTE_CLOSE,
  EXPOSURE,
} from '../remote-access.constants';
import { DeviceStore } from '../store/device-store';
import { RemoteAccessSettingsStore } from '../store/remote-access-settings-store';
import { RemoteUploadStore } from '../store/remote-upload-store';
import type { ExposureReport } from '../tailscale/serve-config';
import { findTailscale, type TailscaleCli } from '../tailscale/tailscale-cli';
import { RemoteClientHub } from '../ws/remote-client-hub';
import { AdmissionControl } from './admission-control';
import {
  ExposureController,
  ExposureMonitor,
  sameListener,
  type Check,
} from './exposure-monitor';
import {
  safeNotifier,
  initialStatus,
  statusView,
  startupFailure,
  PairingStatus,
} from './remote-access-status';
import { StatusPublisher } from './status-publisher';

export interface RemoteAccessShutdown {
  hasShutdownWork(): boolean;
  shutdown(options: { budgetMs: number }): Promise<void>;
  closeNow(): void;
}
export interface RemoteAccessOptions {
  platform: RemoteAccessPlatform;
  gateway: RemoteRendererGateway;
  notifier: DesktopNotifier;
  appVersion?: string;
  writeLog?: (line: string) => void;
  detectCli?: () => Promise<TailscaleCli | null>;
  serveHostHeader?: typeof SERVE_HOST_HEADER;
  testPort?: 0;
}
/**
 * The message-bound part of the upload store that the renderer gateway drives
 * (R7). Reservation, publish, abort and the lifecycle stay with the service
 * and the RT-06 endpoint.
 */
export type RemoteUploadClaims = Pick<
  RemoteUploadStore,
  | 'root'
  | 'deviceRef'
  | 'claimMessage'
  | 'releaseImages'
  | 'releaseClaim'
  | 'admit'
  | 'observeDispatch'
  | 'observeTurnState'
  | 'observeQueueState'
  | 'observeTurnFailed'
  | 'observeEnvelopeTerminal'
  | 'observeEnvelopeReopened'
  | 'useLivenessProbe'
  | 'resolveUploadPath'
>;
export function createRemoteAccessService(options: RemoteAccessOptions) {
  return new RemoteAccessService(options);
}

export class RemoteAccessService implements RemoteAccessShutdown {
  readonly hub: RemoteClientHub;
  private readonly settings: RemoteAccessSettingsStore;
  private readonly devices: DeviceStore;
  private readonly uploads: RemoteUploadStore;
  private readonly admission: AdmissionControl;
  private readonly manager: PairingCodeManager;
  private readonly exposure: ExposureController;
  private readonly pairing: PairingStatus;
  private readonly monitor: ExposureMonitor;
  private readonly publisher: StatusPublisher;
  private readonly log: RemoteLog;
  private readonly queue = new StoreQueue();
  private readonly view: View;
  private readonly configured: View['ports'];

  private allowed: AllowedAuthorities;
  private host?: HttpHost;
  private resume?: { dispose(): void };
  private closing = Promise.resolve();
  private funnelStopLatched = false;
  private funnelStop?: Promise<void>;
  private quitting = false;
  private lifecycle = 0;
  private loaded?: Promise<void>;
  private uploadsStarted?: Promise<void>;
  private get clock() {
    return this.options.platform.clock;
  }
  private get bound() {
    return !!this.host?.isAccepting(this.host.listenerInstanceId);
  }
  private get listener() {
    return {
      localPort: this.view.ports.local,
      tailnetPort: this.view.ports.tailnet,
      listenerInstanceId: this.host?.listenerInstanceId ?? null,
    };
  }
  get uploadClaims(): RemoteUploadClaims {
    return this.uploads;
  }
  constructor(private readonly options: RemoteAccessOptions) {
    const { platform } = options;
    if (options.testPort !== undefined && process.env['NODE_ENV'] !== 'test')
      throw Error('Fixed port required');
    this.configured =
      REMOTE_ACCESS_PORTS[platform.isDevInstance ? 'dev' : 'packaged'];
    this.view = initialStatus(this.configured);
    this.log = createRemoteLog((line) => {
      try {
        (options.writeLog ?? console.info)(line);
      } catch {
        // degradation-audit: optional-capability - logging must not interrupt revocation.
      }
    }, clientIdReference);
    const desktop = safeNotifier(options.notifier, () =>
      this.log.event('notification-failed'),
    );
    this.publisher = new StatusPublisher(this.clock, desktop, () =>
      this.getStatus(),
    );
    this.settings = new RemoteAccessSettingsStore(platform.userDataDir);
    this.devices = new DeviceStore(
      platform.userDataDir,
      this.clock,
      () => this.admission.canAdmit(),
      undefined,
      (id) => this.hub.closeDevice(id),
    );
    this.uploads = new RemoteUploadStore(
      platform.userDataDir,
      this.clock,
      this.log,
    );
    this.manager = new PairingCodeManager(this.clock);
    this.pairing = new PairingStatus(
      this.view,
      this.clock,
      desktop,
      this.manager,
      () => this.changed(),
    );
    this.allowed = new AllowedAuthorities(this.configured.local, this.clock);
    this.hub = new RemoteClientHub(this.clock, this.devices, this.log, () =>
      this.changed(),
    );
    this.admission = new AdmissionControl({
      closeAll: (code, reason) => this.hub.closeAll(code, reason),
      cancelCode: (reason) => this.pairing.cancel(reason),
      allowlist: {
        suspend: (withdraw) => {
          this.allowed.suspend(withdraw);
          if (withdraw) this.exposure.tailnet = null;
        },
        restoreAfterManualSignOut: () => {
          if (this.bound && !this.funnelStopLatched)
            this.allowed.restoreAfterManualSignOut();
        },
      },
      stopAccepting: () => this.stop(),
      bumpEpoch: async (reason) => {
        // Every reason signs out every device. revokeAll() bumps the upload
        // generations synchronously, before the trust write starts, so no
        // in-flight upload publishes for a signed-out device. A store this
        // process never started knows no upload of an earlier process, so the
        // sign-out starts it now: start() wipes the whole uploads root. When
        // another caller already started that wipe, startUploads() returns the
        // same in-flight promise, and the sign-out waits for it too.
        // degradation-audit: reported - start() logs upload-remove-failed and
        // startUploads() forgets the failure, so the next preflight retries the
        // wipe and refuses to bind; the sign-out itself must not fail on it.
        const wipe = this.startUploads().catch(() => undefined);
        await Promise.all([
          wipe,
          this.uploads.revokeAll(),
          this.revokeTrust(reason),
        ]);
        this.view.notice = {
          kind: 'devices-signed-out',
          reason,
          at: this.clock.now(),
        };
        this.log.event('signed-out', { reason });
      },
      fallback: (reason) => this.fallback(reason),
    });
    this.monitor = new ExposureMonitor(
      this.clock,
      options.detectCli ??
        (() => findTailscale({ platform: platform.osPlatform })),
      () => this.checkExposure(),
      () => this.log.event('monitor-failed'),
    );
    this.exposure = new ExposureController({
      view: this.view,
      settings: this.settings,
      devices: this.devices,
      admission: this.admission,
      monitor: this.monitor,
      log: this.log,
      serveHostHeader: options.serveHostHeader,
      appVersion: options.appVersion,
      isDevInstance: platform.isDevInstance,
      isRoot: () => platform.isRoot(),
      clock: this.clock,
      allowed: () => this.allowed,
      listener: () => this.listener,
      bound: () => this.bound,
      observeFunnel: (report) => this.observeFunnel(report),
      funnelStop: () => this.funnelStop,
      changed: () => this.changed(),
      settingsError: () => this.settingsError(),
    });
  }
  getStatus(): View {
    return statusView(this.view, {
      now: this.clock.now(),
      bound: this.bound,
      admitting:
        this.admission.canAdmit() && !this.settings.current.pendingSignOut,
      tailnet:
        this.exposure.tailnet &&
        this.allowed.matchHost(this.exposure.tailnet.slice(8))
          ? this.exposure.tailnet
          : null,
      counts: {
        connectedSockets: this.hub.count,
        pairedDevices: this.devices.liveRecordCount(),
      },
    });
  }
  private changed() {
    this.view.revision++;
    this.publisher.change(!this.bound);
  }
  private load() {
    return (this.loaded ??= Promise.all([
      this.settings.load(),
      this.devices.load(),
    ]).then(() => {
      this.exposure.syncManual();
    }));
  }
  start() {
    return this.queue.run(() => this.preflight(false));
  }
  enable() {
    return this.queue.run(() => this.preflight(true));
  }
  private async preflight(
    explicit: boolean,
  ): Promise<RemoteAccessEnableResult> {
    const cycle = this.lifecycle;
    await this.load();
    if (this.bound) return { ok: true };
    const current = () => !this.quitting && cycle === this.lifecycle;
    const failed = (): RemoteAccessEnableResult => ({
      ok: false,
      cause: this.view.startupCause ?? {
        kind: 'settings-unreadable',
        path: this.settings.path,
      },
    });
    if (!current() || this.admission.denyAll) return failed();
    const saved = this.settings.current;
    const classification = this.settings.classify(this.devices);
    const implicit = classification === 'trust-metadata-lost';
    if (!explicit && !saved.enabled) {
      if (classification === 'blocked')
        return this.fail({ kind: 'store-unreadable', path: this.devices.path });
      if (classification === 'settings-unreadable' || implicit)
        return this.fail({
          kind: 'settings-unreadable',
          path: this.settings.path,
        });
      if (
        saved.ownership &&
        !saved.pendingSignOut &&
        !this.options.platform.isRoot()
      )
        await this.exposure.cleanup();
      this.changed();
      return { ok: true };
    }
    Object.assign(this.view, initialStatus(this.configured), {
      revision: this.view.revision,
      state: 'checking',
      enabled: saved.enabled,
    });
    this.exposure.syncManual();
    this.changed();
    if (this.options.platform.isRoot())
      return this.fail({ kind: 'root' }, false, false);
    if (classification === 'blocked')
      return this.fail(
        { kind: 'store-unreadable', path: this.devices.path },
        saved.enabled,
      );
    try {
      if (implicit || saved.pendingSignOut) {
        if (
          (await this.admission.revoke(
            implicit ? 'trust-metadata-lost' : 'pending-marker',
          )) === 'failed'
        )
          return failed();
        if (!current()) return failed();
        await this.settings.update(
          {
            enabled: false,
            pendingSignOut: null,
            ...(implicit
              ? {
                  lastVerifiedAuthority: null,
                  manualOrigin: null,
                  manualWithdrawal: null,
                }
              : {}),
          },
          { replaceUnreadable: true },
        );
        this.exposure.syncManual();
      } else if (classification === 'settings-unreadable')
        await this.settings.update(
          { enabled: false },
          { replaceUnreadable: true },
        );
    } catch {
      // degradation-audit: reported - surface the settings failure during startup.
      return this.fail(
        { kind: 'settings-unreadable', path: this.settings.path },
        false,
        saved.enabled,
      );
    }
    if (!current()) return failed();
    // Service start wipes the uploads root once, before the first listener.
    // A later rebind keeps the uploads that running turns still reference.
    // `uploads-unreadable` carries the uploads root, a directory, not a
    // settings file: S15U asks the user to clean or fix its permissions and
    // turn remote access on again, instead of S15S's "fix this file" text.
    try {
      await this.startUploads();
    } catch {
      // degradation-audit: reported - block startup with the upload store error.
      return this.fail({
        kind: 'uploads-unreadable',
        path: this.uploads.root,
      });
    }
    if (!current()) return failed();
    this.allowed = new AllowedAuthorities(this.configured.local, this.clock);
    const hostOptions = this.hostOptions();
    const host = (this.host = new HttpHost(hostOptions));
    await this.devices
      .revokeStaleLoopback(host.listenerInstanceId)
      .catch(() => this.log.event('loopback-cleanup-failed'));
    if (!current()) return failed();
    try {
      const generation = this.admission.generation;
      const inspection = await this.monitor.read(true);
      const report = this.exposure.report(inspection.snapshot);
      if (!current()) return failed();
      if (report.funnel.kind === 'funnel')
        return this.fail(report.funnel, saved.enabled);
      if (!this.admission.isCurrent(generation))
        return this.fail(
          { kind: 'signout-not-saved', path: this.devices.path },
          saved.enabled,
        );

      const loss = await this.exposure.assess(
        inspection.snapshot,
        report,
        true,
      );
      if (!current() || this.admission.denyAll) return failed();
      try {
        const port = await host.listen(
          this.options.testPort ?? this.configured.local,
        );
        if (!current()) {
          await host.stopAccepting();
          return failed();
        }
        if (port !== this.configured.local) {
          this.view.ports.local = port;
          hostOptions.allowed = this.allowed = new AllowedAuthorities(
            port,
            this.clock,
          );
        }
      } catch {
        // degradation-audit: reported - surface the bind failure and clean up exposure.
        const held =
          !!saved.ownership ||
          report.configured.kind === 'owned' ||
          report.configured.kind === 'manual' ||
          !!report.discovered;
        const result = await this.fail(
          { kind: 'port-in-use', port: this.configured.local },
          held || saved.enabled,
        );
        if (!this.admission.denyAll) await this.exposure.cleanup();
        return result;
      }
      this.funnelStopLatched = false;
      this.funnelStop = undefined;
      if (!this.view.exposure) this.view.state = 'local-only';
      if (!loss) {
        if (this.admission.isCurrent(generation))
          await this.exposure.activate(inspection, report, true);
        else await this.exposure.refresh(true);
      }
      if (this.funnelStop) await this.funnelStop;
      if (!current() || !this.bound || this.admission.denyAll) return failed();
      await this.settings.update({ enabled: true });
      if (!current() || !this.bound) return failed();
      this.view.enabled = true;
      this.resume = this.options.platform.onSystemResume(() =>
        this.hub.onSystemResume(),
      );
      this.monitor.start();
      this.log.event('enabled', { state: this.view.state });
      this.changed();
      return { ok: true };
    } catch {
      // degradation-audit: reported - fail startup if the current settings cannot be applied.
      if (!current()) return failed();
      return this.fail(
        { kind: 'settings-unreadable', path: this.settings.path },
        saved.enabled || this.bound,
      );
    }
  }
  private async fail(
    cause: StartupCause,
    revoke = false,
    saveOff = revoke,
  ): Promise<RemoteAccessEnableResult> {
    this.stop();
    startupFailure(this.view, cause);
    if (revoke && this.devices.health === 'ok') {
      const result = await this.admission.revoke(
        cause.kind === 'port-in-use' ? 'port-held' : 'remote-access-off',
      );
      if (result === 'failed')
        return { ok: false, cause: this.view.startupCause ?? cause };
    }
    if (saveOff)
      await this.settings
        .update({
          enabled: false,
          ...(this.devices.health === 'unreadable'
            ? {
                pendingSignOut: {
                  reason: 'remote-access-off' as const,
                  since: this.clock.now(),
                },
              }
            : {}),
        })
        .catch(() => this.settingsError());
    this.changed();
    return { ok: false, cause };
  }
  /**
   * Starts the upload store once per process. A failed root wipe is not cached:
   * the next caller starts the store again instead of replaying the rejection.
   */
  private startUploads(): Promise<void> {
    return (this.uploadsStarted ??= this.uploads.start().catch((error) => {
      this.uploadsStarted = undefined;
      throw error;
    }));
  }
  private revokeTrust(reason: SignOutReason): Promise<void> {
    if (reason === 'store-reset') return this.devices.resetUnreadable();
    if (reason === 'manual-origin-changed')
      return this.exposure.withdrawManual();
    return this.devices.bumpEpoch(reason);
  }
  private settingsError() {
    this.view.storeError = {
      kind: 'settings-unreadable',
      path: this.settings.path,
    };
  }
  private async fallback(reason: SignOutReason) {
    this.lifecycle++;
    this.stop();
    this.hub.closeAll(REMOTE_CLOSE.UNAUTHORIZED, 'revoked');
    this.pairing.cancel('disable');
    const error = {
      kind: 'signout-not-saved',
      path: this.devices.path,
    } as const;
    Object.assign(this.view, {
      enabled: false,
      state: 'blocked',
      startupCause: error,
      storeError: error,
    });
    try {
      await this.settings.update(
        {
          enabled: false,
          pendingSignOut: { reason, since: this.clock.now() },
          ...(reason === 'manual-origin-changed' ? { manualOrigin: null } : {}),
        },
        { replaceUnreadable: true },
      );
    } catch {
      // degradation-audit: reported - expose both sign-out and settings failures.
      this.view.storeError = {
        kind: 'signout-and-settings-not-saved',
        devicesPath: this.devices.path,
        settingsPath: this.settings.path,
      };
    }
    this.changed();
  }
  private stop() {
    this.monitor.stop();
    this.resume?.dispose();
    this.resume = undefined;
    this.allowed.suspend(true);
    this.exposure.tailnet = null;
    if (this.host) {
      this.closing = this.host.stopAccepting();
      this.host = undefined;
    }
  }
  private observeFunnel(report: ExposureReport) {
    if (
      !this.host ||
      !sameListener(report, this.listener) ||
      report.funnel.kind !== 'funnel' ||
      this.funnelStopLatched
    )
      return;
    this.funnelStopLatched = true;
    this.lifecycle++;
    this.hub.closeAll(REMOTE_CLOSE.DISABLED, 'funnel');
    this.funnelStop = this.fail(report.funnel, true).then(() => undefined);
  }
  async checkExposure() {
    await this.queue.run(async () => {
      if (!this.bound) return;
      try {
        this.pairing.expire();
        await this.exposure.refresh();
      } catch {
        // degradation-audit: reported - log the failed exposure check.
        this.log.event('exposure-check-failed');
      } finally {
        this.changed();
      }
    });
  }
  private signOutResult(saved: boolean): RemoteAccessSignOutResult {
    this.changed();
    return saved && !this.admission.denyAll
      ? { ok: true }
      : {
          ok: false,
          cause:
            this.view.storeError?.kind === 'signout-and-settings-not-saved'
              ? 'signout-and-settings-not-saved'
              : 'signout-not-saved',
        };
  }
  private async refuseRootSignOut(): Promise<RemoteAccessSignOutResult> {
    // The sign-out RPC reports persistence only. Publish the cause in status.
    await this.fail({ kind: 'root' }, false, false);
    return this.signOutResult(false);
  }
  async signOutAllDevices({
    resetUnreadableStore = false,
  }: {
    resetUnreadableStore?: boolean;
  } = {}): Promise<RemoteAccessSignOutResult> {
    if (this.options.platform.isRoot()) return this.refuseRootSignOut();
    if (!this.bound) await this.load();
    const reset = this.devices.health === 'unreadable';
    if (reset && !resetUnreadableStore) return this.signOutResult(false);
    const saved =
      (await this.admission.revoke(reset ? 'store-reset' : 'manual')) ===
      'saved';
    if (reset && saved) {
      this.view.storeError = null;
      this.view.startupCause = null;
      this.view.blockedReason = null;
      this.view.state = 'stopped';
    }
    return this.signOutResult(saved);
  }
  disable(): Promise<RemoteAccessSignOutResult> {
    if (this.options.platform.isRoot()) return this.refuseRootSignOut();
    this.lifecycle++;
    if (this.host && !this.bound && !this.view.enabled) this.stop();
    const bump =
      this.bound || this.view.enabled
        ? this.admission.revoke('remote-access-off', { disable: true })
        : null;
    return this.queue.run(async () => {
      await this.load();
      const pending =
        bump ??
        (this.settings.current.enabled
          ? this.admission.revoke('remote-access-off', { disable: true })
          : null);
      await this.closing;
      if ((await pending) === 'failed' || this.admission.denyAll)
        return this.signOutResult(false);
      this.view.enabled = false;
      this.view.state = 'stopped';
      this.view.startupCause = null;
      this.view.blockedReason = null;
      this.view.funnelPort = null;
      this.view.mode = null;
      if (pending) {
        await this.exposure.cleanup();
        try {
          await this.settings.update({ enabled: false });
        } catch {
          // degradation-audit: reported - report failure to persist the disabled state.
          this.settingsError();
          return this.signOutResult(false);
        }
      }
      return this.signOutResult(true);
    });
  }
  hasShutdownWork() {
    return !!(
      this.host ||
      this.settings.current.ownership ||
      this.admission.pending
    );
  }
  closeNow() {
    this.quitting = true;
    this.lifecycle++;
    this.publisher.dispose();
    this.hub.closeAll(REMOTE_CLOSE.DISABLED, 'quit');
    this.stop();
    this.uploads.stop();
    this.pairing.cancel('restart');
  }
  async shutdown({ budgetMs }: { budgetMs: number }) {
    const clean = !!this.host;
    this.closeNow();
    if (!clean && !this.admission.pending) return this.closing;
    let timeout: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.all([
          this.closing,
          this.admission.settled(budgetMs),
          // Queued store writes (last-seen saves, expiry and revocation saves) settle before quit returns.
          this.devices.drain(),
          this.settings.drain(),
          clean ? this.queue.run(() => this.exposure.cleanup()) : undefined,
        ]),
        new Promise<void>((resolve) => {
          timeout = this.clock.setTimeout(
            resolve,
            Math.min(budgetMs, EXPOSURE.quitRemovalBudgetMs),
          );
        }),
      ]);
    } finally {
      if (timeout) this.clock.clearTimeout(timeout);
    }
  }

  setManualOrigin(
    params: RemoteAccessSetManualOriginParams,
  ): Promise<RemoteAccessSetManualOriginResult> {
    return this.queue.run(() => this.exposure.setManualOrigin(params));
  }
  recheckManualMapping() {
    return this.queue.run(() => this.exposure.recheckManualMapping());
  }
  confirmManualMappingTarget(
    params: RemoteAccessConfirmManualMappingTargetParams,
  ) {
    return this.exposure.manualMapping.confirm(params);
  }
  createPairingCode({
    ttlSec,
    scope,
  }: {
    ttlSec?: number;
    scope?: 'loopback' | 'tailnet';
  } = {}): Promise<RemoteAccessCreatePairingCodeResult> {
    // Retire the previous code synchronously, before queuing the exposure check.
    if (this.manager.active) this.pairing.cancel('replaced');
    const generation = this.admission.generation;
    const codeGeneration = this.manager.generation;
    const pending = { ok: false, reason: 'revocation-pending' } as const;
    if (this.admission.pending) return Promise.resolve(pending);
    return this.queue.run(
      async (): Promise<RemoteAccessCreatePairingCodeResult> => {
        if (this.devices.health === 'unreadable')
          return { ok: false, reason: 'store-unreadable' };
        if (!this.bound || !this.view.enabled || this.admission.denyAll)
          return { ok: false, reason: 'not-running' };
        // Checked after not-running/denyAll: a failed revoke can leave a stale
        // live record while admission is closed, and "not-running" is the
        // real cause the user needs to see, not "already paired."
        if (this.devices.hasBlockingDevice())
          return { ok: false, reason: 'already-paired' };
        if (!this.admission.isCurrent(generation)) return pending;
        if (this.manager.paused) return { ok: false, reason: 'paused' };
        const status = this.getStatus();
        // No explicit scope: keep the historical default, a tailnet code
        // whenever a tailnet address exists. Callers that care pass `scope`.
        const tailnet =
          scope === undefined ? !!status.urls.tailnet : scope === 'tailnet';
        const url = tailnet ? status.urls.tailnet : status.urls.loopback;
        if (!url) return pending;
        if (tailnet) {
          let check: Check;
          try {
            check = await this.exposure.refresh();
          } catch {
            // degradation-audit: reported - refuse pairing when exposure is unknown.
            check = 'check-unknown';
          }
          this.changed();
          if (check !== 'pass') return { ok: false, reason: check };
          if (url !== this.getStatus().urls.tailnet) return pending;
        } else if (status.newConnectionsPaused)
          return { ok: false, reason: 'check-unknown' };
        else if (
          status.manual.origin &&
          !status.manual.exclusiveConfirmed &&
          !status.hostRewritten
        )
          return { ok: false, reason: 'manual-unconfirmed' };
        if (
          !this.bound ||
          !this.admission.isCurrent(generation) ||
          codeGeneration !== this.manager.generation
        )
          return pending;
        if (this.manager.paused) return { ok: false, reason: 'paused' };
        return this.pairing.issue(url, tailnet, ttlSec);
      },
    );
  }
  cancelPairingCode() {
    this.pairing.cancel('user');
    return { ok: true } as const;
  }
  resumePairing() {
    this.manager.resume();
    this.view.pause = null;
    this.changed();
    return { ok: true } as const;
  }
  private hostOptions(): HttpHostOptions {
    const { rendererDir, assetsDir } = this.options.platform;
    return {
      rendererDir,
      assetsDir,
      gateway: this.options.gateway,
      allowed: this.allowed,
      admission: this.admission,
      clock: this.clock,
      log: this.log,
      hub: this.hub,
      manager: this.manager,
      store: this.devices,
      uploads: this.uploads,
      ...this.pairing.callbacks(),
    };
  }
}
