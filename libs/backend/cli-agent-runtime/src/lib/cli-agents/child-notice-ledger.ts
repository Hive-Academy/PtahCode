import { injectable } from 'tsyringe';
import {
  normalizeNoticeText,
  type ChildNoticeFacts,
  type ChildNoticeSnapshot,
  type ChildReportRecord,
} from './parent-notice-policy';

export const CHILD_NOTICE_LEDGER_MAX_CHILDREN = 500;
export const CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS = 8;
/** Turns whose report is kept while their completion did not come yet. */
export const CHILD_NOTICE_LEDGER_MAX_OPEN_TURNS = 8;

interface MutableChildNoticeRecord {
  lastToldText?: string;
  lastToldAtMs?: number;
  lastSeenFacts?: ChildNoticeFacts;
  /** The latest report of each turn without a recorded completion, by turn. */
  readonly openReports: Map<number, ChildReportRecord>;
  lastParentMessageAtMs?: number;
  toldTexts: string[];
}

/**
 * In-memory ledger tracking what the parent chat was last told per child,
 * bounded to the most recently active `CHILD_NOTICE_LEDGER_MAX_CHILDREN` keys.
 */
@injectable()
export class ChildNoticeLedger {
  private readonly records = new Map<string, MutableChildNoticeRecord>();

  get size(): number {
    return this.records.size;
  }

  /**
   * Record a report that truly left for the parent (direct send resolved or
   * durable drainer marked delivered). `turn` is the child turn it was written in.
   */
  recordReportSent(
    childKey: string,
    text: string,
    turn: number,
    atMs: number = Date.now(),
  ): void {
    const record = this.touch(childKey);
    const known = record.openReports.get(turn);
    if (!known || atMs >= known.atMs)
      record.openReports.set(turn, { text, atMs, turn });
    if (record.openReports.size > CHILD_NOTICE_LEDGER_MAX_OPEN_TURNS)
      record.openReports.delete(Math.min(...record.openReports.keys()));
    if (record.lastToldAtMs === undefined || atMs >= record.lastToldAtMs) {
      record.lastToldText = text;
      record.lastToldAtMs = atMs;
    }
    this.appendToldText(record, text);
  }

  recordCompletionTold(
    childKey: string,
    facts: ChildNoticeFacts,
    text: string,
    turn: number,
    atMs: number = Date.now(),
  ): void {
    const record = this.touch(childKey);
    record.lastSeenFacts = { ...facts };
    record.lastToldText = text;
    record.lastToldAtMs = atMs;
    this.appendToldText(record, text);
    this.consumeReports(record, turn);
  }

  recordQuietCompletion(
    childKey: string,
    facts: ChildNoticeFacts,
    turn: number,
    carriedText?: string,
  ): void {
    const record = this.touch(childKey);
    record.lastSeenFacts = { ...facts };
    if (carriedText !== undefined) {
      this.appendToldText(record, carriedText);
    }
    this.consumeReports(record, turn);
  }

  markParentMessage(childKey: string, atMs: number = Date.now()): void {
    const record = this.touch(childKey);
    if (
      record.lastParentMessageAtMs === undefined ||
      atMs > record.lastParentMessageAtMs
    ) {
      record.lastParentMessageAtMs = atMs;
    }
  }

  snapshot(childKey: string): ChildNoticeSnapshot | undefined {
    const record = this.records.get(childKey);
    if (!record) return undefined;
    return {
      ...(record.lastToldText !== undefined && {
        lastToldText: record.lastToldText,
      }),
      ...(record.lastToldAtMs !== undefined && {
        lastToldAtMs: record.lastToldAtMs,
      }),
      ...(record.lastSeenFacts !== undefined && {
        lastSeenFacts: { ...record.lastSeenFacts },
      }),
      ...(record.openReports.size > 0 && {
        openReports: [...record.openReports.values()],
      }),
      ...(record.lastParentMessageAtMs !== undefined && {
        lastParentMessageAtMs: record.lastParentMessageAtMs,
      }),
      ...(record.toldTexts.length > 0 && {
        toldTexts: [...record.toldTexts],
      }),
    };
  }

  forget(childKey: string): void {
    this.records.delete(childKey);
  }

  /** Turns can settle out of order: a report of a later turn stays. */
  private consumeReports(
    record: MutableChildNoticeRecord,
    completedTurn: number,
  ): void {
    for (const turn of record.openReports.keys())
      if (turn <= completedTurn) record.openReports.delete(turn);
  }

  private appendToldText(record: MutableChildNoticeRecord, text: string): void {
    const normalized = normalizeNoticeText(text);
    if (normalized.length === 0) return;
    const existingIndex = record.toldTexts.findIndex(
      (entry) => normalizeNoticeText(entry) === normalized,
    );
    if (existingIndex !== -1) {
      record.toldTexts.splice(existingIndex, 1);
    }
    record.toldTexts.push(text);
    if (record.toldTexts.length > CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS) {
      record.toldTexts.splice(
        0,
        record.toldTexts.length - CHILD_NOTICE_LEDGER_MAX_TOLD_TEXTS,
      );
    }
  }

  private touch(childKey: string): MutableChildNoticeRecord {
    const existing = this.records.get(childKey);
    if (existing) {
      this.records.delete(childKey);
      this.records.set(childKey, existing);
      return existing;
    }
    const created: MutableChildNoticeRecord = {
      openReports: new Map(),
      toldTexts: [],
    };
    this.records.set(childKey, created);
    while (this.records.size > CHILD_NOTICE_LEDGER_MAX_CHILDREN) {
      const oldest = this.records.keys().next().value;
      if (oldest === undefined) break;
      this.records.delete(oldest);
    }
    return created;
  }
}
