import { InferenceQueue } from './inference-queue';

const interactive = { interactive: true, cancelled: () => false };
const background = { ...interactive, interactive: false };

describe('InferenceQueue', () => {
  it('serves a waiting background unit after four overtakes and resets the burst', async () => {
    const queue = new InferenceQueue();
    const order: string[] = [];
    const submit = (name: string) =>
      queue.enqueue(name.startsWith('i') ? interactive : background, async () =>
        order.push(name),
      );
    await Promise.all(
      ['i1', 'b1', 'b2', 'i2', 'i3', 'i4', 'i5', 'i6', 'i7', 'i8', 'i9'].map(
        submit,
      ),
    );
    expect(order).toEqual([
      // i1 starts before any background unit waits, so it does not count.
      'i1', 'i2', 'i3', 'i4', 'i5', 'b1', 'i6', 'i7', 'i8', 'i9', 'b2',
    ]);
  });

  it('lets a search go first after a long interactive run with no background work', async () => {
    const queue = new InferenceQueue();
    for (let i = 0; i < 9; i++) await queue.enqueue(interactive, async () => i);
    const order: string[] = [];
    await Promise.all([
      queue.enqueue(interactive, async () => order.push('running')),
      queue.enqueue(background, async () => order.push('b')),
      queue.enqueue(interactive, async () => order.push('search')),
    ]);
    expect(order).toEqual(['running', 'search', 'b']);
  });

  it.each([{ cancelled: () => true }, { expiresAtMs: 0 }])(
    'does not count searches that only pass a stale background unit',
    async (stale) => {
      const queue = new InferenceQueue();
      const order: string[] = [];
      let late: Promise<unknown> = Promise.resolve();
      const submit = (name: string) =>
        queue.enqueue(name === 'b' ? background : interactive, async () => {
          order.push(name);
          await Promise.resolve();
          if (name === 's4') late = Promise.all([submit('b'), submit('last')]);
        });
      const running = submit('running');
      let cancelled = false;
      const dead = queue.enqueue(
        { ...background, ...stale, cancelled: () => cancelled && !!stale.cancelled },
        async () => order.push('dead'),
      );
      cancelled = true;
      await Promise.all([
        running,
        expect(dead).rejects.toThrow(/cancelled|deadline/),
        ...['s1', 's2', 's3', 's4'].map(submit),
      ]);
      await late;
      expect(order).toEqual(['running', 's1', 's2', 's3', 's4', 'last', 'b']);
    },
  );

  it('rejects a stale background unit while searches keep the queue busy', async () => {
    const queue = new InferenceQueue();
    let cancelled = false;
    let searches = 0;
    const search = (): Promise<unknown> =>
      queue.enqueue(interactive, async () => {
        await Promise.resolve();
        if (++searches < 50) void search();
      });
    void search();
    const dead = queue.enqueue(
      { ...background, cancelled: () => cancelled },
      async () => undefined,
    );
    cancelled = true;
    await expect(dead).rejects.toThrow('cancelled');
    // At the next dispatch, not only once the fairness turn reaches it.
    expect(searches).toBeLessThan(3);
  });

  it('continues after failure and skips stale units without counting them', async () => {
    const queue = new InferenceQueue();
    const order: string[] = [];
    const failed = queue.enqueue(interactive, async () => {
      throw new Error('failed');
    });
    const skipped = jest.fn();
    const expired = queue.enqueue({ ...interactive, expiresAtMs: 0 }, skipped);
    const cancelled = queue.enqueue(
      { ...interactive, cancelled: () => true },
      skipped,
    );
    const waiting = queue.enqueue(background, async () => order.push('b'));
    const queries = [1, 2, 3, 4].map((id) =>
      queue.enqueue(interactive, async () => order.push(String(id))),
    );
    await Promise.all([
      expect(failed).rejects.toThrow('failed'),
      expect(expired).rejects.toThrow('deadline'),
      expect(cancelled).rejects.toThrow('cancelled'),
      waiting,
      ...queries,
    ]);
    expect(skipped).not.toHaveBeenCalled();
    expect(order).toEqual(['1', '2', '3', '4', 'b']);
  });
});
