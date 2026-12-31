/**
 * OutputStyleStore specs.
 *
 * Four behaviours the plan calls out by name, plus the Result-object contract
 * they all depend on:
 *
 *   - `refresh()` populates every signal from a mocked `ClaudeRpcService`
 *   - a failed `activate()` rolls back the previous selection and sets `error`
 *     (Req 2.7)
 *   - `save()` triggers a refresh, so a new style appears without a reload
 *     (Req 3.6)
 *   - `activate()` does NOT auto-fire after `save()` (Req 3.7)
 *
 * `ClaudeRpcService.call()` returns a Result object rather than throwing, so
 * every stub below returns `{ isSuccess, data, error }` — never a rejection.
 */

import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  ActiveOutputStyleState,
  InvalidOutputStyle,
  OutputStyleEntry,
} from '@ptah-extension/shared';
import { OutputStyleStore } from './output-style.store';

type RpcStub = { isSuccess: () => boolean; data?: unknown; error?: string };

const BUILT_IN_DEFAULT: OutputStyleEntry = {
  name: 'default',
  tier: 'builtin',
  description: 'The agent behaves exactly as it does with no style chosen.',
  keepCodingInstructions: true,
  editable: false,
  deletable: false,
  immutableReason: 'built-in',
};

const USER_STYLE: OutputStyleEntry = {
  name: 'Simplified Technical English',
  tier: 'user',
  description: 'Short sentences, plain words.',
  keepCodingInstructions: true,
  editable: true,
  deletable: true,
  fileName: 'simplified-technical-english.md',
  relativePath: '~/.claude/output-styles/simplified-technical-english.md',
};

const PROJECT_SHADOWED: OutputStyleEntry = {
  ...USER_STYLE,
  tier: 'project',
  relativePath: '.claude/output-styles/simplified-technical-english.md',
  shadowed: true,
};

const INVALID_ENTRY: InvalidOutputStyle = {
  fileName: 'broken.md',
  relativePath: '.claude/output-styles/broken.md',
  tier: 'project',
  error: {
    code: 'UNRECOGNIZED_KEY',
    key: 'theme',
    validKeys: [
      'name',
      'description',
      'keep-coding-instructions',
      'force-for-plugin',
    ],
    message: 'The key "theme" is not part of the output-style schema.',
  },
  openable: true,
};

const NO_SELECTION: ActiveOutputStyleState = {
  name: null,
  tier: null,
  missing: false,
};

describe('OutputStyleStore', () => {
  let call: jest.Mock;
  let store: OutputStyleStore;

  /** Per-method stub table; anything unset falls back to a generic success. */
  let responses: Record<string, RpcStub>;

  const ok = (data: unknown): RpcStub => ({ isSuccess: () => true, data });

  function listResult(
    styles: readonly OutputStyleEntry[],
    active: ActiveOutputStyleState = NO_SELECTION,
    invalid: readonly InvalidOutputStyle[] = [],
    visualReports = false,
  ): RpcStub {
    return ok({
      styles,
      invalid,
      active,
      visualReports: { enabled: visualReports },
    });
  }

  beforeEach(() => {
    responses = {
      'outputStyle:list': listResult([BUILT_IN_DEFAULT, USER_STYLE]),
      'outputStyle:diagnose': ok({
        decision: { path: 'none' },
        visibleTiers: ['builtin', 'user', 'project'],
        activeName: null,
        activeMissing: false,
      }),
    };

    call = jest.fn((method: string) =>
      Promise.resolve(responses[method] ?? ok({ success: true })),
    );

    TestBed.configureTestingModule({
      providers: [
        OutputStyleStore,
        { provide: ClaudeRpcService, useValue: { call } },
      ],
    });

    store = TestBed.inject(OutputStyleStore);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  describe('refresh()', () => {
    it('populates styles, invalid entries, the selection and the decision', async () => {
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT, USER_STYLE],
        { name: 'Simplified Technical English', tier: 'user', missing: false },
        [INVALID_ENTRY],
      );
      responses['outputStyle:diagnose'] = ok({
        decision: {
          path: 'inject',
          body: '# style',
          styleName: 'Simplified Technical English',
        },
        visibleTiers: ['builtin', 'project'],
        activeName: 'Simplified Technical English',
        activeMissing: false,
      });

      await store.refresh();

      expect(call).toHaveBeenCalledWith('outputStyle:list', {});
      expect(call).toHaveBeenCalledWith('outputStyle:diagnose', {});
      expect(store.styles()).toHaveLength(2);
      expect(store.invalid()).toEqual([INVALID_ENTRY]);
      expect(store.activeName()).toBe('Simplified Technical English');
      expect(store.decision()?.path).toBe('inject');
      expect(store.usingFallbackInjection()).toBe(true);
      expect(store.loading()).toBe(false);
      expect(store.failedOperation()).toBeNull();
    });

    it('surfaces a transport failure and clears the loading flag', async () => {
      responses['outputStyle:list'] = {
        isSuccess: () => false,
        error: 'RPC timeout: outputStyle:list',
      };

      await store.refresh();

      expect(store.failedOperation()).toBe('list');
      expect(store.loading()).toBe(false);
    });

    it('flags a cross-tier name collision from the shadowed entries (E4)', async () => {
      responses['outputStyle:list'] = listResult([
        USER_STYLE,
        PROJECT_SHADOWED,
      ]);

      await store.refresh();

      expect(store.hasCollision()).toBe(true);
      expect(store.collidingNames()).toEqual(['Simplified Technical English']);
    });

    it('reports a selection that no longer resolves as missing (E5)', async () => {
      responses['outputStyle:list'] = listResult([BUILT_IN_DEFAULT], {
        name: 'Deleted Style',
        tier: null,
        missing: true,
      });

      await store.refresh();

      expect(store.activeMissing()).toBe(true);
      expect(store.activeName()).toBe('Deleted Style');
    });
  });

  describe('activate()', () => {
    beforeEach(async () => {
      await store.refresh();
      call.mockClear();
    });

    it('persists the name and keeps the optimistic selection on success', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
      });

      const applied = await store.activate('Simplified Technical English');

      expect(applied).toBe(true);
      expect(call).toHaveBeenCalledWith('outputStyle:activate', {
        name: 'Simplified Technical English',
      });
      expect(store.activeName()).toBe('Simplified Technical English');
      expect(store.active()?.tier).toBe('user');
      expect(store.decision()).toEqual({
        path: 'flag',
        styleName: 'Simplified Technical English',
      });
      expect(store.failedOperation()).toBeNull();
    });

    it('sends null for the default sentinel and clears the selection', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
      });

      await store.activate(null);

      expect(call).toHaveBeenCalledWith('outputStyle:activate', { name: null });
      expect(store.activeName()).toBeNull();
    });

    it('rolls back to the previous selection and sets error when the write fails (Req 2.7)', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
      });
      await store.activate('Simplified Technical English');
      const previous = store.active();

      responses['outputStyle:activate'] = ok({
        success: false,
        decision: { path: 'none' },
        error: {
          code: 'SETTINGS_MALFORMED',
          message:
            '.claude/settings.json is not valid JSON, so it was left untouched.',
          path: '.claude/settings.json',
        },
      });

      const applied = await store.activate('default');

      expect(applied).toBe(false);
      expect(store.active()).toEqual(previous);
      expect(store.activeName()).toBe('Simplified Technical English');
      expect(store.failedOperation()).toBe('activate');
      expect(store.saving()).toBe(false);
    });

    it('rolls back on a transport failure too', async () => {
      responses['outputStyle:activate'] = {
        isSuccess: () => false,
        error: 'RPC timeout: outputStyle:activate',
      };

      const applied = await store.activate('Simplified Technical English');

      expect(applied).toBe(false);
      expect(store.activeName()).toBeNull();
      expect(store.failedOperation()).toBe('activate');
    });
  });

  // -------------------------------------------------------------------------
  // Opt-in CLI parity (B7, §4.1). The invariant is the third case: the parity
  // write is advisory, so its failure must leave the selection where the user
  // put it. `activate()` reads only `data.success` when deciding to roll back.
  // -------------------------------------------------------------------------

  describe('Visual reports switch', () => {
    const VISUAL_STYLE: ActiveOutputStyleState = {
      name: 'Visual Reports',
      tier: 'user',
      missing: false,
    };

    it('refresh() reads the stored switch from the list reply', async () => {
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        NO_SELECTION,
        [],
        true,
      );

      await store.refresh();

      expect(store.visualReportsEnabled()).toBe(true);
    });

    it('refresh() reads a reply without the field as off', async () => {
      responses['outputStyle:list'] = ok({
        styles: [BUILT_IN_DEFAULT],
        invalid: [],
        active: NO_SELECTION,
      });

      await store.refresh();

      expect(store.visualReportsEnabled()).toBe(false);
    });

    it('is blocked only while the Visual Reports style is selected, and keeps the stored value', async () => {
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        VISUAL_STYLE,
        [],
        true,
      );
      await store.refresh();

      expect(store.visualReportsBlocked()).toBe(true);
      expect(store.visualReportsEnabled()).toBe(true);

      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
      });
      await store.activate(null);

      expect(store.visualReportsBlocked()).toBe(false);
      expect(store.visualReportsEnabled()).toBe(true);
    });

    it('setVisualReports() sets the value at once and keeps the stored value on success', async () => {
      await store.refresh();
      let resolve: (value: RpcStub) => void = () => undefined;
      call.mockImplementationOnce(
        () => new Promise<RpcStub>((done) => (resolve = done)),
      );

      const pending = store.setVisualReports(true);

      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.saving()).toBe(true);

      resolve(ok({ success: true, enabled: true }));
      expect(await pending).toBe(true);
      expect(call).toHaveBeenCalledWith('outputStyle:setVisualReports', {
        enabled: true,
      });
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.saving()).toBe(false);
      expect(store.failedOperation()).toBeNull();
    });

    it('setVisualReports() rolls back and tags the failure when the write is refused', async () => {
      await store.refresh();
      responses['outputStyle:setVisualReports'] = ok({
        success: false,
        enabled: false,
        error: { code: 'WRITE_FAILED', message: 'Could not save.' },
      });

      expect(await store.setVisualReports(true)).toBe(false);
      expect(store.visualReportsEnabled()).toBe(false);
      expect(store.failedOperation()).toBe('visualReports');
      expect(store.saving()).toBe(false);
    });

    it('setVisualReports() rolls back on a transport failure too', async () => {
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        NO_SELECTION,
        [],
        true,
      );
      await store.refresh();
      responses['outputStyle:setVisualReports'] = {
        isSuccess: () => false,
        error: 'RPC timeout: outputStyle:setVisualReports',
      };

      expect(await store.setVisualReports(false)).toBe(false);
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.failedOperation()).toBe('visualReports');
    });

    type HeldReply = {
      resolve: (reply: RpcStub) => void;
      reject: (error: Error) => void;
    };

    /**
     * Holds every reply of the named methods until the test releases it. The held calls of a
     * method are listed in call order; other methods answer from `responses` at once.
     */
    function holdReplies(...methods: string[]): Record<string, HeldReply[]> {
      const held: Record<string, HeldReply[]> = {};
      for (const method of methods) held[method] = [];
      call.mockImplementation((name: string) =>
        held[name]
          ? new Promise<RpcStub>((resolve, reject) =>
              held[name].push({ resolve, reject }),
            )
          : Promise.resolve(responses[name] ?? ok({ success: true })),
      );
      return held;
    }

    const DIAGNOSE_OK = ok({ decision: { path: 'none' } });

    const writes = (): unknown[][] =>
      call.mock.calls.filter(
        ([method]) => method === 'outputStyle:setVisualReports',
      );

    it('is not ready until list and diagnose resolve, and writes nothing before', async () => {
      const held = holdReplies('outputStyle:diagnose');

      const pending = store.refresh();

      expect(store.visualReportsReady()).toBe(false);
      expect(await store.setVisualReports(true)).toBe(false);
      expect(writes()).toHaveLength(0);
      expect(store.visualReportsEnabled()).toBe(false);

      held['outputStyle:diagnose'][0].resolve(DIAGNOSE_OK);
      await pending;

      expect(store.visualReportsReady()).toBe(true);
    });

    it('a list reply with the Visual Reports style selected blocks the switch and its writes', async () => {
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        VISUAL_STYLE,
        [],
        false,
      );
      await store.refresh();

      expect(store.visualReportsReady()).toBe(true);
      expect(store.visualReportsBlocked()).toBe(true);
      expect(await store.setVisualReports(true)).toBe(false);
      expect(writes()).toHaveLength(0);
      expect(store.visualReportsEnabled()).toBe(false);
    });

    it('a failed list keeps the switch not ready', async () => {
      responses['outputStyle:list'] = {
        isSuccess: () => false,
        error: 'RPC timeout: outputStyle:list',
      };
      await store.refresh();

      expect(store.visualReportsReady()).toBe(false);
      expect(await store.setVisualReports(true)).toBe(false);
      expect(writes()).toHaveLength(0);
    });

    it('a later load is not ready until it resolves, so a stale unblocked state takes no write', async () => {
      await store.refresh();
      expect(store.visualReportsReady()).toBe(true);
      // The selection changed elsewhere while the settings panel was closed.
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        VISUAL_STYLE,
        [],
        true,
      );
      const held = holdReplies('outputStyle:diagnose');

      const pending = store.refresh();

      expect(store.visualReportsReady()).toBe(false);
      expect(await store.setVisualReports(true)).toBe(false);
      expect(writes()).toHaveLength(0);

      held['outputStyle:diagnose'][0].resolve(DIAGNOSE_OK);
      await pending;

      expect(store.visualReportsReady()).toBe(true);
      expect(store.visualReportsBlocked()).toBe(true);
    });

    it('a failed later load leaves it not ready, and a retry makes it ready again', async () => {
      await store.refresh();
      responses['outputStyle:list'] = {
        isSuccess: () => false,
        error: 'RPC timeout: outputStyle:list',
      };
      await store.refresh();

      expect(store.visualReportsReady()).toBe(false);
      expect(await store.setVisualReports(true)).toBe(false);
      expect(writes()).toHaveLength(0);

      responses['outputStyle:list'] = listResult([BUILT_IN_DEFAULT]);
      await store.refresh();

      expect(store.visualReportsReady()).toBe(true);
      expect(await store.setVisualReports(true)).toBe(true);
      expect(writes()).toHaveLength(1);
    });

    it('two overlapping refreshes resolving in reversed order: the latest wins', async () => {
      const held = holdReplies('outputStyle:list');
      const older = store.refresh();
      const newer = store.refresh();

      held['outputStyle:list'][1].resolve(
        listResult(
          [BUILT_IN_DEFAULT, USER_STYLE],
          { name: USER_STYLE.name, tier: 'user', missing: false },
          [],
          true,
        ),
      );
      await newer;
      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], VISUAL_STYLE, [], false),
      );
      await older;

      expect(store.activeName()).toBe(USER_STYLE.name);
      expect(store.styles()).toHaveLength(2);
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.visualReportsReady()).toBe(true);
      expect(store.loading()).toBe(false);
    });

    it('an older refresh resolving first changes nothing while the latest is pending', async () => {
      const held = holdReplies('outputStyle:list');
      const older = store.refresh();
      const newer = store.refresh();

      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], VISUAL_STYLE, [], true),
      );
      await older;

      expect(store.visualReportsReady()).toBe(false);
      expect(store.activeName()).toBeNull();
      expect(store.loading()).toBe(true);

      held['outputStyle:list'][1].resolve(listResult([BUILT_IN_DEFAULT]));
      await newer;

      expect(store.visualReportsReady()).toBe(true);
      expect(store.visualReportsEnabled()).toBe(false);
      expect(store.loading()).toBe(false);
    });

    it('a refresh started during a write that succeeds keeps the written value', async () => {
      await store.refresh();
      const held = holdReplies(
        'outputStyle:list',
        'outputStyle:setVisualReports',
      );

      const writing = store.setVisualReports(true);
      const refreshing = store.refresh();
      held['outputStyle:setVisualReports'][0].resolve(
        ok({ success: true, enabled: true }),
      );
      expect(await writing).toBe(true);
      // The list reply was read before the write landed, so it carries the old value.
      held['outputStyle:list'][0].resolve(
        listResult(
          [BUILT_IN_DEFAULT, USER_STYLE, PROJECT_SHADOWED],
          { name: USER_STYLE.name, tier: 'user', missing: false },
          [],
          false,
        ),
      );
      await refreshing;

      expect(store.visualReportsEnabled()).toBe(true);
      // The rest of the list reply still applies.
      expect(store.styles()).toHaveLength(3);
      expect(store.activeName()).toBe(USER_STYLE.name);
      expect(store.failedOperation()).toBeNull();
      // The skipped value is read again, and the switch waits for that read.
      expect(held['outputStyle:list']).toHaveLength(2);
      expect(store.visualReportsReady()).toBe(false);
      held['outputStyle:list'][1].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true),
      );
      await settle();
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.visualReportsReady()).toBe(true);
    });

    it('an overlapping refresh that skipped a newer host value is reconciled once the write settled', async () => {
      await store.refresh(); // cached off
      const held = holdReplies(
        'outputStyle:list',
        'outputStyle:setVisualReports',
      );

      const writing = store.setVisualReports(true);
      const refreshing = store.refresh();
      held['outputStyle:setVisualReports'][0].resolve(
        ok({ success: true, enabled: true }),
      );
      expect(await writing).toBe(true);
      // Another client turned the switch off after our write; the list read saw that.
      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], false),
      );
      await refreshing;
      // The skipped value is discarded for now: the write's reply is the only value known.
      expect(store.visualReportsEnabled()).toBe(true);

      expect(held['outputStyle:list']).toHaveLength(2);
      held['outputStyle:list'][1].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], false),
      );
      await settle();

      expect(store.visualReportsEnabled()).toBe(false);
      expect(store.visualReportsReady()).toBe(true);
      expect(store.failedOperation()).toBeNull();
      // Exactly one extra read, not a loop.
      expect(held['outputStyle:list']).toHaveLength(2);
    });

    it('a list reply that arrives while the write is pending is reconciled after the write', async () => {
      await store.refresh(); // cached off
      const held = holdReplies(
        'outputStyle:list',
        'outputStyle:setVisualReports',
      );

      const writing = store.setVisualReports(true);
      const refreshing = store.refresh();
      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], false),
      );
      await refreshing;
      // The write is still pending: no extra read yet, and the pending write keeps its value.
      expect(held['outputStyle:list']).toHaveLength(1);
      expect(store.visualReportsEnabled()).toBe(true);

      held['outputStyle:setVisualReports'][0].resolve(
        ok({ success: true, enabled: true }),
      );
      expect(await writing).toBe(true);
      await settle();
      expect(held['outputStyle:list']).toHaveLength(2);
      held['outputStyle:list'][1].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true),
      );
      await settle();

      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.visualReportsReady()).toBe(true);
    });

    /** Lets every pending promise callback run, so a re-read reaches the held call list. */
    const settle = (): Promise<void> =>
      new Promise((done) => setTimeout(done, 0));

    it('a write that rejects after an overlapping list reply re-reads the host value', async () => {
      await store.refresh(); // cached off
      const held = holdReplies(
        'outputStyle:list',
        'outputStyle:setVisualReports',
      );

      const writing = store.setVisualReports(true);
      const refreshing = store.refresh();
      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true), // host on
      );
      await refreshing;
      held['outputStyle:setVisualReports'][0].reject(new Error('port closed'));
      await settle();
      expect(held['outputStyle:list']).toHaveLength(2);
      held['outputStyle:list'][1].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true),
      );

      expect(await writing).toBe(false);
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.failedOperation()).toBe('visualReports');
      expect(store.visualReportsReady()).toBe(true);
      expect(store.saving()).toBe(false);
    });

    it('a write that rejects before an overlapping list reply re-reads the host value', async () => {
      await store.refresh(); // cached off
      const held = holdReplies(
        'outputStyle:list',
        'outputStyle:setVisualReports',
      );

      const writing = store.setVisualReports(true);
      const refreshing = store.refresh();
      held['outputStyle:setVisualReports'][0].reject(new Error('port closed'));
      await settle();
      expect(store.visualReportsEnabled()).toBe(false);
      expect(held['outputStyle:list']).toHaveLength(2);
      // The overlapping refresh is older than the re-read, so its reply is ignored.
      held['outputStyle:list'][0].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true), // host on
      );
      await refreshing;
      expect(store.visualReportsReady()).toBe(false);
      held['outputStyle:list'][1].resolve(
        listResult([BUILT_IN_DEFAULT], NO_SELECTION, [], true),
      );

      expect(await writing).toBe(false);
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.failedOperation()).toBe('visualReports');
      expect(store.visualReportsReady()).toBe(true);
    });

    it('a write that rejects and a failed re-read report the list and stay not ready', async () => {
      await store.refresh();
      call.mockImplementation((method: string) => {
        if (method === 'outputStyle:setVisualReports') {
          return Promise.reject(new Error('port closed'));
        }
        if (method === 'outputStyle:list') {
          return Promise.resolve({
            isSuccess: () => false,
            error: 'RPC timeout: outputStyle:list',
          });
        }
        return Promise.resolve(responses[method] ?? ok({ success: true }));
      });

      expect(await store.setVisualReports(true)).toBe(false);
      expect(store.visualReportsEnabled()).toBe(false);
      expect(store.failedOperation()).toBe('list');
      expect(store.visualReportsReady()).toBe(false);
    });

    it('setVisualReports() shows the stored value a refusal reports', async () => {
      await store.refresh();
      responses['outputStyle:setVisualReports'] = ok({
        success: false,
        enabled: true,
        error: { code: 'WRITE_FAILED', message: 'Could not save.' },
      });

      expect(await store.setVisualReports(false)).toBe(false);
      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.failedOperation()).toBe('visualReports');
    });

    it('setVisualReports() rolls back and tags the failure when the call rejects', async () => {
      await store.refresh();
      call.mockImplementation((method: string) =>
        method === 'outputStyle:setVisualReports'
          ? Promise.reject(new Error('port closed'))
          : Promise.resolve(responses[method] ?? ok({ success: true })),
      );

      expect(await store.setVisualReports(true)).toBe(false);
      expect(store.visualReportsEnabled()).toBe(false);
      expect(store.failedOperation()).toBe('visualReports');
      expect(store.saving()).toBe(false);
    });

    it('after a rejected write, a later refresh that changes the value applies it', async () => {
      await store.refresh();
      call.mockImplementation((method: string) =>
        method === 'outputStyle:setVisualReports'
          ? Promise.reject(new Error('port closed'))
          : Promise.resolve(responses[method] ?? ok({ success: true })),
      );
      await store.setVisualReports(true);
      expect(store.visualReportsEnabled()).toBe(false);

      // The host value changed elsewhere; the write counters must not hold it back.
      responses['outputStyle:list'] = listResult(
        [BUILT_IN_DEFAULT],
        NO_SELECTION,
        [],
        true,
      );
      await store.refresh();

      expect(store.visualReportsEnabled()).toBe(true);
      expect(store.visualReportsReady()).toBe(true);
    });
  });

  describe('activate() with CLI parity', () => {
    beforeEach(async () => {
      await store.refresh();
      call.mockClear();
    });

    it('sends NO parity key at all when the user did not opt in (default OFF)', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
      });

      await store.activate('Simplified Technical English');

      expect(call).toHaveBeenCalledWith('outputStyle:activate', {
        name: 'Simplified Technical English',
      });
      expect(store.parityOutcome()).toBeNull();
      expect(store.parityWrittenPath()).toBeNull();
      expect(store.parityWarning()).toBeNull();
    });

    it('forwards the opt-in request and names the file that was written', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
        parity: {
          written: true,
          writtenPath: '.claude/settings.json',
          tier: 'project',
        },
      });

      const applied = await store.activate('Simplified Technical English', {
        enabled: true,
        tier: 'project',
      });

      expect(applied).toBe(true);
      expect(call).toHaveBeenCalledWith('outputStyle:activate', {
        name: 'Simplified Technical English',
        parity: { enabled: true, tier: 'project' },
      });
      expect(store.parityWrittenPath()).toBe('.claude/settings.json');
      expect(store.parityWarning()).toBeNull();
    });

    it('keeps the selection when only the parity write fails (§4.1)', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
        parity: {
          written: false,
          tier: 'project',
          error: {
            code: 'SETTINGS_MALFORMED',
            message:
              '.claude/settings.json is not valid JSON. Ptah did not change it.',
            path: '.claude/settings.json',
          },
        },
      });

      const applied = await store.activate('Simplified Technical English', {
        enabled: true,
        tier: 'project',
      });

      // The selection stands.
      expect(applied).toBe(true);
      expect(store.activeName()).toBe('Simplified Technical English');
      expect(store.decision()).toEqual({
        path: 'flag',
        styleName: 'Simplified Technical English',
      });
      // The failure is a warning, not the error banner that means "not applied".
      expect(store.failedOperation()).toBeNull();
      expect(store.parityWarning()).toBe(
        '.claude/settings.json is not a valid settings file. Ptah did not change it — fix the file by hand, or choose a different one.',
      );
      expect(store.parityWrittenPath()).toBeNull();
    });

    it('never shows the JSON parser detail a SETTINGS_MALFORMED message embeds (F1)', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
        parity: {
          written: false,
          tier: 'user',
          error: {
            code: 'SETTINGS_MALFORMED',
            message:
              '~/.claude/settings.json is not valid JSON (host detail). Ptah did not change it — fix the file by hand, or choose a different one.',
            path: '~/.claude/settings.json',
          },
        },
      });

      await store.activate(null, { enabled: true, tier: 'user' });

      expect(store.parityWarning()).toBe(
        '~/.claude/settings.json is not a valid settings file. Ptah did not change it — fix the file by hand, or choose a different one.',
      );
      expect(store.parityWarning()).not.toContain('host detail');
    });

    it('keeps the backend message only for codes proven fixed, otherwise a fixed sentence (F1)', async () => {
      const outcome = (code: string, message: string) =>
        ok({
          success: true,
          decision: { path: 'none' },
          parity: { written: false, tier: 'project', error: { code, message } },
        });

      responses['outputStyle:activate'] = outcome(
        'SETTINGS_CONFLICT',
        '.claude/settings.json changed on disk while Ptah was updating it. Nothing was written and your chosen style is unaffected — try again.',
      );
      await store.activate(null, { enabled: true, tier: 'project' });
      expect(store.parityWarning()).toContain(
        'changed on disk while Ptah was updating it',
      );

      responses['outputStyle:activate'] = outcome(
        'DELETE_FAILED',
        'host detail',
      );
      await store.activate(null, { enabled: true, tier: 'project' });
      expect(store.parityWarning()).toBe(
        'Your style is active in Ptah, but the settings file for the command line could not be updated.',
      );
    });

    it('never surfaces an absolute host path from a parity failure (Req 7.6)', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
        parity: {
          written: false,
          tier: 'user',
          error: {
            code: 'WRITE_FAILED',
            message: '~/.claude/settings.json could not be written.',
            path: '~/.claude/settings.json',
          },
        },
      });

      await store.activate(null, { enabled: true, tier: 'user' });

      expect(store.parityWarning()).not.toMatch(/[A-Za-z]:[\\/]/);
      expect(store.parityWarning()).toContain('~/.claude/settings.json');
    });

    it('clears a stale outcome before the next activation', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'none' },
        parity: {
          written: true,
          writtenPath: '.claude/settings.json',
          tier: 'project',
        },
      });
      await store.activate(null, { enabled: true, tier: 'project' });
      expect(store.parityWrittenPath()).toBe('.claude/settings.json');

      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
      });
      await store.activate('Simplified Technical English');

      expect(store.parityOutcome()).toBeNull();
    });

    it('dismissParityOutcome() clears the note without touching the selection', async () => {
      responses['outputStyle:activate'] = ok({
        success: true,
        decision: { path: 'flag', styleName: 'Simplified Technical English' },
        parity: {
          written: true,
          writtenPath: '.claude/settings.json',
          tier: 'project',
        },
      });
      await store.activate('Simplified Technical English', {
        enabled: true,
        tier: 'project',
      });

      store.dismissParityOutcome();

      expect(store.parityOutcome()).toBeNull();
      expect(store.activeName()).toBe('Simplified Technical English');
    });
  });

  describe('save()', () => {
    const saveParams = {
      tier: 'user' as const,
      name: 'Brief',
      description: 'Fewer words.',
      keepCodingInstructions: true,
      body: 'Answer in at most three sentences.',
    };

    it('refreshes so the new style appears without a reload (Req 3.6)', async () => {
      responses['outputStyle:save'] = ok({
        success: true,
        path: '~/.claude/output-styles/brief.md',
      });
      responses['outputStyle:list'] = listResult([BUILT_IN_DEFAULT]);

      responses['outputStyle:list'] = listResult([
        BUILT_IN_DEFAULT,
        {
          ...USER_STYLE,
          name: 'Brief',
          description: 'Fewer words.',
          fileName: 'brief.md',
        },
      ]);

      const error = await store.save(saveParams);

      expect(error).toBeNull();
      expect(call).toHaveBeenCalledWith('outputStyle:save', saveParams);
      expect(call).toHaveBeenCalledWith('outputStyle:list', {});
      expect(store.styles().map((style) => style.name)).toContain('Brief');
    });

    it('does not activate the saved style (Req 3.7)', async () => {
      responses['outputStyle:save'] = ok({ success: true });

      await store.save(saveParams);

      expect(call).not.toHaveBeenCalledWith(
        'outputStyle:activate',
        expect.anything(),
      );
      expect(store.activeName()).toBeNull();
    });

    it('returns the typed operation error so the editor can offer an overwrite', async () => {
      responses['outputStyle:save'] = ok({
        success: false,
        error: {
          code: 'FILE_EXISTS',
          message: 'A style file with that name already exists in this tier.',
        },
      });

      const error = await store.save(saveParams);

      expect(error).toEqual({
        code: 'FILE_EXISTS',
        message: 'A style file with that name already exists in this tier.',
      });
      expect(store.failedOperation()).toBe('save');
      expect(store.saving()).toBe(false);
    });

    it('turns a transport failure into WRITE_FAILED with a fixed sentence, never the host text', async () => {
      responses['outputStyle:save'] = {
        isSuccess: () => false,
        error: 'host detail: EACCES',
      };

      const error = await store.save(saveParams);

      expect(error).toEqual({
        code: 'WRITE_FAILED',
        message: 'Could not save the output style.',
      });
      expect(store.failedOperation()).toBe('save');
    });
  });

  describe('failure tagging (Moderate 4)', () => {
    it('tags a failed load as open, and a failed copy as copy rather than save', async () => {
      responses['outputStyle:get'] = {
        isSuccess: () => false,
        error: 'host detail',
      };
      await store.load('Terse', 'user');
      expect(store.failedOperation()).toBe('open');

      const error = await store.copyToProjectTier('Terse', false);
      expect(store.failedOperation()).toBe('copy');
      expect(error?.message).toBe(
        'Could not copy the output style to the project.',
      );

      responses['outputStyle:get'] = ok({ style: { ...USER_STYLE, body: '' } });
      responses['outputStyle:save'] = {
        isSuccess: () => false,
        error: 'could not be written',
      };
      await store.copyToProjectTier('Terse', false);
      expect(store.failedOperation()).toBe('copy');
    });

    it('dismissError(only) clears just the listed operations', async () => {
      store.failedOperation.set('list');
      store.dismissError(['save', 'open']);
      expect(store.failedOperation()).toBe('list');

      store.failedOperation.set('save');
      store.dismissError(['save', 'open']);
      expect(store.failedOperation()).toBeNull();

      store.failedOperation.set('delete');
      store.dismissError();
      expect(store.failedOperation()).toBeNull();
    });
  });

  describe('remove()', () => {
    it('deletes by name and tier, then re-reads the list', async () => {
      responses['outputStyle:delete'] = ok({
        success: true,
        clearedActive: true,
      });

      const removed = await store.remove(
        'Simplified Technical English',
        'user',
      );

      expect(removed).toBe(true);
      expect(call).toHaveBeenCalledWith('outputStyle:delete', {
        name: 'Simplified Technical English',
        tier: 'user',
      });
      expect(call).toHaveBeenCalledWith('outputStyle:list', {});
    });

    it('reports a failure without re-reading the list', async () => {
      responses['outputStyle:delete'] = ok({
        success: false,
        clearedActive: false,
        error: {
          code: 'IMMUTABLE',
          message: 'Built-in styles cannot be deleted.',
        },
      });

      const removed = await store.remove('Learning', 'user');

      expect(removed).toBe(false);
      expect(store.failedOperation()).toBe('delete');
      expect(call).not.toHaveBeenCalledWith('outputStyle:list', {});
    });
  });

  describe('copyToProjectTier()', () => {
    it('without a confirmed replace, the project save carries no overwrite, so an existing file is never replaced (item 16)', async () => {
      responses['outputStyle:get'] = ok({ style: { ...USER_STYLE, body: '' } });
      responses['outputStyle:save'] = ok({ success: true });

      await store.copyToProjectTier('Simplified Technical English', false);

      const saveCall = call.mock.calls.find(
        ([method]) => method === 'outputStyle:save',
      );
      expect(saveCall?.[1]).toEqual(
        expect.objectContaining({ tier: 'project' }),
      );
      expect(saveCall?.[1]).not.toHaveProperty('overwrite');
    });

    it('never opens or copies a style whose content is hidden', async () => {
      responses['outputStyle:get'] = ok({
        style: {
          ...USER_STYLE,
          description: '',
          body: '',
          contentHidden: true,
        },
      });

      expect(await store.load(USER_STYLE.name, 'user')).toBeNull();
      expect(store.failedOperation()).toBe('open');
      expect(
        await store.copyToProjectTier(USER_STYLE.name, true),
      ).not.toBeNull();
      expect(store.failedOperation()).toBe('copy');
      expect(call).not.toHaveBeenCalledWith(
        'outputStyle:save',
        expect.anything(),
      );
    });

    it('reads the user-tier style and re-saves it into the project tier (Req 5.5)', async () => {
      responses['outputStyle:get'] = ok({
        style: { ...USER_STYLE, body: '# Style\n\nShort sentences.' },
      });
      responses['outputStyle:save'] = ok({ success: true });

      const error = await store.copyToProjectTier(
        'Simplified Technical English',
        true,
      );

      expect(error).toBeNull();
      expect(call).toHaveBeenCalledWith('outputStyle:get', {
        name: 'Simplified Technical English',
        tier: 'user',
      });
      expect(call).toHaveBeenCalledWith('outputStyle:save', {
        tier: 'project',
        name: 'Simplified Technical English',
        description: 'Short sentences, plain words.',
        keepCodingInstructions: true,
        body: '# Style\n\nShort sentences.',
        overwrite: true,
      });
    });
  });
});
