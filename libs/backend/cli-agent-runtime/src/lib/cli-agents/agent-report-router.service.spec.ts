/**
 * `AgentReportRouter` — child → parent delivery with limits (TASK_2026_402).
 *
 * The property every test here defends: the router NEVER reports a delivery it
 * did not make. A refusal carries a named reason, writes no tile segment, and
 * consumes no burst budget.
 */
import 'reflect-metadata';

import { SessionAdmissionRefusedError } from '@ptah-extension/agent-sdk';
import { AgentProcessInfo, CliOutputSegment } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { AgentProcessManager } from './agent-process-manager.service';
import { AgentReportCoalescer } from './agent-report-coalescer';
import {
  AGENT_REPORT_BURST_LIMIT,
  AGENT_REPORT_BURST_WINDOW_MS,
  AGENT_REPORT_HISTORY_SIZE,
  AgentReportRouter,
  MAX_AGENT_REPORT_LENGTH,
  type AgentReportInput,
} from './agent-report-router.service';
import {
  SessionChildRegistry,
  type SessionChildRecord,
} from '../session-children/session-child.registry';
import {
  SessionHandoffAckStore,
  type HandoffAckRecord,
} from '../session-children/session-handoff-ack.store';
import { ParentEnvelopeStoreService } from './parent-delivery/parent-envelope-store.service';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import {
  PARENT_ENVELOPE_INDEX_KEY,
  type ParentSessionOwner,
} from './parent-delivery/parent-envelope.schema';
import { FakeStateStorage } from './parent-delivery/__fixtures__/fake-state-storage';
import { LaneCompletionNotifier } from './lane-completion-notifier.service';
import { ChildNoticeLedger } from './child-notice-ledger';

const PARENT = '11111111-2222-4333-8444-555555555555';
const AGENT_ID = 'agent-abc';

function createLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

function createInfo(overrides: Partial<AgentProcessInfo> = {}) {
  return {
    agentId: AGENT_ID,
    cli: 'codex',
    task: 'do a thing',
    workingDirectory: '/ws',
    status: 'running',
    startedAt: new Date().toISOString(),
    parentSessionId: PARENT,
    displayName: 'Codex CLI',
    ...overrides,
  } as unknown as AgentProcessInfo;
}

interface Harness {
  router: AgentReportRouter;
  logger: jest.Mocked<Logger>;
  findAgentInfo: jest.Mock;
  recordAgentNote: jest.Mock<void, [string, CliOutputSegment]>;
  markReportDelivered: jest.Mock<void, [string]>;
  markReportAttempt: jest.Mock<void, [string, boolean]>;
  isSessionActive: jest.Mock;
  sendMessageToSession: jest.Mock;
}

function createHarness(
  options: {
    info?: AgentProcessInfo | undefined;
    sessionActive?: boolean;
    withAdapter?: boolean;
    sendImpl?: () => Promise<void>;
  } = {},
): Harness {
  const logger = createLogger();
  const findAgentInfo = jest.fn(() => options.info ?? createInfo());
  const recordAgentNote = jest.fn();
  const markReportDelivered = jest.fn();
  const markReportAttempt = jest.fn();
  const manager = {
    findAgentInfo,
    recordAgentNote,
    markReportDelivered,
    markReportAttempt,
  } as unknown as AgentProcessManager;

  const isSessionActive = jest.fn(() => options.sessionActive !== false);
  const sendMessageToSession = jest.fn(
    options.sendImpl ?? (() => Promise.resolve()),
  );
  const adapter =
    options.withAdapter === false
      ? null
      : ({ isSessionActive, sendMessageToSession } as never);

  return {
    router: new AgentReportRouter(logger, manager, adapter),
    logger,
    findAgentInfo,
    recordAgentNote,
    markReportDelivered,
    markReportAttempt,
    isSessionActive,
    sendMessageToSession,
  };
}

describe('AgentReportRouter.deliver', () => {
  it('records a failed lane report without retaining its message', async () => {
    const h = createHarness({
      sendImpl: async () => {
        throw new Error('send failed');
      },
    });
    const result = await h.router.deliver({
      agentId: AGENT_ID,
      message: 'private report',
    });
    expect(result.delivered).toBe(false);
    expect(h.markReportAttempt).toHaveBeenCalledWith(AGENT_ID, true);
  });
  it('holds only final reports and keeps the tile truthful until delivery', async () => {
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
    const manager = {
      findAgentInfo: h.findAgentInfo,
      recordAgentNote: h.recordAgentNote,
      markReportDelivered: h.markReportDelivered,
    } as never;
    const coalescer = new AgentReportCoalescer();
    const router = new AgentReportRouter(
      h.logger,
      manager,
      adapter,
      null,
      drainer,
      coalescer,
    );
    const held = await router.deliver({
      agentId: AGENT_ID,
      message: 'finished',
      final: true,
    });
    expect(held).toMatchObject({
      delivered: false,
      pending: true,
      reason: 'held-for-completion',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.markReportDelivered).not.toHaveBeenCalled();
    const urgent = await router.deliver({
      agentId: AGENT_ID,
      message: 'Need a decision',
    });
    // It goes at once, but not before the held report.
    expect(urgent).toMatchObject({ delivered: false, pending: true });
    expect(urgent.reason).toBeUndefined();
    await coalescer.dispose();
    await drainer.drain(PARENT);
    expect(h.sendMessageToSession.mock.calls.map((call) => call[1])).toEqual([
      expect.stringContaining('finished'),
      expect.stringContaining('Need a decision'),
    ]);
    expect(h.markReportDelivered).toHaveBeenCalledTimes(2);
    drainer.dispose();
  });

  it('refuses an identical final report without flushing the held one', async () => {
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
    const manager = {
      findAgentInfo: h.findAgentInfo,
      recordAgentNote: h.recordAgentNote,
      markReportDelivered: h.markReportDelivered,
    } as never;
    const coalescer = new AgentReportCoalescer();
    const router = new AgentReportRouter(
      h.logger,
      manager,
      adapter,
      null,
      drainer,
      coalescer,
    );
    try {
      await router.deliver({
        agentId: AGENT_ID,
        message: 'closing',
        final: true,
      });
      const repeat = await router.deliver({
        agentId: AGENT_ID,
        message: 'closing',
        final: true,
      });
      expect(repeat).toMatchObject({
        delivered: false,
        reason: 'duplicate-report',
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(coalescer.pending(AGENT_ID)).toMatchObject([
        { message: 'closing' },
      ]);
    } finally {
      (await coalescer.claim(AGENT_ID, 1))?.accept();
      drainer.dispose();
    }
  });

  it('delivers a held report standalone when its window expires', async () => {
    jest.useFakeTimers();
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
    const manager = {
      findAgentInfo: h.findAgentInfo,
      recordAgentNote: h.recordAgentNote,
      markReportDelivered: h.markReportDelivered,
    } as never;
    const coalescer = new AgentReportCoalescer();
    const router = new AgentReportRouter(
      h.logger,
      manager,
      adapter,
      null,
      drainer,
      coalescer,
    );
    try {
      await router.deliver({
        agentId: AGENT_ID,
        message: 'closing',
        final: true,
      });
      await jest.advanceTimersByTimeAsync(120_000);
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.markReportDelivered).toHaveBeenCalledTimes(1);
    } finally {
      drainer.dispose();
      jest.useRealTimers();
    }
  });

  it('does not infer completion from report prose', async () => {
    const h = createHarness();
    await h.router.deliver({
      agentId: AGENT_ID,
      message: 'Progress: wrote a draft',
    });
    await h.router.deliver({
      agentId: AGENT_ID,
      message: 'Completed step 2 of 5',
    });
    expect(h.markReportDelivered).toHaveBeenNthCalledWith(1, AGENT_ID);
    expect(h.markReportDelivered).toHaveBeenNthCalledWith(2, AGENT_ID);
  });
  it('queues a tab-id report and delivers it after session resolution', async () => {
    const h = createHarness({ info: createInfo({ parentSessionId: 'tab-1' }) });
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
    const manager = {
      findAgentInfo: h.findAgentInfo,
      recordAgentNote: h.recordAgentNote,
      markReportDelivered: h.markReportDelivered,
    } as never;
    const router = new AgentReportRouter(
      h.logger,
      manager,
      adapter,
      null,
      drainer,
    );
    const pending = await router.deliver({
      agentId: AGENT_ID,
      message: 'progress',
    });
    expect(pending).toMatchObject({
      delivered: false,
      recorded: true,
      pending: true,
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    await drainer.resolveParentSessionId('tab-1', PARENT);
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('limits attempted reports while the parent remains inactive', async () => {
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
    const manager = {
      findAgentInfo: h.findAgentInfo,
      recordAgentNote: h.recordAgentNote,
      markReportDelivered: h.markReportDelivered,
    } as never;
    const router = new AgentReportRouter(
      h.logger,
      manager,
      adapter,
      null,
      drainer,
    );
    for (let i = 0; i < AGENT_REPORT_BURST_LIMIT; i++)
      expect(
        (await router.deliver({ agentId: AGENT_ID, message: `report ${i}` }))
          .pending,
      ).toBe(true);
    expect(
      await router.deliver({ agentId: AGENT_ID, message: 'overflow' }),
    ).toMatchObject({ delivered: false, reason: 'rate-limited' });
  });

  describe('durable parent inbox refusals', () => {
    async function durableRouter(h: Harness, storage: FakeStateStorage) {
      const store = new ParentEnvelopeStoreService(h.logger, storage);
      await store.ready;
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
      const manager = {
        findAgentInfo: h.findAgentInfo,
        recordAgentNote: h.recordAgentNote,
        markReportDelivered: h.markReportDelivered,
      } as never;
      return {
        store,
        drainer,
        router: new AgentReportRouter(
          h.logger,
          manager,
          adapter,
          null,
          drainer,
        ),
      };
    }

    it('maps a failed persist to storage-unavailable and lets the lane report again', async () => {
      const h = createHarness();
      const storage = new FakeStateStorage();
      const { router, drainer } = await durableRouter(h, storage);
      storage.failWrites = () => true;
      expect(
        await router.deliver({ agentId: AGENT_ID, message: 'progress' }),
      ).toEqual({ delivered: false, reason: 'storage-unavailable' });
      storage.failWrites = () => false;
      expect(
        await router.deliver({ agentId: AGENT_ID, message: 'progress' }),
      ).toMatchObject({ delivered: true, recorded: true });
      drainer.dispose();
    });

    it('maps a frozen parent to parent-session-deleted', async () => {
      const h = createHarness();
      const { router, store, drainer } = await durableRouter(
        h,
        new FakeStateStorage(),
      );
      await store.markIntent(PARENT);
      expect(
        await router.deliver({ agentId: AGENT_ID, message: 'progress' }),
      ).toEqual({ delivered: false, reason: 'parent-session-deleted' });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      drainer.dispose();
    });

    it('maps a full parent inbox to parent-inbox-full', async () => {
      const h = createHarness({ sessionActive: false });
      const { router, store, drainer } = await durableRouter(
        h,
        new FakeStateStorage(),
      );
      for (let n = 0; n < 64; n++)
        await store.enqueue({
          id: `lane-delivery:report:other:${n}:h`,
          dedupeKey: `report:other:${n}:h`,
          agentId: 'other',
          parentSessionId: PARENT,
          kind: 'report',
          body: 'b',
          createdAt: n,
        });
      expect(
        await router.deliver({ agentId: AGENT_ID, message: 'progress' }),
      ).toEqual({ delivered: false, reason: 'parent-inbox-full' });
      drainer.dispose();
    });
  });
  describe('the happy path', () => {
    it('sends exactly one turn with the peer origin and writes exactly one tile segment', async () => {
      const h = createHarness();

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'blocked on a missing credential',
        summary: 'blocked',
      });

      expect(result).toEqual({ delivered: true, parentSessionId: PARENT });
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      const [sessionId, content, opts] = h.sendMessageToSession.mock.calls[0];
      expect(sessionId).toBe(PARENT);
      expect(content).toContain(`<agent-report agent-id="${AGENT_ID}"`);
      expect(content).toContain('cli="codex"');
      expect(content).toContain('blocked on a missing credential');
      expect(content.endsWith('</agent-report>')).toBe(true);
      expect(opts.origin).toEqual({
        kind: 'peer',
        from: `ptah-agent:${AGENT_ID}`,
        name: 'codex · Codex CLI',
      });

      expect(h.recordAgentNote).toHaveBeenCalledTimes(1);
      // Counted for the completion signal's `reportsDelivered`, and only on a
      // delivery (TASK_2026_515).
      expect(h.markReportDelivered).toHaveBeenCalledTimes(1);
      expect(h.markReportDelivered).toHaveBeenCalledWith(AGENT_ID);
      const [notedAgentId, segment] = h.recordAgentNote.mock.calls[0];
      expect(notedAgentId).toBe(AGENT_ID);
      expect(segment.type).toBe('info');
      expect(segment.content).toContain('blocked');
    });

    it('escapes quotes in the envelope attributes so the shape cannot be rewritten', async () => {
      const h = createHarness({
        info: createInfo({ ptahCliName: 'a "quoted" & <angled> name' }),
      });

      await h.router.deliver({ agentId: AGENT_ID, message: 'hi' });

      const content = h.sendMessageToSession.mock.calls[0][1] as string;
      expect(content).toContain(
        'agent="a &quot;quoted&quot; &amp; &lt;angled&gt; name"',
      );
    });

    it('renders the body once when the summary equals the message (TASK_2026_466 defect 3)', async () => {
      const h = createHarness();

      await h.router.deliver({
        agentId: AGENT_ID,
        message: 'STEP2: done',
        summary: 'STEP2: done',
      });

      const content = h.sendMessageToSession.mock.calls[0][1] as string;
      expect(content).toBe(
        `<agent-report agent-id="${AGENT_ID}" agent="Codex CLI" cli="codex">\n` +
          'STEP2: done\n' +
          '</agent-report>',
      );
    });

    it('renders the body once when the summary differs from the message only by whitespace', async () => {
      const h = createHarness();

      await h.router.deliver({
        agentId: AGENT_ID,
        message: 'STEP2: done',
        summary: '  STEP2: done  ',
      });

      const content = h.sendMessageToSession.mock.calls[0][1] as string;
      expect(content).toBe(
        `<agent-report agent-id="${AGENT_ID}" agent="Codex CLI" cli="codex">\n` +
          'STEP2: done\n' +
          '</agent-report>',
      );
    });

    it('renders both the summary and the message when they differ (TASK_2026_466 defect 3)', async () => {
      const h = createHarness();

      await h.router.deliver({
        agentId: AGENT_ID,
        message: 'codex received the queued message',
        summary: 'Queued message delivered',
      });

      const content = h.sendMessageToSession.mock.calls[0][1] as string;
      expect(content).toBe(
        `<agent-report agent-id="${AGENT_ID}" agent="Codex CLI" cli="codex">\n` +
          'Queued message delivered\n\n' +
          'codex received the queued message\n' +
          '</agent-report>',
      );
    });
  });

  describe('refusals', () => {
    it('refuses an empty agent id as unattributed-caller', async () => {
      const h = createHarness();

      const result = await h.router.deliver({ agentId: '', message: 'hi' });

      expect(result).toEqual({
        delivered: false,
        reason: 'unattributed-caller',
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.recordAgentNote).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalled();
    });

    it('refuses an unknown agent id as unattributed-caller', async () => {
      const h = createHarness();
      h.findAgentInfo.mockReturnValue(undefined);

      const result = await h.router.deliver({
        agentId: 'ghost',
        message: 'hi',
      });

      expect(result.reason).toBe('unattributed-caller');
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('refuses when no parent was recorded at spawn', async () => {
      const h = createHarness({
        info: createInfo({ parentSessionId: undefined }),
      });

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x',
      });

      expect(result).toEqual({
        delivered: false,
        reason: 'no-parent-recorded',
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('refuses when the recorded parent never resolved to a real session id', async () => {
      // A tab id, not a session uuid: `resolveParentSessionId` never backfilled
      // it, so there is nothing to deliver into.
      const h = createHarness({
        info: createInfo({ parentSessionId: 'tab-7' }),
      });

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x',
      });

      expect(result.reason).toBe('no-parent-recorded');
    });

    it('refuses when the parent session is no longer active', async () => {
      const h = createHarness({ sessionActive: false });

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x',
      });

      expect(result).toEqual({
        delivered: false,
        reason: 'parent-session-not-active',
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.recordAgentNote).not.toHaveBeenCalled();
    });

    it('refuses a body over the size cap without consulting session state', async () => {
      const h = createHarness();

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x'.repeat(MAX_AGENT_REPORT_LENGTH + 1),
      });

      expect(result).toEqual({ delivered: false, reason: 'report-too-large' });
      expect(h.isSessionActive).not.toHaveBeenCalled();
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
    });

    it('accepts a body exactly at the cap', async () => {
      const h = createHarness();

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x'.repeat(MAX_AGENT_REPORT_LENGTH),
      });

      expect(result.delivered).toBe(true);
    });

    it('refuses once the burst limit is reached, and lets the window clear it', async () => {
      jest.useFakeTimers().setSystemTime(new Date('2026-09-12T00:00:00Z'));
      try {
        const h = createHarness();

        for (let i = 0; i < AGENT_REPORT_BURST_LIMIT; i++) {
          const ok = await h.router.deliver({
            agentId: AGENT_ID,
            // Distinct bodies so the repeat suppressor is not what refuses.
            message: `report ${i}`,
          });
          expect(ok.delivered).toBe(true);
        }

        const refused = await h.router.deliver({
          agentId: AGENT_ID,
          message: 'one too many',
        });
        expect(refused).toEqual({ delivered: false, reason: 'rate-limited' });
        expect(h.sendMessageToSession).toHaveBeenCalledTimes(
          AGENT_REPORT_BURST_LIMIT,
        );

        jest.setSystemTime(Date.now() + AGENT_REPORT_BURST_WINDOW_MS + 1);
        const after = await h.router.deliver({
          agentId: AGENT_ID,
          message: 'one too many',
        });
        expect(after.delivered).toBe(true);
      } finally {
        jest.useRealTimers();
      }
    });

    it('counts deliveries beyond the body ring, so the limit is not silently capped', async () => {
      // Regression: the burst counter and the identical-repeat ring were ONE
      // list bounded by AGENT_REPORT_HISTORY_SIZE, so any burst limit above
      // that size could never fire. With the measured limit of 30 against an
      // 8-entry ring, that bug is the difference between a rate limit and no
      // rate limit at all.
      expect(AGENT_REPORT_BURST_LIMIT).toBeGreaterThan(
        AGENT_REPORT_HISTORY_SIZE,
      );
      const h = createHarness();

      for (let i = 0; i < AGENT_REPORT_HISTORY_SIZE + 2; i++) {
        const ok = await h.router.deliver({
          agentId: AGENT_ID,
          message: `report ${i}`,
        });
        expect(ok.delivered).toBe(true);
      }
      // Every one of them still counts against the burst budget.
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(
        AGENT_REPORT_HISTORY_SIZE + 2,
      );
    });

    it('suppresses a byte-identical repeat', async () => {
      const h = createHarness();

      expect(
        (await h.router.deliver({ agentId: AGENT_ID, message: 'same' }))
          .delivered,
      ).toBe(true);
      const second = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'same',
      });

      expect(second).toEqual({ delivered: false, reason: 'duplicate-report' });
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(h.recordAgentNote).toHaveBeenCalledTimes(1);
    });

    it('keys the limits per agent, so one child cannot starve another', async () => {
      const h = createHarness();
      h.findAgentInfo.mockImplementation((id: string) =>
        createInfo({ agentId: id as AgentProcessInfo['agentId'] }),
      );

      expect(
        (await h.router.deliver({ agentId: 'agent-a', message: 'same' }))
          .delivered,
      ).toBe(true);
      expect(
        (await h.router.deliver({ agentId: 'agent-b', message: 'same' }))
          .delivered,
      ).toBe(true);
    });

    it('refuses with chat-runtime-unavailable when no agent adapter is registered', async () => {
      const h = createHarness({ withAdapter: false });

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x',
      });

      expect(result).toEqual({
        delivered: false,
        reason: 'chat-runtime-unavailable',
      });
      expect(h.recordAgentNote).not.toHaveBeenCalled();
    });

    it('reports delivery-failed and writes no tile note when the injection throws', async () => {
      const h = createHarness({
        sendImpl: () => Promise.reject(new Error('session closed mid-send')),
      });

      const result = await h.router.deliver({
        agentId: AGENT_ID,
        message: 'x',
      });

      expect(result).toEqual({ delivered: false, reason: 'delivery-failed' });
      expect(h.recordAgentNote).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[AgentReportRouter] Report refused',
        expect.objectContaining({
          reason: 'delivery-failed',
          detail: 'parent-send-failed',
        }),
      );
    });

    it('does not spend burst budget on a refused call', async () => {
      const h = createHarness({ sessionActive: false });

      for (let i = 0; i < AGENT_REPORT_BURST_LIMIT + 3; i++) {
        const r = await h.router.deliver({
          agentId: AGENT_ID,
          message: `n ${i}`,
        });
        expect(r.reason).toBe('parent-session-not-active');
      }

      h.isSessionActive.mockReturnValue(true);
      const ok = await h.router.deliver({ agentId: AGENT_ID, message: 'now' });
      expect(ok.delivered).toBe(true);
    });
  });
});

/*
 * Child chat sessions started with `ptah_session_start` (TASK_2026_584).
 */
describe('AgentReportRouter.deliver — session child', () => {
  const CHILD = 'aaaaaaaa-2222-4333-8444-555555555555';
  const CHILD_SDK = 'bbbbbbbb-2222-4333-8444-555555555555';
  const PARENT_SDK = 'cccccccc-2222-4333-8444-555555555555';

  function createSessionHarness(
    options: {
      activeIds?: readonly string[];
      sendImpl?: () => Promise<void>;
      withRegistry?: boolean;
      handoffBinding?: { successorTabId: string; successorSdkId: string };
      findBySuccessor?: jest.Mock;
      /** Session lifecycle records: tab id → SDK session id. */
      lifecycleSessions?: Readonly<Record<string, string>>;
    } = {},
  ) {
    const logger = createLogger();
    const manager = {
      findAgentInfo: jest.fn(),
      recordAgentNote: jest.fn(),
      markReportDelivered: jest.fn(),
    } as unknown as AgentProcessManager;
    const active = new Set(options.activeIds ?? [PARENT]);
    const isSessionActive: jest.Mock = jest.fn((id: string) => active.has(id));
    const sendMessageToSession: jest.Mock = jest.fn(
      options.sendImpl ?? (() => Promise.resolve()),
    );
    const registry = new SessionChildRegistry();
    const reservation = registry.reserveSlot(3);
    if (!reservation) throw new Error('expected a slot');
    registry.add(
      {
        childSessionId: CHILD,
        sdkSessionId: CHILD_SDK,
        parentSessionId: PARENT,
        parentSdkSessionId: PARENT_SDK,
        label: 'auth-fix',
        task: 'fix auth',
        branch: 'feat/auth-fix',
        baseRef: 'abc',
        workspaceRoot: '/ws',
        worktreePath: '/ws-wt/auth-fix',
        deliverables: [],
        subagentPtahTools: 'available',
        startedAt: '2026-10-01T10:00:00.000Z',
        turnsSettled: 0,
        reportsDelivered: 0,
        reportsRefused: 0,
      },
      reservation,
    );
    const router = new AgentReportRouter(
      logger,
      manager,
      { isSessionActive, sendMessageToSession } as never,
      options.withRegistry === false ? null : registry,
      null,
      null,
      options.findBySuccessor
        ? ({
            findBySuccessor: options.findBySuccessor,
            records: jest.fn().mockResolvedValue([]),
          } as never)
        : options.handoffBinding
          ? ({
              findBySuccessor: jest.fn().mockResolvedValue({
                ...options.handoffBinding,
                state: 'recorded',
              }),
              records: jest.fn().mockResolvedValue([]),
            } as never)
          : null,
      options.lifecycleSessions
        ? ({
            find: jest.fn((id: string) => {
              const realSessionId = options.lifecycleSessions?.[id];
              return realSessionId ? { tabId: id, realSessionId } : undefined;
            }),
          } as never)
        : null,
    );
    return {
      router,
      logger,
      registry,
      manager,
      active,
      isSessionActive,
      sendMessageToSession,
    };
  }

  it('delivers into the recorded parent tab with the ptah-session envelope and origin', async () => {
    const h = createSessionHarness();

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'tests pass, opening the PR draft',
      summary: 'tests pass',
    });

    expect(result).toEqual({ delivered: true, parentSessionId: PARENT });
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
    const [sessionId, content, opts] = h.sendMessageToSession.mock.calls[0];
    expect(sessionId).toBe(PARENT);
    expect(content).toBe(
      `<agent-report agent-id="${CHILD}" agent="auth-fix" cli="ptah-session">\n` +
        'tests pass\n\ntests pass, opening the PR draft\n</agent-report>',
    );
    expect(opts.origin).toEqual({
      kind: 'peer',
      from: `ptah-session:${CHILD}`,
      name: 'session · auth-fix',
    });
    expect(h.registry.get(CHILD)?.reportsDelivered).toBe(1);
    // A session child has no agent tile; the process manager is not touched.
    expect(h.manager.recordAgentNote).not.toHaveBeenCalled();
    expect(h.manager.markReportDelivered).not.toHaveBeenCalled();
  });

  it('delivers a report addressed to a predecessor to its kept successor', async () => {
    const h = createSessionHarness({ activeIds: [PARENT_SDK] });
    const storage = new FakeStateStorage();
    const handoffs = new SessionHandoffAckStore(storage);
    await handoffs.record({
      predecessorTabId: PARENT,
      predecessorSdkId: null,
      successorTabId: PARENT_SDK,
      successorSdkId: null,
      workspaceRoot: '/ws',
      handoffPath: '/ws/HANDOFF.md',
      state: 'recorded',
    });
    const router = new AgentReportRouter(
      h.logger,
      h.manager,
      {
        isSessionActive: h.isSessionActive,
        sendMessageToSession: h.sendMessageToSession,
      } as never,
      h.registry,
      null,
      null,
      new SessionHandoffAckStore(storage),
    );
    expect(
      await router.deliver({ childSessionId: CHILD, message: 'done' }),
    ).toMatchObject({ delivered: true, parentSessionId: PARENT_SDK });
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      PARENT_SDK,
      expect.any(String),
      expect.any(Object),
    );
  });
  it('delivers an adopted child report to the active successor tab', async () => {
    const successor = 'dddddddd-2222-4333-8444-555555555555';
    const successorSdk = 'eeeeeeee-2222-4333-8444-555555555555';
    const h = createSessionHarness({ activeIds: [successor, successorSdk] });
    h.registry.reparent(CHILD, successor, successorSdk);
    const result = await h.router.deliver({
      childSessionId: CHILD_SDK,
      message: 'adopted report',
    });
    expect(result).toEqual({ delivered: true, parentSessionId: successor });
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      successor,
      expect.any(String),
      expect.any(Object),
    );
  });

  it('delivers to the active SDK id only when the handoff binds it to the owner tab', async () => {
    const successor = 'dddddddd-2222-4333-8444-555555555555';
    const successorSdk = 'eeeeeeee-2222-4333-8444-555555555555';
    const h = createSessionHarness({
      activeIds: [successorSdk],
      handoffBinding: {
        successorTabId: successor,
        successorSdkId: successorSdk,
      },
    });
    h.registry.reparent(CHILD, successor, successorSdk);
    expect(
      await h.router.deliver({
        childSessionId: CHILD_SDK,
        message: 'adopted report',
      }),
    ).toEqual({ delivered: true, parentSessionId: successorSdk });
    expect(h.sendMessageToSession).toHaveBeenCalledWith(
      successorSdk,
      expect.any(String),
      expect.any(Object),
    );
    const mismatch = createSessionHarness({
      activeIds: [successorSdk],
      handoffBinding: { successorTabId: PARENT, successorSdkId: successorSdk },
    });
    mismatch.registry.reparent(CHILD, successor, successorSdk);
    expect(
      await mismatch.router.deliver({
        childSessionId: CHILD_SDK,
        message: 'report',
      }),
    ).toMatchObject({ delivered: false, reason: 'parent-session-not-active' });
  });

  it('does not reroute to the SDK id when the child is reparented during the binding lookup', async () => {
    const successor = 'dddddddd-2222-4333-8444-555555555555';
    const successorSdk = 'eeeeeeee-2222-4333-8444-555555555555';
    const next = 'ffffffff-2222-4333-8444-555555555555';
    const nextSdk = 'abababab-2222-4333-8444-555555555555';
    const findBySuccessor = jest.fn();
    const h = createSessionHarness({
      activeIds: [successorSdk],
      findBySuccessor,
    });
    h.registry.reparent(CHILD, successor, successorSdk);
    findBySuccessor.mockImplementation(async () => {
      h.registry.reparent(CHILD, next, nextSdk);
      // The former owner tab comes back to life during the lookup.
      h.active.add(successor);
      return {
        successorTabId: successor,
        successorSdkId: successorSdk,
        state: 'recorded',
      };
    });
    expect(
      await h.router.deliver({
        childSessionId: CHILD_SDK,
        message: 'raced report',
      }),
    ).toMatchObject({ delivered: false, reason: 'parent-session-not-active' });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('resolves a report sent under the child SDK id to the same child', async () => {
    const h = createSessionHarness();

    const result = await h.router.deliver({
      childSessionId: CHILD_SDK,
      message: 'hello',
    });

    expect(result.delivered).toBe(true);
    expect(h.sendMessageToSession.mock.calls[0][1]).toContain(
      `agent-id="${CHILD}"`,
    );
  });

  it('keeps an agent input with childSessionId: undefined on the agent path', async () => {
    const h = createSessionHarness();
    const info = createInfo();
    (h.manager.findAgentInfo as jest.Mock).mockReturnValue(info);

    const result = await h.router.deliver({
      agentId: AGENT_ID,
      childSessionId: undefined,
      message: 'from a lane',
    } as unknown as AgentReportInput);

    expect(result).toEqual({ delivered: true, parentSessionId: PARENT });
    expect(h.manager.findAgentInfo).toHaveBeenCalledWith(AGENT_ID);
    expect(h.sendMessageToSession.mock.calls[0][1]).toContain('cli="codex"');
    expect(h.registry.get(CHILD)?.reportsDelivered).toBe(0);
  });

  it('refuses an unknown child as unattributed-caller', async () => {
    const h = createSessionHarness();

    const result = await h.router.deliver({
      childSessionId: '12345678-2222-4333-8444-555555555555',
      message: 'hi',
    });

    expect(result).toEqual({ delivered: false, reason: 'unattributed-caller' });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('refuses every child report when no registry is present', async () => {
    const h = createSessionHarness({ withRegistry: false });

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'hi',
    });

    expect(result.reason).toBe('unattributed-caller');
  });

  it('refuses an over-size body before consulting the parent', async () => {
    const h = createSessionHarness();

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'x'.repeat(MAX_AGENT_REPORT_LENGTH + 1),
    });

    expect(result.reason).toBe('report-too-large');
    expect(h.isSessionActive).not.toHaveBeenCalled();
  });

  it('counts and does not queue a report while the parent is not live and no durable inbox exists', async () => {
    const h = createSessionHarness({ activeIds: [] });

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'long body\nsecond line',
    });

    expect(result).toEqual({
      delivered: false,
      reason: 'parent-session-not-active',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    const child = h.registry.get(CHILD);
    expect(child?.reportsRefused).toBe(1);
    expect(child?.lastRefusedReport).toBe('long body');
    expect(child?.reportsDelivered).toBe(0);

    // Nothing was queued: the parent coming back does not replay it.
    h.active.add(PARENT);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('does not reroute a session-child report to a live SDK id when its recorded parent is dead', async () => {
    const h = createSessionHarness({ activeIds: [PARENT_SDK] });

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'finished',
    });

    expect(result).toEqual({
      delivered: false,
      reason: 'parent-session-not-active',
    });
    expect(h.isSessionActive).toHaveBeenCalledWith(PARENT);
    expect(h.isSessionActive).not.toHaveBeenCalledWith(PARENT_SDK);
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.registry.get(CHILD)?.lastRefusedReport).toBe('finished');
  });

  it('records the given summary as the last refused report', async () => {
    const h = createSessionHarness({ activeIds: [] });

    await h.router.deliver({
      childSessionId: CHILD,
      message: 'body',
      summary: '  blocked on creds ',
    });

    expect(h.registry.get(CHILD)?.lastRefusedReport).toBe('blocked on creds');
  });

  it('refuses when the recorded parent tab is gone despite a live SDK id', async () => {
    const h = createSessionHarness({ activeIds: [PARENT_SDK] });

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'hi',
    });

    expect(result).toEqual({
      delivered: false,
      reason: 'parent-session-not-active',
    });
    expect(h.sendMessageToSession).not.toHaveBeenCalled();
  });

  it('applies the shared burst limit under its own session key', async () => {
    const h = createSessionHarness();

    for (let i = 0; i < AGENT_REPORT_BURST_LIMIT; i++) {
      const r = await h.router.deliver({
        childSessionId: CHILD,
        message: `n ${i}`,
      });
      expect(r.delivered).toBe(true);
    }
    const over = await h.router.deliver({
      childSessionId: CHILD,
      message: 'one too many',
    });

    expect(over).toEqual({ delivered: false, reason: 'rate-limited' });
    expect(h.registry.get(CHILD)?.reportsDelivered).toBe(
      AGENT_REPORT_BURST_LIMIT,
    );
  });

  it('refuses an identical repeat as duplicate-report', async () => {
    const h = createSessionHarness();

    await h.router.deliver({ childSessionId: CHILD, message: 'same' });
    const again = await h.router.deliver({
      childSessionId: CHILD,
      message: 'same',
    });

    expect(again.reason).toBe('duplicate-report');
    expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('reports delivery-failed and counts nothing when the runtime rejects the turn', async () => {
    const h = createSessionHarness({
      sendImpl: () => Promise.reject(new Error('session busy')),
    });

    const result = await h.router.deliver({
      childSessionId: CHILD,
      message: 'x',
    });

    expect(result.reason).toBe('delivery-failed');
    expect(h.registry.get(CHILD)?.reportsDelivered).toBe(0);
    expect(h.registry.get(CHILD)?.reportsRefused).toBe(0);
  });

  describe('durable parent inbox', () => {
    const SUCCESSOR = 'dddddddd-2222-4333-8444-555555555555';

    async function durableSession(
      options: {
        activeIds?: readonly string[];
        storage?: FakeStateStorage;
      } = {},
    ) {
      const h = createSessionHarness({ activeIds: options.activeIds ?? [] });
      const storage = options.storage ?? new FakeStateStorage();
      const store = new ParentEnvelopeStoreService(h.logger, storage);
      await store.ready;
      const handoffs = new SessionHandoffAckStore(storage);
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
        h.registry,
        handoffs,
      );
      const router = new AgentReportRouter(
        h.logger,
        h.manager,
        adapter,
        h.registry,
        drainer,
        null,
        handoffs,
      );
      return { ...h, storage, store, handoffs, drainer, router };
    }

    afterEach(() => jest.restoreAllMocks());

    it('queues a report for an inactive parent and delivers it once when the parent is active', async () => {
      const d = await durableSession();
      const result = await d.router.deliver({
        childSessionId: CHILD,
        message: 'queued body',
      });
      expect(result).toEqual({
        delivered: false,
        queued: true,
        receiptId: expect.any(String),
        receiptState: 'pending',
      });
      const [entry] = d.store.list(PARENT_SDK);
      expect(entry).toMatchObject({
        id: result.receiptId,
        originKind: 'session',
        agentId: CHILD,
        state: 'pending',
      });
      expect(d.sendMessageToSession).not.toHaveBeenCalled();
      expect(d.registry.get(CHILD)?.reportsDelivered).toBe(0);

      d.active.add(PARENT_SDK);
      await d.drainer.drain(PARENT_SDK);
      await d.drainer.drain(PARENT_SDK);
      expect(d.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(d.sendMessageToSession).toHaveBeenCalledWith(
        PARENT_SDK,
        expect.stringContaining('queued body'),
        expect.objectContaining({
          origin: expect.objectContaining({
            kind: 'peer',
            from: `ptah-session:${CHILD}`,
            name: 'session · auth-fix',
          }),
        }),
      );
      expect(d.registry.get(CHILD)?.reportsDelivered).toBe(1);
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(0);
      d.drainer.dispose();
    });

    it('replays a report queued for a predecessor to its successor exactly once', async () => {
      const d = await durableSession();
      await d.handoffs.record({
        predecessorTabId: PARENT,
        predecessorSdkId: null,
        successorTabId: SUCCESSOR,
        successorSdkId: null,
        workspaceRoot: '/ws',
        handoffPath: '/ws/HANDOFF.md',
        state: 'recorded',
      });
      const result = await d.router.deliver({
        childSessionId: CHILD,
        message: 'for successor',
      });
      expect(result).toMatchObject({ delivered: false, queued: true });
      expect(d.store.list(SUCCESSOR)).toHaveLength(1);

      d.active.add(SUCCESSOR);
      await d.drainer.drain(SUCCESSOR);
      await d.drainer.drain(SUCCESSOR);
      expect(d.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(d.sendMessageToSession).toHaveBeenCalledWith(
        SUCCESSOR,
        expect.any(String),
        expect.any(Object),
      );
      expect(d.registry.get(CHILD)?.reportsDelivered).toBe(1);
      d.drainer.dispose();
    });

    it('refuses an unknown caller without queueing', async () => {
      const d = await durableSession();
      expect(
        await d.router.deliver({ childSessionId: 'nobody', message: 'x' }),
      ).toEqual({ delivered: false, reason: 'unattributed-caller' });
      expect(d.store.list()).toHaveLength(0);
      d.drainer.dispose();
    });

    it('keeps a queued report unsent when its owner changed before the parent came back', async () => {
      const d = await durableSession();
      const result = await d.router.deliver({
        childSessionId: CHILD,
        message: 'stale',
      });
      expect(result).toMatchObject({ queued: true });
      d.registry.reparent(
        CHILD,
        SUCCESSOR,
        'eeeeeeee-2222-4333-8444-555555555555',
      );

      d.active.add(PARENT_SDK);
      await d.drainer.drain(PARENT_SDK);
      expect(d.sendMessageToSession).not.toHaveBeenCalled();
      // No handoff edge proves the change, and a partial lineage read can hide
      // one, so the report waits (never sent) instead of being cancelled.
      expect(d.store.list(PARENT_SDK)).toEqual([
        expect.objectContaining({
          id: result.receiptId,
          state: 'blocked-retryable',
          lastError: 'owner-lineage-unverified',
        }),
      ]);
      expect(d.registry.get(CHILD)?.reportsDelivered).toBe(0);
      d.drainer.dispose();
    });

    it('refuses an owner change seen before queueing', async () => {
      const d = await durableSession();
      const findBySuccessor = jest.fn(async () => {
        d.registry.reparent(
          CHILD,
          SUCCESSOR,
          'eeeeeeee-2222-4333-8444-555555555555',
        );
        return undefined;
      });
      jest
        .spyOn(d.handoffs, 'findBySuccessor')
        .mockImplementation(findBySuccessor as never);
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'raced' }),
      ).toMatchObject({
        delivered: false,
        reason: 'parent-session-not-active',
      });
      expect(d.store.list()).toHaveLength(0);
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
      d.drainer.dispose();
    });

    it('applies the burst limit and duplicate check to queued reports', async () => {
      const d = await durableSession();
      for (let n = 0; n < AGENT_REPORT_BURST_LIMIT; n++) {
        expect(
          await d.router.deliver({ childSessionId: CHILD, message: `q-${n}` }),
        ).toMatchObject({ delivered: false, queued: true });
      }
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'one more' }),
      ).toMatchObject({ delivered: false, reason: 'rate-limited' });
      expect(d.store.list(PARENT_SDK)).toHaveLength(AGENT_REPORT_BURST_LIMIT);
      d.drainer.dispose();

      const e = await durableSession();
      const firstSame = await e.router.deliver({
        childSessionId: CHILD,
        message: 'same',
      });
      expect(firstSame).toMatchObject({ queued: true });
      // A repeat of a saved report returns its receipt, not a duplicate refusal.
      expect(
        await e.router.deliver({ childSessionId: CHILD, message: 'same' }),
      ).toMatchObject({ queued: true, receiptId: firstSame.receiptId });
      expect(e.store.list(PARENT_SDK)).toHaveLength(1);
      e.drainer.dispose();
    });

    it('returns the saved receipt when the same owner gains its SDK alias after the report was queued', async () => {
      const d = await durableSession();
      d.registry.reparent(CHILD, PARENT, undefined);
      const first = await d.router.deliver({
        childSessionId: CHILD,
        message: 'alias',
      });
      expect(first).toMatchObject({ queued: true });
      d.registry.reparent(CHILD, PARENT, PARENT_SDK);
      const repeat = await d.router.deliver({
        childSessionId: CHILD,
        message: 'alias',
      });
      expect(repeat).toMatchObject({
        queued: true,
        receiptId: first.receiptId,
      });
      expect(d.store.list()).toHaveLength(1);
      d.drainer.dispose();
    });

    it('still finds the receipt of a report saved under the legacy alias-scoped key', async () => {
      const d = await durableSession();
      const legacyKey = (
        AgentReportRouter as unknown as {
          legacySessionReportKey(
            id: string,
            binding: { tab: string; sdk?: string },
            message: string,
          ): string;
        }
      ).legacySessionReportKey(
        CHILD,
        { tab: PARENT, sdk: PARENT_SDK },
        'legacy',
      );
      expect(legacyKey).toMatch(/^session-report:v2:/);
      const seeded = await d.store.enqueue({
        id: `lane-delivery:${legacyKey}`,
        dedupeKey: legacyKey,
        agentId: CHILD,
        parentSessionId: PARENT_SDK,
        kind: 'report',
        body: '<agent-report>old</agent-report>',
        createdAt: Date.now(),
        originName: 'session · old',
        originKind: 'session',
      });
      if ('refused' in seeded) throw new Error('seed failed');
      const repeat = await d.router.deliver({
        childSessionId: CHILD,
        message: 'legacy',
      });
      expect(repeat).toMatchObject({ queued: true, receiptId: seeded.id });
      expect(d.store.list()).toHaveLength(1);
      d.drainer.dispose();
    });

    it('returns the same receipt for a repeat outside the duplicate window', async () => {
      const d = await durableSession();
      const first = await d.router.deliver({
        childSessionId: CHILD,
        message: 'again',
      });
      const now = Date.now();
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(now + AGENT_REPORT_BURST_WINDOW_MS + 1);
      const second = await d.router.deliver({
        childSessionId: CHILD,
        message: 'again',
      });
      expect(second).toEqual({
        delivered: false,
        queued: true,
        receiptId: first.receiptId,
        receiptState: 'pending',
      });
      expect(d.store.list(PARENT_SDK)).toHaveLength(1);
      d.drainer.dispose();
    });

    it('does not report a repeat of a cancelled report as queued', async () => {
      const d = await durableSession();
      const first = await d.router.deliver({
        childSessionId: CHILD,
        message: 'dropped',
      });
      await d.drainer.cancel(first.receiptId as string);
      const now = Date.now();
      jest
        .spyOn(Date, 'now')
        .mockReturnValue(now + AGENT_REPORT_BURST_WINDOW_MS + 1);
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'dropped' }),
      ).toEqual({
        delivered: false,
        reason: 'delivery-failed',
        receiptId: first.receiptId,
        receiptState: 'cancelled',
      });
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
      d.drainer.dispose();
    });

    it('maps a failed persist to storage-unavailable and counts it as refused', async () => {
      const storage = new FakeStateStorage();
      const d = await durableSession({ storage });
      storage.failWrites = () => true;
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'x' }),
      ).toEqual({ delivered: false, reason: 'storage-unavailable' });
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
      storage.failWrites = () => false;
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'x' }),
      ).toMatchObject({ queued: true });
      d.drainer.dispose();
    });

    it('maps a frozen parent to parent-session-deleted and counts it as refused', async () => {
      const d = await durableSession();
      await d.store.markIntent(PARENT_SDK);
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'x' }),
      ).toEqual({ delivered: false, reason: 'parent-session-deleted' });
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
      d.drainer.dispose();
    });

    it('maps a full parent inbox to parent-inbox-full and counts it as refused', async () => {
      const d = await durableSession();
      for (let n = 0; n < 64; n++)
        await d.store.enqueue({
          id: `lane-delivery:report:other:${n}:h`,
          dedupeKey: `report:other:${n}:h`,
          agentId: 'other',
          parentSessionId: PARENT_SDK,
          kind: 'report',
          body: 'b',
          createdAt: n,
        });
      expect(
        await d.router.deliver({ childSessionId: CHILD, message: 'x' }),
      ).toEqual({ delivered: false, reason: 'parent-inbox-full' });
      expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
      d.drainer.dispose();
    });

    describe('review fixes (TASK_2026_2297 P3)', () => {
      const NEW_SDK = 'ffffffff-2222-4333-8444-555555555555';
      const afterWindow = () => {
        const now = Date.now();
        jest
          .spyOn(Date, 'now')
          .mockReturnValue(now + AGENT_REPORT_BURST_WINDOW_MS + 1);
      };

      it('refuses a report whose owner changes while the store write is held', async () => {
        const d = await durableSession();
        const original = d.store.enqueueAdmitted.bind(d.store);
        jest
          .spyOn(d.store, 'enqueueAdmitted')
          .mockImplementation(async (input, admit) => {
            d.registry.reparent(CHILD, SUCCESSOR, NEW_SDK);
            return original(input, admit);
          });
        expect(
          await d.router.deliver({ childSessionId: CHILD, message: 'held' }),
        ).toEqual({ delivered: false, reason: 'parent-session-not-active' });
        expect(d.store.list()).toHaveLength(0);
        expect(d.registry.get(CHILD)?.reportsRefused).toBe(1);
        d.drainer.dispose();
      });

      it('admits a waiting report against the owner it has after an earlier report moved the child', async () => {
        const d = await durableSession();
        const original = d.store.enqueueAdmitted.bind(d.store);
        jest
          .spyOn(d.store, 'enqueueAdmitted')
          .mockImplementationOnce(async (input, admit) => {
            d.registry.reparent(CHILD, SUCCESSOR, NEW_SDK);
            return original(input, admit);
          });
        const [first, second] = await Promise.all([
          d.router.deliver({ childSessionId: CHILD, message: 'first' }),
          d.router.deliver({ childSessionId: CHILD, message: 'second' }),
        ]);
        expect(first).toEqual({
          delivered: false,
          reason: 'parent-session-not-active',
        });
        expect(second).toMatchObject({ queued: true, receiptState: 'pending' });
        expect(d.store.list(NEW_SDK)).toEqual([
          expect.objectContaining({ id: second.receiptId }),
        ]);
        d.drainer.dispose();
      });

      it('returns the saved receipt for an immediate repeat instead of a duplicate refusal', async () => {
        const d = await durableSession();
        const first = await d.router.deliver({
          childSessionId: CHILD,
          message: 'repeat now',
        });
        const second = await d.router.deliver({
          childSessionId: CHILD,
          message: 'repeat now',
        });
        expect(second).toMatchObject({
          queued: true,
          receiptId: first.receiptId,
        });
        expect(d.store.list(PARENT_SDK)).toHaveLength(1);
        d.drainer.dispose();
      });

      it('refuses a live-parent report when the saved receipts could not be restored', async () => {
        const d = await durableSession();
        d.active.add(PARENT_SDK);
        jest
          .spyOn(d.drainer, 'restored')
          .mockRejectedValueOnce(new Error('state unreadable'));
        const result = await d.router.deliver({
          childSessionId: CHILD,
          message: 'needs restore',
        });
        expect(result).toMatchObject({
          delivered: false,
          reason: 'delivery-failed',
        });
        expect(d.sendMessageToSession).not.toHaveBeenCalled();
        d.drainer.dispose();
      });

      it('creates a new receipt for the new owner when the same text follows a reparent', async () => {
        const d = await durableSession();
        const first = await d.router.deliver({
          childSessionId: CHILD,
          message: 'same text',
        });
        d.registry.reparent(CHILD, SUCCESSOR, NEW_SDK);
        afterWindow();
        const second = await d.router.deliver({
          childSessionId: CHILD,
          message: 'same text',
        });
        expect(second).toMatchObject({ queued: true, receiptState: 'pending' });
        expect(second.receiptId).not.toBe(first.receiptId);
        expect(d.store.list(PARENT_SDK)).toEqual([
          expect.objectContaining({ id: first.receiptId }),
        ]);
        expect(d.store.list(NEW_SDK)).toEqual([
          expect.objectContaining({ id: second.receiptId, state: 'pending' }),
        ]);
        d.drainer.dispose();
      });

      it('keeps reports apart whose text and summary only differ at a NUL boundary', async () => {
        const d = await durableSession();
        const one = await d.router.deliver({
          childSessionId: CHILD,
          message: 'a\0b',
          summary: 'c',
        });
        const two = await d.router.deliver({
          childSessionId: CHILD,
          message: 'a',
          summary: 'b\0c',
        });
        expect(one.receiptId).toBeDefined();
        expect(two.receiptId).toBeDefined();
        expect(two.receiptId).not.toBe(one.receiptId);
        expect(d.store.list(PARENT_SDK)).toHaveLength(2);

        const key = (
          AgentReportRouter as unknown as {
            sessionReportKey(
              id: string,
              binding: { tab?: string; sdk?: string },
              message: string,
            ): string;
          }
        ).sessionReportKey;
        expect(key(CHILD, { tab: 'a\0b' }, 'c')).not.toBe(
          key(CHILD, { tab: 'a' }, 'b\0c'),
        );
        expect(key(CHILD, { tab: PARENT, sdk: PARENT_SDK }, 'm')).toMatch(
          /^session-report:v3:/,
        );
        // The SDK alias is not part of the owner identity.
        expect(key(CHILD, { tab: PARENT, sdk: PARENT_SDK }, 'm')).toBe(
          key(CHILD, { tab: PARENT }, 'm'),
        );
        d.drainer.dispose();
      });

      it('refuses a message at the tool limit whose rendered envelope exceeds the stored body cap', async () => {
        const d = await durableSession();
        const result = await d.router.deliver({
          childSessionId: CHILD,
          message: 'x'.repeat(MAX_AGENT_REPORT_LENGTH),
        });
        expect(result).toEqual({
          delivered: false,
          reason: 'report-too-large',
        });
        expect(d.store.list()).toHaveLength(0);
        expect(d.sendMessageToSession).not.toHaveBeenCalled();
        d.drainer.dispose();

        const live = createSessionHarness();
        expect(
          await live.router.deliver({
            childSessionId: CHILD,
            message: 'x'.repeat(MAX_AGENT_REPORT_LENGTH),
          }),
        ).toEqual({ delivered: false, reason: 'report-too-large' });
        expect(live.sendMessageToSession).not.toHaveBeenCalled();
      });

      it('keys an offline report to the parent SDK id so a reopen on a new tab delivers it', async () => {
        const d = await durableSession();
        const result = await d.router.deliver({
          childSessionId: CHILD,
          message: 'for the reopened parent',
        });
        expect(result).toMatchObject({ queued: true });
        expect(d.store.list(PARENT)).toHaveLength(0);
        expect(d.store.list(PARENT_SDK)).toEqual([
          expect.objectContaining({ id: result.receiptId }),
        ]);

        // The parent reopens on a new tab without a handoff; its SDK session
        // is the same, so its activity drains the SDK-keyed inbox.
        d.active.add(PARENT_SDK);
        await d.drainer.drain(PARENT_SDK);
        expect(d.sendMessageToSession).toHaveBeenCalledTimes(1);
        expect(d.sendMessageToSession).toHaveBeenCalledWith(
          PARENT_SDK,
          expect.stringContaining('for the reopened parent'),
          expect.any(Object),
        );
        expect(d.registry.get(CHILD)?.reportsDelivered).toBe(1);
        d.drainer.dispose();
      });

      it('accepts exactly the burst limit from parallel reports of one child', async () => {
        const d = await durableSession();
        const results = await Promise.all(
          Array.from({ length: AGENT_REPORT_BURST_LIMIT + 1 }, (_, n) =>
            d.router.deliver({ childSessionId: CHILD, message: `p-${n}` }),
          ),
        );
        expect(results.filter((r) => r.queued === true)).toHaveLength(
          AGENT_REPORT_BURST_LIMIT,
        );
        expect(results.filter((r) => r.reason === 'rate-limited')).toHaveLength(
          1,
        );
        expect(d.store.list(PARENT_SDK)).toHaveLength(AGENT_REPORT_BURST_LIMIT);
        d.drainer.dispose();
      });

      it('returns one receipt for the same message with a different summary and spends no budget on it', async () => {
        const d = await durableSession();
        const remember = jest.spyOn(
          d.router as unknown as { remember: (...args: unknown[]) => void },
          'remember',
        );
        const first = await d.router.deliver({
          childSessionId: CHILD,
          message: 'one row',
          summary: 'first summary',
        });
        afterWindow();
        const second = await d.router.deliver({
          childSessionId: CHILD,
          message: 'one row',
          summary: 'second summary',
        });
        expect(second).toEqual({
          delivered: false,
          queued: true,
          receiptId: first.receiptId,
          receiptState: 'pending',
        });
        expect(d.store.list(PARENT_SDK)).toHaveLength(1);
        expect(remember).toHaveBeenCalledTimes(1);
        d.drainer.dispose();
      });

      it('maps each stored receipt state of a repeat explicitly', async () => {
        const d = await durableSession();
        const first = await d.router.deliver({
          childSessionId: CHILD,
          message: 'stateful',
        });
        const id = first.receiptId as string;
        afterWindow();
        const repeat = () =>
          d.router.deliver({ childSessionId: CHILD, message: 'stateful' });

        await d.store.markDeferred(id, 'waiting-for-binding', 60_000);
        expect(await repeat()).toEqual({
          delivered: false,
          queued: true,
          receiptId: id,
          receiptState: 'blocked-retryable',
        });

        await d.store.markSending(id);
        expect(await repeat()).toEqual({
          delivered: false,
          reason: 'delivery-in-progress',
          receiptId: id,
          receiptState: 'sending',
        });

        await d.store.markOutcomeUnknown(id, 'send-timeout');
        expect(await repeat()).toEqual({
          delivered: false,
          reason: 'delivery-outcome-unknown',
          receiptId: id,
          receiptState: 'outcome-unknown',
        });
        expect(d.registry.get(CHILD)?.reportsRefused).toBe(0);
        d.drainer.dispose();
      });

      it.each([
        ['outcome-unknown', 'delivery-outcome-unknown'],
        ['sending', 'delivery-in-progress'],
      ] as const)(
        'does not send a repeat directly to an active parent while its saved receipt is %s',
        async (state, reason) => {
          const d = await durableSession();
          const remember = jest.spyOn(
            d.router as unknown as { remember: (...args: unknown[]) => void },
            'remember',
          );
          const first = await d.router.deliver({
            childSessionId: CHILD,
            message: 'maybe sent',
          });
          const id = first.receiptId as string;
          await d.store.markSending(id);
          if (state === 'outcome-unknown')
            await d.store.markOutcomeUnknown(id, 'send-timeout');
          d.isSessionActive.mockImplementation(() => true);
          afterWindow();
          expect(
            await d.router.deliver({
              childSessionId: CHILD,
              message: 'maybe sent',
            }),
          ).toEqual({
            delivered: false,
            reason,
            receiptId: id,
            receiptState: state,
          });
          expect(d.sendMessageToSession).not.toHaveBeenCalled();
          expect(remember).toHaveBeenCalledTimes(1);
          expect(d.store.list(PARENT_SDK)).toHaveLength(1);
          d.drainer.dispose();
        },
      );

      it('reports a delivered repeat as delivered to the stored parent', async () => {
        const d = await durableSession();
        const first = await d.router.deliver({
          childSessionId: CHILD,
          message: 'done once',
        });
        await d.store.markSending(first.receiptId as string);
        const entry = d.store.list(PARENT_SDK)[0];
        await d.store.markDelivered(entry.dedupeKey);
        afterWindow();
        expect(
          await d.router.deliver({
            childSessionId: CHILD,
            message: 'done once',
          }),
        ).toEqual({ delivered: true, parentSessionId: PARENT_SDK });
        d.drainer.dispose();
      });
    });
  });

  describe('a child resumed in a new tab (TASK_2026_2298)', () => {
    const NEW_TAB = '12121212-2222-4333-8444-555555555555';
    const C1 = 'c1c1c1c1-2222-4333-8444-555555555555';
    const C2 = 'c2c2c2c2-2222-4333-8444-555555555555';
    const C2_SDK = 'd2d2d2d2-2222-4333-8444-555555555555';
    const P1 = 'a1a1a1a1-2222-4333-8444-555555555555';
    const P1_SDK = 'b1b1b1b1-2222-4333-8444-555555555555';
    const P2 = 'a2a2a2a2-2222-4333-8444-555555555555';
    const P2_SDK = 'b2b2b2b2-2222-4333-8444-555555555555';

    const successor = (
      h: ReturnType<typeof createSessionHarness>,
      id: string,
    ): SessionChildRecord => ({
      ...(h.registry.get(CHILD) as SessionChildRecord),
      childSessionId: id,
      sdkSessionId: undefined,
      worktreePath: `/ws-wt/${id}`,
    });

    it('attributes an ended child resumed in a new tab through its SDK id', async () => {
      const h = createSessionHarness({
        lifecycleSessions: { [NEW_TAB]: CHILD_SDK },
      });
      h.registry.markEnded(CHILD, 'ended', 'provider-error');

      const result = await h.router.deliver({
        childSessionId: NEW_TAB,
        message: 'back',
      });

      expect(result).toEqual({ delivered: true, parentSessionId: PARENT });
      expect(String(h.sendMessageToSession.mock.calls[0][1])).toContain(
        `agent-id="${CHILD}"`,
      );
      expect(h.registry.get(CHILD)?.reportsDelivered).toBe(1);
    });

    it('reaches the latest parent from the resumed last child of a two-hop chain', async () => {
      const h = createSessionHarness({
        activeIds: [P2],
        lifecycleSessions: { [NEW_TAB]: C2_SDK },
      });
      h.registry.succeed(CHILD, successor(h, C1), 'continued');
      h.registry.succeed(C1, successor(h, C2), 'continued');
      h.registry.bindSdkSessionId(C2, C2_SDK);
      h.registry.reparent(C2, P1, P1_SDK);
      h.registry.reparent(C2, P2, P2_SDK);
      h.registry.markEnded(C2, 'ended', 'provider-error');

      const result = await h.router.deliver({
        childSessionId: NEW_TAB,
        message: 'both',
      });

      expect(result).toEqual({ delivered: true, parentSessionId: P2 });
      expect(h.sendMessageToSession.mock.calls.map((c) => c[0])).toEqual([P2]);
    });

    it('does not attribute through an SDK id inferred from the worktree path', async () => {
      const h = createSessionHarness({
        lifecycleSessions: { [NEW_TAB]: C2_SDK },
      });
      const reservation = h.registry.reserveSlot(3);
      if (!reservation) throw new Error('expected a slot');
      h.registry.add(successor(h, C1), reservation);
      h.registry.bindSdkSessionId(C1, C2_SDK, { inferred: true });

      // Another chat in the same worktree, with its own tab and that SDK id.
      const viaTab = await h.router.deliver({
        childSessionId: NEW_TAB,
        message: 'x',
      });
      const viaSdk = await h.router.deliver({
        childSessionId: C2_SDK,
        message: 'y',
      });
      expect(viaTab.reason).toBe('unattributed-caller');
      expect(viaSdk.reason).toBe('unattributed-caller');
      expect(h.sendMessageToSession).not.toHaveBeenCalled();

      // The child's own session-id event confirms the binding.
      h.registry.bindSdkSessionId(C1, C2_SDK);
      expect(
        (await h.router.deliver({ childSessionId: NEW_TAB, message: 'z' }))
          .delivered,
      ).toBe(true);
    });

    it('names the possible causes when no record matches', async () => {
      const h = createSessionHarness({ lifecycleSessions: {} });
      const result = await h.router.deliver({
        childSessionId: NEW_TAB,
        message: 'x',
      });
      expect(result.reason).toBe('unattributed-caller');
      expect(h.logger.warn).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          detail: expect.stringContaining('lost at a host restart'),
        }),
      );
    });

    it('refuses as unattributed-caller when the lifecycle read throws', async () => {
      const h = createSessionHarness();
      const router = new AgentReportRouter(
        h.logger,
        h.manager,
        {
          isSessionActive: h.isSessionActive,
          sendMessageToSession: h.sendMessageToSession,
        } as never,
        h.registry,
        null,
        null,
        null,
        {
          find: jest.fn(() => {
            throw new Error('boom');
          }),
        } as never,
      );
      const result = await router.deliver({
        childSessionId: NEW_TAB,
        message: 'x',
      });
      expect(result.reason).toBe('unattributed-caller');
      expect(h.logger.error).toHaveBeenCalled();
    });
  });

  describe('child final hold and notice ledger', () => {
    it('holds a final child report, refuses an identical repeat, and flushes durably via deliverStandalone even when parent is active', async () => {
      const h = createSessionHarness({ activeIds: [PARENT] });
      const storage = new FakeStateStorage();
      const store = new ParentEnvelopeStoreService(h.logger, storage);
      await store.ready;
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
        h.registry,
      );
      const coalescer = new AgentReportCoalescer(h.logger);
      const router = new AgentReportRouter(
        h.logger,
        h.manager,
        adapter,
        h.registry,
        drainer,
        coalescer,
      );

      const heldResult = await router.deliver({
        childSessionId: CHILD,
        message: 'final closing report',
        final: true,
      });
      expect(heldResult).toEqual({
        delivered: false,
        pending: true,
        reason: 'held-for-completion',
        parentSessionId: PARENT,
      });
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(h.registry.get(CHILD)?.reportsDelivered).toBe(0);

      const repeat = await router.deliver({
        childSessionId: CHILD,
        message: 'final closing report',
        final: true,
      });
      expect(repeat).toEqual({
        delivered: false,
        reason: 'duplicate-report',
      });

      const claim = await coalescer.claim(`session:${CHILD}`, 1);
      expect(await claim?.release()).toBe(1);
      expect(h.sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(store.list(PARENT)).toHaveLength(1);
      expect(h.registry.get(CHILD)?.reportsDelivered).toBe(1);

      drainer.dispose();
      await coalescer.dispose();
    });

    it('stamps noticeLedger only when the drainer actually delivers a queued child report, and never for lane reports', async () => {
      jest.useFakeTimers();
      try {
        const h = createSessionHarness({ activeIds: [] });
        const storage = new FakeStateStorage();
        const store = new ParentEnvelopeStoreService(h.logger, storage);
        await store.ready;
        const ledger = new ChildNoticeLedger();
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
          h.registry,
        );
        const router = new AgentReportRouter(
          h.logger,
          h.manager,
          adapter,
          h.registry,
          drainer,
          null,
          null,
          null,
          null,
          ledger,
        );

        // Parent is offline: report is admitted/queued in durable store, NOT delivered yet.
        const queued = await router.deliver({
          childSessionId: CHILD,
          message: 'Queued child report',
        });
        expect(queued).toMatchObject({ delivered: false, queued: true });
        expect(ledger.snapshot(CHILD)).toBeUndefined();

        // Parent comes online and fails once with a retryable refusal: still not stamped on ledger.
        h.active.add(PARENT_SDK);
        h.sendMessageToSession.mockRejectedValueOnce(
          new SessionAdmissionRefusedError('busy', 'busy'),
        );
        await drainer.drain(PARENT_SDK);
        expect(ledger.snapshot(CHILD)).toBeUndefined();

        // Advance past retry backoff and drain again: drainer recordDelivered invokes onAccepted and stamps the ledger.
        jest.advanceTimersByTime(10_000);
        await drainer.drain(PARENT_SDK);
        expect(ledger.snapshot(CHILD)?.openReports?.[0]?.text).toBe(
          'Queued child report',
        );

        // Direct lane send stamps nothing in the notice ledger.
        const laneManager = {
          findAgentInfo: jest.fn(() => createInfo()),
          recordAgentNote: jest.fn(),
          markReportDelivered: jest.fn(),
        } as unknown as AgentProcessManager;
        const laneRouter = new AgentReportRouter(
          h.logger,
          laneManager,
          {
            isSessionActive: () => true,
            sendMessageToSession: h.sendMessageToSession,
          } as never,
          null,
          null,
          null,
          null,
          null,
          null,
          ledger,
        );
        await laneRouter.deliver({ agentId: AGENT_ID, message: 'Lane report' });
        expect(ledger.snapshot(AGENT_ID)).toBeUndefined();

        drainer.dispose();
      } finally {
        jest.useRealTimers();
      }
    });
  });

  describe('held final report across a host restart (TASK_2026_2683)', () => {
    const SUCCESSOR = 'dddddddd-2222-4333-8444-555555555555';
    const SUCCESSOR_SDK = 'eeeeeeee-2222-4333-8444-555555555555';
    const THIRD = '99999999-2222-4333-8444-555555555555';
    const THIRD_SDK = 'ffffffff-2222-4333-8444-555555555555';
    const DAY_MS = 24 * 60 * 60 * 1000;
    const drainers: ParentDeliveryDrainerService[] = [];

    afterEach(() => {
      for (const drainer of drainers.splice(0)) drainer.dispose();
      jest.restoreAllMocks();
    });

    /** Holds a final report under a live parent and flushes it as the host shutdown does. */
    async function shutDownWithHeldReport(): Promise<FakeStateStorage> {
      const storage = new FakeStateStorage();
      const h = createSessionHarness({ activeIds: [PARENT, PARENT_SDK] });
      const store = new ParentEnvelopeStoreService(h.logger, storage);
      await store.ready;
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
        h.registry,
      );
      const coalescer = new AgentReportCoalescer(h.logger);
      const router = new AgentReportRouter(
        h.logger,
        h.manager,
        adapter,
        h.registry,
        drainer,
        coalescer,
      );
      const notifier = new LaneCompletionNotifier(
        h.logger,
        {} as never,
        adapter,
        () => null,
        drainer,
        () => null,
        coalescer,
      );
      expect(
        await router.deliver({
          childSessionId: CHILD,
          message: 'closing report',
          final: true,
        }),
      ).toMatchObject({ pending: true });
      await notifier.dispose();
      expect(h.sendMessageToSession).not.toHaveBeenCalled();
      expect(store.list()).toEqual([
        expect.objectContaining({ state: 'pending', originKind: 'session' }),
      ]);
      return storage;
    }

    /** A new host over the same storage. The child registry is empty by default. */
    async function restart(
      storage: FakeStateStorage,
      activeIds: readonly string[] = [],
      registry = new SessionChildRegistry(),
    ) {
      const logger = createLogger();
      const active = new Set(activeIds);
      const send = jest.fn((..._args: unknown[]) => Promise.resolve());
      const store = new ParentEnvelopeStoreService(logger, storage);
      await store.ready;
      const handoffs = new SessionHandoffAckStore(storage);
      const drainer = new ParentDeliveryDrainerService(
        logger,
        store,
        {
          isSessionActive: (id: string) => active.has(id),
          sendMessageToSession: send,
        } as never,
        null,
        null,
        registry,
        handoffs,
      );
      drainers.push(drainer);
      const drainAll = async () => {
        for (let pass = 0; pass < 3; pass++)
          for (const id of [
            PARENT,
            PARENT_SDK,
            SUCCESSOR,
            SUCCESSOR_SDK,
            THIRD_SDK,
          ])
            await drainer.drain(id);
      };
      return { logger, active, send, store, handoffs, drainer, drainAll };
    }

    const recipients = (send: jest.Mock) =>
      send.mock.calls.map(([sessionId]) => sessionId);

    async function editSavedOwner(
      storage: FakeStateStorage,
      edit: (owner: unknown) => unknown,
    ): Promise<void> {
      const index = storage.get<{
        version: 1;
        records: Record<string, unknown>[];
      }>(PARENT_ENVELOPE_INDEX_KEY);
      if (!index) throw new Error('expected a saved index');
      for (const record of index.records)
        record['sessionOwner'] = edit(record['sessionOwner']);
      await storage.update(PARENT_ENVELOPE_INDEX_KEY, index);
    }

    /** A committed handoff of the owner, or the given variation of it. */
    async function recordHandoff(
      storage: FakeStateStorage,
      change: Partial<HandoffAckRecord> = {},
    ) {
      await new SessionHandoffAckStore(storage).record({
        predecessorTabId: PARENT,
        predecessorSdkId: PARENT_SDK,
        successorTabId: SUCCESSOR,
        successorSdkId: SUCCESSOR_SDK,
        workspaceRoot: '/ws',
        handoffPath: '/ws/HANDOFF.md',
        state: 'recorded',
        ...change,
      });
    }

    it('delivers exactly once to the recorded parent reopened on a new tab', async () => {
      const storage = await shutDownWithHeldReport();
      const next = await restart(storage);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();

      // A reopened parent keeps its SDK session id, not its old tab id.
      next.active.add(PARENT_SDK);
      await next.drainAll();
      expect(next.send).toHaveBeenCalledTimes(1);
      expect(next.send).toHaveBeenCalledWith(
        PARENT_SDK,
        expect.stringContaining('closing report'),
        expect.any(Object),
      );
      next.drainer.dispose();

      const third = await restart(storage, [PARENT, PARENT_SDK]);
      await third.drainAll();
      expect(third.send).not.toHaveBeenCalled();
      expect(third.store.list()).toEqual([
        expect.objectContaining({ state: 'delivered' }),
      ]);
    });

    it('does not deliver when a live record names a different owner', async () => {
      const storage = await shutDownWithHeldReport();
      const { registry } = createSessionHarness();
      registry.reparent(CHILD, SUCCESSOR, undefined);
      const next = await restart(
        storage,
        [PARENT, PARENT_SDK, SUCCESSOR],
        registry,
      );
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list()).toEqual([
        expect.objectContaining({ lastError: 'owner-lineage-unverified' }),
      ]);
    });

    it('sends the report to the successor when the recorded parent was handed off', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      const next = await restart(storage, [PARENT_SDK, SUCCESSOR_SDK]);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([SUCCESSOR_SDK]);
    });

    it('delivers to the successor on a new tab while the predecessor is closed', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      const next = await restart(storage);
      await next.drainAll();
      next.active.add(SUCCESSOR_SDK);
      await next.drainer.resolveParentSessionId(THIRD, SUCCESSOR_SDK);
      expect(recipients(next.send)).toEqual([SUCCESSOR_SDK]);
    });

    it('delivers to the successor on its own tab while the predecessor is closed', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      const next = await restart(storage);
      await next.drainAll();
      next.active.add(SUCCESSOR);
      next.active.add(SUCCESSOR_SDK);
      await next.drainer.resolveParentSessionId(SUCCESSOR, SUCCESSOR_SDK);
      expect(recipients(next.send)).toEqual([SUCCESSOR_SDK]);
    });

    it('delivers a report already on the successor tab when the successor SDK id resolves', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      const moved = new ParentEnvelopeStoreService(createLogger(), storage);
      await moved.ready;
      await moved.rerouteReport(moved.list()[0].id, SUCCESSOR);

      const next = await restart(storage);
      next.active.add(SUCCESSOR);
      next.active.add(SUCCESSOR_SDK);
      await next.drainer.resolveParentSessionId(SUCCESSOR, SUCCESSOR_SDK);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([SUCCESSOR_SDK]);
    });

    it('follows two handoffs in a row to the last successor', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      await recordHandoff(storage, {
        predecessorTabId: SUCCESSOR,
        predecessorSdkId: SUCCESSOR_SDK,
        successorTabId: THIRD,
        successorSdkId: THIRD_SDK,
      });
      const next = await restart(storage, [SUCCESSOR_SDK, THIRD_SDK]);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([THIRD_SDK]);
    });

    it('does not follow a handoff that was not committed', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage, { state: 'starting' });
      const next = await restart(storage, [SUCCESSOR, SUCCESSOR_SDK]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      next.active.add(PARENT_SDK);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
    });

    it('holds the report while the SDK id of the successor is not known', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage, { successorSdkId: null });
      const next = await restart(storage, [PARENT_SDK, SUCCESSOR]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
    });

    it('does not follow the handoff of another session that used the owner tab', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage, { predecessorSdkId: THIRD_SDK });
      const next = await restart(storage, [PARENT_SDK, SUCCESSOR_SDK]);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
    });

    it('holds the report of a saved owner when the handoff lineage cannot be read', async () => {
      const storage = await shutDownWithHeldReport();
      jest
        .spyOn(SessionHandoffAckStore.prototype, 'records')
        .mockRejectedValue(new Error('unreadable'));
      const next = await restart(storage, [PARENT, PARENT_SDK]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list()).toEqual([
        expect.objectContaining({ lastError: 'owner-lookup-failed' }),
      ]);
    });

    it('holds the report after a failed address write, then sends it to the owner only', async () => {
      const storage = await shutDownWithHeldReport();
      jest
        .spyOn(ParentEnvelopeStoreService.prototype, 'rerouteReport')
        .mockRejectedValueOnce(new Error('disk full'));
      const next = await restart(storage, [PARENT, PARENT_SDK]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();

      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
    });

    it('keeps a row without a recorded owner waiting for its binding', async () => {
      const storage = await shutDownWithHeldReport();
      await editSavedOwner(storage, () => undefined);

      const next = await restart(storage, [PARENT, PARENT_SDK]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list(PARENT)).toEqual([
        expect.objectContaining({
          state: 'blocked-retryable',
          lastError: 'waiting-for-binding',
        }),
      ]);
    });

    it('holds a row whose owner has only a tab id when another session opens in that tab', async () => {
      const storage = await shutDownWithHeldReport();
      await editSavedOwner(storage, () => ({ tab: PARENT }));
      const next = await restart(storage);
      await next.drainAll();
      next.active.add(PARENT);
      next.active.add(THIRD_SDK);
      await next.drainer.resolveParentSessionId(PARENT, THIRD_SDK);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list()).toEqual([
        expect.objectContaining({
          parentSessionId: PARENT,
          lastError: 'waiting-for-binding',
          sessionOwner: { tab: PARENT },
        }),
      ]);
    });

    it('adds the SDK id of an owner tab only in the process that accepted the report', async () => {
      const storage = new FakeStateStorage();
      const next = await restart(storage);
      await next.drainer.enqueue({
        id: 'lane-delivery:tab-only',
        dedupeKey: 'tab-only',
        parentSessionId: PARENT,
        agentId: CHILD,
        kind: 'report',
        body: 'body',
        createdAt: Date.now(),
        originKind: 'session',
        sessionOwner: { tab: PARENT },
      });
      await next.drainAll();
      next.active.add(PARENT_SDK);
      await next.drainer.resolveParentSessionId(PARENT, PARENT_SDK);
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
      expect(next.store.list()[0].sessionOwner).toEqual({
        tab: PARENT,
        sdk: PARENT_SDK,
      });
    });

    it.each([
      {
        name: 'a successor without a recorded SDK id',
        prepare: (storage: FakeStateStorage) =>
          recordHandoff(storage, { successorSdkId: null }),
        activeIds: [PARENT, PARENT_SDK, SUCCESSOR],
      },
      {
        name: 'an owner with only a tab id and another session in that tab',
        prepare: (storage: FakeStateStorage) =>
          editSavedOwner(storage, () => ({ tab: PARENT })),
        activeIds: [PARENT, THIRD_SDK],
      },
    ])(
      'holds the report for 30 days, not 24 hours: $name',
      async ({ prepare, activeIds }) => {
        const storage = await shutDownWithHeldReport();
        await prepare(storage);
        const now = Date.now();
        const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 2 * DAY_MS);
        const next = await restart(storage, activeIds);
        await next.drainAll();
        expect(next.store.list()).toEqual([
          expect.objectContaining({
            state: 'blocked-retryable',
            lastError: 'waiting-for-binding',
          }),
        ]);

        clock.mockReturnValue(now + 31 * DAY_MS);
        await next.drainAll();
        expect(next.store.list()).toEqual([
          expect.objectContaining({
            state: 'cancelled',
            lastError: 'binding-unavailable',
          }),
        ]);
        expect(next.send).not.toHaveBeenCalled();
      },
    );

    /** A report accepted by this process for the owner tab, not sent yet. */
    async function acceptForOwnerTab(
      next: Awaited<ReturnType<typeof restart>>,
      sessionOwner: ParentSessionOwner,
    ) {
      const saved = await next.store.enqueue({
        id: 'lane-delivery:owner-tab',
        dedupeKey: 'owner-tab',
        parentSessionId: PARENT,
        agentId: CHILD,
        kind: 'report',
        body: 'body',
        createdAt: Date.now(),
        originKind: 'session',
        sessionOwner,
      });
      if ('refused' in saved) throw new Error(saved.refused);
      return saved;
    }

    it('keeps the known owner when another session opens in the owner tab of a live child', async () => {
      const { registry } = createSessionHarness();
      const next = await restart(new FakeStateStorage(), [], registry);
      await acceptForOwnerTab(next, { tab: PARENT, sdk: PARENT_SDK });
      next.active.add(PARENT);
      next.active.add(THIRD_SDK);
      await next.drainer.resolveParentSessionId(PARENT, THIRD_SDK);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();

      next.active.add(PARENT_SDK);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
    });

    it('adds the SDK id of the owner tab to a report that waits for a retry', async () => {
      const next = await restart(new FakeStateStorage());
      const { id } = await acceptForOwnerTab(next, { tab: PARENT });
      expect(await next.store.markDeferred(id, 'busy', 5_000)).toMatchObject({
        state: 'blocked-retryable',
      });
      await next.drainer.resolveParentSessionId(PARENT, PARENT_SDK);
      expect(next.store.list()).toEqual([
        expect.objectContaining({
          parentSessionId: PARENT_SDK,
          sessionOwner: { tab: PARENT, sdk: PARENT_SDK },
        }),
      ]);

      next.active.add(PARENT_SDK);
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([PARENT_SDK]);
    });

    it('moves a report to the live owner after a committed handoff while the predecessor is closed', async () => {
      const storage = await shutDownWithHeldReport();
      await recordHandoff(storage);
      const { registry } = createSessionHarness();
      registry.reparent(CHILD, SUCCESSOR, SUCCESSOR_SDK);
      const next = await restart(storage, [SUCCESSOR], registry);
      await next.drainAll();
      expect(recipients(next.send)).toEqual([SUCCESSOR]);
    });

    it('does not deliver to another session that opens in the owner tab', async () => {
      const storage = await shutDownWithHeldReport();
      const next = await restart(storage, [SUCCESSOR]);
      await next.drainer.resolveParentSessionId(PARENT, SUCCESSOR);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
    });

    it('ends the report with a warning when the recorded parent was deleted', async () => {
      const storage = await shutDownWithHeldReport();
      const deleting = new ParentEnvelopeStoreService(createLogger(), storage);
      await deleting.ready;
      await deleting.markIntent(PARENT_SDK);

      const next = await restart(storage, [PARENT]);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list()).toEqual([
        expect.objectContaining({
          state: 'cancelled',
          lastError: 'parent-session-deleted',
        }),
      ]);
      expect(next.logger.warn).toHaveBeenCalledWith(
        '[ParentDeliveryDrainer] Child session report cancelled',
        expect.objectContaining({ reason: 'parent-session-deleted' }),
      );
    });

    it('ends the report with a warning when the recorded parent stays offline for 30 days', async () => {
      const storage = await shutDownWithHeldReport();
      const now = Date.now();
      const clock = jest.spyOn(Date, 'now');
      clock.mockReturnValue(now + 29 * DAY_MS);
      const waiting = await restart(storage);
      await waiting.drainAll();
      expect(waiting.store.list(PARENT_SDK)).toEqual([
        expect.objectContaining({ state: 'pending' }),
      ]);
      waiting.drainer.dispose();

      clock.mockReturnValue(now + 31 * DAY_MS);
      const next = await restart(storage);
      await next.drainAll();
      expect(next.send).not.toHaveBeenCalled();
      expect(next.store.list()).toEqual([
        expect.objectContaining({
          state: 'cancelled',
          lastError: 'parent-unavailable',
        }),
      ]);
      expect(next.logger.warn).toHaveBeenCalledWith(
        '[ParentDeliveryDrainer] Child session report cancelled',
        expect.objectContaining({ reason: 'parent-unavailable' }),
      );
    });
  });
});
