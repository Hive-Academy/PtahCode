import {
  initialGateState,
  laneChangesResult,
  laneEndResult,
  phaseOf,
  reduceGate,
  requestEdit,
  type GateEvent,
  type GateState,
} from './delegate-first-state';
import type { LaneChangesEvent, LaneEndedEvent } from './delegate-first.types';

function applyEvents(
  initial: GateState,
  events: readonly GateEvent[],
): GateState {
  return events.reduce(reduceGate, initial);
}

function makeEnded(overrides: Partial<LaneEndedEvent> = {}): LaneEndedEvent {
  return {
    runKey: 'agent-1:1000',
    parentId: 'tab-1',
    verdict: 'delivered',
    textLane: false,
    startedAt: 500,
    failureClass: null,
    ...overrides,
  };
}

function makeChanges(
  overrides: Partial<LaneChangesEvent> = {},
): LaneChangesEvent {
  return {
    runKey: 'agent-1:1000',
    parentId: 'tab-1',
    verdict: 'unverified',
    textLane: false,
    startedAt: 500,
    filesChanged: 1,
    ...overrides,
  };
}

describe('delegate-first-state', () => {
  it('starts in budget phase with no open reason and does not mutate input state', () => {
    const s0 = initialGateState();
    expect(phaseOf(s0)).toBe('budget');
    expect(s0.openReason).toBeNull();

    const r1 = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 10 });
    expect(r1.decision).toEqual({ allow: true, via: 'small-edit' });
    expect(s0.reservations).toHaveLength(0);

    const s2 = reduceGate(r1.state, {
      type: 'edit-done',
      toolUseId: 'u1',
      at: 100,
    });
    expect(r1.state.lastEditAt).toBeNull();
    expect(s2.lastEditAt).toBe(100);
  });

  describe('small edit budget and reservations', () => {
    it('allows up to 1 file, 2 edit calls, and 40 lines', () => {
      const s0 = initialGateState();
      const r1 = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 20 });
      expect(r1.decision).toEqual({ allow: true, via: 'small-edit' });
      const s1 = reduceGate(r1.state, {
        type: 'edit-done',
        toolUseId: 'u1',
        at: 100,
      });

      const r2 = requestEdit(s1, 'u2', { files: ['a.ts'], lines: 20 });
      expect(r2.decision).toEqual({ allow: true, via: 'small-edit' });
    });

    it('refuses a third call, a second file, and line 41', () => {
      const s0 = initialGateState();

      // Line 41
      const line41 = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 41 });
      expect(line41.decision).toEqual({ allow: false, refusal: 'lines' });

      // Second file
      const first = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 10 });
      const secondFile = requestEdit(first.state, 'u2', {
        files: ['b.ts'],
        lines: 10,
      });
      expect(secondFile.decision).toEqual({
        allow: false,
        refusal: 'second-file',
      });

      // Third call
      const secondCall = requestEdit(first.state, 'u2', {
        files: ['a.ts'],
        lines: 10,
      });
      expect(secondCall.decision).toEqual({ allow: true, via: 'small-edit' });
      const thirdCall = requestEdit(secondCall.state, 'u3', {
        files: ['a.ts'],
        lines: 5,
      });
      expect(thirdCall.decision).toEqual({ allow: false, refusal: 'calls' });
    });

    it('prevents two parallel requests from sharing the last call and ignores repeated toolUseId', () => {
      const s0 = initialGateState();
      const r1 = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 10 });
      expect(r1.decision).toEqual({ allow: true, via: 'small-edit' });

      // Repeated toolUseId does not reserve twice
      const r1Again = requestEdit(r1.state, 'u1', {
        files: ['a.ts'],
        lines: 10,
      });
      expect(r1Again.decision).toEqual({ allow: true, via: 'small-edit' });
      expect(r1Again.state.reservations).toHaveLength(1);

      // Second parallel call takes the last slot
      const r2 = requestEdit(r1Again.state, 'u2', {
        files: ['a.ts'],
        lines: 10,
      });
      expect(r2.decision).toEqual({ allow: true, via: 'small-edit' });

      // Third parallel call cannot share the last slot
      const r3 = requestEdit(r2.state, 'u3', { files: ['a.ts'], lines: 10 });
      expect(r3.decision).toEqual({ allow: false, refusal: 'calls' });
    });
  });

  describe('event table transitions', () => {
    it('USER_MESSAGE: resets small edit, releases reservations, resets commit window, keeps OPEN and remaining repair windows', () => {
      // Keeps OPEN
      const openState = applyEvents(initialGateState(), [
        { type: 'spawn-failed', cause: 'at-limit' },
        { type: 'commit-failed' },
      ]);
      const rOpen = requestEdit(openState, 'u1', {
        files: ['a.ts'],
        lines: 10,
      });
      expect(rOpen.decision).toEqual({ allow: true, via: 'small-edit' });
      const afterUserMsgOpen = reduceGate(rOpen.state, {
        type: 'user-message',
      });
      expect(phaseOf(afterUserMsgOpen)).toBe('open');
      expect(afterUserMsgOpen.openReason).toEqual({
        kind: 'spawn-failed',
        cause: 'at-limit',
      });
      expect(afterUserMsgOpen.commitWindowUsed).toBe(false);

      // Keeps remaining repair window and releases reservations
      let repairState = reduceGate(initialGateState(), {
        type: 'lane-ended',
        result: 'success',
      });
      const small = requestEdit(repairState, 's1', {
        files: ['a.ts'],
        lines: 10,
      });
      repairState = reduceGate(small.state, {
        type: 'edit-done',
        toolUseId: 's1',
        at: 100,
      });
      const rep = requestEdit(repairState, 'r1', {
        files: ['b.ts'],
        lines: 60,
      });
      expect(rep.decision).toEqual({ allow: true, via: 'repair' });
      // Pending reservation r1 is released on user-message; unused window remains available
      const afterMsg = reduceGate(rep.state, { type: 'user-message' });
      expect(phaseOf(afterMsg)).toBe('repair');
      expect(afterMsg.reservations).toHaveLength(0);
      expect(afterMsg.smallEdit.calls).toBe(0);
      expect(afterMsg.unusedWindows).toBe(1);
    });

    it('LANE_ENDED, success: moves any state to REPAIR, adds one window, resets small edit, closes OPEN', () => {
      const fromBudget = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'success' },
      ]);
      expect(phaseOf(fromBudget)).toBe('repair');
      expect(fromBudget.unusedWindows).toBe(1);

      // From OPEN -> closes OPEN and adds a window
      const fromOpen = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'no-result' },
        { type: 'lane-ended', result: 'success' },
      ]);
      expect(phaseOf(fromOpen)).toBe('repair');
      expect(fromOpen.openReason).toBeNull();
      expect(fromOpen.unusedWindows).toBe(1);

      // Resets small edit
      const usedSmall = requestEdit(fromBudget, 'u1', {
        files: ['a.ts'],
        lines: 40,
      });
      const settled = reduceGate(usedSmall.state, {
        type: 'edit-done',
        toolUseId: 'u1',
        at: 200,
      });
      const afterSecondSuccess = reduceGate(settled, {
        type: 'lane-ended',
        result: 'success',
      });
      expect(afterSecondSuccess.smallEdit.calls).toBe(0);
      expect(afterSecondSuccess.unusedWindows).toBe(2);
    });

    it('LANE_ENDED, no result: moves any state to OPEN', () => {
      const fromBudget = reduceGate(initialGateState(), {
        type: 'lane-ended',
        result: 'no-result',
      });
      expect(phaseOf(fromBudget)).toBe('open');
      expect(fromBudget.openReason).toEqual({ kind: 'lane-no-result' });

      const fromRepair = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'success' },
        { type: 'lane-ended', result: 'no-result' },
      ]);
      expect(phaseOf(fromRepair)).toBe('open');
      expect(fromRepair.openReason).toEqual({ kind: 'lane-no-result' });
    });

    it.each(['stopped', 'text', 'unproven'] as const)(
      'LANE_ENDED, %s: adds one window, resets small edit, keeps OPEN open',
      (result) => {
        const s0 = requestEdit(initialGateState(), 'u1', {
          files: ['a.ts'],
          lines: 30,
        }).state;
        const fromBudget = reduceGate(s0, { type: 'lane-ended', result });
        expect(phaseOf(fromBudget)).toBe('repair');
        expect(fromBudget.unusedWindows).toBe(1);
        expect(fromBudget.smallEdit.calls).toBe(0);

        const open = reduceGate(initialGateState(), {
          type: 'lane-ended',
          result: 'no-result',
        });
        const stillOpen = reduceGate(open, { type: 'lane-ended', result });
        expect(phaseOf(stillOpen)).toBe('open');
        expect(stillOpen.unusedWindows).toBe(1);
      },
    );

    it('LANE_CHANGES: no-result opens, success closes OPEN if no edit after startedAt and never adds a window', () => {
      // no-result moves BUDGET to OPEN without adding a window
      const toOpen = reduceGate(initialGateState(), {
        type: 'lane-changes',
        result: 'no-result',
        startedAt: 500,
      });
      expect(phaseOf(toOpen)).toBe('open');
      expect(toOpen.unusedWindows).toBe(0);

      // success in BUDGET adds no window
      const stayBudget = reduceGate(initialGateState(), {
        type: 'lane-changes',
        result: 'success',
        startedAt: 500,
      });
      expect(phaseOf(stayBudget)).toBe('budget');
      expect(stayBudget.unusedWindows).toBe(0);

      // success closes OPEN when edit-done happened before startedAt
      const openWithEarlyEdit = applyEvents(initialGateState(), [
        { type: 'edit-done', toolUseId: 'unknown', at: 400 },
        { type: 'lane-ended', result: 'no-result' },
        { type: 'lane-changes', result: 'success', startedAt: 500 },
      ]);
      expect(phaseOf(openWithEarlyEdit)).toBe('budget');
      expect(openWithEarlyEdit.openReason).toBeNull();
    });

    it('SPAWN_FAILED: moves any state to OPEN with cause', () => {
      const s = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'success' },
        { type: 'spawn-failed', cause: 'process-start' },
      ]);
      expect(phaseOf(s)).toBe('open');
      expect(s.openReason).toEqual({
        kind: 'spawn-failed',
        cause: 'process-start',
      });
    });

    it('COMMIT_OK: resets small edit and restores commit-failed window availability', () => {
      let s = requestEdit(initialGateState(), 'u1', {
        files: ['a.ts'],
        lines: 25,
      }).state;
      s = reduceGate(s, { type: 'edit-done', toolUseId: 'u1', at: 100 });
      s = reduceGate(s, { type: 'commit-failed' });
      expect(s.commitWindowUsed).toBe(true);

      s = reduceGate(s, { type: 'commit-ok' });
      expect(s.smallEdit.calls).toBe(0);
      expect(s.smallEdit.lines).toBe(0);
      expect(s.commitWindowUsed).toBe(false);
    });

    it('COMMIT_FAILED: grants one window at most once until COMMIT_OK or USER_MESSAGE', () => {
      let s = reduceGate(initialGateState(), { type: 'commit-failed' });
      expect(phaseOf(s)).toBe('repair');
      expect(s.unusedWindows).toBe(1);

      // Second commit-failed before commit-ok or user-message adds nothing
      s = reduceGate(s, { type: 'commit-failed' });
      expect(s.unusedWindows).toBe(1);

      // commit-ok allows another commit-failed window
      s = reduceGate(s, { type: 'commit-ok' });
      s = reduceGate(s, { type: 'commit-failed' });
      expect(s.unusedWindows).toBe(2);

      // user-message allows another commit-failed window
      s = reduceGate(s, { type: 'user-message' });
      s = reduceGate(s, { type: 'commit-failed' });
      expect(s.unusedWindows).toBe(3);
    });

    it('EDIT_DONE and EDIT_FAILED: settles/releases reservations and handles unknown toolUseId in OPEN', () => {
      const s0 = initialGateState();
      const r1 = requestEdit(s0, 'u1', { files: ['a.ts'], lines: 20 });
      const r2 = requestEdit(r1.state, 'u2', { files: ['a.ts'], lines: 20 });

      // u2 fails -> released, slot becomes free again
      const afterFail = reduceGate(r2.state, {
        type: 'edit-failed',
        toolUseId: 'u2',
      });
      expect(afterFail.lastEditAt).toBeNull();
      const r3 = requestEdit(afterFail, 'u3', { files: ['a.ts'], lines: 15 });
      expect(r3.decision).toEqual({ allow: true, via: 'small-edit' });

      // u1 succeeds -> settles and records lastEditAt
      const afterDone = reduceGate(r3.state, {
        type: 'edit-done',
        toolUseId: 'u1',
        at: 1234,
      });
      expect(afterDone.lastEditAt).toBe(1234);
      expect(afterDone.smallEdit.calls).toBe(1);

      // Unknown toolUseId in OPEN is legal and updates lastEditAt
      const open = reduceGate(afterDone, {
        type: 'spawn-failed',
        cause: 'no-ranked-lane',
      });
      const openEditDone = reduceGate(open, {
        type: 'edit-done',
        toolUseId: 'open-write-1',
        at: 5678,
      });
      expect(openEditDone.lastEditAt).toBe(5678);
    });

    it('TURN_ENDED: releases pending reservations without recording lastEditAt', () => {
      let s = requestEdit(initialGateState(), 'u1', {
        files: ['a.ts'],
        lines: 20,
      }).state;
      s = requestEdit(s, 'u2', { files: ['a.ts'], lines: 20 }).state;
      s = reduceGate(s, { type: 'turn-ended' });
      expect(s.reservations).toHaveLength(0);
      expect(s.smallEdit.calls).toBe(0);
      expect(s.lastEditAt).toBeNull();

      const next = requestEdit(s, 'u3', { files: ['a.ts'], lines: 40 });
      expect(next.decision).toEqual({ allow: true, via: 'small-edit' });
    });
  });

  describe('lane-result table', () => {
    it('returns text for delivered text lane', () => {
      expect(
        laneEndResult(makeEnded({ verdict: 'delivered', textLane: true })),
      ).toBe('text');
    });

    it('returns success for delivered non-text lane', () => {
      expect(
        laneEndResult(makeEnded({ verdict: 'delivered', textLane: false })),
      ).toBe('success');
    });

    it('returns no-result for failed and no-deliverable', () => {
      expect(laneEndResult(makeEnded({ verdict: 'failed' }))).toBe('no-result');
      expect(laneEndResult(makeEnded({ verdict: 'no-deliverable' }))).toBe(
        'no-result',
      );
    });

    it('returns stopped for stopped', () => {
      expect(laneEndResult(makeEnded({ verdict: 'stopped' }))).toBe('stopped');
    });

    it('returns no-result for unverified with toolCalls === 0', () => {
      expect(
        laneEndResult(
          makeEnded({ verdict: 'unverified', toolCalls: 0, textLane: false }),
        ),
      ).toBe('no-result');
      expect(
        laneEndResult(
          makeEnded({ verdict: 'unverified', toolCalls: 0, textLane: true }),
        ),
      ).toBe('no-result');
    });

    it('returns text for unverified text lane and unproven for unverified other lane', () => {
      expect(
        laneEndResult(
          makeEnded({ verdict: 'unverified', textLane: true, toolCalls: 3 }),
        ),
      ).toBe('text');
      expect(
        laneEndResult(
          makeEnded({ verdict: 'unverified', textLane: false, toolCalls: 3 }),
        ),
      ).toBe('unproven');
      expect(
        laneEndResult(makeEnded({ verdict: 'unverified', textLane: false })),
      ).toBe('unproven');
    });
  });

  describe('laneChangesResult', () => {
    it('returns null for text lanes, proven verdicts, and unknown file counts', () => {
      expect(laneChangesResult(makeChanges({ textLane: true }))).toBeNull();
      expect(
        laneChangesResult(makeChanges({ verdict: 'delivered' })),
      ).toBeNull();
      expect(laneChangesResult(makeChanges({ verdict: 'failed' }))).toBeNull();
      expect(laneChangesResult(makeChanges({ filesChanged: null }))).toBeNull();
    });

    it('returns no-result for 0 files and success for 1 or more files', () => {
      expect(laneChangesResult(makeChanges({ filesChanged: 0 }))).toBe(
        'no-result',
      );
      expect(laneChangesResult(makeChanges({ filesChanged: 1 }))).toBe(
        'success',
      );
      expect(laneChangesResult(makeChanges({ filesChanged: 4 }))).toBe(
        'success',
      );
    });
  });

  describe('repair window acceptance scenarios', () => {
    it('two completed lanes give two windows', () => {
      let s = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'success' },
        { type: 'lane-ended', result: 'success' },
      ]);
      expect(phaseOf(s)).toBe('repair');

      // Exhaust small edit first
      const small1 = requestEdit(s, 's1', { files: ['f0.ts'], lines: 40 });
      expect(small1.decision).toEqual({ allow: true, via: 'small-edit' });
      s = reduceGate(small1.state, {
        type: 'edit-done',
        toolUseId: 's1',
        at: 5,
      });

      // Window 1: 105 lines across f1.ts, f2.ts
      const e1 = requestEdit(s, 'r1', { files: ['f1.ts'], lines: 60 });
      expect(e1.decision).toEqual({ allow: true, via: 'repair' });
      s = reduceGate(e1.state, { type: 'edit-done', toolUseId: 'r1', at: 10 });

      const e2 = requestEdit(s, 'r2', { files: ['f2.ts'], lines: 45 });
      expect(e2.decision).toEqual({ allow: true, via: 'repair' });
      s = reduceGate(e2.state, { type: 'edit-done', toolUseId: 'r2', at: 20 });

      // Exceeds remaining 15 lines of window 1 -> advances to window 2
      const e3 = requestEdit(s, 'r3', { files: ['f3.ts'], lines: 80 });
      expect(e3.decision).toEqual({ allow: true, via: 'repair' });
      s = reduceGate(e3.state, { type: 'edit-done', toolUseId: 'r3', at: 30 });

      // Re-editing f3.ts uses no second file slot in window 2
      const e4 = requestEdit(s, 'r4', { files: ['f3.ts'], lines: 40 });
      expect(e4.decision).toEqual({ allow: true, via: 'repair' });
      s = reduceGate(e4.state, { type: 'edit-done', toolUseId: 'r4', at: 40 });

      // Both windows used -> next edit is refused as repair-used
      const refused = requestEdit(s, 'r5', {
        files: ['f4.ts'],
        lines: 10,
      });
      expect(refused.decision).toEqual({
        allow: false,
        refusal: 'repair-used',
      });
    });

    it('one unproven lane that changed files gives exactly one window', () => {
      const endResult = laneEndResult(
        makeEnded({ verdict: 'unverified', toolCalls: 2, textLane: false }),
      );
      expect(endResult).toBe('unproven');

      const changes = laneChangesResult(
        makeChanges({ verdict: 'unverified', filesChanged: 2 }),
      );
      expect(changes).toBe('success');
      if (changes === null) {
        throw new Error('Expected non-null laneChangesResult');
      }

      const s = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: endResult },
        { type: 'lane-changes', result: changes, startedAt: 500 },
      ]);
      expect(phaseOf(s)).toBe('repair');
      expect(s.unusedWindows).toBe(1);
    });

    it('an unproven lane with changed files does not close OPEN when an edit-done came after its startedAt', () => {
      const s = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'no-result' },
        { type: 'edit-done', toolUseId: 'open-edit', at: 1500 },
        { type: 'lane-ended', result: 'unproven' },
        { type: 'lane-changes', result: 'success', startedAt: 1000 },
      ]);
      expect(phaseOf(s)).toBe('open');
      expect(s.openReason).toEqual({ kind: 'lane-no-result' });
    });

    it('a delivered review lane gives a window and keeps OPEN', () => {
      const result = laneEndResult(
        makeEnded({ verdict: 'delivered', textLane: true }),
      );
      expect(result).toBe('text');

      const s = applyEvents(initialGateState(), [
        { type: 'spawn-failed', cause: 'at-limit' },
        { type: 'lane-ended', result },
      ]);
      expect(phaseOf(s)).toBe('open');
      expect(s.unusedWindows).toBe(1);
    });

    it('refuses a 121-line edit in REPAIR', () => {
      const s = reduceGate(initialGateState(), {
        type: 'lane-ended',
        result: 'success',
      });
      expect(phaseOf(s)).toBe('repair');

      const decision = requestEdit(s, 'r1', { files: ['a.ts'], lines: 121 });
      expect(decision.decision).toEqual({ allow: false, refusal: 'lines' });
    });

    it('uses small edit first in REPAIR before touching the repair window', () => {
      let s = reduceGate(initialGateState(), {
        type: 'lane-ended',
        result: 'success',
      });
      const r1 = requestEdit(s, 's1', { files: ['a.ts'], lines: 20 });
      expect(r1.decision).toEqual({ allow: true, via: 'small-edit' });
      s = reduceGate(r1.state, { type: 'edit-done', toolUseId: 's1', at: 10 });
      expect(s.unusedWindows).toBe(1);
    });

    it('keeps the highest-id repair window on USER_MESSAGE when parallel windows settle out of order (finding 15)', () => {
      let s = applyEvents(initialGateState(), [
        { type: 'lane-ended', result: 'success' },
        { type: 'lane-ended', result: 'success' },
      ]);
      const small = requestEdit(s, 's1', { files: ['s.ts'], lines: 40 });
      s = reduceGate(small.state, {
        type: 'edit-done',
        toolUseId: 's1',
        at: 10,
      });

      // Reserve window 1 (120 lines, full) then window 2 (50 lines, 70 remaining) in parallel
      const w1 = requestEdit(s, 'r1', { files: ['a.ts'], lines: 120 });
      expect(w1.decision).toEqual({ allow: true, via: 'repair' });
      const w2 = requestEdit(w1.state, 'r2', { files: ['b.ts'], lines: 50 });
      expect(w2.decision).toEqual({ allow: true, via: 'repair' });

      // Settle out of order: window 2 settles first, then window 1
      s = reduceGate(w2.state, { type: 'edit-done', toolUseId: 'r2', at: 20 });
      s = reduceGate(s, { type: 'edit-done', toolUseId: 'r1', at: 30 });

      // USER_MESSAGE keeps window 2 (id 2, 50 lines < 120) rather than dropping it for window 1 (id 1, 120 lines)
      s = reduceGate(s, { type: 'user-message' });
      expect(phaseOf(s)).toBe('repair');

      const smallAfter = requestEdit(s, 's2', { files: ['s2.ts'], lines: 40 });
      expect(smallAfter.decision).toEqual({ allow: true, via: 'small-edit' });
      const fitInW2 = requestEdit(smallAfter.state, 'r3', {
        files: ['c.ts'],
        lines: 70,
      });
      expect(fitInW2.decision).toEqual({ allow: true, via: 'repair' });
      const overW2 = requestEdit(fitInW2.state, 'r4', {
        files: ['c.ts'],
        lines: 1,
      });
      expect(overW2.decision).toEqual({ allow: false, refusal: 'repair-used' });
    });

    it('keeps pending small-edit reservations across COMMIT_OK and LANE_ENDED and settles them into the new small edit (finding 16)', () => {
      // 40-line edit in flight at COMMIT_OK, then a second 40-line edit is refused by small-edit
      const inFlight = requestEdit(initialGateState(), 'u1', {
        files: ['a.ts'],
        lines: 40,
      });
      expect(inFlight.decision).toEqual({ allow: true, via: 'small-edit' });

      const afterCommit = reduceGate(inFlight.state, { type: 'commit-ok' });
      const secondEdit = requestEdit(afterCommit, 'u2', {
        files: ['a.ts'],
        lines: 40,
      });
      expect(secondEdit.decision).toEqual({ allow: false, refusal: 'lines' });

      const settledAfterCommit = reduceGate(secondEdit.state, {
        type: 'edit-done',
        toolUseId: 'u1',
        at: 100,
      });
      expect(settledAfterCommit.smallEdit.calls).toBe(1);
      expect(settledAfterCommit.smallEdit.lines).toBe(40);

      // Pending small-edit reservation is also preserved across LANE_ENDED and settles into new small edit
      const inFlightBeforeLane = requestEdit(initialGateState(), 'u3', {
        files: ['a.ts'],
        lines: 40,
      });
      const afterLaneEnded = reduceGate(inFlightBeforeLane.state, {
        type: 'lane-ended',
        result: 'success',
      });
      expect(afterLaneEnded.reservations).toHaveLength(1);
      const settledAfterLane = reduceGate(afterLaneEnded, {
        type: 'edit-done',
        toolUseId: 'u3',
        at: 200,
      });
      expect(settledAfterLane.smallEdit.calls).toBe(1);
      expect(settledAfterLane.smallEdit.lines).toBe(40);
      expect(settledAfterLane.unusedWindows).toBe(1);
    });
  });
});
