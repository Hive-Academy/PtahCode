import { createFlatStreamProjector } from '@ptah-extension/provider-session-contracts';
import { PiGate } from './pi-gate';
import { piAgentTool } from './pi-subagent';
import { randomUUID } from 'node:crypto';
import type {
  PiProviderSessionOpenRequest,
  ProviderSessionEvent,
} from '@ptah-extension/provider-session-contracts';
import {
  PiChatRuntime,
  PiLiveSession,
  type PiRuntimePorts,
  type PiOperation,
} from './pi-runtime';
import {
  validPiCatalogEntry,
  PiChannel,
  piAddressFromOpen,
  PI_CHUNK_BYTES,
  type PiAddress,
  type PiHostMessage,
  type PiWorkerMessage,
} from './pi-protocol';
import type { PiProcess } from './pi-isolation';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing test fixture');
  return value;
}

async function expectFailedTurn(
  events: AsyncIterator<ProviderSessionEvent, void>,
  expected: object,
) {
  const failure = await events.next();
  if (failure.done || failure.value.type !== 'error')
    throw new Error('Expected an error event before the failed terminal');
  const { error, turnId, sequence } = failure.value;
  const terminal = await events.next();
  expect(terminal.value).toMatchObject({
    type: 'terminal',
    status: 'failed',
    turnId,
    sequence: sequence + 1,
    ...expected,
  });
  if (terminal.done || terminal.value.type !== 'terminal')
    throw new Error('Expected a failed terminal');
  expect(terminal.value.error).toEqual(error);
}

class Child implements PiProcess {
  pid = 123;
  exit!: () => void;
  exited = new Promise<void>((resolve) => {
    this.exit = resolve;
  });
  listener?: (frame: unknown) => void;
  worker?: PiChannel<'worker'>;
  address?: PiAddress;
  messages: PiHostMessage[] = [];
  outbound: unknown[] = [];
  autoReady = true;
  autoClose = true;
  autoSteer = true;
  autoCredit = true;
  autoCancel = true;
  pong = true;
  kill = jest.fn(() => this.exit());
  listen(listener: (frame: unknown) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
  post = (frame: unknown) => {
    queueMicrotask(() => {
      if (!this.worker) {
        this.address = piAddressFromOpen(frame);
        this.worker = new PiChannel('worker', this.address, (raw) => {
          this.outbound.push(raw);
          queueMicrotask(() => this.listener?.(raw));
        });
      }
      const msg = this.worker.receive(frame);
      if (!msg) return;
      this.messages.push(msg);
      if (msg.type === 'open' && this.autoReady)
        this.send({ type: 'ready', nativeId: msg.nativeId });
      if (msg.type === 'ping' && this.pong)
        this.send({ type: 'pong', requestId: msg.requestId });
      if (msg.type === 'close' && this.autoClose) this.exit();
      if (
        msg.type === 'prompt' ||
        msg.type === 'compact' ||
        (msg.type === 'steer' && this.autoSteer)
      )
        this.send({
          type: 'admitted',
          turnId: msg.turnId,
          ...(msg.type === 'steer' ? { requestId: msg.requestId } : {}),
        });
      if (msg.type === 'cancel' && this.autoCancel)
        this.send({
          type: 'settled',
          turnId: msg.turnId,
          status: 'interrupted',
        });
      if (msg.type === 'inferenceReply' && this.autoCredit)
        this.send({
          type: 'replyCredit',
          turnId: msg.turnId,
          requestId: msg.requestId,
          index: msg.index,
        });
    });
  };
  send(msg: PiWorkerMessage) {
    required(this.worker).send(msg);
  }
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
function request(runId = 'a'): PiProviderSessionOpenRequest {
  return {
    runId,
    profile: 'pi',
    consumer: 'chat',
    policy: {
      cwd: '/workspace/' + runId,
      permission: runId === 'a' ? 'ask' : 'plan',
    },
    source: {
      sourceId: 'unsloth-local',
      connectionId: runId,
      keyRevision: 1,
      consentRevision: 1,
    },
    model: 'model-' + runId,
    toolProfile: 'coding',
    approvals: { request: jest.fn() },
  };
}
function fixture(...children: Child[]) {
  const gate = jest.fn(
    async (_op: PiOperation): ReturnType<PiRuntimePorts['gate']> => ({
      outcome: 'completed',
      output: 'ok',
    }),
  );
  const inference = jest.fn(
    async (
      _op: PiOperation,
      _body: unknown,
      onChunk: (text: string) => Promise<void>,
    ) => {
      await onChunk('response');
      return undefined;
    },
  );
  const append = jest.fn(async (_op: PiOperation) => undefined);
  const ports: PiRuntimePorts = {
    generation: () => 1,
    selection: ({ runId }) => request(runId),
    describe: async (req) => ({
      instructions: req.instructions ?? '',
      toolProfile: req.toolProfile,
      promptProfile: 'full',
      model: {
        id: req.model,
        api: 'openai-completions',
        contextWindow: 4096,
        maxTokens: 512,
      },
      catalog: [],
    }),
    spawn: () => required(children.shift()),
    gate,
    inference,
    journal: {
      create: jest.fn(),
      restore: () => [],
      append,
      beginTurn: jest.fn(),
      endTurn: jest.fn(),
      pending: jest.fn(),
      settle: jest.fn(),
      close: jest.fn(),
    },
  };
  return { runtime: new PiChatRuntime(ports), ports, gate, inference, append };
}
describe('Pi session supervision', () => {
  beforeEach(() =>
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] }),
  );
  afterEach(() => jest.useRealTimers());
  it.each(['unsloth-local', 'anthropic'] as const)(
    'gates images before dispatch for %s',
    async (sourceId) => {
      const child = new Child();
      const { runtime, ports } = fixture(child);
      const base = request();
      const selected = {
        ...base,
        model: 'claude-sonnet-4-6',
        source: { ...base.source, sourceId },
      };
      ports.selection = () => selected;
      const session = await runtime.open(selected);
      const image = {
        mimeType: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      };
      const input = { text: 'fixture', images: [image] };
      expect(session.capabilities().images).toBe(sourceId === 'anthropic');
      await expect(
        session.prompt({ ...input, images: [{ ...image, data: 'AAAA' }] }),
      ).rejects.toThrow(/images/i);
      if (sourceId === 'anthropic') {
        for (const images of [
          Array(5).fill(image),
          [{ ...image, data: 'A'.repeat(524292) }],
        ]) {
          const refusal = {
            errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
            message: expect.stringContaining('384 KiB each and 512 KiB total'),
          };
          await expect(
            session.prompt({ ...input, images }),
          ).rejects.toMatchObject(refusal);
          await expect(
            session.steer({ ...input, images }, 'unused'),
          ).rejects.toMatchObject(refusal);
        }
        ports.journal.activeImageBytes = () => 4 * 1024 * 1024;
        await expect(session.prompt({ text: 'fixture' })).rejects.toThrow(
          /Start a new chat or compact/,
        );
        expect(ports.journal.beginTurn).not.toHaveBeenCalled();
        expect(
          child.messages.some((m) => m.type === 'prompt' || m.type === 'steer'),
        ).toBe(false);
        ports.journal.activeImageBytes = () => 0;
        await session.prompt(input);
        expect(child.messages.find((m) => m.type === 'prompt')).toMatchObject({
          images: [{ type: 'image', ...image }],
        });
      } else {
        await expect(session.prompt(input)).rejects.toThrow(/images/i);
        expect(child.messages.some((m) => m.type === 'prompt')).toBe(false);
      }
      await session.close();
    },
  );
  it('freezes effort until the next turn, including compaction', async () => {
    const child = new Child();
    const { runtime, ports, inference } = fixture(child);
    const base = request();
    const selected = {
      ...base,
      model: 'claude-sonnet-4-6',
      source: { ...base.source, sourceId: 'anthropic' as const },
    };
    ports.selection = () => selected;
    const session = await runtime.open(selected);
    expect(session.capabilities().setEffort).toBe(true);
    await session.setEffort('low');
    const { turnId } = await session.prompt({ text: 'fixture' });
    await session.setEffort('high');
    for (const requestId of ['initial', 'continuation']) {
      child.send({ type: 'inference', turnId, requestId, body: {} });
      await tick();
    }
    expect(inference.mock.calls.map(([op]) => op.effort)).toEqual([
      'low',
      'low',
    ]);
    child.send({ type: 'settled', turnId, status: 'completed' });
    await tick();
    const result = expect(session.compact()).rejects.toThrow();
    await tick();
    const compact = required(child.messages.find((m) => m.type === 'compact'));
    child.send({
      type: 'inference',
      turnId: compact.turnId,
      requestId: 'summary',
      body: {},
    });
    await tick();
    expect(inference.mock.calls[2][0].effort).toBe('high');
    await session.interrupt(compact.turnId);
    await result;
    await session.close();
  });
  it('ignores unsupported effort without dispatching a turn', async () => {
    const child = new Child();
    const { runtime, inference } = fixture(child);
    const session = await runtime.open(request());
    expect(session.capabilities().setEffort).toBe(false);
    for (const effort of ['high', undefined, 'unknown']) {
      await expect(session.setEffort(effort)).resolves.toMatchObject({
        revision: 0,
      });
    }
    expect(child.messages.some((m) => m.type === 'prompt')).toBe(false);
    expect(inference).not.toHaveBeenCalled();
    await session.close();
  });
  it.each(['revoked', 'closed'] as const)(
    'checks a prompt after an outstanding ACK when %s',
    async (action) => {
      const child = new Child();
      const { runtime, append } = fixture(child);
      const session = await runtime.open(request());
      await tick();
      const receive = required(child.listener);
      const held: unknown[] = [];
      child.listener = (frame) => held.push(frame);
      jest.advanceTimersByTime(5000);
      await tick();
      let allowed = true;
      const check = jest.fn(() => {
        if (!allowed) throw Error('revoked');
      });
      const pending = expect(
        session.guardedPrompt!({ text: 'fixture' }, check),
      ).rejects.toThrow();
      expect(check).not.toHaveBeenCalled();
      allowed = false;
      const closing = action === 'closed' ? session.close() : undefined;
      child.listener = receive;
      for (const frame of held) receive(frame);
      await pending;
      expect(child.messages.filter((m) => m.type === 'prompt')).toHaveLength(0);
      expect(append).not.toHaveBeenCalled();
      if (closing) {
        await closing;
        expect(check).not.toHaveBeenCalled();
      } else {
        expect(check).toHaveBeenCalledTimes(1);
        await session.guardedPrompt!({ text: 'next' }, () => undefined);
        expect(child.messages.filter((m) => m.type === 'prompt')).toHaveLength(
          1,
        );
        await session.close();
      }
    },
  );
  it.each(['Stop', 'mode change'])(
    'revokes a queued native approval on %s',
    async (action) => {
      const child = new Child();
      const { runtime, gate } = fixture(child);
      const mode = new AbortController();
      let approve!: () => void;
      gate.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => {
          approve = resolve;
        });
        return {
          outcome: 'completed',
          output: 'approved',
          modeSignal: mode.signal,
        };
      });
      const session = await runtime.open(request());
      const { turnId } = await session.prompt({ text: 'fixture' });
      child.send({
        type: 'invoke',
        turnId,
        requestId: 'shell',
        name: 'bash',
        args: { command: 'pwd' },
      });
      await tick();
      const receive = required(child.listener);
      const held: unknown[] = [];
      child.listener = (frame) => held.push(frame);
      jest.advanceTimersByTime(5000);
      await tick();
      expect(child.messages.at(-1)?.type).toBe('ping');
      approve();
      await tick();
      if (action === 'Stop') await session.interrupt(turnId);
      else mode.abort();
      child.listener = receive;
      for (const frame of held) receive(frame);
      await tick();
      expect(child.messages.some((m) => m.type === 'toolResult')).toBe(false);
      expect(child.messages.at(-1)?.type).toBe(
        action === 'Stop' ? 'cancel' : 'refused',
      );
      await runtime.dispose();
    },
  );
  it('delivers the close after a turn timeout behind an outstanding ACK', async () => {
    const child = new Child();
    const { runtime } = fixture(child);
    const session = await runtime.open({
      ...request(),
      promptTimeoutMs: 6000,
    });
    await session.prompt({ text: 'fixture' });
    await tick();
    const receive = required(child.listener);
    const held: unknown[] = [];
    child.listener = (frame) => held.push(frame);
    jest.advanceTimersByTime(5000);
    await tick();
    jest.advanceTimersByTime(1000);
    await tick();
    expect(child.messages.at(-1)?.type).toBe('ping');
    // Without a listener the worker never learns that it must stop its shell.
    required(child.listener);
    child.listener = receive;
    for (const frame of held) receive(frame);
    await tick();
    expect(child.messages.at(-1)?.type).toBe('close');
    expect(child.kill).not.toHaveBeenCalled();
    await runtime.dispose();
  });
  it('checks the approved route after command expansion', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    let allowed = true;
    ports.expandCommand = async () => {
      allowed = false;
      return 'body';
    };
    const session = await runtime.open(request());
    await expect(
      session.guardedPrompt!({ text: '/fixture', userTypedSlash: true }, () => {
        if (!allowed) throw Error('revoked');
      }),
    ).rejects.toThrow('revoked');
    expect(child.messages.some((m) => m.type === 'prompt')).toBe(false);
    await session.close();
  });
  it('commits a command expansion only after the turn is accepted', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const commit = jest.fn();
    ports.expandCommand = async () => ({ text: 'body', commit });
    const session = await runtime.open(request());
    await expect(
      session.guardedPrompt!({ text: '/fixture', userTypedSlash: true }, () => {
        throw Error('revoked');
      }),
    ).rejects.toThrow('revoked');
    expect(commit).not.toHaveBeenCalled();
    await session.prompt({ text: '/fixture', userTypedSlash: true });
    expect(commit).toHaveBeenCalledTimes(1);
    await session.close();
  });
  it.each([
    'abort',
    'disable',
    'close',
    'dispose',
    'reject',
    'timeout',
  ] as const)(
    'reserves the run during describe and releases it on %s',
    async (action) => {
      const child = new Child();
      const { runtime, ports } = fixture(child);
      const describe = ports.describe;
      const controller = new AbortController();
      let pending!: AbortSignal;
      let port!: object;
      let reject!: (error: Error) => void;
      ports.spawn = jest.fn(ports.spawn);
      ports.describe = (_request, context, signal) => {
        pending = signal;
        port = context.port;
        return new Promise((_resolve, fail) => {
          reject = fail;
        });
      };
      const opening = expect(
        runtime.open(request(), controller.signal),
      ).rejects.toThrow(
        action === 'timeout'
          ? 'Pi tool setup timed out'
          : 'Pi session request failed',
      );
      await expect(runtime.open(request())).rejects.toThrow();
      if (action === 'timeout') await jest.advanceTimersByTimeAsync(30000);
      if (action === 'abort') controller.abort(Error('private'));
      if (action === 'disable') {
        ports.generation = () => undefined;
        await jest.advanceTimersByTimeAsync(100);
      }
      if (action === 'close') {
        if (!(port instanceof PiLiveSession))
          throw Error('Expected the reserved session');
        await port.close();
      }
      if (action === 'dispose') await runtime.dispose();
      if (action === 'reject') reject(Error('private'));
      await opening;
      expect(pending.aborted).toBe(action !== 'reject');
      expect(ports.spawn).not.toHaveBeenCalled();
      expect(ports.journal.create).not.toHaveBeenCalled();
      expect(ports.journal.close).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
      if (action !== 'dispose') {
        ports.generation = () => 2;
        ports.describe = describe;
        await runtime.open(request());
        await runtime.dispose();
      }
    },
  );
  it('keeps the port identity and reports transitions once despite observer failures', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const describe = jest.fn(ports.describe);
    ports.describe = describe;
    const lifecycle = jest.fn(
      (_event: Parameters<NonNullable<PiRuntimePorts['lifecycle']>>[0]) => {
        throw Error('observer');
      },
    );
    ports.lifecycle = lifecycle;
    const session = await runtime.open(request());
    expect(describe.mock.calls[0][1].port).toBe(session);
    const first = await session.prompt({ text: 'first' });
    child.send({ type: 'settled', ...first, status: 'completed' });
    await tick();
    const second = await session.prompt({ text: 'second' });
    await session.interrupt(second.turnId);
    await tick();
    await session.close({ idle: true });
    await session.close();
    const base = {
      runId: 'a',
      nativeSessionId: session.nativeSessionId,
      processGeneration: session.processGeneration,
    };
    expect(lifecycle.mock.calls.map(([event]) => event)).toEqual([
      { ...base, type: 'opened' },
      { ...base, type: 'turn-started', ...first },
      { ...base, type: 'turn-ended', ...first },
      { ...base, type: 'turn-started', ...second },
      { ...base, type: 'turn-stopped', ...second },
      { ...base, type: 'closed', idle: true },
    ]);
  });
  it('lets a concurrent full close override idle release', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const lifecycle = jest.fn();
    ports.lifecycle = lifecycle;
    const session = await runtime.open(request());
    child.autoClose = false;
    const closing = Promise.all([
      session.close({ idle: true }),
      session.close(),
    ]);
    expect(lifecycle).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'closed' }),
    );
    child.exit();
    await closing;
    expect(lifecycle).toHaveBeenCalledTimes(2);
    expect(lifecycle.mock.calls[1][0]).toMatchObject({ type: 'closed' });
    expect(lifecycle.mock.calls[1][0]).not.toHaveProperty('idle');
  });
  it('gives long checks the bash deadline and normal tools 90 seconds', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    ports.gate = () => new Promise(() => undefined);
    const session = await runtime.open(request());
    const turn = await session.prompt({ text: 'check' });
    for (const name of ['ptah_run_check', 'ptah_grep'])
      child.send({ type: 'invoke', ...turn, requestId: name, name, args: {} });
    await tick();
    await jest.advanceTimersByTimeAsync(90_000);
    const refused = () =>
      child.messages
        .filter((msg) => msg.type === 'refused')
        .map((msg) => msg.requestId);
    expect(refused()).toEqual(['ptah_grep']);
    await jest.advanceTimersByTimeAsync(570_000);
    expect(refused()).toEqual(['ptah_grep', 'ptah_run_check']);
    await runtime.dispose();
  });
  it('admits a four MiB inference through bounded transport credits and refuses the next byte', async () => {
    const child = new Child();
    const { runtime, inference } = fixture(child);
    const session = await runtime.open(request());
    const turn = await session.prompt({ text: 'large' });
    const text = 'x'.repeat(
      4 * 1024 * 1024 - JSON.stringify({ text: '' }).length,
    );
    const requestBody = {
      type: 'inference' as const,
      ...turn,
      requestId: 'large',
      body: { text },
    };
    const before = child.outbound.length;
    child.send(requestBody);
    expect(child.outbound.length - before).toBe(4);
    await tick();
    expect(child.outbound.length - before).toBeGreaterThan(64);
    expect(inference).toHaveBeenCalledTimes(1);
    child.send({
      ...requestBody,
      requestId: 'oversize',
      body: { text: text + 'x' },
    });
    await tick();
    expect(inference).toHaveBeenCalledTimes(1);
    expect(child.messages.at(-1)).toMatchObject({
      type: 'refused',
      requestId: 'oversize',
    });
    await runtime.dispose();
  });
  it('delivers over 131072 records in a single session', () => {
    const address = { generation: 1, nonce: randomUUID() };
    let raw: unknown;
    const worker = new PiChannel('worker', address, (frame) => {
      raw = frame;
    });
    const host = new PiChannel('host', address, (ack) => worker.receive(ack));
    let count = 0;
    for (let i = 0; i < 131073; i++) {
      worker.send({ type: 'pong', requestId: 'id' });
      if (host.receive(raw)?.type === 'pong') count++;
    }
    expect(count).toBe(131073);
  }, 30000);
  it('renews inference progress beyond eleven minutes and 16384 chunks', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    ports.inference = async (_op, _body, chunk) => {
      for (let i = 0; i < 17000; i++) {
        if (i % 4000 === 0)
          await new Promise((resolve) => setTimeout(resolve, 200000));
        await chunk('x');
      }
      return undefined;
    };
    const session = await runtime.open(request());
    const turn = await session.prompt({ text: 'long' });
    child.send({ type: 'inference', ...turn, requestId: 'first', body: {} });
    await tick();
    await jest.advanceTimersByTimeAsync(1000000);
    expect(
      child.messages.filter((m) => m.type === 'inferenceReply').at(-1),
    ).toMatchObject({ type: 'inferenceReply', index: 17000, end: true });
    await runtime.dispose();
  }, 30000);
  it('fails broken on append rejection even with a crossed completion', async () => {
    const child = new Child(),
      { runtime, ports, append } = fixture(child);
    append.mockRejectedValueOnce(Error('private'));
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'save' });
    child.send({ type: 'entry', ...turn, requestId: 'entry', entry: {} });
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await expectFailedTurn(events, {
      disposition: 'broken',
      error: { message: expect.stringContaining('journal-failed') },
    });
    expect(ports.journal.endTurn).toHaveBeenCalledWith(
      expect.anything(),
      'failed',
    );
    await session.close();
    expect(ports.journal.close).toHaveBeenCalledTimes(1);
  });
  it('drains cancelled entries in order across immediate worker exit', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    child.autoCancel = false;
    const writes: string[] = [];
    ports.journal.append = async (op) => {
      await tick();
      writes.push(op.requestId);
    };
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'cancel' });
    await session.interrupt(turn.turnId);
    for (let i = 0; i < 6; i++)
      child.send({ type: 'entry', ...turn, requestId: String(i), entry: {} });
    await tick();
    child.exit();
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
      disposition: 'broken',
    });
    expect(writes).toEqual(['0', '1', '2', '3', '4', '5']);
    expect(ports.journal.endTurn).toHaveBeenCalledWith(
      expect.anything(),
      'interrupted',
    );
    await runtime.dispose();
  });
  it('stops a worker that does not acknowledge a cancel within 2 seconds', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    child.autoCancel = false;
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'cancel' });
    await session.interrupt(turn.turnId);
    await tick();
    const closes = () => child.messages.filter((m) => m.type === 'close');
    await jest.advanceTimersByTimeAsync(1999);
    await tick();
    expect(closes()).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(1);
    await tick();
    expect(closes()).toHaveLength(1);
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
      disposition: 'broken',
    });
    await runtime.dispose();
  });
  it('keeps the session reusable when the worker acknowledges a cancel inside the window', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    ports.cancelAckMs = 30_000;
    child.autoCancel = false;
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'cancel' });
    await session.interrupt(turn.turnId);
    await tick();
    // Past the 2 second product default: the wider window still holds.
    await jest.advanceTimersByTimeAsync(10_000);
    child.send({ type: 'settled', turnId: turn.turnId, status: 'interrupted' });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
      disposition: 'reusable',
    });
    expect(child.kill).not.toHaveBeenCalled();
    await runtime.dispose();
  });
  it('refuses a full journal before sending a prompt', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    ports.journal.beginTurn = () => {
      throw Object.assign(Error(), { reason: 'limit' });
    };
    const session = await runtime.open(request());
    await expect(session.prompt({ text: 'skip' })).rejects.toThrow(
      'history is full',
    );
    expect(child.messages.map((m) => m.type)).toEqual(['open']);
    await runtime.dispose();
  });
  it('waits for retirement before reopening the same run', async () => {
    const old = new Child(),
      next = new Child(),
      { runtime, ports } = fixture(old, next);
    old.autoClose = false;
    const first = await runtime.open(request());
    const closed = first.close();
    const fresh = runtime.open(request());
    await tick();
    expect(next.messages).toHaveLength(0);
    old.exit();
    await closed;
    expect((await fresh).nativeSessionId).not.toEqual(first.nativeSessionId);
    expect(ports.journal.close).toHaveBeenCalledWith(first.nativeSessionId);
    await runtime.dispose();
  });
  it('shows the output limit when the final answer is truncated', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'long' });
    child.send({ ...turn, type: 'settled', status: 'failed', error: 'length' });
    await expectFailedTurn(events, {
      error: { message: expect.stringContaining('output limit') },
    });
    await runtime.dispose();
  });
  it('reports the output limit after text even with a full display queue', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    ports.inference = async () => ({
      input: 3,
      output: 256,
      cacheRead: 0,
      cacheWrite: 0,
    });
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'long' });
    child.send({ type: 'inference', ...turn, requestId: 'i', body: {} });
    await tick();
    expect((await events.next()).value).toMatchObject({
      type: 'usageProgress',
    });
    for (let i = 0; i < 256; i++) {
      child.send({
        type: 'event',
        ...turn,
        event: 'text',
        itemId: String(i),
        text: 'partial',
      });
      if (i % 20 === 0) await tick();
    }
    child.send({ ...turn, type: 'settled', status: 'failed', error: 'length' });
    await tick();
    for (let i = 0; i < 256; i++)
      expect((await events.next()).value).toMatchObject({
        type: 'textDelta',
        itemId: String(i),
        delta: 'partial',
      });
    await expectFailedTurn(events, {
      ...turn,
      disposition: 'reusable',
      usage: { inputTokens: 3, outputTokens: 256 },
      error: {
        code: 'turn-failed',
        message:
          'The answer was cut off at the model output limit. Ask Pi to continue.',
      },
    });
    await runtime.dispose();
  });
  it.each([true, false])(
    'reports one full close on unconfirmed idle kill (throws %s)',
    async (throws) => {
      const child = new Child(),
        { runtime, ports } = fixture(child);
      const lifecycle = jest.fn();
      ports.lifecycle = lifecycle;
      child.autoClose = false;
      child.kill.mockImplementation(() => {
        if (throws) throw Error();
      });
      const session = await runtime.open(request());
      const stopped = expect(session.close({ idle: true })).rejects.toThrow();
      await jest.advanceTimersByTimeAsync(3800);
      await stopped;
      const closes = () =>
        lifecycle.mock.calls.filter(([event]) => event.type === 'closed');
      expect(closes()).toHaveLength(1);
      expect(closes()[0][0].idle).toBeUndefined();
      child.exit();
      await tick();
      expect(closes()).toHaveLength(1);
      await runtime.dispose();
    },
  );
  it('explains a repeated model tool call ID', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'test' });
    child.send({
      ...turn,
      type: 'settled',
      status: 'failed',
      error: 'duplicate-tool-id',
    });
    await expectFailedTurn(events, {
      error: { message: expect.stringContaining('repeated a tool call ID') },
    });
    await runtime.dispose();
  });
  it('explains the turn traffic limit', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'large' });
    if (!(session instanceof PiLiveSession)) throw Error();
    required(session['turn']).receivedBytes = 256 * 1024 * 1024;
    child.send({ ...turn, type: 'settled', status: 'completed' });
    await expectFailedTurn(events, {
      error: {
        code: 'request-failed',
        message: expect.stringContaining('Start a new chat'),
      },
    });
    await runtime.dispose();
  });
  it('releases a failed open once even if kill times out', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    child.autoReady = child.autoClose = false;
    child.kill.mockImplementation(() => undefined);
    const opening = expect(runtime.open(request())).rejects.toThrow();
    await jest.advanceTimersByTimeAsync(33800);
    await opening;
    expect(ports.journal.close).toHaveBeenCalledTimes(1);
    child.exit();
    await tick();
    expect(ports.journal.close).toHaveBeenCalledTimes(1);
    await runtime.dispose();
  });
  it('expires after five idle minutes despite pongs', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    await session.prompt({ text: 'stall' });
    await jest.advanceTimersByTimeAsync(299999);
    expect(session.isTurnRunning()).toBe(true);
    await jest.advanceTimersByTimeAsync(1);
    await expectFailedTurn(events, {
      error: { code: 'prompt-timeout' },
    });
    await runtime.dispose();
  });
  it('bounds display backlog and delivers a terminal to a slow consumer', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'burst' });
    for (let i = 0; i < 350; i++) {
      child.send({
        type: 'event',
        ...turn,
        itemId: String(i),
        event: 'reasoning',
        text: 'busy',
      });
      if (i % 20 === 0) await tick();
    }
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await tick();
    for (let i = 0; i < 256; i++)
      expect((await events.next()).value).toMatchObject({ type: 'reasoning' });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    await session.prompt({ text: 'again' });
    await runtime.dispose();
  });
  it('stops a byte flood below the frame ceiling', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const turn = await session.prompt({ text: 'burst' });
    for (let i = 0; i < 520; i++) {
      child.send({
        type: 'event',
        ...turn,
        itemId: 'x',
        event: 'text',
        text: 'a'.repeat(65535),
      });
      if (i % 20 === 0) await tick();
    }
    await tick();
    expect(child.messages.at(-1)?.type).toBe('close');
    await runtime.dispose();
  });
  it('opens, admits, steers, streams in order, journals, interrupts the matching turn and reuses the process', async () => {
    const child = new Child(),
      { runtime, append } = fixture(child);
    const session = await runtime.open(request());
    const abort = new AbortController(),
      events = session.events(abort.signal);
    const { turnId } = await session.prompt({ text: 'start' });
    await expect(session.prompt({ text: 'overlap' })).rejects.toThrow();
    await expect(session.steer({ text: 'bad' }, 'other')).rejects.toThrow();
    await expect(session.steer({ text: 'continue' }, turnId)).resolves.toEqual({
      turnId,
    });
    child.send({
      type: 'event',
      turnId,
      event: 'text',
      itemId: 'm',
      text: 'first',
    });
    child.send({
      type: 'entry',
      turnId,
      requestId: 'j',
      entry: { id: 'entry' },
    });
    await tick();
    expect(append.mock.calls[0][0].request.runId).toBe('a');
    expect(child.messages.at(-1)?.type).toBe('stored');
    expect(await session.interrupt('other')).toBe(false);
    expect(await session.interrupt(turnId)).toBe(true);
    expect((await events.next()).value).toMatchObject({
      type: 'textDelta',
      delta: 'first',
      sequence: 1,
    });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
      disposition: 'reusable',
      sequence: 2,
    });
    abort.abort();
    const second = await session.prompt({ text: 'another' });
    expect(second.turnId).not.toBe(turnId);
    child.send({ type: 'settled', ...second, status: 'completed' });
    await tick();
    await runtime.dispose();
    expect(child.listener).toBeUndefined();
    expect(jest.getTimerCount()).toBe(0);
  });
  it.each([
    ['admitted', 'completed'],
    ['rejected', 'failed'],
  ] as const)(
    'drops crossing frames with steer %s and settlement %s',
    async (type, status) => {
      const child = new Child();
      child.autoCredit = child.autoSteer = child.autoCancel = false;
      const { runtime, gate, inference, append } = fixture(child);
      const session = await runtime.open(request());
      const events = session.events(new AbortController().signal);
      const { turnId } = await session.prompt({ text: 'one' });
      child.send({ type: 'inference', turnId, requestId: 'live', body: {} });
      const steer = expect(
        session.steer({ text: 'more' }, turnId),
      ).rejects.toThrow();
      await tick();
      const pending = child.messages.find((m) => m.type === 'steer');
      if (pending?.type !== 'steer') throw new Error('missing steer');
      expect(child.messages.at(-1)?.type).toBe('inferenceReply');
      await session.interrupt(turnId);
      await steer;
      child.send({
        type: 'event',
        event: 'text',
        itemId: 'm',
        text: 'discard',
        turnId,
      });
      child.send({ type: 'replyCredit', requestId: 'live', index: 0, turnId });
      child.send({
        type: 'invoke',
        requestId: 'tool',
        name: 'bash',
        args: {},
        turnId,
      });
      child.send({ type: 'inference', requestId: 'another', body: {}, turnId });
      child.send({ type: 'entry', requestId: 'entry', entry: {}, turnId });
      child.send({ type, turnId, requestId: pending.requestId });
      child.send({ type: 'settled', turnId, status });
      expect((await events.next()).value).toMatchObject({
        type: 'usage',
        usage: { incomplete: true, inputTokens: 0, outputTokens: 0 },
      });
      expect((await events.next()).value).toMatchObject({
        type: 'terminal',
        status: 'interrupted',
        disposition: 'reusable',
      });
      expect(inference).toHaveBeenCalledTimes(1);
      expect(gate).not.toHaveBeenCalled();
      expect(append).toHaveBeenCalledTimes(1);
      const next = await session.prompt({ text: 'two' });
      child.send({ type: 'settled', ...next, status: 'completed' });
      expect((await events.next()).value).toMatchObject({
        type: 'terminal',
        status: 'completed',
        turnId: next.turnId,
      });
      await session.close();
    },
  );
  it('accepts only one exact late rejection for a steer crossing settlement', async () => {
    const child = new Child();
    child.autoSteer = false;
    const session = await fixture(child).runtime.open(request());
    const { turnId } = await session.prompt({ text: 'one' });
    const pending = expect(
      session.steer({ text: 'more' }, turnId),
    ).rejects.toThrow();
    await tick();
    const steer = child.messages.at(-1);
    if (steer?.type !== 'steer') throw new Error('missing steer');
    child.send({ type: 'settled', turnId, status: 'completed' });
    await pending;
    const late = {
      type: 'rejected',
      turnId,
      requestId: steer.requestId,
    } as const;
    child.send(late);
    await session.prompt({ text: 'two' });
    child.send(late);
    await tick();
    expect(child.messages.at(-1)?.type).toBe('close');
    await session.close();
  });
  it.each([
    'deadline',
    'duplicate',
    'unknownCredit',
    'fifthCall',
    'wrongTurn',
    'close',
  ] as const)(
    'enforces %s during cancellation without dispatching work',
    async (reason) => {
      const child = new Child();
      child.autoCancel = false;
      const { runtime, gate, inference, append } = fixture(child);
      const session = await runtime.open(request());
      const { turnId } = await session.prompt({ text: 'one' });
      await session.interrupt(turnId);
      const entry = {
        type: 'entry',
        turnId,
        requestId: 'a',
        entry: {},
      } as const;
      child.send(entry);
      if (reason === 'duplicate') child.send(entry);
      if (reason === 'wrongTurn') child.send({ ...entry, turnId: 'other' });
      if (reason === 'unknownCredit')
        child.send({ type: 'replyCredit', turnId, requestId: 'a', index: 0 });
      if (reason === 'fifthCall')
        for (let i = 0; i < 5; i++)
          child.send({
            type: 'invoke',
            name: 'bash',
            args: {},
            turnId,
            requestId: String(i),
          });
      if (reason === 'close') {
        const closed = session.close();
        child.send({ type: 'settled', turnId, status: 'failed' });
        await closed;
      }
      if (reason === 'deadline') {
        for (let i = 0; i < 4; i++) {
          child.send({
            type: 'event',
            turnId,
            event: 'reasoning',
            itemId: 'x',
            text: 'discard',
          });
          await tick();
          expect(child.messages.at(-1)?.type).toBe('cancel');
          jest.advanceTimersByTime(500);
        }
      }
      await tick();
      expect(child.messages.at(-1)?.type).toBe('close');
      expect(gate).not.toHaveBeenCalled();
      expect(inference).not.toHaveBeenCalled();
      expect(append).toHaveBeenCalledTimes(reason === 'close' ? 0 : 1);
      await session.close();
    },
  );
  it.each(['timeout', 'abort', 'exit'] as const)(
    'rejects once before ready on %s',
    async (reason) => {
      const child = new Child();
      child.autoReady = false;
      const { runtime } = fixture(child),
        abort = new AbortController();
      const result = expect(
        runtime.open(request(), abort.signal),
      ).rejects.toThrow();
      await tick();
      if (reason === 'timeout') jest.advanceTimersByTime(30_000);
      if (reason === 'abort') abort.abort();
      if (reason === 'exit') child.exit();
      await result;
      expect(child.listener).toBeUndefined();
      await runtime.dispose();
    },
  );
  it.each(['crash', 'heartbeat', 'turn deadline'] as const)(
    'revokes host work on %s, then opens a fresh generation',
    async (reason) => {
      const child = new Child(),
        next = new Child(),
        { runtime, gate } = fixture(child, next);
      let release!: (s: { outcome: 'completed'; output: string }) => void;
      gate.mockImplementation(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const session = await runtime.open({
        ...request(),
        promptTimeoutMs: reason === 'turn deadline' ? 100 : 200_000,
      });
      const events = session.events(new AbortController().signal);
      const receipt = await session.prompt({ text: 'start' });
      child.send({
        type: 'invoke',
        ...receipt,
        name: 'edit',
        args: {},
        requestId: 't',
      });
      await tick();
      child.autoClose = false;
      if (reason === 'crash') {
        child.exit();
        await tick();
      }
      if (reason === 'heartbeat') {
        child.pong = false;
        await jest.advanceTimersByTimeAsync(20_000);
      }
      if (reason === 'turn deadline') await jest.advanceTimersByTimeAsync(100);

      expect(gate.mock.calls[0][0].signal.aborted).toBe(true);
      release({ outcome: 'completed', output: 'late' });
      await tick();
      expect((await events.next()).value).toMatchObject({
        type: 'toolStarted',
      });
      expect((await events.next()).value).toMatchObject({
        type: 'toolCompleted',
        status: 'cancelled',
      });
      await expectFailedTurn(events, {
        disposition: 'broken',
      });
      expect((await events.next()).done).toBe(true);
      if (reason !== 'crash') {
        await jest.advanceTimersByTimeAsync(2000);
        expect(child.kill).toHaveBeenCalledTimes(1);
      }
      expect(child.messages.some((msg) => msg.type === 'toolResult')).toBe(
        false,
      );
      const reopened = await runtime.open(request());
      expect(reopened.processGeneration).not.toBe(session.processGeneration);
      await runtime.dispose();
      expect(jest.getTimerCount()).toBe(0);
    },
  );
  it.each(['none', 'inference', 'entry', 'both'])(
    'validates compaction evidence %s',
    async (evidence) => {
      const child = new Child();
      const { runtime, ports } = fixture(child);
      ports.inference = async () => ({
        input: 5,
        output: 3,
        cacheRead: 0,
        cacheWrite: 0,
      });
      const session = await runtime.open(request());
      const hooks = { admitted: jest.fn(), usage: jest.fn() };
      const result = session.compact(hooks);
      await tick();
      const turnId = hooks.admitted.mock.calls[0][0];
      if (evidence === 'both' || evidence === 'inference') {
        child.send({
          type: 'inference',
          turnId,
          requestId: 'inference',
          body: {},
        });
        await tick();
      }
      if (evidence === 'both' || evidence === 'entry')
        child.send({
          type: 'entry',
          turnId,
          requestId: 'row',
          entry: { type: 'compaction' },
        });
      child.send({ type: 'settled', status: 'completed', turnId });
      if (evidence === 'both') {
        await result;
        expect(hooks.usage).toHaveBeenCalledTimes(1);
        expect(hooks.usage).toHaveBeenCalledWith(
          turnId,
          expect.objectContaining({ inputTokens: 5, outputTokens: 3 }),
        );
      } else await expect(result).rejects.toThrow();
      await session.close();
    },
  );
  it('settles stopped compaction as interrupted before another prompt', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const session = await runtime.open(request());
    const stopped = expect(
      session.compact({
        admitted: (id) => {
          void session.interrupt(id);
        },
        usage: jest.fn(),
      }),
    ).rejects.toThrow();
    await stopped;
    expect(ports.journal.endTurn).toHaveBeenCalledWith(
      expect.anything(),
      'interrupted',
    );
    await session.prompt({ text: 'next' });
    await session.close();
  });
  it('permits inference during explicit compaction and rejects summary tools', async () => {
    const child = new Child(),
      { runtime, gate, inference, ports } = fixture(child);
    const session = await runtime.open(request());
    const result = expect(session.compact()).rejects.toThrow();
    await tick();
    const compact = required(child.messages.find((m) => m.type === 'compact'));
    const { turnId } = compact;
    child.send({
      type: 'inference',
      turnId,
      requestId: 'i',
      body: { messages: [] },
    });
    await tick();
    expect(inference.mock.calls[0][0].kind).toBe('compact');
    expect(ports.journal.pending).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      'compaction',
    );
    expect(ports.journal.settle).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      null,
    );
    expect(
      child.messages.filter((m) => m.type === 'inferenceReply'),
    ).toMatchObject([
      { data: 'response', index: 0, end: false },
      { data: '', index: 1, end: true },
    ]);
    child.send({
      type: 'invoke',
      turnId,
      requestId: 't',
      name: 'read',
      args: {},
    });
    await result;
    expect(gate).not.toHaveBeenCalled();
    await runtime.dispose();
  });
  it.each([
    'idle',
    'wrong turn',
    'reused request',
    'late request',
    'unknown field',
    'worker billing',
    'wrong nonce',
    'sequence',
    'oversize',
  ] as const)('revokes the port on %s', async (attack) => {
    const child = new Child(),
      { runtime, gate } = fixture(child);
    const session = await runtime.open(request());
    const { turnId } =
      attack === 'idle'
        ? { turnId: 'idle' }
        : await session.prompt({ text: 'start' });
    const msg = {
      type: 'invoke' as const,
      turnId,
      requestId: 'x',
      name: 'read',
      args: {},
    };
    if (attack === 'reused request') {
      child.send(msg);
      await tick();
    }
    if (attack === 'late request') {
      child.send({ type: 'settled', turnId, status: 'completed' });
      await tick();
    }
    if (
      [
        'unknown field',
        'worker billing',
        'wrong nonce',
        'sequence',
        'oversize',
      ].includes(attack)
    ) {
      const last = child.outbound.at(-1) as { sequence: number };
      child.listener?.({
        version: 1,
        ...child.address,
        sequence: last.sequence + (attack === 'sequence' ? 2 : 1),
        kind: 'chunk',
        transferId: randomUUID(),
        index: 0,
        end: true,
        data:
          attack === 'oversize'
            ? new Uint8Array(PI_CHUNK_BYTES + 1)
            : new Uint8Array(
                Buffer.from(
                  JSON.stringify({
                    ...(attack === 'worker billing'
                      ? {
                          type: 'settled',
                          turnId,
                          status: 'completed',
                          billingBasis: 'api-key',
                        }
                      : msg),
                    ...(attack === 'unknown field' ? { approved: true } : {}),
                  }),
                ),
              ),
        ...(attack === 'wrong nonce' ? { nonce: randomUUID() } : {}),
      });
    } else
      child.send({
        ...msg,
        turnId: attack === 'wrong turn' ? 'other' : turnId,
      });
    await tick();
    expect(child.listener).toBeUndefined();
    expect(gate).toHaveBeenCalledTimes(attack === 'reused request' ? 1 : 0);
    await runtime.dispose();
  });
  it('binds simultaneous chats and rejects a frame transplanted between their ports', async () => {
    const a = new Child(),
      b = new Child(),
      { runtime, gate } = fixture(a, b);
    const [sa, sb] = await Promise.all([
      runtime.open(request('a')),
      runtime.open(request('b')),
    ]);
    const [ta, tb] = await Promise.all([
      sa.prompt({ text: 'one' }),
      sb.prompt({ text: 'two' }),
    ]);
    a.send({
      type: 'invoke',
      ...ta,
      name: 'read',
      args: { path: 'same.txt' },
      requestId: 'same',
    });
    b.send({
      type: 'invoke',
      ...tb,
      name: 'read',
      args: { path: 'same.txt' },
      requestId: 'same',
    });
    await tick();
    expect(
      gate.mock.calls.map(([op]) => [
        op.request.runId,
        op.request.model,
        op.request.policy.cwd,
        op.request.policy.permission,
      ]),
    ).toEqual([
      ['a', 'model-a', '/workspace/a', 'ask'],
      ['b', 'model-b', '/workspace/b', 'plan'],
    ]);
    b.listener?.(a.outbound.at(-1));
    await tick();
    expect(b.listener).toBeUndefined();
    expect(sa.isTurnRunning()).toBe(true);
    expect(await sa.interrupt(ta.turnId)).toBe(true);
    await tick();
    await runtime.dispose();
  });
  it('denies a stale source before spawning and propagates spawn failure', async () => {
    const { runtime, ports } = fixture();
    ports.spawn = jest.fn(() => {
      throw Error('missing bundle');
    });
    await expect(
      runtime.open({ ...request(), model: 'other' }),
    ).rejects.toThrow();
    expect(ports.spawn).not.toHaveBeenCalled();
    await expect(runtime.open(request())).rejects.toThrow('missing bundle');
    expect(ports.journal.close).toHaveBeenCalledTimes(1);
    await runtime.dispose();
  });
  it('finishes a summary and admits another prompt', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request());
    const summary = session.compact();
    await tick();
    const compact = required(child.messages.find((m) => m.type === 'compact'));
    child.send({
      type: 'inference',
      turnId: compact.turnId,
      requestId: 'summary',
      body: {},
    });
    await tick();
    child.send({
      type: 'entry',
      turnId: compact.turnId,
      requestId: 'row',
      entry: { type: 'compaction' },
    });
    child.send({
      type: 'settled',
      turnId: compact.turnId,
      status: 'completed',
    });
    await summary;
    expect(session.isTurnRunning()).toBe(false);
    await session.prompt({ text: 'again' });
    await runtime.dispose();
  });
  it.each(['stop', 'close', 'disable', 'restart'])(
    'cancels a waiting question on %s',
    async (action) => {
      const child = new Child();
      const { runtime, ports } = fixture(child);
      let cancelled = false;
      ports.gate = async (op) => {
        await op.waitForUser?.(
          () =>
            new Promise<void>((resolve) => {
              op.signal.addEventListener(
                'abort',
                () => {
                  cancelled = true;
                  resolve();
                },
                { once: true },
              );
            }),
        );
        return { outcome: 'cancelled', output: '' };
      };
      const session = await runtime.open({
        ...request(),
        promptTimeoutMs: 100,
      });
      const { turnId } = await session.prompt({ text: 'fixture' });
      child.send({
        type: 'invoke',
        turnId,
        requestId: 'q',
        name: 'AskUserQuestion',
        args: {},
      });
      await tick();
      await jest.advanceTimersByTimeAsync(300_001);
      expect(cancelled).toBe(false);
      expect(session.isTurnRunning()).toBe(true);
      if (action === 'stop') await session.interrupt(turnId);
      if (action === 'close') await session.close();
      if (action === 'disable') await runtime.dispose();
      if (action === 'restart') child.exit();
      await tick();
      expect(cancelled).toBe(true);
      expect(child.messages.some((msg) => msg.type === 'toolResult')).toBe(
        false,
      );
      await runtime.dispose();
    },
  );
  it('cancels the pending approval once when interrupt races exit', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    const req = request();
    const approve = jest.fn(
      (_req: unknown, signal: AbortSignal) =>
        new Promise<'cancel'>((resolve) =>
          signal.addEventListener('abort', () => resolve('cancel'), {
            once: true,
          }),
        ),
    );
    ports.gate = async (op) => {
      await op.request.approvals.request(
        { requestId: op.requestId, title: 'fixture' },
        op.signal,
      );
      return { outcome: 'denied', output: '' };
    };
    const session = await runtime.open({
      ...req,
      promptTimeoutMs: 100,
      approvals: { request: approve },
    });
    const events = session.events(new AbortController().signal),
      { turnId } = await session.prompt({ text: 'fixture' });
    child.send({
      type: 'invoke',
      turnId,
      requestId: 'a',
      name: 'write',
      args: {},
    });
    await tick();
    await jest.advanceTimersByTimeAsync(120);
    expect(session.isTurnRunning()).toBe(true);
    const interruption = session.interrupt(turnId);
    child.exit();
    await interruption;
    await tick();
    expect(approve.mock.calls[0][1].aborted).toBe(true);
    expect((await events.next()).value).toMatchObject({ type: 'toolStarted' });
    expect((await events.next()).value).toMatchObject({
      type: 'toolCompleted',
      status: 'cancelled',
    });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'interrupted',
    });
    expect((await events.next()).done).toBe(true);
    expect(child.messages.some((msg) => msg.type === 'toolResult')).toBe(false);
    await runtime.dispose();
  });
  it('waits for host cleanup after a confirmed process exit', async () => {
    const child = Object.assign(new Child(), { hasExited: false });
    child.autoClose = false;
    child.kill.mockImplementation(() => undefined);
    const { runtime } = fixture(child);
    const session = await runtime.open(request());
    const closing = session.close();
    child.hasExited = true;
    jest.advanceTimersByTime(4000);
    await tick();
    child.exit();
    await expect(closing).resolves.toBeUndefined();
    await runtime.dispose();
  });
  it('reopens after unconfirmed kill and ignores late exit of the retired child', async () => {
    const child = new Child(),
      next = new Child(),
      { runtime } = fixture(child, next, new Child());
    child.autoClose = false;
    child.kill.mockImplementation(() => undefined);
    const session = await runtime.open(request()),
      late = required(child.listener);
    const closed = expect(session.close()).rejects.toThrow();
    const reopening = runtime.open(request());
    await jest.advanceTimersByTimeAsync(3800);
    await closed;
    const fresh = await reopening;
    await expect(session.prompt({ text: 'stale' })).rejects.toThrow();
    child.exit();
    await tick();
    await expect(runtime.open(request())).rejects.toThrow();
    late({ type: 'fault' });
    expect(await fresh.prompt({ text: 'next' })).toHaveProperty('turnId');
    await runtime.dispose();
  });
  it.each([
    [256, true],
    [257, false],
  ])('opens a model with an ID of %d characters: %s', (length, valid) => {
    const address = { generation: 1, nonce: randomUUID() };
    const channel = new PiChannel('host', address, () => undefined);
    const open = () =>
      channel.send({
        type: 'open',
        nativeId: 'native',
        cwd: __dirname,
        instructions: '',
        history: [],
        toolProfile: 'disabled',
        promptProfile: 'full',
        catalog: [],
        model: {
          id: 'm'.repeat(length),
          api: 'openai-completions',
          contextWindow: 4096,
          maxTokens: 512,
        },
      });
    if (valid) expect(open).not.toThrow();
    else expect(open).toThrow();
  });
  it('limits transfers to four outstanding 64 KiB chunks and rejects a repeated acknowledgement', () => {
    const address = { generation: 1, nonce: randomUUID() };
    const frames: unknown[] = [];
    const channel = new PiChannel('host', address, (m) => frames.push(m));
    channel.send({
      type: 'prompt',
      turnId: 'turn',
      text: 'x'.repeat(6 * PI_CHUNK_BYTES),
    });
    expect(frames).toHaveLength(4);
    const first = frames[0] as { transferId: string; data: Uint8Array };
    expect(first.data.byteLength).toBe(PI_CHUNK_BYTES);
    const ack = {
      version: 1,
      ...address,
      kind: 'ack',
      sequence: 1,
      transferId: first.transferId,
      index: 0,
    };
    channel.receive(ack);
    expect(frames).toHaveLength(5);
    expect(() => channel.receive({ ...ack, sequence: 2 })).toThrow();
  });
  it.each(['read', 'write', 'edit', 'bash'])(
    'refuses forged authority for %s before contacting Gate',
    async (name) => {
      const child = new Child(),
        { runtime, gate } = fixture(child);
      const session = await runtime.open(request()),
        { turnId } = await session.prompt({ text: 'fixture' });
      const last = child.outbound.at(-1) as { sequence: number };
      child.listener?.({
        version: 1,
        ...child.address,
        kind: 'chunk',
        transferId: randomUUID(),
        sequence: last.sequence + 1,
        index: 0,
        end: true,
        data: new Uint8Array(
          Buffer.from(
            JSON.stringify({
              type: 'invoke',
              name,
              turnId,
              requestId: 'f',
              args: {},
              approval: 'accept',
              permission: 'yolo',
            }),
          ),
        ),
      });
      await tick();
      expect(child.listener).toBeUndefined();
      expect(gate).not.toHaveBeenCalled();
      await runtime.dispose();
    },
  );
  it('keeps separate journals, streams and approvals with identical request IDs across chats', async () => {
    const a = new Child(),
      b = new Child(),
      { runtime, ports } = fixture(a, b);
    const entries = new Map<string, unknown>();
    ports.journal.append = async (op, entry) => {
      entries.set(op.request.runId, entry);
    };
    ports.gate = async (op) => {
      const decision = await op.request.approvals.request(
        { requestId: op.requestId, title: 'read' },
        op.signal,
      );
      if (decision !== 'accept') throw new Error('Refused');
      return { outcome: 'completed', output: 'fixture contents' };
    };
    const approveA = jest.fn(async () => 'accept' as const),
      approveB = jest.fn(async () => 'decline' as const);
    const [sa, sb] = await Promise.all([
      runtime.open({ ...request('a'), approvals: { request: approveA } }),
      runtime.open({ ...request('b'), approvals: { request: approveB } }),
    ]);
    const ea = sa.events(new AbortController().signal),
      eb = sb.events(new AbortController().signal);
    const ta = await sa.prompt({ text: 'one' }),
      tb = await sb.prompt({ text: 'two' });
    for (const [child, turn, text] of [
      [a, ta, 'one'],
      [b, tb, 'two'],
    ] as const) {
      child.send({
        type: 'entry',
        ...turn,
        requestId: 'entry',
        entry: { text },
      });
      child.send({ type: 'event', ...turn, event: 'text', itemId: 'm', text });
      child.send({
        type: 'invoke',
        ...turn,
        requestId: 'call',
        name: 'read',
        args: { path: 'same.txt' },
      });
    }
    await tick();
    expect(entries.get('a')).toEqual({ text: 'one' });
    expect(entries.get('b')).toEqual({ text: 'two' });
    expect((await ea.next()).value).toMatchObject({
      delta: 'one',
      contextId: 'a',
      turnId: ta.turnId,
    });
    expect((await eb.next()).value).toMatchObject({
      delta: 'two',
      contextId: 'b',
      turnId: tb.turnId,
    });
    expect(a.messages.find((m) => m.type === 'toolResult')).toMatchObject({
      result: 'fixture contents',
    });
    expect(b.messages.find((m) => m.type === 'refused')).toMatchObject({
      requestId: 'call',
    });
    await sa.interrupt(ta.turnId);
    await tick();
    expect(sb.isTurnRunning()).toBe(true);
    await runtime.dispose();
  });
  it('enforces host message schemas, transfer order and retired transfer IDs on the worker side', () => {
    const address = { generation: 1, nonce: randomUUID() };
    const frame = {
      version: 1,
      ...address,
      sequence: 1,
      kind: 'chunk',
      transferId: randomUUID(),
      index: 0,
      end: true,
    };
    const bytes = (body: unknown) =>
      new Uint8Array(Buffer.from(JSON.stringify(body)));
    const receive = () => new PiChannel('worker', address, () => undefined);
    expect(() =>
      receive().receive({
        ...frame,
        data: bytes({ type: 'close', extra: true }),
      }),
    ).toThrow();
    expect(() =>
      receive().receive({ ...frame, index: 1, data: bytes({ type: 'close' }) }),
    ).toThrow();
    const channel = receive();
    expect(
      channel.receive({ ...frame, data: bytes({ type: 'close' }) }),
    ).toEqual({ type: 'close' });
    expect(() =>
      channel.receive({
        ...frame,
        sequence: 2,
        data: bytes({ type: 'close' }),
      }),
    ).toThrow();
  });
  it('requires an explicit boolean deferred flag on open and replacement catalogs', () => {
    const address = { generation: 1, nonce: randomUUID() };
    const entry = {
      name: 'lookup',
      description: 'Look up a record',
      parameters: { type: 'object' },
    };
    const decode = (catalog: unknown[], replacement = false) => {
      const open = {
        type: 'open',
        nativeId: 'chat',
        cwd: '/workspace',
        instructions: '',
        toolProfile: 'apps',
        model: {
          id: 'fixture',
          api: 'openai-completions',
          contextWindow: 4096,
          maxTokens: 512,
        },
        promptProfile: 'full',
        catalog,
        history: [],
      };
      return new PiChannel('worker', address, () => undefined).receive({
        version: 1,
        ...address,
        sequence: 1,
        kind: 'chunk',
        transferId: randomUUID(),
        index: 0,
        end: true,
        data: new Uint8Array(
          Buffer.from(
            JSON.stringify(replacement ? { type: 'catalog', catalog } : open),
          ),
        ),
      });
    };
    const valid = [
      { ...entry, deferred: true },
      { ...entry, name: 'search', deferred: false },
    ];
    expect(decode(valid)).toMatchObject({ type: 'open', catalog: valid });
    expect(decode(valid, true)).toMatchObject({
      type: 'catalog',
      catalog: valid,
    });
    for (const key of ['$id', '$anchor', '$dynamicRef', '$recursiveRef'])
      expect(
        validPiCatalogEntry(
          'lookup',
          { type: 'object', [key]: '#' },
          new Set<string>(),
        ),
      ).toBe(false);
    expect(() => decode([valid[0], entry])).toThrow();
    expect(() => decode([{ ...entry, deferred: 'false' }])).toThrow();
    expect(() => decode([valid[0], entry], true)).toThrow();
    expect(() => decode([{ ...entry, deferred: 'false' }], true)).toThrow();
  });
  it('refuses an assembled record exceeding 16 MiB', () => {
    const address = { generation: 2, nonce: randomUUID() };
    const channel = new PiChannel('host', address, () => undefined);
    const frame = {
      version: 1,
      ...address,
      kind: 'chunk',
      transferId: randomUUID(),
      end: false,
      data: new Uint8Array(PI_CHUNK_BYTES),
    };
    for (let i = 0; i < 256; i++)
      channel.receive({ ...frame, index: i, sequence: i + 1 });
    expect(() =>
      channel.receive({
        ...frame,
        index: 256,
        sequence: 257,
        end: true,
        data: new Uint8Array(1),
      }),
    ).toThrow();
  });
  it('allows a four-minute first token, nine-minute bash and thirty-minute chat turn', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    ports.inference = async (_op, _body, onChunk) => {
      await new Promise((r) => setTimeout(r, 240000));
      await onChunk('first token');
      return { input: 2, output: 1, cacheRead: 0, cacheWrite: 0 };
    };
    ports.gate = async () => {
      await new Promise((r) => setTimeout(r, 540000));
      return { outcome: 'completed', output: 'done', exitCode: 0 };
    };
    const session = await runtime.open(request()),
      turn = await session.prompt({ text: 'slow' });
    child.send({ type: 'inference', ...turn, requestId: 'model', body: {} });
    await tick();
    await jest.advanceTimersByTimeAsync(240000);
    expect(
      child.messages.filter((m) => m.type === 'inferenceReply'),
    ).toMatchObject([{ data: 'first token' }, { end: true }]);
    child.send({
      type: 'invoke',
      ...turn,
      name: 'bash',
      requestId: 'shell',
      args: { command: 'fixture' },
    });
    await tick();
    await jest.advanceTimersByTimeAsync(540000);
    expect(child.messages).toContainEqual({
      type: 'toolResult',
      ...turn,
      requestId: 'shell',
      result: 'done',
    });
    for (let i = 0; i < 6; i++) {
      await jest.advanceTimersByTimeAsync(170000);
      child.send({
        type: 'event',
        ...turn,
        itemId: 'm',
        event: 'text',
        text: 'progress',
      });
      await tick();
    }
    expect(session.isTurnRunning()).toBe(true);
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await tick();
    await session.prompt({ text: 'next' });
    await runtime.dispose();
  });
  it.each(['inference', 'bash', 'edit'] as const)(
    'expires the %s call while keeping its healthy worker',
    async (kind) => {
      const child = new Child(),
        { runtime, ports } = fixture(child);
      let signal: AbortSignal | undefined;
      const stall = async (op: PiOperation): Promise<never> => {
        signal = op.signal;
        return new Promise((_r, reject) =>
          op.signal.addEventListener('abort', () => reject(Error()), {
            once: true,
          }),
        );
      };
      ports.inference = stall;
      ports.gate = stall;
      const session = await runtime.open(request()),
        turn = await session.prompt({ text: 'wait' });
      if (kind === 'inference')
        child.send({ type: kind, ...turn, requestId: 'call', body: {} });
      else
        child.send({
          type: 'invoke',
          ...turn,
          requestId: 'call',
          name: kind,
          args: {},
        });
      await tick();
      const limit = kind === 'edit' ? 90000 : 660000;
      await jest.advanceTimersByTimeAsync(limit - 1);
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      expect(child.messages).toContainEqual({
        type: 'refused',
        ...turn,
        requestId: 'call',
        ...(kind === 'inference' ? {} : { reason: 'The tool timed out' }),
      });
      child.send({ type: 'settled', ...turn, status: 'failed' });
      await tick();
      await session.prompt({ text: 'retry' });
      expect(child.kill).not.toHaveBeenCalled();
      await runtime.dispose();
    },
  );
  it.each([
    ['no-consent', 'auth-required', 'Model access needs consent'],
    ['source-changed', 'request-failed', 'The selected model source changed'],
    [
      'key-too-short',
      'auth-required',
      'Anthropic keys must be at least 16 characters',
    ],
    ['key-missing', 'auth-required', 'The selected source has no key'],
    ['key-rejected', 'auth-required', 'The model server refused the key'],
    [
      'rate-limited',
      'request-failed',
      'The model server rate limit was reached',
    ],
    [
      'over-capacity',
      'request-failed',
      'The request needs about 6024 tokens with space for the answer, and the model window is 4096',
    ],
    [
      'server-unreachable',
      'request-failed',
      'The model server could not be reached',
    ],
    ['server-error', 'request-failed', 'The model server returned an error'],
    ['invalid-request', 'request-failed', 'The model request is invalid'],
    ['timeout', 'prompt-timeout', 'The model request timed out'],
    ['aborted', 'cancelled', 'The model request was cancelled'],
    [
      'response-invalid',
      'request-failed',
      'The model server returned an invalid response',
    ],
    [
      'response-too-large',
      'request-failed',
      'The model response exceeded the size limit',
    ],
    [
      'key-echo',
      'request-failed',
      'The model response was withheld to protect the key',
    ],
    ['unknown', 'request-failed', 'The model request failed'],
  ])(
    'projects only the safe host reason for %s',
    async (reason, code, message) => {
      const child = new Child(),
        { runtime, ports } = fixture(child);
      ports.inference = async () => {
        throw Object.assign(new Error('synthetic private server detail'), {
          name: 'PiInferenceError',
          code: reason,
          estimatedTokens: 5000,
          window: 4096,
          shortfall: 1928,
        });
      };
      const session = await runtime.open(request()),
        events = session.events(new AbortController().signal),
        turn = await session.prompt({ text: 'why' });
      child.send({ type: 'inference', ...turn, body: {}, requestId: 'i' });
      await tick();
      expect(child.messages.at(-1)).toEqual({
        type: 'refused',
        ...turn,
        requestId: 'i',
      });
      child.send({ type: 'settled', ...turn, status: 'failed' });
      await tick();
      expect((await events.next()).value).toMatchObject({ type: 'usage' });
      await expectFailedTurn(events, {
        disposition: 'reusable',
        error: { code, message },
      });
      await runtime.dispose();
    },
  );
  it('keeps observed counts when a later inference fails', async () => {
    const child = new Child(),
      { runtime, ports } = fixture(child);
    const known = { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 };
    ports.inference = jest
      .fn()
      .mockResolvedValueOnce(known)
      .mockResolvedValueOnce(known)
      .mockRejectedValueOnce(new Error('Inference failed'));
    const session = await runtime.open(request()),
      events = session.events(new AbortController().signal),
      turn = await session.prompt({ text: 'work' });
    for (const requestId of ['one', 'two', 'three']) {
      child.send({ type: 'inference', ...turn, requestId, body: {} });
      await tick();
    }
    child.send({ type: 'settled', ...turn, status: 'failed' });
    await tick();
    for (let i = 0; i < 2; i++)
      expect((await events.next()).value).toMatchObject({
        type: 'usageProgress',
      });
    const final = (await events.next()).value;
    expect(final).toMatchObject({ type: 'usage' });
    expect(final).toMatchObject({
      usage: { incomplete: true, inputTokens: 2, outputTokens: 4 },
    });
    await runtime.dispose();
  });
  it.each([
    ['unsloth-local', 'local'],
    ['anthropic', 'api-key'],
  ] as const)(
    'reports host billing and per-call and aggregate counts for %s',
    async (sourceId, billingBasis) => {
      const child = new Child(),
        { runtime, ports } = fixture(child);
      const counts = [
        { input: 10, output: 2, cacheRead: 4, cacheWrite: 5, cacheWrite1h: 3 },
        { input: 20, output: 3, cacheRead: 6, cacheWrite: 8, cacheWrite1h: 1 },
      ];
      ports.inference = async () => counts.shift();
      const pending = jest.spyOn(ports.journal, 'pending');
      const base = request();
      const selected = { ...base, source: { ...base.source, sourceId } };
      ports.selection = () => selected;
      const session = await runtime.open(selected),
        events = session.events(new AbortController().signal),
        turn = await session.prompt({ text: 'work' });
      for (const id of ['one', 'two']) {
        child.send({ type: 'inference', ...turn, requestId: id, body: {} });
        await tick();
      }
      child.send({ type: 'settled', ...turn, status: 'completed' });
      await tick();
      expect(pending.mock.calls.map((c) => c[2])).toEqual([
        'prompt',
        'continuation',
      ]);
      expect(ports.journal.settle).toHaveBeenCalledTimes(2);
      expect((await events.next()).value).toMatchObject({
        type: 'usageProgress',
        usage: {
          billingBasis,
          model: 'model-a',
          inputTokens: 10,
          outputTokens: 2,
          cacheReadTokens: 4,
          cacheWriteTokens: 5,
          cacheCreation1hTokens: 3,
        },
      });
      expect((await events.next()).value).toMatchObject({
        type: 'usageProgress',
        usage: { billingBasis, inputTokens: 20, outputTokens: 3 },
      });
      expect((await events.next()).value).toMatchObject({
        type: 'usage',
        usage: {
          billingBasis,
          inputTokens: 30,
          outputTokens: 5,
          cacheReadTokens: 10,
          cacheWriteTokens: 13,
          cacheCreation1hTokens: 4,
        },
      });
      expect((await events.next()).value).toMatchObject({ type: 'terminal' });
      await runtime.dispose();
    },
  );
  it.each(['denied', 'cancelled', 'failed', 'completed'] as const)(
    'shows the input and sanitized %s tool outcome',
    async (outcome) => {
      const child = new Child(),
        { runtime, ports } = fixture(child);
      ports.gate = async () => ({
        outcome,
        output: '界'.repeat(70000),
        exitCode: outcome === 'failed' ? 2 : undefined,
        errorText: outcome === 'failed' ? 'command failed' : undefined,
      });
      const session = await runtime.open(request()),
        events = session.events(new AbortController().signal),
        turn = await session.prompt({ text: 'tool' });
      child.send({
        type: 'invoke',
        ...turn,
        requestId: 'call',
        name: 'bash',
        args: { command: 'fixture' },
      });
      await tick();
      if (outcome !== 'completed') {
        const refused = child.messages.at(-1);
        expect(refused).toMatchObject({
          type: 'refused',
          reason:
            outcome === 'denied'
              ? 'The user denied this action'
              : outcome === 'cancelled'
                ? 'Approval cancelled'
                : expect.stringMatching(/^command failed\n界+$/),
        });
        if (refused?.type === 'refused')
          expect(
            Buffer.byteLength(required(refused.reason)),
          ).toBeLessThanOrEqual(8192);
      } else
        child.send({
          type: 'toolDone',
          ...turn,
          requestId: 'call',
          output: '界'.repeat(70000),
          isError: false,
        });
      expect((await events.next()).value).toMatchObject({
        type: 'toolStarted',
        input: { command: 'fixture' },
      });
      expect((await events.next()).value).toMatchObject({
        type: 'toolCompleted',
        output: '界'.repeat(65536),
        status: outcome === 'denied' ? 'cancelled' : outcome,
        exitCode: outcome === 'failed' ? 2 : undefined,
        errorText:
          outcome === 'denied'
            ? 'Permission denied'
            : outcome === 'cancelled'
              ? 'Approval cancelled'
              : outcome === 'failed'
                ? 'command failed'
                : undefined,
      });
      await runtime.dispose();
    },
  );
  it('withholds internal tool exception details', async () => {
    const child = new Child(),
      { runtime, gate } = fixture(child);
    gate.mockRejectedValue(new Error('internal fixture detail'));
    const session = await runtime.open(request());
    const turn = await session.prompt({ text: 'tool' });
    child.send({
      type: 'invoke',
      ...turn,
      requestId: 'tool',
      name: 'edit',
      args: {},
    });
    await tick();
    expect(child.messages.at(-1)).toEqual({
      type: 'refused',
      ...turn,
      requestId: 'tool',
      reason: 'Tool execution failed',
    });
    await runtime.dispose();
  });
  it('projects the fixed capacity message from a failed worker settlement', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request()),
      events = session.events(new AbortController().signal);
    const turn = await session.prompt({ text: 'large' });
    child.send({
      type: 'settled',
      ...turn,
      status: 'failed',
      error: 'over-capacity',
    });
    await expectFailedTurn(events, {
      error: {
        code: 'request-failed',
        message: expect.stringMatching(/4 MiB.*Start a new chat or compact/),
      },
    });
    await runtime.dispose();
  });
  it('accepts more than 4096 unique requests in one turn', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request()),
      turn = await session.prompt({ text: 'long' });
    for (let i = 0; i < 4100; i++) {
      child.send({ type: 'entry', ...turn, requestId: String(i), entry: {} });
      if (i % 4 === 3) await tick();
    }
    expect(child.messages.at(-1)).toMatchObject({
      type: 'stored',
      requestId: '4099',
    });
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await runtime.dispose();
  });
  it('warns once and sequences delivery after shedding display events', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request()),
      events = session.events(new AbortController().signal),
      turn = await session.prompt({ text: 'burst' });
    for (let i = 0; i < 260; i++) {
      child.send({
        type: 'event',
        ...turn,
        event: i === 0 ? 'reasoning' : 'text',
        itemId: String(i),
        text: 'x',
      });
      if (i % 40 === 39) await tick();
    }
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await tick();
    for (let i = 1; i <= 256; i++)
      expect((await events.next()).value).toMatchObject({
        type: 'textDelta',
        sequence: i,
        itemId: String(i),
      });
    expect((await events.next()).value).toMatchObject({
      type: 'textDelta',
      sequence: 257,
      delta: expect.stringContaining('answer text'),
    });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      sequence: 258,
    });
    await runtime.dispose();
  });
  it('preserves 5000 queued deltas, reasoning boundaries and the byte ceiling', async () => {
    const child = new Child(),
      { runtime } = fixture(child);
    const session = await runtime.open(request()),
      events = session.events(new AbortController().signal),
      turn = await session.prompt({ text: 'burst' });
    const token = '0123456789abcdef';
    for (let i = 0; i < 5000; i++) {
      child.send({
        type: 'event',
        ...turn,
        itemId: 'm',
        event: i < 4800 ? 'text' : 'reasoning',
        text: token,
      });
      if (i % 40 === 39) await tick();
    }
    child.send({ type: 'settled', ...turn, status: 'completed' });
    await tick();
    expect((await events.next()).value).toMatchObject({
      type: 'textDelta',
      delta: token.repeat(4096),
    });
    expect((await events.next()).value).toMatchObject({
      type: 'textDelta',
      sequence: 2,
      delta: token.repeat(704),
    });
    expect((await events.next()).value).toMatchObject({
      type: 'reasoning',
      text: token.repeat(200),
    });
    expect((await events.next()).value).toMatchObject({
      type: 'terminal',
      status: 'completed',
    });
    await runtime.dispose();
  });
});

describe('Pi Agent', () => {
  async function start(
    mode: 'plan' | 'ask' | 'auto-edit' | 'yolo' = 'ask',
    type = 'review',
  ) {
    const parent = new Child(),
      child = new Child(),
      second = new Child();
    const { ports, runtime } = fixture(parent, child, second);
    const describeParent = ports.describe;
    ports.describe = async (...args) => ({
      ...(await describeParent(...args)),
      catalog: [
        'Agent',
        'AskUserQuestion',
        'ptah_agent_spawn',
        'ptah_session_send',
        'lookup',
      ].map((name) => ({ ...piAgentTool, name })),
    });
    ports.discoverAgents = async () => ({
      success: true,
      agents: [{ name: 'review', prompt: 'Review fixture.' }],
    });
    const approvals = jest.fn(async () => 'accept' as const);
    const session = await runtime.open({
      ...request(),
      approvals: { request: approvals },
    });
    const events = session.events(new AbortController().signal);
    const { turnId } = await session.prompt({ text: 'parent' });
    const change = new AbortController();
    const gate = new PiGate(
      () => ({
        sessionId: 'a',
        threadId: session.nativeSessionId,
        generation: 1,
        turnId,
        revision: 1,
        mode,
        capability: mode === 'plan' ? 'read-only' : 'privileged',
      }),
      new AbortController().signal,
      undefined,
      () => 'valid',
    );
    const invoked: string[] = [];
    ports.gate = async (op, name, args, agent) => {
      invoked.push(name);
      try {
        const output = await gate.call(
          op.requestId,
          name,
          args,
          op.signal,
          () =>
            agent ?? {
              kind: 'ordinary',
              async prepare() {
                return {
                  card: {},
                  async execute() {
                    return 'ok';
                  },
                };
              },
            },
          op.request.approvals,
          change.signal,
        );
        return { outcome: 'completed', output };
      } catch (error) {
        return {
          outcome: 'failed',
          output: '',
          errorText: error instanceof Error ? error.message : 'failed',
        };
      }
    };
    function launch(requestId: string) {
      parent.send({
        type: 'invoke',
        requestId,
        turnId,
        name: 'Agent',
        args: {
          description: 'fixture',
          prompt: 'work',
          ...(type && { subagent_type: type }),
        },
      });
    }
    launch('task');
    await tick();
    return {
      parent,
      child,
      second,
      ports,
      runtime,
      session,
      events,
      turnId,
      change,
      invoked,
      approvals,
      launch,
    };
  }
  it.each(['ask', 'auto-edit', 'yolo'] as const)(
    'uses parent authority and returns final text in %s',
    async (mode) => {
      const {
        parent,
        child,
        ports,
        runtime,
        turnId,
        events,
        invoked,
        approvals,
      } = await start(mode);
      try {
        const open = required(child.messages.find((m) => m.type === 'open'));
        expect(open.history).toEqual([]);
        expect(open.catalog.map((t) => t.name)).toEqual(['lookup']);
        expect(open.instructions).toContain('Review fixture.');
        const id = required(
          child.messages.find((m) => m.type === 'prompt'),
        ).turnId;
        for (const name of [
          'Agent',
          'ptah_agent_spawn',
          'ptah_session_send',
          'AskUserQuestion',
          'lookup',
        ]) {
          child.send({
            type: 'invoke',
            name,
            requestId: name,
            args: {},
            turnId: id,
          });
          await tick();
        }
        expect(invoked).toEqual(['Agent', 'lookup']);
        expect(child.messages.filter((m) => m.type === 'refused')).toHaveLength(
          4,
        );
        expect(approvals).toHaveBeenCalledTimes(mode === 'yolo' ? 0 : 2);
        if (mode !== 'yolo')
          expect(approvals).toHaveBeenLastCalledWith(
            expect.objectContaining({ title: 'Sub-agent requests lookup' }),
            expect.anything(),
          );
        ports.inference = async (op) => {
          expect(op.turnId).toBe(turnId);
          return { input: 3, output: 4, cacheRead: 0, cacheWrite: 0 };
        };
        child.send({
          type: 'inference',
          requestId: 'infer',
          turnId: id,
          body: {},
        });
        await tick();
        for (const text of ['intermediate', 'final']) {
          child.send({
            type: 'entry',
            requestId: text,
            turnId: id,
            entry: {
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text }] },
            },
          });
          await tick();
        }
        child.send({ type: 'settled', turnId: id, status: 'completed' });
        await tick();
        expect(parent.messages).toContainEqual(
          expect.objectContaining({
            type: 'toolResult',
            requestId: 'task',
            result: 'final',
          }),
        );
        expect(ports.journal.append).not.toHaveBeenCalled();
        expect(ports.journal.create).toHaveBeenCalledTimes(1);
        expect(ports.journal.settle).toHaveBeenCalledTimes(1);
        parent.send({ type: 'settled', turnId, status: 'completed' });
        await tick();
        const seen: ProviderSessionEvent[] = [];
        for await (const event of events) {
          seen.push(event);
          if (event.type === 'terminal') break;
        }
        // The parent's context size must not show the sub-agent's usage.
        expect(seen.some((event) => event.type === 'usageProgress')).toBe(
          false,
        );
        expect(seen).toContainEqual(
          expect.objectContaining({
            type: 'usage',
            usage: expect.objectContaining({ inputTokens: 3, outputTokens: 4 }),
          }),
        );
      } finally {
        await runtime.dispose();
      }
    },
  );
  it.each(['stop', 'mode', 'close', 'quit', 'failure'])(
    'ends its worker on %s',
    async (reason) => {
      const { parent, child, change, runtime, session, turnId } = await start(
        'yolo',
        '',
      );
      expect(child.messages.some((m) => m.type === 'prompt')).toBe(true);
      if (reason === 'mode') change.abort();
      if (reason === 'stop') await session.interrupt(turnId);
      if (reason === 'close') await session.close();
      if (reason === 'quit') await runtime.dispose();
      if (reason === 'failure') child.exit();
      await tick();
      expect(child.listener).toBeUndefined();
      if (reason === 'mode' || reason === 'failure') {
        expect(parent.messages).toContainEqual(
          expect.objectContaining({
            type: 'refused',
            reason: expect.stringMatching(/Sub-agent/),
          }),
        );
        expect(session.isTurnRunning()).toBe(true);
      }
      await runtime.dispose();
    },
  );
  it.each(['plan', 'unknown'])(
    'refuses %s before launching',
    async (reason) => {
      const { parent, child, runtime } = await start(
        reason === 'plan' ? 'plan' : 'ask',
        reason,
      );
      expect(parent.messages).toContainEqual(
        expect.objectContaining({
          type: 'refused',
          reason: expect.stringMatching(
            reason === 'plan' ? /plan mode/ : /Valid names: review/,
          ),
        }),
      );
      expect(child.messages).toEqual([]);
      await runtime.dispose();
    },
  );
  it('queues sibling inferences until the first receipt settles', async () => {
    const { ports, runtime, child, second, launch } = await start('yolo');
    launch('other');
    await tick();
    let unblock = () => undefined as void;
    const pending = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    ports.inference = async () => {
      await pending;
      return undefined;
    };
    for (const worker of [child, second]) {
      const { turnId } = required(
        worker.messages.find((m) => m.type === 'prompt'),
      );
      worker.send({ type: 'inference', turnId, requestId: 'i', body: {} });
    }
    await tick();
    expect(ports.journal.pending).toHaveBeenCalledTimes(1);
    unblock();
    await tick();
    expect(ports.journal.settle).toHaveBeenCalledTimes(2);
    await runtime.dispose();
  });
  it('checks tool images before sending them to a vision worker', async () => {
    const child = new Child();
    const { ports, runtime } = fixture(child);
    const base = request();
    const selected = {
      ...base,
      source: { ...base.source, sourceId: 'anthropic' as const },
      model: 'claude-sonnet-4-6',
    };
    ports.selection = () => selected;
    const image = {
      mimeType: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    };
    ports.gate = async (op) => ({
      outcome: 'completed',
      output: 'fixture',
      images: op.requestId === 'ok' ? [image] : Array(5).fill(image),
    });
    const session = await runtime.open(selected);
    const { turnId } = await session.prompt({ text: 'fixture' });
    for (const requestId of ['ok', 'oversize'])
      child.send({
        type: 'invoke',
        turnId,
        requestId,
        name: 'lookup',
        args: {},
      });
    await tick();
    expect(child.messages).toContainEqual(
      expect.objectContaining({
        type: 'toolResult',
        requestId: 'ok',
        images: [image],
      }),
    );
    expect(child.messages).toContainEqual(
      expect.objectContaining({ type: 'refused', requestId: 'oversize' }),
    );
    await runtime.dispose();
  });
  it('omits images with a note for a text model', async () => {
    const child = new Child();
    const { ports, runtime } = fixture(child);
    ports.gate = async () => ({
      outcome: 'completed',
      output: 'fixture',
      images: [{ mimeType: 'image/png', data: 'AAAA' }],
    });
    const session = await runtime.open(request());
    const { turnId } = await session.prompt({ text: 'fixture' });
    child.send({
      type: 'invoke',
      requestId: 'i',
      turnId,
      name: 'lookup',
      args: {},
    });
    await tick();
    const reply = child.messages.find((m) => m.type === 'toolResult');
    expect(reply?.images).toBeUndefined();
    expect(reply?.result).toMatch(/Images omitted/);
    await runtime.dispose();
  });
});

describe('Pi runtime hooks', () => {
  beforeEach(() =>
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] }),
  );
  afterEach(() => jest.useRealTimers());

  function makeHooks() {
    return {
      promptSubmitted: jest.fn(),
      toolCompleted: jest.fn(),
      turnEnded: jest.fn(),
      compactionStarted: jest.fn(),
    };
  }

  it('emits a host gate notice before the terminal event', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    ports.hooks = {
      ...makeHooks(),
      gateNotice: jest.fn(() => 'Run /codex:review'),
    };
    const session = await runtime.open(request());
    if (!(session instanceof PiLiveSession)) throw Error();
    let terminalSeen = false;
    const emit = session['event'].bind(session);
    session['event'] = (event) => {
      if (event.type === 'terminal') terminalSeen = true;
      emit(event);
    };
    const ended = jest.fn(() => terminalSeen);
    ports.hooks.turnEnded = ended;
    const events = session.events(new AbortController().signal);
    const { turnId } = await session.prompt({ text: 'change files' });
    child.send({
      type: 'inference',
      turnId,
      requestId: 'gate-inference',
      body: {},
    });
    await tick();
    child.send({ type: 'settled', turnId, status: 'completed' });
    await tick();
    const seen = [];
    for await (const event of events) {
      seen.push(event);
      if (event.type === 'terminal') break;
    }
    expect(seen.at(-3)).toMatchObject({
      type: 'textDelta',
      delta: 'Run /codex:review',
    });
    expect(seen.at(-2)).toMatchObject({ type: 'usage' });
    expect(seen.at(-1)).toMatchObject({ type: 'terminal' });
    const projector = createFlatStreamProjector();
    const projected = seen.flatMap((event) => projector.project(event));
    expect(
      projected.filter((event) => event.eventType === 'message_start'),
    ).toHaveLength(1);
    const completions = projected.filter(
      (event) => event.eventType === 'message_complete',
    );
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({
      tokenUsage: expect.objectContaining({ input: 0, output: 0 }),
    });
    expect(ended).toHaveBeenCalledTimes(1);
    expect(ended.mock.results[0].value).toBe(true);
    await runtime.dispose();
  });
  it('does not open a gate notice for a failed turn without output', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const gateNotice = jest.fn(() => 'Run /codex:review');
    ports.hooks = { ...makeHooks(), gateNotice };
    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const { turnId } = await session.prompt({ text: 'fail' });
    child.send({ type: 'settled', turnId, status: 'failed' });
    await tick();
    const seen = [];
    for await (const event of events) {
      seen.push(event);
      if (event.type === 'terminal') break;
    }
    expect(gateNotice).not.toHaveBeenCalled();
    expect(seen.some((event) => event.type === 'textDelta')).toBe(false);
    expect(seen.at(-1)).toMatchObject({ type: 'terminal', status: 'failed' });
    await runtime.dispose();
  });
  it('notifies hooks for a succeeded tool, a failed tool, and a denied tool', async () => {
    const child = new Child();
    const { runtime, ports, gate } = fixture(child);
    const hooks = makeHooks();
    ports.hooks = hooks;

    gate
      .mockResolvedValueOnce({ outcome: 'completed', output: 'approved' })
      .mockResolvedValueOnce({
        outcome: 'failed',
        output: 'stderr',
        exitCode: 2,
        errorText: 'Command exited with code 2',
      })
      .mockResolvedValueOnce({
        outcome: 'denied',
        output: '',
        errorText: 'Blocked by policy',
      });

    const session = await runtime.open(request());
    const events = session.events(new AbortController().signal);
    const { turnId } = await session.prompt({ text: 'run tools' });

    // 1. Native read tool succeeds once worker reports toolDone.
    child.send({
      type: 'invoke',
      turnId,
      requestId: 'req-ok',
      name: 'read',
      args: { path: 'src/index.ts' },
    });
    await tick();
    child.send({
      type: 'toolDone',
      turnId,
      requestId: 'req-ok',
      output: 'file contents',
      isError: false,
    });
    await tick();

    // 2. Host/gated tool fails.
    child.send({
      type: 'invoke',
      turnId,
      requestId: 'req-fail',
      name: 'bash',
      args: { command: 'false' },
    });
    await tick();

    // 3. Tool denied uses typed outcome, while stream still reports cancelled.
    child.send({
      type: 'invoke',
      turnId,
      requestId: 'req-denied',
      name: 'edit',
      args: { path: 'src/index.ts' },
    });
    await tick();

    child.send({ type: 'settled', turnId, status: 'completed' });
    await tick();

    const stream: ProviderSessionEvent[] = [];
    for await (const event of events) {
      stream.push(event);
      if (event.type === 'terminal') break;
    }

    expect(hooks.toolCompleted).toHaveBeenCalledTimes(3);
    expect(hooks.toolCompleted).toHaveBeenNthCalledWith(1, 'a', {
      toolName: 'read',
      toolUseId: 'req-ok',
      toolInput: { path: 'src/index.ts' },
      outcome: 'completed',
      output: 'file contents',
      exitCode: undefined,
      errorText: undefined,
    });
    expect(hooks.toolCompleted).toHaveBeenNthCalledWith(2, 'a', {
      toolName: 'bash',
      toolUseId: 'req-fail',
      toolInput: { command: 'false' },
      outcome: 'failed',
      output: 'stderr',
      exitCode: 2,
      errorText: 'Command exited with code 2',
    });
    expect(hooks.toolCompleted).toHaveBeenNthCalledWith(3, 'a', {
      toolName: 'edit',
      toolUseId: 'req-denied',
      toolInput: { path: 'src/index.ts' },
      outcome: 'denied',
      output: '',
      exitCode: undefined,
      errorText: 'Permission denied',
    });
    expect(stream).toContainEqual(
      expect.objectContaining({
        type: 'toolCompleted',
        toolId: 'req-denied',
        status: 'cancelled',
        errorText: 'Permission denied',
      }),
    );

    await runtime.dispose();
  });

  it('notifies hooks for a completed turn and a stopped turn', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const hooks = makeHooks();
    ports.hooks = hooks;

    const session = await runtime.open(request());

    const first = await session.prompt({ text: 'hello' });
    child.send({
      type: 'event',
      turnId: first.turnId,
      event: 'text',
      itemId: 'item-1',
      text: 'intermediate',
    });
    child.send({
      type: 'event',
      turnId: first.turnId,
      event: 'text',
      itemId: 'item-2',
      text: 'final ',
    });
    child.send({
      type: 'event',
      turnId: first.turnId,
      event: 'text',
      itemId: 'item-2',
      text: 'answer',
    });
    child.send({ type: 'settled', turnId: first.turnId, status: 'completed' });
    await tick();

    const second = await session.prompt({ text: 'stop me' });
    child.send({
      type: 'event',
      turnId: second.turnId,
      event: 'text',
      itemId: 'item-3',
      text: 'partial',
    });
    await tick();
    await session.interrupt(second.turnId);
    await tick();

    expect(hooks.promptSubmitted.mock.calls).toEqual([
      ['a', 'hello'],
      ['a', 'stop me'],
    ]);
    expect(hooks.turnEnded.mock.calls).toEqual([
      [
        'a',
        {
          status: 'completed',
          turnId: expect.any(String),
          lastAssistantMessage: 'final answer',
          effortLevel: null,
          hasBackgroundWork: false,
        },
      ],
      [
        'a',
        {
          status: 'interrupted',
          turnId: second.turnId,
          lastAssistantMessage: 'partial',
          effortLevel: null,
          hasBackgroundWork: false,
        },
      ],
    ]);

    await runtime.dispose();
  });

  it('notifies hooks on manual compaction with prior token count', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const hooks = makeHooks();
    ports.hooks = hooks;
    ports.inference = async () => ({
      input: 1200,
      output: 150,
      cacheRead: 300,
      cacheWrite: 50,
    });

    const session = await runtime.open(request());
    const { turnId } = await session.prompt({ text: 'build context' });
    child.send({ type: 'inference', turnId, requestId: 'inf-1', body: {} });
    await tick();
    child.send({ type: 'settled', turnId, status: 'completed' });
    await tick();

    const compactDone = session.compact();
    await tick();
    const compact = required(child.messages.find((m) => m.type === 'compact'));
    child.send({
      type: 'inference',
      turnId: compact.turnId,
      requestId: 'inf-c',
      body: {},
    });
    await tick();
    child.send({
      type: 'entry',
      turnId: compact.turnId,
      requestId: 'entry-c',
      entry: { type: 'compaction' },
    });
    child.send({
      type: 'settled',
      turnId: compact.turnId,
      status: 'completed',
    });
    await compactDone;

    expect(hooks.compactionStarted).toHaveBeenCalledTimes(1);
    expect(hooks.compactionStarted).toHaveBeenCalledWith('a', {
      trigger: 'manual',
      preTokens: 1550,
    });
    // Compaction turn does not fire turnEnded.
    expect(hooks.turnEnded).toHaveBeenCalledTimes(1);

    await runtime.dispose();
  });

  it('notifies hooks of a typed command and of each automatic compaction', async () => {
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const hooks = makeHooks();
    ports.hooks = hooks;
    ports.expandCommand = async () => 'expanded';
    const session = await runtime.open(request());
    const { turnId } = await session.prompt({
      text: '/review the diff',
      userTypedSlash: true,
    });
    expect(hooks.promptSubmitted).toHaveBeenCalledWith(
      'a',
      '/review the diff',
      {
        skillSlug: 'review',
        expansionType: 'slash_command',
        commandArgs: 'the diff',
      },
    );
    const compactions = [true, true, false, true];
    for (const [index, compaction] of compactions.entries()) {
      child.send({
        type: 'inference',
        turnId,
        requestId: 'inf-' + index,
        body: {},
        ...(compaction && { compaction }),
      });
      await tick();
    }
    expect(hooks.compactionStarted).toHaveBeenCalledTimes(2);
    expect(hooks.compactionStarted).toHaveBeenLastCalledWith(
      'a',
      expect.objectContaining({ trigger: 'auto' }),
    );
    await runtime.dispose();
  });

  it('emits no hook events from a sub-agent', async () => {
    const parent = new Child();
    const sub = new Child();
    const { runtime, ports } = fixture(parent, sub);
    const hooks = makeHooks();
    ports.hooks = hooks;
    const baseDescribe = ports.describe;
    ports.describe = async (...args) => ({
      ...(await baseDescribe(...args)),
      catalog: ['Agent', 'lookup'].map((name) => ({ ...piAgentTool, name })),
    });
    ports.discoverAgents = async () => ({
      success: true,
      agents: [{ name: 'review', prompt: 'Review fixture.' }],
    });
    ports.gate = async (op, name, args, agent) => {
      if (agent) {
        const prepared = await agent.prepare(args, () => undefined);
        const output = await prepared.execute(() => undefined, op.signal);
        return { outcome: 'completed', output };
      }
      return { outcome: 'completed', output: 'sub-tool-ok' };
    };

    const session = await runtime.open(request());
    const { turnId } = await session.prompt({ text: 'delegate work' });
    parent.send({
      type: 'invoke',
      turnId,
      requestId: 'parent-agent',
      name: 'Agent',
      args: {
        description: 'check',
        prompt: 'sub prompt',
        subagent_type: 'review',
      },
    });
    await tick();

    const subTurnId = required(
      sub.messages.find((m) => m.type === 'prompt'),
    ).turnId;
    sub.send({
      type: 'invoke',
      turnId: subTurnId,
      requestId: 'sub-tool',
      name: 'lookup',
      args: { query: 'x' },
    });
    await tick();
    sub.send({
      type: 'entry',
      turnId: subTurnId,
      requestId: 'sub-msg',
      entry: {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'sub answer' }],
        },
      },
    });
    await tick();
    sub.send({ type: 'settled', turnId: subTurnId, status: 'completed' });
    await tick();

    parent.send({ type: 'settled', turnId, status: 'completed' });
    await tick();

    expect(hooks.promptSubmitted.mock.calls).toEqual([['a', 'delegate work']]);
    expect(hooks.toolCompleted.mock.calls).toEqual([
      [
        'a',
        {
          toolName: 'Agent',
          toolUseId: 'parent-agent',
          toolInput: {
            description: 'check',
            prompt: 'sub prompt',
            subagent_type: 'review',
          },
          outcome: 'completed',
          output: 'sub answer',
          exitCode: undefined,
          errorText: undefined,
        },
      ],
    ]);
    expect(hooks.turnEnded).toHaveBeenCalledTimes(1);
    expect(hooks.compactionStarted).not.toHaveBeenCalled();

    await runtime.dispose();
  });

  it('scrubs desktop secret tool inputs before projection, truncation, and hook fan-out including rejected calls', async () => {
    const sentinel = 'SENTINEL-hunter2-xyz';
    const child = new Child();
    const { runtime, ports } = fixture(child);
    const hooks = makeHooks();
    ports.hooks = hooks;
    ports.gate = async () => ({
      outcome: 'denied',
      output: `echoed ${sentinel}`,
      errorText: `rejected ${sentinel}`,
    });

    const session = await runtime.open(request());
    const ac = new AbortController();
    const events: ProviderSessionEvent[] = [];
    const reader = (async () => {
      for await (const ev of session.events(ac.signal)) {
        events.push(ev);
      }
    })();
    const { turnId } = await session.prompt({ text: 'type secret' });

    child.send({
      type: 'invoke',
      turnId,
      requestId: 'pi-type-1',
      name: 'mcp__ptah__ptah_desktop_type_text',
      args: { text: sentinel + 'x'.repeat(20_000) },
    });
    await tick();
    child.send({ type: 'settled', turnId, status: 'completed' });
    await tick();
    ac.abort();
    await reader.catch(() => undefined);

    const dump = JSON.stringify([events, hooks.toolCompleted.mock.calls]);
    expect(dump).not.toContain(sentinel);
    expect(dump).toContain('[redacted]');
    const started = events.find((e) => e.type === 'toolStarted');
    expect(started).toMatchObject({
      toolName: 'mcp__ptah__ptah_desktop_type_text',
      input: { text: '[redacted]' },
    });
    expect(hooks.toolCompleted.mock.calls[0]?.[1]).toMatchObject({
      toolInput: { text: '[redacted]' },
      outcome: 'denied',
      errorText: 'Permission denied',
    });

    await runtime.dispose();
  });
});
