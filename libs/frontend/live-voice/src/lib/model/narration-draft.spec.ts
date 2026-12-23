import { NarrationDraft } from './narration-draft';

describe('NarrationDraft', () => {
  it('starts empty as a text draft', () => {
    const snapshot = new NarrationDraft().snapshot();
    expect(snapshot).toMatchObject({
      text: '',
      segments: [],
      pendingClips: 0,
      failedClip: false,
      source: 'text',
    });
  });

  it('keeps capture order when three clips resolve in reverse (R-P1b-2, parity 29/30)', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    const c = draft.reserveClip();
    expect(draft.snapshot().pendingClips).toBe(3);

    expect(draft.settleClip(c, { state: 'text', text: 'three' })).toBe(true);
    expect(draft.snapshot().text).toBe('three');
    expect(draft.settleClip(b, { state: 'text', text: 'two' })).toBe(true);
    expect(draft.snapshot().text).toBe('two three');
    expect(draft.settleClip(a, { state: 'text', text: ' one ' })).toBe(true);

    const snapshot = draft.snapshot();
    expect(snapshot.text).toBe('one two three');
    expect(snapshot.pendingClips).toBe(0);
    expect(snapshot.source).toBe('voice');
    expect(snapshot.segments.map((s) => s.kind === 'clip' && s.id.seq)).toEqual(
      [a.seq, b.seq, c.seq],
    );
  });

  it('appends clips after an existing typed draft', () => {
    const draft = new NarrationDraft();
    draft.edit('Typed first');
    const clip = draft.reserveClip();
    draft.settleClip(clip, { state: 'text', text: 'then spoken' });
    expect(draft.snapshot().text).toBe('Typed first then spoken');
  });

  it('keeps user edits when a later clip fills its own slot', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'fix the bug' });
    const b = draft.reserveClip();
    draft.edit('fix the login bug');
    expect(draft.snapshot().text).toBe('fix the login bug');
    draft.settleClip(b, { state: 'text', text: 'in auth' });
    expect(draft.snapshot().text).toBe('fix the login bug in auth');
  });

  it('collapses a pending anchor at the edit boundary when an edit spans it', () => {
    const draft = new NarrationDraft();
    draft.reset('draft text');
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    draft.settleClip(b, { state: 'text', text: 'beta' });
    expect(draft.snapshot().text).toBe('draft text beta');

    draft.edit('draft Xta');
    let snapshot = draft.snapshot();
    expect(snapshot.text).toBe('draft Xta');
    expect(snapshot.pendingClips).toBe(1);

    expect(draft.settleClip(a, { state: 'text', text: 'alpha' })).toBe(true);
    snapshot = draft.snapshot();
    expect(snapshot.text).toBe('draft Xta alpha');
    expect(draft.settleClip(b, { state: 'text', text: 'late' })).toBe(false);
  });

  it('reproduces exactly the edited textarea value', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'hello' });
    draft.settleClip(b, { state: 'text', text: 'world' });
    draft.edit('helloworld!');
    expect(draft.snapshot().text).toBe('helloworld!');
    draft.edit('Say: helloworld!');
    expect(draft.snapshot().text).toBe('Say: helloworld!');
  });

  it('deletes filled text while an empty anchor still fills where the deletion collapsed', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'remove me' });
    draft.edit('');
    let snapshot = draft.snapshot();
    expect(snapshot.text).toBe('');
    expect(snapshot.segments).toHaveLength(1);
    expect(snapshot.pendingClips).toBe(1);

    draft.settleClip(b, { state: 'text', text: 'kept' });
    snapshot = draft.snapshot();
    expect(snapshot.text).toBe('kept');
  });

  it('removes a slot that settles to empty without leaving a space', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    const c = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'one' });
    draft.settleClip(c, { state: 'text', text: 'three' });
    expect(draft.snapshot().text).toBe('one three');
    expect(draft.settleClip(b, { state: 'text', text: '   ' })).toBe(true);
    const snapshot = draft.snapshot();
    expect(snapshot.text).toBe('one three');
    expect(snapshot.segments).toHaveLength(2);
  });

  it('marks a failed slot, then retries it back to pending and fills it', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    draft.settleClip(a, { state: 'failed' });
    let snapshot = draft.snapshot();
    expect(snapshot.failedClip).toBe(true);
    expect(snapshot.pendingClips).toBe(0);

    expect(draft.retryClip(a)).toBe(true);
    snapshot = draft.snapshot();
    expect(snapshot.failedClip).toBe(false);
    expect(snapshot.pendingClips).toBe(1);
    expect(draft.retryClip(a)).toBe(false);

    draft.settleClip(a, { state: 'text', text: 'recovered' });
    expect(draft.snapshot().text).toBe('recovered');
  });

  it('removes a failed slot and keeps the available text', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    const b = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'keep this' });
    draft.settleClip(b, { state: 'failed' });
    expect(draft.removeClip(b)).toBe(true);
    const snapshot = draft.snapshot();
    expect(snapshot.failedClip).toBe(false);
    expect(snapshot.text).toBe('keep this');
    expect(draft.removeClip(b)).toBe(false);
  });

  it('rejects late results after reset (R-P1b-3, parity 30)', () => {
    const draft = new NarrationDraft();
    draft.edit('discard me');
    const late = draft.reserveClip();
    const before = draft.snapshot();
    draft.reset();
    const after = draft.snapshot();
    expect(after.generation).toBe(before.generation + 1);
    expect(after.text).toBe('');
    expect(after.pendingClips).toBe(0);

    expect(draft.settleClip(late, { state: 'text', text: 'too late' })).toBe(
      false,
    );
    expect(draft.settleClip(late, { state: 'failed' })).toBe(false);
    expect(draft.retryClip(late)).toBe(false);
    expect(draft.removeClip(late)).toBe(false);
    expect(draft.snapshot().text).toBe('');
  });

  it('restores text and provenance for undo without reviving old slots', () => {
    const draft = new NarrationDraft();
    const a = draft.reserveClip();
    draft.settleClip(a, { state: 'text', text: 'spoken words' });
    const kept = draft.snapshot();
    draft.reset();
    draft.reset(kept.text, kept.source);
    const restored = draft.snapshot();
    expect(restored.text).toBe('spoken words');
    expect(restored.source).toBe('voice');
    expect(draft.settleClip(a, { state: 'text', text: 'again' })).toBe(false);
  });

  it('clears only the accepted generation and prefix (parity 31)', () => {
    const draft = new NarrationDraft();
    draft.edit('send me');
    const accepted = draft.snapshot();

    draft.edit('send it');
    expect(draft.clearAccepted(accepted)).toBe(false);
    expect(draft.snapshot().text).toBe('send it');

    const current = draft.snapshot();
    draft.reset('new session');
    expect(draft.clearAccepted(current)).toBe(false);
    expect(draft.snapshot().text).toBe('new session');

    const latest = draft.snapshot();
    expect(draft.clearAccepted(latest)).toBe(true);
    const cleared = draft.snapshot();
    expect(cleared.text).toBe('');
    expect(cleared.source).toBe('text');
    expect(cleared.revision).toBeGreaterThan(latest.revision);
  });

  it('keeps clips and text appended after the accepted snapshot (CCV-01)', () => {
    const draft = new NarrationDraft();
    const first = draft.reserveClip();
    draft.settleClip(first, { state: 'text', text: 'Run the tests' });
    const accepted = draft.snapshot();

    const late = draft.reserveClip();
    draft.settleClip(late, { state: 'text', text: 'and then lint' });
    const pending = draft.reserveClip();
    expect(draft.snapshot().revision).not.toBe(accepted.revision);

    expect(draft.clearAccepted(accepted)).toBe(true);
    const kept = draft.snapshot();
    expect(kept.text).toBe('and then lint');
    expect(kept.pendingClips).toBe(1);
    expect(kept.source).toBe('voice');
    expect(draft.settleClip(pending, { state: 'text', text: 'please' })).toBe(
      true,
    );
    expect(draft.snapshot().text).toBe('and then lint please');
  });

  it('keeps text typed onto the accepted user text', () => {
    const draft = new NarrationDraft();
    draft.edit('send me');
    const accepted = draft.snapshot();
    draft.edit('send me now');
    expect(draft.clearAccepted(accepted)).toBe(true);
    expect(draft.snapshot().text).toBe('now');
    expect(draft.snapshot().source).toBe('text');
  });

  it('bumps the revision on mutations but not on a no-op edit', () => {
    const draft = new NarrationDraft();
    const start = draft.snapshot().revision;
    draft.edit('');
    expect(draft.snapshot().revision).toBe(start);
    draft.edit('x');
    expect(draft.snapshot().revision).toBe(start + 1);
  });

  it('publishes immutable snapshots', () => {
    const draft = new NarrationDraft();
    draft.edit('frozen');
    const snapshot = draft.snapshot();
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.segments)).toBe(true);
    draft.edit('changed');
    expect(snapshot.text).toBe('frozen');
  });
});
