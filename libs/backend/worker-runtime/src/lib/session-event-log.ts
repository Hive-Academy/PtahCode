import type {
  EventFrame,
  HistoryMark,
  Record2,
  SessionEventType,
} from '@ptah-extension/worker-protocol';
import type { WorkerPaths } from './paths';
import { LegacyProjection, type Projection } from './legacy-projection';
export {
  TranscriptUnavailableError,
  type Projection,
  type LegacyLink,
} from './legacy-projection';

export class SessionEventLog {
  private constructor(
    private readonly storage: LegacyProjection,
    readonly sessionId: string,
  ) {}
  get epoch() {
    return this.storage.epoch;
  }
  get head() {
    return this.storage.legacy.length;
  }
  get canonicalEpoch() {
    return this.storage.canonicalEpoch;
  }
  get canonicalHead() {
    return this.storage.canonical.length;
  }
  projection(seq = this.canonicalHead): Projection {
    return this.storage.projection(seq);
  }
  latestBaselineSeq(canonical = false): number | undefined {
    const records = canonical ? this.storage.canonical : this.storage.legacy;
    for (let i = records.length - 1; i >= 0; i--) {
      if (records[i].t === 'worker:baseline') return records[i].s;
    }
    return undefined;
  }

  get latestMark(): HistoryMark | null {
    for (let i = this.head - 1; i >= 0; i--) {
      const record = this.storage.legacy[i];
      if (record.t === 'worker:baseline' || record.t === 'worker:history-mark')
        return structuredClone(
          (record.p as { historyMark: HistoryMark }).historyMark,
        );
    }
    return null;
  }

  static async open(
    paths: WorkerPaths,
    sessionId: string,
  ): Promise<SessionEventLog> {
    const storage = await LegacyProjection.open(paths.events, sessionId);
    const log = new SessionEventLog(storage, sessionId);
    try {
      let unfinished: string | null = null;
      for (const record of storage.legacy) {
        if (record.t === 'worker:turn.begin')
          unfinished = (record.p as { turnId: string }).turnId;
        if (
          record.t === 'worker:turn.end' ||
          record.t === 'worker:turn.interrupted'
        )
          unfinished = null;
      }
      if (unfinished)
        await log.append('worker:turn.interrupted', { turnId: unfinished });
      return log;
    } catch (error) {
      await storage.close();
      throw error;
    }
  }

  async append(
    type: SessionEventType,
    payload: unknown,
    deferSync = false,
  ): Promise<EventFrame> {
    await this.storage.append(type, payload, deferSync);
    return this.replay(this.head - 1)[0];
  }
  async append2(record: Record2): Promise<EventFrame> {
    await this.storage.append(record.type, record.payload);
    return this.replayCanonical(this.canonicalHead - 1)[0];
  }
  sync(): Promise<void> {
    return this.storage.sync();
  }
  close(): Promise<void> {
    return this.storage.close();
  }

  replay(afterSeq = 0, throughSeq = this.head): EventFrame[] {
    return this.frames(false, afterSeq, throughSeq);
  }
  replayCanonical(afterSeq = 0, throughSeq = this.canonicalHead): EventFrame[] {
    return this.frames(true, afterSeq, throughSeq);
  }
  private frames(
    canonical: boolean,
    after: number,
    through: number,
  ): EventFrame[] {
    const rows = canonical ? this.storage.canonical : this.storage.legacy;
    const epoch = canonical ? this.canonicalEpoch : this.epoch;
    return rows
      .slice(Math.max(0, after), Math.max(0, through))
      .map((record) => ({
        v: 1,
        kind: 'evt',
        sessionId: this.sessionId,
        epoch,
        seq: record.s,
        type: record.t,
        ts: record.ts,
        payload: structuredClone(record.p),
      }));
  }
}
