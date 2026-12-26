/**
 * `parkForGovernor` — the one governor wait of a pass that holds no slot
 * (TASK_2026_2584).
 *
 * The queue is the REAL `CuratorJobQueue`, so "gives the slot back" and
 * "`cancelAll` rejects the park" are the product's own behaviour. The
 * admission is a stub whose wait the spec settles by hand.
 */
import { CuratorJobQueue, CuratorQueueClosedError } from './curator-job-queue';
import type { CuratorPassAdmission } from './curator-pass-admission';
import { parkForGovernor } from './curator-governor-park';

type Outcome = 'clear' | 'aborted';

/** One recorded governor wait. */
interface Wait {
  readonly signal: AbortSignal;
  settle(outcome: Outcome): void;
}

function stubAdmission() {
  const waits: Wait[] = [];
  const admission = {
    awaitClear: jest.fn((signal: AbortSignal): Promise<Outcome> => {
      return new Promise<Outcome>((resolve) => {
        waits.push({ signal, settle: resolve });
        if (signal.aborted) resolve('aborted');
        // The real governor settles an aborted wait as `aborted`.
        signal.addEventListener('abort', () => resolve('aborted'), {
          once: true,
        });
      });
    }),
  };
  return { admission: admission as unknown as CuratorPassAdmission, waits };
}

function newState() {
  return {
    userInitiated: false,
    governorWait: null as AbortController | null,
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

/** Run `body` as the only pass of a fresh queue, with its turn. */
function runPass(
  queue: CuratorJobQueue,
  body: Parameters<CuratorJobQueue['run']>[0],
) {
  return queue.run(body).then(
    () => 'done' as const,
    (error: unknown) => error,
  );
}

describe('parkForGovernor', () => {
  it('returns once the governor clears, and leaves no wait on the state', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: undefined }),
    );
    await flush();
    expect(state.governorWait).not.toBeNull();
    expect(waits).toHaveLength(1);

    waits[0].settle('clear');
    await expect(pass).resolves.toBe('done');
    expect(state.governorWait).toBeNull();
    expect(admission.awaitClear).toHaveBeenCalledTimes(1);
  });

  it('gives the slot to another pass while it waits', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();
    const order: string[] = [];

    const parked = runPass(queue, async (turn) => {
      order.push('parked-start');
      await parkForGovernor({ turn, admission, state, signal: undefined });
      order.push('parked-end');
    });
    await flush();
    const other = runPass(queue, async () => {
      order.push('other');
    });
    await expect(other).resolves.toBe('done');
    expect(order).toEqual(['parked-start', 'other']);

    waits[0].settle('clear');
    await expect(parked).resolves.toBe('done');
    expect(order).toEqual(['parked-start', 'other', 'parked-end']);
  });

  it('ends the wait when the caller aborts, and returns without throwing', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();
    const caller = new AbortController();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: caller.signal }),
    );
    await flush();
    caller.abort();

    await expect(pass).resolves.toBe('done');
    expect(waits[0].signal.aborted).toBe(true);
    expect(state.governorWait).toBeNull();
  });

  it('ends the wait at once when the caller had already aborted', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();
    const caller = new AbortController();
    caller.abort();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: caller.signal }),
    );

    await expect(pass).resolves.toBe('done');
    expect(waits[0].signal.aborted).toBe(true);
  });

  it('ends the wait when a user join aborts the governor wait, and returns without throwing', async () => {
    const queue = new CuratorJobQueue();
    const { admission } = stubAdmission();
    const state = newState();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: undefined }),
    );
    await flush();
    // What the service does for a user call that joins the parked pass.
    state.userInitiated = true;
    state.governorWait?.abort();

    await expect(pass).resolves.toBe('done');
    expect(state.governorWait).toBeNull();
  });

  it('throws CuratorQueueClosedError when the governor is disposed (host shutdown)', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: undefined }),
    );
    await flush();
    // Neither the caller nor a user ended the wait: only a disposal does that.
    waits[0].settle('aborted');

    await expect(pass).resolves.toBeInstanceOf(CuratorQueueClosedError);
    expect(state.governorWait).toBeNull();
  });

  it('rejects on cancelAll while parked, and aborts the governor wait so none outlives the stop', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: undefined }),
    );
    await flush();
    expect(waits[0].signal.aborted).toBe(false);

    queue.cancelAll();

    await expect(pass).resolves.toBeInstanceOf(CuratorQueueClosedError);
    expect(waits[0].signal.aborted).toBe(true);
    expect(state.governorWait).toBeNull();
    expect(queue.pending).toBe(0);
  });

  it('starts exactly one governor wait per call', async () => {
    const queue = new CuratorJobQueue();
    const { admission, waits } = stubAdmission();
    const state = newState();

    const pass = runPass(queue, (turn) =>
      parkForGovernor({ turn, admission, state, signal: undefined }),
    );
    await flush();
    waits[0].settle('clear');
    await pass;

    expect(admission.awaitClear).toHaveBeenCalledTimes(1);
  });
});
