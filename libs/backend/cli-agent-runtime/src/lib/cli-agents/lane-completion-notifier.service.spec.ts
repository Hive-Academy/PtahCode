/**
 * `LaneCompletionNotifier` — the push signal a finished lane sends to the
 * session that spawned it (TASK_2026_515).
 *
 * The property every test here defends: the signal describes whether the lane
 * DID THE WORK, not merely that its process ended. A lane that exits 0 without
 * writing its declared deliverable must be reported as `no-deliverable`, and
 * the envelope must tell the orchestrator not to treat it as complete.
 */
import 'reflect-metadata';

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  mkdirSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, posix, resolve, win32 } from 'path';

import {
  AgentId,
  parseLaneEnvelope,
  type AgentProcessInfo,
  type SessionEndCause,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IFileSystemProvider } from '@ptah-extension/platform-core';
import type { SessionUsageSink } from '@ptah-extension/agent-sdk';
import {
  AgentReportCoalescer,
  type HeldReport,
} from './agent-report-coalescer';
import { FileType } from '@ptah-extension/platform-core';
import {
  LaneCompletionNotifier,
  buildSessionChildCompletionEnvelope,
  sessionChildVerdictOf,
  checkLaneDeliverable,
  isPathInside,
} from './lane-completion-notifier.service';
import type {
  SessionChildCompletionSubject,
  SessionChildSettle,
} from '../session-children/session-spawner.port';
import { recordLaneUsageOutcome } from './lane-completion-outcome';
import { acknowledgeTerminalRead } from './completion-read-ack';
import { ParentEnvelopeStoreService } from './parent-delivery/parent-envelope-store.service';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import { FakeStateStorage } from './parent-delivery/__fixtures__/fake-state-storage';
import { SessionHandoffAckStore } from '../session-children/session-handoff-ack.store';
import { ChildNoticeLedger } from './child-notice-ledger';

const PARENT = '11111111-2222-4333-8444-555555555555';
const AGENT_ID = 'agent-abc';
const STARTED_AT = '2026-09-21T10:00:00.000Z';
const COMPLETED_AT = '2026-09-21T10:02:30.000Z';

/** The absolute path a declared deliverable resolves to on this platform. */
function p(entry: string): string {
  return resolve(entry);
}

function createLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

function createInfo(
  overrides: Partial<AgentProcessInfo> = {},
): AgentProcessInfo {
  return {
    agentId: AGENT_ID,
    cli: 'codex',
    task: 'Write the review report.\nSecond line nobody needs.',
    workingDirectory: '/ws',
    status: 'completed',
    startedAt: STARTED_AT,
    completedAt: COMPLETED_AT,
    exitCode: 0,
    parentSessionId: PARENT,
    displayName: 'Codex CLI',
    ...overrides,
  } as unknown as AgentProcessInfo;
}

interface Harness {
  notifier: LaneCompletionNotifier;
  logger: jest.Mocked<Logger>;
  exists: jest.Mock;
  stat: jest.Mock;
  isSessionActive: jest.Mock;
  sendMessageToSession: jest.Mock<Promise<void>, [string, string, unknown]>;
  recordLaneCompletion: jest.Mock;
  /** The single envelope body delivered, or `undefined` when none was. */
  envelope(): string | undefined;
}

function createHarness(
  options: {
    /** Absolute paths that exist, mapped to their size in bytes. */
    files?: Record<string, number>;
    /** Modification time reported for every existing file. */
    mtime?: number;
    /** Modification time of single files, by absolute path; overrides `mtime`. */
    mtimes?: Record<string, number>;
    /** Existing paths that are directories, with the size the provider reports for them. */
    directories?: Record<string, number>;
    sessionActive?: boolean;
    withAdapter?: boolean;
    sendImpl?: () => Promise<void>;
    statThrows?: boolean;
    storeWrite?: () => Promise<void>;
  } = {},
): Harness {
  // Keys are resolved the same way the notifier resolves a declared path, so
  // the fixture works on a POSIX and a Windows path separator alike.
  const directories = new Map(
    Object.entries(options.directories ?? {}).map(([key, size]) => [
      p(key),
      size,
    ]),
  );
  const files = new Map([
    ...Object.entries(options.files ?? {}).map(
      ([key, size]): [string, number] => [p(key), size],
    ),
    ...directories,
  ]);
  const mtimes = new Map(
    Object.entries(options.mtimes ?? {}).map(([key, at]) => [p(key), at]),
  );
  const logger = createLogger();

  const exists = jest.fn(async (path: string) => files.has(path));
  const stat = jest.fn(async (path: string) => {
    if (options.statThrows) throw new Error('EBUSY');
    return {
      type: directories.has(path) ? FileType.Directory : FileType.File,
      ctime: Date.parse(STARTED_AT),
      mtime: mtimes.get(path) ?? options.mtime ?? Date.parse(COMPLETED_AT),
      size: files.get(path) ?? 0,
    };
  });
  const fileSystem = { exists, stat } as unknown as IFileSystemProvider;

  const isSessionActive = jest.fn(() => options.sessionActive !== false);
  const sendMessageToSession = jest.fn<
    Promise<void>,
    [string, string, unknown]
  >(options.sendImpl ?? (() => Promise.resolve()));
  const adapter =
    options.withAdapter === false
      ? null
      : ({ isSessionActive, sendMessageToSession } as never);

  const recordLaneCompletion = jest.fn(() => {
    if (options.storeWrite)
      void options.storeWrite().catch((error: unknown) => {
        logger.warn('Outcome store write failed', {
          code: error instanceof Error ? error.name : 'UNKNOWN',
        });
      });
  });
  return {
    notifier: new LaneCompletionNotifier(logger, fileSystem, adapter, () => ({
      recordLaneCompletion,
    })),
    logger,
    exists,
    stat,
    isSessionActive,
    sendMessageToSession,
    recordLaneCompletion,
    envelope: () => sendMessageToSession.mock.calls[0]?.[1],
  };
}

describe('isPathInside', () => {
  it('follows the platform rules for case, separators and drives', () => {
    expect(isPathInside('/ws/t/TASK_1', '/ws/t/TASK_1/a.md', posix)).toBe(true);
    expect(isPathInside('/ws/t/TASK_1', '/ws/t/TASK_1', posix)).toBe(true);
    expect(isPathInside('/ws/t/TASK_1', '/ws/t/TASK_10/a.md', posix)).toBe(
      false,
    );
    expect(
      isPathInside('/ws/t/TASK_1', '/ws/t/TASK_1/../TASK_2/a.md', posix),
    ).toBe(false);
    expect(isPathInside('/ws/t/TASK_1', '/ws/t/TASK_1/..foo/a.md', posix)).toBe(
      true,
    );
    // POSIX is case-sensitive.
    expect(isPathInside('/ws/t/TASK_1', '/ws/t/task_1/a.md', posix)).toBe(
      false,
    );
    // Windows: letter case and separators do not matter, another drive is outside.
    expect(
      isPathInside('C:\\ws\\t\\TASK_1', 'c:\\WS\\T\\task_1\\a.md', win32),
    ).toBe(true);
    expect(
      isPathInside('C:\\ws\\t\\TASK_1', 'C:/ws/t/TASK_1/sub/a.md', win32),
    ).toBe(true);
    expect(
      isPathInside('C:\\ws\\t\\TASK_1', 'C:\\ws\\t\\TASK_10\\a.md', win32),
    ).toBe(false);
    expect(
      isPathInside('C:\\ws\\t\\TASK_1', 'D:\\ws\\t\\TASK_1\\a.md', win32),
    ).toBe(false);
    expect(
      isPathInside(
        'C:\\ws\\t\\TASK_1',
        'C:\\ws\\t\\TASK_1\\..\\TASK_2\\a.md',
        win32,
      ),
    ).toBe(false);
  });
});

describe('LaneCompletionNotifier.signal', () => {
  it('delivers a held closing report inside one completion envelope', async () => {
    const h = createHarness();
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const coalescer = new AgentReportCoalescer();
    const markEnqueued = jest.fn();
    const held: HeldReport = {
      message: 'Done',
      envelopeBody: '<agent-report>Done</agent-report>',
      heldAt: Date.now(),
      deliverStandalone: jest.fn().mockResolvedValue(undefined),
      markEnqueued,
    };
    coalescer.hold(AGENT_ID, held);
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
      () => null,
      coalescer,
    );
    const result = await notifier.signal(createInfo());
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.envelope()).toContain(
      'Closing report:\n<agent-report>Done</agent-report>',
    );
    expect(result.signal?.reportsDelivered).toBe(1);
    expect(markEnqueued).toHaveBeenCalledTimes(1);
    expect(
      store.list(PARENT).filter((entry) => entry.kind === 'report'),
    ).toHaveLength(0);
    drainer.dispose();
  });

  it('sends an oversize report standalone and completes without embedding it', async () => {
    const h = createHarness();
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const coalescer = new AgentReportCoalescer();
    const deliverStandalone = jest.fn().mockResolvedValue(undefined);
    coalescer.hold(AGENT_ID, {
      message: 'large',
      envelopeBody: 'x'.repeat(1_048_476),
      heldAt: Date.now(),
      deliverStandalone,
      markEnqueued: jest.fn(),
    });
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
      () => null,
      coalescer,
    );
    const result = await notifier.signal(createInfo());
    expect(deliverStandalone).toHaveBeenCalledTimes(1);
    expect(result.signal?.reportsDelivered).toBe(1);
    expect(h.envelope()).not.toContain('Closing report:');
    drainer.dispose();
  });

  it('keeps an embedded report in the completion after a rejected send', async () => {
    const h = createHarness();
    h.sendMessageToSession.mockRejectedValueOnce(new Error('send refused'));
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const coalescer = new AgentReportCoalescer();
    const standalone = jest.fn().mockResolvedValue(undefined);
    coalescer.hold(AGENT_ID, {
      message: 'Done',
      envelopeBody: '<agent-report>Done</agent-report>',
      heldAt: Date.now(),
      deliverStandalone: standalone,
      markEnqueued: jest.fn(),
    });
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
      () => null,
      coalescer,
    );
    await notifier.signal(createInfo());
    expect(
      store.list(PARENT).filter((entry) => entry.kind === 'report'),
    ).toHaveLength(0);
    expect(
      store.list(PARENT).find((entry) => entry.kind === 'completion'),
    ).toBeDefined();
    expect(standalone).not.toHaveBeenCalled();
    drainer.dispose();
  });

  it('does not swallow a held lane report when completion was already acknowledged', async () => {
    const h = createHarness();
    const coalescer = new AgentReportCoalescer();
    const held: HeldReport = {
      message: 'Closing',
      envelopeBody: '<agent-report>Closing</agent-report>',
      heldAt: Date.now(),
      deliverStandalone: jest.fn().mockResolvedValue(undefined),
      markEnqueued: jest.fn(),
    };
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174999'),
    });
    coalescer.hold(info.agentId, held);
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      {
        isSessionActive: h.isSessionActive,
        sendMessageToSession: h.sendMessageToSession,
      } as never,
      () => null,
      null,
      () => null,
      coalescer,
    );
    await acknowledgeTerminalRead(info, PARENT);
    const result = await notifier.signal(info);
    expect(result).toMatchObject({
      delivered: false,
      reason: 'already-signalled',
    });
    expect(coalescer.pending(info.agentId)).toEqual([held]);
    await coalescer.dispose();
  });

  it('releases a held lane report standalone on no-parent-recorded and chat-runtime-unavailable (and logs failures)', async () => {
    const h = createHarness();
    const coalescer = new AgentReportCoalescer(h.logger);

    const deliverOk = jest.fn().mockResolvedValue(undefined);
    const infoNoParent = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174111'),
      parentSessionId: undefined,
    });
    coalescer.hold(infoNoParent.agentId, {
      message: 'Closing no parent',
      envelopeBody: '<agent-report>Closing no parent</agent-report>',
      heldAt: Date.now(),
      deliverStandalone: deliverOk,
      markEnqueued: jest.fn(),
    });
    const notifierNoAdapter = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      null,
      () => null,
      null,
      () => null,
      coalescer,
    );

    const noParentResult = await notifierNoAdapter.signal(infoNoParent);
    expect(noParentResult).toMatchObject({
      delivered: false,
      reason: 'no-parent-recorded',
    });
    expect(deliverOk).toHaveBeenCalledTimes(1);
    expect(coalescer.pending(infoNoParent.agentId)).toEqual([]);

    const deliverFail = jest.fn().mockRejectedValue(new Error('inbox missing'));
    const infoNoAdapter = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174222'),
    });
    coalescer.hold(infoNoAdapter.agentId, {
      message: 'Closing no adapter',
      envelopeBody: '<agent-report>Closing no adapter</agent-report>',
      heldAt: Date.now(),
      deliverStandalone: deliverFail,
      markEnqueued: jest.fn(),
    });

    const noAdapterResult = await notifierNoAdapter.signal(infoNoAdapter);
    expect(noAdapterResult).toMatchObject({
      delivered: false,
      reason: 'chat-runtime-unavailable',
    });
    expect(deliverFail).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('not accepted; retry in'),
      expect.objectContaining({ message: 'inbox missing' }),
    );

    await coalescer.dispose();
  });

  it('holds a tab-id completion until the real parent session resolves', async () => {
    const h = createHarness();
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    const pending = await notifier.signal(
      createInfo({ parentSessionId: 'tab-1' }),
    );
    expect(pending).toMatchObject({
      delivered: false,
      recorded: true,
      pending: true,
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    await drainer.resolveParentSessionId('tab-1', PARENT);
    expect(store.find(`agent-abc:${COMPLETED_AT}`)?.state).toBe('delivered');
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('treats a progress report followed by usage-limit as failed', async () => {
    const h = createHarness();
    const result = await h.notifier.signal(
      createInfo({ stopReason: 'usage-limit' }),
      { reportsDelivered: 1 },
    );
    expect(result.signal?.verdict).toBe('failed');
  });
  it('keeps a usage-limit stop failed despite a report completion flag', async () => {
    const h = createHarness();
    const result = await h.notifier.signal(
      createInfo({ stopReason: 'usage-limit' }),
      { reportsDelivered: 1, reportClaimsCompletion: true },
    );
    expect(result.signal?.verdict).toBe('failed');
  });
  it('marks a usage-limit stop failed despite a fresh skeleton deliverable', async () => {
    const h = createHarness({ files: { '/ws/report.md': 10 } });
    const result = await h.notifier.signal(
      createInfo({
        deliverables: ['report.md'],
        stopReason: 'usage-limit',
        stopResetAt: Date.parse('2026-09-21T12:00:00.000Z'),
      }),
    );
    expect(result.signal?.verdict).toBe('failed');
    expect(h.envelope()).toContain('stop-reason="usage-limit"');
    expect(h.envelope()).toContain('reset-at="2026-09-21T12:00:00.000Z"');
  });
  it('omits an invalid usage-limit reset time while delivering completion', async () => {
    const h = createHarness();
    await expect(
      h.notifier.signal(
        createInfo({ stopReason: 'usage-limit', stopResetAt: NaN }),
      ),
    ).resolves.toMatchObject({ delivered: true });
    expect(h.envelope()).toContain('stop-reason="usage-limit"');
    expect(h.envelope()).not.toContain('reset-at=');
  });
  it('records orphan lane usage with its workspace and execution host', () => {
    const recordUsage = jest.fn();
    const sink: SessionUsageSink = { recordUsage };
    recordLaneUsageOutcome(
      sink,
      createLogger(),
      createInfo({
        workingDirectory: 'C:/Workspace/Root',
        cliSessionId: 'native-thread',
        providerId: 'codex',
      }),
      COMPLETED_AT,
      { inputTokens: 8, outputTokens: 2 },
    );
    expect(recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'native-thread',
        producer: 'cli-lane',
        providerId: 'codex',
        workspaceKey: 'C:/Workspace/Root',
        host: 'cli',
      }),
    );
  });
  it('records a review deadline stop as a timeout in lane outcomes', async () => {
    const h = createHarness();
    await h.notifier.signal(
      createInfo({
        status: 'timeout',
        taskKind: 'review',
        deliverables: ['out/lane-output.json'],
      }),
    );
    expect(h.recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        taskKind: 'review',
        status: 'timeout',
        verdict: 'failed',
        failureClass: 'timeout',
      }),
      expect.any(Object),
    );
  });

  it('writes provider usage to the lane outcome without estimating cost', async () => {
    const h = createHarness();
    await h.notifier.signal(createInfo(), {
      reportsDelivered: 0,
      usage: { inputTokens: 60_219, outputTokens: 481, cacheReadTokens: 300 },
    });
    expect(h.recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        inputTokens: 60_219,
        outputTokens: 481,
        costUsd: null,
      }),
      expect.objectContaining({ brief: expect.any(String) }),
    );
  });

  it('enqueues once before parent refusal and copies spawn facts', async () => {
    const h = createHarness();
    const info = createInfo({
      parentSessionId: undefined,
      role: 'reviewer',
      taskKind: 'review',
      routingSource: 'ranking',
    });
    await h.notifier.signal(info);
    await h.notifier.signal(info);
    expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
    expect(h.recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: `${AGENT_ID}:${COMPLETED_AT}`,
        role: 'reviewer',
        taskKind: 'review',
        routingSource: 'ranking',
        family: 'codex',
        provider: null,
        model: 'lane-default',
        parentSessionId: null,
      }),
      { brief: info.task },
    );
  });
  it('records infrastructure for a zero-call Ptah CLI completion without a deliverable', async () => {
    const h = createHarness();
    const result = await h.notifier.signal(
      createInfo({ cli: 'ptah-cli', deliverables: ['out/lane-output.json'] }),
      { reportsDelivered: 0, toolCalls: 0, infrastructureMatched: true },
    );

    expect(result.signal?.verdict).toBe('no-deliverable');
    expect(h.recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        verdict: 'no-deliverable',
        status: 'completed',
        exitCode: 0,
        failureClass: 'infrastructure',
        limitWindowKind: null,
        limitResetAt: null,
      }),
      expect.any(Object),
    );
  });

  it('uses the Ptah CLI spawn provider when no quota owner was discovered', async () => {
    const h = createHarness();
    await h.notifier.signal(
      createInfo({
        cli: 'ptah-cli',
        ptahCliId: 'agent-config',
        providerId: 'z-ai',
      }),
    );
    expect(h.recordLaneCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        laneId: 'agent-config',
        family: 'z-ai',
        provider: 'z-ai',
      }),
      { brief: 'Write the review report.\nSecond line nobody needs.' },
    );
  });

  it('signals without waiting for a five-second store write', async () => {
    jest.useFakeTimers();
    const storeWrite = jest.fn(
      () =>
        new Promise<void>((resolveWrite) => {
          setTimeout(resolveWrite, 5_000);
        }),
    );
    const h = createHarness({ storeWrite });
    const delivery = await h.notifier.signal(createInfo());
    expect(delivery.delivered).toBe(true);
    expect(storeWrite).toHaveBeenCalledTimes(1);
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('signals when the store throws', async () => {
    const h = createHarness({
      storeWrite: async () => {
        throw new Error('store unavailable');
      },
    });
    const delivery = await h.notifier.signal(createInfo());
    expect(delivery.delivered).toBe(true);
    expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
  });

  it('applies the exported disk check', async () => {
    const files = {
      exists: jest.fn(async () => true),
      stat: jest.fn(async () => ({
        type: FileType.File,
        size: 2,
        mtime: Date.parse(STARTED_AT) - 1,
      })),
    };
    const check = await checkLaneDeliverable(
      files as unknown as IFileSystemProvider,
      { deliverables: ['report.md'], workingDirectory: '/ws', id: AGENT_ID },
      'report.md',
      Date.parse(STARTED_AT),
      jest.fn(),
    );
    expect(check).toEqual({
      path: p('/ws/report.md'),
      exists: true,
      bytes: 2,
      writtenAfterSpawn: false,
    });
  });
  it('signals when enqueue throws synchronously', async () => {
    const h = createHarness();
    h.recordLaneCompletion.mockImplementation(() => {
      throw new Error('queue unavailable');
    });
    const delivery = await h.notifier.signal(createInfo());
    expect(delivery.delivered).toBe(true);
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[LaneCompletionNotifier] Outcome enqueue failed',
      expect.objectContaining({ runId: `${AGENT_ID}:${COMPLETED_AT}` }),
    );
  });
  describe('normal completion', () => {
    it('forwards a held budget warning into the parent completion envelope', async () => {
      const h = createHarness();
      const result = await h.notifier.signal(createInfo(), {
        reportsDelivered: 0,
        heldBudgetWarning: true,
      });
      expect(result.signal?.heldBudgetWarning).toBe(true);
      expect(h.envelope()).toContain(
        'Budget warning: Ptah budget monitor asked this lane for a handoff',
      );
    });

    it('delivers one turn to the parent session with the peer origin', async () => {
      const h = createHarness({ files: { '/ws/tf/report.md': 42 } });

      const result = await h.notifier.signal(
        createInfo({ taskFolder: 'tf', deliverables: ['report.md'] }),
        { reportsDelivered: 1 },
      );

      expect(result.delivered).toBe(true);
      expect(result.parentSessionId).toBe(PARENT);
      expect(result.signal?.verdict).toBe('delivered');
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.sendMessageToSession.mock.calls[0][0]).toBe(PARENT);
      expect(h.recordLaneCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ parentSessionId: PARENT }),
        expect.any(Object),
      );
      expect(h.sendMessageToSession.mock.calls[0][2]).toEqual({
        origin: {
          kind: 'peer',
          from: `ptah-agent:${AGENT_ID}`,
          name: 'codex · Codex CLI',
        },
      });
    });

    it('carries the status, exit code, duration and deliverable state', async () => {
      const h = createHarness({ files: { '/ws/tf/report.md': 42 } });

      const result = await h.notifier.signal(
        createInfo({ taskFolder: 'tf', deliverables: ['report.md'] }),
        { reportsDelivered: 2 },
      );

      expect(result.signal).toMatchObject({
        agentId: AGENT_ID,
        cli: 'codex',
        agentLabel: 'Codex CLI',
        status: 'completed',
        exitCode: 0,
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
        durationMs: 150_000,
        taskFolder: 'tf',
        taskHeadline: 'Write the review report.',
        verdict: 'delivered',
        reportsDelivered: 2,
      });
      expect(result.signal?.deliverables).toEqual([
        {
          path: expect.stringContaining('report.md'),
          exists: true,
          bytes: 42,
          writtenAfterSpawn: true,
        },
      ]);
      expect(h.envelope()).toContain('verdict="delivered"');
      expect(h.envelope()).toContain('42 bytes');
    });

    it('resolves a relative deliverable against workingDirectory when no taskFolder was given', async () => {
      const h = createHarness({ files: { '/ws/out.md': 7 } });

      const result = await h.notifier.signal(
        createInfo({ deliverables: ['out.md'] }),
      );

      expect(result.signal?.verdict).toBe('delivered');
      expect(h.exists).toHaveBeenCalledWith(expect.stringContaining('out.md'));
    });

    it('finds a relative deliverable the lane wrote under its working directory, though a task folder was given', async () => {
      // The lane's prompt lists `.ptah/tmp/x.md` verbatim; the lane writes it
      // relative to its own working directory, not under the task folder.
      const h = createHarness({ files: { '/ws/.ptah/tmp/x-report.md': 9 } });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      // Found, but only through the working-directory fallback: a lane that shares the directory
      // could have written it, so it is no clean "delivered". The reader must check it.
      expect(result.signal?.verdict).toBe('unverified');
      expect(result.signal?.deliverables).toEqual([
        expect.objectContaining({
          path: p('/ws/.ptah/tmp/x-report.md'),
          exists: true,
          bytes: 9,
          foundOutsideTaskFolder: true,
        }),
      ]);
      expect(h.envelope()).not.toContain('MISSING');
      expect(h.envelope()).toContain(
        'found outside the task folder, check by hand',
      );
      const tag = (h.envelope() ?? '').split('\n', 1)[0];
      expect(tag).toContain('verdict="unverified"');
      expect(tag).toContain('&quot;outside&quot;');
    });

    it('keeps a file found under the task folder a clean delivered', async () => {
      const h = createHarness({
        files: { '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 9 },
      });
      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );
      expect(result.signal?.verdict).toBe('delivered');
      expect(result.signal?.deliverables[0]).not.toHaveProperty(
        'foundOutsideTaskFolder',
      );
      expect(h.envelope()).not.toContain('check by hand');
    });

    it('does not call a file outside when the entry already names the task folder', async () => {
      // The first candidate is the doubled path under the task folder; the real file sits in the
      // working directory at the same place, which is inside the task folder.
      const h = createHarness({
        files: { '/ws/.ptah/specs/TASK_1/review.md': 9 },
      });
      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/specs/TASK_1/review.md'],
        }),
      );
      expect(result.signal?.verdict).toBe('delivered');
      expect(result.signal?.deliverables[0]).not.toHaveProperty(
        'foundOutsideTaskFolder',
      );
      expect(h.envelope()).not.toContain('check by hand');
    });

    it('treats an absolute task folder and the entry spellings like the relative form', async () => {
      const run = async (
        taskFolder: string,
        entry: string,
        files: Record<string, number>,
      ) => {
        const h = createHarness({ files });
        const result = await h.notifier.signal(
          createInfo({ taskFolder, deliverables: [entry] }),
        );
        return result.signal?.deliverables[0];
      };
      // Absolute task folder, entry that names it: the file is inside, so no flag.
      expect(
        await run('/ws/.ptah/specs/TASK_1', '.ptah/specs/TASK_1/review.md', {
          '/ws/.ptah/specs/TASK_1/review.md': 9,
        }),
      ).not.toHaveProperty('foundOutsideTaskFolder');
      // An entry with `..` that the task folder itself resolves to is the preferred place: not a fallback.
      expect(
        await run('.ptah/specs/TASK_1', '../TASK_2/review.md', {
          '/ws/.ptah/specs/TASK_2/review.md': 9,
        }),
      ).not.toHaveProperty('foundOutsideTaskFolder');
      // An entry with `..` found only through the working directory, outside the task folder, is flagged.
      expect(
        await run('.ptah/specs/TASK_1', '../../notes.md', { '/notes.md': 9 }),
      ).toMatchObject({ foundOutsideTaskFolder: true });
      // An entry with `..` that stays inside the task folder is inside.
      expect(
        await run('.ptah/specs/TASK_1', 'sub/../review.md', {
          '/ws/.ptah/specs/TASK_1/review.md': 9,
        }),
      ).not.toHaveProperty('foundOutsideTaskFolder');
    });

    it('takes an absolute deliverable outside the task folder as the declared place', async () => {
      // The fallback note is for a place the host guessed. The caller named this exact file.
      const h = createHarness({ files: { '/ws/.ptah/tmp/review.md': 9 } });
      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: [p('/ws/.ptah/tmp/review.md')],
        }),
      );
      expect(result.signal?.verdict).toBe('delivered');
      expect(result.signal?.deliverables[0]).not.toHaveProperty(
        'foundOutsideTaskFolder',
      );
    });

    it('does not let a sibling folder with the same prefix pass for the task folder', async () => {
      const h = createHarness({
        files: { '/ws/.ptah/specs/TASK_10/review.md': 9 },
      });
      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/specs/TASK_10/review.md'],
        }),
      );
      expect(result.signal?.verdict).toBe('unverified');
      expect(result.signal?.deliverables[0]).toMatchObject({
        foundOutsideTaskFolder: true,
      });
    });

    it('does not let a found-outside file hide a missing one', async () => {
      const h = createHarness({ files: { '/ws/.ptah/tmp/a.md': 9 } });
      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/a.md', '.ptah/tmp/b.md'],
        }),
      );
      expect(result.signal?.verdict).toBe('no-deliverable');
    });

    it('prefers a fresh working-directory file over an empty task-folder file', async () => {
      const h = createHarness({
        files: {
          '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 0,
          '/ws/.ptah/tmp/x-report.md': 9,
        },
      });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('unverified');
      expect(result.signal?.deliverables).toEqual([
        expect.objectContaining({
          path: p('/ws/.ptah/tmp/x-report.md'),
          exists: true,
          bytes: 9,
        }),
      ]);
    });

    it('prefers a fresh working-directory file over an old non-empty task-folder file', async () => {
      const h = createHarness({
        files: {
          '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 9,
          '/ws/.ptah/tmp/x-report.md': 9,
        },
        mtimes: {
          '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md':
            Date.parse(STARTED_AT) - 60_000,
        },
      });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('unverified');
      expect(result.signal?.deliverables[0]).toMatchObject({
        path: p('/ws/.ptah/tmp/x-report.md'),
        writtenAfterSpawn: true,
      });
    });

    it('reports an old working-directory file as not written by this run', async () => {
      const h = createHarness({
        files: { '/ws/.ptah/tmp/x-report.md': 9 },
        mtimes: {
          '/ws/.ptah/tmp/x-report.md': Date.parse(STARTED_AT) - 60_000,
        },
      });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(result.signal?.deliverables[0]).toMatchObject({
        path: p('/ws/.ptah/tmp/x-report.md'),
        exists: true,
        writtenAfterSpawn: false,
      });
    });

    it('never takes a directory for a deliverable file', async () => {
      const info = () =>
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        });
      // Only a fresh directory with a size at the working-directory path: nothing was written.
      const onlyDirectory = createHarness({
        directories: { '/ws/.ptah/tmp/x-report.md': 4096 },
      });
      const missing = await onlyDirectory.notifier.signal(info());
      expect(missing.signal?.verdict).toBe('no-deliverable');
      expect(missing.signal?.deliverables[0]).toEqual({
        path: p('/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md'),
        exists: false,
      });
      // A directory at the preferred path does not hide the real file at the other one.
      const ahead = createHarness({
        directories: { '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 4096 },
        files: { '/ws/.ptah/tmp/x-report.md': 9 },
      });
      const found = await ahead.notifier.signal(info());
      expect(found.signal?.verdict).toBe('unverified');
      expect(found.signal?.deliverables[0]).toMatchObject({
        path: p('/ws/.ptah/tmp/x-report.md'),
        bytes: 9,
      });
    });

    it('writes the host facts into the envelope tag: session, completion time, per-path check', async () => {
      const h = createHarness({
        files: { '/ws/a.md': 9, '/ws/b.md': 0 },
      });
      await h.notifier.signal(
        createInfo({
          cliSessionId: 'cli-session-1',
          deliverables: ['a.md', 'b.md', 'c.md'],
        }),
      );
      const tag = (h.envelope() ?? '').split('\n', 1)[0];
      expect(tag).toContain('cli-session-id="cli-session-1"');
      expect(tag).toContain(`completed-at="${COMPLETED_AT}"`);
      const expected = JSON.stringify([
        ['a.md', 'written', [p('/ws/a.md')]],
        ['b.md', 'empty', [p('/ws/b.md')]],
        ['c.md', 'missing', [p('/ws/c.md')]],
      ]).replace(/"/g, '&quot;');
      expect(tag).toContain(`deliverable-checks="${expected}"`);
    });

    it('names every place a relative deliverable was looked for, so two folders are two files', async () => {
      const h = createHarness({ files: {} });
      await h.notifier.signal(
        createInfo({ taskFolder: '.ptah/specs/T1', deliverables: ['r.md'] }),
      );
      const parsed = parseLaneEnvelope(h.envelope() ?? '');
      expect(parsed?.deliverableChecks).toEqual([
        {
          declared: 'r.md',
          state: 'missing',
          candidates: [p('/ws/.ptah/specs/T1/r.md'), p('/ws/r.md')],
        },
      ]);
    });

    it('keeps the task-folder result when no candidate is fresh and non-empty', async () => {
      const h = createHarness({
        files: {
          '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 0,
          '/ws/.ptah/tmp/x-report.md': 0,
        },
      });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(result.signal?.deliverables[0]).toMatchObject({
        path: p('/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md'),
        exists: true,
        bytes: 0,
      });
    });

    it('keeps a good task-folder file when the working-directory candidate cannot be read', async () => {
      const h = createHarness({
        files: {
          '/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md': 9,
          '/ws/.ptah/tmp/x-report.md': 9,
        },
      });
      const stat = h.stat.getMockImplementation();
      h.stat.mockImplementation(async (path: string) => {
        if (path === p('/ws/.ptah/tmp/x-report.md')) throw new Error('EBUSY');
        return stat?.(path);
      });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('delivered');
      expect(result.signal?.deliverables[0]).toMatchObject({
        path: p('/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md'),
        exists: true,
        bytes: 9,
      });
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Could not read a declared deliverable'),
        expect.objectContaining({ path: p('/ws/.ptah/tmp/x-report.md') }),
      );
    });

    it('still reports the task folder path as MISSING when neither location has the file', async () => {
      const h = createHarness({ files: {} });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '.ptah/specs/TASK_1',
          deliverables: ['.ptah/tmp/x-report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(result.signal?.deliverables).toEqual([
        {
          path: p('/ws/.ptah/specs/TASK_1/.ptah/tmp/x-report.md'),
          exists: false,
        },
      ]);
    });

    it('reports `unverified` and asks for deliverables when none were declared', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(createInfo());

      expect(result.delivered).toBe(true);
      expect(result.signal?.verdict).toBe('unverified');
      expect(result.signal?.deliverables).toEqual([]);
      expect(h.exists).not.toHaveBeenCalled();
      expect(h.envelope()).toContain('none were declared');
    });
  });

  // The point of the whole task: a clean exit is not evidence of work.
  describe('a lane that exits 0 without writing its deliverable', () => {
    it('reports `no-deliverable` for a missing file', async () => {
      const h = createHarness({ files: {} });

      const result = await h.notifier.signal(
        createInfo({
          taskFolder: '/tf',
          deliverables: ['/tf/report.md'],
        }),
      );

      expect(result.delivered).toBe(true);
      expect(result.signal?.status).toBe('completed');
      expect(result.signal?.exitCode).toBe(0);
      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(result.signal?.deliverables).toEqual([
        { path: p('/tf/report.md'), exists: false },
      ]);
    });

    it('reports `no-deliverable` for an existing but EMPTY file', async () => {
      const h = createHarness({ files: { '/tf/report.md': 0 } });

      const result = await h.notifier.signal(
        createInfo({ deliverables: ['/tf/report.md'] }),
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(h.envelope()).toContain('EMPTY');
    });

    it('reports `no-deliverable` when only SOME declared files were written', async () => {
      const h = createHarness({ files: { '/tf/a.md': 10 } });

      const result = await h.notifier.signal(
        createInfo({ deliverables: ['/tf/a.md', '/tf/b.md'] }),
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(result.signal?.deliverables).toEqual([
        {
          path: p('/tf/a.md'),
          exists: true,
          bytes: 10,
          writtenAfterSpawn: true,
        },
        { path: p('/tf/b.md'), exists: false },
      ]);
    });

    it('tells the orchestrator the task is NOT done', async () => {
      const h = createHarness({ files: {} });

      await h.notifier.signal(createInfo({ deliverables: ['/tf/report.md'] }));

      const envelope = h.envelope() ?? '';
      expect(envelope).toContain('verdict="no-deliverable"');
      expect(envelope).toContain('MISSING');
      expect(envelope).toContain('NOT done');
      expect(envelope).toContain('Do not report this lane as complete.');
    });

    it('flags a deliverable left behind by an earlier run', async () => {
      const h = createHarness({
        files: { '/tf/report.md': 99 },
        mtime: Date.parse(STARTED_AT) - 60_000,
      });

      const result = await h.notifier.signal(
        createInfo({ deliverables: ['/tf/report.md'] }),
      );

      expect(result.signal?.deliverables[0].writtenAfterSpawn).toBe(false);
      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(h.envelope()).toContain('NOT written by this run');
    });

    it('uses the first nonempty current deliverable as a budget progress pointer', async () => {
      const h = createHarness({
        files: { '/tf/empty.md': 0, '/tf/progress.md': 12 },
      });
      const result = await h.notifier.signal(
        createInfo({
          stopReason: 'budget',
          deliverables: ['/tf/empty.md', '/tf/progress.md'],
        }),
      );
      expect(result.signal?.progressPointer).toBe(p('/tf/progress.md'));
    });

    it('does not point to a stale deliverable after a budget stop', async () => {
      const h = createHarness({
        files: { '/tf/old.md': 12 },
        mtime: Date.parse(STARTED_AT) - 1,
      });
      const result = await h.notifier.signal(
        createInfo({
          stopReason: 'budget',
          deliverables: ['/tf/old.md'],
        }),
      );
      expect(result.signal?.progressPointer).toContain('last completed turn');
    });

    it('treats an unreadable deliverable as missing rather than throwing', async () => {
      const h = createHarness({
        files: { '/tf/report.md': 12 },
        statThrows: true,
      });

      const result = await h.notifier.signal(
        createInfo({ deliverables: ['/tf/report.md'] }),
      );

      expect(result.delivered).toBe(true);
      expect(result.signal?.verdict).toBe('no-deliverable');
      expect(h.logger.warn).toHaveBeenCalled();
    });
  });

  describe('failure and timeout', () => {
    it('reports `failed` for a non-zero exit', async () => {
      const h = createHarness({ files: { '/tf/report.md': 42 } });

      const result = await h.notifier.signal(
        createInfo({
          status: 'failed',
          exitCode: 1,
          deliverables: ['/tf/report.md'],
        }),
      );

      expect(result.delivered).toBe(true);
      // Even a written deliverable does not upgrade a failed run: the lane did
      // not finish, so the file is partial until someone reads it.
      expect(result.signal?.verdict).toBe('failed');
      expect(h.envelope()).toContain('status="failed"');
      expect(h.envelope()).toContain('exit code 1');
    });

    it('reports `failed` for a timeout and names the resume path', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(
        createInfo({
          status: 'timeout',
          exitCode: undefined,
          cliSessionId: 'cli-session-9',
        }),
      );

      expect(result.signal?.status).toBe('timeout');
      expect(result.signal?.verdict).toBe('failed');
      expect(h.envelope()).toContain('CLI Session ID: cli-session-9');
      expect(h.envelope()).toContain('resume_session_id');
      expect(h.envelope()).toContain('did not finish');
    });

    it('reports `stopped`, not `failed`, for a lane the caller stopped', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(createInfo({ status: 'stopped' }));

      expect(result.signal?.status).toBe('stopped');
      expect(result.signal?.verdict).toBe('stopped');
      expect(h.envelope()).toContain('verdict="stopped"');
      expect(h.envelope()).toContain('stopped on request');
    });

    it('omits the host-stop fields for a caller stop', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(
        createInfo({ status: 'stopped' }),
        {
          reportsDelivered: 0,
          toolCalls: 7,
        },
      );

      expect(result.signal).not.toHaveProperty('stopReason');
      expect(result.signal).not.toHaveProperty('repeatedCalls');
      expect(result.signal?.toolCalls).toBe(7);
      expect(h.envelope()).not.toContain('Stopped by Ptah');
      expect(h.envelope()).toContain('Tool calls: 7.');
    });
  });

  describe('host stop (repeat-call loop)', () => {
    const hostStopped = (overrides: Partial<AgentProcessInfo> = {}) =>
      createInfo({
        status: 'stopped',
        exitCode: undefined,
        stopReason: 'repeat-call',
        ...overrides,
      });

    it('judges a host-stopped lane by its deliverables: delivered', async () => {
      const h = createHarness({ files: { '/ws/tf/report.md': 42 } });

      const result = await h.notifier.signal(
        hostStopped({ taskFolder: 'tf', deliverables: ['report.md'] }),
        { reportsDelivered: 1, toolCalls: 58, repeatedCalls: 20 },
      );

      expect(result.signal).toMatchObject({
        status: 'stopped',
        verdict: 'delivered',
        stopReason: 'repeat-call',
        toolCalls: 58,
        repeatedCalls: 20,
      });
      expect(result.signal).not.toHaveProperty('queuedMessagesDropped');
      expect(h.envelope()).toContain('verdict="delivered"');
      expect(h.envelope()).toContain('may be only a skeleton');
    });

    it('judges a host-stopped lane by its deliverables: no-deliverable', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(
        hostStopped({ taskFolder: 'tf', deliverables: ['report.md'] }),
        { reportsDelivered: 0, toolCalls: 20, repeatedCalls: 20 },
      );

      expect(result.signal?.verdict).toBe('no-deliverable');
    });

    it('judges a host-stopped lane with nothing declared as unverified', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(hostStopped(), {
        reportsDelivered: 0,
      });

      expect(result.signal?.verdict).toBe('unverified');
    });

    it('keeps `failed` for a crash even when a stopReason is on the record', async () => {
      const h = createHarness({ files: { '/ws/tf/report.md': 42 } });

      const result = await h.notifier.signal(
        hostStopped({
          status: 'failed',
          exitCode: 1,
          taskFolder: 'tf',
          deliverables: ['report.md'],
        }),
      );

      expect(result.signal?.verdict).toBe('failed');
    });

    it('says in the envelope who stopped the lane, why and after how many calls', async () => {
      const h = createHarness();

      await h.notifier.signal(hostStopped(), {
        reportsDelivered: 0,
        toolCalls: 58,
        repeatedCalls: 20,
        queuedMessagesDropped: 2,
      });

      const envelope = h.envelope();
      expect(envelope).toContain(
        'Stopped by Ptah: repeated the same call 20 times (58 tool calls). The caller did not stop it.',
      );
      expect(envelope).toContain(
        'Queued messages dropped by the stop: 2. Send them again if they still matter.',
      );
      expect(envelope).not.toContain('Tool calls: 58.');
    });

    it('drops the repeat count when the record carries no stopReason', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(createInfo(), {
        reportsDelivered: 0,
        repeatedCalls: 20,
      });

      expect(result.signal).not.toHaveProperty('repeatedCalls');
    });

    it('says when the lane never reported before it ended', async () => {
      const h = createHarness();

      await h.notifier.signal(createInfo({ status: 'failed' }));

      expect(h.envelope()).toContain(
        'Reports sent by this lane before it ended: 0.',
      );
    });
  });

  describe('one signal per terminal transition', () => {
    it('refuses a second signal for the same ending', async () => {
      const h = createHarness();
      const info = createInfo();

      const first = await h.notifier.signal(info);
      const second = await h.notifier.signal(info);

      expect(first.delivered).toBe(true);
      expect(second).toEqual({
        delivered: false,
        reason: 'already-signalled',
      });
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('signals a continued lane’s SECOND ending as a new event', async () => {
      const h = createHarness();

      await h.notifier.signal(createInfo());
      const second = await h.notifier.signal(
        createInfo({ completedAt: '2026-09-21T10:30:00.000Z' }),
      );

      expect(second.delivered).toBe(true);
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('never signals a running lane', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(createInfo({ status: 'running' }));

      expect(result.delivered).toBe(false);
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalled();
    });
    it('never signals a starting lane', async () => {
      const h = createHarness();
      const result = await h.notifier.signal(
        createInfo({ status: 'starting' }),
      );
      expect(result.delivered).toBe(false);
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalled();
    });
  });

  describe('refusals', () => {
    it('refuses with `no-parent-recorded` when no parent session was recorded', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(
        createInfo({ parentSessionId: undefined }),
      );

      expect(result).toMatchObject({
        delivered: false,
        reason: 'no-parent-recorded',
      });
      // The signal is still built, so a caller can log what it could not send.
      expect(result.signal?.agentId).toBe(AGENT_ID);
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('refuses with `no-parent-recorded` when the parent is still a tab id', async () => {
      const h = createHarness();

      const result = await h.notifier.signal(
        createInfo({ parentSessionId: 'tab-3' }),
      );

      expect(result.reason).toBe('no-parent-recorded');
    });

    it('refuses with `chat-runtime-unavailable` when no adapter is registered', async () => {
      const h = createHarness({ withAdapter: false });

      const result = await h.notifier.signal(createInfo());

      expect(result.reason).toBe('chat-runtime-unavailable');
    });

    it('refuses with `parent-session-not-active` when the session is gone', async () => {
      const h = createHarness({ sessionActive: false });

      const result = await h.notifier.signal(createInfo());

      expect(result.reason).toBe('parent-session-not-active');
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.recordLaneCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ parentSessionId: null }),
        expect.any(Object),
      );
    });

    it('persists null when the parent is an unresolved UUID tab id', async () => {
      const h = createHarness({ sessionActive: false });
      const tabId = '33333333-3333-4333-8333-333333333333';

      const result = await h.notifier.signal(
        createInfo({ parentSessionId: tabId }),
      );

      expect(result.reason).toBe('parent-session-not-active');
      expect(h.recordLaneCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ parentSessionId: null }),
        expect.any(Object),
      );
    });

    it('refuses with `delivery-failed` when the chat runtime rejects the turn', async () => {
      const h = createHarness({
        sendImpl: () => Promise.reject(new Error('session busy')),
      });

      const result = await h.notifier.signal(createInfo());

      expect(result.reason).toBe('delivery-failed');
      expect(h.logger.warn).toHaveBeenCalled();
    });

    it('never claims a delivery it did not make', async () => {
      const refusals = await Promise.all([
        createHarness({ withAdapter: false }).notifier.signal(createInfo()),
        createHarness({ sessionActive: false }).notifier.signal(createInfo()),
        createHarness({
          sendImpl: () => Promise.reject(new Error('no')),
        }).notifier.signal(createInfo()),
      ]);

      for (const refusal of refusals) {
        expect(refusal.delivered).toBe(false);
        expect(refusal.reason).toBeDefined();
        expect(refusal.parentSessionId).toBeUndefined();
      }
    });
  });

  describe('the envelope', () => {
    it('escapes quotes in attributes so the shape cannot be rewritten', async () => {
      const h = createHarness();

      await h.notifier.signal(
        createInfo({ displayName: 'a" verdict="delivered' }),
      );

      const envelope = h.envelope() ?? '';
      expect(envelope).toContain('agent="a&quot; verdict=&quot;delivered"');
      // The real verdict is the only one in the ATTRIBUTE list. The label is
      // echoed again in the body prose, where it is plain text and cannot
      // reshape the element.
      const attributes = envelope.slice(0, envelope.indexOf('>'));
      expect(attributes.match(/verdict="/g)).toHaveLength(1);
      expect(attributes).toContain('verdict="unverified"');
    });

    it('opens and closes one agent-lane-completed element', async () => {
      const h = createHarness();

      await h.notifier.signal(createInfo());

      const envelope = h.envelope() ?? '';
      expect(envelope.startsWith('<agent-lane-completed ')).toBe(true);
      expect(envelope.endsWith('</agent-lane-completed>')).toBe(true);
    });

    it('names the role when the lane ran as one', async () => {
      const h = createHarness();

      await h.notifier.signal(createInfo({ role: 'code-logic-reviewer' }));

      expect(h.envelope()).toContain('Role: code-logic-reviewer');
    });
  });
});

describe('terminal read reconciliation', () => {
  it('keeps a delivered completion delivered when the parent reads afterward', async () => {
    const h = createHarness();
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const cancel = jest.spyOn(drainer, 'cancel');
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174111'),
    });
    const result = await notifier.signal(info);
    expect(result.delivered).toBe(true);
    await acknowledgeTerminalRead(info, PARENT);
    expect(store.find(`${info.agentId}:${info.completedAt}`)?.state).toBe(
      'delivered',
    );
    expect(cancel).not.toHaveBeenCalled();
    drainer.dispose();
  });

  it('read before delayed completion suppresses push; a different terminal transition still pushes', async () => {
    const h = createHarness();
    const first = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174101'),
    });
    await acknowledgeTerminalRead(first, PARENT);
    const skipped = await h.notifier.signal(first);
    expect(skipped.delivered).toBe(false);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('acknowledged completion'),
      expect.objectContaining({ agentId: first.agentId }),
    );

    const resumed = createInfo({
      agentId: first.agentId,
      completedAt: '2026-09-21T10:03:30.000Z',
    });
    expect((await h.notifier.signal(resumed)).delivered).toBe(true);
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('delayed completion reconciles with the existing agent and never pushes duplicate work', async () => {
    const h = createHarness();
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174102'),
    });
    await h.notifier.signal(info);
    await h.notifier.signal(info);
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.recordLaneCompletion).toHaveBeenCalledTimes(1);
  });

  it('a read cancels a pending queued completion', async () => {
    const h = createHarness({ sessionActive: false });
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const cancel = jest.spyOn(drainer, 'cancel');
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174105'),
    });
    const queued = await notifier.signal(info);
    expect(queued.recorded).toBe(true);
    await acknowledgeTerminalRead(info, PARENT);
    expect(cancel).toHaveBeenCalledWith(queued.deliveryId);
    expect(store.find(`${info.agentId}:${info.completedAt}`)).toBeUndefined();
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    drainer.dispose();
  });

  it('a read during checkpoint settles the durable outbox before replay', async () => {
    const h = createHarness({ sessionActive: false });
    const storage = new FakeStateStorage();
    const store = new ParentEnvelopeStoreService(h.logger, storage);
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    let release: (() => void) | undefined;
    let entered: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const checkpointEntered = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
      () => ({
        checkpoint: async (entry) => {
          entered?.();
          await gate;
          await store.putCompletionOutbox(entry);
          return 'durable';
        },
      }),
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174107'),
    });
    const signaling = notifier.signal(info);
    await checkpointEntered;
    await acknowledgeTerminalRead(info, PARENT);
    release?.();
    await signaling;
    expect(await store.listCompletionOutbox(PARENT)).toHaveLength(0);
    const restarted = new ParentEnvelopeStoreService(h.logger, storage);
    const restartedDrainer = new ParentDeliveryDrainerService(
      h.logger,
      restarted,
      adapter,
      null,
      null,
    );
    const restartedNotifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      restartedDrainer,
    );
    await restartedNotifier.replayOutbox(PARENT);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    drainer.dispose();
    restartedDrainer.dispose();
  });

  it('an acknowledged outbox stays consumed after 256 newer reads', async () => {
    const h = createHarness({ sessionActive: false });
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174108'),
    });
    await notifier.signal(info);
    await acknowledgeTerminalRead(info, PARENT);
    for (let index = 0; index < 256; index++)
      await acknowledgeTerminalRead(
        createInfo({
          agentId: info.agentId,
          completedAt: new Date(
            Date.parse(COMPLETED_AT) + index + 1,
          ).toISOString(),
        }),
        PARENT,
      );
    await notifier.replayOutbox(PARENT);
    expect(await store.listCompletionOutbox(PARENT)).toHaveLength(0);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    drainer.dispose();
  });

  it('keeps refused cancellation pending for reconciliation', async () => {
    const h = createHarness({ sessionActive: false });
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174109'),
    });
    await notifier.signal(info);
    const cancel = jest
      .spyOn(drainer, 'cancel')
      .mockResolvedValueOnce({ refused: 'parent-session-deleted' });
    await expect(acknowledgeTerminalRead(info, PARENT)).rejects.toThrow(
      'cancellation refused',
    );
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not cancel'),
      expect.any(Error),
    );
    await acknowledgeTerminalRead(info, PARENT);
    expect(cancel).toHaveBeenCalledTimes(2);
    drainer.dispose();
  });

  it('does not reject signaling when cancellation is refused during enqueue', async () => {
    const h = createHarness({ sessionActive: false });
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    const info = createInfo({
      agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174110'),
    });
    const cancel = jest
      .spyOn(drainer, 'cancel')
      .mockResolvedValue({ refused: 'parent-session-deleted' });
    const enqueue = drainer.enqueue.bind(drainer);
    jest
      .spyOn(drainer, 'enqueue')
      .mockImplementation(async (input, onAccepted) => {
        const saved = await enqueue(input, onAccepted);
        await acknowledgeTerminalRead(info, PARENT).catch(() => undefined);
        return saved;
      });
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    await expect(notifier.signal(info)).resolves.toMatchObject({
      delivered: false,
      reason: 'already-signalled',
    });
    expect(cancel).toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Could not cancel'),
      expect.any(Error),
    );
    drainer.dispose();
  });

  it('exit 0 with missing deliverables stays no-deliverable', async () => {
    const h = createHarness();
    const result = await h.notifier.signal(
      createInfo({
        agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174103'),
        deliverables: ['missing.md'],
      }),
    );
    expect(result.signal?.verdict).toBe('no-deliverable');
  });

  it('delivered verdict still shows MCP not attached and report status', async () => {
    const h = createHarness({ files: { '/ws/report.md': 42 } });
    const result = await h.notifier.signal(
      createInfo({
        agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174104'),
        deliverables: ['report.md'],
        mcpAttachment: 'not-attached',
        mcpAttachmentWarning: 'connection timed out',
      }),
    );
    expect(result.signal?.verdict).toBe('delivered');
    expect(result.signal?.mcpAttachment).toBe('not-attached');
    expect(h.envelope()).toContain(
      'MCP attachment: not attached (connection timed out).',
    );
    expect(h.envelope()).toContain('Report delivery: 0 sent; 0 failed.');
  });

  it.each([
    ['attached', 'attached'],
    ['not-configured', 'not configured'],
    [undefined, 'status unavailable'],
  ] as const)(
    'renders MCP attachment status %s',
    async (mcpAttachment, label) => {
      const h = createHarness();
      const result = await h.notifier.signal(createInfo({ mcpAttachment }));
      expect(result.signal?.mcpAttachment).toBe(mcpAttachment);
      expect(h.envelope()).toContain(`MCP attachment: ${label}.`);
    },
  );

  it('exit 0 with a fresh deliverable makes failed reports explicit', async () => {
    const h = createHarness({ files: { '/ws/report.md': 42 } });
    const result = await h.notifier.signal(
      createInfo({
        agentId: AgentId.from('123e4567-e89b-42d3-a456-426614174106'),
        deliverables: ['report.md'],
      }),
      { reportsDelivered: 0, reportAttempts: 1, reportsFailed: 1 },
    );
    expect(result.signal?.verdict).toBe('delivered');
    expect(h.envelope()).toContain('reports-failed="1"');
    expect(parseLaneEnvelope(h.envelope() ?? '')?.kind).toBe('completed');
    expect(h.envelope()).toContain('Next: 1 report attempts failed');
  });
});

/*
 * Session children started with `ptah_session_start` (TASK_2026_584).
 */
describe('LaneCompletionNotifier.signalSessionChild', () => {
  const CHILD = 'aaaaaaaa-2222-4333-8444-555555555555';
  const PARENT_SDK = 'cccccccc-2222-4333-8444-555555555555';
  const CHILD_STARTED = '2026-10-01T10:00:00.000Z';
  const SETTLED = '2026-10-01T10:05:30.000Z';
  const WT = '/wt/auth-fix';

  it('delivers a completion addressed to a predecessor to its kept successor', async () => {
    const h = createHarness();
    const handoffs = new SessionHandoffAckStore(new FakeStateStorage());
    await handoffs.record({
      predecessorTabId: PARENT,
      predecessorSdkId: null,
      successorTabId: PARENT_SDK,
      successorSdkId: null,
      workspaceRoot: '/ws',
      handoffPath: '/ws/HANDOFF.md',
      state: 'recorded',
    });
    const adapter = {
      isSessionActive: jest.fn((id: string) => id === PARENT_SDK),
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      null,
      () => null,
      null,
      handoffs,
    );
    const result = await notifier.signalSessionChild(subject(), settle());
    expect(result).toMatchObject({
      delivered: true,
      parentSessionId: PARENT_SDK,
    });
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      PARENT_SDK,
      expect.any(String),
      expect.any(Object),
    );
  });

  function subject(
    overrides: Partial<SessionChildCompletionSubject> = {},
  ): SessionChildCompletionSubject {
    return {
      childSessionId: CHILD,
      label: 'auth-fix',
      parentSessionIds: [PARENT, PARENT_SDK],
      task: 'Fix the auth refresh.\nDetails nobody needs.',
      deliverables: [],
      worktreePath: WT,
      branch: 'feat/auth-fix',
      startedAt: CHILD_STARTED,
      reportsDelivered: 2,
      ...overrides,
    };
  }

  function settle(
    overrides: Partial<SessionChildSettle> = {},
  ): SessionChildSettle {
    return { turn: 1, status: 'completed', completedAt: SETTLED, ...overrides };
  }

  describe('deliverable timing against the child startedAt', () => {
    it('reports a handoff as unverified and names the successor', async () => {
      const h = createHarness();
      const result = await h.notifier.signalSessionChild(
        subject({ succeededBy: 'successor-tab' }),
        settle({ status: 'handed-off' }),
      );
      expect(result.delivered).toBe(true);
      if (!result.delivered) return;
      expect(result.envelope.verdict).toBe('unverified');
      expect(result.envelope.text).toContain('successor-tab');
    });
    it('tells the parent which held messages were not delivered to the successor', async () => {
      const h = createHarness();
      const result = await h.notifier.signalSessionChild(
        subject({
          succeededBy: 'successor-tab',
          undeliveredHeldMessages: [
            { index: 2, preview: 'fix the lint [1 file(s)]' },
          ],
        }),
        settle({ status: 'handed-off' }),
      );
      expect(result.delivered).toBe(true);
      if (!result.delivered) return;
      expect(result.envelope.text).toContain(
        'Not delivered: handed off to successor-tab, but 1 held message(s)',
      );
      expect(result.envelope.text).toContain('#2 "fix the lint [1 file(s)]"');
    });
    it('reports no-deliverable for a file older than startedAt (a checkout file), while a lane calls it delivered', async () => {
      const before = Date.parse(CHILD_STARTED) - 1;
      const session = createHarness({
        files: { '/wt/auth-fix/out.md': 10 },
        mtime: before,
      });

      const result = await session.notifier.signalSessionChild(
        subject({ deliverables: ['out.md'] }),
        settle(),
      );

      expect(result.delivered).toBe(true);
      if (!result.delivered) return;
      expect(result.envelope.verdict).toBe('no-deliverable');
      expect(result.envelope.text).toContain('(NOT written by this run)');

      // The lane applies the same freshness rule as the session child.
      const lane = createHarness({
        files: { '/ws/out.md': 10 },
        mtime: Date.parse(STARTED_AT) - 1,
      });
      const laneResult = await lane.notifier.signal(
        createInfo({ deliverables: ['out.md'] }),
      );
      expect(laneResult.signal?.verdict).toBe('no-deliverable');
    });

    it('counts a file whose mtime equals startedAt as written (the >= boundary)', async () => {
      const h = createHarness({
        files: { '/wt/auth-fix/out.md': 10 },
        mtime: Date.parse(CHILD_STARTED),
      });

      const result = await h.notifier.signalSessionChild(
        subject({ deliverables: ['out.md'] }),
        settle(),
      );

      expect(result.delivered && result.envelope.verdict).toBe('delivered');
    });

    it('reports delivered for a file written after startedAt', async () => {
      const h = createHarness({
        files: { '/wt/auth-fix/out.md': 10 },
        mtime: Date.parse(SETTLED),
      });

      const result = await h.notifier.signalSessionChild(
        subject({ deliverables: ['out.md'] }),
        settle(),
      );

      expect(result.delivered && result.envelope.verdict).toBe('delivered');
    });

    it('fails closed on an unparsable startedAt: no-deliverable and a warning', async () => {
      const h = createHarness({
        files: { '/wt/auth-fix/out.md': 10 },
        mtime: Date.parse(SETTLED),
      });

      const result = await h.notifier.signalSessionChild(
        subject({ startedAt: 'not-a-date', deliverables: ['out.md'] }),
        settle(),
      );

      expect(result.delivered).toBe(true);
      if (!result.delivered) return;
      expect(result.envelope.verdict).toBe('no-deliverable');
      expect(result.envelope.text).toContain(
        '10 bytes (NOT written by this run)',
      );
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('startedAt is not a date'),
        expect.objectContaining({ childSessionId: CHILD }),
      );
    });

    it('leaves the lane verdict unchanged on an unparsable startedAt', async () => {
      const h = createHarness({ files: { '/ws/out.md': 10 } });

      const result = await h.notifier.signal(
        createInfo({ startedAt: 'not-a-date', deliverables: ['out.md'] }),
      );

      expect(result.signal?.verdict).toBe('delivered');
      expect(result.signal?.deliverables[0].writtenAfterSpawn).toBeUndefined();
    });

    it('resolves relative deliverables against the task folder inside the worktree', async () => {
      const h = createHarness({ files: { '/wt/auth-fix/tf/report.md': 5 } });

      await h.notifier.signalSessionChild(
        subject({ taskFolder: 'tf', deliverables: ['report.md'] }),
        settle(),
      );

      expect(h.exists).toHaveBeenCalledWith(p('/wt/auth-fix/tf/report.md'));
    });
  });

  describe('verdict table', () => {
    it.each([
      ['completed', [], 'unverified'],
      ['completed', ['missing.md'], 'no-deliverable'],
      ['completed', ['empty.md'], 'no-deliverable'],
      ['completed', ['out.md'], 'delivered'],
      ['failed', ['out.md'], 'failed'],
      ['timeout', [], 'failed'],
    ] as const)(
      'status %s with %j -> %s',
      async (status, deliverables, verdict) => {
        const h = createHarness({
          files: { '/wt/auth-fix/out.md': 10, '/wt/auth-fix/empty.md': 0 },
          mtime: Date.parse(SETTLED),
        });

        const result = await h.notifier.signalSessionChild(
          subject({ deliverables: [...deliverables] }),
          settle({ status }),
        );

        expect(result.delivered && result.envelope.verdict).toBe(verdict);
      },
    );

    it('keeps the lane rule when the mtime is unreadable (flag absent)', () => {
      expect(
        sessionChildVerdictOf('completed', [
          { path: '/x', exists: true, bytes: 3 },
        ]),
      ).toBe('delivered');
    });
  });

  describe('delivery', () => {
    it('delivers into the parent tab with the ptah-session origin', async () => {
      const h = createHarness();

      const result = await h.notifier.signalSessionChild(subject(), settle());

      expect(result).toMatchObject({
        delivered: true,
        parentSessionId: PARENT,
      });
      expect(h.sendMessageToSession.mock.calls[0][0]).toBe(PARENT);
      expect(h.sendMessageToSession.mock.calls[0][2]).toEqual({
        origin: {
          kind: 'peer',
          from: `ptah-session:${CHILD}`,
          name: 'session · auth-fix',
        },
        resolveContent: expect.any(Function),
        renderAtDelivery: expect.any(Function),
      });
    });

    it('marks a signal stale when the child stops after admission', async () => {
      const h = createHarness();
      const stop = {
        status: 'stopped',
        endedAt: '2026-10-01T12:30:00.000Z',
        reason: 'parent stop',
      } as const;
      let state: typeof stop | undefined = undefined;
      const child = { ...subject(), endState: () => state };
      await h.notifier.signalSessionChild(child, settle());
      const [, admitted, options] = h.sendMessageToSession.mock.calls[0];
      expect(admitted).not.toContain(
        'This signal is from before the child session was stopped',
      );
      state = stop;
      const { renderAtDelivery } = options as {
        renderAtDelivery?: () => string | undefined;
      };
      expect(renderAtDelivery).toEqual(expect.any(Function));
      const rendered = renderAtDelivery?.();
      expect(rendered).toContain(
        'This signal is from before the child session was stopped',
      );
      expect(rendered).toContain(stop.endedAt);
    });

    it.each(['absent', 'undefined'])(
      'preserves admitted text with endState %s',
      async (mode) => {
        const h = createHarness();
        const child =
          mode === 'absent'
            ? subject()
            : { ...subject(), endState: () => undefined };
        await h.notifier.signalSessionChild(child, settle());
        const [, admitted, options] = h.sendMessageToSession.mock.calls[0];
        const { renderAtDelivery } = options as {
          renderAtDelivery?: () => string | undefined;
        };
        expect(renderAtDelivery?.()).toBe(admitted);
      },
    );

    it('[review-codex-7.md finding 4] sends the cause that became authoritative while the send waited', async () => {
      const h = createHarness();
      let releaseLineage: (() => void) | undefined;
      const lineageGate = new Promise<void>((resolve) => {
        releaseLineage = resolve;
      });
      // The parent lineage read is the await right before the send.
      const handoffs = {
        records: () => lineageGate.then(() => []),
      } as never;
      const adapter = {
        isSessionActive: h.isSessionActive,
        sendMessageToSession: h.sendMessageToSession,
      } as never;
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        adapter,
        () => null,
        null,
        () => null,
        null,
        handoffs,
      );
      let current: SessionEndCause = 'provider-error';

      const pending = notifier.signalSessionChild(
        subject(),
        settle({
          status: 'failed',
          cause: 'provider-error',
          latestCause: () => current,
        }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      // The turn's own result refines the cause while the send waits (D16).
      current = 'max-turns';
      releaseLineage?.();
      const result = await pending;

      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      const sent = h.sendMessageToSession.mock.calls[0][1];
      expect(sent).toContain('Cause: max-turns.');
      expect(sent).not.toContain('provider-error');
      expect(result).toMatchObject({
        delivered: true,
        envelope: { cause: 'max-turns' },
      });
    });

    it('[review-codex-8.md] queues and records the cause current at the adapter enqueue', async () => {
      const h = createHarness();
      let releasePrepare: (() => void) | undefined;
      const prepared = new Promise<void>((resolve) => {
        releasePrepare = resolve;
      });
      const queued: string[] = [];
      // Mirrors the SDK pump: awaits message construction, then takes the
      // sender's current text immediately before the push (D18).
      const sendMessageToSession = jest.fn(
        async (
          _id: unknown,
          content: string,
          options?: { resolveContent?: () => string },
        ) => {
          await prepared;
          queued.push(options?.resolveContent?.() ?? content);
        },
      );
      const adapter = {
        isSessionActive: h.isSessionActive,
        sendMessageToSession,
      } as never;
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        adapter,
        () => null,
      );
      let current: SessionEndCause = 'provider-error';

      const pending = notifier.signalSessionChild(
        subject(),
        settle({
          status: 'failed',
          cause: 'provider-error',
          latestCause: () => current,
        }),
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(sendMessageToSession.mock.calls[0][1]).toContain(
        'Cause: provider-error.',
      );
      current = 'max-turns';
      releasePrepare?.();
      const result = await pending;

      expect(queued).toHaveLength(1);
      expect(queued[0]).toContain('Cause: max-turns.');
      expect(queued[0]).not.toContain('provider-error');
      expect(result).toMatchObject({
        delivered: true,
        envelope: { cause: 'max-turns', text: queued[0] },
      });
    });

    it('does not reroute to a second session when the recorded parent is not live', async () => {
      const h = createHarness();
      h.isSessionActive.mockImplementation((id: unknown) => id === PARENT_SDK);

      const result = await h.notifier.signalSessionChild(subject(), settle());

      expect(result).toMatchObject({
        delivered: false,
        reason: 'parent-session-not-active',
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('returns the refusal WITH the built envelope when no parent is live', async () => {
      const h = createHarness({ sessionActive: false });

      const result = await h.notifier.signalSessionChild(
        subject(),
        settle({ turn: 3 }),
      );

      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(result.delivered).toBe(false);
      expect(result.delivered === false && result.reason).toBe(
        'parent-session-not-active',
      );
      if (result.delivered || result.reason === 'already-signalled') {
        throw new Error('expected an envelope-bearing refusal');
      }
      expect(result.envelope.childSessionId).toBe(CHILD);
      expect(result.envelope.turn).toBe(3);
      expect(result.envelope.text).toContain('turn="3"');
    });

    it('wakes after a recent report when a rollback step failed', async () => {
      const h = createHarness();
      const ledger = new ChildNoticeLedger();
      const now = Date.parse(SETTLED);
      ledger.recordReportSent(CHILD, 'Working on it', 1, now - 1_000);
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        () => null,
        null,
        () => null,
        null,
        null,
        () => null,
        null,
        ledger,
      );

      const res = await notifier.signalSessionChild(
        subject({
          neverStartedReason: 'failed after checkout',
          rollback: [{ step: 'remove-worktree', ok: false, detail: 'locked' }],
          turnRecap: 'Working on it',
        }),
        settle({ status: 'failed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('wakes on completed verdict after a recent report when rollback has a failed step', async () => {
      const h = createHarness();
      const ledger = new ChildNoticeLedger();
      const now = Date.parse(SETTLED);
      ledger.recordReportSent(CHILD, 'Report sent', 1, now - 1_000);
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        () => null,
        null,
        () => null,
        null,
        null,
        () => null,
        null,
        ledger,
      );

      const res = await notifier.signalSessionChild(
        subject({
          rollback: [{ step: 'delete-branch', ok: false }],
          turnRecap: 'Report sent',
        }),
        settle({ status: 'completed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('wakes after a recent report when a deliverable was found only outside the task folder', async () => {
      const h = createHarness({
        files: { '/wt/auth-fix/notes.md': 9 },
        mtime: Date.parse(SETTLED),
      });
      const ledger = new ChildNoticeLedger();
      ledger.recordReportSent(
        CHILD,
        'Report sent',
        1,
        Date.parse(SETTLED) - 1_000,
      );
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        () => null,
        null,
        () => null,
        null,
        null,
        () => null,
        null,
        ledger,
      );

      const res = await notifier.signalSessionChild(
        subject({
          worktreePath: '/wt/auth-fix',
          taskFolder: '/wt/auth-fix/.ptah/specs/TASK_1',
          deliverables: ['notes.md'],
          turnRecap: 'Report sent',
        }),
        settle({ status: 'completed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.sendMessageToSession.mock.calls[0][1]).toContain(
        'found outside the task folder, check by hand',
      );
    });

    it('omits carried quiet line on a quiet completion with no turnRecap and preserves carriedQuietNote on wake', async () => {
      const h = createHarness();
      const ledger = new ChildNoticeLedger();
      const now = Date.parse(SETTLED);
      ledger.recordReportSent(CHILD, 'Blocker', 1, now - 1_000);
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        () => null,
        null,
        () => null,
        null,
        null,
        () => null,
        null,
        ledger,
      );

      const quietRes = await notifier.signalSessionChild(
        subject({ turnRecap: undefined, lastRecap: 'Older recap' }),
        settle({ turn: 1 }),
      );
      expect(quietRes).toMatchObject({ delivered: true, quiet: true });
      if (!quietRes.delivered) throw new Error('expected delivered');
      expect(quietRes.envelope.text).not.toContain(
        'Not new, written after the report:',
      );

      const wakeRes = await notifier.signalSessionChild(
        subject({
          turnRecap: 'Failed now',
          lastRecap: 'Failed now',
          carriedQuietNote: 'Prior quiet summary',
        }),
        settle({ turn: 2, status: 'failed' }),
      );
      expect(wakeRes.delivered).toBe(true);
      expect('quiet' in wakeRes && wakeRes.quiet).toBeFalsy();
      if (!wakeRes.delivered) throw new Error('expected delivered');
      expect(wakeRes.envelope.text).toContain(
        'Not new, written after the report: Prior quiet summary',
      );
    });

    it('returns the envelope on chat-runtime-unavailable and delivery-failed too', async () => {
      const noAdapter = createHarness({ withAdapter: false });
      const failing = createHarness({
        sendImpl: () => Promise.reject(new Error('busy')),
      });

      const a = await noAdapter.notifier.signalSessionChild(
        subject(),
        settle(),
      );
      const b = await failing.notifier.signalSessionChild(subject(), settle());

      expect(a).toMatchObject({
        delivered: false,
        reason: 'chat-runtime-unavailable',
      });
      expect(b).toMatchObject({ delivered: false, reason: 'delivery-failed' });
      expect('envelope' in a && 'envelope' in b).toBe(true);
    });

    it('refuses no-parent-recorded when no parent id is a session id', async () => {
      const h = createHarness();

      const result = await h.notifier.signalSessionChild(
        subject({ parentSessionIds: ['not-a-uuid'] }),
        settle(),
      );

      expect(result).toMatchObject({
        delivered: false,
        reason: 'no-parent-recorded',
      });
    });
  });

  describe('per-turn dedupe', () => {
    it('signals each turn once and a later turn again', async () => {
      const h = createHarness();

      const first = await h.notifier.signalSessionChild(subject(), settle());
      const repeat = await h.notifier.signalSessionChild(subject(), settle());
      const next = await h.notifier.signalSessionChild(
        subject(),
        settle({ turn: 2 }),
      );

      expect(first.delivered).toBe(true);
      expect(repeat).toEqual({ delivered: false, reason: 'already-signalled' });
      expect(next.delivered).toBe(true);
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('delivers one correction for an already-signalled turn and dedupes a repeat correction', async () => {
      const h = createHarness();

      const first = await h.notifier.signalSessionChild(subject(), settle());
      const correction = await h.notifier.signalSessionChild(
        subject(),
        settle({ status: 'failed', cause: 'max-turns', correction: true }),
      );
      const repeatCorrection = await h.notifier.signalSessionChild(
        subject(),
        settle({ status: 'failed', cause: 'max-turns', correction: true }),
      );

      expect(first.delivered).toBe(true);
      expect(correction.delivered).toBe(true);
      if (correction.delivered) {
        expect(correction.envelope).toMatchObject({
          turn: 1,
          verdict: 'failed',
          cause: 'max-turns',
        });
        expect(correction.envelope.text).toContain('Correction:');
      }
      expect(repeatCorrection).toEqual({
        delivered: false,
        reason: 'already-signalled',
      });
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('releases held reports when the full completion envelope exceeds PARENT_ENVELOPE_MAX_BODY_CHARS even if closingReport alone fits', async () => {
      const h = createHarness();
      const coalescer = new AgentReportCoalescer();
      const deliverStandalone = jest.fn().mockResolvedValue(undefined);
      const body = 'x'.repeat(524_001);
      coalescer.hold(`session:${CHILD}`, {
        message: body,
        envelopeBody: `<agent-report>${body}</agent-report>`,
        heldAt: Date.now(),
        deliverStandalone,
        markEnqueued: jest.fn(),
      });
      coalescer.hold(`session:${CHILD}`, {
        message: body,
        envelopeBody: `<agent-report>${body}</agent-report>`,
        heldAt: Date.now(),
        deliverStandalone,
        markEnqueued: jest.fn(),
      });
      const notifier = new LaneCompletionNotifier(
        h.logger,
        { exists: h.exists, stat: h.stat } as never,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        () => null,
        null,
        () => null,
        coalescer,
      );

      const res = await notifier.signalSessionChild(subject(), settle());
      expect(res.delivered).toBe(true);
      expect(deliverStandalone).toHaveBeenCalledTimes(2);
      if (res.delivered) {
        expect(res.envelope.text).not.toContain('Closing report:');
        expect(res.envelope.text.length).toBeLessThanOrEqual(1_048_576);
      }
      await coalescer.dispose();
    });
  });

  describe('envelope', () => {
    it('names resources remaining after a failed queued rollback', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({
          neverStartedReason: 'provisioning failed before start: git failed',
          rollback: [
            { step: 'remove-worktree', ok: false },
            { step: 'delete-branch', ok: false },
          ],
        }),
        settle({ status: 'failed' }),
        [],
      );
      expect(envelope.text).toContain(`worktree ${WT}`);
      expect(envelope.text).toContain('branch feat/auth-fix');
      expect(envelope.text).not.toContain(
        'No worktree or child tab was created.',
      );
    });
    it('keeps the clean queued rollback completion text', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({
          neverStartedReason: 'provisioning failed before start: host failed',
          rollback: [
            { step: 'remove-worktree', ok: true },
            { step: 'delete-branch', ok: true },
          ],
        }),
        settle({ status: 'failed' }),
        [],
      );
      expect(envelope.text).toContain('No worktree or child tab was created.');
    });
    it('uses plain language for failed internal rollback steps', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({
          neverStartedReason: 'provisioning failed before start: host failed',
          rollback: [
            { step: 'release-mcp-root', ok: false },
            { step: 'release-policy', ok: false },
          ],
        }),
        settle({ status: 'failed' }),
        [],
      );
      expect(envelope.text).toContain('Ptah tool access for the worktree');
      expect(envelope.text).toContain('child permission policy');
      expect(envelope.text).not.toContain('release-mcp-root');
      expect(envelope.text).not.toContain('release-policy');
    });
    it.each([
      ['cancelled before start: parent session ended', 'unverified'],
      ['memory wait timed out before start: waited for memory', 'failed'],
      ['provisioning failed before start: disk full', 'failed'],
    ] as const)(
      'describes a child that never started: %s',
      (reason, verdict) => {
        const envelope = buildSessionChildCompletionEnvelope(
          subject({ neverStartedReason: reason }),
          settle({ status: 'failed' }),
          [],
        );
        expect(envelope.verdict).toBe(verdict);
        expect(envelope.text).toContain(`did not start: ${reason}`);
        expect(envelope.text).toContain(
          'No worktree or child tab was created.',
        );
        expect(envelope.text).not.toContain('ptah_session_read');
        expect(envelope.text).not.toContain('holds a slot');
      },
    );
    it('renders the full envelope (snapshot)', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({
          taskFolder: '/wt/auth-fix/tf',
          lastRecap: '  Done; tests pass.  ',
        }),
        settle({ turn: 2 }),
        [
          {
            path: '/wt/auth-fix/tf/a.md',
            exists: true,
            bytes: 12,
            writtenAfterSpawn: true,
          },
          { path: '/wt/auth-fix/tf/b.md', exists: false },
        ],
      );

      expect(envelope.verdict).toBe('no-deliverable');
      expect(envelope.text).toBe(
        [
          `<agent-lane-completed agent-id="${CHILD}" agent="auth-fix" cli="ptah-session" status="completed" verdict="no-deliverable" turn="2" completed-at="${SETTLED}">`,
          'Child session auth-fix settled: completed after 5m 30s (settled turn 2).',
          'Task: Fix the auth refresh.',
          'Branch: feat/auth-fix',
          'Worktree: /wt/auth-fix',
          'Task folder: /wt/auth-fix/tf',
          'Deliverables:',
          '- /wt/auth-fix/tf/a.md — 12 bytes',
          '- /wt/auth-fix/tf/b.md — MISSING',
          'Reports sent by this child so far: 2.',
          'Last message: Done; tests pass.',
          'Next: the child went idle without writing every deliverable it was ' +
            'given, so treat the task as NOT done. Inspect it with ' +
            'ptah_session_read, then steer it with ptah_session_send naming the ' +
            'missing paths. The child stays open in its tab and holds a slot ' +
            'until ptah_session_stop; the user owns merge, PR and worktree cleanup.',
          '</agent-lane-completed>',
        ].join('\n'),
      );
    });

    it('writes the settle time and the per-path checks into the tag, so a later turn can supersede this one', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({
          taskFolder: '/wt/auth-fix/tf',
          deliverables: ['/wt/auth-fix/tf/a.md'],
        }),
        settle({ turn: 1, status: 'completed' }),
        [
          {
            path: '/wt/auth-fix/tf/a.md',
            exists: true,
            bytes: 12,
            writtenAfterSpawn: true,
          },
        ],
      );
      const parsed = parseLaneEnvelope(envelope.text);
      expect(parsed).toMatchObject({
        agentId: CHILD,
        cli: 'ptah-session',
        completedAt: Date.parse(SETTLED),
        deliverableChecks: [
          {
            declared: '/wt/auth-fix/tf/a.md',
            state: 'written',
            candidates: ['/wt/auth-fix/tf/a.md'],
          },
        ],
      });
    });

    it('tells the parent to check a deliverable found outside the task folder by hand', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({ deliverables: ['/wt/auth-fix/a.md'] }),
        settle(),
        [
          {
            path: '/wt/auth-fix/a.md',
            exists: true,
            bytes: 5,
            writtenAfterSpawn: true,
            foundOutsideTaskFolder: true,
          },
        ],
      );
      expect(envelope.verdict).toBe('unverified');
      expect(envelope.text).toContain('found only outside the task folder');
      expect(envelope.text).not.toContain('no deliverables were declared');
    });

    it('escapes attribute values', () => {
      const envelope = buildSessionChildCompletionEnvelope(
        subject({ label: 'a"b<c>' }),
        settle(),
        [],
      );

      expect(envelope.text).toContain('agent="a&quot;b&lt;c&gt;"');
    });
  });
});

// TASK_2026_857 phase A review F1/F2: host review capture reads only a
// delivered review run's own files, by absolute path, inside the lane roots.
describe('LaneCompletionNotifier review capture', () => {
  let dir: string;

  beforeEach(() => {
    jest.useRealTimers();
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'review-capture-')));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function captureHarness(mtime = Date.parse(COMPLETED_AT)) {
    const fileSystem: Pick<
      IFileSystemProvider,
      'exists' | 'stat' | 'readFile'
    > = {
      exists: jest.fn(async (path: string) => existsSync(path)),
      stat: jest.fn(async (path: string) => ({
        type: FileType.File,
        ctime: mtime,
        mtime,
        size: statSync(path).size,
      })),
      readFile: jest.fn(async (path: string) => readFileSync(path, 'utf8')),
    };
    const captureReview = jest.fn(async () => ({
      ok: true as const,
      state: 'applied' as const,
      runId: 'lane:target',
    }));
    const notifier = new LaneCompletionNotifier(
      createLogger(),
      // The capture path uses only these three methods.
      fileSystem as IFileSystemProvider,
      null,
      () => ({ recordLaneCompletion: jest.fn(), captureReview }),
    );
    return { notifier, captureReview };
  }

  /** Real file I/O settles on the thread pool, so poll briefly for it. */
  async function flushCapture(until?: () => boolean): Promise<void> {
    if (!until) {
      for (let i = 0; i < 5; i += 1)
        await new Promise<void>((done) => setImmediate(done));
      return;
    }
    for (let i = 0; i < 400 && !until(); i += 1)
      await new Promise<void>((done) => setTimeout(done, 5));
  }

  function reviewInfo(
    overrides: Partial<AgentProcessInfo> = {},
  ): AgentProcessInfo {
    return createInfo({
      workingDirectory: dir,
      role: 'code-logic-reviewer',
      deliverables: [join(dir, 'review.md')],
      ...overrides,
    });
  }

  it('captures a delivered review from an absolute deliverable path', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    await h.notifier.signal(reviewInfo());
    await flushCapture(() => h.captureReview.mock.calls.length > 0);
    expect(h.captureReview).toHaveBeenCalledWith({
      reviewerRunId: `${AGENT_ID}:${COMPLETED_AT}`,
      text: 'Reviewed-Run: agent-x\nVerdict: REVISE',
    });
  });

  it('does not capture a review file found only in the shared working directory', async () => {
    // Another lane in the same directory wrote review.md; this lane wrote none.
    mkdirSync(join(dir, 'tasks', 'T1'), { recursive: true });
    writeFileSync(join(dir, 'review.md'), 'Reviewed-Run: other\nVerdict: OK');
    const h = captureHarness();
    const delivery = await h.notifier.signal(
      reviewInfo({ taskFolder: 'tasks/T1', deliverables: ['review.md'] }),
    );
    expect(delivery.signal?.verdict).toBe('unverified');
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });

  it('captures a review file written in the task folder', async () => {
    mkdirSync(join(dir, 'tasks', 'T1'), { recursive: true });
    writeFileSync(
      join(dir, 'tasks', 'T1', 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    await h.notifier.signal(
      reviewInfo({ taskFolder: 'tasks/T1', deliverables: ['review.md'] }),
    );
    await flushCapture(() => h.captureReview.mock.calls.length > 0);
    expect(h.captureReview).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'Reviewed-Run: agent-x\nVerdict: REVISE',
      }),
    );
  });

  it('does not capture a failed review run', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    await h.notifier.signal(reviewInfo({ status: 'failed', exitCode: 1 }));
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });

  it('does not capture a review run the caller stopped (partial file)', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    const delivery = await h.notifier.signal(reviewInfo({ status: 'stopped' }));
    expect(delivery.signal?.verdict).toBe('stopped');
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });

  it('does not capture a review file older than the run', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness(Date.parse(STARTED_AT) - 60_000);
    await h.notifier.signal(reviewInfo());
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });

  it('does not capture a run whose verdict is no-deliverable', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    await h.notifier.signal(
      reviewInfo({
        deliverables: [join(dir, 'review.md'), join(dir, 'missing.md')],
      }),
    );
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });

  it('does not capture a lane whose kind is not review', async () => {
    writeFileSync(
      join(dir, 'review.md'),
      'Reviewed-Run: agent-x\nVerdict: REVISE',
    );
    const h = captureHarness();
    await h.notifier.signal(
      reviewInfo({ role: 'code-logic-reviewer', taskKind: 'implement' }),
    );
    await flushCapture();
    expect(h.captureReview).not.toHaveBeenCalled();
  });
});

describe('LaneCompletionNotifier.notifyActionNotice', () => {
  const PAUSE = {
    actor: 'ptah-budget',
    action: 'paused',
    reason: 'weighted-budget',
    nextStep: 'write-notes-and-return',
  } as const;
  const RUNNING = {
    status: 'running',
    completedAt: undefined,
    exitCode: undefined,
  } as const;

  function withDrainer(
    h: Harness,
    enqueue: jest.Mock = jest.fn().mockResolvedValue({ id: 'saved' }),
  ): { notifier: LaneCompletionNotifier; enqueue: jest.Mock } {
    const adapter = {
      isSessionActive: h.isSessionActive,
      sendMessageToSession: h.sendMessageToSession,
    } as never;
    const store = new ParentEnvelopeStoreService(
      h.logger,
      new FakeStateStorage(),
    );
    const drainer = new ParentDeliveryDrainerService(
      h.logger,
      store,
      adapter,
      null,
      null,
    );
    jest.spyOn(drainer, 'enqueue').mockImplementation(enqueue);
    const notifier = new LaneCompletionNotifier(
      h.logger,
      { exists: h.exists, stat: h.stat } as never,
      adapter,
      () => null,
      drainer,
    );
    return { notifier, enqueue };
  }

  it('enqueues one report envelope through the drainer and dedupes by action and reason', async () => {
    const h = createHarness();
    const { notifier, enqueue } = withDrainer(h);
    const info = createInfo(RUNNING);

    await expect(
      notifier.notifyActionNotice(info, PAUSE, 'Paused text'),
    ).resolves.toBe('queued');
    await expect(
      notifier.notifyActionNotice(info, PAUSE, 'Paused text'),
    ).resolves.toBe('duplicate');

    const key = `${AGENT_ID}:notice:paused:weighted-budget`;
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0]?.[0]).toMatchObject({
      id: `lane-delivery:${key}`,
      dedupeKey: key,
      agentId: AGENT_ID,
      parentSessionId: PARENT,
      kind: 'report',
      body: 'Paused text',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();

    await expect(
      notifier.notifyActionNotice(
        info,
        { ...PAUSE, reason: 'duration' },
        'Duration text',
      ),
    ).resolves.toBe('queued');
    expect(enqueue).toHaveBeenCalledTimes(2);
  });

  it('logs only and returns no-parent without a parent session', async () => {
    const h = createHarness();
    const { notifier, enqueue } = withDrainer(h);

    const result = await notifier.notifyActionNotice(
      createInfo({ ...RUNNING, parentSessionId: undefined }),
      PAUSE,
      'x',
    );

    expect(result).toBe('no-parent');
    expect(enqueue).not.toHaveBeenCalled();
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.logger.info).toHaveBeenCalledWith(
      '[LaneCompletionNotifier] Lane notice has no parent',
      expect.objectContaining({
        agentId: AGENT_ID,
        action: 'paused',
        reason: 'weighted-budget',
      }),
    );
  });

  it('falls back to sendMessageToSession without a drainer', async () => {
    const h = createHarness();

    await expect(
      h.notifier.notifyActionNotice(createInfo(RUNNING), PAUSE, 'Direct text'),
    ).resolves.toBe('delivered');

    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.sendMessageToSession.mock.calls[0]?.[0]).toBe(PARENT);
    expect(h.sendMessageToSession.mock.calls[0]?.[1]).toBe('Direct text');
    expect(h.sendMessageToSession.mock.calls[0]?.[2]).toMatchObject({
      origin: { kind: 'peer', from: `ptah-agent:${AGENT_ID}` },
    });
  });

  it('forgets the key after a failed direct send so a later notice retries', async () => {
    const h = createHarness({
      sendImpl: () => Promise.reject(new Error('offline')),
    });
    const info = createInfo(RUNNING);

    await expect(h.notifier.notifyActionNotice(info, PAUSE, 'x')).resolves.toBe(
      'failed',
    );
    expect(h.logger.error).toHaveBeenCalledWith(
      '[LaneCompletionNotifier] Lane notice delivery failed',
      expect.any(Error),
    );

    h.sendMessageToSession.mockResolvedValueOnce(undefined);
    await expect(h.notifier.notifyActionNotice(info, PAUSE, 'x')).resolves.toBe(
      'delivered',
    );
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(2);
  });

  it('fails and retries when the parent is inactive or the drainer refuses', async () => {
    const inactive = createHarness({ sessionActive: false });
    await expect(
      inactive.notifier.notifyActionNotice(createInfo(RUNNING), PAUSE, 'x'),
    ).resolves.toBe('failed');
    expect(inactive.sendMessageToSession).not.toHaveBeenCalled();

    const h = createHarness();
    const enqueue = jest
      .fn()
      .mockResolvedValueOnce({ refused: 'capacity' })
      .mockResolvedValueOnce({ id: 'saved' });
    const { notifier } = withDrainer(h, enqueue);
    const info = createInfo(RUNNING);
    await expect(notifier.notifyActionNotice(info, PAUSE, 'x')).resolves.toBe(
      'failed',
    );
    await expect(notifier.notifyActionNotice(info, PAUSE, 'x')).resolves.toBe(
      'queued',
    );
    expect(enqueue).toHaveBeenCalledTimes(2);
  });
});
