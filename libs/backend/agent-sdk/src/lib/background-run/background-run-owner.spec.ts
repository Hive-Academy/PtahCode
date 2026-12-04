import { BACKGROUND_SETTLEMENT_GRACE_MS, BackgroundRunOwner } from './background-run-owner';

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function openOwner() {
  const controller = new AbortController();
  const owner = new BackgroundRunOwner({
    providerId: 'openai-codex',
    timeoutMs: 10_000,
    maxToolEvents: 2,
    signal: controller.signal,
  });
  return { controller, owner };
}

describe('BackgroundRunOwner', () => {
  it('runs closers once in LIFO order and waits for exit receipts', async () => {
    const { owner } = openOwner();
    const exited = deferred();
    const closed = deferred();
    const order: string[] = [];
    owner.addCloser(() => {
      order.push('outer');
      closed.resolve();
    });
    owner.addCloser(async () => {
      await Promise.resolve();
      order.push('inner');
    });
    owner.addSettlement(exited.promise);

    const settled = jest.fn();
    void owner.settled.then(settled);
    expect(owner.settle()).toBe(owner.settle());
    await closed.promise;
    expect(order).toEqual(['inner', 'outer']);
    expect(settled).not.toHaveBeenCalled();
    exited.resolve();
    await owner.settled;
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it('closes a late handle after abort and awaits its exit', async () => {
    const { owner, controller } = openOwner();
    const acquired = deferred();
    const exited = deferred();
    const close = jest.fn();
    const handle = { pid: 123 };
    const acquisition = owner.trackAcquisition(async () => {
      await acquired.promise;
      return owner.adopt(handle, close, exited.promise);
    });

    await Promise.resolve();
    controller.abort(new Error('vendor details'));
    const settled = jest.fn();
    void owner.settle().then(settled);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    acquired.resolve();
    await expect(acquisition).resolves.toBe(handle);
    expect(close).toHaveBeenCalledWith(handle);
    expect(settled).not.toHaveBeenCalled();
    exited.resolve();
    await owner.settled;
    expect(settled).toHaveBeenCalledTimes(1);
    expect(owner.classify()).toMatchObject({ cause: 'cancelled', jobId: owner.jobId });
    expect(owner.classify().message).not.toContain('vendor details');
  });

  it('keeps the terminal record through cleanup for classification', async () => {
    const { owner } = openOwner();
    owner.recordTerminal({ cause: 'auth', stage: 'start', code: 'signed-out' });
    owner.addCloser(() => owner.recordTerminal({ cause: 'unreachable', code: 'disconnected' }));
    await owner.settle();
    expect(owner.classify()).toMatchObject({
      cause: 'auth',
      stage: 'start',
      code: 'signed-out',
      jobId: owner.jobId,
      providerId: 'openai-codex',
    });
  });

  it('preserves a rejected exit receipt as a settlement failure after other cleanup', async () => {
    const { owner } = openOwner();
    const stopped = deferred();
    const released = deferred();
    owner.addSettlement(stopped.promise);
    owner.addCloser(() => released.promise);
    stopped.reject(new Error('raw runtime details'));
    const failure = expect(owner.settle()).rejects.toMatchObject({
      name: 'BackgroundRunError',
      cause: 'unreachable',
      code: 'settlement-timeout',
      jobId: owner.jobId,
    });
    released.resolve();
    await failure;
    expect(owner.classify().code).toBe('settlement-timeout');
    expect(owner.classify().message).not.toContain('raw runtime details');
  });

  it('starts remaining and late cleanup even when the first closer hangs', async () => {
    jest.useFakeTimers();
    try {
      const { owner } = openOwner();
      const remaining = jest.fn();
      const hung = jest.fn(() => new Promise<void>(() => undefined));
      owner.addCloser(remaining);
      owner.addCloser(hung);

      const failure = expect(owner.settle()).rejects.toMatchObject({ code: 'settlement-timeout' });
      await jest.advanceTimersByTimeAsync(0);
      expect(hung).toHaveBeenCalledTimes(1);
      expect(remaining).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(BACKGROUND_SETTLEMENT_GRACE_MS);
      await failure;
      expect(remaining).toHaveBeenCalledTimes(1);

      const late = jest.fn();
      owner.addCloser(late);
      await Promise.resolve();
      expect(late).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  }, 1000);

  it('settles when an exit receipt arrives after the runtime close deadline', async () => {
    jest.useFakeTimers();
    try {
      const { owner } = openOwner();
      const exited = deferred();
      owner.addSettlement(exited.promise);
      const settled = owner.settle();
      // Codex waits 1 s for exit after stdin closes, then stops the process tree.
      await jest.advanceTimersByTimeAsync(2500);
      exited.resolve();
      await expect(settled).resolves.toBeUndefined();
      expect(BACKGROUND_SETTLEMENT_GRACE_MS).toBeGreaterThan(2500);
    } finally {
      jest.useRealTimers();
    }
  });

  it('aborts on the reported tool-event ceiling and still settles', async () => {
    const { owner } = openOwner();
    owner.setStage('turn');
    owner.toolEventLimitReached();
    expect(owner.signal.aborted).toBe(true);
    expect(owner.classify()).toMatchObject({ cause: 'cancelled', code: 'tool-event-limit', stage: 'turn' });
    await owner.settle();
  });

  it('uses the deadline as a backstop during acquisition', async () => {
    jest.useFakeTimers();
    try {
      const { owner } = openOwner();
      jest.advanceTimersByTime(10_000);
      expect(owner.signal.aborted).toBe(true);
      expect(owner.classify()).toMatchObject({ cause: 'timeout', stage: 'acquire' });
      await owner.settle();
    } finally {
      jest.useRealTimers();
    }
  });
});
