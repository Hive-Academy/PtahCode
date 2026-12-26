import type { FlatStreamEventUnion, SessionId } from '@ptah-extension/shared';

interface Sample {
  readonly model: string;
  readonly used: number;
  readonly window?: number;
}

/** One tracker per chat session, across turns of the same native session. */
export class AntigravityCompaction {
  private previous?: Sample;
  private manualFill?: Sample;
  private drop?: { before: Sample; after: Sample };

  observe(model: string | undefined, used: number, window?: number): void {
    const before = this.previous;
    // A zero on attach is not evidence of a reduction.
    const after =
      model && model !== 'default' && used > 0
        ? { model, used, window }
        : undefined;
    // Reattaching can repeat the pre-compact value before the new fill.
    // Keep waiting for the first distinct sample to establish a baseline.
    if (this.manualFill) {
      if (
        !after ||
        (after.model === this.manualFill.model && used === this.manualFill.used)
      )
        return;
      this.manualFill = undefined;
    }
    this.previous = after;
    if (
      !before ||
      !after ||
      before.model !== model ||
      before.window !== window
    ) {
      this.drop = undefined;
      return;
    }
    // Automatic compaction was not observed live. Require both a large
    // absolute drop and a third of the prior fill. The captured manual
    // boundary (23,504 -> 12,955) clears both, small fluctuations do not.
    // Recheck the original baseline until the turn settles. A temporary
    // dip that recovers is not a transcript boundary. Partial growth after
    // a real compaction keeps the boundary.
    const baseline = this.drop?.before ?? before;
    const reduction = baseline.used - used;
    if (reduction < 8192) this.drop = undefined;
    else if (reduction >= baseline.used / 3)
      this.drop = { before: baseline, after };
  }

  finish(
    sessionId: SessionId,
    turnId: string,
    text: string,
    completed: boolean,
    model?: string,
  ): FlatStreamEventUnion[] {
    const drop = this.drop;
    this.drop = undefined;
    const manual = /^\/compact(?:\s|$)/.test(text.trimStart());
    if (model && this.previous?.model !== model) this.previous = undefined;
    if (!completed) return [];
    if (!manual && (!drop || !this.previous)) return [];
    const trigger = manual ? 'manual' : 'auto';
    const preTokens = drop?.before.used ?? this.previous?.used;
    // agy reports the manual turn's pre-compaction fill. The next turn
    // reveals the reduction and must not produce a second marker.
    if (manual && !drop) {
      this.manualFill = this.previous;
      this.previous = undefined;
    }
    const messageId = `provider-session-compact:${turnId}`;
    const base = {
      messageId,
      sessionId,
      timestamp: Date.now(),
      source: 'stream' as const,
    };
    // Completion resets the renderer's transcript. Emit a matched pair only
    // once the turn succeeds. No SDK measurement exists for an inferred drop.
    return [
      {
        ...base,
        id: messageId + ':start',
        eventType: 'compaction_start',
        trigger,
        preTokens: preTokens ?? 0,
      },
      {
        ...base,
        id: messageId + ':end',
        eventType: 'compaction_complete',
        trigger,
        boundaryId: messageId,
        preTokens,
        ...(drop && { postTokens: drop.after.used }),
      },
    ];
  }
}
