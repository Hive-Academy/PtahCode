import { Gate01Runner, type Gate01Candidate } from './gate01.runner';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function candidate(job: string): Gate01Candidate<string> {
  return { hash: job, job };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function harness() {
  const first = deferred<string>();
  const second = deferred<string>();
  const invoke = jest.fn((job: string, _budget: 0 | 1) =>
    job === 'first' ? first.promise : second.promise,
  );
  const publish = jest.fn();
  const report = jest.fn();
  const runner = new Gate01Runner<string, string>({
    invoke, publish, report, enabled: () => true,
  });
  return { runner, invoke, publish, report, first, second };
}

describe('Gate01Runner scheduling', () => {
  it('starts the first valid trigger in arrival order while the next trigger is reading', async () => {
    const { runner, invoke, publish, first, second } = harness();
    const readFirst = deferred<Gate01Candidate<string>>();
    const readSecond = deferred<Gate01Candidate<string>>();
    runner.admit(() => readFirst.promise, true);
    runner.admit(() => readSecond.promise, false);
    readFirst.resolve(candidate('first'));
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 0]]);
    readSecond.resolve(candidate('second'));
    first.resolve('discarded');
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 0], ['second', 1]]);
    second.resolve('published');
    await tick();
    expect(publish.mock.calls).toEqual([['published', 'second']]);
  });

  it('withholds a settled result and an older pending gate during a newer deferred read', async () => {
    const { runner, invoke, publish, first, second } = harness();
    runner.admit(async () => candidate('first'), false);
    await tick();
    runner.admit(async () => candidate('pending'), false);
    await tick();
    const read = deferred<Gate01Candidate<string>>();
    runner.admit(() => read.promise, true);
    first.resolve('old route');
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 1]]);
    expect(publish).not.toHaveBeenCalled();

    read.resolve(candidate('latest'));
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 1], ['latest', 0]]);
    second.resolve('latest route');
    await tick();
    expect(publish.mock.calls).toEqual([['latest route', 'latest']]);
  });

  it.each([null, candidate('first')])(
    'releases the original result after a deferred invalid or duplicate read (%j)',
    async (outcome) => {
      const { runner, invoke, publish, first } = harness();
      runner.admit(async () => candidate('first'), false);
      await tick();
      const read = deferred<Gate01Candidate<string> | null>();
      runner.admit(() => read.promise, false);
      first.resolve('route');
      await tick();
      expect(publish).not.toHaveBeenCalled();
      read.resolve(outcome);
      await tick();
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(publish.mock.calls).toEqual([['route', 'first']]);
    },
  );

  it('keeps the physical invocation slot across reset until the old gate settles', async () => {
    const { runner, invoke, publish, first, second } = harness();
    runner.admit(async () => candidate('first'), false);
    await tick();
    runner.reset();
    const read = deferred<Gate01Candidate<string>>();
    runner.admit(() => read.promise, false);
    read.resolve(candidate('after reset'));
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 1]]);

    first.resolve('stale route');
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(invoke.mock.calls).toEqual([['first', 1], ['after reset', 1]]);
    second.resolve('current route');
    await tick();
    expect(publish.mock.calls).toEqual([['current route', 'after reset']]);
  });

  it('drops a pre-reset result that settles during the new generation’s deferred read', async () => {
    const { runner, invoke, publish, first, second } = harness();
    runner.admit(async () => candidate('first'), false);
    await tick();
    runner.reset();
    const read = deferred<Gate01Candidate<string>>();
    runner.admit(() => read.promise, false);
    first.resolve('stale route');
    await tick();
    expect(publish).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledTimes(1);

    read.resolve(candidate('after reset'));
    await tick();
    expect(invoke.mock.calls).toEqual([['first', 1], ['after reset', 1]]);
    second.resolve('current route');
    await tick();
    expect(publish.mock.calls).toEqual([['current route', 'after reset']]);
  });

  it('releases the hold after failure and keeps the failed revision reserved through reset', async () => {
    const invoke = jest.fn(async () => { throw new Error('private plan text'); });
    const publish = jest.fn();
    const report = jest.fn();
    const runner = new Gate01Runner<string, string>({ invoke, publish, report, enabled: () => true });
    runner.admit(async () => candidate('first'), false);
    expect(runner.blocksPreflight).toBe(true);
    await tick();
    expect(runner.blocksPreflight).toBe(false);
    expect(report).toHaveBeenCalledWith('failed', expect.any(Error));
    expect(publish).not.toHaveBeenCalled();
    runner.reset();
    runner.admit(async () => candidate('first'), false);
    await tick();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('duplicate');
  });
});
