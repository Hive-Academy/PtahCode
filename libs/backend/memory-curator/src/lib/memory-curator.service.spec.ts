import 'reflect-metadata';
import * as os from 'node:os';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  ITracer,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  MemoryOwnershipError,
  createAdmittedBotAccess,
  type AdmittedBotAccess,
  type ExtractedMemoryDraft,
  type ICompactionCallbackRegistry,
  type ITranscriptReader,
  type TranscriptReadOptions,
} from '@ptah-extension/memory-contracts';
import type {
  IEmbedder,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import {
  CURATOR_PRECOMPACT_MIN_INTERVAL_MS,
  MemoryCuratorService,
} from './memory-curator.service';
import { MemoryStore } from './memory.store';
import type { MemorySearchService } from './memory-search.service';
import { memoryId, type MemorySearchHit } from './memory.types';
import {
  openRetentionTestDb,
  removeRetentionTempDirs,
  seedMemories,
  type RetentionTestDb,
} from './retention/retention-sqlite.test-support';
import type {
  CuratorCallOptions,
  ICuratorLLM,
} from './curator-llm/curator-llm.interface';
import { CURATOR_TRANSCRIPT_MAX_CHARS } from './curator-llm/clamp-transcript';
import { curatorRunMessage } from './curator-llm/curator-activity-log';
import { CURATOR_MAX_WINDOWS } from './curator-llm/transcript-windows';
import {
  CURATOR_QUEUE_CEILING_MS,
  CURATOR_QUEUE_WAIT_CEILING_MS,
} from './curator-llm/curator-job-queue';
import type { MemoryCuratorEvent } from './diagnostics.types';
import {
  MergeCandidateCollector,
  type MergeCandidateSet,
} from './curator-llm/merge-candidate-collector';
import {
  FIXTURE_BOT_A,
  FIXTURE_BOT_C,
  FIXTURE_ROOT_W1,
  FIXTURE_ROOT_W2,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

interface RecordingTracer extends ITracer {
  readonly spans: string[];
}

function makeRecordingTracer(): RecordingTracer {
  const spans: string[] = [];
  return {
    spans,
    startSpan: <T>(
      name: string,
      _attrs: Record<string, string | number | boolean>,
      fn: () => T,
    ): T => {
      spans.push(name);
      return fn();
    },
    addBreadcrumb: () => undefined,
  };
}

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

function buildService(opts?: {
  llm?: ICuratorLLM;
  logger?: Logger;
}): MemoryCuratorService {
  const registry = {
    register: jest.fn(() => () => {
      /* noop */
    }),
  } as unknown as ICompactionCallbackRegistry;
  const store = {
    list: jest.fn(() => ({ memories: [], total: 0 })),
    findMergeCandidates: jest.fn(() => []),
    insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
    appendChunks: jest.fn().mockResolvedValue(undefined),
    getById: jest.fn(),
  } as unknown as MemoryStore;
  const transcriptReader = {
    read: jest.fn().mockResolvedValue(''),
  } as unknown as ITranscriptReader;
  const llm =
    opts?.llm ??
    ({
      extract: jest.fn().mockResolvedValue({ status: 'extracted', drafts: [] }),
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM);
  return new MemoryCuratorService(
    opts?.logger ?? makeLogger(),
    registry,
    store,
    transcriptReader,
    llm,
  );
}

describe('MemoryCuratorService — event ring buffer', () => {
  it('pushEvent stores events up to RING_CAPACITY', () => {
    const svc = buildService();
    for (let i = 0; i < 250; i++) {
      svc.pushEvent({
        kind: 'idle-trigger',
        timestamp: i,
        sessionId: `s${i}`,
      });
    }
    const all = svc.recentEvents(250);
    expect(all.length).toBe(200);
    expect(all[0].timestamp).toBe(50);
    expect(all[199].timestamp).toBe(249);
  });

  it('recentEvents(10) returns last 10 in order', () => {
    const svc = buildService();
    for (let i = 0; i < 30; i++) {
      svc.pushEvent({
        kind: 'idle-trigger',
        timestamp: i,
        sessionId: `s${i}`,
      });
    }
    const last = svc.recentEvents(10) as MemoryCuratorEvent[];
    expect(last.length).toBe(10);
    expect(last[0].timestamp).toBe(20);
    expect(last[9].timestamp).toBe(29);
  });

  it('curate() with no drafts records curator-run event + lastRun', async () => {
    const svc = buildService();
    const stats = await svc.curate({
      sessionId: 'abc',
      workspaceRoot: '/ws/a',
      transcript: 'real transcript content',
    });
    expect(stats.extracted).toBe(0);
    const info = svc.lastRunInfo();
    expect(info.at).not.toBeNull();
    expect(info.stats).toEqual({
      outcome: 'ran',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    const events = svc.recentEvents(5);
    expect(events.find((e) => e.kind === 'curator-run')).toMatchObject({
      workspaceRoot: '/ws/a',
    });
  });

  it('recentEvents defaults to 10', () => {
    const svc = buildService();
    for (let i = 0; i < 15; i++) {
      svc.pushEvent({
        kind: 'idle-trigger',
        timestamp: i,
      });
    }
    expect(svc.recentEvents().length).toBe(10);
  });

  it('onEvent fans out every pushEvent to subscribers and dispose detaches', () => {
    const svc = buildService();
    const received: MemoryCuratorEvent[] = [];
    const sub = svc.onEvent((ev) => {
      received.push(ev);
    });
    svc.pushEvent({ kind: 'idle-trigger', timestamp: 1, sessionId: 's1' });
    svc.pushEvent({ kind: 'curator-run', timestamp: 2, sessionId: 's1' });
    expect(received.length).toBe(2);
    expect(received[0].kind).toBe('idle-trigger');
    expect(received[1].kind).toBe('curator-run');
    sub.dispose();
    svc.pushEvent({ kind: 'manual-run', timestamp: 3 });
    expect(received.length).toBe(2);
  });

  it('onEvent listener errors are caught and logged, do not break fan-out', () => {
    const svc = buildService();
    const calls: number[] = [];
    svc.onEvent(() => {
      throw new Error('boom');
    });
    svc.onEvent((ev) => {
      calls.push(ev.timestamp);
    });
    svc.pushEvent({ kind: 'idle-trigger', timestamp: 42 });
    expect(calls).toEqual([42]);
  });
});

describe('MemoryCuratorService — in-flight dedupe (Moderate-3, Failure-7)', () => {
  it('concurrent curate calls for the same (workspaceRoot, sessionId) share a single llm.extract invocation', async () => {
    const resolvers: ((value: unknown) => void)[] = [];
    const extract = jest.fn(
      () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const llm = {
      extract,
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });
    const p1 = svc.curate({
      sessionId: 'sess-A',
      workspaceRoot: '/ws',
      transcript: 't',
    });
    const p2 = svc.curate({
      sessionId: 'sess-A',
      workspaceRoot: '/ws',
      transcript: 't',
    });
    // A pass is admitted by `CuratorJobQueue` (TASK_2026_376 F4), so it starts
    // a few microtasks after the `curate` call (the slot grant, then the
    // window checkpoint of TASK_2026_2584), not inside it. What is pinned here
    // is unchanged — two concurrent calls, ONE extract.
    await new Promise((resolve) => setImmediate(resolve));
    expect(extract).toHaveBeenCalledTimes(1);
    resolvers[0]({ status: 'extracted', drafts: [] });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBe(r2);
  });

  // Renamed for accuracy in TASK_2026_376 F4: two sessions are now QUEUED
  // rather than run at once. The property this pins is the one it always
  // pinned — distinct sessions are not coalesced into one extract.
  it('different sessions each get their own extract', async () => {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const llm = {
      extract,
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });
    await Promise.all([
      svc.curate({ sessionId: 'A', workspaceRoot: '/ws', transcript: 't' }),
      svc.curate({ sessionId: 'B', workspaceRoot: '/ws', transcript: 't' }),
    ]);
    expect(extract).toHaveBeenCalledTimes(2);
  });

  it('in-flight map clears after run completes so a follow-up call runs fresh', async () => {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const llm = {
      extract,
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });
    await svc.curate({ sessionId: 'A', workspaceRoot: '/ws', transcript: 't' });
    await svc.curate({ sessionId: 'A', workspaceRoot: '/ws', transcript: 't' });
    expect(extract).toHaveBeenCalledTimes(2);
  });
});

describe('MemoryCuratorService — placeholder skip event', () => {
  it('curate() with empty transcript pushes curator-skipped-no-data and bypasses llm.extract', async () => {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const resolve = jest.fn().mockResolvedValue([]);
    const llm = { extract, resolve } as unknown as ICuratorLLM;
    const registry = {
      register: jest.fn(() => () => undefined),
    } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue(''),
    } as unknown as ITranscriptReader;
    const svc = new MemoryCuratorService(
      makeLogger(),
      registry,
      store,
      transcriptReader,
      llm,
    );
    const stats = await svc.curate({ sessionId: 'sess-skip' });
    expect(stats).toEqual({
      outcome: 'ran',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    expect(extract).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
    const events = svc.recentEvents(5);
    const skip = events.find((e) => e.kind === 'curator-skipped-no-data');
    expect(skip).toBeDefined();
    expect(skip?.sessionId).toBe('sess-skip');
  });

  it('curate() with whitespace-only transcript still skips (treated as placeholder)', async () => {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const llm = {
      extract,
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });
    const stats = await svc.curate({ sessionId: 's2', transcript: '   \n  ' });
    expect(stats.extracted).toBe(0);
    expect(extract).not.toHaveBeenCalled();
    const skip = svc
      .recentEvents(5)
      .find((e) => e.kind === 'curator-skipped-no-data');
    expect(skip).toBeDefined();
  });
});

describe('MemoryCuratorService — real-fixture integration (Critical Verification Point 1)', () => {
  it('drives a recorded JSONL transcript through doCurate with a fake ICuratorLLM and extracts a fully-populated 5-field memory draft', async () => {
    const recordedTranscript = [
      '{"type":"user","content":"please add structured concept tags to the curator output"}',
      '{"type":"assistant","content":"investigating extract prompt + zod schema"}',
      '{"type":"tool_result","content":"edited adapter prompt + schema; tests pass"}',
      '{"type":"assistant","content":"committed change at HEAD"}',
    ].join('\n');

    const populatedDraft = {
      kind: 'event' as const,
      subject: 'curator output concept tags',
      content:
        'Added structured concept tags + 5-field summary plumb-through to the curator adapter.',
      salienceHint: 0.6,
      request: 'Add concept tags + 5-field summary fields to curator output',
      investigated: 'curator-llm-adapter prompt + Zod schema',
      learned:
        'Adapter is the bridge; prompt + schema must both grow together for round-trip',
      completed:
        'Prompt extended; schema extended; spec coverage updated; tests green',
      nextSteps: 'Audit downstream consumers for default-discovery fallback',
      type: 'feature' as const,
      concepts: ['curator', 'memory', 'schema', 'prompt'] as const,
      files: [
        'libs/backend/agent-sdk/src/lib/curator-llm-adapter/index.ts',
      ] as const,
    };
    const extract = jest.fn().mockResolvedValue({
      status: 'extracted',
      drafts: [populatedDraft],
    });
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...populatedDraft, mergeTargetId: null }]);
    const llm = { extract, resolve } as unknown as ICuratorLLM;

    const registry = {
      register: jest.fn(() => () => undefined),
    } as unknown as ICompactionCallbackRegistry;
    const insertMemoryWithChunks = jest.fn().mockResolvedValue(undefined);
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks,
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue(recordedTranscript),
    } as unknown as ITranscriptReader;

    const svc = new MemoryCuratorService(
      makeLogger(),
      registry,
      store,
      transcriptReader,
      llm,
    );

    const stats = await svc.curate({
      sessionId: 'fixture-A',
      workspaceRoot: '/ws',
      transcript: recordedTranscript,
    });

    expect(stats.extracted).toBeGreaterThanOrEqual(1);
    expect(stats.created).toBe(1);
    expect(stats.merged).toBe(0);
    expect(stats.skipped).toBe(0);

    expect(extract).toHaveBeenCalledWith(recordedTranscript, undefined, {
      userInitiated: undefined,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
    expect(insertMemoryWithChunks).toHaveBeenCalledTimes(1);

    const insertedMemory = (insertMemoryWithChunks as jest.Mock).mock
      .calls[0][0];
    expect(insertedMemory.salience).toBe(0.6);
    expect(insertedMemory.request).toBe(populatedDraft.request);
    expect(insertedMemory.investigated).toBe(populatedDraft.investigated);
    expect(insertedMemory.learned).toBe(populatedDraft.learned);
    expect(insertedMemory.completed).toBe(populatedDraft.completed);
    expect(insertedMemory.nextSteps).toBe(populatedDraft.nextSteps);
    expect(insertedMemory.type).toBe('feature');
    expect(insertedMemory.type).not.toBe('discovery');
    expect(insertedMemory.concepts).toEqual(populatedDraft.concepts);
    expect(insertedMemory.files).toEqual(populatedDraft.files);
  });
});

describe('MemoryCuratorService — corpus auto-rebuild trigger (Batch C1)', () => {
  function makeWithCorpusDeps(opts: {
    workspaceRoot: string | null;
    corpora: Array<{ name: string }>;
    enabled?: boolean;
    rebuildImpl?: jest.Mock;
  }) {
    const draft = {
      kind: 'event' as const,
      subject: 'auto-rebuild test',
      content: 'content',
      salienceHint: 0.5,
      type: 'feature' as const,
      concepts: ['c'] as const,
      files: [] as const,
    };
    const llm = {
      extract: jest
        .fn()
        .mockResolvedValue({ status: 'extracted', drafts: [draft] }),
      resolve: jest.fn().mockResolvedValue([{ ...draft, mergeTargetId: null }]),
    } as unknown as ICuratorLLM;
    const registry = {
      register: jest.fn(() => () => undefined),
    } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue(''),
    } as unknown as ITranscriptReader;
    const corpusStore = {
      list: jest.fn(() => opts.corpora),
    } as unknown as import('./knowledge-agents/corpus.store').CorpusStore;
    const rebuildCorpus =
      opts.rebuildImpl ?? jest.fn().mockResolvedValue({ added: 0, removed: 0 });
    const knowledgeAgent = {
      rebuildCorpus,
    } as unknown as import('./knowledge-agents/knowledge-agent.service').KnowledgeAgentService;
    const workspace = {
      getConfiguration: jest.fn(
        <T>(_s: string, k: string, fallback?: T): T | undefined => {
          if (k === 'memory.corpus.autoRebuildOnExtraction') {
            return (opts.enabled ?? true) as unknown as T;
          }
          return fallback;
        },
      ),
    } as unknown as IWorkspaceProvider;
    const svc = new MemoryCuratorService(
      makeLogger(),
      registry,
      store,
      transcriptReader,
      llm,
      corpusStore,
      knowledgeAgent,
      workspace,
    );
    return { svc, rebuildCorpus, corpusStore, knowledgeAgent };
  }

  it('fires rebuildCorpus for each workspace corpus when created > 0', async () => {
    const { svc, rebuildCorpus, corpusStore } = makeWithCorpusDeps({
      workspaceRoot: '/ws/X',
      corpora: [{ name: 'a' }, { name: 'b' }],
    });
    await svc.curate({
      sessionId: 's',
      workspaceRoot: '/ws/X',
      transcript: 'real transcript content',
    });
    expect((corpusStore.list as jest.Mock).mock.calls[0][0]).toEqual({
      workspaceRoot: '/ws/X',
    });
    expect(rebuildCorpus).toHaveBeenCalledTimes(2);
    expect(rebuildCorpus).toHaveBeenCalledWith('a');
    expect(rebuildCorpus).toHaveBeenCalledWith('b');
  });

  it('does NOT fire rebuildCorpus when workspaceRoot is null', async () => {
    const { svc, rebuildCorpus } = makeWithCorpusDeps({
      workspaceRoot: null,
      corpora: [{ name: 'a' }],
    });
    await svc.curate({
      sessionId: 's',
      workspaceRoot: null,
      transcript: 'real transcript content',
    });
    expect(rebuildCorpus).not.toHaveBeenCalled();
  });

  it('does NOT fire rebuildCorpus when autoRebuildOnExtraction is disabled', async () => {
    const { svc, rebuildCorpus } = makeWithCorpusDeps({
      workspaceRoot: '/ws/X',
      corpora: [{ name: 'a' }],
      enabled: false,
    });
    await svc.curate({
      sessionId: 's',
      workspaceRoot: '/ws/X',
      transcript: 'real transcript content',
    });
    expect(rebuildCorpus).not.toHaveBeenCalled();
  });

  it('rebuildCorpus rejection does NOT propagate to curate()', async () => {
    const rebuildImpl = jest.fn().mockRejectedValue(new Error('boom'));
    const { svc } = makeWithCorpusDeps({
      workspaceRoot: '/ws/X',
      corpora: [{ name: 'a' }],
      rebuildImpl,
    });
    await expect(
      svc.curate({
        sessionId: 's',
        workspaceRoot: '/ws/X',
        transcript: 'real transcript content',
      }),
    ).resolves.toEqual(expect.objectContaining({ created: 1 }));
    await new Promise((r) => setImmediate(r));
    expect(rebuildImpl).toHaveBeenCalled();
  });

  it('per-corpus throttle: rapid-fire curates rebuild each corpus at most once per window', async () => {
    const { svc, rebuildCorpus } = makeWithCorpusDeps({
      workspaceRoot: '/ws/X',
      corpora: [{ name: 'a' }, { name: 'b' }],
    });
    for (let i = 0; i < 5; i++) {
      await svc.curate({
        sessionId: `s-${i}`,
        workspaceRoot: '/ws/X',
        transcript: `real transcript content ${i}`,
      });
    }
    await new Promise((r) => setImmediate(r));
    const callsByName = (rebuildCorpus as jest.Mock).mock.calls.map(
      (c) => c[0],
    );
    expect(callsByName.filter((n) => n === 'a').length).toBe(1);
    expect(callsByName.filter((n) => n === 'b').length).toBe(1);
  });
});

describe('MemoryCuratorService — curator-error on LLM failure', () => {
  it('extract rejection pushes curator-error, zeroes stats, and does not throw out of curate()', async () => {
    const extract = jest
      .fn()
      .mockRejectedValue(
        new Error(
          'The memory curator could not complete its language-model query.',
        ),
      );
    const resolve = jest.fn().mockResolvedValue([]);
    const llm = { extract, resolve } as unknown as ICuratorLLM;
    const svc = buildService({ llm });

    const stats = await svc.curate({
      sessionId: 'err-1',
      transcript: 'real transcript content',
    });

    expect(stats).toEqual({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'curator-error',
      error: curatorRunMessage('curator-error'),
    });
    expect(resolve).not.toHaveBeenCalled();
    const evt = svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt).toBeDefined();
    expect(evt?.sessionId).toBe('err-1');
    expect(typeof evt?.error).toBe('string');
    const info = svc.lastRunInfo();
    expect(info.stats).toEqual({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'curator-error',
      error: curatorRunMessage('curator-error'),
    });
  });

  it('extract rejection pushes the fixed sentence and keeps the raw message out of the event', async () => {
    const extract = jest.fn().mockRejectedValue(new Error('auth expired'));
    const resolve = jest.fn().mockResolvedValue([]);
    const llm = { extract, resolve } as unknown as ICuratorLLM;
    const svc = buildService({ llm });

    await svc.curate({
      sessionId: 'err-extract-stage',
      transcript: 'real transcript content',
    });

    const evt = svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt?.error).toBe(curatorRunMessage('curator-error'));
    expect(evt?.stats).toMatchObject({ stage: 'extract' });
    expect(JSON.stringify(evt)).not.toContain('auth expired');
  });

  it('resolve rejection pushes curator-error, zeroes stats, attributes the resolve stage, preserves the extracted count, and does not throw out of curate()', async () => {
    const draft = {
      kind: 'event' as const,
      subject: 's',
      content: 'c',
      salienceHint: 0.5,
      type: 'feature' as const,
      concepts: ['x'] as const,
      files: [] as const,
    };
    // Two DISTINCT drafts: the windowed extractor unions on
    // `(subject, content)`, so two identical drafts would arrive as one.
    const extract = jest.fn().mockResolvedValue({
      status: 'extracted',
      drafts: [draft, { ...draft, content: 'c2' }],
    });
    const resolve = jest.fn().mockRejectedValue(new Error('transport down'));
    const llm = { extract, resolve } as unknown as ICuratorLLM;
    const svc = buildService({ llm });

    const stats = await svc.curate({
      sessionId: 'err-2',
      transcript: 'real transcript content',
    });

    expect(stats).toEqual({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'curator-error',
      error: curatorRunMessage('curator-error'),
    });
    expect(extract).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledTimes(1);
    const evt = svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt).toBeDefined();
    expect(evt?.sessionId).toBe('err-2');
    expect(evt?.error).toBe(curatorRunMessage('curator-error'));
    expect(evt?.stats).toMatchObject({ stage: 'resolve', extracted: 2 });
    expect(JSON.stringify(evt)).not.toContain('transport down');
    const info = svc.lastRunInfo();
    expect(info.stats).toEqual({
      outcome: 'failed',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
      reason: 'curator-error',
      error: curatorRunMessage('curator-error'),
    });
  });
});

describe('MemoryCuratorService — tracing instrumentation', () => {
  function buildTracedService(): {
    svc: MemoryCuratorService;
    tracer: RecordingTracer;
  } {
    const tracer = makeRecordingTracer();
    const registry = {
      register: jest.fn(() => () => undefined),
    } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue(''),
    } as unknown as ITranscriptReader;
    const llm = {
      extract: jest.fn().mockResolvedValue({ status: 'extracted', drafts: [] }),
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
    const svc = new MemoryCuratorService(
      makeLogger(),
      registry,
      store,
      transcriptReader,
      llm,
      null,
      null,
      null,
      tracer,
    );
    return { svc, tracer };
  }

  it('curate wraps the run in a memory.curate span and returns identical stats', async () => {
    const { svc, tracer } = buildTracedService();
    const stats = await svc.curate({
      sessionId: 'trace-1',
      transcript: 'real transcript content',
    });
    expect(stats).toEqual({
      outcome: 'ran',
      extracted: 0,
      merged: 0,
      created: 0,
      skipped: 0,
    });
    expect(tracer.spans).toContain('memory.curate');
  });
});

/**
 * TASK_2026_295 — an unusable session id must not coalesce two different
 * sessions into one run.
 *
 * The in-flight map exists to stop the SAME session being curated twice
 * concurrently. Its key used to be `${workspaceRoot}::${sessionId}`, so two
 * unrelated sessions in one workspace that both arrived with `''` produced the
 * identical key `"/ws::"`: the second caller was handed the FIRST session's
 * promise, its transcript was never seen by the LLM, and it received the first
 * session's `CuratorRunStats` and reported success. Silent curation loss.
 *
 * The LLM double gates on a promise so both runs are genuinely in flight at the
 * same time — the only condition under which the old key could collide.
 */
describe('MemoryCuratorService — in-flight coalescing (TASK_2026_295)', () => {
  function gatedLlm(): {
    llm: ICuratorLLM;
    transcripts: string[];
    release: () => void;
  } {
    const transcripts: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const llm = {
      extract: jest.fn(async (transcript: string) => {
        transcripts.push(transcript);
        await gate;
        return { status: 'extracted', drafts: [] };
      }),
      resolve: jest.fn(async () => []),
    } as unknown as ICuratorLLM;
    return { llm, transcripts, release: () => release() };
  }

  it('does NOT share one run between two sessions that both arrive with an empty id', async () => {
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const a = svc.curate({
      sessionId: '',
      workspaceRoot: '/ws',
      transcript: 'session A transcript',
    });
    const b = svc.curate({
      sessionId: '',
      workspaceRoot: '/ws',
      transcript: 'session B transcript',
    });

    release();
    await Promise.all([a, b]);
    // Before the fix this was ['session A transcript'] — B was handed A's
    // in-flight promise and its transcript never reached the LLM at all.
    expect(transcripts).toEqual([
      'session A transcript',
      'session B transcript',
    ]);
  });

  it('still coalesces two concurrent runs for the SAME real session', async () => {
    // The control. Without it, "does not coalesce" would also pass for an
    // implementation that had simply deleted the in-flight map.
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const first = svc.curate({
      sessionId: 's-1',
      workspaceRoot: '/ws',
      transcript: 'first transcript',
    });
    const second = svc.curate({
      sessionId: 's-1',
      workspaceRoot: '/ws',
      transcript: 'second transcript',
    });

    release();
    const [statsFirst, statsSecond] = await Promise.all([first, second]);
    // One run, and the second caller was served by it.
    expect(transcripts).toEqual(['first transcript']);
    expect(statsSecond).toEqual(statsFirst);
  });

  it('keeps different real sessions in the same workspace independent', async () => {
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const a = svc.curate({
      sessionId: 's-a',
      workspaceRoot: '/ws',
      transcript: 'transcript A',
    });
    const b = svc.curate({
      sessionId: 's-b',
      workspaceRoot: '/ws',
      transcript: 'transcript B',
    });

    release();
    await Promise.all([a, b]);
    expect(transcripts).toEqual(['transcript A', 'transcript B']);
  });
});

/**
 * TASK_2026_296 item 6, Part B — a rekey landing mid-curate must not produce a
 * double-curate.
 *
 * A residual hook path can start a curate under the **tabId**, because the SDK
 * UUID does not exist until the system `init` message lands. When it does land,
 * `MemoryTriggerService.rekeySession` fires and moves the in-flight coalescing
 * key onto the UUID. If it did not, the guard would still be holding the old
 * key and a curate triggered under the UUID would start a SECOND concurrent
 * run of the same session (plan §6c Q3).
 *
 * Both ids here are real UUID v4 strings — a tabId IS one, so `tab_N` would
 * make these pass for the wrong reason.
 */
describe('MemoryCuratorService — rekeySession (TASK_2026_296)', () => {
  const TAB_ID = '4a4a0d5e-6a1c-4d2f-9d3b-3e6f1c5a7b21';
  const REAL_ID = 'b7c2f9a1-0e44-4a6b-8c1d-2f5e9a3b6d70';
  const OTHER_ID = 'f31c8a2d-55b6-4e19-9a07-1d8c4b2e6f93';

  function gatedLlm(): {
    llm: ICuratorLLM;
    transcripts: string[];
    release: () => void;
  } {
    const transcripts: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const llm = {
      extract: jest.fn(async (transcript: string) => {
        transcripts.push(transcript);
        await gate;
        return { status: 'extracted', drafts: [] };
      }),
      resolve: jest.fn(async () => []),
    } as unknown as ICuratorLLM;
    return { llm, transcripts, release: () => release() };
  }

  it('runs exactly one curate when the rekey lands mid-flight', async () => {
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    // Armed under the tabId — the residual path.
    const started = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      transcript: 'the one real run',
    });

    svc.rekeySession(TAB_ID, REAL_ID);

    // The trigger now fires under the canonical id. Without the rekey this
    // would miss the in-flight guard and start a second concurrent run.
    const afterRekey = svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws',
      transcript: 'the double that must not happen',
    });

    release();
    const [a, b] = await Promise.all([started, afterRekey]);

    expect(transcripts).toEqual(['the one real run']);
    expect(b).toEqual(a);
  });

  it('drains the migrated key when the run settles, so the session is curatable again', async () => {
    // The migrated entry inherits a `.finally` that deletes the OLD key, so
    // without a re-armed cleanup it would sit under `toId` forever and every
    // later curate would be handed a long-settled promise.
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const started = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      transcript: 'first run',
    });
    svc.rekeySession(TAB_ID, REAL_ID);
    release();
    await started;
    await Promise.resolve();

    await svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws',
      transcript: 'second run',
    });

    expect(transcripts).toEqual(['first run', 'second run']);
  });

  it('refuses to overwrite an entry already held under toId', async () => {
    // R4. The destination is a LIVE run; the fromId entry is discarded rather
    // than clobbering it, and the destination's own promise still serves its
    // callers.
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const underTab = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      transcript: 'tab run',
    });
    const underReal = svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws',
      transcript: 'real run',
    });

    svc.rekeySession(TAB_ID, REAL_ID);

    // The destination is unchanged: a further curate under REAL_ID still
    // coalesces onto the run that was already there.
    const third = svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws',
      transcript: 'must coalesce onto the real run',
    });

    release();
    const [, realStats, thirdStats] = await Promise.all([
      underTab,
      underReal,
      third,
    ]);
    expect(transcripts).toEqual(['tab run', 'real run']);
    expect(thirdStats).toEqual(realStats);
  });

  // Paired-isolation siblings: the rekey must be inert where it has no
  // business acting, and must leave every unrelated session alone.
  it('is a no-op for a blank, identical or unrelated id', async () => {
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const running = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      transcript: 'untouched run',
    });

    svc.rekeySession('', REAL_ID);
    svc.rekeySession(TAB_ID, '   ');
    svc.rekeySession(TAB_ID, TAB_ID);
    svc.rekeySession(OTHER_ID, REAL_ID);

    // Still coalescing under its original key — nothing moved.
    const same = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws',
      transcript: 'must coalesce',
    });

    release();
    const [a, b] = await Promise.all([running, same]);
    expect(transcripts).toEqual(['untouched run']);
    expect(b).toEqual(a);
  });

  it('migrates only the matching workspace-scoped keys', async () => {
    // The key is `${workspaceRoot ?? ''}::${sessionId}`, so one session can hold
    // several entries. All of them move; a same-id entry in another workspace
    // must not be left behind, and another session's entry must not move.
    const { llm, transcripts, release } = gatedLlm();
    const svc = buildService({ llm });

    const inA = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws-a',
      transcript: 'ws-a run',
    });
    const inB = svc.curate({
      sessionId: TAB_ID,
      workspaceRoot: '/ws-b',
      transcript: 'ws-b run',
    });
    const other = svc.curate({
      sessionId: OTHER_ID,
      workspaceRoot: '/ws-a',
      transcript: 'other session run',
    });

    svc.rekeySession(TAB_ID, REAL_ID);

    const coalescedA = svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws-a',
      transcript: 'should coalesce onto ws-a',
    });
    const coalescedB = svc.curate({
      sessionId: REAL_ID,
      workspaceRoot: '/ws-b',
      transcript: 'should coalesce onto ws-b',
    });

    release();
    const [statsA, statsB, , cA, cB] = await Promise.all([
      inA,
      inB,
      other,
      coalescedA,
      coalescedB,
    ]);
    expect(transcripts).toEqual(['ws-a run', 'ws-b run', 'other session run']);
    expect(cA).toEqual(statsA);
    expect(cB).toEqual(statsB);
  });
});

/**
 * TASK_2026_352 — the prompt cap lives at the pipeline's chokepoint.
 *
 * The fault it closes was a CALL SITE that forgot: the memory boot scan read a
 * whole session with no `tailBytes` and skipped `composeTranscript`, the only
 * clamp on the live path, producing a 170 655-character prompt
 * (`tmp/logs/log.log:1017`). A cap on any one caller would have left the next
 * one free to repeat it, so these tests assert on what the LLM RECEIVES.
 */
describe('MemoryCuratorService — the chunked curation budget (TASK_2026_367)', () => {
  function makeLlmSpy(drafts: readonly unknown[] = []): {
    llm: ICuratorLLM;
    extract: jest.Mock;
    resolve: jest.Mock;
  } {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts });
    const resolve = jest.fn().mockResolvedValue([]);
    return {
      extract,
      resolve,
      llm: { extract, resolve } as unknown as ICuratorLLM,
    };
  }

  /** A transcript of `records` blocks of `size` characters each. */
  function transcriptOf(records: number, size: number): string {
    return Array.from(
      { length: records },
      (_, i) => `USER: turn ${i} ${'x'.repeat(size)}`,
    ).join('\n\n');
  }

  it('a transcript under the cap costs exactly one extract and one resolve', async () => {
    const draft = {
      kind: 'fact' as const,
      subject: 's',
      content: 'c',
      salienceHint: 0.5,
    };
    const spy = makeLlmSpy([draft]);
    const svc = buildService({ llm: spy.llm });

    await svc.curate({
      sessionId: 's1',
      transcript: 'USER: hello\n\nASSISTANT: hi',
    });

    expect(spy.extract).toHaveBeenCalledTimes(1);
    expect(spy.resolve).toHaveBeenCalledTimes(1);
    expect(spy.extract.mock.calls[0][0]).toBe('USER: hello\n\nASSISTANT: hi');
  });

  it('never hands extract() more than one window, on any call', async () => {
    const spy = makeLlmSpy();
    const svc = buildService({ llm: spy.llm });
    const transcript = transcriptOf(268, 640);

    expect(transcript.length).toBeGreaterThan(170_000);

    await svc.curate({ sessionId: 's1', transcript });

    expect(spy.extract.mock.calls.length).toBeGreaterThan(1);
    for (const call of spy.extract.mock.calls) {
      expect((call[0] as string).length).toBeLessThanOrEqual(
        CURATOR_TRANSCRIPT_MAX_CHARS,
      );
    }
  });

  it('a 400 KB transcript costs at most 8 extracts and exactly one resolve, and the resolve receives every window union', async () => {
    let window = 0;
    const extract = jest.fn().mockImplementation(() => {
      window++;
      return Promise.resolve({
        status: 'extracted',
        drafts: [
          {
            kind: 'fact',
            subject: `s${window}`,
            content: 'c',
            salienceHint: 1,
          },
          // Repeated verbatim by every window — the union must keep one.
          { kind: 'fact', subject: 'shared', content: 'same', salienceHint: 1 },
        ],
      });
    });
    const resolve = jest.fn().mockResolvedValue([]);
    const svc = buildService({
      llm: { extract, resolve } as unknown as ICuratorLLM,
    });

    await svc.curate({
      sessionId: 's-400k',
      transcript: transcriptOf(400, 1_000),
    });

    expect(extract.mock.calls.length).toBeGreaterThan(1);
    expect(extract.mock.calls.length).toBeLessThanOrEqual(CURATOR_MAX_WINDOWS);
    expect(resolve).toHaveBeenCalledTimes(1);

    const sent = resolve.mock.calls[0][0] as { subject: string }[];
    expect(sent).toHaveLength(extract.mock.calls.length + 1);
    expect(sent.filter((d) => d.subject === 'shared')).toHaveLength(1);
  });

  it('an extract rejection on window 3 records a curator error and issues no resolve', async () => {
    let call = 0;
    const extract = jest.fn().mockImplementation(() => {
      call++;
      if (call === 3) return Promise.reject(new Error('window 3 exploded'));
      return Promise.resolve({ status: 'extracted', drafts: [] });
    });
    const resolve = jest.fn().mockResolvedValue([]);
    const svc = buildService({
      llm: { extract, resolve } as unknown as ICuratorLLM,
    });

    const stats = await svc.curate({
      sessionId: 's-boom',
      transcript: transcriptOf(400, 1_000),
    });

    expect(extract).toHaveBeenCalledTimes(3);
    expect(resolve).not.toHaveBeenCalled();
    expect(stats.extracted).toBe(0);
    const evt = svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt?.error).toBe(curatorRunMessage('curator-error'));
    expect(JSON.stringify(evt)).not.toContain('window 3 exploded');
  });

  it('an abort signalled after window 2 stops the loop', async () => {
    const controller = new AbortController();
    let call = 0;
    const extract = jest.fn().mockImplementation(() => {
      call++;
      if (call === 2) controller.abort();
      return Promise.resolve({ status: 'extracted', drafts: [] });
    });
    const resolve = jest.fn().mockResolvedValue([]);
    const svc = buildService({
      llm: { extract, resolve } as unknown as ICuratorLLM,
    });

    await svc.curate({
      sessionId: 's-abort',
      transcript: transcriptOf(400, 1_000),
      signal: controller.signal,
    });

    expect(extract).toHaveBeenCalledTimes(2);
    expect(resolve).not.toHaveBeenCalled();
    const evt = svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt?.error).toBe(curatorRunMessage('curator-error'));
    expect(evt?.stats).toMatchObject({
      reason: 'curator-error',
      stage: 'extract',
    });
  });

  it('a stalled window stops the loop and takes the stall path', async () => {
    let call = 0;
    const extract = jest.fn().mockImplementation(() => {
      call++;
      if (call === 2) {
        return Promise.resolve({
          status: 'stalled',
          reason: 'provider-cooling-down',
          providerId: 'p1',
        });
      }
      return Promise.resolve({ status: 'extracted', drafts: [] });
    });
    const resolve = jest.fn().mockResolvedValue([]);
    const svc = buildService({
      llm: { extract, resolve } as unknown as ICuratorLLM,
    });

    const stats = await svc.curate({
      sessionId: 's-stall',
      transcript: transcriptOf(400, 1_000),
    });

    expect(stats.outcome).toBe('stalled');
    expect(extract).toHaveBeenCalledTimes(2);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('warns only when a transcript exceeds even the chunked budget', async () => {
    const spy = makeLlmSpy();
    const logger = makeLogger() as unknown as { warn: jest.Mock };
    const svc = buildService({ llm: spy.llm, logger: logger as never });

    await svc.curate({
      sessionId: 's-loud',
      transcript: transcriptOf(400, 1_000),
    });

    const call = logger.warn.mock.calls.find((c) =>
      String(c[0]).includes('exceeded the chunked curation budget'),
    );
    expect(call).toBeDefined();
    expect(call?.[1]).toMatchObject({
      sessionId: 's-loud',
      cap: CURATOR_TRANSCRIPT_MAX_CHARS * CURATOR_MAX_WINDOWS,
    });
    expect(
      (call?.[1] as { droppedChars: number }).droppedChars,
    ).toBeGreaterThan(130_000);
  });

  it('says nothing when the whole transcript fit', async () => {
    const spy = makeLlmSpy();
    const logger = makeLogger() as unknown as { warn: jest.Mock };
    const svc = buildService({ llm: spy.llm, logger: logger as never });

    await svc.curate({ sessionId: 's-quiet', transcript: 'USER: short' });

    expect(
      logger.warn.mock.calls.filter((c) =>
        String(c[0]).includes('exceeded the chunked curation budget'),
      ),
    ).toHaveLength(0);
  });
});

/**
 * TASK_2026_374 defect 1 — a MANUAL `/compact` plans ONE window.
 *
 * Measured before the fix: a 372-event session split into eight windows spent
 * sequentially at 24-37 s each, roughly four minutes of background provider
 * work on the same account and quota as the compaction the user was waiting
 * for. Automatic threshold compaction keeps the full budget — nobody is waiting
 * on it, and the coverage the chunked budget buys is the whole point of it.
 */
describe('MemoryCuratorService — manual PreCompact window budget', () => {
  type PreCompactData = Parameters<
    Parameters<ICompactionCallbackRegistry['register']>[0]
  >[0];

  /** A transcript of `records` blocks of `size` characters each. */
  function transcriptOf(records: number, size: number): string {
    return Array.from(
      { length: records },
      (_, i) => `USER: turn ${i} ${'x'.repeat(size)}`,
    ).join('\n\n');
  }

  function buildHarness(transcript: string): {
    fire: (trigger: 'manual' | 'auto') => Promise<void>;
    extract: jest.Mock;
    resolve: jest.Mock;
    logger: { info: jest.Mock; warn: jest.Mock };
  } {
    let handler: ((data: PreCompactData) => void) | null = null;
    const registry = {
      register: jest.fn((cb: (data: PreCompactData) => void) => {
        handler = cb;
        return () => {
          /* noop */
        };
      }),
    } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue(transcript),
    } as unknown as ITranscriptReader;
    // One draft per window: `doCurate` short-circuits before `resolve` when
    // the union is empty, so an empty extraction could not tell "one window"
    // from "eight windows" by the resolve count.
    const extract = jest.fn().mockResolvedValue({
      status: 'extracted',
      drafts: [{ kind: 'fact', subject: 's', content: 'c', salienceHint: 0.5 }],
    });
    const resolve = jest.fn().mockResolvedValue([]);
    const logger = makeLogger();
    const svc = new MemoryCuratorService(
      logger,
      registry,
      store,
      transcriptReader,
      { extract, resolve } as unknown as ICuratorLLM,
    );
    svc.start();

    return {
      extract,
      resolve,
      logger: logger as unknown as { info: jest.Mock; warn: jest.Mock },
      fire: async (trigger) => {
        if (!handler)
          throw new Error('curator did not subscribe to PreCompact');
        handler({
          sessionId: 's-compact',
          trigger,
          timestamp: Date.now(),
          preTokens: 333_538,
          cwd: '/ws',
        });
        await svc.drain();
      },
    };
  }

  it('plans exactly one window on a transcript that would otherwise plan eight', async () => {
    const h = buildHarness(transcriptOf(400, 1_000));

    await h.fire('manual');

    expect(h.extract).toHaveBeenCalledTimes(1);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it('keeps the full eight-window budget on an automatic trigger', async () => {
    const h = buildHarness(transcriptOf(400, 1_000));

    await h.fire('auto');

    expect(h.extract).toHaveBeenCalledTimes(CURATOR_MAX_WINDOWS);
    expect(h.resolve).toHaveBeenCalledTimes(1);
  });

  it('logs the narrowed clamp at info, keeping the warn for the rare case', async () => {
    const h = buildHarness(transcriptOf(400, 1_000));

    await h.fire('manual');

    expect(
      h.logger.warn.mock.calls.filter((c: unknown[]) =>
        String(c[0]).includes('exceeded the chunked curation budget'),
      ),
    ).toHaveLength(0);
    const narrowed = h.logger.info.mock.calls.find((c: unknown[]) =>
      String(c[0]).includes('clamped to the narrowed curation budget'),
    );
    expect(narrowed).toBeDefined();
    expect(narrowed?.[1]).toMatchObject({
      sessionId: 's-compact',
      budgetWindows: 1,
      cap: CURATOR_TRANSCRIPT_MAX_CHARS,
    });
  });

  it('leaves a short manual compaction at its unchanged one-window cost', async () => {
    const h = buildHarness('USER: hello\n\nASSISTANT: hi');

    await h.fire('manual');

    expect(h.extract).toHaveBeenCalledTimes(1);
    expect(h.extract.mock.calls[0][0]).toBe('USER: hello\n\nASSISTANT: hi');
    expect(
      h.logger.info.mock.calls.filter((c: unknown[]) =>
        String(c[0]).includes('clamped to the narrowed curation budget'),
      ),
    ).toHaveLength(0);
  });

  it('cannot be widened past CURATOR_MAX_WINDOWS by a call site', async () => {
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const svc = buildService({
      llm: {
        extract,
        resolve: jest.fn().mockResolvedValue([]),
      } as unknown as ICuratorLLM,
    });

    await svc.curate({
      sessionId: 's-greedy',
      transcript: transcriptOf(400, 1_000),
      maxWindows: 64,
    });

    expect(extract).toHaveBeenCalledTimes(CURATOR_MAX_WINDOWS);
  });
});

describe('MemoryCuratorService — PreCompact master gate', () => {
  it('does not start a PreCompact curate while memory is paused', async () => {
    type Data = Parameters<
      Parameters<ICompactionCallbackRegistry['register']>[0]
    >[0];
    const handler: { current: ((data: Data) => void) | null } = {
      current: null,
    };
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const service = new MemoryCuratorService(
      makeLogger(),
      {
        register: jest.fn((callback: (data: Data) => void) => {
          handler.current = callback;
          return () => undefined;
        }),
      } as unknown as ICompactionCallbackRegistry,
      {
        list: jest.fn(() => ({ memories: [], total: 0 })),
        findMergeCandidates: jest.fn(() => []),
      } as unknown as MemoryStore,
      {
        read: jest.fn().mockResolvedValue('USER: remembered detail'),
      } as unknown as ITranscriptReader,
      {
        extract,
        resolve: jest.fn().mockResolvedValue([]),
      } as unknown as ICuratorLLM,
      null,
      null,
      {
        getConfiguration: jest.fn(() => false),
      } as unknown as IWorkspaceProvider,
    );
    service.start();

    if (!handler.current) throw new Error('curator did not subscribe');
    handler.current({
      sessionId: 'paused-session',
      trigger: 'auto',
      timestamp: Date.now(),
      preTokens: 1,
      cwd: '/ws',
    });
    await service.drain();

    expect(extract).not.toHaveBeenCalled();
  });
});

/**
 * TASK_2026_597 A7 (R5.5) — PreCompact curations of one session are coalesced
 * to at most one per {@link CURATOR_PRECOMPACT_MIN_INTERVAL_MS}.
 */
describe('MemoryCuratorService — PreCompact coalescing (TASK_2026_597 A7)', () => {
  type PreCompactData = Parameters<
    Parameters<ICompactionCallbackRegistry['register']>[0]
  >[0];

  let now: number;
  beforeEach(() => {
    now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function buildHarness(): {
    svc: MemoryCuratorService;
    fire: (sessionId?: string, trigger?: string) => Promise<void>;
    read: jest.Mock;
    register: jest.Mock;
    dispose: jest.Mock;
    logger: { info: jest.Mock };
    extract: jest.Mock;
  } {
    let handler: ((data: PreCompactData) => void) | null = null;
    const dispose = jest.fn();
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const register = jest.fn((cb: (data: PreCompactData) => void) => {
      handler = cb;
      return dispose;
    });
    const registry = { register } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const read = jest.fn().mockResolvedValue('USER: hello\n\nASSISTANT: hi');
    const logger = makeLogger();
    const svc = new MemoryCuratorService(
      logger,
      registry,
      store,
      { read } as unknown as ITranscriptReader,
      {
        extract,
        resolve: jest.fn(async (drafts: readonly ExtractedMemoryDraft[]) =>
          drafts.map((draft) => ({ ...draft, mergeTargetId: null })),
        ),
      } as unknown as ICuratorLLM,
    );
    svc.start();
    return {
      svc,
      read,
      register,
      dispose,
      extract,
      logger: logger as unknown as { info: jest.Mock },
      fire: async (sessionId = 's-compact', trigger = 'auto') => {
        if (!handler)
          throw new Error('curator did not subscribe to PreCompact');
        handler({
          sessionId,
          trigger: trigger as PreCompactData['trigger'],
          timestamp: now,
          preTokens: 150_000,
          cwd: '/ws',
        });
        await svc.drain();
      },
    };
  }

  function skipLogs(logger: { info: jest.Mock }): unknown[][] {
    return logger.info.mock.calls.filter((c: unknown[]) =>
      String(c[0]).includes('skipping a PreCompact curation'),
    );
  }

  it('fires once for two PreCompacts within the interval, logs the skip, and stays registered', async () => {
    const h = buildHarness();

    await h.fire();
    now += CURATOR_PRECOMPACT_MIN_INTERVAL_MS - 1;
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(1);
    const skips = skipLogs(h.logger);
    expect(skips).toHaveLength(1);
    expect(skips[0][1]).toMatchObject({
      sessionId: 's-compact',
      trigger: 'auto',
      sinceLastMs: CURATOR_PRECOMPACT_MIN_INTERVAL_MS - 1,
      minIntervalMs: CURATOR_PRECOMPACT_MIN_INTERVAL_MS,
    });
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(h.dispose).not.toHaveBeenCalled();
  });

  it('fires again once the interval has passed', async () => {
    const h = buildHarness();

    await h.fire();
    now += CURATOR_PRECOMPACT_MIN_INTERVAL_MS;
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(0);
  });

  it('measures the interval from the last PreCompact that fired, not the last one skipped', async () => {
    const h = buildHarness();

    await h.fire();
    now += CURATOR_PRECOMPACT_MIN_INTERVAL_MS / 2;
    await h.fire();
    now += CURATOR_PRECOMPACT_MIN_INTERVAL_MS / 2;
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(2);
  });

  it('keeps one watermark per session', async () => {
    const h = buildHarness();

    await h.fire('s-a');
    await h.fire('s-b');

    expect(h.read).toHaveBeenCalledTimes(2);
  });

  it('forgets the watermark when the session ends', async () => {
    const h = buildHarness();

    await h.fire();
    h.svc.forgetSession('s-compact');
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(2);
  });

  it('does not stamp the watermark when the pass fails, so the next PreCompact retries', async () => {
    const h = buildHarness();
    h.extract.mockResolvedValueOnce({
      status: 'stalled',
      reason: 'provider-unreachable',
      providerId: 'openai-codex',
    });

    await h.fire();
    now += 1_000;
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(0);
  });

  it('a thrown PreCompact curate pushes the fixed sentence, never the raw text', async () => {
    const SENTINEL =
      'upstream 401 key=sk-SENTINEL-7f3a https://internal.example';
    const h = buildHarness();
    jest.spyOn(h.svc, 'curate').mockRejectedValueOnce(new Error(SENTINEL));
    const logger = h.logger as unknown as { error: jest.Mock };

    await h.fire();
    for (let i = 0; i < 8; i++) await Promise.resolve();

    const errors = h.svc.recentEvents(10).filter((e) => e.kind === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].error).toBe(curatorRunMessage('curator-error'));
    expect(JSON.stringify(h.svc.recentEvents(10))).not.toContain('sk-SENTINEL');
    expect(logger.error).toHaveBeenCalledWith(
      '[memory-curator] curate() failed',
      expect.objectContaining({ message: SENTINEL }),
    );
  });

  it('an unsupported-provider stall stays stalled and records the sentence as the last run', async () => {
    const h = buildHarness();
    h.extract.mockResolvedValueOnce({
      status: 'stalled',
      reason: 'provider-unsupported',
      providerId: 'openai-codex',
    });

    const stats = await h.svc.curate({
      sessionId: 's-codex',
      transcript: 'USER: hello\n\nASSISTANT: hi',
    });

    expect(stats.outcome).toBe('stalled');
    expect(stats.reason).toBe('provider-unsupported');
    expect(stats.error).toBe(curatorRunMessage('provider-unsupported'));
    expect(h.svc.lastRunInfo().stats).toEqual(stats);
    const evt = h.svc.recentEvents(5).find((e) => e.kind === 'curator-error');
    expect(evt?.error).toBe(curatorRunMessage('provider-unsupported'));
    expect(evt?.stats).toMatchObject({ providerId: 'openai-codex' });
  });

  it('stores drafts returned by the native curator port for the curated workspace', async () => {
    const h = buildHarness();
    h.extract.mockResolvedValueOnce({
      status: 'extracted',
      drafts: [
        {
          kind: 'fact',
          subject: 'release-branch-policy',
          content:
            'Release branches require integration tests before deployment.',
          salienceHint: 0.7,
        },
      ],
    });
    const stats = await h.svc.curate({
      sessionId: 's-codex',
      workspaceRoot: '/ws/curated',
      transcript:
        'USER: Release branches require integration tests before deployment.',
    });

    expect(stats).toMatchObject({ outcome: 'ran', extracted: 1, created: 1 });
    expect(h.extract).toHaveBeenCalledWith(
      expect.any(String),
      undefined,
      expect.objectContaining({ workspaceRoot: '/ws/curated' }),
    );
  });

  it('does not skip a manual compaction inside the interval', async () => {
    const h = buildHarness();

    await h.fire('s-compact', 'auto');
    now += 1_000;
    await h.fire('s-compact', 'manual');

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(0);
  });

  it('carries the watermark across rekeySession', async () => {
    const h = buildHarness();

    await h.fire('tab-1');
    h.svc.rekeySession('tab-1', 'real-1');
    await h.fire('real-1');
    await h.fire('tab-1');

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(1);
  });

  /** Holds the next transcript read open until `release()` is called. */
  function holdNextRead(read: jest.Mock): () => void {
    let release: () => void = () => undefined;
    read.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          release = () => resolve('USER: hello\n\nASSISTANT: hi');
        }),
    );
    return () => release();
  }

  it('skips a second auto PreCompact that arrives while the first pass is still pending', async () => {
    const h = buildHarness();
    const release = holdNextRead(h.read);

    const first = h.fire();
    const second = h.fire();
    release();
    await Promise.all([first, second]);

    expect(h.read).toHaveBeenCalledTimes(1);
    expect(
      skipLogs(h.logger).some((c) =>
        String(c[0]).includes('already in flight'),
      ),
    ).toBe(true);

    // The settled reservation became the watermark.
    now += 1_000;
    await h.fire();
    expect(h.read).toHaveBeenCalledTimes(1);
  });

  it('does not stamp the watermark after a manual compaction', async () => {
    const h = buildHarness();

    await h.fire('s-compact', 'manual');
    now += 1_000;
    await h.fire('s-compact', 'auto');

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(0);
  });

  it('stamps the CURRENT session id when the session is rekeyed while its pass is pending', async () => {
    const h = buildHarness();
    const release = holdNextRead(h.read);

    const first = h.fire('tab-1');
    h.svc.rekeySession('tab-1', 'real-1');
    release();
    await first;
    now += 1_000;
    await h.fire('real-1');
    await h.fire('tab-1');

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(1);
    expect(skipLogs(h.logger)[0][1]).toMatchObject({ sessionId: 'real-1' });
  });

  it('does not restore the watermark of a session forgotten while its pass was pending', async () => {
    const h = buildHarness();
    const release = holdNextRead(h.read);

    const first = h.fire();
    h.svc.forgetSession('s-compact');
    release();
    await first;
    now += 1_000;
    await h.fire();

    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(0);
  });

  it('keeps the later watermark when both rekeyed ids have one', async () => {
    const h = buildHarness();
    const halfInterval = CURATOR_PRECOMPACT_MIN_INTERVAL_MS / 2;

    await h.fire('real-1');
    now += halfInterval + 1;
    await h.fire('tab-1');
    h.svc.rekeySession('tab-1', 'real-1');
    now += halfInterval;
    await h.fire('real-1');

    // Measured from tab-1's later pass, real-1 is still inside the interval.
    expect(h.read).toHaveBeenCalledTimes(2);
    expect(skipLogs(h.logger)).toHaveLength(1);
  });
});

/**
 * TASK_2026_376 F4 — a curation window must not be lost to the internal-query
 * concurrency gate.
 *
 * The fake gate below is the real one narrowed to what this test needs: one
 * lane, a ceiling of one, FIFO admission, and a wait ceiling after which the
 * waiter is rejected with the error `InternalQueryQueueTimeoutError` wrapped in
 * the `CuratorLlmQueryError` the curator adapter throws. Every millisecond
 * figure is scaled down from production (60 000 ms budget, 24-37 s windows) so
 * the ratio that produces the defect is preserved and the test stays fast.
 */
class FakeLaneGate {
  private busy = false;
  private readonly waiters: Array<() => void> = [];
  /** Waiters rejected for exceeding the wait ceiling. The number under test. */
  timeouts = 0;

  constructor(private readonly queueTimeoutMs: number) {}

  acquire(): Promise<() => void> {
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve(() => this.release());
    }
    return new Promise<() => void>((resolve, reject) => {
      let settled = false;
      const admit = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.busy = true;
        resolve(() => this.release());
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = this.waiters.indexOf(admit);
        if (index >= 0) this.waiters.splice(index, 1);
        this.timeouts++;
        reject(queueSlotTimeoutError(this.queueTimeoutMs));
      }, this.queueTimeoutMs);
      this.waiters.push(admit);
    });
  }

  private release(): void {
    this.busy = false;
    const next = this.waiters.shift();
    if (next) next();
  }
}

function queueSlotTimeoutError(ms: number): Error {
  const inner = new Error(
    `Internal query waited longer than ${ms}ms for a concurrency slot.`,
  );
  inner.name = 'InternalQueryQueueTimeoutError';
  const wrapped = new Error(
    'The memory curator could not complete its language-model query.',
    { cause: inner },
  );
  wrapped.name = 'CuratorLlmQueryError';
  return wrapped;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An `ICuratorLLM` whose every call must win a slot in `gate` first. */
function makeGatedLlm(
  gate: FakeLaneGate,
  queryMs: number,
): { llm: ICuratorLLM; extractCalls: string[] } {
  const extractCalls: string[] = [];
  const llm: ICuratorLLM = {
    extract: async (transcript: string) => {
      const release = await gate.acquire();
      try {
        extractCalls.push(transcript.slice(0, 12));
        await sleep(queryMs);
        return {
          status: 'extracted',
          drafts: [
            {
              kind: 'fact',
              subject: transcript.slice(0, 12),
              content: 'durable fact',
              salienceHint: 0.5,
            },
          ],
        };
      } finally {
        release();
      }
    },
    resolve: async (drafts) => {
      const release = await gate.acquire();
      try {
        await sleep(queryMs);
        return drafts.map((d) => ({ ...d, mergeTargetId: null }));
      } finally {
        release();
      }
    },
  };
  return { llm, extractCalls };
}

/** Long enough to plan several windows (`CURATOR_WINDOW_MAX_CHARS` is 32 KB). */
function multiWindowTranscript(marker: string): string {
  return Array.from(
    { length: 100 },
    (_, i) => `${marker} USER: turn ${i} ${'x'.repeat(1_000)}`,
  ).join('\n\n');
}

describe('MemoryCuratorService — concurrency-slot loss (TASK_2026_376 F4)', () => {
  it('a sibling window is not lost when a predecessor outlives the wait ceiling', async () => {
    // One query (40 ms) outlives the wait ceiling (15 ms), which is the
    // production ratio that dropped two sessions.
    const gate = new FakeLaneGate(15);
    const { llm, extractCalls } = makeGatedLlm(gate, 40);
    const svc = buildService({ llm });

    const [multi, sibling] = await Promise.all([
      svc.curate({
        sessionId: 'multi-window',
        transcript: multiWindowTranscript('A'),
      }),
      svc.curate({ sessionId: 'sibling', transcript: 'B USER: short session' }),
    ]);

    // The transcript really did cost more than one window — otherwise this
    // test would pass for the wrong reason.
    expect(
      extractCalls.filter((t) => t.startsWith('A')).length,
    ).toBeGreaterThan(1);
    expect(gate.timeouts).toBe(0);
    expect(multi).toMatchObject({ outcome: 'ran' });
    expect(multi.extracted).toBeGreaterThan(0);
    expect(sibling).toMatchObject({ outcome: 'ran' });
    expect(sibling.extracted).toBeGreaterThan(0);
  });

  it('defers instead of reporting a run when the slot is never won', async () => {
    const events: MemoryCuratorEvent[] = [];
    const llm = {
      extract: jest.fn().mockRejectedValue(queueSlotTimeoutError(60_000)),
      resolve: jest.fn(),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });
    svc.onEvent((e) => events.push(e));

    const stats = await svc.curate({
      sessionId: 'congested',
      transcript: 'USER: something worth curating',
    });

    // `'stalled'` is what makes `MemoryTriggerService` leave the observation
    // rows unprocessed, so the next drain curates this session again.
    expect(stats.outcome).toBe('stalled');
    expect(stats.extracted).toBe(0);
    expect(events.map((e) => e.kind)).toContain('rate-limited');
    expect(events.map((e) => e.kind)).not.toContain('curator-run');
    // A deferred pass is not a run, so it must not become "last run".
    expect(svc.lastRunInfo().stats).toBeNull();
  });

  it('reports a dispatched failure as failed, not as a run (TASK_2026_621)', async () => {
    const llm = {
      extract: jest.fn().mockRejectedValue(new Error('provider returned 500')),
      resolve: jest.fn(),
    } as unknown as ICuratorLLM;
    const svc = buildService({ llm });

    const stats = await svc.curate({
      sessionId: 'broken',
      transcript: 'USER: something worth curating',
    });

    // `'ran'` would let the trigger mark the drained observations processed.
    expect(stats.outcome).toBe('failed');
  });
});

/**
 * TASK_2026_376 R1 — the three ways a pass must now decline to consume its
 * input, and the fan-out id it must refuse outright.
 */
describe('MemoryCuratorService — a pass that never read its input reports STALLED', () => {
  type CompactionCallback = Parameters<
    ICompactionCallbackRegistry['register']
  >[0];

  function buildParts(llm: ICuratorLLM): {
    svc: MemoryCuratorService;
    logger: Logger;
    transcriptReader: ITranscriptReader;
    store: MemoryStore;
    callbacks: CompactionCallback[];
  } {
    const callbacks: CompactionCallback[] = [];
    const registry = {
      register: jest.fn((cb: CompactionCallback) => {
        callbacks.push(cb);
        return () => {
          /* noop */
        };
      }),
    } as unknown as ICompactionCallbackRegistry;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const transcriptReader = {
      read: jest.fn().mockResolvedValue('a real transcript'),
    } as unknown as ITranscriptReader;
    const logger = makeLogger();
    const svc = new MemoryCuratorService(
      logger,
      registry,
      store,
      transcriptReader,
      llm,
    );
    return { svc, logger, transcriptReader, store, callbacks };
  }

  function llmReturning(extraction: unknown): ICuratorLLM {
    return {
      extract: jest.fn().mockResolvedValue(extraction),
      resolve: jest.fn().mockResolvedValue([]),
    } as unknown as ICuratorLLM;
  }

  it('maps a NO-OUTPUT extraction to stalled, so the observations survive', async () => {
    // The pass reached the model, spent its turns on tool calls and never wrote
    // its JSON. Reporting `'ran'` here is what told `MemoryTriggerService` to
    // mark the drained observation rows processed for a curation that produced
    // nothing — the same data loss F4 had just closed, on a different path.
    const { svc } = buildParts(
      llmReturning({
        status: 'no-output',
        usedTools: true,
        toolNames: ['mcp__ptah__ptah_memory_search'],
      }),
    );

    const stats = await svc.curate({
      sessionId: 'tool-only-session',
      transcript: 'a real transcript worth curating',
    });

    expect(stats.outcome).toBe('stalled');
    expect(stats.extracted).toBe(0);
    // A stalled pass is not a run: it must not overwrite the last real one.
    expect(svc.lastRunInfo().at).toBeNull();
    const kinds = svc.recentEvents(20).map((e) => e.kind);
    expect(kinds).toContain('rate-limited');
    expect(kinds).not.toContain('curator-run');
  });

  it('records WHY it deferred, so a quiet curator can be diagnosed', async () => {
    const { svc } = buildParts(
      llmReturning({ status: 'no-output', usedTools: false, toolNames: [] }),
    );
    await svc.curate({ sessionId: 's1', transcript: 'a real transcript' });
    const event = svc.recentEvents(20).find((e) => e.kind === 'rate-limited');
    expect(event?.stats).toMatchObject({
      source: 'curator-llm',
      reason: 'no-output',
      usedTools: false,
    });
  });

  it('does not run the pipeline at all for a caller that already aborted', async () => {
    const llm = llmReturning({ status: 'extracted', drafts: [] });
    const { svc } = buildParts(llm);
    const controller = new AbortController();
    controller.abort();

    const stats = await svc.curate({
      sessionId: 'withdrawn',
      transcript: 'a real transcript',
      signal: controller.signal,
    });

    expect(stats.outcome).toBe('stalled');
    expect(llm.extract).not.toHaveBeenCalled();
  });

  it('refuses a PreCompact fan-out for an internal one-shot query id', async () => {
    // `internal-query-<epoch>` names no session and has no transcript on disk.
    // With `maxTurns: 6` the curator's OWN query can now cross a compaction
    // boundary, so this id can be fanned back into the service that produced it
    // (TASK_2026_376 R1, logic finding 4).
    const { svc, transcriptReader, callbacks } = buildParts(
      llmReturning({ status: 'extracted', drafts: [] }),
    );
    svc.start();
    expect(callbacks).toHaveLength(1);

    callbacks[0]({
      sessionId: 'internal-query-1757000000000',
      trigger: 'auto',
      timestamp: Date.now(),
      preTokens: 100_000,
      cwd: 'D:/ws',
    });
    await Promise.resolve();

    expect(transcriptReader.read).not.toHaveBeenCalled();
    expect(svc.recentEvents(20)).toHaveLength(0);
  });

  it('still curates a real session id through the same fan-out', async () => {
    const { svc, transcriptReader, callbacks } = buildParts(
      llmReturning({ status: 'extracted', drafts: [] }),
    );
    svc.start();

    callbacks[0]({
      sessionId: '50653b50-a03b-45a5-937b-b4944ab2e9f1',
      trigger: 'auto',
      timestamp: Date.now(),
      preTokens: 100_000,
      cwd: 'D:/ws',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(transcriptReader.read).toHaveBeenCalled();
  });

  it('defers a pass that waits past the job-queue ceiling instead of hanging', async () => {
    // The `memory:runNow` RPC calls `curate()` with no signal, so before the
    // ceiling a user-triggered pass could sit behind background passes with no
    // bound and nothing to cancel it (TASK_2026_376 R1, logic finding 3).
    jest.useFakeTimers();
    try {
      let releaseFirst!: () => void;
      const firstPass = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const llm = {
        extract: jest.fn(async () => {
          await firstPass;
          return { status: 'extracted', drafts: [] };
        }),
        resolve: jest.fn().mockResolvedValue([]),
      } as unknown as ICuratorLLM;
      const { svc } = buildParts(llm);

      const blocking = svc.curate({
        sessionId: 'background-pass',
        transcript: 'a real transcript',
      });
      // The 180 s ceiling is the USER class's: a person waits on this one.
      // A background pass has the longer ceiling (next test).
      const queued = svc.curate({
        sessionId: 'user-triggered-pass',
        transcript: 'a real transcript',
        userInitiated: true,
      });

      await Promise.resolve();
      jest.advanceTimersByTime(CURATOR_QUEUE_WAIT_CEILING_MS + 1);

      const queuedStats = await queued;
      expect(queuedStats.outcome).toBe('stalled');
      // The chain is intact: the blocking pass still owns its slot and still
      // finishes normally.
      expect(llm.extract).toHaveBeenCalledTimes(1);
      releaseFirst();
      await expect(blocking).resolves.toMatchObject({ outcome: 'ran' });
      // The abandoned pass is never dispatched, even once its turn arrives.
      await Promise.resolve();
      expect(llm.extract).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

/**
 * TASK_2026_437 C14, Batch 16b. `memory:runNow` is the one curate a user waits
 * on: it passes `userInitiated`, and every LLM call of that pass — each extract
 * window and the resolve — must carry it so the adapter skips the governor. A
 * trigger-driven pass carries nothing.
 */
describe('MemoryCuratorService — userInitiated reaches every curator LLM call', () => {
  function harness() {
    const draft = {
      kind: 'fact' as const,
      subject: 'ptah',
      content: 'lanes exist',
      salienceHint: 0.5,
    };
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [draft] });
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: null }]);
    const svc = new MemoryCuratorService(
      makeLogger(),
      {
        register: jest.fn(() => () => undefined),
      } as unknown as ICompactionCallbackRegistry,
      {
        list: jest.fn(() => ({ memories: [], total: 0 })),
        findMergeCandidates: jest.fn(() => []),
        insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
        appendChunks: jest.fn().mockResolvedValue(undefined),
        getById: jest.fn(),
      } as unknown as MemoryStore,
      { read: jest.fn() } as unknown as ITranscriptReader,
      { extract, resolve } as unknown as ICuratorLLM,
    );
    return { svc, extract, resolve };
  }

  it('passes { userInitiated: true } to extract and resolve for the runNow pass', async () => {
    const { svc, extract, resolve } = harness();

    await svc.curate({
      sessionId: 'manual-1',
      workspaceRoot: '/ws',
      transcript: '{"type":"user","content":"remember the lanes"}',
      userInitiated: true,
    });

    expect(extract).toHaveBeenCalled();
    for (const call of extract.mock.calls) {
      expect(call[2]).toEqual({
        userInitiated: true,
        workspaceRoot: '/ws',
        governorAdmitted: true,
      });
    }
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve.mock.calls[0][3]).toEqual({
      userInitiated: true,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
  });

  it('logs once when a user-initiated curate joins an in-flight pass, and changes nothing else', async () => {
    const { svc, extract } = harness();
    const logger = (svc as unknown as { logger: { info: jest.Mock } }).logger;
    let releaseExtract: () => void = () => undefined;
    // The options object is live (the pass state is read at every use), so the
    // lane a window is dispatched on is captured at call time.
    let firstWindowLane: boolean | undefined;
    extract.mockImplementationOnce(
      (_window: unknown, _signal: unknown, options: CuratorCallOptions) => {
        firstWindowLane = options.userInitiated;
        return new Promise((resolve) => {
          releaseExtract = () => resolve({ status: 'extracted', drafts: [] });
        });
      },
    );
    const input = {
      sessionId: 'shared-1',
      workspaceRoot: '/ws',
      transcript: '{"type":"user","content":"remember the lanes"}',
    };

    const background = svc.curate(input);
    const manual = svc.curate({ ...input, userInitiated: true });

    const joined = logger.info.mock.calls.filter((call) =>
      String(call[0]).includes('joined an in-flight pass'),
    );
    expect(joined).toEqual([
      [
        '[memory-curator] user-initiated curate joined an in-flight pass; it was promoted to the user lane',
        { sessionId: 'shared-1' },
      ],
    ]);

    await new Promise((resolve) => setImmediate(resolve));
    releaseExtract();
    const [backgroundStats, manualStats] = await Promise.all([
      background,
      manual,
    ]);
    // One pass, shared: the manual call got the background pass's result. The
    // join came before the first window was dispatched, so the promoted pass
    // ran that window on the user lane.
    expect(manualStats).toEqual(backgroundStats);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(firstWindowLane).toBe(true);
  });

  it('leaves userInitiated unset for a pass nobody is waiting on', async () => {
    const { svc, extract, resolve } = harness();

    await svc.curate({
      sessionId: 'trigger-1',
      workspaceRoot: '/ws',
      transcript: '{"type":"user","content":"remember the lanes"}',
    });

    expect(extract.mock.calls[0][2]).toEqual({
      userInitiated: undefined,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
    expect(resolve.mock.calls[0][3]).toEqual({
      userInitiated: undefined,
      workspaceRoot: '/ws',
      governorAdmitted: true,
    });
  });
});

/**
 * TASK_2026_563 M3 + M5 criterion 8: the resolve candidates are tier 1 plus a
 * scoped tier 2 of semantic hits, and a resolver-chosen merge target is used
 * only when it was in that list and is still an active row in this workspace.
 * Real SQLite store, so the guard reads the actual `quarantined_at` and
 * `workspace_root` columns.
 */
describe('MemoryCuratorService — tier-2 merge candidates and the merge guard', () => {
  const WS = '/ws/guard';
  const TRANSCRIPT = '{"type":"user","content":"remember the alpha decision"}';
  const zeroEmbedder = {
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;

  let t: RetentionTestDb;
  let store: MemoryStore;

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
    store = new MemoryStore(makeLogger(), t.connection, zeroEmbedder, {
      available: true,
    } as VecStatusService);
    seedMemories(t.raw, [
      { id: 'tier1-row', workspaceRoot: WS, salience: 0.7 },
      { id: 'quarantine-me', workspaceRoot: WS, salience: 0.4 },
      { id: 'semantic-row', workspaceRoot: WS, salience: 0.5 },
      { id: 'foreign-row', workspaceRoot: '/ws/other', salience: 0.5 },
    ]);
    const setSubject = t.raw.prepare(
      'UPDATE memories SET subject = ? WHERE id = ?',
    );
    setSubject.run('alpha', 'tier1-row');
    setSubject.run('alpha', 'quarantine-me');
    setSubject.run('unrelated topic', 'semantic-row');
    setSubject.run('alpha', 'foreign-row');
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  const draft = {
    kind: 'fact' as const,
    subject: 'alpha',
    content: 'alpha decision recorded',
    salienceHint: 0.5,
  };

  function searchReturning(ids: readonly string[]): {
    search: MemorySearchService;
    searchRich: jest.Mock;
  } {
    const searchRich = jest.fn(async () => ({
      hits: ids.map((id) => {
        const memory = store.getById(memoryId(id));
        if (!memory) throw new Error(`seed row ${id} missing`);
        return { memory } as unknown as MemorySearchHit;
      }),
      bm25Only: false,
    }));
    return {
      search: { searchRich } as unknown as MemorySearchService,
      searchRich,
    };
  }

  function build(
    resolve: jest.Mock,
    search: MemorySearchService | null,
    logger: Logger = makeLogger(),
  ): MemoryCuratorService {
    return new MemoryCuratorService(
      logger,
      {
        register: jest.fn(() => () => undefined),
      } as unknown as ICompactionCallbackRegistry,
      store,
      { read: jest.fn() } as unknown as ITranscriptReader,
      {
        extract: jest
          .fn()
          .mockResolvedValue({ status: 'extracted', drafts: [draft] }),
        resolve,
      } as unknown as ICuratorLLM,
      null,
      null,
      null,
      undefined,
      null,
      search,
    );
  }

  const chunkCount = (id: string): number =>
    Number(
      (
        t.raw
          .prepare(
            'SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?',
          )
          .get(id) as { n: number | bigint }
      ).n,
    );
  const memoryCount = (): number =>
    Number(
      (
        t.raw.prepare('SELECT COUNT(*) AS n FROM memories').get() as {
          n: number | bigint;
        }
      ).n,
    );
  const refusals = (logger: Logger): unknown[] =>
    (logger.info as jest.Mock).mock.calls
      .filter((c) => String(c[0]).includes('merge target refused'))
      .map((c) => (c[1] as { reason: string }).reason);

  it('sends tier 1 then scoped tier-2 hits to resolve and merges into a tier-2 candidate', async () => {
    const { search, searchRich } = searchReturning(['semantic-row']);
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: 'semantic-row' }]);
    const svc = build(resolve, search);

    const stats = await svc.curate({
      sessionId: 's-tier2',
      workspaceRoot: WS,
      transcript: TRANSCRIPT,
    });

    expect(searchRich).toHaveBeenCalledWith(
      'alpha alpha decision recorded',
      5,
      WS,
    );
    const related = resolve.mock.calls[0][1] as ReadonlyArray<{ id: string }>;
    expect(
      related
        .slice(0, 2)
        .map((c) => c.id)
        .sort(),
    ).toEqual(['quarantine-me', 'tier1-row']);
    expect(related.map((c) => c.id)[2]).toBe('semantic-row');
    expect(related).toHaveLength(3);
    expect(stats.merged).toBe(1);
    expect(stats.created).toBe(0);
    expect(chunkCount('semantic-row')).toBe(2);
  });

  it('inserts as new when the merge target is outside the candidate list (another workspace)', async () => {
    const { search } = searchReturning([]);
    const logger = makeLogger();
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: 'foreign-row' }]);
    const before = memoryCount();

    const stats = await build(resolve, search, logger).curate({
      sessionId: 's-foreign',
      workspaceRoot: WS,
      transcript: TRANSCRIPT,
    });

    expect(stats.merged).toBe(0);
    expect(stats.created).toBe(1);
    expect(chunkCount('foreign-row')).toBe(1);
    expect(memoryCount()).toBe(before + 1);
    expect(refusals(logger)).toEqual(['not-in-candidates']);
  });

  it('inserts as new when the merge target is a candidate from another workspace scope', async () => {
    // The pass is unscoped (null), so tier 1 is the NULL-workspace rows; the
    // resolver still names a '/ws/guard' id, which getMergeTarget refuses even
    // when forced into the candidate set.
    t.raw
      .prepare('UPDATE memories SET workspace_root = NULL WHERE id = ?')
      .run('quarantine-me');
    const logger = makeLogger();
    const resolve = jest.fn(
      async (_d: unknown, related: ReadonlyArray<{ id: string }>) => {
        expect(related.map((c) => c.id)).toContain('quarantine-me');
        // Simulate the row moving scope between collection and write.
        t.raw
          .prepare('UPDATE memories SET workspace_root = ? WHERE id = ?')
          .run(WS, 'quarantine-me');
        return [{ ...draft, mergeTargetId: 'quarantine-me' }];
      },
    );

    const stats = await build(resolve, null, logger).curate({
      sessionId: 's-scope',
      workspaceRoot: null,
      transcript: TRANSCRIPT,
    });

    expect(stats.merged).toBe(0);
    expect(stats.created).toBe(1);
    expect(chunkCount('quarantine-me')).toBe(1);
    expect(refusals(logger)).toEqual(['ineligible']);
  });

  it('inserts as new when the merge target was quarantined after the candidates were collected', async () => {
    const { search } = searchReturning([]);
    const logger = makeLogger();
    const resolve = jest.fn(
      async (_d: unknown, related: ReadonlyArray<{ id: string }>) => {
        expect(related.map((c) => c.id)).toContain('quarantine-me');
        t.raw
          .prepare(
            `UPDATE memories SET quarantined_at = 5000, quarantine_reason = 'rule:test' WHERE id = ?`,
          )
          .run('quarantine-me');
        return [{ ...draft, mergeTargetId: 'quarantine-me' }];
      },
    );

    const stats = await build(resolve, search, logger).curate({
      sessionId: 's-quarantined',
      workspaceRoot: WS,
      transcript: TRANSCRIPT,
    });

    expect(stats.merged).toBe(0);
    expect(stats.created).toBe(1);
    expect(chunkCount('quarantine-me')).toBe(1);
    expect(refusals(logger)).toEqual(['ineligible']);
  });

  it('inserts once, without counting a merge, when the target is quarantined while its chunk is embedded', async () => {
    // Gate the FIRST embed (the append's) and quarantine the target while it
    // is held: after the pre-resolve guard passed, before the append commits.
    let releaseEmbed: () => void = () => undefined;
    const embedGate = new Promise<void>((resolve) => {
      releaseEmbed = resolve;
    });
    let embedCalls = 0;
    const gatedEmbedder = {
      dim: 384,
      embed: async (texts: readonly string[]) => {
        embedCalls++;
        if (embedCalls === 1) await embedGate;
        return texts.map(() => new Float32Array(384));
      },
    } as unknown as IEmbedder;
    store = new MemoryStore(makeLogger(), t.connection, gatedEmbedder, {
      available: true,
    } as VecStatusService);
    const getMergeTarget = jest.spyOn(store, 'getMergeTarget');
    const insert = jest.spyOn(store, 'insertMemoryWithChunks');
    const logger = makeLogger();
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: 'tier1-row' }]);
    const before = memoryCount();

    const pass = build(resolve, null, logger).curate({
      sessionId: 's-commit-race',
      workspaceRoot: WS,
      transcript: TRANSCRIPT,
    });
    while (embedCalls === 0) {
      await new Promise((r) => setImmediate(r));
    }
    expect(getMergeTarget).toHaveReturnedWith(memoryId('tier1-row'));
    t.raw
      .prepare(
        `UPDATE memories SET quarantined_at = 5000, quarantine_reason = 'rule:test' WHERE id = ?`,
      )
      .run('tier1-row');
    releaseEmbed();
    const stats = await pass;

    expect(stats.merged).toBe(0);
    expect(stats.created).toBe(1);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(memoryCount()).toBe(before + 1);
    expect(chunkCount('tier1-row')).toBe(1);
    expect(refusals(logger)).toEqual(['ineligible-at-commit']);
  });

  it('leaves salience, hits and last_used_at of every candidate unchanged after a pass without a merge', async () => {
    const { search } = searchReturning(['semantic-row']);
    const resolve = jest
      .fn()
      .mockResolvedValue([{ ...draft, mergeTargetId: null }]);
    const snapshot = () =>
      t.raw
        .prepare(
          `SELECT id, salience, hits, last_used_at FROM memories
           WHERE id IN ('tier1-row', 'quarantine-me', 'semantic-row') ORDER BY id`,
        )
        .all();
    const before = snapshot();

    const stats = await build(resolve, search).curate({
      sessionId: 's-readonly',
      workspaceRoot: WS,
      transcript: TRANSCRIPT,
    });

    expect(stats.created).toBe(1);
    expect((resolve.mock.calls[0][1] as unknown[]).length).toBe(3);
    expect(snapshot()).toEqual(before);
  });
});

describe('MemoryCuratorService — bot access passthrough (bots phase 2a, B5b)', () => {
  const TRANSCRIPT = '{"type":"user","content":"remember the alpha decision"}';
  const draft = {
    kind: 'fact' as const,
    subject: 'alpha',
    content: 'alpha decision recorded',
    salienceHint: 0.5,
  };
  const zeroEmbedder = {
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;
  const vecOff = {
    available: false,
    getStatus: () => ({ available: false }),
    on: () => ({ dispose: () => undefined }),
    refresh: () => undefined,
  };

  function candidateSet(
    candidates: ReadonlyArray<{ id: string; subject: string | null }>,
  ): MergeCandidateSet {
    return {
      candidates: candidates.map((c) => ({ ...c, content: 'seeded' })),
      tier1Count: candidates.length,
      tier2Count: 0,
      tier2Queries: 0,
      bm25Only: false,
      tier2Skipped: null,
    };
  }

  function ownedAccess(): AdmittedBotAccess {
    return createAdmittedBotAccess({
      principalBotId: FIXTURE_BOT_A,
      partition: {
        kind: 'owned',
        ownerBotId: FIXTURE_BOT_A,
        root: FIXTURE_ROOT_W1,
      },
      runRoot: FIXTURE_ROOT_W1,
    });
  }

  function buildWith(
    store: MemoryStore,
    llm: ICuratorLLM,
    logger: Logger = makeLogger(),
  ): MemoryCuratorService {
    return new MemoryCuratorService(
      logger,
      {
        register: jest.fn(() => () => undefined),
      } as unknown as ICompactionCallbackRegistry,
      store,
      { read: jest.fn() } as unknown as ITranscriptReader,
      llm,
    );
  }

  function llmResolving(resolve: jest.Mock): ICuratorLLM {
    return {
      extract: jest
        .fn()
        .mockResolvedValue({ status: 'extracted', drafts: [draft] }),
      resolve,
    } as unknown as ICuratorLLM;
  }

  async function ownershipCode(work: Promise<unknown>): Promise<string> {
    try {
      await work;
    } catch (error: unknown) {
      if (error instanceof MemoryOwnershipError) return error.code;
      throw error;
    }
    return 'none';
  }

  let collect: jest.SpyInstance;

  beforeEach(() => {
    collect = jest
      .spyOn(MergeCandidateCollector.prototype, 'collect')
      .mockResolvedValue(candidateSet([]));
  });
  afterEach(() => jest.restoreAllMocks());

  describe('against a real migrated store', () => {
    let fixture: MemoryOwnershipFixture;
    let store: MemoryStore;

    beforeEach(async () => {
      fixture = await createMemoryOwnershipFixture({
        logger: makeLogger(),
        prefix: 'ptah-curator-bot-',
      });
      fixture.seedBot(FIXTURE_BOT_A);
      fixture.seedBot(FIXTURE_BOT_C, {
        kind: 'workspace',
        workspaceRoot: FIXTURE_ROOT_W1,
      });
      store = new MemoryStore(
        makeLogger(),
        fixture.connection,
        zeroEmbedder,
        vecOff as never,
        null,
        fixture.liveness,
      );
    });
    afterEach(() => fixture.close());

    const rowsBySubject = (
      subject: string,
    ): Array<{
      id: string;
      owner_bot_id: string | null;
      workspace_root: string | null;
    }> =>
      fixture.db
        .prepare(
          'SELECT id, owner_bot_id, workspace_root FROM memories WHERE subject = ? ORDER BY id',
        )
        .all(subject) as Array<{
        id: string;
        owner_bot_id: string | null;
        workspace_root: string | null;
      }>;
    const chunkCount = (id: string): number =>
      Number(
        (
          fixture.db
            .prepare(
              'SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?',
            )
            .get(id) as { n: number | bigint }
        ).n,
      );
    const memoryCount = (): number =>
      Number(
        (
          fixture.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as {
            n: number | bigint;
          }
        ).n,
      );

    it('inserts an owned row for a private bot pass and searches only its partition', async () => {
      const access = ownedAccess();
      const resolve = jest.fn().mockResolvedValue([draft]);

      const stats = await buildWith(store, llmResolving(resolve)).curate({
        sessionId: 's-owned',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: TRANSCRIPT,
        access,
      });

      expect(stats.created).toBe(1);
      expect(rowsBySubject('alpha')).toEqual([
        expect.objectContaining({
          owner_bot_id: FIXTURE_BOT_A,
          workspace_root: FIXTURE_ROOT_W1,
        }),
      ]);
      expect(collect).toHaveBeenCalledTimes(1);
      expect(collect.mock.calls[0][1]).toBe(FIXTURE_ROOT_W1);
      // The same admitted object, never rebuilt.
      expect(collect.mock.calls[0][3]).toBe(access);
    });

    it('takes the partition root when the pass names no root', async () => {
      const resolve = jest.fn().mockResolvedValue([draft]);

      await buildWith(store, llmResolving(resolve)).curate({
        sessionId: 's-no-root',
        transcript: TRANSCRIPT,
        access: ownedAccess(),
      });

      expect(rowsBySubject('alpha')).toEqual([
        expect.objectContaining({
          owner_bot_id: FIXTURE_BOT_A,
          workspace_root: FIXTURE_ROOT_W1,
        }),
      ]);
    });

    describe('attachment content (A6)', () => {
      const FILE_BODY = 'API_KEY=attached-file-secret';
      // What the transcript reader renders for a bot message that attached a
      // small file and an inline image: the factory's embedded `<file>` block is
      // a text block, the image block renders to nothing, and an image a tool
      // returned renders as `[image]`.
      const FILE_BLOCK = `<file path="/w/.env" size="${FILE_BODY.length}" embedded="true">\n${FILE_BODY}\n</file>`;
      const EARLIER = [
        'USER: What did we pick?',
        '',
        'ASSISTANT: [tool_use Screenshot] {}',
        '[tool_result] [image]',
        'The decision is alpha.',
      ].join('\n');
      const ATTACHED = [
        EARLIER,
        '',
        'USER: Look at these',
        FILE_BLOCK,
        '',
        'ASSISTANT: The file sets a key.',
      ].join('\n');
      // Cut at 16 KiB before any strip: no closing tag, and a heading inside
      // the file looked like a section to the strip's fallback.
      const CUT_TURN =
        `USER: big\n<file path="/w/big.md" size="30000" embedded="true">\n${'a'.repeat(500)}\n# Head\nHEADING-SECRET ${'b'.repeat(16_000)}`.slice(
          0,
          16 * 1024,
        );
      // An older producer wrote the raw byte count; one invalid byte became
      // U+FFFD, so that count lands exactly on an inner closing line.
      const LEGACY_TURN = `USER: legacy\n<file path="/w/l.bin" size="21" embedded="true">\n\uFFFD${'y'.repeat(20)}\n</file>\nLEGACY-SECRET\n</file>`;

      function extractedText(llm: ICuratorLLM): string {
        return (llm.extract as jest.Mock).mock.calls
          .map((call) => String(call[0]))
          .join('\n');
      }

      function expectNoFileContent(sent: string): void {
        for (const leak of [
          FILE_BODY,
          '/w/.env',
          '/w/big.md',
          '/w/l.bin',
          'HEADING-SECRET',
          '# Head',
          'LEGACY-SECRET',
          'yyyy',
          '<file path="',
          'base64',
        ]) {
          expect(sent).not.toContain(leak);
        }
      }

      it('a bot pass excludes the turn that holds a file and the turns after it', async () => {
        const llm = llmResolving(jest.fn().mockResolvedValue([draft]));

        const stats = await buildWith(store, llm).curate({
          sessionId: 's-attach',
          transcript: ATTACHED,
          access: ownedAccess(),
        });

        expect(stats.created).toBe(1);
        const sent = extractedText(llm);
        expectNoFileContent(sent);
        expect(sent).toContain('The decision is alpha.');
        expect(sent).not.toContain('Look at these');
        expect(sent).not.toContain('The file sets a key.');
        const stored = JSON.stringify(
          fixture.db.prepare('SELECT * FROM memory_chunks').all(),
        );
        expect(stored).not.toContain(FILE_BODY);
      });

      it.each([
        [
          'a path that holds a newline',
          ATTACHED.replace('/w/.env', '/w/a\nb.txt'),
        ],
        [
          'a block cut at 16 KiB with a heading inside',
          `${EARLIER}\n\n${CUT_TURN}`,
        ],
        [
          'a legacy block sized by raw bytes',
          `${EARLIER}\n\n${LEGACY_TURN}\n\nASSISTANT: later`,
        ],
      ])(
        'a bot pass curates nothing of a file with %s',
        async (_l, transcript) => {
          const llm = llmResolving(jest.fn().mockResolvedValue([draft]));

          await buildWith(store, llm).curate({
            sessionId: 's-attach-variant',
            transcript,
            access: ownedAccess(),
          });

          const sent = extractedText(llm);
          expectNoFileContent(sent);
          expect(sent).not.toContain('b.txt');
          expect(sent).toContain('The decision is alpha.');
        },
      );

      it('a bot pass whose only turn holds a file runs without extraction', async () => {
        const llm = llmResolving(jest.fn().mockResolvedValue([draft]));

        const stats = await buildWith(store, llm).curate({
          sessionId: 's-attach-only',
          transcript: `USER: Look at these\n${FILE_BLOCK}\n\nASSISTANT: ok`,
          access: ownedAccess(),
        });

        expect(llm.extract).not.toHaveBeenCalled();
        expect(stats).toMatchObject({ outcome: 'ran', created: 0 });
      });

      it.each([
        ['a current block', ATTACHED, `USER: Look at these\n${FILE_BLOCK}`],
        ['a legacy block', `${EARLIER}\n\n${LEGACY_TURN}`, LEGACY_TURN],
      ])(
        'an ordinary pass curates a transcript with %s unchanged',
        async (_l, transcript, turn) => {
          const llm = llmResolving(jest.fn().mockResolvedValue([draft]));

          await buildWith(store, llm).curate({
            sessionId: 's-attach-ordinary',
            workspaceRoot: FIXTURE_ROOT_W1,
            transcript,
          });

          expect(llm.extract).toHaveBeenCalledTimes(1);
          // The embedded block reaches extraction verbatim, as before A6.
          expect(extractedText(llm)).toContain(turn);
          expect(extractedText(llm)).not.toContain('[attached file]');
        },
      );
    });

    it('merges into its own row and never appends to an unowned row of the same subject', async () => {
      const owned = fixture.seedMemory({
        id: 'owned-alpha',
        ownerBotId: FIXTURE_BOT_A,
        workspaceRoot: FIXTURE_ROOT_W1,
        subject: 'alpha',
      });
      fixture.seedChunk({ id: 'c-owned', memoryId: owned, text: 'alpha' });
      const unowned = fixture.seedMemory({
        id: 'unowned-alpha',
        workspaceRoot: FIXTURE_ROOT_W1,
        subject: 'alpha',
      });
      fixture.seedChunk({ id: 'c-unowned', memoryId: unowned, text: 'alpha' });
      // Both forced into the candidate list, so only the store's partition
      // check can refuse the unowned one.
      collect.mockResolvedValue(
        candidateSet([
          { id: owned, subject: 'alpha' },
          { id: unowned, subject: 'alpha' },
        ]),
      );
      const logger = makeLogger();
      const resolve = jest.fn().mockResolvedValue([
        { ...draft, mergeTargetId: owned },
        { ...draft, content: 'second', mergeTargetId: unowned },
      ]);

      const stats = await buildWith(
        store,
        llmResolving(resolve),
        logger,
      ).curate({
        sessionId: 's-merge',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: TRANSCRIPT,
        access: ownedAccess(),
      });

      expect(stats.merged).toBe(1);
      expect(stats.created).toBe(1);
      expect(chunkCount(owned)).toBe(2);
      expect(chunkCount(unowned)).toBe(1);
      const reasons = (logger.info as jest.Mock).mock.calls
        .filter((c) => String(c[0]).includes('merge target refused'))
        .map((c) => (c[1] as { reason: string }).reason);
      expect(reasons).toEqual(['ineligible']);
    });

    it('writes an unowned row for a workspace-memory bot', async () => {
      const access = createAdmittedBotAccess({
        principalBotId: FIXTURE_BOT_C,
        partition: { kind: 'workspace', root: FIXTURE_ROOT_W1 },
        runRoot: FIXTURE_ROOT_W1,
      });
      const resolve = jest.fn().mockResolvedValue([draft]);

      const stats = await buildWith(store, llmResolving(resolve)).curate({
        sessionId: 's-workspace',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: TRANSCRIPT,
        access,
      });

      expect(stats.created).toBe(1);
      expect(rowsBySubject('alpha')).toEqual([
        expect.objectContaining({
          owner_bot_id: null,
          workspace_root: FIXTURE_ROOT_W1,
        }),
      ]);
    });

    it('rejects with OWNER_NOT_LIVE when the owner is deleted mid-pass, writing nothing', async () => {
      const before = memoryCount();
      const resolve = jest.fn(async () => {
        fixture.tombstoneOnSecondConnection(FIXTURE_BOT_A, 'keep');
        return [draft];
      });

      const code = await ownershipCode(
        buildWith(store, llmResolving(resolve)).curate({
          sessionId: 's-tombstone',
          workspaceRoot: FIXTURE_ROOT_W1,
          transcript: TRANSCRIPT,
          access: ownedAccess(),
        }),
      );

      expect(code).toBe('OWNER_NOT_LIVE');
      expect(memoryCount()).toBe(before);
    });
  });

  describe('entry checks', () => {
    function inertLlm(): ICuratorLLM {
      return {
        extract: jest.fn(),
        resolve: jest.fn(),
      } as unknown as ICuratorLLM;
    }

    it('refuses a root other than the partition root before any provider call', async () => {
      const llm = inertLlm();
      const code = await ownershipCode(
        buildService({ llm }).curate({
          sessionId: 's-root',
          workspaceRoot: FIXTURE_ROOT_W2,
          transcript: TRANSCRIPT,
          access: ownedAccess(),
        }),
      );

      expect(code).toBe('ROOT_RULE_VIOLATION');
      expect(llm.extract).not.toHaveBeenCalled();
    });

    it('refuses an access object that was never admitted', async () => {
      const llm = inertLlm();
      const forged = {
        principalBotId: FIXTURE_BOT_A,
        partition: {
          kind: 'owned',
          ownerBotId: FIXTURE_BOT_A,
          root: FIXTURE_ROOT_W1,
        },
        runRoot: FIXTURE_ROOT_W1,
      } as AdmittedBotAccess;

      const code = await ownershipCode(
        buildService({ llm }).curate({
          sessionId: 's-forged',
          workspaceRoot: FIXTURE_ROOT_W1,
          transcript: TRANSCRIPT,
          access: forged,
        }),
      );

      expect(code).toBe('OWNER_CONTEXT_MISSING');
      expect(llm.extract).not.toHaveBeenCalled();
    });
  });

  describe('the ordinary path and coalescing', () => {
    function mockStore(): {
      store: MemoryStore;
      getMergeTarget: jest.Mock;
      appendChunks: jest.Mock;
      insertMemoryWithChunks: jest.Mock;
    } {
      const getMergeTarget = jest.fn((id: string) => id);
      const appendChunks = jest.fn().mockResolvedValue('appended');
      const insertMemoryWithChunks = jest.fn().mockResolvedValue(undefined);
      return {
        store: {
          getMergeTarget,
          appendChunks,
          insertMemoryWithChunks,
        } as unknown as MemoryStore,
        getMergeTarget,
        appendChunks,
        insertMemoryWithChunks,
      };
    }

    it('keeps every ordinary store and collector call at its previous arity', async () => {
      const mocks = mockStore();
      collect.mockResolvedValue(
        candidateSet([{ id: 'm-1', subject: 'alpha' }]),
      );
      const resolve = jest
        .fn()
        .mockResolvedValue([{ ...draft, mergeTargetId: 'm-1' }, draft]);

      const stats = await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
      });

      expect(stats.merged).toBe(1);
      expect(stats.created).toBe(1);
      expect(collect.mock.calls[0]).toHaveLength(3);
      expect(mocks.getMergeTarget.mock.calls[0]).toHaveLength(2);
      expect(mocks.appendChunks.mock.calls[0]).toHaveLength(3);
      // The session id lets the store refuse a session that is a bot's.
      expect(mocks.appendChunks.mock.calls[0][2]).toEqual({
        workspaceRoot: '/ws',
        sessionId: 's-ordinary',
      });
      expect(mocks.insertMemoryWithChunks.mock.calls[0]).toHaveLength(2);
    });

    it("forwards the caller's sourceMessageIds to every inserted memory (TASK_2026_2561, finding A)", async () => {
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      const resolve = jest.fn().mockResolvedValue([draft]);

      await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
        sourceMessageIds: ['1', '2'],
      });

      expect(mocks.insertMemoryWithChunks.mock.calls[0][0]).toMatchObject({
        sourceMessageIds: ['1', '2'],
      });
    });

    it('redacts a credential and masks the home directory before inserting (TASK_2026_2561, finding D)', async () => {
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      const home = os.homedir();
      const resolve = jest.fn().mockResolvedValue([
        {
          ...draft,
          content: `token=sk-abcdefghijklmnopqrstuvwx lives under ${home}/.config/Ptah/secrets.json`,
        },
      ]);

      await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
      });

      const inserted = mocks.insertMemoryWithChunks.mock.calls[0][0] as {
        content: string;
      };
      expect(inserted.content).not.toContain(home);
      expect(inserted.content).toContain('~/.config/Ptah/secrets.json');
      expect(inserted.content).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/);
    });

    it('drops a files entry outside the workspace root and relativizes one inside it (TASK_2026_2561, finding D)', async () => {
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      const home = os.homedir();
      const resolve = jest.fn().mockResolvedValue([
        {
          ...draft,
          files: [`${home}/.ssh/id_rsa`, '/ws/src/app.ts', 'src/relative.ts'],
        },
      ]);

      await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
      });

      const inserted = mocks.insertMemoryWithChunks.mock.calls[0][0] as {
        files: readonly string[];
      };
      expect(inserted.files).toEqual(['src/app.ts', 'src/relative.ts']);
    });

    it('redacts a credential and masks the home directory in request/investigated/learned/completed/nextSteps too (TASK_2026_2561 review)', async () => {
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      const home = os.homedir();
      const resolve = jest.fn().mockResolvedValue([
        {
          ...draft,
          request: `check ${home}/.config/Ptah/secrets.json`,
          investigated: `grepped for token=sk-abcdefghijklmnopqrstuvwx`,
          learned: `the key lives at ${home}/.ssh/id_rsa`,
          completed: `rotated token=sk-abcdefghijklmnopqrstuvwx`,
          nextSteps: `remove ${home}/.ssh/id_rsa from history`,
        },
      ]);

      await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
      });

      const inserted = mocks.insertMemoryWithChunks.mock.calls[0][0] as {
        request: string;
        investigated: string;
        learned: string;
        completed: string;
        nextSteps: string;
      };
      for (const field of [
        inserted.request,
        inserted.investigated,
        inserted.learned,
        inserted.completed,
        inserted.nextSteps,
      ]) {
        expect(field).not.toContain(home);
        expect(field).not.toMatch(/sk-[A-Za-z0-9_-]{16,}/);
      }
      expect(inserted.request).toContain('~/.config/Ptah/secrets.json');
      expect(inserted.learned).toContain('~/.ssh/id_rsa');
    });

    it('passes the partition and the access as the trailing store arguments on a bot pass', async () => {
      const mocks = mockStore();
      const access = ownedAccess();
      collect.mockResolvedValue(
        candidateSet([{ id: 'm-1', subject: 'alpha' }]),
      );
      const resolve = jest
        .fn()
        .mockResolvedValue([{ ...draft, mergeTargetId: 'm-1' }, draft]);

      await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-bot',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: TRANSCRIPT,
        access,
      });

      expect(mocks.getMergeTarget.mock.calls[0][2]).toBe(access.partition);
      expect(mocks.appendChunks.mock.calls[0][3]).toBe(access);
      expect(mocks.insertMemoryWithChunks.mock.calls[0][2]).toBe(access);
    });

    it('keeps an already-written ordinary draft when a later draft in the same pass is refused, instead of discarding the whole pass (TASK_2026_2561 review, duplicate-memory finding)', async () => {
      // An ordinary write's only MemoryOwnershipError is OWNER_CONTEXT_MISSING
      // (unexpected bot provenance) — not a liveness problem the way a bot
      // write's refusal is. Re-throwing it here, as a bot refusal does,
      // propagated out of `curate()` and made the WHOLE pass a deferral:
      // the caller (`runCuratePass`) then kept every drained row, including
      // the one the already-committed draft 1 came from, for a retry. Under
      // the backlog-recovery age limit that retry can repeat for up to 7
      // days, re-extracting and re-inserting the SAME draft 1 on every
      // attempt — a duplicate-memory bug, not merely a lost-draft cost.
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      mocks.insertMemoryWithChunks
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(
          new MemoryOwnershipError(
            'OWNER_CONTEXT_MISSING',
            'session gained bot provenance mid-pass',
          ),
        );
      const resolve = jest.fn().mockResolvedValue([
        { ...draft, subject: 'draft-1' },
        { ...draft, subject: 'draft-2' },
      ]);

      const stats = await buildWith(mocks.store, llmResolving(resolve)).curate({
        sessionId: 's-ordinary',
        workspaceRoot: '/ws',
        transcript: TRANSCRIPT,
      });

      // The pass completes and reports what happened; it does not reject.
      expect(stats).toEqual(
        expect.objectContaining({ outcome: 'ran', created: 1, skipped: 1 }),
      );
      expect(mocks.insertMemoryWithChunks).toHaveBeenCalledTimes(2);
      expect(
        (mocks.insertMemoryWithChunks.mock.calls[0][0] as { subject: string })
          .subject,
      ).toBe('draft-1');
    });

    it('still rejects the ownership refusal when it fires on the first draft, with nothing committed to protect (CodeRabbit review)', async () => {
      // The opposite case from the test above: here NOTHING has committed
      // yet when the refusal fires, so there is no already-written draft to
      // protect by swallowing it. Swallowing it anyway would still report
      // `outcome: 'ran'` with every draft skipped and zero created — the
      // caller would then mark the whole drained batch processed although
      // nothing was ever written.
      const mocks = mockStore();
      collect.mockResolvedValue(candidateSet([]));
      mocks.insertMemoryWithChunks.mockRejectedValue(
        new MemoryOwnershipError(
          'OWNER_CONTEXT_MISSING',
          'session gained bot provenance mid-pass',
        ),
      );
      const resolve = jest.fn().mockResolvedValue([
        { ...draft, subject: 'draft-1' },
        { ...draft, subject: 'draft-2' },
      ]);

      const code = await ownershipCode(
        buildWith(mocks.store, llmResolving(resolve)).curate({
          sessionId: 's-ordinary-none-committed',
          workspaceRoot: '/ws',
          transcript: TRANSCRIPT,
        }),
      );

      expect(code).toBe('OWNER_CONTEXT_MISSING');
      // The throw stops the loop immediately: draft 2 is never attempted.
      expect(mocks.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
    });

    it('does not coalesce a bot pass with an ordinary pass of the same session', async () => {
      const transcripts: string[] = [];
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const llm = {
        extract: jest.fn(async (transcript: string) => {
          transcripts.push(transcript);
          await gate;
          return { status: 'extracted', drafts: [] };
        }),
        resolve: jest.fn(async () => []),
      } as unknown as ICuratorLLM;
      const svc = buildService({ llm });

      const ordinary = svc.curate({
        sessionId: 's-shared',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: 'ordinary transcript',
      });
      const bot = svc.curate({
        sessionId: 's-shared',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: 'bot transcript',
        access: ownedAccess(),
      });
      const botAgain = svc.curate({
        sessionId: 's-shared',
        workspaceRoot: FIXTURE_ROOT_W1,
        transcript: 'bot transcript again',
        access: ownedAccess(),
      });

      release();
      await Promise.all([ordinary, bot, botAgain]);
      // The second bot call joins the first bot pass (same partition and
      // principal); the ordinary pass stays separate.
      expect(transcripts).toEqual(['ordinary transcript', 'bot transcript']);
    });
  });
});

describe('MemoryCuratorService — PreCompact capture owner (bots phase 2a, B5c)', () => {
  type PreCompactData = Parameters<
    Parameters<ICompactionCallbackRegistry['register']>[0]
  >[0];

  const TRANSCRIPT = '{"type":"user","content":"remember the alpha decision"}';
  const RAN = {
    outcome: 'ran',
    extracted: 0,
    merged: 0,
    created: 0,
    skipped: 0,
  };

  function botAccess(): AdmittedBotAccess {
    return createAdmittedBotAccess({
      principalBotId: FIXTURE_BOT_A,
      partition: {
        kind: 'owned',
        ownerBotId: FIXTURE_BOT_A,
        root: FIXTURE_ROOT_W1,
      },
      runRoot: FIXTURE_ROOT_W1,
    });
  }

  function harness(
    resolveForSession: jest.Mock | null,
    transcript = TRANSCRIPT,
    llm: Partial<ICuratorLLM> = {},
  ) {
    let handler: ((data: PreCompactData) => void) | null = null;
    const registry = {
      register: jest.fn((cb: (data: PreCompactData) => void) => {
        handler = cb;
        return () => undefined;
      }),
    } as unknown as ICompactionCallbackRegistry;
    const read = jest.fn().mockResolvedValue(transcript);
    const logger = makeLogger();
    const svc = new MemoryCuratorService(
      logger,
      registry,
      {} as unknown as MemoryStore,
      { read } as unknown as ITranscriptReader,
      llm as ICuratorLLM,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      resolveForSession === null ? undefined : { resolveForSession },
    );
    const curate = jest.spyOn(svc, 'curate').mockResolvedValue(RAN as never);
    svc.start();
    const fire = async (cwd = FIXTURE_ROOT_W1): Promise<void> => {
      if (!handler) throw new Error('curator did not subscribe');
      handler({
        sessionId: 's-bot',
        trigger: 'auto',
        timestamp: Date.now(),
        preTokens: 150_000,
        cwd,
      });
      await svc.drain();
    };
    return { svc, fire, read, curate, logger };
  }

  it('without a resolver curates as an ordinary session, unchanged', async () => {
    const h = harness(null);
    await h.fire();
    expect(h.curate).toHaveBeenCalledWith({
      sessionId: 's-bot',
      workspaceRoot: FIXTURE_ROOT_W1,
      transcript: TRANSCRIPT,
      captureOwnerHolds: expect.any(Function),
      maxWindows: undefined,
    });
  });

  it('a `none` resolution curates as an ordinary session, unchanged', async () => {
    const resolve = jest.fn(() => ({ kind: 'none' }));
    const h = harness(resolve);
    await h.fire();
    expect(resolve).toHaveBeenCalledWith('s-bot', FIXTURE_ROOT_W1);
    const input = h.curate.mock.calls[0][0];
    expect(input.workspaceRoot).toBe(FIXTURE_ROOT_W1);
    expect(input).not.toHaveProperty('access');
  });

  it('a bot resolution passes the resolver’s own access object and names no root', async () => {
    const access = botAccess();
    const h = harness(jest.fn(() => ({ kind: 'bot', access })));
    await h.fire();
    const input = h.curate.mock.calls[0][0];
    expect(input.access).toBe(access);
    expect(input).not.toHaveProperty('workspaceRoot');
    expect(input.transcript).toBe(TRANSCRIPT);
  });

  it('a bot session with an empty transcript is deferred with no placeholder pass', async () => {
    const access = botAccess();
    const h = harness(
      jest.fn(() => ({ kind: 'bot', access })),
      '',
    );
    await h.fire();
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.curate).not.toHaveBeenCalled();
  });

  it('a bot session with a whitespace-only transcript is deferred, with no watermark', async () => {
    const access = botAccess();
    const h = harness(
      jest.fn(() => ({ kind: 'bot', access })),
      '  \n\t ',
    );
    await h.fire();
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.curate).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[memory-curator] bot PreCompact transcript unavailable; capture deferred',
      expect.objectContaining({ sessionId: 's-bot' }),
    );
    // Released, not stamped: an immediate second PreCompact curates.
    h.read.mockResolvedValue(TRANSCRIPT);
    await h.fire();
    expect(h.curate).toHaveBeenCalledTimes(1);
    expect(h.curate.mock.calls[0][0].access).toBe(access);
  });

  it('a bot session with no cwd is deferred with no read and no placeholder pass', async () => {
    const access = botAccess();
    const resolve = jest.fn(() => ({ kind: 'bot', access }));
    const h = harness(resolve);
    await h.fire('');
    expect(resolve).toHaveBeenCalledWith('s-bot', null);
    expect(h.read).not.toHaveBeenCalled();
    expect(h.curate).not.toHaveBeenCalled();
  });

  it('a refusal reads nothing, curates nothing and stamps no watermark', async () => {
    const resolve = jest.fn(() => {
      throw new MemoryOwnershipError('OWNER_NOT_LIVE', 'bot ended');
    });
    const h = harness(resolve);
    await h.fire();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.curate).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[memory-curator] capture deferred; session owner refused',
      expect.objectContaining({ source: 'precompact', code: 'OWNER_NOT_LIVE' }),
    );
    // No watermark: an immediate second PreCompact is not coalesced away.
    resolve.mockImplementation(() => ({ kind: 'none' }) as never);
    await h.fire();
    expect(h.curate).toHaveBeenCalledTimes(1);
  });

  describe('the pending re-key hold', () => {
    const ORDINARY_INPUT = {
      sessionId: 's-bot',
      workspaceRoot: FIXTURE_ROOT_W1,
      transcript: TRANSCRIPT,
      captureOwnerHolds: expect.any(Function),
      maxWindows: undefined,
    };

    it('a held session is deferred before the owner lookup and the read, with no watermark', async () => {
      const resolve = jest.fn(() => ({ kind: 'none' }));
      const h = harness(resolve);
      let held = true;
      const check = jest.fn(() => held);
      h.svc.setCaptureHoldCheck(check);
      await h.fire();
      expect(check).toHaveBeenCalledWith('s-bot');
      expect(resolve).not.toHaveBeenCalled();
      expect(h.read).not.toHaveBeenCalled();
      expect(h.curate).not.toHaveBeenCalled();
      // Stalled, not stamped: once the hold lifts an immediate PreCompact runs.
      held = false;
      await h.fire();
      expect(h.curate).toHaveBeenCalledWith(ORDINARY_INPUT);
    });

    it('a hold installed during the read defers the pass, with no watermark', async () => {
      const h = harness(jest.fn(() => ({ kind: 'none' })));
      let held = false;
      h.svc.setCaptureHoldCheck(() => held);
      h.read.mockImplementationOnce(async () => {
        held = true;
        return TRANSCRIPT;
      });
      await h.fire();
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(h.curate).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] PreCompact capture deferred; session held or owner changed during the read',
        { sessionId: 's-bot' },
      );
      held = false;
      await h.fire();
      expect(h.curate).toHaveBeenCalledTimes(1);
    });

    it('an owner that becomes a bot during the read defers the pass', async () => {
      const access = botAccess();
      const resolve = jest.fn((): unknown => ({ kind: 'none' }));
      const h = harness(resolve);
      h.svc.setCaptureHoldCheck(() => false);
      h.read.mockImplementationOnce(async () => {
        resolve.mockImplementation(() => ({ kind: 'bot', access }));
        return TRANSCRIPT;
      });
      await h.fire();
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(h.curate).not.toHaveBeenCalled();
      // The next PreCompact resolves the bot up front and curates in its partition.
      await h.fire();
      expect(h.curate.mock.calls[0][0].access).toBe(access);
    });

    it('a bot owner whose partition changes during the read defers the pass', async () => {
      const first = botAccess();
      const moved = createAdmittedBotAccess({
        principalBotId: FIXTURE_BOT_A,
        partition: { kind: 'workspace', root: FIXTURE_ROOT_W1 },
        runRoot: FIXTURE_ROOT_W1,
      });
      const resolve = jest.fn(() => ({ kind: 'bot', access: first }));
      const h = harness(resolve);
      h.read.mockImplementationOnce(async () => {
        resolve.mockImplementation(() => ({ kind: 'bot', access: moved }));
        return TRANSCRIPT;
      });
      await h.fire();
      expect(h.curate).not.toHaveBeenCalled();
    });

    it('a registered check that holds nothing leaves the pass unchanged', async () => {
      const h = harness(jest.fn(() => ({ kind: 'none' })));
      const check = jest.fn(() => false);
      h.svc.setCaptureHoldCheck(check);
      await h.fire();
      expect(check).toHaveBeenCalledTimes(2);
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(h.curate).toHaveBeenCalledWith(ORDINARY_INPUT);
    });

    it('with no check registered a bot pass is unchanged', async () => {
      const access = botAccess();
      const h = harness(jest.fn(() => ({ kind: 'bot', access })));
      await h.fire();
      expect(h.read).toHaveBeenCalledTimes(1);
      expect(h.curate.mock.calls[0][0].access).toBe(access);
    });

    /**
     * Runs the first PreCompact pass through the real `curate`, applying
     * `change` while the pass waits for the governor and the queue.
     */
    async function fireWithChangeWhileQueued(
      h: ReturnType<typeof harness>,
      change: () => void,
    ): Promise<unknown> {
      let stats: unknown;
      h.curate.mockImplementationOnce(async (input) => {
        change();
        h.curate.mockRestore();
        stats = await h.svc.curate(input);
        return stats as never;
      });
      await h.fire();
      return stats;
    }

    it('a hold that commits while the pass is queued defers it before extraction, with no watermark', async () => {
      const extract = jest.fn();
      const h = harness(
        jest.fn(() => ({ kind: 'none' })),
        TRANSCRIPT,
        {
          extract,
          resolve: jest.fn(),
        },
      );
      let held = false;
      h.svc.setCaptureHoldCheck(() => held);
      const stats = await fireWithChangeWhileQueued(h, () => {
        held = true;
      });
      expect(stats).toEqual(expect.objectContaining({ outcome: 'stalled' }));
      expect(extract).not.toHaveBeenCalled();
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[memory-curator] curation pass deferred; session held or owner changed while queued',
        { sessionId: 's-bot' },
      );
      // Released, not stamped: once the hold lifts an immediate PreCompact runs.
      held = false;
      const again = jest.spyOn(h.svc, 'curate').mockResolvedValue(RAN as never);
      await h.fire();
      expect(again).toHaveBeenCalledTimes(1);
    });

    it('an owner that becomes a bot while the pass is queued defers it before extraction', async () => {
      const extract = jest.fn();
      const access = botAccess();
      const resolve = jest.fn((): unknown => ({ kind: 'none' }));
      const h = harness(resolve, TRANSCRIPT, { extract, resolve: jest.fn() });
      const stats = await fireWithChangeWhileQueued(h, () => {
        resolve.mockImplementation(() => ({ kind: 'bot', access }));
      });
      expect(stats).toEqual(expect.objectContaining({ outcome: 'stalled' }));
      expect(extract).not.toHaveBeenCalled();
    });

    it('an unchanged owner keeps the queued pass eligible', async () => {
      const h = harness(jest.fn(() => ({ kind: 'none' })));
      h.svc.setCaptureHoldCheck(() => false);
      await h.fire();
      const input = h.curate.mock.calls[0][0];
      expect(input.captureOwnerHolds?.()).toBe(true);
    });
  });

  it('an ownership refusal raised mid-pass is a deferral, not a curator error', async () => {
    const access = botAccess();
    const h = harness(jest.fn(() => ({ kind: 'bot', access })));
    h.curate.mockRejectedValue(
      new MemoryOwnershipError('OWNER_NOT_LIVE', 'bot ended mid-pass'),
    );
    await h.fire();
    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.svc.recentEvents().some((e) => e.kind === 'error')).toBe(false);
  });

  describe('compaction summaries', () => {
    const SUMMARY_TRANSCRIPT =
      'USER: This session is being continued. SUMMARY-QUOTE alpha\n\nUSER: after';
    const PLAIN_TRANSCRIPT = 'USER: after';

    /** A reader that drops the summary only when the caller asks for it. */
    function honorSummaryOption(read: jest.Mock): void {
      read.mockImplementation(
        async (
          _sessionId: string,
          _root: string,
          options?: TranscriptReadOptions,
        ) =>
          options?.excludeCompactSummaries === true
            ? PLAIN_TRANSCRIPT
            : SUMMARY_TRANSCRIPT,
      );
    }

    it('a bot PreCompact pass reads without compaction summaries', async () => {
      const access = botAccess();
      const h = harness(jest.fn(() => ({ kind: 'bot', access })));
      honorSummaryOption(h.read);
      await h.fire();
      expect(h.read).toHaveBeenCalledWith('s-bot', FIXTURE_ROOT_W1, {
        excludeCompactSummaries: true,
      });
      const input = h.curate.mock.calls[0][0];
      expect(input.access).toBe(access);
      expect(input.transcript).toBe(PLAIN_TRANSCRIPT);
    });

    it.each([
      ['without a resolver', null],
      ['with a `none` resolution', jest.fn(() => ({ kind: 'none' }))],
    ])(
      'an ordinary PreCompact pass %s reads as before and keeps the summary',
      async (_l, resolve) => {
        const h = harness(resolve);
        honorSummaryOption(h.read);
        await h.fire();
        expect(h.read.mock.calls[0]).toEqual(['s-bot', FIXTURE_ROOT_W1]);
        expect(h.curate.mock.calls[0][0].transcript).toBe(SUMMARY_TRANSCRIPT);
      },
    );
  });
});

/**
 * TASK_2026_2584 — the curator queue hands its one slot out by class and in
 * slices. These specs drive the service with a scripted model: a window is
 * "held" until the test releases it, so a pass can be caught running.
 */
describe('MemoryCuratorService — queue scheduling (TASK_2026_2584)', () => {
  interface Defer {
    readonly promise: Promise<void>;
    readonly resolve: () => void;
  }

  function defer(): Defer {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  const tick = (): Promise<void> =>
    new Promise((resolve) => setImmediate(resolve));

  /** The marker letter a test put in front of its transcript. */
  function markerOf(text: string): string {
    return /([A-Z]) USER/.exec(text)?.[1] ?? '?';
  }

  function scheduling(opts: { logger?: Logger } = {}) {
    const extractCalls: { marker: string; lane: boolean | undefined }[] = [];
    const resolveCalls: { marker: string; lane: boolean | undefined }[] = [];
    // Events of both kinds in the order they happened.
    const order: string[] = [];
    const holds = new Map<string, Promise<void>>();
    const windowNumber = new Map<string, number>();
    const hooks: { onWindow?: (marker: string, n: number) => void } = {};
    const logger = opts.logger ?? makeLogger();
    const llm = {
      extract: jest.fn(
        async (
          text: string,
          _signal: unknown,
          options?: CuratorCallOptions,
        ) => {
          const marker = markerOf(text);
          const n = (windowNumber.get(marker) ?? 0) + 1;
          windowNumber.set(marker, n);
          extractCalls.push({ marker, lane: options?.userInitiated });
          order.push(`extract:${marker}`);
          hooks.onWindow?.(marker, n);
          await holds.get(`${marker}${n}`);
          return {
            status: 'extracted',
            drafts: [
              {
                kind: 'fact',
                subject: marker,
                content: `${marker}-${n}`,
                salienceHint: 0.5,
              },
            ],
          };
        },
      ),
      resolve: jest.fn(
        async (
          drafts: readonly ExtractedMemoryDraft[],
          _related: unknown,
          _signal: unknown,
          options?: CuratorCallOptions,
        ) => {
          const marker = drafts[0]?.subject ?? '?';
          resolveCalls.push({ marker, lane: options?.userInitiated });
          order.push(`resolve:${marker}`);
          return drafts.map((d) => ({ ...d, mergeTargetId: null }));
        },
      ),
    } as unknown as ICuratorLLM;
    const store = {
      list: jest.fn(() => ({ memories: [], total: 0 })),
      findMergeCandidates: jest.fn(() => []),
      insertMemoryWithChunks: jest.fn().mockResolvedValue(undefined),
      appendChunks: jest.fn().mockResolvedValue(undefined),
      getById: jest.fn(),
    } as unknown as MemoryStore;
    const svc = new MemoryCuratorService(
      logger,
      {
        register: jest.fn(() => () => undefined),
      } as unknown as ICompactionCallbackRegistry,
      store,
      { read: jest.fn().mockResolvedValue('') } as unknown as ITranscriptReader,
      llm,
    );
    const hold = (marker: string, n: number): Defer => {
      const d = defer();
      holds.set(`${marker}${n}`, d.promise);
      return d;
    };
    return {
      svc,
      logger,
      store,
      llm,
      extractCalls,
      resolveCalls,
      order,
      hold,
      hooks,
    };
  }

  const infoLines = (logger: Logger, message: string) =>
    (logger.info as jest.Mock).mock.calls.filter((call) => call[0] === message);

  it('promotes a queued pass when a user call joins it, ahead of a waiting background pass', async () => {
    const h = scheduling();
    const gate = h.hold('A', 1);
    const a = h.svc.curate({ sessionId: 'run-a', transcript: 'A USER: one' });
    await tick();
    const b = h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: two' });
    const c = h.svc.curate({ sessionId: 'run-c', transcript: 'C USER: three' });
    const joined = h.svc.curate({
      sessionId: 'run-c',
      transcript: 'C USER: three',
      userInitiated: true,
    });

    gate.resolve();
    const results = await Promise.all([a, b, c, joined]);

    expect(h.extractCalls.map((call) => call.marker)).toEqual(['A', 'C', 'B']);
    // The promoted pass runs on the user lane; the others do not.
    expect(h.extractCalls.map((call) => call.lane)).toEqual([
      undefined,
      true,
      undefined,
    ]);
    expect(results.every((stats) => stats.outcome === 'ran')).toBe(true);
  });

  it('gives the next window and the resolve call of a running pass the user lane after a join', async () => {
    const h = scheduling();
    const gate = h.hold('A', 1);
    const pass = h.svc.curate({
      sessionId: 'run-a',
      transcript: multiWindowTranscript('A'),
    });
    await tick();
    const joined = h.svc.curate({
      sessionId: 'run-a',
      transcript: multiWindowTranscript('A'),
      userInitiated: true,
    });

    gate.resolve();
    await Promise.all([pass, joined]);

    // The window already dispatched keeps the lane it started on.
    expect(h.extractCalls[0].lane).toBeUndefined();
    expect(h.extractCalls.length).toBeGreaterThan(1);
    expect(h.extractCalls.slice(1).every((call) => call.lane === true)).toBe(
      true,
    );
    expect(h.resolveCalls).toEqual([{ marker: 'A', lane: true }]);
  });

  it('settles waiting passes as host-shutdown on stop() and works again afterwards', async () => {
    const h = scheduling();
    h.svc.start();
    const gate = h.hold('A', 1);
    const a = h.svc.curate({
      sessionId: 'run-a',
      transcript: multiWindowTranscript('A'),
    });
    await tick();
    const b = h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: two' });
    const c = h.svc.curate({ sessionId: 'run-c', transcript: 'C USER: three' });

    h.svc.stop();
    const [bStats, cStats] = await Promise.all([b, c]);
    expect(bStats).toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(cStats).toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });

    // The running pass stops at its next window with its input untouched.
    gate.resolve();
    await expect(a).resolves.toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(h.extractCalls.map((call) => call.marker)).toEqual(['A']);
    expect(h.llm.resolve).not.toHaveBeenCalled();
    expect(h.store.insertMemoryWithChunks).not.toHaveBeenCalled();
    const dropped = infoLines(
      h.logger,
      '[memory-curator] curator pass left the queue unrun',
    ).map((call) => call[1].cause);
    expect(dropped).toEqual(['closed', 'closed', 'closed']);

    // Memory is switched on again: the queue still accepts passes.
    h.svc.start();
    await expect(
      h.svc.curate({ sessionId: 'run-d', transcript: 'D USER: later' }),
    ).resolves.toMatchObject({ outcome: 'ran', extracted: 1 });
    expect(h.store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
  });

  describe('a long pass with a second pass waiting', () => {
    beforeEach(() => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    it('yields the slot after its slice and makes the same calls as a pass that never yielded', async () => {
      // Reference: the same long pass alone.
      const alone = scheduling();
      alone.hooks.onWindow = () => jest.advanceTimersByTime(40_000);
      const reference = await alone.svc.curate({
        sessionId: 'run-a',
        transcript: multiWindowTranscript('A'),
      });
      const windowCount = alone.extractCalls.length;
      expect(windowCount).toBeGreaterThanOrEqual(3);
      expect(alone.resolveCalls).toHaveLength(1);

      const h = scheduling();
      // Each window "takes" 40 s on the fake clock; the slice is 60 s.
      h.hooks.onWindow = (marker) => {
        if (marker === 'A') jest.advanceTimersByTime(40_000);
      };
      const gate = h.hold('A', 1);
      const long = h.svc.curate({
        sessionId: 'run-a',
        transcript: multiWindowTranscript('A'),
      });
      await tick();
      const short = h.svc.curate({
        sessionId: 'run-b',
        transcript: 'B USER: short',
      });
      gate.resolve();
      const [longStats, shortStats] = await Promise.all([long, short]);

      // Two windows spend the slice; the short pass takes the slot before the
      // third window, finishes, and the long pass resumes where it was.
      expect(h.order.slice(0, 4)).toEqual([
        'extract:A',
        'extract:A',
        'extract:B',
        'resolve:B',
      ]);
      expect(h.order.indexOf('resolve:B')).toBeLessThan(
        h.order.indexOf('resolve:A'),
      );
      expect(shortStats.outcome).toBe('ran');
      expect(longStats.outcome).toBe('ran');
      // No window runs twice, none is lost, one resolve call.
      expect(h.extractCalls.filter((c) => c.marker === 'A')).toHaveLength(
        windowCount,
      );
      expect(h.resolveCalls.filter((c) => c.marker === 'A')).toHaveLength(1);
      expect(longStats.extracted).toBe(reference.extracted);
      expect(longStats.extracted).toBe(windowCount);
      const finished = infoLines(
        h.logger,
        '[memory-curator] curator pass finished',
      ).map((call) => call[1]);
      expect(
        finished.find((meta) => meta.windows === windowCount),
      ).toMatchObject({ slices: 2 });
    });

    it('ends a pass as stalled, writing nothing, when its capture owner changed while it waited outside the slot', async () => {
      const h = scheduling();
      let ownerHolds = true;
      h.hooks.onWindow = (marker) => {
        if (marker !== 'A') return;
        jest.advanceTimersByTime(70_000);
        ownerHolds = false;
      };
      const gate = h.hold('A', 1);
      const long = h.svc.curate({
        sessionId: 'run-a',
        transcript: multiWindowTranscript('A'),
        captureOwnerHolds: () => ownerHolds,
      });
      await tick();
      const short = h.svc.curate({
        sessionId: 'run-b',
        transcript: 'B USER: short',
      });
      gate.resolve();
      const [longStats, shortStats] = await Promise.all([long, short]);

      expect(longStats).toMatchObject({ outcome: 'stalled', extracted: 0 });
      expect(longStats.deferral).toBeUndefined();
      expect(h.extractCalls.filter((c) => c.marker === 'A')).toHaveLength(1);
      expect(h.resolveCalls.filter((c) => c.marker === 'A')).toHaveLength(0);
      // Only the short pass wrote.
      expect(h.store.insertMemoryWithChunks).toHaveBeenCalledTimes(1);
      expect(shortStats.outcome).toBe('ran');
    });

    it('does not re-check the capture owner while the pass kept its slot', async () => {
      const h = scheduling();
      let ownerHolds = true;
      h.hooks.onWindow = (marker, n) => {
        if (marker === 'A' && n === 1) ownerHolds = false;
      };
      const stats = await h.svc.curate({
        sessionId: 'run-a',
        transcript: multiWindowTranscript('A'),
        captureOwnerHolds: () => ownerHolds,
      });

      expect(stats.outcome).toBe('ran');
      expect(h.extractCalls.length).toBeGreaterThan(1);
    });

    it('times a background pass out at the background ceiling, not at 180 s', async () => {
      const h = scheduling();
      const gate = h.hold('A', 1);
      const a = h.svc.curate({ sessionId: 'run-a', transcript: 'A USER: one' });
      await tick();
      let settled = false;
      const b = h.svc
        .curate({ sessionId: 'run-b', transcript: 'B USER: two' })
        .finally(() => {
          settled = true;
        });

      jest.advanceTimersByTime(CURATOR_QUEUE_WAIT_CEILING_MS + 1);
      await tick();
      expect(settled).toBe(false);

      jest.advanceTimersByTime(CURATOR_QUEUE_CEILING_MS.background);
      const stats = await b;
      expect(stats).toMatchObject({
        outcome: 'stalled',
        deferral: 'curator-queue-wait-timeout',
      });
      // A pass that waited and timed out keeps charging its slot.
      expect('refundSlot' in stats).toBe(false);
      const dropped = infoLines(
        h.logger,
        '[memory-curator] curator pass left the queue unrun',
      );
      expect(dropped).toHaveLength(1);
      expect(dropped[0][1]).toMatchObject({
        class: 'background',
        cause: 'wait-timeout',
      });
      gate.resolve();
      await a;
      expect(h.extractCalls.map((call) => call.marker)).toEqual(['A']);
    });
  });

  it('runs a close-out pass before a waiting background pass and after a waiting user pass', async () => {
    const h = scheduling();
    const gate = h.hold('X', 1);
    const x = h.svc.curate({ sessionId: 'run-x', transcript: 'X USER: zero' });
    await tick();
    const all = [
      h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: background' }),
      h.svc.curate({
        sessionId: 'run-c',
        transcript: 'C USER: close-out',
        priority: 'close-out',
      }),
      h.svc.curate({
        sessionId: 'run-d',
        transcript: 'D USER: user',
        userInitiated: true,
      }),
      h.svc.curate({ sessionId: 'run-e', transcript: 'E USER: background' }),
    ];

    gate.resolve();
    await Promise.all([x, ...all]);

    expect(h.extractCalls.map((call) => call.marker)).toEqual([
      'X',
      'D',
      'C',
      'B',
      'E',
    ]);
  });

  it('raises a queued pass to close-out when a close-out call joins it', async () => {
    const h = scheduling();
    const gate = h.hold('X', 1);
    const x = h.svc.curate({ sessionId: 'run-x', transcript: 'X USER: zero' });
    await tick();
    const all = [
      h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: first' }),
      h.svc.curate({ sessionId: 'run-c', transcript: 'C USER: second' }),
      h.svc.curate({
        sessionId: 'run-c',
        transcript: 'C USER: second',
        priority: 'close-out',
      }),
    ];

    gate.resolve();
    await Promise.all([x, ...all]);

    expect(h.extractCalls.map((call) => call.marker)).toEqual(['X', 'C', 'B']);
  });

  it('raisePriority moves a queued background pass ahead of another waiting background pass', async () => {
    const h = scheduling();
    const gate = h.hold('X', 1);
    const x = h.svc.curate({ sessionId: 'run-x', transcript: 'X USER: zero' });
    await tick();
    const all = [
      h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: first' }),
      h.svc.curate({ sessionId: 'run-c', transcript: 'C USER: second' }),
    ];

    // The caller owns no pass: it only names the session.
    h.svc.raisePriority('run-c', 'close-out');
    gate.resolve();
    await Promise.all([x, ...all]);

    expect(h.extractCalls.map((call) => call.marker)).toEqual(['X', 'C', 'B']);
  });

  it('raisePriority for a session without a live pass changes nothing', async () => {
    const h = scheduling();
    const gate = h.hold('X', 1);
    const x = h.svc.curate({ sessionId: 'run-x', transcript: 'X USER: zero' });
    await tick();
    const all = [
      h.svc.curate({ sessionId: 'run-b', transcript: 'B USER: first' }),
      h.svc.curate({ sessionId: 'run-c', transcript: 'C USER: second' }),
    ];

    expect(() => h.svc.raisePriority('unknown', 'close-out')).not.toThrow();
    gate.resolve();
    await Promise.all([x, ...all]);

    expect(h.extractCalls.map((call) => call.marker)).toEqual(['X', 'B', 'C']);
  });

  it('stop() during the last window cancels the pass before the resolve call and any store write', async () => {
    const alone = scheduling();
    await alone.svc.curate({
      sessionId: 'run-a',
      transcript: multiWindowTranscript('A'),
    });
    const windowCount = alone.extractCalls.length;
    expect(windowCount).toBeGreaterThanOrEqual(3);

    const h = scheduling();
    h.hooks.onWindow = (marker, n) => {
      if (marker === 'A' && n === windowCount) h.svc.stop();
    };
    const stats = await h.svc.curate({
      sessionId: 'run-a',
      transcript: multiWindowTranscript('A'),
    });

    expect(stats).toMatchObject({
      outcome: 'stalled',
      deferral: 'host-shutdown',
    });
    expect(h.extractCalls).toHaveLength(windowCount);
    expect(h.llm.resolve).not.toHaveBeenCalled();
    expect(h.store.insertMemoryWithChunks).not.toHaveBeenCalled();
    expect(h.store.appendChunks).not.toHaveBeenCalled();
  });

  it('defers the pass that finds 16 background passes waiting, returns its slot, and still accepts a user pass', async () => {
    const h = scheduling();
    const gate = h.hold('X', 1);
    const x = h.svc.curate({ sessionId: 'run-x', transcript: 'X USER: zero' });
    await tick();
    const waiting = Array.from({ length: 16 }, (_, i) =>
      h.svc.curate({ sessionId: `bg-${i}`, transcript: `B USER: pass ${i}` }),
    );

    const refused = await h.svc.curate({
      sessionId: 'bg-16',
      transcript: 'B USER: one too many',
    });
    expect(refused).toMatchObject({
      outcome: 'stalled',
      deferral: 'curator-queue-wait-timeout',
      refundSlot: true,
    });
    // Nothing was sent for it.
    expect(h.extractCalls.map((call) => call.marker)).toEqual(['X']);
    const dropped = infoLines(
      h.logger,
      '[memory-curator] curator pass left the queue unrun',
    );
    expect(dropped).toHaveLength(1);
    expect(dropped[0][1]).toMatchObject({
      class: 'background',
      cause: 'queue-full',
      depth: 17,
    });

    const user = h.svc.curate({
      sessionId: 'user-1',
      transcript: 'U USER: explicit',
      userInitiated: true,
    });
    gate.resolve();
    const results = await Promise.all([x, user, ...waiting]);

    expect(results.every((stats) => stats.outcome === 'ran')).toBe(true);
    expect(h.extractCalls[1].marker).toBe('U');
    expect(h.extractCalls).toHaveLength(18);
  });

  it('logs one compact line per finished pass, without a session id or any text', async () => {
    const h = scheduling();

    await h.svc.curate({
      sessionId: 'session-xyz-1',
      workspaceRoot: '/ws',
      transcript: 'Z USER: some private words',
    });

    const finished = infoLines(
      h.logger,
      '[memory-curator] curator pass finished',
    );
    expect(finished).toHaveLength(1);
    const meta = finished[0][1];
    expect(Object.keys(meta).sort()).toEqual([
      'class',
      'depth',
      'outcome',
      'runMs',
      'slices',
      'waitedMs',
      'windows',
    ]);
    expect(meta).toMatchObject({
      class: 'background',
      outcome: 'ran',
      slices: 1,
      depth: 0,
      windows: 1,
    });
    const text = JSON.stringify(finished[0]);
    expect(text).not.toContain('session-xyz-1');
    expect(text).not.toContain('private');
    expect(text).not.toContain('/ws');
  });

  it('reports a pass that throws as error in the same line', async () => {
    const h = scheduling();
    (h.store.insertMemoryWithChunks as jest.Mock).mockRejectedValue(
      new MemoryOwnershipError('OWNER_NOT_LIVE', 'bot ended'),
    );

    await expect(
      h.svc.curate({ sessionId: 'run-a', transcript: 'A USER: one' }),
    ).rejects.toBeInstanceOf(MemoryOwnershipError);

    const finished = infoLines(
      h.logger,
      '[memory-curator] curator pass finished',
    );
    expect(finished).toHaveLength(1);
    expect(finished[0][1]).toMatchObject({ outcome: 'error', windows: 1 });
  });
});

describe('MemoryCuratorService — sessions closed to background use', () => {
  type PreCompactData = Parameters<
    Parameters<ICompactionCallbackRegistry['register']>[0]
  >[0];

  function build(bound = true) {
    let handler: ((data: PreCompactData) => void) | undefined;
    const read = jest.fn().mockResolvedValue('User: hello');
    const extract = jest
      .fn()
      .mockResolvedValue({ status: 'extracted', drafts: [] });
    const svc = new MemoryCuratorService(
      makeLogger(),
      {
        register: jest.fn((cb: (data: PreCompactData) => void) => {
          handler = cb;
          return () => undefined;
        }),
      } as unknown as ICompactionCallbackRegistry,
      {} as unknown as MemoryStore,
      { read } as unknown as ITranscriptReader,
      { extract, resolve: jest.fn() } as unknown as ICuratorLLM,
      null,
      null,
      null,
      undefined,
      null,
      null,
      null,
      bound ? { isBackgroundUseOff: async (id) => id === 'private' } : null,
    );
    const compact = async (sessionId: string) => {
      handler?.({
        sessionId,
        trigger: 'manual',
        cwd: '/ws',
      } as PreCompactData);
      await (svc as unknown as { running: Promise<unknown> }).running;
    };
    return { svc, read, extract, compact };
  }

  it('PreCompact awaits the stored mark before the transcript is read', async () => {
    const h = build();
    h.svc.start();
    await h.compact('private');
    expect(h.read).not.toHaveBeenCalled();
    await h.compact('open');
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.extract).toHaveBeenCalledTimes(1);
  });

  it('curate refuses a supplied transcript of a marked session', async () => {
    const h = build();
    const transcript = 'User: hello';
    await expect(
      h.svc.curate({ sessionId: 'private', transcript }),
    ).resolves.toMatchObject({ outcome: 'stalled' });
    expect(h.extract).not.toHaveBeenCalled();
    await expect(
      h.svc.curate({ sessionId: 'open', transcript }),
    ).resolves.toMatchObject({ outcome: 'ran' });
  });

  it('no session is marked while the port is unbound', async () => {
    const h = build(false);
    await h.svc.curate({ sessionId: 'private', transcript: 'User: hello' });
    expect(h.extract).toHaveBeenCalledTimes(1);
  });
});
