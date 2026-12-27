import type {
  RemoteAccessConfirmManualMappingTargetParams as Confirmation,
  RemoteAccessConfirmManualMappingTargetResult as ConfirmationResult,
  RemoteAccessRecheckManualMappingResult as RecheckResult,
  RemoteAccessStatusView,
} from '@ptah-extension/shared';
import { StoreQueue } from '../atomic-file';
import type { CanonicalAuthority } from '../http/origin-policy';
import type { Clock } from '../ports';
import type { OwnershipRecordV1 } from '../store/remote-access-settings-store';
import {
  buildArgs,
  localTarget,
  manualServeCommand,
  ownershipLocalPort,
  type TailscaleCli,
} from './tailscale-cli';
import {
  classifyServeResult,
  readServeStatus,
  readVersion,
  type TailscaleSnapshot,
} from './tailscale-state';
import {
  evaluateExposure,
  type ExposureInput,
  type ExposureReport,
} from './serve-config';

interface OwnershipStore {
  readonly current: { ownership: OwnershipRecordV1 | null };
  update(patch: { ownership: OwnershipRecordV1 | null }): Promise<void>;
}
type Listener = Pick<
  ExposureInput,
  'listenerInstanceId' | 'localPort' | 'tailnetPort'
>;
export interface ApplyRequest extends Listener {
  generation: number;
  /** Checks both service and admission generations. */
  isCurrent(): boolean;
  snapshot: TailscaleSnapshot;
}
export interface RemovalResult {
  kind: 'removed' | 'nothing' | 'exposure-unresolved';
  removal: RemoteAccessStatusView['removal'];
}
export interface ApplyResult {
  kind:
    | 'owned'
    | 'manual'
    | 'blocked'
    | 'conflict'
    | 'local-only'
    | 'stale'
    | 'exposure-unresolved';
  report?: ExposureReport;
  cleanup?: RemovalResult;
  diagnostic?: ReturnType<typeof classifyServeResult>;
}
function skipped(reason: 'mapping-changed' | 'status-unknown'): RemovalResult {
  return {
    kind: 'exposure-unresolved',
    removal: { kind: 'removal-skipped', reason },
  };
}
function failed(reason: 'command-failed' | 'handler-remains'): RemovalResult {
  return {
    kind: 'exposure-unresolved',
    removal: { kind: 'removal-failed', reason },
  };
}

/** One queue per service. A delayed add completes its verified rollback before
 * disable or another enable can operate on the ownership record. Settings
 * failures propagate to the service's durable-save failure handling. */
export class ServeMapping {
  private readonly queue = new StoreQueue();
  constructor(
    private readonly store: OwnershipStore,
    private readonly clock: Pick<Clock, 'now'>,
    private readonly observe: (report: ExposureReport) => void,
  ) {}
  apply(cli: TailscaleCli, request: ApplyRequest): Promise<ApplyResult> {
    return this.queue.run(() => this.applyCurrent(cli, request));
  }
  private async inspect(
    cli: TailscaleCli,
    input: Omit<ExposureInput, 'entries'>,
  ) {
    const { entries } = await readServeStatus(cli);
    const report = evaluateExposure({ ...input, entries });
    this.observe(report);
    return report;
  }
  private async applyCurrent(
    cli: TailscaleCli,
    request: ApplyRequest,
  ): Promise<ApplyResult> {
    const { tailnetPort, localPort, listenerInstanceId, snapshot } = request;
    const { dnsName } = snapshot;
    const previous = this.store.current.ownership;
    const context = {
      tailnetPort,
      localPort,
      listenerInstanceId,
      dnsName,
      record: previous,
      manual: null,
    };
    const initial = evaluateExposure({ ...context, entries: snapshot.entries });
    if (initial.decision === 'blocked') {
      this.observe(initial);
      return { kind: 'blocked', report: initial };
    }
    if (!request.isCurrent()) return { kind: 'stale' };
    if (initial.decision === 'conflict')
      return { kind: initial.decision, report: initial };
    if (
      !dnsName ||
      snapshot.state !== 'ready' ||
      initial.decision === 'unknown'
    )
      return { kind: 'local-only', report: initial };
    const report = await this.inspect(cli, context);
    if (report.decision === 'blocked') return { kind: 'blocked', report };
    if (!request.isCurrent()) return { kind: 'stale', report };
    if (report.decision === 'conflict') return { kind: 'conflict', report };
    if (report.decision === 'unknown') return { kind: 'local-only', report };
    if (report.configured.kind === 'manual')
      return { kind: previous ? 'exposure-unresolved' : 'manual', report };

    if (report.configured.kind === 'owned' && previous)
      return this.finish(cli, request, previous, report);
    if (report.configured.kind !== 'free')
      return { kind: 'local-only', report };
    return this.add(cli, request, dnsName, previous, report);
  }
  private async add(
    cli: TailscaleCli,
    request: ApplyRequest,
    dnsName: string,
    previous: OwnershipRecordV1 | null,
    initial: ExposureReport,
  ): Promise<ApplyResult> {
    const { tailnetPort, localPort, generation, listenerInstanceId } = request;
    if (
      previous &&
      (previous.tailnetPort !== tailnetPort ||
        previous.target !== localTarget(localPort) ||
        previous.dnsName !== dnsName)
    )
      return { kind: 'exposure-unresolved', report: initial };
    const command = { kind: 'serve-add', tailnetPort, localPort } as const;
    const record: OwnershipRecordV1 = {
      tailnetPort,
      path: '/',
      target: localTarget(localPort),
      dnsName,
      cliPath: cli.path,
      addArgv: buildArgs(command),
      state: 'applying',
      generation,
      updatedAt: this.clock.now(),
    };
    await this.store.update({ ownership: record });
    if (!request.isCurrent()) {
      await this.store.update({ ownership: previous });
      return { kind: 'stale', report: initial };
    }
    const result = await cli.run(command);
    const diagnostic = classifyServeResult(result);
    const report = await this.inspect(cli, {
      listenerInstanceId,
      localPort,
      tailnetPort,
      manual: null,
      dnsName,
      record,
    });
    if (report.decision === 'blocked')
      return { kind: 'blocked', report, diagnostic };
    if (
      !request.isCurrent() ||
      diagnostic.state !== 'ready' ||
      report.decision !== 'verified' ||
      report.configured.kind !== 'owned'
    ) {
      // Only a command that exited with an error is a refused add. A killed
      // command can still take effect, and an empty status alone does not prove
      // that a mapping is gone: Tailscale reports none while no tailnet is loaded.
      // A refused retry must not clear the record of an earlier add that is still
      // applying: that add can still complete, and the record is the only way to
      // remove its mapping. An applied record has completed, so nothing is late.
      const refused =
        previous?.state !== 'applying' &&
        !result.failure &&
        result.exitCode !== 0 &&
        diagnostic.state === 'permission-denied' &&
        report.decision === 'verified' &&
        report.configured.kind === 'free';
      if (refused) await this.store.update({ ownership: null });
      const cleanup: RemovalResult = refused
        ? { kind: 'nothing', removal: null }
        : await this.removeRecord(cli, record, listenerInstanceId);
      const kind = !request.isCurrent()
        ? 'stale'
        : report.decision === 'conflict'
          ? 'conflict'
          : cleanup.kind === 'exposure-unresolved'
            ? 'exposure-unresolved'
            : 'local-only';
      return { kind, report, cleanup, diagnostic };
    }

    return this.finish(cli, request, record, report);
  }
  private async finish(
    cli: TailscaleCli,
    request: ApplyRequest,
    record: OwnershipRecordV1,
    report: ExposureReport,
  ): Promise<ApplyResult> {
    const { listenerInstanceId } = request;
    if (record.state === 'applying') {
      record = { ...record, state: 'applied', updatedAt: this.clock.now() };
      await this.store.update({ ownership: record });
    }
    if (!request.isCurrent())
      return {
        kind: 'stale',
        report,
        cleanup: await this.removeRecord(cli, record, listenerInstanceId),
      };
    return { kind: 'owned', report };
  }

  remove(
    cli: TailscaleCli | null,
    listenerInstanceId: string | null = null,
  ): Promise<RemovalResult> {
    return this.queue.run(async () => {
      const record = this.store.current.ownership;
      if (!record) return { kind: 'nothing', removal: null };
      if (!cli || (await readVersion(cli)).state !== 'supported')
        return skipped('status-unknown');
      return this.removeRecord(cli, record, listenerInstanceId);
    });
  }

  private async removeRecord(
    cli: TailscaleCli,
    record: OwnershipRecordV1,
    listenerInstanceId: string | null = null,
  ): Promise<RemovalResult> {
    let localPort: number;
    try {
      localPort = ownershipLocalPort(record);
    } catch {
      return skipped('mapping-changed');
    }
    const input = {
      listenerInstanceId,
      localPort,
      tailnetPort: record.tailnetPort,
      dnsName: record.dnsName,
      manual: null,
      record,
    };
    const before = await this.inspect(cli, input);
    if (before.decision === 'unknown') return skipped('status-unknown');
    if (before.decision !== 'verified' || before.configured.kind !== 'owned')
      return skipped('mapping-changed');
    const result = await cli.run({ kind: 'serve-off', record });
    const after = await this.inspect(cli, input);
    if (result.exitCode !== 0 || result.failure)
      return failed('command-failed');
    if (after.configured.kind === 'unknown' || after.funnel.kind === 'unknown')
      return { kind: 'exposure-unresolved', removal: null };
    if (after.configured.kind !== 'free' || after.funnel.kind !== 'none')
      return failed('handler-remains');
    await this.store.update({ ownership: null });
    return { kind: 'removed', removal: null };
  }
}

export interface ManualMappingContext extends Listener {
  revision: number;
  mode: RemoteAccessStatusView['mode'];
  record: OwnershipRecordV1 | null;
  manual: CanonicalAuthority | null;
  dnsName: string | null;
}

/** Display-only removal. No caller-supplied command text reaches the runner. */
export class ManualMapping {
  private pending: Confirmation | null = null;
  private sequence = 0;
  constructor(
    private readonly current: () => ManualMappingContext,
    private readonly observe: (report: ExposureReport) => void,
  ) {}
  async recheck(cli: TailscaleCli | null): Promise<RecheckResult> {
    this.pending = null;
    const sequence = ++this.sequence;
    const context = this.current();
    const { mode, record, manual, revision, localPort } = context;
    if (mode !== 'manual' || record || !manual)
      return { result: 'not-applicable' };
    const port = manual.port;
    const target = localTarget(localPort);
    const inspectCommand = 'tailscale serve status';
    const entries = cli ? (await readServeStatus(cli)).entries : 'unknown';
    const report = evaluateExposure({ ...context, entries });
    this.observe(report);
    const now = this.current();
    if (
      sequence !== this.sequence ||
      now.mode !== 'manual' ||
      now.record ||
      now.revision !== revision
    )
      return { result: 'not-applicable' };
    if (
      report.decision === 'blocked' ||
      report.decision === 'conflict' ||
      (entries !== 'unknown' &&
        report.funnel.kind === 'unknown' &&
        entries.some((entry) => entry.funnel))
    )
      return { result: 'changed', port, inspectCommand };
    if (report.funnel.kind === 'none' && report.manual?.kind === 'manual') {
      return {
        result: 'match',
        port,
        target,
        revision,
        offCommand: manualServeCommand(port, localPort) + ' off',
      };
    }
    this.pending = { port, target, revision };
    return { result: 'unreadable', port, target, revision, inspectCommand };
  }
  confirm(params: Confirmation): ConfirmationResult {
    const pending = this.pending;
    this.pending = null;
    const { mode, manual, record, revision, localPort } = this.current();
    if (mode !== 'manual' || record || !manual)
      return { ok: false, reason: 'not-applicable' };
    if (
      !pending ||
      pending.port !== params.port ||
      pending.target !== params.target ||
      pending.revision !== params.revision ||
      revision !== pending.revision ||
      manual.port !== pending.port ||
      localTarget(localPort) !== pending.target
    )
      return { ok: false, reason: 'stale' };
    return {
      ok: true,
      offCommand: manualServeCommand(manual.port, localPort) + ' off',
    };
  }
}
