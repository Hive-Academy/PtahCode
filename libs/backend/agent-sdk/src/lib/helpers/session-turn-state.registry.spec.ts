/**
 * SessionTurnStateRegistry — reducer table (TASK_2026_360 §2.1).
 *
 * Every transition in the plan, the revision invariant, and the three rules
 * the frontend depends on: `applySnapshot` never touches 'generating', `rekey`
 * merges a colliding real-id entry so no revision is ever reused across the
 * alias boundary (review F2), and the revision is monotonic per SESSION ID
 * across `clear` — including the bound on the floor map that makes it so
 * (TASK_2026_371 D1).
 */
import 'reflect-metadata';
import type {
  SdkBackgroundTaskSummary,
  SdkSessionCronSummary,
} from '@ptah-extension/shared';
import { isTurnStateEvent } from '@ptah-extension/shared';
import {
  REVISION_FLOOR_MAP_LIMIT,
  SessionTurnStateRegistry,
  TURN_RECORD_MAP_LIMIT,
  toTurnStateEvent,
} from './session-turn-state.registry';

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const TAB = '11111111-2222-4333-8444-555555555555';

const task = (id: string): SdkBackgroundTaskSummary => ({
  id,
  type: 'subagent',
  status: 'running',
  description: `task ${id}`,
});
const cron = (id: string): SdkSessionCronSummary => ({
  id,
  schedule: '*/5 * * * *',
  recurring: true,
  prompt: 'wake',
});

describe('SessionTurnStateRegistry', () => {
  let registry: SessionTurnStateRegistry;

  beforeEach(() => {
    registry = new SessionTurnStateRegistry();
  });

  describe('markGenerating', () => {
    it('returns a generating state on the first call of a turn', () => {
      const state = registry.markGenerating(SESSION);
      expect(state).toMatchObject({
        phase: 'generating',
        revision: 1,
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
      });
      expect(registry.get(SESSION)).toBe(state);
    });

    it('returns null on every later call until the turn settles', () => {
      registry.markGenerating(SESSION);
      expect(registry.markGenerating(SESSION)).toBeNull();
      expect(registry.markGenerating(SESSION)).toBeNull();
      expect(registry.get(SESSION)?.revision).toBe(1);
    });

    it('re-arms after settleTurn so the next turn emits generating again', () => {
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION);
      const next = registry.markGenerating(SESSION);
      expect(next?.phase).toBe('generating');
      expect(next?.revision).toBe(3);
    });

    it('does not discard a Stop snapshot that arrived before the consumer pulled message_start', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: 'completed',
      });
      registry.markGenerating(SESSION);
      expect(registry.settleTurn(SESSION).phase).toBe('awaiting-background');
    });
  });

  describe('recordStop / recordFailure', () => {
    it('never change the phase or the revision', () => {
      const generating = registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [cron('c1')],
        terminalReason: 'completed',
      });
      registry.recordFailure(SESSION, {
        error: 'server_error',
        terminalReason: 'model_error',
      });
      expect(registry.get(SESSION)).toBe(generating);
      expect(registry.get(SESSION)?.phase).toBe('generating');
    });
  });

  describe('hasHookSnapshot (TASK_2026_2378)', () => {
    it('is false for an unknown session and creates no record', () => {
      expect(registry.hasHookSnapshot(SESSION)).toBe(false);
      expect(registry.get(SESSION)).toBeUndefined();
    });

    it('is false while generating without a hook snapshot', () => {
      registry.markGenerating(SESSION);
      expect(registry.hasHookSnapshot(SESSION)).toBe(false);
    });

    it('is true after a Stop or a StopFailure snapshot and false once settled', () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
      });
      expect(registry.hasHookSnapshot(SESSION)).toBe(true);
      registry.settleTurn(SESSION, null);
      expect(registry.hasHookSnapshot(SESSION)).toBe(false);

      registry.markGenerating(SESSION);
      registry.recordFailure(SESSION, {
        error: 'server_error',
        terminalReason: null,
      });
      expect(registry.hasHookSnapshot(SESSION)).toBe(true);
    });
  });

  describe('openTurn (TASK_2026_2378 D11)', () => {
    it('peekOpenTurn is undefined for an unknown session and creates no record', () => {
      expect(registry.peekOpenTurn(SESSION)).toBeUndefined();
      expect(registry.get(SESSION)).toBeUndefined();
    });

    it('returns the same id to every caller while the turn stays open', () => {
      registry.markGenerating(SESSION);
      const first = registry.openTurn(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
      });
      expect(registry.openTurn(SESSION)).toBe(first);
    });

    it('closes on settleTurn/forceIdle so the next open allocates fresh', () => {
      const first = registry.openTurn(SESSION);
      registry.settleTurn(SESSION, null);
      expect(registry.peekOpenTurn(SESSION)).toBeUndefined();

      const second = registry.openTurn(SESSION);
      expect(second).toBeGreaterThan(first);
      registry.forceIdle(SESSION);
      expect(registry.peekOpenTurn(SESSION)).toBeUndefined();
    });

    it("keeps the live generating side's id across rekey", () => {
      const id = registry.openTurn('tab-1');
      registry.markGenerating('tab-1');
      registry.rekey('tab-1', SESSION);
      expect(registry.peekOpenTurn(SESSION)).toBe(id);
    });

    it('[review-codex-3.md finding 1] a hook that opens the turn before the stream consumer calls markGenerating, and a result that reads it after, see the same id', () => {
      // The Stop/StopFailure hook fires on its own channel before our stream
      // consumer has processed the turn's first chunk — nothing has called
      // markGenerating yet when the hook asks for the turn's id.
      const hookId = registry.openTurn(SESSION);
      // The consumer catches up and processes the chunk.
      registry.markGenerating(SESSION);
      // The result arrives last (one per query) and reads the id again.
      const resultId = registry.openTurn(SESSION);
      expect(resultId).toBe(hookId);
    });

    it('[supersedes D10 addendum] two consecutive pre-chunk failures each get their own id, since settleTurn closes the turn regardless of whether a chunk ever streamed', () => {
      const firstFailureId = registry.openTurn(SESSION); // turn A opens pre-chunk
      registry.settleTurn(SESSION, null); // turn A's result settles it, closing the turn
      const secondFailureId = registry.openTurn(SESSION); // turn B opens pre-chunk
      expect(secondFailureId).toBeGreaterThan(firstFailureId);
    });

    it('keeps openTurn ids strictly increasing across clear(), eviction, and rekey()', () => {
      const first = registry.openTurn(SESSION);
      registry.settleTurn(SESSION, null);
      registry.clear(SESSION);
      const afterClear = registry.openTurn(SESSION);
      expect(afterClear).toBeGreaterThan(first);
      registry.settleTurn(SESSION, null);

      for (let i = 0; i < TURN_RECORD_MAP_LIMIT + 1; i++) {
        registry.markGenerating(`evict-${i}`);
      }
      const afterEvict = registry.openTurn(SESSION);
      expect(afterEvict).toBeGreaterThan(afterClear);
      registry.settleTurn(SESSION, null);
      registry.clear(SESSION);

      const placeholderFirst = registry.openTurn(TAB);
      registry.settleTurn(TAB, null);
      registry.clear(TAB);
      registry.rekey(TAB, SESSION);
      const afterRekey = registry.openTurn(SESSION);
      expect(afterRekey).toBeGreaterThan(
        Math.max(afterEvict, placeholderFirst),
      );
    });
  });

  describe('settleTurn', () => {
    it('prefers the failure recap and consumes it before the next turn', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
        lastAssistantMessage: 'Stop recap',
      });
      registry.recordFailure(SESSION, {
        error: 'unknown',
        terminalReason: null,
        lastAssistantMessage: 'Failure recap',
      });
      expect(registry.settleTurn(SESSION).lastAssistantMessage).toBe(
        'Failure recap',
      );
      expect(registry.markGenerating(SESSION)?.lastAssistantMessage).toBeNull();
      expect(registry.settleTurn(SESSION).lastAssistantMessage).toBeNull();
    });

    it('falls back to the Stop recap when failure has no message', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
        lastAssistantMessage: 'Stop recap',
      });
      registry.recordFailure(SESSION, {
        error: 'unknown',
        terminalReason: null,
      });
      expect(registry.settleTurn(SESSION).lastAssistantMessage).toBe(
        'Stop recap',
      );
    });

    it.each([
      ['idle', [], [], undefined],
      ['awaiting-background', [task('t1')], [], undefined],
      ['awaiting-background', [task('t1')], [cron('c1')], undefined],
      ['sleeping', [], [cron('c1')], undefined],
      ['failed', [task('t1')], [cron('c1')], 'rate_limit'],
    ] as const)(
      'derives %s from the snapshots',
      (phase, tasks, crons, failure) => {
        registry.markGenerating(SESSION);
        registry.recordStop(SESSION, {
          backgroundTasks: tasks,
          sessionCrons: crons,
          terminalReason: 'completed',
        });
        if (failure) {
          registry.recordFailure(SESSION, {
            error: failure,
            terminalReason: 'model_error',
          });
        }
        const state = registry.settleTurn(SESSION);
        expect(state.phase).toBe(phase);
        expect(state.backgroundTasks).toEqual(tasks);
        expect(state.sessionCrons).toEqual(crons);
        if (failure) {
          expect(state.error).toBe(failure);
          expect(state.terminalReason).toBe('model_error');
        } else {
          expect(state.error).toBeUndefined();
          expect(state.terminalReason).toBe('completed');
        }
      },
    );

    it('settles to idle with a null terminal reason when no Stop was recorded', () => {
      registry.markGenerating(SESSION);
      const state = registry.settleTurn(SESSION);
      expect(state).toMatchObject({ phase: 'idle', terminalReason: null });
    });

    it('consumes both snapshots — a second settle is a plain idle', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: 'completed',
      });
      registry.recordFailure(SESSION, {
        error: 'unknown',
        terminalReason: null,
      });
      expect(registry.settleTurn(SESSION).phase).toBe('failed');
      expect(registry.settleTurn(SESSION)).toMatchObject({
        phase: 'idle',
        backgroundTasks: [],
        terminalReason: null,
      });
    });
  });

  describe('applySnapshot', () => {
    it.each([true, false])(
      'prefers the empty level over Stop tasks when Stop arrives first: %s',
      (stopFirst) => {
        const recordStop = () =>
          registry.recordStop(SESSION, {
            backgroundTasks: [task('stale')],
            sessionCrons: [cron('c1')],
            terminalReason: null,
            lastAssistantMessage: 'Work finished.',
          });
        registry.markGenerating(SESSION);
        if (stopFirst) recordStop();
        registry.applySnapshot(SESSION, [], { levelSignal: true });
        expect(registry.markGenerating(SESSION)).toBeNull();
        if (!stopFirst) recordStop();

        expect(registry.settleTurn(SESSION)).toMatchObject({
          phase: 'sleeping',
          backgroundTasks: [],
          sessionCrons: [cron('c1')],
          lastAssistantMessage: 'Work finished.',
        });
      },
    );

    it('preserves a level received before generation when Stop is absent', () => {
      const tasks = [task('live')];
      registry.applySnapshot(SESSION, tasks, { levelSignal: true });
      expect(registry.markGenerating(SESSION)?.backgroundTasks).toEqual(tasks);
      expect(registry.settleTurn(SESSION)).toMatchObject({
        phase: 'awaiting-background',
        backgroundTasks: tasks,
      });
    });

    it('retains a level from a hook-opened turn across message_start', () => {
      registry.openTurn(SESSION);
      registry.applySnapshot(SESSION, [], { levelSignal: true });
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('stale')],
        sessionCrons: [],
        terminalReason: null,
      });
      expect(registry.settleTurn(SESSION).phase).toBe('idle');
    });

    it.each([true, false])(
      'uses Stop in a later turn without a level signal (generation observed: %s)',
      (generating) => {
        registry.markGenerating(SESSION);
        registry.applySnapshot(SESSION, [], { levelSignal: true });
        registry.settleTurn(SESSION);

        if (generating) registry.markGenerating(SESSION);
        else registry.openTurn(SESSION);
        const tasks = [task('new')];
        registry.recordStop(SESSION, {
          backgroundTasks: tasks,
          sessionCrons: [],
          terminalReason: null,
        });
        expect(registry.settleTurn(SESSION).backgroundTasks).toEqual(tasks);
      },
    );

    it('keeps the open-turn level when rekeying into a Stop snapshot', () => {
      registry.markGenerating(TAB);
      const tasks = [task('live')];
      registry.applySnapshot(TAB, tasks, { levelSignal: true });
      registry.openTurn(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: null,
      });

      registry.rekey(TAB, SESSION);
      expect(registry.settleTurn(SESSION).backgroundTasks).toEqual(tasks);
    });

    it('replaces the list during generation on each level signal', () => {
      registry.markGenerating(SESSION);
      for (const tasks of [[task('a')], [task('b')], []]) {
        registry.applySnapshot(SESSION, tasks, { levelSignal: true });
        expect(registry.get(SESSION)).toMatchObject({
          phase: 'generating',
          backgroundTasks: tasks,
        });
      }
    });

    it('preserves the settled recap when the last background task finishes', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: null,
        lastAssistantMessage: 'Work delegated.',
      });
      registry.settleTurn(SESSION, 'completed');
      expect(registry.applySnapshot(SESSION, [])).toMatchObject({
        phase: 'idle',
        terminalReason: 'completed',
        lastAssistantMessage: 'Work delegated.',
      });
    });

    it('returns null for a session the registry has never seen', () => {
      expect(registry.applySnapshot(SESSION, [])).toBeNull();
      expect(registry.get(SESSION)).toBeUndefined();
    });

    it('never touches generating', () => {
      const generating = registry.markGenerating(SESSION);
      expect(registry.applySnapshot(SESSION, [task('t1')])).toBeNull();
      expect(registry.applySnapshot(SESSION, [])).toBeNull();
      expect(registry.get(SESSION)).toBe(generating);
    });

    it('replaces the background tasks while awaiting-background', () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1'), task('t2')],
        sessionCrons: [],
        terminalReason: 'completed',
      });
      registry.settleTurn(SESSION);
      const next = registry.applySnapshot(SESSION, [task('t2')]);
      expect(next).toMatchObject({
        phase: 'awaiting-background',
        backgroundTasks: [task('t2')],
        terminalReason: 'completed',
      });
    });

    it('drops awaiting-background to idle when the last task settles and no crons remain', () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: 'completed',
      });
      registry.settleTurn(SESSION);
      expect(registry.applySnapshot(SESSION, [])?.phase).toBe('idle');
    });

    it('drops awaiting-background to sleeping when crons remain', () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [cron('c1')],
        terminalReason: 'completed',
      });
      registry.settleTurn(SESSION);
      const next = registry.applySnapshot(SESSION, []);
      expect(next?.phase).toBe('sleeping');
      expect(next?.sessionCrons).toEqual([cron('c1')]);
    });

    it('raises idle to awaiting-background when tasks appear', () => {
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION);
      expect(registry.applySnapshot(SESSION, [task('t1')])?.phase).toBe(
        'awaiting-background',
      );
    });

    it('never resurrects failed', () => {
      registry.markGenerating(SESSION);
      registry.recordFailure(SESSION, {
        error: 'billing_error',
        terminalReason: null,
      });
      registry.settleTurn(SESSION);
      const next = registry.applySnapshot(SESSION, [task('t1')]);
      expect(next?.phase).toBe('failed');
      expect(next?.error).toBe('billing_error');
    });
  });

  describe('forceIdle', () => {
    it('drops every snapshot and re-arms generating', () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [cron('c1')],
        terminalReason: 'completed',
      });
      const idle = registry.forceIdle(SESSION, 'aborted_streaming');
      expect(idle).toMatchObject({
        phase: 'idle',
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'aborted_streaming',
      });
      expect(registry.markGenerating(SESSION)?.phase).toBe('generating');
      expect(registry.settleTurn(SESSION).phase).toBe('idle');
    });

    it('defaults both outcome fields to null and discards pending recaps', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [],
        sessionCrons: [],
        terminalReason: 'completed',
        lastAssistantMessage: 'Stop recap',
      });
      registry.recordFailure(SESSION, {
        error: 'unknown',
        terminalReason: 'model_error',
        lastAssistantMessage: 'Failure recap',
      });
      const state = registry.forceIdle(SESSION);
      expect(state).toMatchObject({
        terminalReason: null,
        lastAssistantMessage: null,
      });
      expect(toTurnStateEvent(SESSION, state)).toMatchObject({
        terminalReason: null,
        lastAssistantMessage: null,
      });
      expect(registry.settleTurn(SESSION).lastAssistantMessage).toBeNull();
    });
  });

  describe('turnEndSequence', () => {
    // The sequence is read through `lastTurnEnd`; 0 when no end is known.
    const turnEndSequence = (id: string): number =>
      registry.lastTurnEnd(id)?.sequence ?? 0;

    it('advances only on a real turn end, not on a snapshot re-commit', () => {
      expect(turnEndSequence(SESSION)).toBe(0);
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION, 'completed');
      const afterSettle = turnEndSequence(SESSION);
      expect(afterSettle).toBeGreaterThan(0);

      const recommit = registry.applySnapshot(SESSION, [], {
        levelSignal: true,
      });
      expect(recommit?.phase).toBe('idle');
      registry.applySnapshot(SESSION, [task('t1')], { levelSignal: true });
      registry.applySnapshot(SESSION, []);
      expect(turnEndSequence(SESSION)).toBe(afterSettle);

      registry.forceIdle(SESSION);
      expect(turnEndSequence(SESSION)).toBeGreaterThan(afterSettle);
    });

    it('survives clear and moves to the real id on rekey', () => {
      registry.markGenerating(TAB);
      registry.settleTurn(TAB);
      const sequence = turnEndSequence(TAB);
      registry.clear(TAB);
      expect(turnEndSequence(TAB)).toBe(sequence);

      registry.rekey(TAB, SESSION);
      expect(turnEndSequence(TAB)).toBe(0);
      expect(turnEndSequence(SESSION)).toBe(sequence);
    });
  });

  describe('lastTurnEnd', () => {
    const turnEndSequence = (id: string): number =>
      registry.lastTurnEnd(id)?.sequence ?? 0;
    it('records what the caller knew about the turn each real end closed', () => {
      expect(registry.lastTurnEnd(SESSION)).toBeUndefined();
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION, 'aborted_streaming', {
        clientMessageId: 'prompt-a',
      });
      const retirement = registry.lastTurnEnd(SESSION);
      expect(retirement).toEqual({
        sequence: turnEndSequence(SESSION),
        clientMessageId: 'prompt-a',
        unattributed: false,
      });

      registry.settleTurn(SESSION, 'aborted_streaming', { unattributed: true });
      expect(registry.lastTurnEnd(SESSION)).toMatchObject({
        clientMessageId: null,
        unattributed: true,
      });

      // A snapshot re-commit keeps the last mark; forced idle writes a plain one.
      registry.applySnapshot(SESSION, [], { levelSignal: true });
      expect(registry.lastTurnEnd(SESSION)?.unattributed).toBe(true);
      registry.forceIdle(SESSION);
      expect(registry.lastTurnEnd(SESSION)).toEqual({
        sequence: turnEndSequence(SESSION),
        clientMessageId: null,
        unattributed: false,
      });
      expect(turnEndSequence(SESSION)).toBeGreaterThan(
        retirement?.sequence ?? 0,
      );
    });

    it('moves the newer mark to the real id on rekey', () => {
      registry.settleTurn(SESSION, 'completed');
      registry.settleTurn(TAB, 'aborted_streaming', { clientMessageId: 'p' });
      registry.rekey(TAB, SESSION);
      expect(registry.lastTurnEnd(TAB)).toBeUndefined();
      expect(registry.lastTurnEnd(SESSION)?.clientMessageId).toBe('p');
    });
  });

  describe('revision', () => {
    it('is monotonic per session and fresh on every returned state', () => {
      const revisions = [
        registry.markGenerating(SESSION)?.revision,
        registry.settleTurn(SESSION).revision,
        registry.applySnapshot(SESSION, [task('t1')])?.revision,
        registry.forceIdle(SESSION).revision,
        registry.markGenerating(SESSION)?.revision,
      ];
      expect(revisions).toEqual([1, 2, 3, 4, 5]);
    });

    it('is independent between sessions', () => {
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION);
      expect(registry.markGenerating('other')?.revision).toBe(1);
    });
  });

  describe('rekey', () => {
    it('moves the record from the placeholder to the real id', () => {
      const state = registry.markGenerating(TAB);
      registry.rekey(TAB, SESSION);
      expect(registry.get(TAB)).toBeUndefined();
      expect(registry.get(SESSION)).toBe(state);
      // The turn continues under the real id: no second 'generating'.
      expect(registry.markGenerating(SESSION)).toBeNull();
    });

    it('keeps the canonical state when both ids are generating at the same revision', () => {
      const real = registry.markGenerating(SESSION);
      registry.markGenerating(TAB);
      registry.rekey(TAB, SESSION);
      expect(registry.get(SESSION)).toEqual(real);
      expect(registry.get(TAB)).toBeUndefined();
      expect(registry.markGenerating(SESSION)).toBeNull();
    });

    describe('collision — a hook created the real-id entry first (review F2)', () => {
      it('carries the placeholder generating over an idle@0 canonical record and settles above every emitted revision', () => {
        // Stream: T generating@1 (the tab applied revision 1 under the alias).
        expect(registry.markGenerating(TAB)?.revision).toBe(1);
        // Stop hook resolved the real id first: S exists at idle@0 + snapshot.
        registry.recordStop(SESSION, {
          backgroundTasks: [task('bg-1')],
          sessionCrons: [],
          terminalReason: 'completed',
        });
        expect(registry.get(SESSION)).toMatchObject({
          phase: 'idle',
          revision: 0,
        });

        registry.rekey(TAB, SESSION);

        expect(registry.get(TAB)).toBeUndefined();
        expect(registry.get(SESSION)).toMatchObject({
          phase: 'generating',
          revision: 1,
        });

        const settled = registry.settleTurn(SESSION);
        expect(settled.phase).toBe('awaiting-background');
        expect(settled.backgroundTasks).toEqual([task('bg-1')]);
        expect(settled.terminalReason).toBe('completed');
        expect(settled.revision).toBeGreaterThan(1);
      });

      it('keeps the canonical generating state and takes the placeholder snapshot', () => {
        const real = registry.markGenerating(SESSION);
        registry.recordStop(TAB, {
          backgroundTasks: [],
          sessionCrons: [cron('c-1')],
          terminalReason: 'completed',
        });

        registry.rekey(TAB, SESSION);

        expect(registry.get(SESSION)).toEqual(real);
        expect(registry.get(SESSION)?.phase).toBe('generating');
        const settled = registry.settleTurn(SESSION);
        expect(settled.phase).toBe('sleeping');
        expect(settled.sessionCrons).toEqual([cron('c-1')]);
        expect(settled.revision).toBeGreaterThan(real?.revision ?? 0);
      });

      it('prefers the canonical snapshot and failure over the placeholder ones', () => {
        registry.recordStop(TAB, {
          backgroundTasks: [task('placeholder')],
          sessionCrons: [],
          terminalReason: null,
        });
        registry.recordFailure(TAB, {
          error: 'unknown',
          terminalReason: null,
        });
        registry.recordStop(SESSION, {
          backgroundTasks: [task('canonical')],
          sessionCrons: [],
          terminalReason: 'completed',
        });
        registry.recordFailure(SESSION, {
          error: 'rate_limit',
          terminalReason: 'max_turns',
        });

        registry.rekey(TAB, SESSION);

        const settled = registry.settleTurn(SESSION);
        expect(settled.phase).toBe('failed');
        expect(settled.error).toBe('rate_limit');
        expect(settled.terminalReason).toBe('max_turns');
        expect(settled.backgroundTasks).toEqual([task('canonical')]);
      });

      it('never emits a second generating after a merge that carried the dedupe flag', () => {
        registry.markGenerating(TAB);
        registry.recordStop(SESSION, {
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: null,
        });
        registry.rekey(TAB, SESSION);
        expect(registry.markGenerating(SESSION)).toBeNull();
        // The dedupe re-arms only at the turn boundary.
        registry.settleTurn(SESSION);
        expect(registry.markGenerating(SESSION)?.phase).toBe('generating');
      });
    });

    describe('revision monotonicity across rekey', () => {
      it('continues the placeholder counter when the real id has no record', () => {
        expect(registry.markGenerating(TAB)?.revision).toBe(1);
        registry.rekey(TAB, SESSION);
        expect(registry.get(SESSION)?.revision).toBe(1);
        expect(registry.settleTurn(SESSION).revision).toBe(2);
      });

      it('raises the baseline to the canonical counter when it is ahead', () => {
        registry.forceIdle(SESSION);
        registry.forceIdle(SESSION);
        expect(registry.forceIdle(SESSION).revision).toBe(3);
        expect(registry.markGenerating(TAB)?.revision).toBe(1);

        registry.rekey(TAB, SESSION);

        expect(registry.get(SESSION)).toMatchObject({
          phase: 'generating',
          revision: 3,
        });
        expect(registry.settleTurn(SESSION).revision).toBe(4);
      });

      it('does not resurrect a lower baseline under the real id after a clear', () => {
        // A previous query for SESSION emitted up to 4 and its loop exit
        // cleared the record. The resumed query streams under the tabId until
        // the SDK reports the id, so the merge must land above 4, not at 1.
        registry.markGenerating(SESSION);
        registry.settleTurn(SESSION);
        registry.markGenerating(SESSION);
        expect(registry.settleTurn(SESSION).revision).toBe(4);
        registry.clear(SESSION);

        expect(registry.markGenerating(TAB)?.revision).toBe(1);
        registry.rekey(TAB, SESSION);

        expect(registry.get(SESSION)).toMatchObject({
          phase: 'generating',
          revision: 4,
        });
        expect(registry.settleTurn(SESSION).revision).toBe(5);
      });

      it('does not resurrect a lower baseline under the placeholder id after a clear', () => {
        // The alias emitted 1 and 2 before its record was cleared; a hook then
        // created the real-id entry. The floor moves with the alias, so the
        // canonical record cannot re-issue 1.
        registry.markGenerating(TAB);
        expect(registry.settleTurn(TAB).revision).toBe(2);
        registry.clear(TAB);
        registry.recordStop(SESSION, {
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: null,
        });

        registry.rekey(TAB, SESSION);

        expect(registry.get(TAB)).toBeUndefined();
        expect(registry.markGenerating(SESSION)?.revision).toBe(3);
        // The dead alias keeps no floor of its own.
        expect(registry.markGenerating(TAB)?.revision).toBe(1);
      });

      it('raises the baseline to the placeholder counter when it is ahead', () => {
        registry.markGenerating(TAB);
        registry.settleTurn(TAB);
        expect(registry.markGenerating(TAB)?.revision).toBe(3);
        registry.recordStop(SESSION, {
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: null,
        });

        registry.rekey(TAB, SESSION);

        expect(registry.get(SESSION)?.revision).toBe(3);
        expect(registry.settleTurn(SESSION).revision).toBe(4);
      });
    });

    it('is a no-op for blank ids, equal ids, or an unknown placeholder', () => {
      registry.markGenerating(SESSION);
      registry.rekey('', SESSION);
      registry.rekey(SESSION, '');
      registry.rekey(SESSION, SESSION);
      registry.rekey('unknown', 'other');
      expect(registry.get(SESSION)?.phase).toBe('generating');
      expect(registry.get('other')).toBeUndefined();
    });
  });

  describe('clear', () => {
    it('forgets the session', () => {
      registry.markGenerating(SESSION);
      registry.clear(SESSION);
      expect(registry.get(SESSION)).toBeUndefined();
    });

    // TASK_2026_371 D1. `ChatStreamBroadcaster` clears on every clean loop
    // exit, and `chat:continue` auto-resumes under the SAME session id — so a
    // counter that restarted here lost `revision > last` in the webview's
    // per-session guard, the terminal `idle` was dropped before any side
    // effect, and the tab kept its spinner and Stop button forever while the
    // backend was idle.
    it('does not restart the counter, so a resumed turn can still idle the tab', () => {
      const before = registry.markGenerating(SESSION)?.revision ?? 0;
      registry.clear(SESSION);

      expect(registry.markGenerating(SESSION)?.revision).toBeGreaterThan(
        before,
      );
    });

    it('keeps revisions strictly increasing across a settle, a clear and a second turn', () => {
      const revisions = [
        registry.markGenerating(SESSION)?.revision,
        registry.settleTurn(SESSION).revision,
      ];
      registry.clear(SESSION);
      revisions.push(
        registry.markGenerating(SESSION)?.revision,
        registry.settleTurn(SESSION).revision,
      );
      registry.clear(SESSION);
      revisions.push(registry.markGenerating(SESSION)?.revision);

      expect(revisions).toEqual([1, 2, 3, 4, 5]);
    });

    it('leaves the floor per session — clearing one does not move another', () => {
      registry.markGenerating(SESSION);
      registry.clear(SESSION);
      expect(registry.markGenerating('other')?.revision).toBe(1);
    });

    it('bounds the floor map, evicting the least recently written entry', () => {
      // One commit each for LIMIT + 1 distinct sessions, oldest first. The
      // last insertion evicts the first session's floor and nothing else.
      const total = REVISION_FLOOR_MAP_LIMIT + 1;
      for (let i = 0; i < total; i++) {
        registry.markGenerating(`session-${i}`);
        registry.clear(`session-${i}`);
      }

      // Assert the SURVIVOR first: every read below writes a floor of its own,
      // which evicts the next entry in turn.
      expect(registry.markGenerating(`session-${total - 1}`)?.revision).toBe(2);
      expect(registry.markGenerating('session-0')?.revision).toBe(1);
    });

    // TASK_2026_371 F3. The case above writes each session exactly once, so
    // insertion order and write recency are identical and it passes even under
    // plain first-inserted-first-out. The two cases below pin the rule the
    // name claims: the `delete`-then-`set` re-insertion in `noteFloor`.
    it('evicts the least recently WRITTEN entry, not the first inserted', () => {
      // Stop one short of the limit. The second commit below MUST land while
      // the map is NOT full: on a full map a first-inserted-first-out
      // `noteFloor` would evict the key it is about to re-insert and append it
      // again, which imitates write-recency ordering for that one key and
      // hides the difference this case exists to show.
      for (let i = 0; i < REVISION_FLOOR_MAP_LIMIT - 1; i++) {
        registry.markGenerating(`session-${i}`);
        registry.clear(`session-${i}`);
      }

      // A second turn on session-0: the most recently WRITTEN key, still the
      // FIRST inserted one. Its floor is now 2.
      registry.markGenerating('session-0');
      registry.clear('session-0');

      // Fill the last slot, then overflow by one.
      registry.markGenerating(`session-${REVISION_FLOOR_MAP_LIMIT - 1}`);
      registry.clear(`session-${REVISION_FLOOR_MAP_LIMIT - 1}`);
      registry.markGenerating(`session-${REVISION_FLOOR_MAP_LIMIT}`);
      registry.clear(`session-${REVISION_FLOOR_MAP_LIMIT}`);

      // Ordering trap: every `markGenerating` READ writes a floor of its own
      // and can itself evict, so assert the VICTIM first. Reading an evicted
      // key inserts it fresh and evicts the next entry in turn, but session-0
      // sits near the recent end and survives that.
      // session-1 is the least recently written key, so it is the victim: no
      // floor left, so the counter restarts at 1.
      expect(registry.markGenerating('session-1')?.revision).toBe(1);
      // session-0 survived with its floor of 2, so the next commit is 3.
      // First-inserted-first-out would have evicted session-0 instead and this
      // would read 1, with session-1 reading 2.
      expect(registry.markGenerating('session-0')?.revision).toBe(3);
    });

    it('a commit on an EXISTING key in a full map evicts nothing', () => {
      // Exactly LIMIT distinct keys, so the map is full.
      for (let i = 0; i < REVISION_FLOOR_MAP_LIMIT; i++) {
        registry.markGenerating(`session-${i}`);
        registry.clear(`session-${i}`);
      }

      // An update, not an insertion. `noteFloor` shrinks the map before it
      // tests the limit, so this path can never evict.
      registry.markGenerating('session-0');
      registry.clear('session-0');

      // Ordering trap: each read below writes a floor of its own. Every key is
      // still present, so every read is an update and evicts nothing, which is
      // what makes the whole sweep safe to run in one pass. session-0
      // committed twice (floor 2), every other session once (floor 1).
      expect(registry.markGenerating('session-0')?.revision).toBe(3);
      for (let i = 1; i < REVISION_FLOOR_MAP_LIMIT; i++) {
        expect(registry.markGenerating(`session-${i}`)?.revision).toBe(2);
        registry.clear(`session-${i}`);
      }
    });
  });

  // TASK_2026_374. `clear` has ONE caller (`ChatStreamBroadcaster`'s loop exit)
  // and it did not cover the record's other creators — the Stop / StopFailure /
  // SubagentStop hooks, the harness stream, the Ptah-CLI stream loop, and every
  // `result` the transformer settles — nor the user-abort path, where the
  // broadcaster's own guard skipped both clears. The map grew for the life of
  // the process and `session:status` answered with a `turnState` for sessions
  // that had ended long ago.
  describe('record map bound', () => {
    it('bounds the record map, evicting the least recently used record', () => {
      // One turn each for LIMIT + 1 distinct sessions and NO clear — the leak
      // shape exactly: records created down a path that has no teardown.
      const total = TURN_RECORD_MAP_LIMIT + 1;
      for (let i = 0; i < total; i++) {
        registry.markGenerating(`session-${i}`);
      }

      expect(registry.get('session-0')).toBeUndefined();
      expect(registry.get(`session-${total - 1}`)?.phase).toBe('generating');
    });

    // The coupling this bound must not break (TASK_2026_371 review F1). An
    // evicted record re-seeds from the floor, so the floor is the ONLY thing
    // keeping the counter ahead of a tab that is still open and still holds the
    // revision it last accepted. `evictOldestRecord` writes the victim's
    // revision to the floor before dropping it, which both guarantees the floor
    // exists and moves it to the recent end of the floor map.
    it('folds the evicted record revision into the floor, so the counter does not restart', () => {
      for (let i = 0; i < TURN_RECORD_MAP_LIMIT + 1; i++) {
        registry.markGenerating(`session-${i}`);
      }

      // session-0's record is gone. Its next turn must still issue 2, not 1 —
      // a tab holding `lastTurnStateRevision: 1` drops everything at or below.
      expect(registry.markGenerating('session-0')?.revision).toBe(2);
    });

    it('evicts the least recently USED record, not the first inserted', () => {
      // Stop one short of the limit so the touch below lands on a map that is
      // NOT full: on a full map a first-inserted-first-out eviction would drop
      // the key it is about to re-insert and append it again, which imitates
      // use-recency ordering for that one key and hides the difference.
      for (let i = 0; i < TURN_RECORD_MAP_LIMIT - 1; i++) {
        registry.markGenerating(`session-${i}`);
      }

      // A second event on session-0: the most recently USED record, still the
      // FIRST inserted one.
      registry.settleTurn('session-0');

      // Fill the last slot, then overflow by one.
      registry.markGenerating(`session-${TURN_RECORD_MAP_LIMIT - 1}`);
      registry.markGenerating(`session-${TURN_RECORD_MAP_LIMIT}`);

      // session-1 is the least recently used, so it is the victim.
      expect(registry.get('session-1')).toBeUndefined();
      // First-inserted-first-out would have evicted session-0 instead. It is
      // the long-lived chat tab: in streaming-input mode its broadcast loop —
      // and therefore its single record — is created once and never re-created.
      expect(registry.get('session-0')?.phase).toBe('idle');
    });

    it('keeps a session touched only by snapshots recently used', () => {
      registry.forceIdle(SESSION);
      for (let i = 0; i < TURN_RECORD_MAP_LIMIT - 1; i++) {
        registry.markGenerating(`other-${i}`);
      }

      const snapshot = registry.applySnapshot(SESSION, [task('t1')]);
      expect(snapshot).toMatchObject({
        phase: 'awaiting-background',
        revision: 2,
        backgroundTasks: [task('t1')],
      });

      // This is the LIMIT-th other session touched since SESSION was created.
      // The snapshot update must make other-0, not SESSION, the LRU victim.
      registry.markGenerating(`other-${TURN_RECORD_MAP_LIMIT - 1}`);

      expect(registry.get(SESSION)).toBe(snapshot);
    });

    // The accepted residue of a phase-BLIND eviction, pinned rather than
    // guarded (TASK_2026_374). The floor carries `state.revision` and nothing
    // else, so a record evicted mid-turn also loses `stopSnapshot`, `failure`
    // and `generatingEmitted`. Making the victim choice skip `generating`
    // records was rejected: the only non-generating entry in a busy map is
    // typically the long-lived chat tab, and a record whose teardown never ran
    // — the leak this bound collects — is exactly one stuck in `generating`.
    // This spec is the thing that fails if that policy is changed quietly.
    it("drops a mid-turn record's snapshots on eviction, keeping only its revision", () => {
      registry.markGenerating(SESSION);
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: 'completed',
      });

      // LIMIT other ids touched before this session's `result` arrives.
      for (let i = 0; i < TURN_RECORD_MAP_LIMIT; i++) {
        registry.markGenerating(`other-${i}`);
      }
      expect(registry.get(SESSION)).toBeUndefined();

      // The floor survived, so the counter is still ahead of anything the tab
      // accepted — that half is the invariant and is NOT residue.
      const settled = registry.settleTurn(SESSION);
      expect(settled.revision).toBe(2);

      // The snapshot did not. `awaiting-background` is the answer the dropped
      // `stopSnapshot` would have produced.
      expect(settled.phase).toBe('idle');
      expect(settled.backgroundTasks).toEqual([]);
    });

    it('a touch on an EXISTING record in a full map evicts nothing', () => {
      for (let i = 0; i < TURN_RECORD_MAP_LIMIT; i++) {
        registry.markGenerating(`session-${i}`);
      }

      // An update, not an insertion. `storeRecord` shrinks the map before it
      // tests the limit, so this path can never evict.
      registry.settleTurn(`session-${TURN_RECORD_MAP_LIMIT - 1}`);

      expect(registry.get('session-0')?.phase).toBe('generating');
    });
  });

  describe('foreground signal (TASK_2026_437 C14)', () => {
    const isGenerating = (): boolean =>
      registry.generatingSessions().length > 0;

    it('generatingSessions follows generating records across sessions', () => {
      expect(isGenerating()).toBe(false);
      registry.markGenerating(SESSION);
      registry.markGenerating(TAB);
      expect(isGenerating()).toBe(true);
      registry.settleTurn(SESSION);
      expect(isGenerating()).toBe(true);
      registry.forceIdle(TAB);
      expect(isGenerating()).toBe(false);
    });

    it('reports each generating session with the time its turn started', () => {
      const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(1_000);
      try {
        registry.markGenerating(SESSION);
        nowSpy.mockReturnValue(2_000);
        registry.markGenerating(TAB);
        // A dedupe call in the same turn does not move the start.
        nowSpy.mockReturnValue(3_000);
        registry.markGenerating(SESSION);
        // Map order is use recency (the dedupe call touched SESSION last).
        expect(registry.generatingSessions()).toEqual(
          expect.arrayContaining([
            { sessionId: SESSION, since: 1_000 },
            { sessionId: TAB, since: 2_000 },
          ]),
        );
        expect(registry.generatingSessions()).toHaveLength(2);
      } finally {
        nowSpy.mockRestore();
      }
    });

    it('does not count a hook-created record or a background phase as generating', () => {
      registry.recordStop(SESSION, {
        backgroundTasks: [task('t1')],
        sessionCrons: [],
        terminalReason: null,
      });
      expect(isGenerating()).toBe(false);
      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION);
      expect(registry.get(SESSION)?.phase).toBe('awaiting-background');
      expect(isGenerating()).toBe(false);
    });

    it('notifies from markGenerating, settleTurn and forceIdle', () => {
      const listener = jest.fn();
      registry.onGeneratingChange(listener);

      registry.markGenerating(SESSION);
      expect(listener).toHaveBeenCalledTimes(1);
      // The per-turn dedupe commits nothing, so it notifies nothing.
      registry.markGenerating(SESSION);
      expect(listener).toHaveBeenCalledTimes(1);
      registry.settleTurn(SESSION);
      expect(listener).toHaveBeenCalledTimes(2);
      registry.forceIdle(SESSION);
      expect(listener).toHaveBeenCalledTimes(3);
    });

    it('reads the new answer from inside the listener', () => {
      const seen: boolean[] = [];
      registry.onGeneratingChange(() => seen.push(isGenerating()));

      registry.markGenerating(SESSION);
      registry.settleTurn(SESSION);

      expect(seen).toEqual([true, false]);
    });

    it('notifies when clear drops a generating record, and only then', () => {
      const listener = jest.fn();
      registry.markGenerating(SESSION);
      registry.forceIdle(TAB);
      registry.onGeneratingChange(listener);

      registry.clear(TAB);
      expect(listener).not.toHaveBeenCalled();
      registry.clear(SESSION);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(isGenerating()).toBe(false);
    });

    it('notifies when eviction drops a generating record', () => {
      registry.markGenerating('victim');
      const listener = jest.fn();
      registry.onGeneratingChange(listener);

      for (let i = 0; i < TURN_RECORD_MAP_LIMIT; i++) {
        registry.recordStop(`filler-${i}`, {
          backgroundTasks: [],
          sessionCrons: [],
          terminalReason: null,
        });
      }

      expect(registry.get('victim')).toBeUndefined();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(isGenerating()).toBe(false);
    });

    it('isolates a throwing listener: the transition completes and later listeners run', () => {
      const later = jest.fn();
      registry.onGeneratingChange(() => {
        throw new Error('subscriber bug');
      });
      registry.onGeneratingChange(later);

      let generating: ReturnType<typeof registry.markGenerating> = null;
      expect(() => {
        generating = registry.markGenerating(SESSION);
      }).not.toThrow();
      expect(generating).toMatchObject({ phase: 'generating' });
      expect(() => registry.settleTurn(SESSION)).not.toThrow();
      expect(registry.get(SESSION)?.phase).toBe('idle');
      registry.markGenerating(SESSION);
      expect(() => registry.forceIdle(SESSION)).not.toThrow();
      registry.markGenerating(TAB);
      expect(() => registry.clear(TAB)).not.toThrow();
      // markGenerating, settleTurn, markGenerating, forceIdle, markGenerating, clear.
      expect(later).toHaveBeenCalledTimes(6);
    });

    it('honours unsubscribe', () => {
      const listener = jest.fn();
      const unsubscribe = registry.onGeneratingChange(listener);
      unsubscribe();
      registry.markGenerating(SESSION);
      expect(listener).not.toHaveBeenCalled();
    });
  });

  describe('toTurnStateEvent', () => {
    it('wraps the state as a turn_state flat event with a stable messageId', () => {
      const state = registry.forceIdle(SESSION, 'completed');
      const event = toTurnStateEvent(SESSION, state);
      expect(isTurnStateEvent(event)).toBe(true);
      expect(event).toMatchObject({
        eventType: 'turn_state',
        sessionId: SESSION,
        source: 'complete',
        messageId: `turn-state-${SESSION}`,
        phase: 'idle',
        revision: state.revision,
        terminalReason: 'completed',
        timestamp: state.timestamp,
      });
      expect(event.id).toMatch(/^evt_/);
      expect('error' in event).toBe(false);
    });

    it('carries the error for a failed state', () => {
      registry.recordFailure(SESSION, {
        error: 'rate_limit',
        terminalReason: null,
      });
      const event = toTurnStateEvent(SESSION, registry.settleTurn(SESSION));
      expect(event.phase).toBe('failed');
      expect(event.error).toBe('rate_limit');
    });

    it('serializes Antigravity generating activity and omits it on terminal states', () => {
      jest.useFakeTimers();
      jest.setSystemTime(10_000);
      const admitted = registry.markGenerating(SESSION, {
        generatingTasks: [],
      });
      expect(admitted).toMatchObject({
        phase: 'generating',
        revision: 1,
        timestamp: 10_000,
        backgroundTasks: [],
        generatingTasks: [],
      });

      jest.setSystemTime(40_000);
      const taskEntry = {
        taskId: 'call-1',
        taskType: 'local_bash',
        description: 'Run build',
        command: 'npm run build',
        status: 'running' as const,
      };
      const updated = registry.updateGeneratingActivity(SESSION, {
        backgroundWorking: true,
        stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
        generatingTasks: [taskEntry],
      });
      expect(updated).toMatchObject({
        phase: 'generating',
        revision: 2,
        timestamp: 10_000,
        backgroundTasks: [],
        backgroundWorking: true,
        stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
        generatingTasks: [taskEntry],
      });

      const generatingEvent = updated
        ? toTurnStateEvent(SESSION, updated)
        : undefined;
      expect(generatingEvent).toMatchObject({
        phase: 'generating',
        revision: 2,
        timestamp: 10_000,
        backgroundWorking: true,
        stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
        generatingTasks: [taskEntry],
      });

      const settled = registry.settleTurn(SESSION, 'completed');
      expect(settled.phase).toBe('idle');
      expect('backgroundWorking' in settled).toBe(false);
      expect('stallNotice' in settled).toBe(false);
      expect('generatingTasks' in settled).toBe(false);

      const settledEvent = toTurnStateEvent(SESSION, settled);
      expect('backgroundWorking' in settledEvent).toBe(false);
      expect('stallNotice' in settledEvent).toBe(false);
      expect('generatingTasks' in settledEvent).toBe(false);

      expect(
        registry.updateGeneratingActivity(SESSION, { backgroundWorking: true }),
      ).toBeNull();
      jest.useRealTimers();
    });

    it('keeps markGenerating unchanged when generatingTasks is not initialized', () => {
      const state = registry.markGenerating(SESSION);
      if (!state) throw new Error('Expected generating state');
      expect('generatingTasks' in state).toBe(false);
      expect('backgroundWorking' in state).toBe(false);
      expect('stallNotice' in state).toBe(false);
    });
  });
});
