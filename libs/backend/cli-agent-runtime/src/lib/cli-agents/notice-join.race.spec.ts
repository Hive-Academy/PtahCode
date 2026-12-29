/**
 * Race, coalescing, quiet-policy, and replay integration tests for one-notice-per-event.
 *
 * Uses real `AgentReportRouter`, `LaneCompletionNotifier`, `AgentReportCoalescer`,
 * `ChildNoticeLedger`, `ParentNoticeGate`, `SessionChildRegistry`, and
 * `ParentDeliveryDrainerService` / `ParentEnvelopeStoreService`, with in-memory
 * fakes for the chat adapter (pump queue) and file system.
 */
import 'reflect-metadata';

import { resolve } from 'node:path';
import {
  FileType,
  type IFileSystemProvider,
} from '@ptah-extension/platform-core';
import {
  parseJoinedLaneNotices,
  parseLaneEnvelope,
  type AIMessageOptions,
  type IAgentAdapter,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { AgentProcessManager } from './agent-process-manager.service';
import {
  AGENT_REPORT_COALESCE_WINDOW_MS,
  AgentReportCoalescer,
} from './agent-report-coalescer';
import { AgentReportRouter } from './agent-report-router.service';
import { ChildNoticeLedger } from './child-notice-ledger';
import { LaneCompletionNotifier } from './lane-completion-notifier.service';
import { FakeStateStorage } from './parent-delivery/__fixtures__/fake-state-storage';
import { ParentDeliveryDrainerService } from './parent-delivery/parent-delivery-drainer.service';
import { ParentEnvelopeStoreService } from './parent-delivery/parent-envelope-store.service';
import {
  ParentNoticeGate,
  type QuietCarryItem,
} from './parent-delivery/parent-notice-gate';
import { QUIET_AFTER_REPORT_MAX_MS } from './parent-notice-policy';
import { SessionChildRegistry } from '../session-children/session-child.registry';
import { extractQuietCarriedText } from '../session-children/session-spawner.service';
import type {
  SessionChildCompletionDelivery,
  SessionChildCompletionSubject,
  SessionChildLastCompletion,
  SessionChildSettle,
} from '../session-children/session-spawner.port';

const PARENT = '11111111-2222-4333-8444-555555555555';
const PARENT_SDK = '22222222-2222-4333-8444-555555555555';
const CHILD_1 = 'aaaaaaaa-2222-4333-8444-555555555555';
const CHILD_2 = 'bbbbbbbb-2222-4333-8444-555555555555';
const STARTED_AT = '2026-10-01T10:00:00.000Z';

interface QueuedTurn {
  readonly target: string;
  readonly content: string;
  readonly options?: AIMessageOptions;
}

function createLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function createFakePumpAdapter(initialActive: readonly string[] = [PARENT]) {
  const active = new Set<string>(initialActive);
  const queue: QueuedTurn[] = [];
  const delivered: string[] = [];
  let nextSendReject: Error | null = null;
  let deferredSend: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (err: Error) => void;
  } | null = null;

  const sendMessageToSession = jest.fn(
    async (target: unknown, content: string, options?: AIMessageOptions) => {
      if (nextSendReject) {
        const err = nextSendReject;
        nextSendReject = null;
        throw err;
      }
      if (deferredSend) {
        const currentDeferred = deferredSend;
        deferredSend = null;
        await currentDeferred.promise;
      }
      const admitted = options?.resolveContent?.() ?? content;
      queue.push({ target: String(target), content: admitted, options });
    },
  );

  const adapter = {
    isSessionActive: jest.fn((id: unknown) => active.has(String(id))),
    batchesPeerNotices: jest.fn((id: unknown) => active.has(String(id))),
    peerNoticeKey: jest.fn((id: unknown) => String(id)),
    isTurnQueued: jest.fn((_id: unknown, hook: () => string | undefined) =>
      queue.some((turn) => turn.options?.renderAtDelivery === hook),
    ),
    sendMessageToSession,
  } as unknown as IAgentAdapter & {
    sendMessageToSession: jest.Mock;
    isSessionActive: jest.Mock;
  };

  function releaseTurn(): string | undefined {
    const turn = queue.shift();
    if (!turn) return undefined;
    const text = turn.options?.renderAtDelivery?.() ?? turn.content;
    delivered.push(text);
    return text;
  }

  function deferNextSend(): {
    resolve: () => void;
    reject: (err: Error) => void;
  } {
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    deferredSend = { promise, resolve, reject };
    return { resolve, reject };
  }

  return {
    adapter,
    active,
    queue,
    delivered,
    sendMessageToSession,
    releaseTurn,
    deferNextSend,
    failNextSend: (err: Error) => {
      nextSendReject = err;
    },
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

async function createRaceHarness(
  options: {
    activeIds?: readonly string[];
    existingFiles?: Record<string, { size: number; mtimeMs?: number }>;
  } = {},
) {
  const logger = createLogger();
  const pump = createFakePumpAdapter(options.activeIds ?? [PARENT]);
  const storage = new FakeStateStorage();
  const store = new ParentEnvelopeStoreService(logger, storage);
  await store.ready;

  const registry = new SessionChildRegistry();
  const coalescer = new AgentReportCoalescer(logger);
  const ledger = new ChildNoticeLedger();
  const gate = new ParentNoticeGate();
  gate.setCarrySource({
    takeQuietCarried: (parentSessionId): readonly QuietCarryItem[] => {
      const items: QuietCarryItem[] = [];
      for (const child of registry.childrenOf([parentSessionId, PARENT_SDK])) {
        const held = child.heldCompletion;
        if (!held?.quiet) continue;
        const text = extractQuietCarriedText(held.envelope.text);
        if (text) {
          items.push({ childLabel: child.label, text });
        }
        const last = child.lastCompletion;
        registry.update(child.childSessionId, {
          heldCompletion: undefined,
          lastCompletion:
            last && last.turn > held.envelope.turn
              ? { ...last, delivered: true, quiet: true }
              : {
                  turn: held.envelope.turn,
                  verdict: held.envelope.verdict,
                  delivered: true,
                  quiet: true,
                },
        });
      }
      return items;
    },
  });

  const drainer = new ParentDeliveryDrainerService(
    logger,
    store,
    pump.adapter,
    null,
    null,
    registry,
    null,
    null,
    gate,
  );

  const manager = {
    findAgentInfo: jest.fn(() => undefined),
    recordAgentNote: jest.fn(),
    markReportDelivered: jest.fn(),
  } as unknown as AgentProcessManager;

  const files = new Map(
    Object.entries(options.existingFiles ?? {}).map(([k, v]) => [
      resolve(k),
      v,
    ]),
  );
  const fileSystem = {
    exists: jest.fn(async (p: string) => files.has(resolve(p))),
    stat: jest.fn(async (p: string) => {
      const entry = files.get(resolve(p));
      return {
        type: FileType.File,
        ctime: Date.parse(STARTED_AT),
        mtime: entry?.mtimeMs ?? Date.parse(STARTED_AT) + 5_000,
        size: entry?.size ?? 0,
      };
    }),
  } as unknown as IFileSystemProvider;

  const router = new AgentReportRouter(
    logger,
    manager,
    pump.adapter,
    registry,
    drainer,
    coalescer,
    null,
    null,
    gate,
    ledger,
  );

  const notifier = new LaneCompletionNotifier(
    logger,
    fileSystem,
    pump.adapter,
    () => null,
    drainer,
    () => null,
    coalescer,
    null,
    () => null,
    gate,
    ledger,
  );

  function addChild(
    childSessionId: string,
    label: string,
    overrides: {
      deliverables?: readonly string[];
      worktreePath?: string;
    } = {},
  ) {
    const reservation = registry.reserveSlot(5);
    if (!reservation) throw new Error('Expected registry slot');
    registry.add(
      {
        childSessionId,
        parentSessionId: PARENT,
        parentSdkSessionId: PARENT_SDK,
        label,
        task: `Task for ${label}`,
        branch: `feat/${label}`,
        baseRef: 'main',
        workspaceRoot: '/ws',
        worktreePath: overrides.worktreePath ?? `/ws-wt/${label}`,
        deliverables: overrides.deliverables ?? [],
        subagentPtahTools: 'available',
        startedAt: STARTED_AT,
        turnsSettled: 0,
        reportsDelivered: 0,
        reportsRefused: 0,
      },
      reservation,
    );
  }

  function subjectFor(
    childSessionId: string,
    overrides: Partial<SessionChildCompletionSubject> = {},
  ): SessionChildCompletionSubject {
    const child = registry.get(childSessionId);
    if (!child) throw new Error(`Missing child ${childSessionId}`);
    return {
      childSessionId,
      label: child.label,
      parentSessionIds: [child.parentSessionId, child.parentSdkSessionId ?? ''],
      task: child.task,
      deliverables: child.deliverables,
      worktreePath: child.worktreePath,
      branch: child.branch,
      startedAt: child.startedAt,
      reportsDelivered: child.reportsDelivered,
      ...(child.lastRecap ? { lastRecap: child.lastRecap } : {}),
      ...(child.lastRecapAt ? { lastRecapAt: child.lastRecapAt } : {}),
      ...(child.lastParentMessageAt
        ? { lastParentMessageAt: child.lastParentMessageAt }
        : {}),
      ...overrides,
    };
  }

  function settleFor(
    overrides: Partial<SessionChildSettle> = {},
  ): SessionChildSettle {
    return {
      turn: 1,
      status: 'completed',
      completedAt: new Date(Date.parse(STARTED_AT) + 10_000).toISOString(),
      ...overrides,
    };
  }

  function recordInRegistry(
    childSessionId: string,
    turn: number,
    delivery: SessionChildCompletionDelivery,
    recap?: string,
  ): SessionChildLastCompletion | undefined {
    if (recap) {
      registry.update(childSessionId, {
        lastRecap: recap,
        lastRecapAt: new Date().toISOString(),
      });
    }
    if (delivery.delivered && 'quiet' in delivery && delivery.quiet) {
      const existingHeld = registry.get(childSessionId)?.heldCompletion;
      const lastCompletion: SessionChildLastCompletion = {
        turn,
        verdict: delivery.envelope.verdict,
        delivered: true,
        quiet: true,
      };
      registry.update(childSessionId, {
        ...(!existingHeld
          ? {
              heldCompletion: {
                heldSince: new Date().toISOString(),
                envelope: delivery.envelope,
                quiet: true as const,
              },
            }
          : {}),
        lastCompletion,
      });
      return lastCompletion;
    }
    if (delivery.delivered) {
      const lastCompletion: SessionChildLastCompletion = {
        turn,
        verdict: delivery.envelope.verdict,
        delivered: true,
      };
      registry.update(childSessionId, {
        heldCompletion: undefined,
        lastCompletion,
      });
      return lastCompletion;
    }
    return undefined;
  }

  async function cleanup() {
    drainer.dispose();
    await coalescer.dispose();
    gate.clear();
  }

  return {
    logger,
    pump,
    storage,
    store,
    registry,
    coalescer,
    ledger,
    gate,
    drainer,
    router,
    notifier,
    files,
    addChild,
    subjectFor,
    settleFor,
    recordInRegistry,
    cleanup,
  };
}

describe('notice-join race & replay', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('(1) report (final:true) then completion -> ONE adapter message with report text and completion facts', async () => {
    const h = await createRaceHarness({
      existingFiles: { '/ws-wt/auth-fix/out.md': { size: 42 } },
    });
    h.addChild(CHILD_1, 'auth-fix', {
      deliverables: ['/ws-wt/auth-fix/out.md'],
    });

    const reportResult = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Implemented auth fix and verified unit tests.',
      final: true,
    });
    expect(reportResult).toEqual({
      delivered: false,
      pending: true,
      reason: 'held-for-completion',
      parentSessionId: PARENT,
    });
    expect(h.pump.sendMessageToSession).not.toHaveBeenCalled();

    const completionResult = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, { turnRecap: 'All tests passing.' }),
      h.settleFor({ turn: 1, status: 'completed' }),
    );
    expect(completionResult.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);

    const text = h.pump.releaseTurn() ?? '';
    expect(text).toContain('Closing report:');
    expect(text).toContain('Implemented auth fix and verified unit tests.');
    expect(text).toContain('status="completed"');
    expect(text).toContain('verdict="delivered"');
    expect(text).toContain('Branch: feat/auth-fix');
    expect(parseLaneEnvelope(text)?.kind).toBe('completed');
    expect(h.registry.get(CHILD_1)?.reportsDelivered).toBe(1);

    await h.cleanup();
  });

  it('(2) completion then report -> completion sent, report alone after the 120 s timer', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse(STARTED_AT) + 20_000);
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'auth-fix');

    const completionResult = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, {
        turnRecap: 'First turn settled.',
        lastRecap: 'First turn settled.',
      }),
      h.settleFor({ turn: 1 }),
    );
    expect(completionResult.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    const firstMsg = h.pump.releaseTurn() ?? '';
    expect(firstMsg).toContain('settled: completed');

    const reportResult = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Late closing report after settle.',
      final: true,
    });
    expect(reportResult).toEqual({
      delivered: false,
      pending: true,
      reason: 'held-for-completion',
      parentSessionId: PARENT,
    });
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    await flushMicrotasks();

    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    const secondMsg = h.pump.releaseTurn() ?? '';
    expect(secondMsg).toContain('Late closing report after settle.');
    expect(parseLaneEnvelope(secondMsg)?.kind).toBe('report');

    await h.cleanup();
  });

  it('(3) two children at once -> one adapter call, two headers', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'child-one');
    h.addChild(CHILD_2, 'child-two');

    const [r1, r2] = await Promise.all([
      h.router.deliver({ childSessionId: CHILD_1, message: 'Message from 1' }),
      h.router.deliver({ childSessionId: CHILD_2, message: 'Message from 2' }),
    ]);
    expect(r1.delivered).toBe(true);
    expect(r2.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);

    const rendered = h.pump.releaseTurn() ?? '';
    expect(rendered.startsWith('Notices while you were busy (2):')).toBe(true);
    expect(rendered).toContain('--- Notice 1 of 2: session · child-one ---');
    expect(rendered).toContain('--- Notice 2 of 2: session · child-two ---');
    expect(rendered).toContain('Message from 1');
    expect(rendered).toContain('Message from 2');
    expect(parseJoinedLaneNotices(rendered)).toHaveLength(2);

    await h.cleanup();
  });

  it('(4) parent busy: three notices before pump releases -> one turn, in order, no cut; notice after release opens second turn', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'alpha');
    h.addChild(CHILD_2, 'beta');

    await h.router.deliver({ childSessionId: CHILD_1, message: 'Notice-One' });
    await h.router.deliver({ childSessionId: CHILD_2, message: 'Notice-Two' });
    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Notice-Three',
    });

    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    const firstTurn = h.pump.releaseTurn() ?? '';
    const idx1 = firstTurn.indexOf('Notice-One');
    const idx2 = firstTurn.indexOf('Notice-Two');
    const idx3 = firstTurn.indexOf('Notice-Three');
    expect(idx1).toBeGreaterThan(-1);
    expect(idx2).toBeGreaterThan(idx1);
    expect(idx3).toBeGreaterThan(idx2);
    expect(parseJoinedLaneNotices(firstTurn)).toHaveLength(3);

    await h.router.deliver({ childSessionId: CHILD_2, message: 'Notice-Four' });
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    const secondTurn = h.pump.releaseTurn() ?? '';
    expect(secondTurn).toContain('Notice-Four');
    expect(parseLaneEnvelope(secondTurn)?.kind).toBe('report');

    await h.cleanup();
  });

  it('(5) restart between report and completion: dispose flushes held report durably with no loss', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'restart-child');

    const held = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Flushed before shutdown',
      final: true,
    });
    expect(held).toMatchObject({
      delivered: false,
      pending: true,
      reason: 'held-for-completion',
    });
    expect(h.store.list()).toHaveLength(0);

    // Simulate shutdown: drainer stops and parent goes offline, coalescer flushes durably.
    h.pump.active.delete(PARENT);
    h.drainer.dispose();
    await h.coalescer.dispose();

    const savedRows = h.store.list(PARENT_SDK);
    expect(savedRows).toHaveLength(1);
    expect(await h.store.getBody(savedRows[0].id)).toContain(
      'Flushed before shutdown',
    );

    // Simulate host restart with the same persistent storage and active parent.
    const restartedStore = new ParentEnvelopeStoreService(h.logger, h.storage);
    await restartedStore.ready;
    const restartedDrainer = new ParentDeliveryDrainerService(
      h.logger,
      restartedStore,
      h.pump.adapter,
      null,
      null,
      h.registry,
      null,
      null,
      h.gate,
    );
    h.pump.active.add(PARENT_SDK);
    await restartedDrainer.drain(PARENT_SDK);

    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.pump.releaseTurn()).toContain('Flushed before shutdown');
    restartedDrainer.dispose();
    h.gate.clear();
  });

  it('(6) parent message between report and completion -> completion wakes', async () => {
    jest.useFakeTimers();
    const baseMs = Date.parse(STARTED_AT) + 10_000;
    jest.setSystemTime(baseMs);
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'messaged-child');

    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Progress report',
    });
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    h.pump.releaseTurn();

    const parentMessagedAt = new Date(baseMs + 5_000).toISOString();
    h.registry.update(CHILD_1, { lastParentMessageAt: parentMessagedAt });
    jest.setSystemTime(baseMs + 10_000);

    const completion = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, {
        turnRecap: 'Ack.',
        lastRecap: 'Ack.',
      }),
      h.settleFor({
        turn: 1,
        completedAt: new Date(baseMs + 10_000).toISOString(),
      }),
    );

    expect(completion.delivered).toBe(true);
    expect('quiet' in completion && completion.quiet).toBeFalsy();
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    expect(h.pump.releaseTurn()).toContain('settled: completed');

    await h.cleanup();
  });

  it('(7) REPLAY: blocker report, paraphrased turn 1, empty turn 2, repeated turn 3 -> 1 wake, 3 quiet completions, next batch carries note once', async () => {
    jest.useFakeTimers();
    const baseMs = Date.parse(STARTED_AT) + 10_000;
    jest.setSystemTime(baseMs);
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'replay-child');
    h.addChild(CHILD_2, 'other-child');

    // 1. Blocker report without final -> wakes parent once.
    const r1 = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Blocked on upstream API credentials.',
    });
    expect(r1.delivered).toBe(true);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    const firstTurnText = h.pump.releaseTurn() ?? '';
    expect(firstTurnText).toContain('Blocked on upstream API credentials.');

    const quietHistory: SessionChildLastCompletion[] = [];

    // 2. Completion turn 1 with a paraphrase -> quiet, carried.
    jest.setSystemTime(baseMs + 5_000);
    const paraphrase =
      'Still waiting on the upstream API keys before continuing.';
    const d1 = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, {
        turnRecap: paraphrase,
        lastRecap: paraphrase,
      }),
      h.settleFor({
        turn: 1,
        completedAt: new Date(baseMs + 5_000).toISOString(),
      }),
    );
    expect(d1).toMatchObject({ delivered: true, quiet: true });
    const lc1 = h.recordInRegistry(CHILD_1, 1, d1, paraphrase);
    if (lc1) quietHistory.push(lc1);

    // 3. Completion turn 2 with empty recap -> quiet.
    jest.setSystemTime(baseMs + 10_000);
    const d2 = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, {
        turnRecap: undefined,
        lastRecap: paraphrase,
      }),
      h.settleFor({
        turn: 2,
        completedAt: new Date(baseMs + 10_000).toISOString(),
      }),
    );
    expect(d2).toMatchObject({ delivered: true, quiet: true });
    const lc2 = h.recordInRegistry(CHILD_1, 2, d2);
    if (lc2) quietHistory.push(lc2);

    // 4. Completion turn 3 with old recap text again -> quiet.
    jest.setSystemTime(baseMs + 15_000);
    const d3 = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, {
        turnRecap: paraphrase,
        lastRecap: paraphrase,
      }),
      h.settleFor({
        turn: 3,
        completedAt: new Date(baseMs + 15_000).toISOString(),
      }),
    );
    expect(d3).toMatchObject({ delivered: true, quiet: true });
    const lc3 = h.recordInRegistry(CHILD_1, 3, d3, paraphrase);
    if (lc3) quietHistory.push(lc3);

    // Parent received exactly ONE message from replay-child.
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(quietHistory.filter((c) => c.quiet)).toHaveLength(3);
    expect(h.registry.get(CHILD_1)?.lastCompletion).toEqual({
      turn: 3,
      verdict: 'unverified',
      delivered: true,
      quiet: true,
    });

    // Next notice batch for the parent carries the "Not new" section once and parses cleanly.
    await h.router.deliver({
      childSessionId: CHILD_2,
      message: 'Unrelated child update.',
    });
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
    const batchText = h.pump.releaseTurn() ?? '';
    expect(batchText).toContain('Unrelated child update.');
    expect(batchText).toContain('--- Not new, written after the report ---');
    expect(parseJoinedLaneNotices(batchText)).toHaveLength(1);
    const carriedMatches = batchText.match(
      /Not new, written after the report \(replay-child\): Still waiting on the upstream API keys before continuing\./g,
    );
    expect(carriedMatches).toHaveLength(1);

    // Subsequent batch does not repeat the already handed-over carried note.
    await h.router.deliver({
      childSessionId: CHILD_2,
      message: 'Second unrelated update.',
    });
    const nextBatchText = h.pump.releaseTurn() ?? '';
    expect(nextBatchText).not.toContain('Not new, written after the report');

    await h.cleanup();
  });

  describe('(8) negative cases each wake once', () => {
    it('wakes on failed completion after a report', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'fail-child');
      await h.router.deliver({ childSessionId: CHILD_1, message: 'Working' });
      h.pump.releaseTurn();

      const res = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, { turnRecap: 'Crashed' }),
        h.settleFor({ turn: 1, status: 'failed', cause: 'provider-error' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });

    it('wakes when completion arrives 11 minutes after the report', async () => {
      jest.useFakeTimers();
      const baseMs = Date.parse(STARTED_AT) + 10_000;
      jest.setSystemTime(baseMs);
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'slow-child');

      await h.router.deliver({ childSessionId: CHILD_1, message: 'Started' });
      h.pump.releaseTurn();

      const elevenMinutesLater = baseMs + QUIET_AFTER_REPORT_MAX_MS + 60_000;
      jest.setSystemTime(elevenMinutesLater);
      const res = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, { turnRecap: 'Finished later' }),
        h.settleFor({
          turn: 1,
          completedAt: new Date(elevenMinutesLater).toISOString(),
        }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });

    it('wakes on a new recap when there is no report in the turn', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'recap-child');

      const t1 = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, { turnRecap: 'First outcome' }),
        h.settleFor({ turn: 1 }),
      );
      expect(t1.delivered).toBe(true);
      h.pump.releaseTurn();

      const t2 = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, { turnRecap: 'Brand new discovery on turn 2' }),
        h.settleFor({ turn: 2 }),
      );
      expect(t2.delivered).toBe(true);
      expect('quiet' in t2 && t2.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });

    it('wakes on missing deliverable even after a report', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'missing-deliv-child', {
        deliverables: ['/ws-wt/missing-deliv-child/missing.md'],
      });
      await h.router.deliver({
        childSessionId: CHILD_1,
        message: 'Claimed done',
      });
      h.pump.releaseTurn();

      const res = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, { turnRecap: 'All done' }),
        h.settleFor({ turn: 1, status: 'completed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });

    it('wakes when child has a pending question even after a report', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'question-child');
      await h.router.deliver({
        childSessionId: CHILD_1,
        message: 'Waiting for answer',
      });
      h.pump.releaseTurn();

      const res = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, {
          turnRecap: 'Waiting for answer',
          pendingInput: true,
        }),
        h.settleFor({ turn: 1, status: 'completed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });

    it('wakes when child has a pending permission even after a report', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'permission-child');
      await h.router.deliver({
        childSessionId: CHILD_1,
        message: 'Need tool approval',
      });
      h.pump.releaseTurn();

      const res = await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1, {
          turnRecap: 'Need tool approval',
          pendingInput: true,
        }),
        h.settleFor({ turn: 1, status: 'completed' }),
      );
      expect(res.delivered).toBe(true);
      expect('quiet' in res && res.quiet).toBeFalsy();
      expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(2);
      await h.cleanup();
    });
  });

  it('(9) head send failure rejects joined callers and held closing report is flushed durably (not lost)', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'head-fail-child');
    h.addChild(CHILD_2, 'joined-child');

    // Hold a final report for CHILD_1.
    const held = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Critical closing report',
      final: true,
    });
    expect(held.reason).toBe('held-for-completion');

    // Defer the head send so CHILD_1 completion (head) and CHILD_2 report (joined) share one batch.
    const pendingHead = h.pump.deferNextSend();
    const completionPromise = h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1),
      h.settleFor({ turn: 1 }),
    );
    await flushMicrotasks();
    const joinedPromise = h.router.deliver({
      childSessionId: CHILD_2,
      message: 'Joined sibling notice',
    });
    await flushMicrotasks();

    pendingHead.reject(new Error('adapter send failed'));

    const [completionRes, joinedRes] = await Promise.all([
      completionPromise,
      joinedPromise,
    ]);
    expect(completionRes).toMatchObject({
      delivered: false,
      reason: 'delivery-failed',
    });
    expect(joinedRes).toMatchObject({
      delivered: false,
      reason: 'delivery-failed',
    });

    // The held report was flushed durably via deliverStandalone and is not lost!
    const rows = h.store.list(PARENT);
    expect(rows).toHaveLength(1);
    expect(await h.store.getBody(rows[0].id)).toContain(
      'Critical closing report',
    );
    // And the refused completion envelope does NOT swallow the closing report.
    if (
      completionRes.delivered ||
      completionRes.reason === 'already-signalled'
    ) {
      throw new Error('Expected refused completion');
    }
    expect(completionRes.envelope.text).not.toContain('Closing report:');

    await h.cleanup();
  });

  it('(10) held report with a refused completion (inactive parent) goes alone and durable', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'offline-parent-child');

    const held = await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Standalone durable report',
      final: true,
    });
    expect(held.reason).toBe('held-for-completion');

    // Parent goes offline before completion settles.
    h.pump.active.delete(PARENT);
    const completion = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1),
      h.settleFor({ turn: 1 }),
    );

    expect(completion).toMatchObject({
      delivered: false,
      reason: 'parent-session-not-active',
    });
    if (completion.delivered || completion.reason === 'already-signalled') {
      throw new Error('Expected refused completion');
    }
    expect(completion.envelope.text).not.toContain('Closing report:');

    // Held report was queued durably in parentDelivery for the offline parent.
    const rows = h.store.list(PARENT_SDK);
    expect(rows).toHaveLength(1);
    expect(await h.store.getBody(rows[0].id)).toContain(
      'Standalone durable report',
    );

    // When parent becomes active again, drainer delivers the report.
    h.pump.active.add(PARENT_SDK);
    await h.drainer.drain(PARENT_SDK);
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.pump.releaseTurn()).toContain('Standalone durable report');

    await h.cleanup();
  });
});
