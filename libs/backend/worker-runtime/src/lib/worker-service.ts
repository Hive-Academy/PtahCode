import { readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { EndpointExtension, EngineAdmission } from './engine-admission';
import {
  WORKER_CLOSE_CODES,
  type ReadinessReport,
  type WorkerGrant,
} from '@ptah-extension/worker-protocol';
import { writeJsonAtomic } from './atomic-file';
import { SessionEventLog } from './session-event-log';
import { SessionFanOut } from './fan-out';
import { SessionLogWriter } from './session-log-writer';
import type { SessionDriver } from './session-driver';
import { assertManualApproval } from './pending-permissions';
import { ensureWorkerDirectory, type WorkerPaths } from './paths';
import type { WorkerPeer } from './connection';
import {
  createWorkerServer,
  createAdminListener,
  isAdminAddress,
  type AdminListener,
  type WorkerServer,
  type WorkerServerOptions,
} from './worker-server';
import type { WorkspaceRegistry } from './workspace-registry';

export interface WorkerServiceOptions extends Omit<
  WorkerServerOptions,
  'handle'
> {
  paths: WorkerPaths;
  /** Only the complete injected composition installs the engine and private listener. */
  admission?: EngineAdmission;
  registry: WorkspaceRegistry;
  workspacePaths: readonly string[];
  argv?: readonly string[];
  autoApprove?: string;
  driver: Pick<SessionDriver, 'onAppendFailed'>;
  handle: (
    method: string,
    params: unknown,
    grant: WorkerGrant | null,
    admin: boolean,
    peer: WorkerPeer,
  ) => Promise<unknown>;
  /**
   * Runs after the listener has closed and before the logs close: stops
   * pending admissions and aborts admitted turns while their logs are open.
   */
  drainTurns?: () => Promise<void>;
  releaseLocks: () => Promise<void>;
  readiness: () => Promise<ReadinessReport>;
  onSigterm?: boolean;
}

/** `endpoint.json`: where the running worker listens, and who it is. */
export interface WorkerEndpointRecord extends EndpointExtension {
  host: string;
  port: number;
  pid: number;
  machineId: string;
}

export class SessionLogQuarantinedError extends Error {
  readonly sessionId: string;
  readonly code?: string;

  constructor(sessionId: string, cause: unknown) {
    const code =
      typeof cause === 'object' &&
      cause !== null &&
      'code' in cause &&
      typeof cause.code === 'string'
        ? cause.code
        : undefined;
    super(
      code
        ? `Session log quarantined (${sessionId}: ${code})`
        : `Session log quarantined (${sessionId})`,
      { cause },
    );
    this.name = 'SessionLogQuarantinedError';
    this.sessionId = sessionId;
    if (code) this.code = code;
  }
}

export class WorkerService {
  private admin?: AdminListener;
  private readonly opening = new Map<string, Promise<SessionLogWriter>>();
  private server: WorkerServer | undefined;
  private readonly logs = new Map<string, SessionEventLog>();
  private readonly writers = new Map<string, SessionLogWriter>();
  private stopping: Promise<void> | undefined;
  private endpointWritten = false;
  private readonly onTermination = (): void => {
    void this.stop();
  };

  constructor(private readonly options: WorkerServiceOptions) {}

  get endpoint(): { host: string; port: number } | undefined {
    return this.server
      ? { host: this.server.host, port: this.server.port }
      : undefined;
  }

  async start(): Promise<void> {
    try {
      assertManualApproval(
        this.options.argv ?? process.argv,
        this.options.autoApprove,
      );
      await ensureWorkerDirectory(this.options.paths);
      await this.options.registry.load();
      await this.options.tokens.load();
      await this.recoverLogs();
      for (const path of this.options.workspacePaths)
        await this.options.registry.register(path);
      const readiness = await this.options.readiness();
      if (!readiness.ready)
        throw new Error(
          `Worker is not ready: ${readiness.checks
            .filter((check) => check.status === 'fail')
            .map((check) => check.id)
            .join(', ')}`,
        );
      const { admission, profile2, adminKey, paths } = this.options;
      if (admission) {
        if (!profile2 || profile2.registry !== admission.registry || !adminKey)
          throw new Error('Incomplete worker runtime');
        await admission.recover();
        this.admin = await createAdminListener({
          ...this.options,
          profile2,
          adminKey,
        });
        if (!isAdminAddress(paths, this.admin.address))
          throw new Error('Invalid worker admin address');
      }
      this.server = await createWorkerServer(this.options);
      // The PID and machine ID let an operator command confirm that the
      // listener is this worker before it sends the admin key.
      const endpoint: WorkerEndpointRecord = {
        host: this.server.host,
        port: this.server.port,
        pid: process.pid,
        machineId: this.options.identity.machineId,
        ...(this.admin ? { admin: this.admin.address } : {}),
      };
      await writeJsonAtomic(this.options.paths.endpoint, endpoint);
      this.endpointWritten = true;
      if (this.options.onSigterm !== false)
        process.on('SIGTERM', this.onTermination);
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  /**
   * Closes every live connection authenticated with `tokenId` with REVOKED,
   * after a goodbye. `exceptConnectionId` is a caller that closes itself
   * after its reply. Returns how many connections were closed.
   */
  closeTokenConnections(tokenId: string, exceptConnectionId?: string): number {
    let closed = 0;
    for (const connection of this.server?.connections ?? []) {
      if (
        connection.authenticatedTokenId !== tokenId ||
        connection.connectionId === exceptConnectionId
      )
        continue;
      connection.sendControl('goodbye', { reason: 'revoked' });
      connection.close(WORKER_CLOSE_CODES.REVOKED);
      closed++;
    }
    return closed;
  }

  /** Applies a changed grant to the live connections of `tokenId`. */
  refreshGrant(tokenId: string, grant: WorkerGrant): void {
    for (const connection of this.server?.connections ?? [])
      if (connection.authenticatedTokenId === tokenId)
        connection.refreshGrant(grant);
  }

  writer(sessionId: string): SessionLogWriter {
    const writer = this.writers.get(sessionId);
    if (!writer) throw new Error('Session log is not open');
    return writer;
  }

  /** The open writer for a logged session, or undefined when it has no log. */
  findWriter(sessionId: string): SessionLogWriter | undefined {
    return this.writers.get(sessionId);
  }

  async openSession(sessionId: string): Promise<SessionLogWriter> {
    if (this.writers.has(sessionId)) return this.writer(sessionId);
    const pending = this.opening.get(sessionId);
    if (pending) return pending;
    const opening = this.createWriter(sessionId);
    this.opening.set(sessionId, opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(sessionId);
    }
  }

  private async createWriter(sessionId: string): Promise<SessionLogWriter> {
    const log = await SessionEventLog.open(this.options.paths, sessionId);
    this.logs.set(sessionId, log);
    const writer = new SessionLogWriter(log, new SessionFanOut(), {
      onAppendFailed: (id) => this.options.driver.onAppendFailed(id),
    });
    this.writers.set(sessionId, writer);
    return writer;
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopping = this.shutdown();
    return this.stopping;
  }

  private async recoverLogs(): Promise<void> {
    const events = this.options.paths.events;
    const names = new Set([
      ...(await this.scan(events)),
      ...(await this.scan(join(dirname(events), 'events-v2'))),
    ]);
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const sessionId = name.slice(0, -6);
      try {
        await this.openSession(sessionId);
      } catch (error) {
        this.options.onError?.(
          new SessionLogQuarantinedError(sessionId, error),
        );
      }
    }
  }

  private async scan(directory: string): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(directory);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'ENOENT'
      )
        return [];
      throw error;
    }
    return names;
  }

  private async shutdown(): Promise<void> {
    process.off('SIGTERM', this.onTermination);
    this.options.pairing.close();
    for (const connection of this.server?.connections ?? [])
      connection.sendControl('goodbye', { reason: 'shutdown' });
    await Promise.all([this.admin?.close(), this.server?.close()]);
    await this.options.drainTurns?.();
    await this.options.admission?.close();
    for (const [sessionId, writer] of this.writers.entries()) {
      await writer.close();
      this.logs.delete(sessionId);
    }
    for (const log of this.logs.values()) {
      await log.sync();
      await log.close();
    }
    this.logs.clear();
    this.writers.clear();
    await this.options.releaseLocks();
    if (this.endpointWritten)
      await rm(this.options.paths.endpoint, { force: true });
  }
}
