import type {
  RemoteAccessStatusView as View,
  RemoteAccessSetManualOriginParams,
  RemoteAccessSetManualOriginResult,
  SignOutReason,
} from '@ptah-extension/shared';
import {
  parseManualOrigin,
  parseOrigin,
  type CanonicalAuthority,
  type AllowedAuthorities,
} from '../http/origin-policy';
import type { RemoteLog } from '../log';
import { EXPOSURE, SERVE_HOST_HEADER } from '../remote-access.constants';
import type { DeviceStore } from '../store/device-store';
import type { RemoteAccessSettingsStore } from '../store/remote-access-settings-store';
import {
  evaluateExposure,
  type ExposureReport,
} from '../tailscale/serve-config';
import {
  ownershipLocalPort,
  type TailscaleCli,
} from '../tailscale/tailscale-cli';
import type { AdmissionControl } from './admission-control';
import {
  ServeMapping,
  ManualMapping,
  type RemovalResult,
} from '../tailscale/serve-mapping';

import type { Clock } from '../ports';
import {
  inspectTailscale,
  pollTailscale,
  type TailscaleSnapshot,
} from '../tailscale/tailscale-state';

export type Listener = Pick<
  ExposureReport,
  'listenerInstanceId' | 'localPort' | 'tailnetPort'
>;
export function sameListener(a: Listener, b: Listener) {
  return (
    a.listenerInstanceId === b.listenerInstanceId &&
    a.localPort === b.localPort &&
    a.tailnetPort === b.tailnetPort
  );
}

export class ExposureMonitor {
  private timer?: NodeJS.Timeout;
  private running = false;
  private cli: TailscaleCli | null = null;
  private version: string | null = null;
  constructor(
    private readonly clock: Clock,
    readonly detect: () => Promise<TailscaleCli | null>,
    private readonly check: () => Promise<void>,
    private readonly failed: () => void,
  ) {}
  async read(
    fresh = false,
  ): Promise<{ cli: TailscaleCli | null; snapshot: TailscaleSnapshot }> {
    const cli = fresh || !this.cli ? await this.detect() : this.cli;
    const snapshot =
      !fresh && cli && this.version
        ? await pollTailscale(cli, this.version)
        : await inspectTailscale(cli);
    this.cli =
      snapshot.state === 'not-running' || snapshot.state === 'unknown'
        ? null
        : cli;
    this.version =
      this.cli && snapshot.state !== 'version-too-old'
        ? snapshot.version
        : null;
    return { cli, snapshot };
  }
  start() {
    if (!this.timer)
      this.timer = this.clock.setInterval(
        () => void this.tick(),
        EXPOSURE.checkIntervalMs,
      );
  }
  private async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.check();
    } catch {
      this.failed();
    } finally {
      this.running = false;
    }
  }
  stop() {
    if (this.timer) this.clock.clearInterval(this.timer);
    this.timer = undefined;
  }
}
export type Check =
  'pass' | 'check-unknown' | 'not-exclusive' | 'revocation-pending';
type Inspection = Awaited<ReturnType<ExposureMonitor['read']>>;
function confirmed(value: { exclusiveConfirmedAt: number | null } | null) {
  return value?.exclusiveConfirmedAt != null;
}

interface ExposureContext {
  view: View;
  settings: RemoteAccessSettingsStore;
  devices: DeviceStore;
  admission: AdmissionControl;
  monitor: ExposureMonitor;
  log: RemoteLog;
  serveHostHeader?: typeof SERVE_HOST_HEADER;
  appVersion?: string;
  isDevInstance: boolean;
  isRoot(): boolean;
  clock: Clock;
  allowed(): AllowedAuthorities;
  listener(): Listener;
  bound(): boolean;
  observeFunnel(report: ExposureReport): void;
  funnelStop(): Promise<void> | undefined;
  changed(): void;
  settingsError(): void;
}

export class ExposureController {
  private manualHeld = false;
  private readonly mapping: ServeMapping;
  readonly manualMapping: ManualMapping;
  private recheckReport?: ExposureReport;
  private dnsName: string | null = null;
  /** Set when Tailscale refused the last add. Status reads succeed without the
   * permission to change Serve, so a later check cannot see this cause again. */
  private addDenied = false;
  tailnet: string | null = null;
  constructor(private readonly ctx: ExposureContext) {
    this.mapping = new ServeMapping(
      this.ctx.settings,
      this.ctx.clock,
      (report) => this.ctx.observeFunnel(report),
    );
    this.manualMapping = new ManualMapping(
      () => ({
        ...this.listener,
        revision: this.ctx.view.revision,
        mode: this.ctx.view.mode,
        manual: this.manual,
        record: this.ctx.settings.current.ownership,
        dnsName: this.dnsName,
      }),
      (report) => {
        this.recheckReport = report;
        this.ctx.observeFunnel(report);
      },
    );
  }
  private get listener() {
    return this.ctx.listener();
  }
  private get bound() {
    return this.ctx.bound();
  }

  private get manual() {
    const origin = this.ctx.settings.current.manualOrigin;
    return origin && confirmed(origin) ? parseOrigin(origin.canonical) : null;
  }
  syncManual() {
    const origin = this.ctx.settings.current.manualOrigin;
    this.ctx.view.manual.origin = origin?.canonical ?? null;
    this.ctx.view.manual.exclusiveConfirmed = confirmed(origin);
  }
  report(
    snapshot: TailscaleSnapshot,
    manual: CanonicalAuthority | null = this.manual,
  ) {
    return evaluateExposure({
      ...this.listener,
      dnsName: snapshot.dnsName,
      entries: snapshot.entries,
      record: this.ctx.settings.current.ownership,
      manual,
    });
  }

  // Keep admission pending through both saves. Either failure enters the deny-all fallback.
  async withdrawManual() {
    const { settings, devices, clock } = this.ctx;
    const origin = settings.current.manualOrigin;
    const reason = 'manual-origin-changed';
    await Promise.all([
      devices.bumpEpoch(reason),
      settings.update({
        manualOrigin: origin && { ...origin, exclusiveConfirmedAt: null },
        manualWithdrawal: { at: clock.now(), reason },
      }),
    ]);
    this.syncManual();
  }
  private async withdraw(reason: SignOutReason) {
    this.ctx.view.state = 'local-only';
    this.ctx.view.mode = null;
    const bump = this.ctx.admission.revoke(reason);
    return (await bump) === 'saved' && this.ctx.admission.canAdmit();
  }
  private async conflict(report: ExposureReport) {
    const conflict = report.provenConflicts[0];
    if (conflict) {
      const manualLoss = report.provenConflicts.some(
        (c) => c.authority === 'manual',
      );
      if (!this.ctx.view.conflict || manualLoss || this.tailnet) {
        this.ctx.view.conflict = { port: conflict.port };
        await this.withdraw(
          manualLoss ? 'manual-origin-changed' : 'foreign-handler',
        );
      }
      return true;
    }
    return false;
  }
  async assess(
    snapshot: TailscaleSnapshot,
    report: ExposureReport,
    startup = false,
  ): Promise<boolean> {
    const { state, version, consentUrl, dnsName } = snapshot;
    if (startup || report.decision === 'verified') this.manualHeld = false;
    this.dnsName = dnsName;
    if (startup || !['free', 'unknown'].includes(report.configured.kind))
      this.addDenied = false;
    this.ctx.view.tailscale = {
      state: state === 'ready' && this.addDenied ? 'permission-denied' : state,
      version,
      consentUrl,
    };
    this.ctx.view.manual.discovered = report.discovered;
    const {
      lastVerifiedAuthority: history,
      ownership,
      hostObservation,
    } = this.ctx.settings.current;
    const header = this.ctx.serveHostHeader ?? SERVE_HOST_HEADER;
    const obsolete =
      hostObservation &&
      ((version && version !== hostObservation.tailscaleVersion) ||
        (this.ctx.appVersion &&
          hostObservation.appVersion !== this.ctx.appVersion));
    this.ctx.view.hostRewritten =
      header === 'rewritten' ||
      (header === 'unmeasured' && !this.ctx.isDevInstance) ||
      !!(hostObservation && !obsolete);
    this.ctx.allowed().setTailnetSuppressed(this.ctx.view.hostRewritten);
    if (report.provenConflicts.length) return this.conflict(report);
    if (report.decision === 'verified') this.ctx.view.conflict = null;
    const managed =
      dnsName && 'https://' + dnsName + ':' + this.listener.tailnetPort;
    const changed =
      managed &&
      history?.mode === 'managed' &&
      history.authority.replace(/^https:\/\//, '') !== managed.slice(8);
    const removed =
      !startup &&
      ownership?.state === 'applied' &&
      report.configured.kind === 'free' &&
      report.funnel.kind === 'none';
    const replaced = ownership && report.configured.kind === 'manual';
    if (
      removed ||
      replaced ||
      (changed && (this.ctx.devices.liveRecordCount('tailnet') || this.tailnet))
    ) {
      if (!replaced || !this.ctx.view.exposure) {
        const saved = await this.withdraw(
          replaced ? 'foreign-handler' : 'origin-changed',
        );
        if (removed && saved)
          await this.ctx.settings.update({ ownership: null });
        if (replaced) this.unresolved();
        if (
          saved &&
          startup &&
          changed &&
          !replaced &&
          report.decision === 'verified'
        )
          return false;
      }
      return true;
    }
    if (obsolete) await this.ctx.settings.update({ hostObservation: null });
    return false;
  }
  private async admit(
    url: string,
    mode: 'manual' | 'managed',
    generation: number,
  ): Promise<Check> {
    const authority = parseOrigin(url);
    if (
      !authority ||
      !this.bound ||
      this.ctx.funnelStop() ||
      !this.ctx.admission.isCurrent(generation)
    )
      return 'revocation-pending';
    const history = this.ctx.settings.current.lastVerifiedAuthority;
    if (
      history &&
      history.authority.replace(/^https:\/\//, '') !== url.slice(8) &&
      (this.ctx.devices.liveRecordCount('tailnet') || this.tailnet)
    ) {
      if (!(await this.withdraw('origin-changed'))) return 'not-exclusive';
      generation = this.ctx.admission.generation;
    }
    const verifiedAt = this.ctx.clock.now();
    const clearManual = mode === 'managed' && this.manual;
    if (history?.mode !== mode || history.authority !== url || clearManual) {
      await this.ctx.settings.update({
        lastVerifiedAuthority: { mode, authority: url, verifiedAt },
        ...(clearManual ? { manualOrigin: null } : {}),
      });
    }
    if (
      !this.bound ||
      this.ctx.funnelStop() ||
      !this.ctx.admission.isCurrent(generation)
    )
      return 'revocation-pending';
    this.syncManual();
    this.ctx.allowed().suspend(true);
    if (mode === 'managed')
      this.ctx.allowed().setManaged(authority, verifiedAt);
    else this.ctx.allowed().setManual(authority, true);
    this.tailnet = url;
    this.ctx.view.mode = mode;
    this.ctx.view.conflict = null;
    this.ctx.view.exposure = null;
    this.ctx.view.removal = null;
    this.ctx.view.state = 'tailnet-available';
    return 'pass';
  }
  async activate(
    { cli, snapshot }: Inspection,
    report: ExposureReport,
    startup = false,
  ): Promise<Check> {
    const generation = this.ctx.admission.generation;
    const { dnsName, entries } = snapshot;
    const { manualOrigin, ownership } = this.ctx.settings.current;
    this.ctx.allowed().setTailnetSuppressed(this.ctx.view.hostRewritten);
    if (this.ctx.view.hostRewritten) {
      if (
        startup &&
        report.decision === 'verified' &&
        report.configured.kind === 'owned'
      )
        await this.cleanup();
      return 'not-exclusive';
    }
    if (report.decision === 'unknown' && entries !== 'unknown') {
      if (this.manual) {
        this.manualHeld = true;
        this.ctx.allowed().setManual(null, false);
        this.ctx.view.state = 'local-only';
      }
      return 'check-unknown';
    }
    if (this.ctx.view.conflict) return 'not-exclusive';
    if (this.manualHeld && this.manual) return 'check-unknown';
    if (
      manualOrigin &&
      confirmed(manualOrigin) &&
      !(snapshot.state === 'ready' && report.configured.kind === 'owned')
    ) {
      this.ctx.view.mode = 'manual';
      if (
        entries === 'unknown' ||
        report.manual?.kind === 'manual' ||
        report.manual?.kind === 'owned'
      )
        return this.admit(manualOrigin.canonical, 'manual', generation);
      return 'check-unknown';
    }
    if (
      report.decision === 'unknown' ||
      !dnsName ||
      snapshot.state !== 'ready' ||
      !cli
    )
      return 'check-unknown';
    if (report.configured.kind === 'manual') {
      this.ctx.view.mode = 'manual';
      return 'not-exclusive';
    }
    const url = 'https://' + dnsName + ':' + report.tailnetPort;
    if (
      !startup &&
      report.configured.kind === 'owned' &&
      ownership?.state === 'applied'
    )
      return this.admit(url, 'managed', generation);
    if (!startup && report.configured.kind === 'free') return 'not-exclusive';
    const listener = this.listener;
    const isCurrent = () =>
      this.bound &&
      sameListener(listener, this.listener) &&
      this.ctx.admission.isCurrent(generation) &&
      !this.ctx.funnelStop();
    const result = await this.mapping.apply(cli, {
      ...listener,
      generation,
      snapshot,
      isCurrent,
    });
    this.ctx.log.event('mapping-apply', { result: result.kind });
    if (this.ctx.funnelStop()) {
      await this.ctx.funnelStop();
      return 'not-exclusive';
    }
    // A sign-out during the add changes the generation, not the cause.
    if (this.bound && sameListener(listener, this.listener)) {
      this.addDenied = result.diagnostic?.state === 'permission-denied';
      if (this.addDenied && result.diagnostic)
        Object.assign(this.ctx.view.tailscale, result.diagnostic);
    }
    if (!isCurrent()) return 'revocation-pending';
    if (result.diagnostic && result.diagnostic.state !== 'ready')
      Object.assign(this.ctx.view.tailscale, result.diagnostic);
    if (result.cleanup) this.removal(result.cleanup);
    if (result.kind === 'owned') return this.admit(url, 'managed', generation);
    if (result.kind === 'exposure-unresolved') this.unresolved();
    if (result.report?.provenConflicts.length)
      await this.assess(snapshot, result.report);
    return 'not-exclusive';
  }
  async refresh(startup = false): Promise<Check> {
    const listener = this.listener;
    const generation = this.ctx.admission.generation;
    if (!this.bound || !this.ctx.admission.canAdmit())
      return 'revocation-pending';
    const inspection = await this.ctx.monitor.read();
    const report = this.report(inspection.snapshot);
    // A confirmed Funnel on this listener wins even across a completed manual bump.
    if (!sameListener(listener, this.listener)) return 'revocation-pending';
    this.ctx.observeFunnel(report);
    if (this.ctx.funnelStop()) {
      await this.ctx.funnelStop();
      return 'not-exclusive';
    }
    if (!this.ctx.admission.isCurrent(generation)) return 'revocation-pending';
    if (await this.assess(inspection.snapshot, report, startup))
      return 'not-exclusive';
    if (!this.ctx.admission.isCurrent(generation) || !this.bound)
      return 'revocation-pending';
    return this.activate(inspection, report, startup);
  }
  private unresolved() {
    const record = this.ctx.settings.current.ownership;
    this.ctx.view.state = 'exposure-unresolved';
    this.ctx.view.exposure = {
      tailnetPort: record?.tailnetPort ?? this.ctx.view.ports.tailnet,
      localPort: record
        ? ownershipLocalPort(record)
        : this.ctx.view.ports.local,
      whileOff: !this.bound,
    };
  }
  private removal(result: RemovalResult) {
    this.ctx.view.removal = result.removal;
    if (result.removal || result.kind === 'removed')
      this.ctx.log.event(result.removal?.kind ?? 'mapping-removed', {
        reason: result.removal?.reason,
      });
    if (result.kind === 'exposure-unresolved') this.unresolved();
    else this.ctx.view.exposure = null;
  }
  async cleanup() {
    if (
      !this.ctx.settings.current.ownership ||
      this.ctx.settings.current.pendingSignOut ||
      this.ctx.isRoot()
    )
      return;
    try {
      this.removal(
        await this.mapping.remove(
          await this.ctx.monitor.detect(),
          this.listener.listenerInstanceId,
        ),
      );
    } catch {
      this.unresolved();
      this.ctx.settingsError();
    }
  }
  async setManualOrigin(
    params: RemoteAccessSetManualOriginParams,
  ): Promise<RemoteAccessSetManualOriginResult> {
    const parsed =
      params.origin === null ? null : parseManualOrigin(params.origin);
    if (parsed && 'ok' in parsed) return parsed;
    const rejected = { ok: false, reason: 'not-exclusive' } as const;
    if (!this.bound || !this.ctx.admission.canAdmit()) return rejected;
    const previous = this.ctx.settings.current.manualOrigin;
    const confirm = !!parsed && params.exclusiveUse;
    const generation = this.ctx.admission.generation;
    if (parsed && confirm) {
      const { snapshot } = await this.ctx.monitor.read(true);
      if (!this.bound) return rejected;
      const current = this.report(snapshot);
      const candidate = this.report(snapshot, parsed.authority);
      this.ctx.observeFunnel(current);
      this.ctx.observeFunnel(candidate);
      if (this.ctx.funnelStop()) {
        await this.ctx.funnelStop();
        return rejected;
      }
      if (
        !this.ctx.admission.isCurrent(generation) ||
        (await this.assess(snapshot, current))
      ) {
        this.ctx.changed();
        return rejected;
      }
      if (
        !this.ctx.admission.isCurrent(generation) ||
        this.ctx.view.hostRewritten ||
        this.manualHeld ||
        (snapshot.entries !== 'unknown' &&
          (candidate.decision !== 'verified' ||
            (candidate.manual?.kind !== 'manual' &&
              candidate.manual?.kind !== 'owned')))
      )
        return rejected;
    }
    const loss =
      (confirmed(previous) &&
        (!confirm || previous?.canonical !== parsed?.canonical)) ||
      (confirm && this.tailnet && this.tailnet !== parsed?.canonical);
    if (loss && !(await this.withdraw('manual-origin-changed')))
      return rejected;
    if (!this.bound || !this.ctx.admission.canAdmit()) return rejected;
    const at = this.ctx.clock.now();
    const before = this.ctx.admission.generation;
    try {
      await this.ctx.settings.update({
        manualOrigin: parsed
          ? {
              canonical: parsed.canonical,
              exclusiveConfirmedAt: confirm ? at : null,
            }
          : null,
        ...(confirm ? { manualWithdrawal: null } : {}),
      });
      this.syncManual();
      if (!this.bound || !this.ctx.admission.isCurrent(before)) return rejected;
      if (parsed && confirm) {
        if ((await this.admit(parsed.canonical, 'manual', before)) !== 'pass')
          return rejected;
      } else if (!this.tailnet) {
        this.ctx.view.mode = parsed ? 'manual' : null;
        this.ctx.view.state = 'local-only';
      }
      return { ok: true } as const;
    } catch {
      this.ctx.settingsError();
      return rejected;
    } finally {
      this.ctx.changed();
    }
  }
  async recheckManualMapping() {
    if (!this.bound || !this.manual || this.ctx.settings.current.ownership)
      return { result: 'not-applicable' } as const;
    const generation = this.ctx.admission.generation;
    const cli = await this.ctx.monitor.detect();
    const result = await this.manualMapping.recheck(cli);
    if (this.ctx.funnelStop()) await this.ctx.funnelStop();
    else if (
      this.ctx.admission.isCurrent(generation) &&
      this.bound &&
      this.recheckReport?.provenConflicts.length
    ) {
      await this.conflict(this.recheckReport);
      this.ctx.changed();
    }
    return result;
  }
}
