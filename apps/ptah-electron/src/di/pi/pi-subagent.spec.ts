import 'reflect-metadata';
import { failure } from './pi-isolation';
import { PiInferenceQueue, PiSubagent, piAgentOperation } from './pi-subagent';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

it.each([
  ['over-capacity', 'too large for the model window'],
  ['process-exited', 'Sub-agent failed to complete its task'],
])('reports %s safely to the calling tool', async (code, message) => {
  const operation = piAgentOperation('workspace', undefined, async () => {
    throw failure(code);
  });
  const prepared = await operation.prepare(
    { description: 'fixture', prompt: 'fixture' },
    jest.fn(),
  );
  await expect(
    prepared.execute(jest.fn(), new AbortController().signal),
  ).rejects.toThrow(message);
});

describe('PiInferenceQueue', () => {
  it('rejects a cancelled waiter immediately while keeping FIFO mutual exclusion for later waiters', async () => {
    const queue = new PiInferenceQueue();
    const firstController = new AbortController();
    const releaseFirst = await queue.acquire(firstController.signal);

    const secondController = new AbortController();
    const second = queue.acquire(secondController.signal);

    const thirdController = new AbortController();
    let thirdStarted = false;
    const third = queue.acquire(thirdController.signal).then((releaseThird) => {
      thirdStarted = true;
      return releaseThird;
    });

    let fourthStarted = false;
    const fourth = queue
      .acquire(new AbortController().signal)
      .then((releaseFourth) => {
        fourthStarted = true;
        return releaseFourth;
      });

    const reason = new Error('cancelled while waiting');
    secondController.abort(reason);

    const outcome = await Promise.race([
      second.then(
        () => 'acquired',
        () => 'rejected',
      ),
      flush().then(() => 'pending'),
    ]);
    expect(outcome).toBe('rejected');
    await expect(second).rejects.toBe(reason);
    expect(thirdStarted).toBe(false);

    releaseFirst();
    const releaseThird = await third;
    expect(thirdStarted).toBe(true);
    await flush();
    expect(fourthStarted).toBe(false);
    releaseThird();
    (await fourth)();
  });

  it('rejects an already aborted signal without blocking later waiters and cleans up listeners', async () => {
    const queue = new PiInferenceQueue();
    const reason = new Error('already aborted');
    const abortedController = new AbortController();
    abortedController.abort(reason);

    await expect(queue.acquire(abortedController.signal)).rejects.toBe(reason);

    const controller = new AbortController();
    const addSpy = jest.spyOn(controller.signal, 'addEventListener');
    const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');
    const releaseFirst = await queue.acquire(controller.signal);

    let secondStarted = false;
    const second = queue
      .acquire(new AbortController().signal)
      .then((releaseSecond) => {
        secondStarted = true;
        return releaseSecond;
      });

    // Aborting after acquisition must not unlock the queue prematurely or leak a listener.
    controller.abort(new Error('late abort'));
    await flush();
    expect(secondStarted).toBe(false);
    expect(removeSpy).toHaveBeenCalledTimes(addSpy.mock.calls.length);

    releaseFirst();
    const releaseSecond = await second;
    expect(secondStarted).toBe(true);
    releaseSecond();
  });
});

describe('agent tool limits', () => {
  const tool = (name: string) => ({
    name,
    description: name,
    parameters: {},
    deferred: false,
  });
  function subagent(tools?: readonly string[]) {
    const descriptor = {
      instructions: 'parent',
      catalog: ['WebFetch', 'ptah_grep', 'tracker__update'].map(tool),
    } as unknown as ConstructorParameters<typeof PiSubagent>[1];
    return new PiSubagent(
      {} as ConstructorParameters<typeof PiSubagent>[0],
      descriptor,
      'child',
      jest.fn(),
      jest.fn(),
      tools,
    );
  }
  const usable = (agent: PiSubagent) =>
    [
      'read',
      'bash',
      'edit',
      'write',
      'WebFetch',
      'ptah_grep',
      'tracker__update',
    ].filter((name) => agent.canInvoke(name));

  it.each([
    [
      ['Read', 'Grep'],
      ['read', 'ptah_grep'],
    ],
    [
      ['Read', 'mcp__tracker__update'],
      ['read', 'tracker__update'],
    ],
    [['Read', 'Bash(git status)'], ['read']],
    [['Unknown'], []],
  ])('allows only the declared tools %j', (tools, expected) => {
    const agent = subagent(tools);
    expect(usable(agent)).toEqual(expected);
    expect(agent.descriptor.catalog.map(({ name }) => name)).toEqual(
      expected.filter((name) => name !== 'read'),
    );
    expect(agent.descriptor.instructions).toContain('bash');
  });

  it.each([undefined, [], ['*'], ['All tools']])(
    'keeps the tools of the chat for %j, but never delegation',
    (tools) => {
      const agent = subagent(tools);
      expect(usable(agent)).toHaveLength(7);
      expect(agent.canInvoke('Agent')).toBe(false);
    },
  );

  it('passes the declared tools of the chosen agent to the run', async () => {
    const run = jest.fn(async () => 'done');
    const tools = ['Read'];
    const operation = piAgentOperation(
      'workspace',
      async () => ({
        success: true,
        agents: [{ name: 'review', prompt: 'Review.', tools }],
      }),
      run,
    );
    const prepared = await operation.prepare(
      { description: 'd', prompt: 'p', subagent_type: 'review' },
      jest.fn(),
    );
    const { signal } = new AbortController();
    await prepared.execute(jest.fn(), signal);
    expect(run).toHaveBeenCalledWith('Review.', 'p', signal, tools);
  });
});
