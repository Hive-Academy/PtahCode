import 'reflect-metadata';

import type {
  LaneChangesEvent,
  LaneEndedEvent,
  LaneTerminalPort,
} from '@ptah-extension/agent-sdk';
import {
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import type {
  AgentProcessInfo,
  IAgentAdapter,
  LaneCompletionSignal,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { acknowledgeTerminalRead } from './completion-read-ack';
import { LaneCompletionNotifier } from './lane-completion-notifier.service';
import { laneChangesEvent, laneEndedEvent } from './lane-terminal-event';
import { FakeStateStorage } from './parent-delivery/__fixtures__/fake-state-storage';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import { ParentEnvelopeStoreService } from './parent-delivery/parent-envelope-store.service';

const PARENT = '11111111-2222-4333-8444-555555555555';
const SUCCESSOR = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const STARTED_AT = '2026-12-24T10:00:00.000Z';
const COMPLETED_AT = '2026-12-24T10:02:30.000Z';
const NEXT_COMPLETED_AT = '2026-12-24T10:05:00.000Z';

let agentSequence = 0;

/** A new agent id per call: acknowledged reads are remembered process-wide. */
function createInfo(
  overrides: Partial<AgentProcessInfo> = {},
): AgentProcessInfo {
  agentSequence += 1;
  return {
    agentId: `terminal-agent-${agentSequence}`,
    cli: 'codex',
    task: 'Change the parser.',
    workingDirectory: '/ws',
    status: 'completed',
    startedAt: STARTED_AT,
    completedAt: COMPLETED_AT,
    exitCode: 0,
    parentSessionId: PARENT,
    ...overrides,
  } as AgentProcessInfo;
}

function runKeyOf(info: AgentProcessInfo): string {
  return `${info.agentId}:${info.completedAt}`;
}

type RecordLaneCompletion = (
  record: unknown,
  transient?: { onChanges?: (filesChanged: number | null) => void },
) => void;

function createHarness(
  options: {
    port?: Partial<LaneTerminalPort> | null;
    terminalPort?: () => LaneTerminalPort | null;
    handoffs?: SessionHandoffAckStore;
    durable?: boolean;
    exists?: () => Promise<boolean>;
    stat?: IFileSystemProvider['stat'];
  } = {},
) {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const ended: LaneEndedEvent[] = [];
  const changes: LaneChangesEvent[] = [];
  const port: LaneTerminalPort = {
    isGated: () => true,
    noteLaneEnded: (event) => void ended.push(event),
    noteLaneChanges: (event) => void changes.push(event),
    ...options.port,
  };
  const terminalPort = jest.fn(
    options.terminalPort ?? (() => (options.port === null ? null : port)),
  );
  const send = jest.fn(async () => undefined);
  const adapter = {
    isSessionActive: () => true,
    sendMessageToSession: send,
  } as unknown as IAgentAdapter;
  const fileSystem = {
    exists: options.exists ?? (async () => true),
    stat:
      options.stat ??
      (async () => ({
        type: FileType.File,
        ctime: Date.parse(STARTED_AT),
        mtime: Date.parse(COMPLETED_AT),
        size: 10,
      })),
  } as unknown as IFileSystemProvider;
  const recordLaneCompletion = jest.fn<
    void,
    Parameters<RecordLaneCompletion>
  >();
  const log = logger as unknown as Logger;
  const drainer = options.durable
    ? new ParentDeliveryDrainerService(
        log,
        new ParentEnvelopeStoreService(log, new FakeStateStorage()),
        adapter,
        null,
        null,
      )
    : null;
  if (drainer) drainers.push(drainer);
  const notifier = new LaneCompletionNotifier(
    log,
    fileSystem,
    adapter,
    () => ({ recordLaneCompletion }),
    drainer,
    () => null,
    null,
    options.handoffs ?? null,
    terminalPort,
  );
  const reportChanges = (filesChanged: number | null): void =>
    recordLaneCompletion.mock.calls[0]?.[1]?.onChanges?.(filesChanged);
  return {
    notifier,
    logger,
    ended,
    changes,
    terminalPort,
    send,
    recordLaneCompletion,
    reportChanges,
    drainer,
  };
}

const drainers: ParentDeliveryDrainerService[] = [];

afterEach(() => {
  for (const drainer of drainers.splice(0)) drainer.dispose();
});

describe('laneEndedEvent', () => {
  const signal = { verdict: 'unverified' } as LaneCompletionSignal;

  it('copies the run facts and parses the start to epoch ms', () => {
    const event = laneEndedEvent(
      createInfo({ taskKind: 'implement' }),
      signal,
      { toolCalls: 3 },
      'run',
      PARENT,
    );

    expect(event).toEqual({
      runKey: 'run',
      parentId: PARENT,
      verdict: 'unverified',
      textLane: false,
      startedAt: Date.parse(STARTED_AT),
      failureClass: null,
      toolCalls: 3,
    });
    expect(laneChangesEvent(event, 2)).toEqual({
      runKey: 'run',
      parentId: PARENT,
      verdict: 'unverified',
      textLane: false,
      startedAt: Date.parse(STARTED_AT),
      filesChanged: 2,
    });
  });

  it.each([
    ['review', true],
    ['research', true],
    ['plan', true],
    ['implement', false],
    ['tests', false],
    ['docs', false],
    [undefined, false],
  ] as const)('task kind %s gives textLane %s', (taskKind, textLane) => {
    const event = laneEndedEvent(
      createInfo({ taskKind }),
      signal,
      {},
      'run',
      PARENT,
    );

    expect(event.textLane).toBe(textLane);
    expect(event).not.toHaveProperty('toolCalls');
  });

  it.each([
    ['only a review role', { role: 'code-logic-reviewer' }, true],
    ['only a review phase', { phaseKind: 'review' }, true],
    ['only an implementation role', { role: 'backend-developer' }, false],
    [
      'an explicit implement kind over a review role',
      { taskKind: 'implement', role: 'code-logic-reviewer' },
      false,
    ],
  ] as const)(
    'resolves the kind of a lane with %s',
    (_name, facts, textLane) => {
      const event = laneEndedEvent(
        createInfo(facts),
        signal,
        {},
        'run',
        PARENT,
      );

      expect(event.textLane).toBe(textLane);
      expect(laneChangesEvent(event, 0).textLane).toBe(textLane);
    },
  );
});

describe('LaneCompletionNotifier terminal port', () => {
  it('sends one event per ending and none for a repeated signal', async () => {
    const h = createHarness();
    const info = createInfo();

    await h.notifier.signal(info);
    await h.notifier.signal(info);

    expect(h.ended).toEqual([
      expect.objectContaining({ runKey: runKeyOf(info), parentId: PARENT }),
    ]);
  });

  it('sends one event when two terminal paths signal at the same time', async () => {
    const h = createHarness({ durable: true });
    const info = createInfo();

    await Promise.all([h.notifier.signal(info), h.notifier.signal(info)]);

    expect(h.ended).toHaveLength(1);
  });

  it('sends no event on a replay', async () => {
    const h = createHarness({ durable: true });
    const info = createInfo();

    await h.notifier.replay({
      dedupeKey: runKeyOf(info),
      agentId: info.agentId,
      parentSessionId: PARENT,
      completedAt: COMPLETED_AT,
      body: 'Lane finished.',
      verdict: 'unverified',
      originName: 'codex',
      createdAt: Date.now(),
    });

    expect(h.send).toHaveBeenCalledTimes(1);
    expect(h.ended).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it('sends a new event when a queued message gives a second ending', async () => {
    const h = createHarness();
    const first = createInfo();
    const second = { ...first, completedAt: NEXT_COMPLETED_AT };

    await h.notifier.signal(first);
    await h.notifier.signal(second);

    expect(h.ended.map((event) => event.runKey)).toEqual([
      runKeyOf(first),
      runKeyOf(second),
    ]);
  });

  it('sends the event for a lane acknowledged while the signal is built', async () => {
    const info = createInfo({ deliverables: ['report.md'] });
    const h = createHarness({
      exists: async () => {
        await acknowledgeTerminalRead(info, PARENT);
        return true;
      },
    });

    const result = await h.notifier.signal(info);

    expect(result).toMatchObject({
      delivered: false,
      reason: 'already-signalled',
    });
    expect(h.send).not.toHaveBeenCalled();
    expect(h.ended).toEqual([
      expect.objectContaining({
        runKey: runKeyOf(info),
        verdict: 'delivered',
      }),
    ]);
  });

  it.each([
    ['a failed lane', { status: 'failed' }, 'failed'],
    [
      'a lane without its deliverable',
      { deliverables: ['report.md'] },
      'no-deliverable',
    ],
  ] as const)(
    'sends the event for %s that was read before the signal',
    async (_name, facts, verdict) => {
      const info = createInfo(facts as Partial<AgentProcessInfo>);
      const h = createHarness({ exists: async () => false });
      await acknowledgeTerminalRead(info, PARENT);

      const result = await h.notifier.signal(info, {
        reportsDelivered: 0,
        toolCalls: 4,
      });
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(result).toEqual({ delivered: false, reason: 'already-signalled' });
      expect(h.send).not.toHaveBeenCalled();
      expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
      expect(h.ended).toEqual([
        expect.objectContaining({
          runKey: runKeyOf(info),
          parentId: PARENT,
          verdict,
          toolCalls: 4,
        }),
      ]);
    },
  );

  it('sends no second event when the parent reads after the signal', async () => {
    const h = createHarness();
    const info = createInfo();

    await h.notifier.signal(info);
    await acknowledgeTerminalRead(info, PARENT);
    await h.notifier.signal(info);

    expect(h.ended).toHaveLength(1);
  });

  it.each(['before', 'during'] as const)(
    'forwards zero changed files when the parent acknowledges %s signal construction',
    async (when) => {
      const info = createInfo({ taskKind: 'implement' });
      const h = createHarness({ durable: true });
      if (when === 'before') await acknowledgeTerminalRead(info, PARENT);

      const completion = h.notifier.signal(info, {
        reportsDelivered: 0,
        toolCalls: 4,
      });
      if (when === 'during') await acknowledgeTerminalRead(info, PARENT);
      await completion;
      await h.notifier.signal(info);
      await new Promise<void>((resolve) => setImmediate(resolve));
      h.reportChanges(0);

      expect(h.ended).toHaveLength(1);
      expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
      expect(h.changes).toEqual([
        expect.objectContaining({
          runKey: runKeyOf(info),
          filesChanged: 0,
          verdict: 'unverified',
        }),
      ]);
    },
  );

  it('settles a previously acknowledged completion while stat is pending', async () => {
    const info = createInfo({ deliverables: ['report.md'] });
    const exists = jest.fn(async () => true);
    const stat = jest.fn(() => new Promise<never>(() => undefined));
    const h = createHarness({ durable: true, exists, stat });
    if (!h.drainer) throw new Error('Expected a durable notifier');
    const consume = jest.spyOn(h.drainer, 'consumeCompletion');
    await acknowledgeTerminalRead(info, PARENT);

    const completion = h.notifier.signal(info);
    const repeated = h.notifier.signal(info);
    const result = await Promise.race([
      Promise.all([completion, repeated]),
      new Promise<string>((resolve) => setImmediate(() => resolve('pending'))),
    ]);

    expect(stat).toHaveBeenCalledTimes(1);
    expect(consume).toHaveBeenCalledWith(PARENT, runKeyOf(info));
    expect(result).toEqual([
      { delivered: false, reason: 'already-signalled' },
      { delivered: false, reason: 'already-signalled' },
    ]);
  });

  it.each(['before', 'during'] as const)(
    'records no outcome for an ungated parent acknowledging %s signal construction',
    async (when) => {
      const info = createInfo({ deliverables: ['report.md'] });
      const exists = jest.fn(async () => true);
      const isGated = jest.fn(() => false);
      const h = createHarness({ exists, port: { isGated } });
      if (when === 'before') await acknowledgeTerminalRead(info, PARENT);

      const completion = h.notifier.signal(info);
      if (when === 'during') await acknowledgeTerminalRead(info, PARENT);
      await completion;
      await new Promise<void>((resolve) => setImmediate(resolve));

      expect(isGated).toHaveBeenCalledWith(PARENT);
      expect(exists).toHaveBeenCalledTimes(when === 'before' ? 0 : 1);
      expect(h.recordLaneCompletion).not.toHaveBeenCalled();
    },
  );

  it('skips the acknowledged outcome if the gate turns off during a deliverable check', async () => {
    const info = createInfo({ deliverables: ['report.md'] });
    const isGated = jest.fn(() => true);
    const exists = jest.fn(async () => {
      isGated.mockReturnValue(false);
      return true;
    });
    const h = createHarness({ exists, port: { isGated } });
    await acknowledgeTerminalRead(info, PARENT);

    await h.notifier.signal(info);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(exists).toHaveBeenCalledTimes(1);
    expect(h.ended).toEqual([]);
    expect(h.recordLaneCompletion).not.toHaveBeenCalled();
  });

  it('checks no deliverable for a lane read before the signal without a port', async () => {
    const info = createInfo({ deliverables: ['report.md'] });
    const exists = jest.fn(async () => true);
    const h = createHarness({ port: null, exists });
    await acknowledgeTerminalRead(info, PARENT);

    await h.notifier.signal(info);

    expect(exists).not.toHaveBeenCalled();
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it('logs a port getter error for a lane read before the signal', async () => {
    const info = createInfo();
    const h = createHarness({
      terminalPort: () => {
        throw new Error('resolve failed');
      },
    });
    await acknowledgeTerminalRead(info, PARENT);

    await expect(h.notifier.signal(info)).resolves.toMatchObject({
      reason: 'already-signalled',
    });
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });

  it('gives failed, infrastructure and 0 tool calls for a refused connection', async () => {
    const h = createHarness();

    await h.notifier.signal(createInfo({ status: 'failed', exitCode: 1 }), {
      reportsDelivered: 0,
      infrastructureMatched: true,
      toolCalls: 0,
    });

    expect(h.ended).toEqual([
      expect.objectContaining({
        verdict: 'failed',
        failureClass: 'infrastructure',
        toolCalls: 0,
      }),
    ]);
  });

  it('sends nothing while the lane is starting and an event when it then fails', async () => {
    const h = createHarness();
    const starting = createInfo({ status: 'starting', completedAt: undefined });

    await h.notifier.signal(starting);
    expect(h.ended).toEqual([]);

    await h.notifier.signal({
      ...starting,
      status: 'failed',
      completedAt: COMPLETED_AT,
    });
    expect(h.ended).toEqual([
      expect.objectContaining({ verdict: 'failed', failureClass: 'crash' }),
    ]);
  });

  it('names the successor session after a handoff', async () => {
    const handoffs = new SessionHandoffAckStore(new FakeStateStorage());
    await handoffs.record({
      predecessorTabId: PARENT,
      predecessorSdkId: null,
      successorTabId: SUCCESSOR,
      successorSdkId: null,
      workspaceRoot: '/ws',
      handoffPath: '/ws/HANDOFF.md',
      state: 'recorded',
    });
    const h = createHarness({ handoffs });

    await h.notifier.signal(createInfo());
    h.reportChanges(1);

    expect(h.ended.map((event) => event.parentId)).toEqual([SUCCESSOR]);
    expect(h.changes.map((event) => event.parentId)).toEqual([SUCCESSOR]);
  });

  it('sends no event for a lane without a parent', async () => {
    const h = createHarness();

    await h.notifier.signal(createInfo({ parentSessionId: undefined }));
    h.reportChanges(1);

    expect(h.ended).toEqual([]);
    expect(h.changes).toEqual([]);
  });

  it.each([0, 2, null])('forwards the changed-file count %s', async (count) => {
    const h = createHarness();
    const info = createInfo({ taskKind: 'implement' });

    await h.notifier.signal(info);
    expect(h.changes).toEqual([]);
    h.reportChanges(count);

    expect(h.changes).toEqual([
      {
        runKey: runKeyOf(info),
        parentId: PARENT,
        verdict: 'unverified',
        textLane: false,
        startedAt: Date.parse(STARTED_AT),
        filesChanged: count,
      },
    ]);
  });

  it('reads the port at the event, not in the constructor', async () => {
    const h = createHarness();
    expect(h.terminalPort).not.toHaveBeenCalled();

    await h.notifier.signal(createInfo());

    expect(h.terminalPort).toHaveBeenCalledTimes(1);
  });

  it('logs a port error and still completes', async () => {
    const failure = new Error('port failed');
    const fail = (): never => {
      throw failure;
    };
    const h = createHarness({
      port: { noteLaneEnded: fail, noteLaneChanges: fail },
    });

    const result = await h.notifier.signal(createInfo());
    expect(() => h.reportChanges(1)).not.toThrow();

    expect(result.delivered).toBe(true);
    expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
    expect(h.logger.error.mock.calls).toEqual([
      ['[LaneCompletionNotifier] Lane terminal event failed', failure],
      ['[LaneCompletionNotifier] Lane terminal event failed', failure],
    ]);
  });

  it('logs a port getter error and still completes', async () => {
    const h = createHarness({
      terminalPort: () => {
        throw new Error('resolve failed');
      },
    });

    const result = await h.notifier.signal(createInfo());

    expect(result.delivered).toBe(true);
    expect(h.logger.error).toHaveBeenCalledTimes(1);
  });

  it('completes without extra logs when there is no port', async () => {
    const h = createHarness({ port: null });

    const result = await h.notifier.signal(createInfo());

    expect(result.delivered).toBe(true);
    expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
    expect(h.recordLaneCompletion.mock.calls[0][1]).not.toHaveProperty(
      'onChanges',
    );
    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.logger.warn).not.toHaveBeenCalled();
  });
});
