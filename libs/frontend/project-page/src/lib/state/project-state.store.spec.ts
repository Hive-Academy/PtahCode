import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import { ProjectStateStore } from './project-state.store';

const A = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const B = '9b2d1c0e-7f6a-4b5c-9d8e-1f2a3b4c5d6e';
const ROOT = '/work/app';

function makeState(over: Partial<ProjectState> = {}): ProjectState {
  const decision: ProjectDecision = {
    id: 'auth',
    title: 'How do people sign in?',
    explain: 'x',
    expensive: true,
    affects: [],
    options: [
      { id: 'a', label: 'A', description: 'a', costNow: 'x', costLater: 'y' },
      { id: 'b', label: 'B', description: 'b', costNow: 'x', costLater: 'y' },
    ],
    status: 'open',
    source: 'agent',
  };
  return {
    schemaVersion: 1,
    stateId: A,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [],
    decisions: [decision],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

function ok(data: unknown) {
  return { isSuccess: () => true, data, error: undefined };
}

describe('ProjectStateStore', () => {
  const call = jest.fn();
  let store: ProjectStateStore;

  beforeEach(() => {
    call.mockReset();
    TestBed.configureTestingModule({
      providers: [{ provide: ClaudeRpcService, useValue: { call } }],
    });
    store = TestBed.inject(ProjectStateStore);
  });

  describe('pull', () => {
    it('stores an ok result and asks for the folder as the user wrote it', async () => {
      call.mockResolvedValue(
        ok({ success: true, result: { kind: 'ok', state: makeState() } }),
      );
      await store.refresh('C:\\Work\\App\\');
      expect(call).toHaveBeenCalledWith('harness:get-project-state', {
        workspaceRoot: 'C:\\Work\\App\\',
      });
      const entry = store.entry(store.rootKeyOf('C:\\Work\\App\\'))();
      expect(entry.phase).toBe('ok');
      expect(entry.state?.revision).toBe(1);
      expect(entry.loading).toBe(false);
      expect(entry.updatedAtMs).toBe(Date.parse('2026-01-01T00:00:00.000Z'));
    });

    it('reports a missing file with no state', async () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState() });
      call.mockResolvedValue(
        ok({ success: true, result: { kind: 'missing' } }),
      );
      await store.refresh(ROOT);
      const entry = store.entry(ROOT)();
      expect(entry.phase).toBe('missing');
      expect(entry.state).toBeNull();
    });

    it('keeps the last good state when the file is invalid', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState() });
      store.applyPull(ROOT, {
        kind: 'invalid',
        issues: [{ path: 'decisions[0]', message: 'bad' }],
        newerVersion: true,
      });
      const entry = store.entry(ROOT)();
      expect(entry.phase).toBe('invalid');
      expect(entry.state?.stateId).toBe(A);
      expect(entry.issues).toHaveLength(1);
      expect(entry.newerVersion).toBe(true);
    });

    it('keeps the phase and the state when the call fails, and sets the error', async () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState() });
      call.mockResolvedValue({
        isSuccess: () => false,
        data: undefined,
        error: 'offline',
      });
      await store.refresh(ROOT);
      let entry = store.entry(ROOT)();
      expect(entry.phase).toBe('ok');
      expect(entry.state).not.toBeNull();
      expect(entry.error).toBe('offline');
      expect(entry.loading).toBe(false);

      call.mockResolvedValue(ok({ success: false, error: 'denied' }));
      await store.refresh(ROOT);
      expect(store.entry(ROOT)().error).toBe('denied');

      call.mockRejectedValue(new Error('boom'));
      await store.refresh(ROOT);
      entry = store.entry(ROOT)();
      expect(entry.error).toBe('Could not read the project file.');
      expect(entry.phase).toBe('ok');
    });

    it('clears the error on the next good answer', async () => {
      call.mockResolvedValueOnce({ isSuccess: () => false, error: 'offline' });
      await store.refresh(ROOT);
      call.mockResolvedValueOnce(
        ok({ success: true, result: { kind: 'ok', state: makeState() } }),
      );
      await store.refresh(ROOT);
      expect(store.entry(ROOT)().error).toBeNull();
    });

    it('shares one request between overlapping refreshes of one folder', async () => {
      let release: (value: unknown) => void = () => undefined;
      call.mockReturnValue(new Promise((resolve) => (release = resolve)));
      const first = store.refresh(ROOT);
      const second = store.refresh(ROOT + '/');
      expect(store.entry(ROOT)().loading).toBe(true);
      release(ok({ success: true, result: { kind: 'missing' } }));
      await Promise.all([first, second]);
      expect(call).toHaveBeenCalledTimes(1);
    });

    it('follows a file that went back to an older revision of the same project', async () => {
      store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 5 }) });
      call.mockResolvedValue(
        ok({
          success: true,
          result: { kind: 'ok', state: makeState({ revision: 3 }) },
        }),
      );
      await store.refresh(ROOT);
      const entry = store.entry(ROOT)();
      expect(entry.state?.revision).toBe(3);
      expect(entry.loading).toBe(false);
      // Pushes are measured against what the page now shows.
      expect(
        store.applyPush(ROOT, {
          kind: 'ok',
          state: makeState({ revision: 4 }),
        }),
      ).toBe(true);
    });

    describe('a pull in flight while a push arrives', () => {
      let release: (value: unknown) => void;
      let pending: Promise<void>;

      beforeEach(() => {
        call.mockReturnValue(new Promise((resolve) => (release = resolve)));
        pending = store.refresh(ROOT);
      });

      it('keeps the push when the pull answers with an older revision of the same project', async () => {
        store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 5 }) });
        release(
          ok({
            success: true,
            result: { kind: 'ok', state: makeState({ revision: 3 }) },
          }),
        );
        await pending;
        const entry = store.entry(ROOT)();
        expect(entry.state?.revision).toBe(5);
        expect(entry.loading).toBe(false);
      });

      it('keeps the push when the pull says missing', async () => {
        store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
        release(ok({ success: true, result: { kind: 'missing' } }));
        await pending;
        const entry = store.entry(ROOT)();
        expect(entry.phase).toBe('ok');
        expect(entry.state?.revision).toBe(2);
        expect(entry.loading).toBe(false);
      });

      it('keeps the push when the pull is another project', async () => {
        store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
        release(
          ok({
            success: true,
            result: {
              kind: 'ok',
              state: makeState({ stateId: B, revision: 1 }),
            },
          }),
        );
        await pending;
        expect(store.entry(ROOT)().state?.stateId).toBe(A);
      });

      it('keeps the push when the pull is invalid', async () => {
        store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
        release(
          ok({
            success: true,
            result: { kind: 'invalid', issues: [], newerVersion: false },
          }),
        );
        await pending;
        expect(store.entry(ROOT)().phase).toBe('ok');
      });
    });

    it('keeps a refusal when the date of the file it reads cannot be read', async () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      let release: (value: unknown) => void = () => undefined;
      call.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
      const pending = store.refresh(ROOT);
      store.applyPush(ROOT, {
        kind: 'rejected',
        issues: [{ path: 'decisions[0].answer', message: 'not an option' }],
        at: '2026-01-01T00:00:01.000Z',
      });
      release(
        ok({
          success: true,
          result: {
            kind: 'ok',
            state: makeState({ revision: 3, updatedAt: 'not a date' }),
          },
        }),
      );
      await pending;
      expect(store.entry(ROOT)().state?.revision).toBe(3);
      expect(store.entry(ROOT)().rejection).not.toBeNull();
    });

    it('drops a refusal when the file it reads was written after that refusal', async () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      let release: (value: unknown) => void = () => undefined;
      call.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
      const pending = store.refresh(ROOT);
      store.applyPush(ROOT, {
        kind: 'rejected',
        issues: [{ path: 'decisions[0].answer', message: 'not an option' }],
        at: '2026-01-01T00:00:01.000Z',
      });
      // A retry wrote revision 3 after the refusal, before the pull replied.
      release(
        ok({
          success: true,
          result: {
            kind: 'ok',
            state: makeState({
              revision: 3,
              updatedAt: '2026-01-01T00:00:02.000Z',
            }),
          },
        }),
      );
      await pending;
      expect(store.entry(ROOT)().state?.revision).toBe(3);
      expect(store.entry(ROOT)().rejection).toBeNull();
      // The push of the same revision arrives late and changes nothing.
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 3,
          updatedAt: '2026-01-01T00:00:02.000Z',
        }),
      });
      expect(store.entry(ROOT)().rejection).toBeNull();
    });

    describe.each([false, true])('rejection during a pull with prior state: %s', (hasState) => {
      it.each(['ok', 'missing', 'invalid'] as const)(
        'applies the read and keeps the rejection that arrived during it when it returns %s',
        async (kind) => {
          const held = hasState ? makeState({ revision: 2 }) : null;
          if (held) store.applyPull(ROOT, { kind: 'ok', state: held });
          let release: (value: unknown) => void = () => undefined;
          call.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
          const pending = store.refresh(ROOT);
          const rejection = {
            issues: [{ path: 'decisions[0].answer', message: 'not an option' }],
            at: '2026-01-01T00:00:01.000Z',
          };
          store.applyPush(ROOT, { kind: 'rejected', ...rejection });
          const result = kind === 'ok'
            ? { kind, state: makeState({ revision: 3 }) }
            : kind === 'invalid'
              ? { kind, issues: [] }
              : { kind };
          release(ok({ success: true, result }));
          await pending;
          expect(store.entry(ROOT)().rejection).toEqual(rejection);
          const entry = store.entry(ROOT)();
          // A refused patch writes nothing, so the reply is the file as it is.
          if (kind === 'ok') expect(entry.state?.revision).toBe(3);
          if (kind === 'missing') expect(entry.phase).toBe('missing');
          if (kind === 'invalid') {
            expect(entry.phase).toBe('invalid');
            expect(entry.state).toBe(held);
          }
          expect(entry.loading).toBe(false);
          expect(entry.error).toBeNull();

          call.mockResolvedValueOnce(ok({
            success: true,
            result: { kind: 'ok', state: makeState({ revision: 4 }) },
          }));
          await store.refresh(ROOT);
          expect(store.entry(ROOT)().rejection).toBeNull();
          expect(store.entry(ROOT)().state?.revision).toBe(4);
        },
      );
    });

    it('still applies a pull that started after the push', async () => {
      store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      call.mockResolvedValue(ok({ success: true, result: { kind: 'missing' } }));
      await store.refresh(ROOT);
      expect(store.entry(ROOT)().phase).toBe('missing');
    });

    it('lets a pull of another project replace a higher revision', () => {
      store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 5 }) });
      store.applyPull(ROOT, {
        kind: 'ok',
        state: makeState({ stateId: 'another-project', revision: 1 }),
      });
      expect(store.entry(ROOT)().state?.stateId).toBe('another-project');
    });
  });

  describe('push', () => {
    it('applies a higher revision of the same project', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      expect(
        store.applyPush(ROOT, {
          kind: 'ok',
          state: makeState({ revision: 3 }),
        }),
      ).toBe(true);
      expect(store.entry(ROOT)().state?.revision).toBe(3);
    });

    it('ignores a lower or equal revision of the same project', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 4 }) });
      expect(
        store.applyPush(ROOT, {
          kind: 'ok',
          state: makeState({ revision: 3 }),
        }),
      ).toBe(false);
      expect(
        store.applyPush(ROOT, {
          kind: 'ok',
          state: makeState({ revision: 4, title: 'x' }),
        }),
      ).toBe(false);
      expect(store.entry(ROOT)().state?.title).toBeUndefined();
      expect(store.entry(ROOT)().state?.revision).toBe(4);
    });

    it('accepts a new stateId at revision 1 as a new project', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 9 }) });
      const fresh = makeState({ stateId: B, revision: 1 });
      expect(store.applyPush(ROOT, { kind: 'ok', state: fresh })).toBe(true);
      expect(store.entry(ROOT)().state?.stateId).toBe(B);
    });

    it('accepts any first state', () => {
      expect(
        store.applyPush(ROOT, {
          kind: 'ok',
          state: makeState({ revision: 1 }),
        }),
      ).toBe(true);
      expect(store.entry(ROOT)().phase).toBe('ok');
    });

    it('sets the rejection, keeps the last good state, and an ok push clears it', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      store.applyPush(ROOT, {
        kind: 'rejected',
        issues: [{ path: 'decisions[0].answer', message: 'not an option' }],
        at: '2026-01-01T00:00:01.000Z',
      });
      let entry = store.entry(ROOT)();
      expect(entry.rejection?.issues[0].path).toBe('decisions[0].answer');
      expect(entry.state?.revision).toBe(2);

      store.applyPush(ROOT, { kind: 'ok', state: makeState({ revision: 3 }) });
      entry = store.entry(ROOT)();
      expect(entry.rejection).toBeNull();
      expect(entry.state?.revision).toBe(3);
    });

    it('keeps the rejection when a pull shows the same version, clears it for a newer one', () => {
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      store.applyPush(ROOT, {
        kind: 'rejected',
        issues: [],
        at: '2026-01-01T00:00:01.000Z',
      });
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 2 }) });
      expect(store.entry(ROOT)().rejection).not.toBeNull();
      store.applyPull(ROOT, { kind: 'ok', state: makeState({ revision: 3 }) });
      expect(store.entry(ROOT)().rejection).toBeNull();
    });
  });

  it('keeps one entry per root key', () => {
    store.applyPull('/a', { kind: 'ok', state: makeState() });
    expect(store.entry('/b')().phase).toBe('unknown');
    expect(store.entry('/a')().phase).toBe('ok');
  });

  it('counts page tab registrations and releases each once', () => {
    const first = store.registerPageTab('t1');
    const second = store.registerPageTab('t1');
    expect(store.pageTabIds()).toEqual(['t1']);
    first();
    first();
    expect(store.pageTabIds()).toEqual(['t1']);
    second();
    expect(store.pageTabIds()).toEqual([]);
  });
});
