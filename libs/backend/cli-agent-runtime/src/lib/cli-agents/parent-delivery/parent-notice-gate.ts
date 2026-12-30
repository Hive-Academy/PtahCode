import { inject, injectable } from 'tsyringe';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  JOINED_NOTICE_HEADER_PREFIX,
  joinedNoticeHeader,
  joinedNoticePartHeader,
  parseJoinedLaneNotices,
  type AIMessageOrigin,
  type IAgentAdapter,
  type SessionId,
} from '@ptah-extension/shared';

export {
  JOINED_NOTICE_HEADER_PREFIX,
  joinedNoticeHeader,
  joinedNoticePartHeader,
};

export const JOINED_NOTICE_MAX_CHARS = 200_000;
export const JOINED_CARRIED_SECTION_HEADER =
  '--- Not new, written after the report ---';

export interface QuietCarryItem {
  /** Identity for a restore; labels are not unique. */
  readonly childSessionId: string;
  readonly childLabel: string;
  readonly text: string;
}

export interface QuietCarrySource {
  takeQuietCarried(parentSessionId: string): readonly QuietCarryItem[];
  restoreQuietCarried?(
    parentSessionId: string,
    items: readonly QuietCarryItem[],
  ): void;
}

export interface GateNotice {
  readonly id?: string;
  readonly text: string;
  readonly label: string;
  readonly origin: AIMessageOrigin;
  readonly render?: () => string | undefined;
  readonly resolveContent?: () => string;
  readonly clientMessageId?: string;
  readonly files?: string[];
}

interface PendingJoinedItem {
  readonly notice: GateNotice;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

interface OpenBatch {
  readonly key: string;
  readonly adapter: IAgentAdapter;
  readonly target: SessionId;
  readonly parentSessionId: string;
  readonly items: GateNotice[];
  readonly joinedItems: PendingJoinedItem[];
  readonly seenPromises: Map<string, Promise<void>>;
  approxChars: number;
  state: 'sending' | 'queued' | 'closed' | 'dead';
  rendered: boolean;
  renderedText?: string;
  consumedCarry?: readonly QuietCarryItem[];
  readonly hook: () => string | undefined;
  headPromise: Promise<void>;
}

/** Notices of each batch by its delivery hook, readable without rendering it. */
const noticesByHook = new WeakMap<OpenBatch['hook'], readonly GateNotice[]>();

/**
 * The notices behind the delivery hook of a queued batch turn, or `undefined`
 * for a hook that is not from this gate. Consumes no carried note.
 */
export function noticesOfBatchHook(
  hook: () => string | undefined,
): readonly Pick<GateNotice, 'label' | 'text'>[] | undefined {
  return noticesByHook.get(hook);
}

function joinNotices(
  parts: readonly { readonly label: string; readonly text: string }[],
): string {
  return `${joinedNoticeHeader(parts.length)}\n\n${parts
    .map(
      ({ label, text }, index) =>
        `${joinedNoticePartHeader(index + 1, parts.length, label)}\n${text}`,
    )
    .join('\n\n')}`;
}

function withCarriedSection(
  batchText: string,
  carriedLines: readonly string[],
): string {
  return `${batchText}\n\n${JOINED_CARRIED_SECTION_HEADER}\n${carriedLines.join('\n')}`;
}

/**
 * Whether the reader of a joined batch accepts this notice as a first, middle
 * or last part. One part that it refuses makes the whole batch unreadable. The
 * probe ends with a carried section: a body that forges one is then refused, so
 * its text is never shown outside its envelope.
 */
function isJoinable({ label, text }: GateNotice): boolean {
  const part = { label, text };
  const probe = withCarriedSection(joinNotices([part, part]), ['note']);
  return parseJoinedLaneNotices(probe) !== null;
}

/**
 * Coalesces concurrent or busy-parent peer notices into a single queued turn
 * when the target session's adapter supports `renderAtDelivery` batching.
 */
@injectable()
export class ParentNoticeGate {
  private readonly batches = new Map<string, OpenBatch>();
  private carrySource: QuietCarrySource | null = null;

  constructor(
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger: Logger | null = null,
  ) {}

  /** Register or replace the carried-quiet source (used to avoid DI cycles). */
  setCarrySource(source: QuietCarrySource | null): void {
    this.carrySource = source;
  }

  /** Test seam: whether an open batch currently exists for `key`. */
  hasOpenBatch(key: string): boolean {
    return this.batches.has(key);
  }

  /** Test seam: number of currently open batches. */
  openBatchCount(): number {
    return this.batches.size;
  }

  /** Test seam: discard all open batch references. */
  clear(): void {
    for (const batch of this.batches.values()) {
      batch.state = 'closed';
    }
    this.batches.clear();
  }

  async send(
    adapter: IAgentAdapter,
    parentSessionId: string,
    notice: GateNotice,
  ): Promise<void> {
    this.pruneInactiveBatches();
    const target = parentSessionId as SessionId;
    if (!adapter.batchesPeerNotices?.(target)) {
      await this.sendDirect(adapter, target, notice);
      return;
    }

    const key = adapter.peerNoticeKey?.(target) ?? parentSessionId;
    // A notice that cannot be a part of a joined batch, such as plain text (a
    // budget or inactivity notice), is a turn of its own. No later notice joins
    // a batch that is ahead of it.
    const joinable = isJoinable(notice);
    const existing = this.batches.get(key);
    if (existing) {
      if (existing.state === 'sending') {
        if (joinable) return this.appendToBatch(existing, notice);
        // The head send in flight still settles the callers that joined.
        this.closeBatch(existing);
      } else if (existing.state === 'queued') {
        const alive =
          adapter.isSessionActive(target) &&
          adapter.isTurnQueued?.(target, existing.hook) === true;
        if (alive && joinable) {
          return this.appendToBatch(existing, notice);
        }
        if (!alive) this.restoreConsumedCarry(existing, parentSessionId);
        this.closeBatch(existing);
      }
    }
    if (!joinable) {
      await this.sendDirect(adapter, target, notice);
      return;
    }

    return this.openBatch(adapter, target, parentSessionId, key, notice);
  }

  private async sendDirect(
    adapter: IAgentAdapter,
    target: SessionId,
    notice: GateNotice,
  ): Promise<void> {
    await adapter.sendMessageToSession(target, notice.text, {
      origin: notice.origin,
      ...(notice.clientMessageId !== undefined && {
        clientMessageId: notice.clientMessageId,
      }),
      ...(notice.resolveContent !== undefined && {
        resolveContent: notice.resolveContent,
      }),
      ...(notice.render !== undefined && {
        renderAtDelivery: notice.render,
      }),
      ...(notice.files !== undefined && {
        files: notice.files,
      }),
    });
  }

  private openBatch(
    adapter: IAgentAdapter,
    target: SessionId,
    parentSessionId: string,
    key: string,
    notice: GateNotice,
  ): Promise<void> {
    let resolveHead!: () => void;
    let rejectHead!: (error: unknown) => void;
    const headPromise = new Promise<void>((resolve, reject) => {
      resolveHead = resolve;
      rejectHead = reject;
    });

    const dedupeId = this.dedupeIdOf(notice);
    const seenPromises = new Map<string, Promise<void>>();
    if (dedupeId !== undefined) {
      seenPromises.set(dedupeId, headPromise);
    }

    const batch: OpenBatch = {
      key,
      adapter,
      target,
      parentSessionId,
      items: [notice],
      joinedItems: [],
      seenPromises,
      approxChars: notice.text.length,
      state: 'sending',
      rendered: false,
      hook: () => {
        if (batch.rendered) {
          return batch.renderedText;
        }
        batch.rendered = true;
        this.closeBatch(batch);
        const text = this.renderBatch(batch, parentSessionId);
        batch.renderedText = text;
        return text;
      },
      headPromise,
    };
    noticesByHook.set(batch.hook, batch.items);

    if (batch.approxChars < JOINED_NOTICE_MAX_CHARS) {
      this.batches.set(key, batch);
    } else {
      batch.state = 'closed';
    }

    void (async () => {
      try {
        await adapter.sendMessageToSession(target, notice.text, {
          origin: notice.origin,
          ...(notice.clientMessageId !== undefined && {
            clientMessageId: notice.clientMessageId,
          }),
          ...(notice.resolveContent !== undefined && {
            resolveContent: notice.resolveContent,
          }),
          ...(notice.files !== undefined && {
            files: notice.files,
          }),
          renderAtDelivery: batch.hook,
        });
      } catch (error: unknown) {
        // degradation-audit: reported - logged at warn and rejects head and joined callers with the caught error.
        this.logger?.warn('[ParentNoticeGate] Head notice send failed', {
          parentSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
        this.restoreConsumedCarry(batch, parentSessionId);
        this.closeBatch(batch);
        for (const item of batch.joinedItems.splice(0)) {
          item.reject(error);
        }
        rejectHead(error);
        return;
      }

      if (batch.rendered) {
        this.closeBatch(batch);
        for (const item of batch.joinedItems.splice(0)) {
          item.resolve();
        }
        resolveHead();
        return;
      }

      const queued =
        adapter.isSessionActive(target) &&
        adapter.isTurnQueued?.(target, batch.hook) === true;

      if (!queued) {
        this.markBatchDead(batch);
        this.restoreConsumedCarry(batch, parentSessionId);
        // Truncate to the head item before re-sending joined items so a later
        // hook invocation on the old turn renders only the head.
        batch.items.length = 1;
        const joined = batch.joinedItems.splice(0);
        for (const item of joined) {
          void this.send(adapter, parentSessionId, item.notice).then(
            item.resolve,
            item.reject,
          );
        }
        resolveHead();
        return;
      }

      if (batch.state === 'sending') {
        batch.state = 'queued';
      }
      for (const item of batch.joinedItems.splice(0)) {
        item.resolve();
      }
      resolveHead();
    })();

    return headPromise;
  }

  private appendToBatch(batch: OpenBatch, notice: GateNotice): Promise<void> {
    const dedupeId = this.dedupeIdOf(notice);
    if (dedupeId !== undefined) {
      const existingPromise = batch.seenPromises.get(dedupeId);
      if (existingPromise) {
        return existingPromise;
      }
    }

    batch.items.push(notice);
    batch.approxChars += notice.text.length;

    let itemPromise: Promise<void>;
    if (batch.state === 'queued') {
      itemPromise = batch.headPromise;
    } else {
      let resolveItem!: () => void;
      let rejectItem!: (error: unknown) => void;
      itemPromise = new Promise<void>((resolve, reject) => {
        resolveItem = resolve;
        rejectItem = reject;
      });
      batch.joinedItems.push({
        notice,
        resolve: resolveItem,
        reject: rejectItem,
      });
    }

    if (dedupeId !== undefined) {
      batch.seenPromises.set(dedupeId, itemPromise);
    }
    if (batch.approxChars >= JOINED_NOTICE_MAX_CHARS) {
      this.closeBatch(batch);
    }
    return itemPromise;
  }

  private closeBatch(batch: OpenBatch): void {
    if (batch.state !== 'dead') {
      batch.state = 'closed';
    }
    if (this.batches.get(batch.key) === batch) {
      this.batches.delete(batch.key);
    }
  }

  private pruneInactiveBatches(): void {
    for (const batch of [...this.batches.values()]) {
      if (batch.state !== 'queued') continue;
      const alive =
        batch.adapter.isSessionActive(batch.target) &&
        batch.adapter.isTurnQueued?.(batch.target, batch.hook) === true;
      if (!alive) {
        this.restoreConsumedCarry(batch, batch.parentSessionId);
        this.closeBatch(batch);
      }
    }
  }

  private markBatchDead(batch: OpenBatch): void {
    batch.state = 'dead';
    if (this.batches.get(batch.key) === batch) {
      this.batches.delete(batch.key);
    }
  }

  private dedupeIdOf(notice: GateNotice): string | undefined {
    return notice.id ?? notice.clientMessageId;
  }

  private renderBatch(batch: OpenBatch, parentSessionId: string): string {
    const carriedLines = this.renderQuietCarried(batch, parentSessionId);
    const useJoined = batch.items.length > 1 || carriedLines.length > 0;
    const base = !useJoined
      ? this.renderItem(batch.items[0])
      : joinNotices(
          batch.items.map((item) => ({
            label: item.label,
            text: this.renderItem(item),
          })),
        );
    if (carriedLines.length === 0) return base;
    return withCarriedSection(base, carriedLines);
  }

  private renderQuietCarried(
    batch: OpenBatch,
    parentSessionId: string,
  ): readonly string[] {
    if (!this.carrySource) return [];
    let carried: readonly QuietCarryItem[];
    try {
      carried = this.carrySource.takeQuietCarried(parentSessionId);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the notice batch still delivers without carried notes.
      this.logger?.warn(
        '[ParentNoticeGate] Failed to read quiet carried notes',
        {
          parentSessionId,
          error: error instanceof Error ? error.message : String(error),
        },
      );
      return [];
    }
    const lines: string[] = [];
    const consumed: QuietCarryItem[] = [];
    for (const item of carried) {
      try {
        const label =
          String(item.childLabel)
            .replace(/[\r\n]+/g, ' ')
            .trim() || 'child';
        // Indented continuation lines cannot frame a part or a new carried section.
        const text = String(item.text)
          .trim()
          .replace(/\r\n?|\n/g, '\n  ');
        if (text.length > 0) {
          lines.push(`Not new, written after the report (${label}): ${text}`);
          consumed.push(item);
        }
      } catch {
        // Isolate malformed carried items so the notice batch still delivers.
      }
    }
    if (consumed.length > 0) {
      batch.consumedCarry = consumed;
    }
    return lines;
  }

  private restoreConsumedCarry(
    batch: OpenBatch,
    parentSessionId: string,
  ): void {
    const consumed = batch.consumedCarry;
    if (!consumed || consumed.length === 0) return;
    batch.consumedCarry = undefined;
    try {
      this.carrySource?.restoreQuietCarried?.(parentSessionId, consumed);
    } catch (error: unknown) {
      this.logger?.warn(
        '[ParentNoticeGate] Failed to restore quiet carried notes',
        {
          parentSessionId,
          count: consumed.length,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }

  private renderItem(item: GateNotice): string {
    if (item.render) {
      try {
        const rendered = item.render();
        if (rendered !== undefined) return rendered;
      } catch {
        return item.text;
      }
    }
    if (item.resolveContent) {
      try {
        return item.resolveContent();
      } catch {
        return item.text;
      }
    }
    return item.text;
  }
}
