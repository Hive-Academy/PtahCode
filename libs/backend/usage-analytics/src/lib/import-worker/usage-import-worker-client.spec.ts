import { resolve } from 'node:path';
import type {
  IUsageImportWorkerProcess,
  IUsageImportWorkerProcessFactory,
  UsageImportWorkerLogger,
} from './usage-import-worker.port';
import type { UsageImportInitPayload } from './usage-import-worker-protocol';
import { UsageImportWorkerClient } from './usage-import-worker-client';

class FakeProcess implements IUsageImportWorkerProcess {
  readonly posted: unknown[] = [];
  killed = 0;
  private readonly messageHandlers: ((msg: unknown) => void)[] = [];
  private readonly exitHandlers: ((code: number | null) => void)[] = [];
  /** When set, `shutdown` makes the process exit by itself. */
  exitOnShutdown = true;

  postMessage(msg: unknown): void {
    this.posted.push(msg);
    if (this.exitOnShutdown && typeof msg === 'object' && msg !== null && 'type' in msg && msg.type === 'shutdown') {
      this.emit({ type: 'stopped' });
      this.exit(0);
    }
  }
  on(event: 'message', cb: (msg: unknown) => void): void;
  on(event: 'exit', cb: (code: number | null) => void): void;
  on(event: 'message' | 'exit', cb: ((msg: unknown) => void) | ((code: number | null) => void)): void {
    if (event === 'message') this.messageHandlers.push(cb as (msg: unknown) => void);
    else this.exitHandlers.push(cb as (code: number | null) => void);
  }
  kill(): void {
    this.killed++;
  }
  emit(msg: unknown): void {
    for (const handler of this.messageHandlers) handler(msg);
  }
  exit(code: number | null): void {
    for (const handler of this.exitHandlers) handler(code);
  }
}

const payload: UsageImportInitPayload = {
  dbPath: '/synthetic/ptah.sqlite', claudeRoots: ['/synthetic/claude'], codexRoots: [],
};
const complete = { claude: 'complete', codex: 'complete' } as const;

function fixture(options: { onPassChanged?: () => void } = {}) {
  const processes: FakeProcess[] = [];
  const factory: IUsageImportWorkerProcessFactory = {
    spawn: jest.fn(() => {
      const child = new FakeProcess();
      processes.push(child);
      return child;
    }),
  };
  const logger: jest.Mocked<UsageImportWorkerLogger> = {
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  };
  const init = jest.fn(async (): Promise<UsageImportInitPayload> => payload);
  const client = new UsageImportWorkerClient(factory, logger, options);
  return { client, factory, logger, init, processes, latest: () => processes[processes.length - 1] };
}

/** Let the async init payload resolve and the spawn finish. */
async function settle(): Promise<void> {
  await jest.advanceTimersByTimeAsync(0);
}

/** Every `roots` message the worker received, in order. */
function rootsMessages(child: FakeProcess): unknown[] {
  return child.posted.filter(
    (msg) => (msg as { type: string }).type === 'roots',
  );
}

describe('UsageImportWorkerClient', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('reports stopped before start, starting after the fork and running on ready', async () => {
    const f = fixture();
    expect(f.client.getImportHealth()).toBe('stopped');
    f.client.start(f.init);
    await settle();
    expect(f.client.getImportHealth()).toBe('starting');
    expect(f.latest().posted).toEqual([{ type: 'init', ...payload, coverage: complete }]);
    f.latest().emit({ type: 'ready' });
    expect(f.client.getImportHealth()).toBe('running');
    f.client.start(f.init);
    expect(f.factory.spawn).toHaveBeenCalledTimes(1);
  });

  it('forwards worker logs at their level with a real Error and rejects invalid messages', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().emit({ type: 'log', level: 'info', message: 'scan', context: { files: 2 } });
    f.latest().emit({ type: 'log', level: 'error', message: 'boom', error: { name: 'TypeError', message: 'bad', stack: 'at x' } });
    f.latest().emit({ type: 'pass', changed: 'yes' });
    expect(f.logger.info).toHaveBeenCalledWith('[usage-import-worker] scan', { files: 2 });
    const [, error] = f.logger.error.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'TypeError', message: 'bad', stack: 'at x' });
    expect(f.logger.warn).toHaveBeenCalledWith('[usage-import-worker] rejected an invalid worker message', expect.anything());
  });

  it('posts refresh only while running, at most once per 60 s', async () => {
    const f = fixture();
    f.client.requestRefresh();
    f.client.start(f.init);
    await settle();
    f.client.requestRefresh();
    expect(f.latest().posted).toHaveLength(1);
    f.latest().emit({ type: 'ready' });
    f.client.requestRefresh();
    f.client.requestRefresh();
    await jest.advanceTimersByTimeAsync(59_000);
    f.client.requestRefresh();
    await jest.advanceTimersByTimeAsync(1_000);
    f.client.requestRefresh();
    expect(f.latest().posted.filter((msg) => (msg as { type: string }).type === 'refresh')).toHaveLength(2);
  });

  it('re-sends roots when they change, checked at most every 10 min', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().emit({ type: 'ready' });
    f.init.mockResolvedValue({ ...payload, codexRoots: ['/synthetic/codex'] });
    f.client.requestRefresh();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    expect(f.latest().posted).toContainEqual({ type: 'roots', claudeRoots: ['/synthetic/claude'], codexRoots: ['/synthetic/codex'], coverage: complete });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(f.latest().posted.filter((msg) => (msg as { type: string }).type === 'roots')).toHaveLength(1);
  });

  it('re-sends roots at once on invalidateRoots, inside the 10 min interval', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });
    f.client.requestRefresh();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(1);

    // The removed account no longer owns its home: the roots must not wait for the interval.
    f.init.mockResolvedValue({ ...payload, codexRoots: ['/synthetic/codex'] });
    f.client.invalidateRoots();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: ['/synthetic/codex'], coverage: complete,
    });
    await f.client.dispose();
  });

  it('re-checks the roots again when invalidateRoots arrives during a check', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });
    // The check in flight read the account store before the removal committed.
    let release: () => void = () => undefined;
    f.init.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return payload;
    });
    const spawned = f.init.mock.calls.length;
    f.client.invalidateRoots();
    await settle();
    f.init.mockResolvedValue({ ...payload, codexRoots: ['/synthetic/codex'] });
    f.client.invalidateRoots();
    release();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(spawned + 2);
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: ['/synthetic/codex'], coverage: complete,
    });
    await f.client.dispose();
  });

  it('checks the roots on ready when the removal arrived while the worker was starting', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    // The init payload was read before the removal committed, and the worker cannot take a
    // message yet, so the check has to run as soon as it reports ready.
    f.init.mockResolvedValue({ ...payload, codexRoots: ['/synthetic/codex'] });
    f.client.invalidateRoots();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(1);
    child.emit({ type: 'ready' });
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: ['/synthetic/codex'], coverage: complete,
    });
    await f.client.dispose();
  });

  it('drops the Codex roots when the check after a removal cannot resolve them', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    f.init.mockRejectedValue(new Error('SQLITE_BUSY'));
    f.client.invalidateRoots();
    await settle();
    // The revocation is sent before the lookup runs, so the Codex roots are gone while this host
    // resolves their replacement. Only Codex ownership changed, so Claude coverage stays complete.
    expect(rootsMessages(child)[0]).toEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [],
      coverage: { claude: 'complete', codex: 'partial' },
    });
    // The failed lookup then marks both providers partial, so no cycle built on the roots the
    // worker still holds reports complete coverage.
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [],
      coverage: { claude: 'partial', codex: 'partial' },
    });
    // A second failed check still re-sends, so the worker raises its roots epoch again and a chunk
    // in flight cannot commit under the removed owner.
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.invalidateRoots();
    await settle();
    expect(rootsMessages(child)).toHaveLength(4);

    // The next check that succeeds restores the roots this host can confirm.
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [root], coverage: complete,
    });
    await f.client.dispose();
  });

  it('starts nothing on invalidateRoots before the worker runs', async () => {
    const f = fixture();
    f.client.invalidateRoots();
    await settle();
    expect(f.factory.spawn).not.toHaveBeenCalled();
    expect(f.init).not.toHaveBeenCalled();
    f.client.start(f.init);
    await settle();
    expect(f.init).toHaveBeenCalledTimes(1);
    await f.client.dispose();
  });

  it('revokes the Codex roots before it resolves their replacement', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });
    expect(rootsMessages(child)).toHaveLength(0);

    // The lookup of the replacement roots reads the account store and the filesystem. A pass that
    // runs while it is blocked must not commit under the removed owner, so the roots are revoked
    // first and only restored once this host can confirm them.
    let release: () => void = () => undefined;
    f.init.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return payload;
    });
    f.client.invalidateRoots();
    await settle();
    expect(rootsMessages(child)).toEqual([
      {
        type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [],
        coverage: { claude: 'complete', codex: 'partial' },
      },
    ]);

    release();
    await settle();
    expect(rootsMessages(child)).toHaveLength(2);
    await f.client.dispose();
  });

  it('discards the roots of a check the removal superseded', async () => {
    const f = fixture();
    const stale = resolve('synthetic/codex-removed');
    const current = resolve('synthetic/codex-ambient');
    f.init.mockResolvedValue({ ...payload, codexRoots: [current] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    // The periodic check reads the account store before the removal commits, so its roots still
    // name the removed owner. It must not reach the worker, whatever order the lookups finish in.
    let release: () => void = () => undefined;
    f.init.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { ...payload, codexRoots: [current, stale] };
    });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    f.init.mockResolvedValue({ ...payload, codexRoots: [current] });
    f.client.invalidateRoots();
    release();
    await settle();

    const sent = rootsMessages(child);
    expect(sent).not.toContainEqual(
      expect.objectContaining({ codexRoots: [current, stale] }),
    );
    expect(sent[sent.length - 1]).toEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [current], coverage: complete,
    });
    await f.client.dispose();
  });

  it('starts the worker without Codex roots after a removal it cannot confirm yet', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    // The worker starts its first pass before it reports ready, and this payload may have been
    // read before the removal committed, so it must start with no Codex root at all.
    f.client.invalidateRoots();
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    expect(child.posted[0]).toEqual({
      type: 'init', ...payload, codexRoots: [],
      coverage: { claude: 'complete', codex: 'partial' },
    });

    // The check on ready restores the roots this host can confirm.
    child.emit({ type: 'ready' });
    await settle();
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [root], coverage: complete,
    });
    await f.client.dispose();
  });

  it('revokes the Codex roots of a worker that is still starting', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    // The init payload named the owner that the removal below retires, and the worker starts
    // its first pass before it reports ready, so the revocation must reach it while it starts.
    expect(child.posted[0]).toEqual({ type: 'init', ...payload, codexRoots: [root], coverage: complete });

    f.client.invalidateRoots();
    await settle();
    expect(rootsMessages(child)).toEqual([
      {
        type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [],
        coverage: { claude: 'complete', codex: 'partial' },
      },
    ]);
    // Only the lookup of the replacement waits for ready, so one lookup runs per change.
    expect(f.init).toHaveBeenCalledTimes(1);

    child.emit({ type: 'ready' });
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [root], coverage: complete,
    });
    await f.client.dispose();
  });

  it('hands the queued roots check to the worker that replaced an exited one', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const first = f.latest();
    first.emit({ type: 'ready' });

    // The lookup of the replacement roots is still running when the worker crashes.
    let release: () => void = () => undefined;
    f.init.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { ...payload, codexRoots: [root] };
    });
    f.client.invalidateRoots();
    await settle();
    first.exit(1);

    // The replacement starts with no Codex root: this host has not confirmed the change yet.
    await jest.advanceTimersByTimeAsync(5_000);
    const second = f.latest();
    expect(second).not.toBe(first);
    expect(second.posted[0]).toEqual({
      type: 'init', ...payload, codexRoots: [],
      coverage: { claude: 'complete', codex: 'partial' },
    });
    second.emit({ type: 'ready' });
    await settle();

    // The lookup of the exited worker confirmed nothing, so the check runs again on the
    // replacement instead of leaving it with no Codex root until the 10 min interval.
    release();
    await settle();
    expect(rootsMessages(second)).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [root], coverage: complete,
    });
    await f.client.dispose();
  });

  it('keeps the change unconfirmed when the lookup of an exited worker settles first', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const first = f.latest();
    first.emit({ type: 'ready' });

    let release: () => void = () => undefined;
    f.init.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { ...payload, codexRoots: [root] };
    });
    f.client.invalidateRoots();
    await settle();
    first.exit(1);

    // The replacement is already forked, and the lookup of the worker that exited settles before
    // it reports ready. That lookup reaches no one, so the change stays unconfirmed: nothing else
    // would make the replacement ask for its Codex roots again before the 10 min interval.
    await jest.advanceTimersByTimeAsync(5_000);
    const second = f.latest();
    expect(second).not.toBe(first);
    release();
    await settle();
    expect(rootsMessages(second)).toHaveLength(0);

    second.emit({ type: 'ready' });
    await settle();
    expect(rootsMessages(second)).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [root], coverage: complete,
    });
    await f.client.dispose();
  });

  it('keys a legacy root as ambient and re-sends it when the account changes', async () => {
    const f = fixture();
    const root = resolve('synthetic/codex');
    const ambient = { root, accountRef: 'ambient', routeFingerprint: '' };
    f.init.mockResolvedValue({ ...payload, codexRoots: [root] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    f.init.mockResolvedValue({ ...payload, codexRoots: [ambient] });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(f.init).toHaveBeenCalledTimes(2);
    expect(child.posted).not.toContainEqual(expect.objectContaining({ type: 'roots' }));

    const reassigned = { ...ambient, accountRef: 'work' };
    f.init.mockResolvedValue({ ...payload, codexRoots: [reassigned] });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(child.posted).toContainEqual({ type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [reassigned], coverage: complete });
    await f.client.dispose();
  });

  it('re-sends roots when only the route fingerprint changes', async () => {
    const f = fixture();
    const record = { root: resolve('synthetic/codex'), accountRef: 'work', routeFingerprint: 'abcd' };
    f.init.mockResolvedValue({ ...payload, codexRoots: [record] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    const updated = { ...record, routeFingerprint: '1234' };
    f.init.mockResolvedValue({ ...payload, codexRoots: [updated] });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();

    expect(child.posted).toContainEqual({ type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [updated], coverage: complete });
    await f.client.dispose();
  });

  it('respawns after a crash with a doubling backoff and ignores the dead worker', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    const first = f.latest();
    first.exit(1);
    expect(f.client.getImportHealth()).toBe('backing-off');
    await jest.advanceTimersByTimeAsync(4_999);
    expect(f.factory.spawn).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(f.factory.spawn).toHaveBeenCalledTimes(2);
    // A message from the replaced worker changes nothing.
    first.emit({ type: 'ready' });
    expect(f.client.getImportHealth()).toBe('starting');
    f.latest().emit({ type: 'init-failed', message: 'schema mismatch' });
    expect(f.latest().killed).toBe(1);
    expect(f.logger.warn).toHaveBeenCalledWith('[usage-import-worker] init failed', { error: 'schema mismatch' });
    await jest.advanceTimersByTimeAsync(9_999);
    expect(f.factory.spawn).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(f.factory.spawn).toHaveBeenCalledTimes(3);
  });

  it('caps the backoff at 10 min and fails after 5 failures inside one hour', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    const delays = [5_000, 10_000, 20_000, 40_000];
    for (const delay of delays) {
      f.latest().exit(1);
      await jest.advanceTimersByTimeAsync(delay);
    }
    expect(f.factory.spawn).toHaveBeenCalledTimes(5);
    f.latest().exit(1);
    expect(f.client.getImportHealth()).toBe('failed');
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(f.factory.spawn).toHaveBeenCalledTimes(5);
  });

  it('caps a long backoff at 10 min when failures are spread over more than an hour', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    // Each failure lands after the previous one aged out of the hour window, so only the backoff grows.
    for (let attempt = 0; attempt < 8; attempt++) {
      await jest.advanceTimersByTimeAsync(61 * 60_000);
      f.latest().exit(1);
      await jest.advanceTimersByTimeAsync(Math.min(5_000 * 2 ** attempt, 10 * 60_000));
    }
    expect(f.factory.spawn).toHaveBeenCalledTimes(9);
    f.latest().exit(1);
    await jest.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(f.factory.spawn).toHaveBeenCalledTimes(9);
    await jest.advanceTimersByTimeAsync(1);
    expect(f.factory.spawn).toHaveBeenCalledTimes(10);
  });

  it('resets the failure count after 10 min ready', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().exit(1);
    await jest.advanceTimersByTimeAsync(5_000);
    f.latest().exit(1);
    await jest.advanceTimersByTimeAsync(10_000);
    f.latest().emit({ type: 'ready' });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.latest().exit(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(f.factory.spawn).toHaveBeenCalledTimes(4);
  });

  it('re-sends roots when only the coverage changes', async () => {
    const f = fixture();
    const record = { root: '/tmp/codex-home-a/sessions', accountRef: 'work', routeFingerprint: 'abcd', homePath: '/tmp/codex-home-a' };
    f.init.mockResolvedValue({ ...payload, codexRoots: [record] });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    f.init.mockResolvedValue({ ...payload, codexRoots: [record], coverage: { claude: 'complete', codex: 'partial' } });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [record], coverage: { claude: 'complete', codex: 'partial' },
    });

    // The same roots with complete coverage again is a change too.
    f.init.mockResolvedValue({ ...payload, codexRoots: [record] });
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    const roots = child.posted.filter((msg) => (msg as { type: string }).type === 'roots');
    expect(roots).toHaveLength(2);
    expect(roots[1]).toEqual({ type: 'roots', claudeRoots: payload.claudeRoots, codexRoots: [record], coverage: complete });
    await f.client.dispose();
  });

  it('marks both providers partial and keeps the previous roots when a re-check throws', async () => {
    const f = fixture();
    const codexRoots = ['/tmp/codex-home-a/sessions'];
    f.init.mockResolvedValue({ ...payload, codexRoots });
    f.client.start(f.init);
    await settle();
    const child = f.latest();
    child.emit({ type: 'ready' });

    f.init.mockRejectedValueOnce(new Error('registry unavailable'));
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(f.logger.warn).toHaveBeenCalledWith('[usage-import-worker] could not re-resolve usage roots', { error: 'registry unavailable' });
    expect(child.posted).toContainEqual({
      type: 'roots', claudeRoots: payload.claudeRoots, codexRoots, coverage: { claude: 'partial', codex: 'partial' },
    });

    // A second failure changes nothing: the worker already holds the partial roots.
    f.init.mockRejectedValueOnce(new Error('registry unavailable'));
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    expect(child.posted.filter((msg) => (msg as { type: string }).type === 'roots')).toHaveLength(1);

    // A re-check that succeeds restores complete coverage.
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    f.client.requestRefresh();
    await settle();
    const roots = child.posted.filter((msg) => (msg as { type: string }).type === 'roots');
    expect(roots).toHaveLength(2);
    expect(roots[1]).toEqual({ type: 'roots', claudeRoots: payload.claudeRoots, codexRoots, coverage: complete });
    expect(f.client.getImportHealth()).toBe('running');
    await f.client.dispose();
  });

  it('counts a failed init payload or spawn as a failure', async () => {
    const f = fixture();
    f.init.mockRejectedValueOnce(new Error('roots unavailable'));
    f.client.start(f.init);
    await settle();
    expect(f.client.getImportHealth()).toBe('backing-off');
    jest.mocked(f.factory.spawn).mockImplementationOnce(() => { throw new Error('fork failed'); });
    await jest.advanceTimersByTimeAsync(5_000);
    expect(f.client.getImportHealth()).toBe('backing-off');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(f.processes).toHaveLength(1);
    expect(f.logger.warn).toHaveBeenCalledWith('[usage-import-worker] spawn failed', { error: 'fork failed' });
  });

  it('calls onPassChanged after 60 s without a changed pass, at most once per 5 min', async () => {
    const onPassChanged = jest.fn();
    const f = fixture({ onPassChanged });
    f.client.start(f.init);
    await settle();
    f.latest().emit({ type: 'ready' });
    f.latest().emit({ type: 'pass', changed: false, durationMs: 3 });
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(onPassChanged).not.toHaveBeenCalled();
    f.latest().emit({ type: 'pass', changed: true, durationMs: 3 });
    await jest.advanceTimersByTimeAsync(30_000);
    f.latest().emit({ type: 'pass', changed: true, durationMs: 3 });
    await jest.advanceTimersByTimeAsync(59_999);
    expect(onPassChanged).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(onPassChanged).toHaveBeenCalledTimes(1);
    f.latest().emit({ type: 'pass', changed: true, durationMs: 3 });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(onPassChanged).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(4 * 60_000);
    expect(onPassChanged).toHaveBeenCalledTimes(2);
  });

  it('cancels a pending onPassChanged on dispose', async () => {
    const onPassChanged = jest.fn();
    const f = fixture({ onPassChanged });
    f.client.start(f.init);
    await settle();
    f.latest().emit({ type: 'pass', changed: true, durationMs: 3 });
    await f.client.dispose();
    await jest.advanceTimersByTimeAsync(10 * 60_000);
    expect(onPassChanged).not.toHaveBeenCalled();
  });

  it('disposes cleanly: posts shutdown, waits for the exit and stops respawning', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().emit({ type: 'ready' });
    await f.client.dispose();
    expect(f.latest().posted.at(-1)).toEqual({ type: 'shutdown' });
    expect(f.client.getImportHealth()).toBe('stopped');
    expect(f.logger.warn).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(f.factory.spawn).toHaveBeenCalledTimes(1);
    f.client.requestRefresh();
    expect(f.latest().posted.at(-1)).toEqual({ type: 'shutdown' });
  });

  it('bounds dispose at 2 s and then kills a worker that does not exit', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().exitOnShutdown = false;
    let done = false;
    const disposed = f.client.dispose().then(() => { done = true; });
    await jest.advanceTimersByTimeAsync(1_999);
    expect(done).toBe(false);
    expect(f.latest().killed).toBe(0);
    await jest.advanceTimersByTimeAsync(1);
    await disposed;
    expect(f.latest().killed).toBe(1);
    expect(f.logger.warn).toHaveBeenCalledWith(
      '[usage-import-worker] process did not exit after shutdown; killing it', { waitedMs: 2_000 },
    );
  });

  it('cancels a pending respawn on dispose and never forks after it', async () => {
    const f = fixture();
    f.client.start(f.init);
    await settle();
    f.latest().exit(1);
    await f.client.dispose();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(f.factory.spawn).toHaveBeenCalledTimes(1);
    const late = fixture();
    late.client.start(late.init);
    await late.client.dispose();
    await settle();
    expect(late.factory.spawn).not.toHaveBeenCalled();
  });

  it('enqueue does nothing', () => {
    const f = fixture();
    f.client.enqueue({ kind: 'turn-settled', sessionId: 's', providerId: 'claude', occurredAtMs: 1 });
    expect(f.factory.spawn).not.toHaveBeenCalled();
  });
});
