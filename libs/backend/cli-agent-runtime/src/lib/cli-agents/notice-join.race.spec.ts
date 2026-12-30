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
  HELD_REPORT_RETRY_DELAYS_MS,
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
const NEW_PARENT = '33333333-2222-4333-8444-555555555555';
const LANE = '44444444-2222-4333-8444-555555555555';
const CHILD_1 = 'aaaaaaaa-2222-4333-8444-555555555555';
const CHILD_2 = 'bbbbbbbb-2222-4333-8444-555555555555';
const CHILD_1_SDK = 'cccccccc-2222-4333-8444-555555555555';
const CHILD_2_SDK = 'dddddddd-2222-4333-8444-555555555555';
const RESUMED_TAB = 'eeeeeeee-2222-4333-8444-555555555555';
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
    /** Session lifecycle records: tab id → SDK session id. */
    lifecycleSessions?: ReadonlyMap<string, string>;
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
          items.push({
            childSessionId: child.childSessionId,
            childLabel: child.label,
            text,
          });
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
    options.lifecycleSessions
      ? ({
          find: (id: string) => {
            const realSessionId = options.lifecycleSessions?.get(id);
            return realSessionId ? { realSessionId } : undefined;
          },
        } as never)
      : null,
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
  // The spawner counts the turn as settled in the same tick as its signal.
  const signal = notifier.signalSessionChild.bind(notifier);
  notifier.signalSessionChild = (subject, settle) => {
    registry.update(subject.childSessionId, { turnsSettled: settle.turn });
    return signal(subject, settle);
  };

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
    manager,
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

  it('(A) a second different final report flushes the held one without deadlock, each exactly once', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse(STARTED_AT));
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'two-finals');
    const deliver = (message: string) =>
      h.router.deliver({ childSessionId: CHILD_1, message, final: true });

    await deliver('First closing report');
    let second: unknown;
    void deliver('Second closing report').then((result) => {
      second = result;
    });
    await jest.advanceTimersByTimeAsync(1_000);
    expect(second).toMatchObject({
      pending: true,
      reason: 'held-for-completion',
    });

    // The timer flush does not own the chain; it must still complete.
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    await flushMicrotasks();
    const sent: string[] = [];
    for (let text = h.pump.releaseTurn(); text; text = h.pump.releaseTurn())
      sent.push(text);
    const all = sent.join('\n');
    expect(all.split('First closing report')).toHaveLength(2);
    expect(all.split('Second closing report')).toHaveLength(2);
    expect(h.registry.get(CHILD_1)?.reportsDelivered).toBe(2);

    await h.cleanup();
  });

  it('(B) keeps a held child report when the inbox refuses it and delivers it on the retry', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse(STARTED_AT));
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'inbox-refusal');
    jest
      .spyOn(h.drainer, 'enqueueAdmitted')
      .mockResolvedValueOnce({ refused: 'storage-unavailable' });
    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Report the inbox refused once',
      final: true,
    });
    await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
    expect(h.pump.sendMessageToSession).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(HELD_REPORT_RETRY_DELAYS_MS[0]);
    await flushMicrotasks();
    expect(h.pump.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(h.pump.releaseTurn()).toContain('Report the inbox refused once');
    await h.cleanup();
  });

  it('(D) a joined closing report keeps its summary', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'with-summary');
    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'See result.md',
      summary: 'Review is blocked',
      final: true,
    });
    await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1),
      h.settleFor({ turn: 1 }),
    );
    expect(h.pump.releaseTurn()).toContain(
      'Closing report:\nReview is blocked\n\nSee result.md',
    );
    await h.cleanup();
  });

  it('(E) a report of the next turn neither joins, quiets nor is cleared by the completion of this turn', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'two-turns');
    // Turn 1 settled; its completion is late and turn 2 already reports.
    h.registry.update(CHILD_1, { turnsSettled: 1 });
    await h.router.deliver({ childSessionId: CHILD_1, message: 'Turn 2 news' });
    h.pump.releaseTurn();
    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Turn 2 closing',
      final: true,
    });

    const turn1 = await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, { turnRecap: 'Turn 1 recap' }),
      h.settleFor({ turn: 1 }),
    );
    expect(turn1).toMatchObject({ delivered: true });
    expect(turn1).not.toHaveProperty('quiet');
    expect(h.pump.releaseTurn()).not.toContain('Turn 2 closing');
    expect(h.ledger.snapshot(CHILD_1)?.openReports).toMatchObject([
      { text: 'Turn 2 news', turn: 2 },
    ]);

    await h.notifier.signalSessionChild(
      h.subjectFor(CHILD_1, { turnRecap: 'Turn 2 recap' }),
      h.settleFor({ turn: 2 }),
    );
    expect(h.pump.releaseTurn()).toContain('Closing report:\nTurn 2 closing');
    expect(h.ledger.snapshot(CHILD_1)?.openReports).toBeUndefined();
    await h.cleanup();
  });

  it('(H) shutdown saves a held report as pending and sends nothing into the parent that still runs', async () => {
    const h = await createRaceHarness();
    h.addChild(CHILD_1, 'quit-child');
    await h.router.deliver({
      childSessionId: CHILD_1,
      message: 'Saved for the next start',
      final: true,
    });
    expect(h.pump.adapter.isSessionActive(PARENT as never)).toBe(true);

    await h.notifier.dispose();
    await flushMicrotasks();
    expect(h.pump.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.store.list().map((row) => row.state)).toEqual(['pending']);
    await h.cleanup();
  });

  describe('round 2: one ordered queue per child', () => {
    type Harness = Awaited<ReturnType<typeof createRaceHarness>>;

    beforeEach(() => {
      jest.useFakeTimers();
      jest.setSystemTime(Date.parse(STARTED_AT));
    });

    const final = (h: Harness, message: string) =>
      h.router.deliver({ childSessionId: CHILD_1, message, final: true });

    const refuseNextSave = (h: Harness) =>
      jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockResolvedValueOnce({ refused: 'storage-unavailable' });

    async function sentTexts(h: Harness): Promise<string[]> {
      await jest.advanceTimersByTimeAsync(3_600_000);
      const sent: string[] = [];
      for (let text = h.pump.releaseTurn(); text; text = h.pump.releaseTurn())
        sent.push(text);
      return sent;
    }

    /** The gate can join more than one notice into one turn. */
    const noticeCount = (sent: readonly string[]): number =>
      sent.join('\n').match(/<agent-(?:report|lane-completed) /g)?.length ?? 0;

    const laneInfo = {
      agentId: LANE,
      cli: 'codex',
      task: 'Lane task',
      status: 'running',
      startedAt: STARTED_AT,
      parentSessionId: PARENT,
      turnSeq: 1,
    };

    it('(1a) the completion takes a report that waits for a retry: one notice', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'retry-join');
      refuseNextSave(h);
      await final(h, 'Waiting closing report');
      await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);

      await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1),
        h.settleFor({ turn: 1 }),
      );
      const sent = await sentTexts(h);
      expect(noticeCount(sent)).toBe(1);
      expect(sent[0]).toContain('Closing report:\nWaiting closing report');
      await h.cleanup();
    });

    it('(1b) a newer final report does not pass an older one that waits for a retry', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'retry-order');
      jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockResolvedValueOnce({ refused: 'storage-unavailable' })
        .mockResolvedValueOnce({ refused: 'storage-unavailable' })
        .mockResolvedValueOnce({ refused: 'storage-unavailable' });
      await final(h, 'Older report');
      // The older report now waits 300 s for its last attempt.
      await jest.advanceTimersByTimeAsync(
        AGENT_REPORT_COALESCE_WINDOW_MS +
          HELD_REPORT_RETRY_DELAYS_MS[0] +
          HELD_REPORT_RETRY_DELAYS_MS[1],
      );
      expect(await final(h, 'Newer report')).toMatchObject({ pending: true });

      const all = (await sentTexts(h)).join('\n');
      expect(all.match(/Older report|Newer report/g)).toEqual([
        'Older report',
        'Newer report',
      ]);
      await h.cleanup();
    });

    it('(1c) the completion joins every report of its turn, in order', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'two-reports');
      await final(h, 'First closing report');
      await final(h, 'Second closing report');
      await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1),
        h.settleFor({ turn: 1 }),
      );
      const sent = await sentTexts(h);
      expect(noticeCount(sent)).toBe(1);
      expect(sent[0]).toContain(
        'Closing report:\nFirst closing report\n\nSecond closing report',
      );
      expect(sent[0]).toContain('Reports sent by this child so far: 2.');
      expect(h.registry.get(CHILD_1)?.reportsDelivered).toBe(2);
      await h.cleanup();
    });

    it('(1d) a completion that arrives during the window flush waits for it: one notice', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'flush-running');
      let finishSave!: () => void;
      const enqueue = h.drainer.enqueueAdmitted.bind(h.drainer);
      jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockImplementationOnce(async (...args) => {
          await new Promise<void>((resolve) => (finishSave = resolve));
          return enqueue(...args);
        });
      await final(h, 'Report in flight');
      await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
      const completion = h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1),
        h.settleFor({ turn: 1, completedAt: new Date().toISOString() }),
      );
      await flushMicrotasks(20);
      finishSave();
      expect(await completion).toMatchObject({ delivered: true, quiet: true });
      const sent = await sentTexts(h);
      expect(noticeCount(sent)).toBe(1);
      expect(sent[0]).toContain('Report in flight');
      await h.cleanup();
    });

    it('(1e) reports that are too large together go alone before the completion', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'large-reports');
      await final(h, `First ${'x'.repeat(600_000)}`);
      await final(h, `Second ${'x'.repeat(600_000)}`);
      await h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1),
        h.settleFor({ turn: 1 }),
      );
      const all = (await sentTexts(h)).join('\n');
      expect(all.match(/First|Second/g)).toEqual(['First', 'Second']);
      expect(all).not.toContain('Closing report:');
      await h.cleanup();
    });

    it('(1f) a lane completion does not take the report of the next lane turn', async () => {
      const h = await createRaceHarness();
      (h.manager.findAgentInfo as jest.Mock).mockReturnValue({
        ...laneInfo,
        turnSeq: 2,
      });
      await h.router.deliver({ agentId: LANE, message: 'Next', final: true });
      await h.notifier.signal({
        ...laneInfo,
        status: 'completed',
        completedAt: STARTED_AT,
      } as never);
      expect(h.pump.releaseTurn()).not.toContain('Closing report:');
      expect(h.coalescer.pending(LANE)).toHaveLength(1);
      await h.cleanup();
    });

    it('(2) a failed completion puts its report back before the report of the next turn', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'failed-send');
      await final(h, 'Turn 1 report');
      const send = h.pump.deferNextSend();
      const completion = h.notifier.signalSessionChild(
        h.subjectFor(CHILD_1),
        h.settleFor({ turn: 1 }),
      );
      await flushMicrotasks(20);
      await final(h, 'Turn 2 report');
      refuseNextSave(h);
      send.reject(new Error('adapter send failed'));
      expect(await completion).toMatchObject({ reason: 'delivery-failed' });
      await flushMicrotasks(20);
      // Neither report went out: turn 2 keeps its window, turn 1 its retry.
      expect(h.store.list()).toHaveLength(0);

      const all = (await sentTexts(h)).join('\n');
      expect(all.match(/Turn \d report/g)).toEqual([
        'Turn 1 report',
        'Turn 2 report',
      ]);
      await h.cleanup();
    });

    it('(3) a handoff during the flush: the report reaches the new owner one time', async () => {
      const h = await createRaceHarness({ activeIds: [PARENT, NEW_PARENT] });
      h.addChild(CHILD_1, 'handed-off');
      const enqueue = h.drainer.enqueueAdmitted.bind(h.drainer);
      jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockImplementationOnce((...args) => {
          h.registry.reparent(CHILD_1, NEW_PARENT, undefined);
          return enqueue(...args);
        });
      await final(h, 'Report during the handoff');
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(h.pump.queue.map((turn) => turn.target)).toEqual([NEW_PARENT]);
      expect(h.pump.releaseTurn()).toContain('Report during the handoff');
      await h.cleanup();
    });

    it('(3) a handoff during the shutdown flush saves the report for the new owner', async () => {
      const h = await createRaceHarness({ activeIds: [PARENT, NEW_PARENT] });
      h.addChild(CHILD_1, 'handed-off-at-quit');
      const enqueue = h.drainer.enqueueAdmitted.bind(h.drainer);
      jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockImplementationOnce((...args) => {
          h.registry.reparent(CHILD_1, NEW_PARENT, undefined);
          return enqueue(...args);
        });
      await final(h, 'Report at quit');
      await h.notifier.dispose();
      expect(h.store.list().map((row) => row.parentSessionId)).toEqual([
        NEW_PARENT,
      ]);
      await h.cleanup();
    });

    it('(4) a report of the next turn does not wake the parent again for this turn', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'two-direct');
      await h.router.deliver({ childSessionId: CHILD_1, message: 'Turn 1' });
      h.registry.update(CHILD_1, { turnsSettled: 1 });
      await h.router.deliver({ childSessionId: CHILD_1, message: 'Turn 2' });
      const complete = (turn: number) =>
        h.notifier.signalSessionChild(
          h.subjectFor(CHILD_1),
          h.settleFor({ turn }),
        );
      expect(await complete(1)).toMatchObject({ quiet: true });
      expect(await complete(2)).toMatchObject({ quiet: true });
      expect(noticeCount(await sentTexts(h))).toBe(2);
      await h.cleanup();
    });

    it('(5) a deleted parent ends a held child report at once with one error', async () => {
      const h = await createRaceHarness();
      h.addChild(CHILD_1, 'deleted-parent');
      const save = jest
        .spyOn(h.drainer, 'enqueueAdmitted')
        .mockResolvedValue({ refused: 'parent-session-deleted' });
      await final(h, 'No parent left');
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(save).toHaveBeenCalledTimes(1);
      expect(h.logger.error).toHaveBeenCalledTimes(1);
      await h.cleanup();
    });

    it('(5) a deleted parent ends a held lane report at once with one log line', async () => {
      const h = await createRaceHarness();
      (h.manager.findAgentInfo as jest.Mock).mockReturnValue(laneInfo);
      const save = jest
        .spyOn(h.drainer, 'enqueue')
        .mockResolvedValue({ refused: 'parent-session-deleted' });
      await h.router.deliver({ agentId: LANE, message: 'Done', final: true });
      await jest.advanceTimersByTimeAsync(3_600_000);
      expect(save).toHaveBeenCalledTimes(1);
      expect(h.logger.warn).not.toHaveBeenCalled();
      expect(h.logger.error).toHaveBeenCalledTimes(1);
      await h.cleanup();
    });

    it('(3) a held lane report goes to the parent that owns the lane at the flush', async () => {
      const h = await createRaceHarness({ activeIds: [PARENT, NEW_PARENT] });
      const find = h.manager.findAgentInfo as jest.Mock;
      find.mockReturnValue(laneInfo);
      await h.router.deliver({ agentId: LANE, message: 'Done', final: true });
      find.mockReturnValue({ ...laneInfo, parentSessionId: NEW_PARENT });
      await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
      expect(h.pump.queue.map((turn) => turn.target)).toEqual([NEW_PARENT]);
      await h.cleanup();
    });

    describe('round 3: a held report of a child resumed in a new tab', () => {
      /** The report is held for the child; then its tab leaves the lifecycle. */
      async function heldThenTabGone() {
        const tabs = new Map([[RESUMED_TAB, CHILD_1_SDK]]);
        const h = await createRaceHarness({ lifecycleSessions: tabs });
        h.addChild(CHILD_1, 'resumed');
        h.addChild(CHILD_2, 'sibling');
        h.registry.update(CHILD_1, { sdkSessionId: CHILD_1_SDK });
        h.registry.update(CHILD_2, { sdkSessionId: CHILD_2_SDK });
        expect(
          await h.router.deliver({
            childSessionId: RESUMED_TAB,
            message: 'Resumed report',
            final: true,
          }),
        ).toMatchObject({ pending: true });
        tabs.clear();
        return { h, tabs };
      }

      const expectSentOnce = (h: Harness, text: string) => {
        expect(text.match(/Resumed report/g)).toHaveLength(1);
        expect(text).toContain(`agent-id="${CHILD_1}"`);
        expect(h.logger.error).not.toHaveBeenCalled();
      };

      it('(F1) reaches the parent at the end of the window', async () => {
        const { h } = await heldThenTabGone();
        expectSentOnce(h, (await sentTexts(h)).join('\n'));
        await h.cleanup();
      });

      it('(F1) is saved by the shutdown flush', async () => {
        const { h } = await heldThenTabGone();
        await h.notifier.dispose();
        const rows = h.store.list(PARENT);
        expect(rows).toHaveLength(1);
        expectSentOnce(h, (await h.store.getBody(rows[0].id)) ?? '');
        await h.cleanup();
      });

      it('(F1) goes alone when its completion is refused', async () => {
        const { h } = await heldThenTabGone();
        h.pump.sendMessageToSession.mockRejectedValueOnce(
          new Error('adapter send failed'),
        );
        expect(
          await h.notifier.signalSessionChild(
            h.subjectFor(CHILD_1),
            h.settleFor({ turn: 1 }),
          ),
        ).toMatchObject({ reason: 'delivery-failed' });
        expectSentOnce(h, (await sentTexts(h)).join('\n'));
        await h.cleanup();
      });

      it('(F1) stays with its child when the tab later runs another child', async () => {
        const { h, tabs } = await heldThenTabGone();
        tabs.set(RESUMED_TAB, CHILD_2_SDK);
        expectSentOnce(h, (await sentTexts(h)).join('\n'));
        expect(h.registry.get(CHILD_1)?.reportsDelivered).toBe(1);
        expect(h.registry.get(CHILD_2)?.reportsDelivered).toBe(0);
        await h.cleanup();
      });

      it('(F1) a new report from the unknown tab is still refused', async () => {
        const { h } = await heldThenTabGone();
        for (const final of [true, false])
          expect(
            await h.router.deliver({
              childSessionId: RESUMED_TAB,
              message: 'From an unknown tab',
              final,
            }),
          ).toMatchObject({ delivered: false, reason: 'unattributed-caller' });
        expect(h.coalescer.pending(`session:${CHILD_1}`)).toHaveLength(1);
        await h.cleanup();
      });
    });

    describe('round 3: a report without final behind a held final report', () => {
      const kinds = [
        ['lane', { agentId: LANE }, LANE],
        ['child session', { childSessionId: CHILD_1 }, `session:${CHILD_1}`],
      ] as const;

      async function harness() {
        const h = await createRaceHarness();
        h.addChild(CHILD_1, 'plain-after-final');
        (h.manager.findAgentInfo as jest.Mock).mockImplementation(
          (id: string) => (id === LANE ? laneInfo : undefined),
        );
        return h;
      }

      const order = (sent: readonly string[]) =>
        sent.join('\n').match(/Final report|Plain report/g);

      it.each(kinds)(
        '(F2) %s: both go at once, in order, each one time',
        async (_kind, caller, key) => {
          const h = await harness();
          await h.router.deliver({
            ...caller,
            message: 'Final report',
            final: true,
          });
          const plain = await h.router.deliver({
            ...caller,
            message: 'Plain report',
          });
          expect(plain).toMatchObject({ delivered: false, pending: true });
          expect(plain.reason).toBeUndefined();

          // Far less than the hold window.
          await jest.advanceTimersByTimeAsync(1_000);
          expect(h.coalescer.pending(key)).toEqual([]);
          expect(order(await sentTexts(h))).toEqual([
            'Final report',
            'Plain report',
          ]);
          await h.cleanup();
        },
      );

      it.each(kinds)(
        '(F2) %s: the shutdown flush saves both in order',
        async (_kind, caller) => {
          const h = await harness();
          await h.router.deliver({
            ...caller,
            message: 'Final report',
            final: true,
          });
          await h.router.deliver({ ...caller, message: 'Plain report' });
          await h.notifier.dispose();
          const bodies = await Promise.all(
            h.store.list(PARENT).map((row) => h.store.getBody(row.id)),
          );
          expect(order(bodies.map((body) => body ?? ''))).toEqual([
            'Final report',
            'Plain report',
          ]);
          await h.cleanup();
        },
      );

      it('(F2) a plain report waits for the completion that carries the final one', async () => {
        const h = await harness();
        await final(h, 'Final report');
        const send = h.pump.deferNextSend();
        const completion = h.notifier.signalSessionChild(
          h.subjectFor(CHILD_1),
          h.settleFor({ turn: 1 }),
        );
        await flushMicrotasks(20);
        await h.router.deliver({
          childSessionId: CHILD_1,
          message: 'Plain report',
        });
        await jest.advanceTimersByTimeAsync(1_000);
        expect(h.pump.queue).toHaveLength(0);
        send.resolve();
        expect(await completion).toMatchObject({ delivered: true });
        expect(order(await sentTexts(h))).toEqual([
          'Final report',
          'Plain report',
        ]);
        await h.cleanup();
      });

      it('(F2) a plain report does not use up the retries of the final one', async () => {
        const h = await harness();
        const save = refuseNextSave(h);
        await final(h, 'Final report');
        await jest.advanceTimersByTimeAsync(AGENT_REPORT_COALESCE_WINDOW_MS);
        await h.router.deliver({
          childSessionId: CHILD_1,
          message: 'Plain report',
        });
        await jest.advanceTimersByTimeAsync(1_000);
        expect(save).toHaveBeenCalledTimes(1);
        expect(order(await sentTexts(h))).toEqual([
          'Final report',
          'Plain report',
        ]);
        await h.cleanup();
      });
    });

    describe('round 3: the same final text from a later turn', () => {
      it('(F3) child session: each completion carries the report of its turn', async () => {
        const h = await createRaceHarness();
        h.addChild(CHILD_1, 'same-text');
        await final(h, 'Done.');
        const send = h.pump.deferNextSend();
        const first = h.notifier.signalSessionChild(
          h.subjectFor(CHILD_1),
          h.settleFor({ turn: 1 }),
        );
        // Past the window of the separate check for a recent identical report.
        await jest.advanceTimersByTimeAsync(61_000);
        expect(await final(h, 'Done.')).toMatchObject({ pending: true });
        expect(await final(h, 'Done.')).toMatchObject({
          reason: 'duplicate-report',
        });
        send.resolve();
        await first;
        await h.notifier.signalSessionChild(
          h.subjectFor(CHILD_1),
          h.settleFor({ turn: 2 }),
        );
        const all = (await sentTexts(h)).join('\n');
        expect(all.match(/Closing report:\nDone\./g)).toHaveLength(2);
        await h.cleanup();
      });

      it('(F3) lane: a repeat in the same turn is refused, one of the next turn is held', async () => {
        const h = await createRaceHarness();
        const find = h.manager.findAgentInfo as jest.Mock;
        const report = () =>
          h.router.deliver({ agentId: LANE, message: 'Done.', final: true });
        find.mockReturnValue(laneInfo);
        await report();
        expect(await report()).toMatchObject({ reason: 'duplicate-report' });
        find.mockReturnValue({ ...laneInfo, turnSeq: 2 });
        expect(await report()).toMatchObject({ pending: true });
        expect(h.coalescer.pending(LANE).map((held) => held.turn)).toEqual([
          1, 2,
        ]);
        await h.cleanup();
      });
    });
  });
});
