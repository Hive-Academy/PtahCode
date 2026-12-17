/**
 * StreamTransformer live session-stats wiring (TASK_2026_626, Component 4).
 *
 * Drives a scripted `sdkQuery` against the REAL SessionStatsOwnerService,
 * with jest fake timers for the publisher's throttle:
 * - assistant frames (main loop and subagents, deduped per message id) feed a
 *   provisional snapshot; `task_started` / `recordAgent` publish the agent
 *   count in either order;
 * - every exit of the result branch settles a shown estimate exactly once,
 *   with a higher revision and no `context`, while `onResultStats` gets the
 *   same calls and payloads as a stream without `onLiveStats`;
 * - stream end, a stream error and the owner's release (Stop) each settle
 *   once, in either order, and leave no timer behind.
 */
import 'reflect-metadata';

import type { Logger } from '@ptah-extension/vscode-core';
import type {
  AuthEnv,
  SessionId,
  SessionStatsEntry,
  SessionStatsLivePayload,
} from '@ptah-extension/shared';
import { findModelPricing } from '@ptah-extension/shared';
import { SessionStatsOwnerService } from '../session-stats/session-stats-owner.service';
import type { SdkMessageTransformer } from '../sdk-message-transformer';
import type { IModelResolver } from '../auth-env.port';
import type { IPricingProvider } from '../pricing.port';
import type { SessionMcpStatusCallbackRegistry } from './session-mcp-status-callback-registry';
import type { SessionPlanLimitCallbackRegistry } from './plan-limits/session-plan-limit-callback-registry';
import type { SDKMessage } from '../types/sdk-types/claude-sdk.types';
import { LIVE_STATS_INTERVAL_MS } from './live-session-stats-publisher';
import { MainThreadNoticeQueue } from './main-thread-notice-queue';
import { SessionBudgetService } from './session-budget/session-budget.service';
import { SESSION_BUDGET_DEFAULT_CONFIG } from './session-budget/session-budget-config.provider';
import {
  StreamTransformer,
  type StreamTransformConfig,
  type TransformerResultStats,
} from './stream-transformer';

const SESSION = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000626';
const TAB = 'tab-1';
const RUN = 'run-1';
const SONNET = 'claude-sonnet-4-5-20250929';

// --- Scripted SDK query --------------------------------------------------

type Step =
  | { readonly kind: 'message'; readonly message: SDKMessage }
  | { readonly kind: 'end' }
  | { readonly kind: 'throw'; readonly error: Error };

/**
 * An SDK query held open until the spec feeds it. `feed` resolves once the
 * transformer has processed every fed message and asks for the next one, so
 * each assertion sees the stream at rest.
 */
class ScriptedQuery {
  private readonly steps: Step[] = [];
  private wake: (() => void) | null = null;
  private idle: (() => void) | null = null;

  async *iterate(): AsyncGenerator<SDKMessage, void, undefined> {
    for (;;) {
      while (this.steps.length === 0) {
        const idle = this.idle;
        this.idle = null;
        idle?.();
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
      const step = this.steps.shift();
      if (step === undefined) continue;
      if (step.kind === 'end') return;
      if (step.kind === 'throw') throw step.error;
      yield step.message;
    }
  }

  feed(messages: readonly SDKMessage[]): Promise<void> {
    const processed = new Promise<void>((resolve) => {
      this.idle = resolve;
    });
    this.push(messages.map((message) => ({ kind: 'message', message })));
    return processed;
  }

  /** Last step: the iterator returns or throws; await the consumer instead. */
  finish(step: Step): void {
    this.push([step]);
  }

  private push(steps: readonly Step[]): void {
    this.steps.push(...steps);
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
}

// --- Harness ---------------------------------------------------------------

function makeLogger(): jest.Mocked<Logger> {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

interface Harness {
  readonly owner: SessionStatsOwnerService;
  readonly live: SessionStatsLivePayload[];
  readonly results: TransformerResultStats[];
  readonly onStreamEnd: jest.Mock;
  /** `null` on a clean end, otherwise what the stream threw. */
  readonly done: Promise<unknown>;
  feed(...messages: SDKMessage[]): Promise<void>;
  end(): Promise<unknown>;
  fail(error: Error): Promise<unknown>;
}

function start({
  live = true,
  owner = new SessionStatsOwnerService(),
  afterResultStats,
  onResult,
  beforeLiveStatsDispose,
  onTurnEnd,
  capacityRoute,
  onBudgetUsage,
  onBudgetToolUses,
  onMessage,
  onCompactBoundary,
  onBudgetStreamEnd,
}: {
  live?: boolean;
  owner?: SessionStatsOwnerService;
  afterResultStats?: (owner: SessionStatsOwnerService) => void;
  onResult?: (stats: TransformerResultStats) => void;
  beforeLiveStatsDispose?: (owner: SessionStatsOwnerService) => void;
  onTurnEnd?: (owner: SessionStatsOwnerService) => void;
  capacityRoute?: StreamTransformConfig['capacityRoute'];
  onMessage?: StreamTransformConfig['onMessage'];
  onBudgetToolUses?: StreamTransformConfig['onBudgetToolUses'];
  onBudgetUsage?: StreamTransformConfig['onBudgetUsage'];
  onCompactBoundary?: StreamTransformConfig['onCompactBoundary'];
  onBudgetStreamEnd?: StreamTransformConfig['onBudgetStreamEnd'];
} = {}): Harness {
  const logger = makeLogger();
  const messageTransformer = {
    createIsolated: () => ({
      transform: jest.fn(() => []),
      clearBackgroundTaskSession: jest.fn(),
    }),
  } as unknown as SdkMessageTransformer;
  const modelResolver = {
    resolveForPricing: (m: string) => m,
    isSubscriptionCovered: () => false,
    resolveForCost: (m: string) => ({
      modelId: m,
      pricing: findModelPricing(m),
      subscriptionCovered: false,
    }),
  } as unknown as IModelResolver;
  const pricing: IPricingProvider = {
    getPricing: jest.fn().mockResolvedValue(null),
    ensureHydrated: jest.fn().mockResolvedValue(true),
  };
  // As the adapter does for a new session: an owner under the tab key,
  // rebound to the SDK id from `onSessionIdResolved`.
  const { generation } = owner.startNew(TAB);
  const transformer = new StreamTransformer(
    logger,
    messageTransformer,
    modelResolver,
    pricing,
    { notifyAll: jest.fn() } as unknown as SessionMcpStatusCallbackRegistry,
    owner,
    { notifyAll: jest.fn() } as unknown as SessionPlanLimitCallbackRegistry,
  );
  const query = new ScriptedQuery();
  const livePayloads: SessionStatsLivePayload[] = [];
  const results: TransformerResultStats[] = [];
  const onStreamEnd = jest.fn();
  const iterable = transformer.transform({
    sdkQuery: query.iterate(),
    sessionId: TAB as SessionId,
    tabId: TAB,
    initialModel: SONNET,
    capacityRoute,
    runToken: RUN,
    onBudgetUsage,
    onBudgetToolUses,
    onMessage,
    onCompactBoundary,
    onBudgetStreamEnd,
    usageCostSource: 'reported',
    accountingAuthEnv: {} as AuthEnv,
    statsGeneration: generation,
    onSessionIdResolved: (_tabId, realSessionId) =>
      owner.rebind(TAB, realSessionId, generation),
    onResultStats: (stats) => {
      results.push(stats);
      onResult?.(stats);
      afterResultStats?.(owner);
    },
    ...(live && {
      onLiveStats: (payload: SessionStatsLivePayload) => {
        livePayloads.push(payload);
      },
    }),
    onStreamEnd,
    ...(onTurnEnd && { onTurnEnd: () => onTurnEnd(owner) }),
    ...(beforeLiveStatsDispose && {
      beforeLiveStatsDispose: () => beforeLiveStatsDispose(owner),
    }),
  });
  const done = (async () => {
    for await (const event of iterable) void event;
  })().then(
    () => null,
    (error: unknown) => error,
  );
  return {
    owner,
    live: livePayloads,
    results,
    onStreamEnd,
    done,
    feed: (...messages) => query.feed(messages),
    end: () => {
      query.finish({ kind: 'end' });
      return done;
    },
    fail: (error) => {
      query.finish({ kind: 'throw', error });
      return done;
    },
  };
}

// --- SDK message factories (only the fields the guards and branches read) --

const msg = (m: object): SDKMessage => m as unknown as SDKMessage;

const init = (): SDKMessage =>
  msg({
    type: 'system',
    subtype: 'init',
    session_id: SESSION,
    tools: [],
    mcp_servers: [],
  });

interface Usage {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheCreation?: number;
}

/** One `assistant` frame of API message `id` (subagent when `parent` set). */
function assistant(
  id: string,
  usage: Usage,
  parent: string | null = null,
): SDKMessage {
  return msg({
    type: 'assistant',
    parent_tool_use_id: parent,
    session_id: SESSION,
    message: {
      id,
      model: SONNET,
      role: 'assistant',
      content: [],
      usage: {
        input_tokens: usage.input ?? 0,
        output_tokens: usage.output ?? 0,
        cache_read_input_tokens: usage.cacheRead ?? 0,
        cache_creation_input_tokens: usage.cacheCreation ?? 0,
      },
    },
  });
}

/** A main-loop `message_start`: what the context gauge tracks. */
function messageStart(
  input: number,
  cacheRead = 0,
  cacheCreation = 0,
  output = 0,
  parent: string | null = null,
): SDKMessage {
  return msg({
    type: 'stream_event',
    parent_tool_use_id: parent,
    session_id: SESSION,
    event: {
      type: 'message_start',
      message: {
        model: SONNET,
        usage: {
          input_tokens: input,
          output_tokens: output,
          cache_read_input_tokens: cacheRead,
          cache_creation_input_tokens: cacheCreation,
        },
      },
    },
  });
}

function messageDelta(input: number, cacheRead: number): SDKMessage {
  return msg({
    type: 'stream_event',
    parent_tool_use_id: null,
    session_id: SESSION,
    event: {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn' },
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        output_tokens: 5_000,
      },
    },
  });
}

const compactBoundary = (): SDKMessage =>
  msg({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: SESSION,
    compact_metadata: { trigger: 'auto', pre_tokens: 10 },
  });

const taskStarted = (): SDKMessage =>
  msg({
    type: 'system',
    subtype: 'task_started',
    task_id: 'task-1',
    tool_use_id: 'toolu_task',
    description: 'subagent',
    session_id: SESSION,
  });

interface ResultSpec {
  /** Cumulative per-model usage; absent: the result has no `modelUsage`. */
  readonly modelUsage?: Readonly<
    Record<string, { input: number; output: number; contextWindow?: number }>
  >;
  /** Per-turn aggregate usage. */
  readonly usage?: { input: number; output: number };
  readonly durationMs?: number;
}

function result({
  modelUsage,
  usage = { input: 1, output: 1 },
  durationMs = 10,
}: ResultSpec): SDKMessage {
  return msg({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: SESSION,
    duration_ms: durationMs,
    total_cost_usd: 0,
    usage: { input_tokens: usage.input, output_tokens: usage.output },
    ...(modelUsage && {
      modelUsage: Object.fromEntries(
        Object.entries(modelUsage).map(([model, u]) => [
          model,
          {
            inputTokens: u.input,
            outputTokens: u.output,
            cacheReadInputTokens: 0,
            cacheCreationInputTokens: 0,
            contextWindow: u.contextWindow ?? 200_000,
            costUSD: 0,
          },
        ]),
      ),
    }),
  });
}

// --- Assertion helpers -----------------------------------------------------

const revisionOf = (payload: SessionStatsLivePayload): number =>
  payload.sessionStats.revision ?? Number.NaN;

function last<T>(items: readonly T[]): T {
  const item = items[items.length - 1];
  if (item === undefined) throw new Error('expected at least one item');
  return item;
}

/** The latest provisional payload; fails when none was published. */
function lastEstimate(h: Harness): SessionStatsLivePayload {
  const estimates = h.live.filter((p) => p.sessionStats.provisional === true);
  return last(estimates);
}

/** Asserts an authoritative settle payload above revision `floor`. */
function expectSettle(
  payload: SessionStatsLivePayload,
  floor: number,
): SessionStatsEntry {
  expect(payload.sessionId).toBe(SESSION);
  expect(payload.sessionStats).not.toHaveProperty('provisional');
  expect(payload).not.toHaveProperty('context');
  expect(revisionOf(payload)).toBeGreaterThan(floor);
  return payload.sessionStats;
}

/**
 * `onResultStats` payloads with the snapshot revision removed: estimates
 * advance the owner's revision counter, nothing else in the payload.
 */
function withoutRevision(
  results: readonly TransformerResultStats[],
): unknown[] {
  return results.map((stats) =>
    stats.sessionStats
      ? {
          ...stats,
          sessionStats: { ...stats.sessionStats, revision: undefined },
        }
      : stats,
  );
}

const tick = (): void => {
  jest.advanceTimersByTime(LIVE_STATS_INTERVAL_MS);
};

describe('StreamTransformer — live session stats', () => {
  beforeEach(() => {
    jest.useFakeTimers({
      doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([true, false])('settles 223 calls across compaction once before terminal (drained %s)', async (drained) => {
    const logger = makeLogger();
    const notices = new MainThreadNoticeQueue(logger);
    const post = jest.spyOn(notices, 'post');
    const recordUsage = jest.fn();
    const owner = new SessionStatsOwnerService({ recordUsage });
    const budget = new SessionBudgetService(
      logger,
      { getConfig: () => ({ ...SESSION_BUDGET_DEFAULT_CONFIG, tokens: 2500 }) },
      owner,
      { applySessionAutoCompactWindow: jest.fn() },
      { evaluate: jest.fn(), current: jest.fn(), release: jest.fn() },
      notices,
    );
    const order: string[] = [];
    const states: ReturnType<SessionBudgetService['observe']>[] = [];
    const h = start({
      owner,
      onBudgetUsage: (snapshot) => budget.observeInTurn(snapshot),
      onCompactBoundary: (id) => budget.recordCompaction(id),
      onResult: (stats) => {
        states.push(budget.observe(stats.sessionStats));
        order.push('result');
        expect(notices.take(SESSION)).toBeUndefined();
      },
      onTurnEnd: () => {
        order.push('terminal');
        budget.onTurnTerminal(SESSION);
      },
      onBudgetStreamEnd: () => budget.onBudgetStreamEnd(SESSION),
    });
    const frames = Array.from({ length: 223 }, (_, i) =>
      assistant('id-' + i, { input: 10 }, i % 10 === 0 ? 'agent' : null),
    );
    await h.feed(init(), ...frames.slice(0, 80), compactBoundary(), ...frames.slice(80, 199));
    expect(budget.current(SESSION)).toMatchObject({ stage: 'tighten', used: 1990 });
    expect(post).not.toHaveBeenCalled();
    await h.feed(...frames.slice(199));
    expect(h.live).toHaveLength(1);
    expect(recordUsage).toHaveBeenCalledTimes(1);
    expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({
      source: 'estimated', billable: false,
    }));
    expect(budget.current(SESSION)).toMatchObject({
      stage: 'handoff', used: 2230, compactions: 1,
    });
    if (drained) expect(notices.take(SESSION)).toContain('(80%)');
    await h.feed(result({ modelUsage: { [SONNET]: { input: 1900, output: 0 } } }));
    expect(order).toEqual(['result', 'terminal']);
    expect(states[0]).toMatchObject({
      stage: 'handoff', used: 1900, percent: 76, autoHandoff: !drained,
    });
    await h.feed(assistant('next', { input: 700 }));
    expect(budget.current(SESSION)).toMatchObject({ stage: 'limit', used: 2600 });
    await h.feed(result({ modelUsage: { [SONNET]: { input: 2600, output: 0 } } }));
    expect(states[1]).toMatchObject({ stage: 'limit', used: 2600, autoHandoff: !drained });
    expect(post).toHaveBeenCalledTimes(1);
    expect(await h.end()).toBeNull();
  });

  it.each([false, true])('keeps valid calls after malformed assistant data (monitor %s)', async (monitor) => {
    const onBudgetToolUses = jest.fn();
    const h = start({ onBudgetToolUses, onMessage: monitor ? jest.fn() : undefined });
    const frame = { type: 'assistant', session_id: SESSION, parent_tool_use_id: null };
    const fed = h.feed(
      init(),
      msg(frame),
      msg({ ...frame, message: null }),
      msg({
        ...frame,
        message: {
          id: 'mixed',
          content: [null, 3, { type: 'tool_use', id: 'valid' }],
        },
      }),
    );
    await expect(Promise.race([fed, h.done])).resolves.toBeUndefined();
    expect(onBudgetToolUses.mock.calls).toEqual([[SESSION, ['valid']]]);
    expect(await h.end()).toBeNull();
  });

  it('forwards only keyed root tool requests even without usage or a live listener', async () => {
    const owner = new SessionStatsOwnerService();
    const onBudgetToolUses = jest.fn().mockImplementationOnce(() => {
      throw new Error('observer failed');
    });
    const h = start({ owner, onBudgetToolUses, live: false });
    const frame = msg({
      ...assistant('tool', {}),
      message: {
        id: 'tool',
        content: [
          { type: 'tool_use', id: 'first' },
          { type: 'text', text: 'text' },
          { type: 'tool_use', id: '' },
          { type: 'tool_use', id: 'second' },
        ],
      },
    });
    await h.feed(
      frame,
      init(),
      msg({ ...frame, parent_tool_use_id: 'agent' }),
      frame,
      frame,
    );
    const lease = owner.leaseOf(SESSION);
    if (!lease) throw new Error('missing owner');
    owner.release(lease);
    await h.feed(frame);
    expect(onBudgetToolUses.mock.calls).toEqual([
      [SESSION, ['first', 'second']],
      [SESSION, ['first', 'second']],
    ]);
    expect(await h.end()).toBeNull();
  });

  it('observes usage before the throttle, counts only root compactions and cleans up on error', async () => {
    const onBudgetUsage = jest.fn();
    const onCompactBoundary = jest.fn();
    const onBudgetStreamEnd = jest.fn();
    const h = start({ onBudgetUsage, onCompactBoundary, onBudgetStreamEnd });
    await h.feed(
      init(),
      assistant('m', { input: 10 }),
      msg({ ...compactBoundary(), parent_tool_use_id: 'agent' }),
      compactBoundary(),
      assistant('a', { output: 5 }, 'agent'),
    );
    expect(h.live).toHaveLength(1);
    expect(onBudgetUsage).toHaveBeenCalledTimes(2);
    expect(onBudgetUsage).toHaveBeenLastCalledWith(expect.objectContaining({ tokenCount: 15 }));
    expect(onCompactBoundary).toHaveBeenCalledTimes(1);
    await h.fail(new Error('stream failed'));
    expect(onBudgetStreamEnd).toHaveBeenCalledTimes(1);
  });

  it('publishes a cache revision raised inside the result callback after that result', async () => {
    const h = start({
      afterResultStats: (owner) => {
        owner.setIdleCompactAt(SESSION, RUN, 2000);
      },
    });
    await h.feed(init());
    const lease = h.owner.leaseOf(SESSION);
    if (!lease) throw new Error('missing owner lease');
    h.owner.beginRun(SESSION, lease.generation, RUN, null);
    h.owner.setCacheEstimate(
      SESSION,
      RUN,
      { ttl: '5m', lastRequestAt: 1000, expiresAt: 301000 },
      '5m',
    );
    const before = h.live.length;

    await h.feed(result({ modelUsage: { [SONNET]: { input: 2, output: 1 } } }));

    expect(h.results).toHaveLength(1);
    expect(h.live).toHaveLength(before + 1);
    expect(last(h.live).sessionStats.cache?.idleCompactAt).toBe(2000);
    expect(revisionOf(last(h.live))).toBeGreaterThan(
      h.results[0]?.sessionStats?.revision ?? -1,
    );
    await h.end();
  });

  it('publishes the final idle clear before the live watcher detaches', async () => {
    const h = start({
      beforeLiveStatsDispose: (owner) => {
        owner.setIdleCompactAt(SESSION, RUN, null);
      },
    });
    await h.feed(init());
    const lease = h.owner.leaseOf(SESSION);
    if (!lease) throw new Error('missing owner lease');
    h.owner.beginRun(SESSION, lease.generation, RUN, null);
    h.owner.setCacheEstimate(
      SESSION,
      RUN,
      { ttl: '5m', lastRequestAt: 1000, expiresAt: 301000 },
      '5m',
    );
    h.owner.setIdleCompactAt(SESSION, RUN, 2000);
    const before = h.live.length;

    await h.end();

    expect(h.live).toHaveLength(before + 1);
    expect(last(h.live).sessionStats.cache).toEqual({
      ttl: '5m',
      lastRequestAt: 1000,
      expiresAt: 301000,
    });
    expect(h.onStreamEnd).toHaveBeenCalledTimes(1);
  });

  it('publishes a provisional snapshot that sums main-loop and subagent frames, deduped per message id', async () => {
    const h = start();
    await h.feed(init());
    const base = h.owner.snapshot(SESSION)?.tokenCount ?? 0;

    // A stream_event is not an estimate source: only `assistant` frames are.
    await h.feed(
      messageStart(5_000),
      assistant('m1', { input: 100, output: 10 }),
    );
    const first = lastEstimate(h);
    expect(first.sessionId).toBe(SESSION);
    expect(first.sessionStats.tokenCount).toBe(base + 110);

    // Within the interval: coalesced into one trailing flush.
    await h.feed(assistant('s1', { input: 40, output: 5 }, 'toolu_sub'));
    expect(lastEstimate(h)).toBe(first);
    tick();
    expect(lastEstimate(h).sessionStats.tokenCount).toBe(base + 155);

    // A later frame of message m1 replaces its usage, never adds to it.
    await h.feed(assistant('m1', { input: 100, output: 30 }));
    tick();
    expect(lastEstimate(h).sessionStats.tokenCount).toBe(base + 175);

    await h.end();
  });

  it.each([
    ['task_started before the SubagentStart hook records the agent', true],
    ['the hook records the agent before task_started', false],
  ])(
    'publishes the incremented agent count within one interval when %s',
    async (_label, taskFirst) => {
      const h = start();
      await h.feed(init());
      if (taskFirst) {
        await h.feed(taskStarted());
        h.owner.recordAgent(SESSION, 'agent-a1');
      } else {
        h.owner.recordAgent(SESSION, 'agent-a1');
        await h.feed(taskStarted());
      }
      tick();

      expect(last(h.live).sessionStats.agentSessionCount).toBe(1);
      expect(h.results).toHaveLength(0);
      await h.end();
    },
  );

  it('at a result: the authoritative revision supersedes the estimate, and only one settle payload follows', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    const estimate = revisionOf(lastEstimate(h));
    const before = h.live.length;

    await h.feed(
      result({
        modelUsage: { [SONNET]: { input: 100, output: 50 } },
        usage: { input: 100, output: 50 },
      }),
    );
    expect(h.results).toHaveLength(1);
    expect(
      last(h.results).sessionStats?.revision ?? Number.NaN,
    ).toBeGreaterThan(estimate);
    expect(h.live).toHaveLength(before + 1);

    jest.advanceTimersByTime(LIVE_STATS_INTERVAL_MS * 5);
    expect(h.live).toHaveLength(before + 1);
    expect(jest.getTimerCount()).toBe(0);
    await h.end();
  });

  const accepted = result({
    modelUsage: { [SONNET]: { input: 100, output: 50 } },
    usage: { input: 100, output: 50 },
  });

  it.each([
    ['empty usage', false],
    ['duplicate', true],
  ])('flushes cache after a %s result skips its callback', async (_name, duplicate) => {
    let changeOnTurnEnd = false;
    const heldFollowUps = ['follow-up'];
    const releasedFollowUps: string[] = [];
    const h = start({
      onTurnEnd: (owner) => {
        if (changeOnTurnEnd) {
          owner.setIdleCompactAt(SESSION, RUN, 2000);
          const next = heldFollowUps.shift();
          if (next) releasedFollowUps.push(next);
        }
      },
    });
    await h.feed(init());
    const lease = h.owner.leaseOf(SESSION);
    if (!lease) throw new Error('missing owner lease');
    h.owner.beginRun(SESSION, lease.generation, RUN, null);
    h.owner.setCacheEstimate(
      SESSION,
      RUN,
      { ttl: '5m', lastRequestAt: 1000, expiresAt: 301000 },
      '5m',
    );
    if (duplicate) await h.feed(accepted);
    const resultsBefore = h.results.length;
    const liveBefore = h.live.length;
    changeOnTurnEnd = true;

    await h.feed(duplicate ? accepted : result({ usage: { input: 0, output: 0 } }));

    expect(h.results).toHaveLength(resultsBefore);
    expect(h.live).toHaveLength(liveBefore + 1);
    expect(last(h.live).sessionStats.cache?.idleCompactAt).toBe(2000);
    expect(heldFollowUps).toEqual([]);
    expect(releasedFollowUps).toEqual(['follow-up']);
    await h.end();
  });

  /**
   * Every exit of the result branch. `before` runs first (fed after init),
   * then an estimate is shown, then `last` is the result under test.
   * `resultCalls` is what `onResultStats` receives for `last` (unchanged).
   */
  const exits: ReadonlyArray<{
    readonly name: string;
    readonly before: readonly SDKMessage[];
    readonly last: SDKMessage;
    readonly resultCalls: number;
  }> = [
    { name: 'accepted', before: [], last: accepted, resultCalls: 1 },
    { name: 'duplicate', before: [accepted], last: accepted, resultCalls: 0 },
    {
      name: 'rejected-non-monotonic',
      before: [accepted],
      last: result({
        modelUsage: { [SONNET]: { input: 50, output: 50 } },
        usage: { input: 50, output: 50 },
      }),
      resultCalls: 1,
    },
    {
      name: 'rejected-invalid',
      before: [],
      last: result({ modelUsage: { [SONNET]: { input: -1, output: 5 } } }),
      resultCalls: 1,
    },
    {
      name: 'empty usage (no aggregate, no per-model rows)',
      before: [],
      last: result({ usage: { input: 0, output: 0 } }),
      resultCalls: 0,
    },
    {
      name: 'aggregate usage without per-model rows (markRunIncomplete)',
      before: [],
      last: result({ usage: { input: 20, output: 10 } }),
      resultCalls: 1,
    },
    {
      name: 'validateStats rejection',
      before: [],
      last: result({
        modelUsage: { [SONNET]: { input: 100, output: 50 } },
        durationMs: -1,
      }),
      resultCalls: 0,
    },
  ];

  it.each(exits)(
    'settles a shown estimate exactly once on the $name exit, leaving onResultStats unchanged',
    async ({ before, last: resultMessage, resultCalls }) => {
      const run = async (live: boolean) => {
        const h = start({ live });
        await h.feed(init(), ...before);
        tick();
        await h.feed(assistant('m-est', { input: 7, output: 3 }));
        const resultsBefore = h.results.length;
        const liveBefore = h.live.length;
        const floor = live ? revisionOf(lastEstimate(h)) : Number.NaN;
        await h.feed(resultMessage);
        return { h, resultsBefore, liveBefore, floor };
      };

      const withLive = await run(true);
      const baseline = await run(false);
      const { h, resultsBefore, liveBefore, floor } = withLive;

      expect(h.results.length - resultsBefore).toBe(resultCalls);
      expect(withoutRevision(h.results)).toEqual(
        withoutRevision(baseline.h.results),
      );
      expect(h.live).toHaveLength(liveBefore + 1);
      const settled = expectSettle(last(h.live), floor);
      if (resultCalls === 1) {
        expect(settled).toEqual(last(h.results).sessionStats);
      }

      expect(baseline.h.live).toHaveLength(0);
      await h.end();
      await baseline.h.end();
      expect(h.live).toHaveLength(liveBefore + 1);
    },
  );

  it('publishes no settle payload for a turn that showed no estimate', async () => {
    const h = start();
    await h.feed(init(), accepted);

    expect(h.results).toHaveLength(1);
    expect(h.live).toHaveLength(0);
    await h.end();
    expect(h.live).toHaveLength(0);
  });

  it('settles once from dispose when the stream ends after an estimate without a result', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    await h.feed(assistant('m2', { input: 10, output: 5 }));
    const floor = revisionOf(lastEstimate(h));
    const before = h.live.length;

    await expect(h.end()).resolves.toBeNull();
    expect(h.live).toHaveLength(before + 1);
    expectSettle(last(h.live), floor);
    expect(h.onStreamEnd).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('settles once from dispose when the stream throws after an estimate, and the error still propagates', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    const floor = revisionOf(lastEstimate(h));
    const before = h.live.length;
    const failure = new Error('connection reset');

    await expect(h.fail(failure)).resolves.toBe(failure);
    expect(h.live).toHaveLength(before + 1);
    expectSettle(last(h.live), floor);
    expect(h.onStreamEnd).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('second turn: the live total is the first result plus the new estimate, never the first turn again', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    await h.feed(accepted);
    const authoritative = last(h.live).sessionStats.tokenCount ?? Number.NaN;
    expect(authoritative).toBe(last(h.results).sessionStats?.tokenCount);

    tick();
    await h.feed(assistant('m2', { input: 200, output: 20 }));
    expect(lastEstimate(h).sessionStats.tokenCount).toBe(authoritative + 220);
    await h.end();
  });

  it('carries the main-loop context on provisional payloads only: absent after compact_boundary and on the settle payload', async () => {
    const h = start();
    await h.feed(
      init(),
      messageStart(1_000, 500),
      assistant('m1', { input: 1_000, output: 10, cacheRead: 500 }),
    );
    expect(lastEstimate(h).context).toEqual({
      model: SONNET,
      contextTokens: 1_500,
    });

    tick();
    await h.feed(compactBoundary(), assistant('m2', { input: 30, output: 5 }));
    const afterCompact = lastEstimate(h);
    expect(afterCompact).not.toBe(h.live[0]);
    expect(afterCompact).not.toHaveProperty('context');

    tick();
    await h.feed(
      messageStart(2_000),
      assistant('m3', { input: 2_000, output: 5 }),
    );
    expect(lastEstimate(h).context).toEqual({
      model: SONNET,
      contextTokens: 2_000,
    });
    const floor = revisionOf(lastEstimate(h));

    // The result's `modelUsage` context differs from the last partial reading.
    await h.feed(
      result({
        modelUsage: { [SONNET]: { input: 3_030, output: 20 } },
        usage: { input: 2_000, output: 5 },
      }),
    );
    expectSettle(last(h.live), floor);
    await h.end();
  });

  it('publishes input plus both caches without output and keeps the SDK 1M window', async () => {
    const h = start({ capacityRoute: { kind: 'native', providerId: 'anthropic' } });
    await h.feed(
      init(),
      messageStart(2_000, 120_000, 8_000, 5_000),
      assistant('main', {
        input: 2_000,
        cacheRead: 120_000,
        cacheCreation: 8_000,
        output: 5_000,
      }),
    );
    expect(lastEstimate(h).context?.contextTokens).toBe(130_000);
    await h.feed(
      result({
        modelUsage: {
          [SONNET]: { input: 2_000, output: 5_000, contextWindow: 1_000_000 },
        },
      }),
    );
    expect(last(h.results).modelUsage?.[0]).toMatchObject({
      lastTurnContextTokens: 130_000,
      contextWindow: 1_000_000,
      contextCapacity: { tokens: 1_000_000, source: 'sdk-native' },
    });
    expect(
      (100 * (last(h.results).modelUsage?.[0]?.lastTurnContextTokens ?? 0)) /
        (last(h.results).modelUsage?.[0]?.contextWindow ?? 1),
    ).toBe(13);
    await h.end();
  });

  it('uses a proxy message_delta after a zero message_start', async () => {
    const h = start();
    await h.feed(
      init(),
      messageStart(0),
      messageDelta(50_000, 10_000),
      assistant('main', { input: 50_000, cacheRead: 10_000, output: 5_000 }),
    );
    expect(lastEstimate(h).context?.contextTokens).toBe(60_000);
    await h.feed(result({ modelUsage: { [SONNET]: { input: 50_000, output: 5_000 } } }));
    expect(last(h.results).modelUsage?.[0]?.lastTurnContextTokens).toBe(60_000);
    await h.end();
  });

  it('ignores a subagent message_start while retaining the main frame', async () => {
    const h = start();
    await h.feed(
      init(),
      messageStart(2_000, 120_000, 8_000),
      messageStart(900_000, 0, 0, 0, 'toolu_subagent'),
      assistant('main', { input: 2_000, cacheRead: 120_000, cacheCreation: 8_000 }),
    );
    await h.feed(result({ modelUsage: { [SONNET]: { input: 2_000, output: 5_000 } } }));
    expect(last(h.results).modelUsage?.[0]?.lastTurnContextTokens).toBe(130_000);
    await h.end();
  });

  it('Stop: release while the stream is open settles once; the stream end afterwards emits nothing and leaves no timer', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    const floor = revisionOf(lastEstimate(h));
    // A trailing flush is armed when Stop arrives.
    await h.feed(assistant('m2', { input: 10, output: 5 }));
    expect(jest.getTimerCount()).toBe(1);
    const before = h.live.length;

    // The exact call `interruptSession` makes after its teardown await.
    const lease = h.owner.leaseOf(SESSION);
    expect(lease).not.toBeNull();
    if (lease === null) return;
    expect(h.owner.release(lease)).toBe(true);

    expect(h.live).toHaveLength(before + 1);
    expectSettle(last(h.live), floor);
    expect(jest.getTimerCount()).toBe(0);

    // The aborted query's iterator returns.
    await expect(h.end()).resolves.toBeNull();
    expect(h.live).toHaveLength(before + 1);
    expect(h.onStreamEnd).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('Stop, mirror order: the stream ends first and settles once; the later release emits nothing', async () => {
    const h = start();
    await h.feed(init(), assistant('m1', { input: 100, output: 50 }));
    const floor = revisionOf(lastEstimate(h));
    const before = h.live.length;

    await expect(h.end()).resolves.toBeNull();
    expect(h.live).toHaveLength(before + 1);
    expectSettle(last(h.live), floor);

    const lease = h.owner.leaseOf(SESSION);
    expect(lease).not.toBeNull();
    if (lease === null) return;
    expect(h.owner.release(lease)).toBe(true);
    expect(h.live).toHaveLength(before + 1);
    expect(h.onStreamEnd).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('without onLiveStats: no timer, no owner watcher work, and onResultStats is what a live stream gets', async () => {
    const script = [
      init(),
      assistant('m1', { input: 100, output: 50 }),
      assistant('s1', { input: 40, output: 5 }, 'toolu_sub'),
      taskStarted(),
      accepted,
    ];
    const silent = start({ live: false });
    await silent.feed(...script.slice(0, 4));
    silent.owner.recordAgent(SESSION, 'agent-a1');
    expect(jest.getTimerCount()).toBe(0);
    await silent.feed(...script.slice(4));
    await silent.end();

    const live = start();
    await live.feed(...script.slice(0, 4));
    live.owner.recordAgent(SESSION, 'agent-a1');
    await live.feed(...script.slice(4));
    await live.end();

    expect(silent.live).toHaveLength(0);
    expect(silent.results).toHaveLength(1);
    expect(last(silent.results).sessionStats).not.toHaveProperty('provisional');
    expect(withoutRevision(silent.results)).toEqual(
      withoutRevision(live.results),
    );
    expect(silent.onStreamEnd).toHaveBeenCalledTimes(1);
  });
});
