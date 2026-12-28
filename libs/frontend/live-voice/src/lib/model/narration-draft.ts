/**
 * Pure model of the Command Center narration draft: user text plus clip slots that are
 * reserved when a capture clip closes and filled when its transcript arrives, in any order.
 * The visible text is the plain concatenation of user text and filled clip text; pending and
 * failed slots are invisible anchors. No Angular or I/O.
 */

export type DraftSource = 'voice' | 'text';

export interface ClipSlotId {
  readonly generation: number;
  readonly seq: number;
}

export type DraftSegment =
  | { readonly kind: 'user'; readonly text: string }
  | {
      readonly kind: 'clip';
      readonly id: ClipSlotId;
      readonly state: 'pending' | 'text' | 'failed';
      readonly text: string;
    };

export interface NarrationDraftSnapshot {
  readonly generation: number;
  readonly revision: number;
  readonly segments: readonly DraftSegment[];
  readonly text: string;
  readonly pendingClips: number;
  readonly failedClip: boolean;
  readonly source: DraftSource;
}

export type ClipSettlement =
  { state: 'text'; text: string } | { state: 'failed' };

type ClipSegment = Extract<DraftSegment, { kind: 'clip' }>;

/** Clips without a transcript; the user retries or removes them. */
export function failedClipsOf(
  draft: NarrationDraftSnapshot,
): readonly ClipSegment[] {
  return draft.segments.filter(
    (segment): segment is ClipSegment =>
      segment.kind === 'clip' && segment.state === 'failed',
  );
}

/** Characters before which a settled clip needs no separating space. */
const NO_SPACE_BEFORE = /^[\s,.;:!?…)\]}]/u;

function isVisible(segment: DraftSegment): boolean {
  return (
    segment.text.length > 0 &&
    (segment.kind === 'user' || segment.state === 'text')
  );
}

function sameSlot(a: ClipSlotId, b: ClipSlotId): boolean {
  return a.generation === b.generation && a.seq === b.seq;
}

/** Drops empty visible pieces and merges adjacent user text. */
function normalize(segments: readonly DraftSegment[]): DraftSegment[] {
  const result: DraftSegment[] = [];
  for (const segment of segments) {
    if (segment.kind === 'user' && !segment.text) continue;
    if (segment.kind === 'clip' && segment.state === 'text' && !segment.text)
      continue;
    const previous = result[result.length - 1];
    if (segment.kind === 'user' && previous?.kind === 'user') {
      result[result.length - 1] = {
        kind: 'user',
        text: previous.text + segment.text,
      };
    } else {
      result.push(segment);
    }
  }
  return result;
}

function withText(segment: DraftSegment, text: string): DraftSegment {
  return segment.kind === 'user'
    ? { kind: 'user', text }
    : { ...segment, text };
}

function sameSegment(a: DraftSegment, b: DraftSegment): boolean {
  if (a.kind === 'user' || b.kind === 'user')
    return a.kind === b.kind && a.text === b.text;
  return sameSlot(a.id, b.id) && a.state === b.state && a.text === b.text;
}

/** Drops the separator a remaining piece carried while it followed the cleared text. */
function trimLeading(segments: DraftSegment[]): DraftSegment[] {
  const index = segments.findIndex(isVisible);
  if (index < 0) return segments;
  const result = [...segments];
  result[index] = withText(result[index], result[index].text.trimStart());
  return result;
}

export class NarrationDraft {
  private generation = 0;
  private revision = 0;
  private nextSeq = 0;
  private segments: DraftSegment[] = [];
  private source: DraftSource = 'text';

  public snapshot(): NarrationDraftSnapshot {
    const segments = Object.freeze(
      this.segments.map((segment) => Object.freeze({ ...segment })),
    );
    return Object.freeze({
      generation: this.generation,
      revision: this.revision,
      segments,
      text: this.visibleText(),
      pendingClips: this.segments.filter(
        (s) => s.kind === 'clip' && s.state === 'pending',
      ).length,
      failedClip: this.segments.some(
        (s) => s.kind === 'clip' && s.state === 'failed',
      ),
      source: this.source,
    });
  }

  /**
   * Applies a textarea value as one splice in visible offsets. Text inside the changed range
   * is replaced; invisible slots covered by it collapse after the edit point in their order.
   */
  public edit(text: string): void {
    const previous = this.visibleText();
    if (text === previous) return;
    let start = 0;
    const shortest = Math.min(previous.length, text.length);
    while (start < shortest && previous[start] === text[start]) start++;
    let suffix = 0;
    while (
      suffix < shortest - start &&
      previous[previous.length - 1 - suffix] === text[text.length - 1 - suffix]
    ) {
      suffix++;
    }
    const end = previous.length - suffix;
    const inserted = text.slice(start, text.length - suffix);
    this.segments = normalize(
      start === end
        ? this.insertAt(start, inserted)
        : this.replaceRange(start, end, inserted),
    );
    this.revision++;
  }

  /** Reserves an invisible slot at the end of the draft for a clip that just closed. */
  public reserveClip(): ClipSlotId {
    const id: ClipSlotId = Object.freeze({
      generation: this.generation,
      seq: ++this.nextSeq,
    });
    this.segments.push({ kind: 'clip', id, state: 'pending', text: '' });
    this.revision++;
    return id;
  }

  /**
   * Fills a pending slot of the current generation. Empty text removes the slot without
   * leaving a space. Returns false for a stale, unknown or already settled slot.
   */
  public settleClip(id: ClipSlotId, result: ClipSettlement): boolean {
    const index = this.findClip(id, 'pending');
    if (index < 0) return false;
    const slot = this.segments[index] as ClipSegment;
    if (result.state === 'failed') {
      this.segments[index] = { ...slot, state: 'failed', text: '' };
    } else {
      const spoken = result.text.trim();
      if (!spoken) {
        this.segments.splice(index, 1);
      } else {
        const before = this.visibleText(0, index);
        const after = this.visibleText(index + 1);
        const lead = before && !/\s$/u.test(before) ? ' ' : '';
        const trail = after && !NO_SPACE_BEFORE.test(after) ? ' ' : '';
        this.segments[index] = {
          ...slot,
          state: 'text',
          text: lead + spoken + trail,
        };
        this.source = 'voice';
      }
    }
    this.segments = normalize(this.segments);
    this.revision++;
    return true;
  }

  /** Puts a failed slot of the current generation back to pending. */
  public retryClip(id: ClipSlotId): boolean {
    const index = this.findClip(id, 'failed');
    if (index < 0) return false;
    this.segments[index] = {
      ...(this.segments[index] as ClipSegment),
      state: 'pending',
    };
    this.revision++;
    return true;
  }

  /** Removes a slot of the current generation, with any text it holds. */
  public removeClip(id: ClipSlotId): boolean {
    const index = this.findClip(id);
    if (index < 0) return false;
    this.segments.splice(index, 1);
    this.segments = normalize(this.segments);
    this.revision++;
    return true;
  }

  /**
   * Removes the accepted snapshot's segments from the front of the draft and keeps anything
   * appended after them (a later clip or text). Returns false, changing nothing, when the
   * generation moved on or the accepted segments are no longer the draft's prefix.
   */
  public clearAccepted(accepted: NarrationDraftSnapshot): boolean {
    if (accepted.generation !== this.generation) return false;
    const count = accepted.segments.length;
    if (count > this.segments.length) return false;
    for (let i = 0; i < count - 1; i++) {
      if (!sameSegment(accepted.segments[i], this.segments[i])) return false;
    }
    const rest = this.segments.slice(count);
    if (count > 0) {
      const last = accepted.segments[count - 1];
      const current = this.segments[count - 1];
      if (
        last.kind === 'user' &&
        current.kind === 'user' &&
        current.text.startsWith(last.text)
      ) {
        // Adjacent user text merges, so text typed after the send shares the last segment.
        rest.unshift({
          kind: 'user',
          text: current.text.slice(last.text.length),
        });
      } else if (!sameSegment(last, current)) {
        return false;
      }
    }
    this.segments = normalize(trimLeading(rest));
    if (!this.segments.some((s) => s.kind === 'clip' && s.state !== 'failed'))
      this.source = 'text';
    this.revision++;
    return true;
  }

  /** Starts a new generation: outstanding slots are retired and their late results rejected. */
  public reset(text = '', source: DraftSource = 'text'): void {
    this.generation++;
    this.revision++;
    this.segments = text ? [{ kind: 'user', text }] : [];
    this.source = source;
  }

  private findClip(id: ClipSlotId, state?: ClipSegment['state']): number {
    if (id.generation !== this.generation) return -1;
    return this.segments.findIndex(
      (s) =>
        s.kind === 'clip' &&
        sameSlot(s.id, id) &&
        (state === undefined || s.state === state),
    );
  }

  private visibleText(from = 0, to = this.segments.length): string {
    let text = '';
    for (let i = from; i < to; i++) {
      const segment = this.segments[i];
      if (isVisible(segment)) text += segment.text;
    }
    return text;
  }

  /** Pure insertion: inside or at the start of a visible piece, else after trailing slots. */
  private insertAt(offset: number, inserted: string): DraftSegment[] {
    const segments = [...this.segments];
    let position = 0;
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (!isVisible(segment)) continue;
      const length = segment.text.length;
      if (offset < position + length) {
        const local = offset - position;
        segments[i] = withText(
          segment,
          segment.text.slice(0, local) + inserted + segment.text.slice(local),
        );
        return segments;
      }
      position += length;
    }
    const last = segments[segments.length - 1];
    if (last && isVisible(last)) {
      segments[segments.length - 1] = withText(last, last.text + inserted);
    } else {
      segments.push({ kind: 'user', text: inserted });
    }
    return segments;
  }

  /** Replacement of a non-empty visible range [start, end). */
  private replaceRange(
    start: number,
    end: number,
    inserted: string,
  ): DraftSegment[] {
    const result: DraftSegment[] = [];
    const collapsed: DraftSegment[] = [];
    let first: { index: number; prefix: string } | null = null;
    let suffix = '';
    let position = 0;
    for (const segment of this.segments) {
      if (!isVisible(segment)) {
        (first && position < end ? collapsed : result).push(segment);
        continue;
      }
      const segmentStart = position;
      const segmentEnd = position + segment.text.length;
      position = segmentEnd;
      if (segmentEnd <= start || segmentStart >= end) {
        result.push(segment);
        continue;
      }
      if (!first) {
        first = {
          index: result.length,
          prefix: segment.text.slice(0, start - segmentStart),
        };
        result.push(segment);
      }
      if (segmentEnd >= end) suffix = segment.text.slice(end - segmentStart);
      if (segmentEnd >= end) {
        result.push(...collapsed);
        collapsed.length = 0;
      }
    }
    result.push(...collapsed);
    if (first) {
      result[first.index] = withText(
        result[first.index],
        first.prefix + inserted + suffix,
      );
    }
    return result;
  }
}
