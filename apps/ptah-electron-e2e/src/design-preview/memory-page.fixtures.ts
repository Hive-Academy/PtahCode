/**
 * Deterministic, invented Memory page data for `memory-page.shot.ts`
 * (TASK_2026_2645_4836). Every topic, subject, session and sentence here is
 * made up; nothing comes from a real memory database.
 *
 * `makeMemoryCorpus(n, seed)` builds the memories; `makeMemoryGraph` picks the
 * nodes a `memory:graph` call returns and links them with semantic, subject
 * and session edges (about 1 to 4 per node). The same seed gives the same
 * corpus and graph, so the before and after captures show the same data.
 */
import type {
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
  MemoryGraphResult,
  MemoryKindWire,
  MemoryListResult,
  MemoryStatsResult,
  MemoryTierWire,
  MemoryWire,
} from '@ptah-extension/shared';

export const MEMORY_WORKSPACE = 'C:\\ptah-e2e-ws';

/** Fixed "now" so dates do not move between runs: 2026-12-01T12:00:00Z. */
export const MEMORY_NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const DAY = 86_400_000;

const TOPICS: readonly { name: string; subjects: readonly string[] }[] = [
  {
    name: 'billing',
    subjects: [
      'invoice totals',
      'seat pricing',
      'refund flow',
      'tax rules',
      'annual plans',
    ],
  },
  {
    name: 'auth',
    subjects: [
      'session tokens',
      'password reset',
      'sso login',
      'role checks',
      'api keys',
    ],
  },
  {
    name: 'build pipeline',
    subjects: [
      'bundle size',
      'cache keys',
      'flaky test job',
      'lint stage',
      'artifact upload',
    ],
  },
  {
    name: 'onboarding',
    subjects: [
      'welcome tour',
      'sample project',
      'invite flow',
      'empty states',
      'first run checklist',
    ],
  },
  {
    name: 'search',
    subjects: [
      'ranking weights',
      'query parser',
      'index rebuild',
      'typo tolerance',
      'result snippets',
    ],
  },
  {
    name: 'release',
    subjects: [
      'version bump',
      'changelog',
      'staged rollout',
      'release notes',
      'hotfix branch',
    ],
  },
  {
    name: 'design system',
    subjects: [
      'color tokens',
      'button variants',
      'spacing scale',
      'focus rings',
      'dark theme',
    ],
  },
  {
    name: 'observability',
    subjects: [
      'error budget',
      'trace sampling',
      'log retention',
      'alert routing',
      'dashboards',
    ],
  },
];

const KINDS: readonly MemoryKindWire[] = [
  'fact',
  'preference',
  'event',
  'entity',
];
const SESSION_COUNT = 60;

const TEMPLATES: readonly ((subject: string, topic: string) => string)[] = [
  (s, t) =>
    `The ${s} code for ${t} lives in one module; change it there and run its tests.`,
  (s, t) =>
    `The team prefers small pull requests for ${s} so ${t} reviews stay quick.`,
  (s) =>
    `A fix for ${s} landed last week after a regression in the staging check.`,
  (s, t) =>
    `${capitalize(s)} is owned by the ${t} group and has a runbook page.`,
  (s) =>
    `When ${s} fails, the first thing to check is the config value in the env file.`,
  (s, t) =>
    `Decision: keep ${s} behind a flag until the ${t} metrics look stable.`,
  (s) => `The user asked to keep ${s} messages short and in plain words.`,
  (s, t) =>
    `${capitalize(t)} depends on ${s}; a change there needs a note in the changelog.`,
];

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** mulberry32: small, fast, deterministic. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export interface CorpusMemory extends MemoryWire {
  readonly topic: string;
}

export function memoryId(index: number): string {
  return `mem-${String(index).padStart(5, '0')}`;
}

function sessionId(index: number): string {
  return `sess-${String(index).padStart(3, '0')}-demo`;
}

/** `n` invented memories. Tiers: 2 core, the rest recall (archival 0). */
export function makeMemoryCorpus(n: number, seed = 2645): CorpusMemory[] {
  const random = seededRandom(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)];
  const memories: CorpusMemory[] = [];
  for (let i = 0; i < n; i++) {
    // Topics are not equally large: the first ones hold more memories.
    const topicIndex = Math.min(
      TOPICS.length - 1,
      Math.floor(Math.pow(random(), 1.3) * TOPICS.length),
    );
    const topic = TOPICS[topicIndex];
    const subject = pick(topic.subjects);
    // Most sessions work in one topic: session s belongs to topic s % 8.
    const session =
      random() < 0.85
        ? topicIndex +
          TOPICS.length * Math.floor(random() * (SESSION_COUNT / TOPICS.length))
        : Math.floor(random() * SESSION_COUNT);
    const tier: MemoryTierWire = i < 2 ? 'core' : 'recall';
    const createdAt = MEMORY_NOW - Math.floor(random() * 120 * DAY);
    const kindRoll = random();
    const kind =
      kindRoll < 0.5
        ? 'fact'
        : kindRoll < 0.7
          ? 'event'
          : kindRoll < 0.85
            ? 'preference'
            : pick(KINDS);
    const hits = Math.floor(Math.pow(random(), 3) * 40);
    memories.push({
      id: memoryId(i),
      sessionId:
        random() < 0.04
          ? null
          : sessionId(Math.min(SESSION_COUNT - 1, session)),
      workspaceRoot: MEMORY_WORKSPACE,
      tier,
      kind,
      subject,
      content: pick(TEMPLATES)(subject, topic.name),
      sourceMessageIds: [],
      salience: Math.round((0.2 + random() * 0.8) * 100) / 100,
      decayRate: 0.01,
      hits,
      pinned: tier === 'core' || random() < 0.006,
      createdAt,
      updatedAt: createdAt,
      lastUsedAt: createdAt + Math.floor(random() * 10 * DAY),
      expiresAt: null,
      topic: topic.name,
    });
  }
  return memories;
}

function toNode(memory: CorpusMemory): MemoryGraphNodeWire {
  return {
    id: memory.id,
    subject: memory.subject,
    preview: memory.content.slice(0, 160),
    tier: memory.tier,
    kind: memory.kind,
    salience: memory.salience,
    hits: memory.hits,
    pinned: memory.pinned,
    sessionId: memory.sessionId,
    workspaceRoot: memory.workspaceRoot,
    createdAt: memory.createdAt,
    lastUsedAt: memory.lastUsedAt,
  };
}

function toWire(memory: CorpusMemory): MemoryWire {
  const { topic: _topic, ...wire } = memory;
  return wire;
}

/**
 * A `memory:graph` result with the first `nodeCount` memories of `corpus`.
 * `capped` is true when the corpus holds more than that.
 */
export function makeMemoryGraph(
  corpus: readonly CorpusMemory[],
  nodeCount: number,
  seed = 2645,
): MemoryGraphResult {
  const random = seededRandom(seed ^ 0x9e37);
  const shown = corpus.slice(0, nodeCount);
  const edges = new Map<string, MemoryGraphEdgeWire>();
  const add = (
    a: string,
    b: string,
    kind: MemoryGraphEdgeWire['kind'],
    weight: number,
  ): void => {
    if (a === b) return;
    const [source, target] = a < b ? [a, b] : [b, a];
    const key = `${kind}:${source}:${target}`;
    if (!edges.has(key)) edges.set(key, { source, target, kind, weight });
  };
  const byTopic = new Map<string, CorpusMemory[]>();
  for (const memory of shown) {
    const list = byTopic.get(memory.topic) ?? [];
    list.push(memory);
    byTopic.set(memory.topic, list);
  }
  const lastBySubject = new Map<string, string>();
  const lastBySession = new Map<string, string>();
  for (const memory of shown) {
    // Semantic: one or two neighbours, mostly inside the topic.
    const semanticCount = random() < 0.55 ? 1 : 2;
    for (let s = 0; s < semanticCount; s++) {
      const sameTopic = random() < 0.82;
      const pool = sameTopic ? (byTopic.get(memory.topic) ?? shown) : shown;
      const other = pool[Math.floor(random() * pool.length)];
      const weight = sameTopic ? 0.7 + random() * 0.28 : 0.5 + random() * 0.25;
      add(memory.id, other.id, 'semantic', Math.round(weight * 1000) / 1000);
    }
    if (memory.subject) {
      const previous = lastBySubject.get(memory.subject);
      if (previous && random() < 0.5) add(memory.id, previous, 'subject', 1);
      lastBySubject.set(memory.subject, memory.id);
    }
    if (memory.sessionId) {
      const previous = lastBySession.get(memory.sessionId);
      if (previous && random() < 0.4) add(memory.id, previous, 'session', 1);
      lastBySession.set(memory.sessionId, memory.id);
    }
  }
  return {
    nodes: shown.map(toNode),
    edges: [...edges.values()],
    totalMatching: corpus.length,
    capped: corpus.length > shown.length,
    semanticAvailable: true,
    edgeCap: 6 * Math.max(nodeCount, 1),
  };
}

export function makeMemoryList(
  corpus: readonly CorpusMemory[],
  limit = 200,
): MemoryListResult {
  return {
    memories: [...corpus]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map(toWire),
    total: corpus.length,
  };
}

export function makeMemoryStats(total: number): MemoryStatsResult {
  return {
    core: 2,
    recall: Math.max(0, total - 2),
    archival: 0,
    codeIndex: 67_489,
    lastCuratedAt: MEMORY_NOW - 3 * 3_600_000,
  };
}

/** `mem:searchIndex` rows for the Timeline view. */
export function makeTimelineRows(
  corpus: readonly CorpusMemory[],
  limit = 40,
): {
  rows: {
    id: string;
    subject: string | null;
    type:
      'bugfix' | 'feature' | 'decision' | 'discovery' | 'refactor' | 'change';
    concepts: string[];
    files: string[];
    capturedAt: number;
    score: number;
    workspaceRoot: string | null;
  }[];
  bm25Only: boolean;
} {
  const types = [
    'bugfix',
    'feature',
    'decision',
    'discovery',
    'refactor',
    'change',
  ] as const;
  return {
    rows: [...corpus]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, limit)
      .map((memory, index) => ({
        id: memory.id,
        subject: memory.subject,
        type: types[index % types.length],
        concepts: [memory.topic],
        files: [`src/${memory.topic.replace(/\s+/g, '-')}/index.ts`],
        capturedAt: memory.createdAt,
        score: 1 - index / limit,
        workspaceRoot: memory.workspaceRoot,
      })),
    bm25Only: false,
  };
}

/** Shell and Memory page RPC mocks shared by the Memory page shots. */
export function makeMemoryPageMocks(
  corpusSize: number,
): Record<string, unknown> {
  const CORPUS_SIZE = corpusSize;
  const corpus = makeMemoryCorpus(CORPUS_SIZE);
  const triggers = {
    idleMs: 300_000,
    turnThreshold: 8,
    bootScan: true,
    userPromptSubmit: {
      enabled: true,
      cueList: ['remember'],
      minPromptLength: 12,
    },
    postToolUse: { enabled: true },
    turnComplete: { enabled: true },
    episode: { enabled: false },
    sessionEnd: { enabled: true },
    maxCuratesPerHour: 12,
  };
  return {
    // Shell services outside the Memory page. Without a mock, the e2e driver
    // answers with one generic object, which lacks the required fields of
    // these contracts and makes the renderer log errors.
    'update:get-state': { state: { state: 'idle' } },
    'agent:listMessageReceipts': { receipts: [] },
    'agent:listParentDeliveries': { deliveries: [] },
    'session:list': { sessions: [], total: 0, hasMore: false },
    'config:models-list': { models: [], workspacePath: MEMORY_WORKSPACE },
    'space:listConnections': { connections: [] },
    'workspace:getInfo': {
      folders: [MEMORY_WORKSPACE],
      root: MEMORY_WORKSPACE,
      activeFolder: MEMORY_WORKSPACE,
      name: 'ptah-e2e-ws',
    },
    'memory:stats': makeMemoryStats(CORPUS_SIZE),
    'memory:list': makeMemoryList(corpus),
    'memory:search': { hits: [], bm25Only: false },
    'memory:get': { memory: null, chunks: [] },
    'memory:graph': makeMemoryGraph(corpus, 150),
    'mem:searchIndex': makeTimelineRows(corpus),
    'mem:timeline': { rows: makeTimelineRows(corpus, 11).rows, anchorIndex: 5 },
    'memory:searchSymbols': {
      items: [
        ['src/billing/invoice.ts', 'function', 'computeInvoiceTotal'],
        ['src/auth/session.ts', 'class', 'SessionStore'],
        ['src/search/ranker.ts', 'function', 'rankResults'],
        ['src/release/bump.ts', 'function', 'bumpVersion'],
        ['src/design/tokens.ts', 'variable', 'colorTokens'],
      ].map(([filePath, kind, symbolName], index) => ({
        id: `sym-${index}`,
        workspaceRoot: MEMORY_WORKSPACE,
        filePath,
        kind,
        symbolName,
        subject: `${filePath}#${symbolName}`,
        tokenCount: 120 + index * 40,
        updatedAt: MEMORY_NOW - index * 3_600_000,
      })),
      total: 67_489,
    },
    'indexing:getStatus': {
      status: {
        state: 'indexed',
        running: null,
        lastRun: null,
        workspaceFingerprint: 'fp-demo',
        gitHeadSha: 'abc1234',
        currentGitHeadSha: 'abc1234',
        lastIndexedAt: MEMORY_NOW - 2 * 3_600_000,
        symbolsEnabled: true,
        memoryEnabled: true,
        symbolsCursor: null,
        disclosureAcknowledgedAt: MEMORY_NOW - 30 * 86_400_000,
        lastDismissedStaleSha: null,
        errorMessage: null,
        codeSymbolCount: 67_489,
        memoryChunkCount: 3_120,
        fileCount: 1_842,
        vec: { ok: true },
        embedder: { ready: true },
      },
    },
    'memory:getTriggers': { triggers, enabled: true },
    // The Health tab lists quarantined rows; a shot that needs rows overrides this.
    'memory:listQuarantined': { items: [], total: 0 },
    'memory:diagnostics': {
      lastRunAt: MEMORY_NOW - 3 * 3_600_000,
      lastRunStats: { outcome: 'ran', inserted: 4, merged: 2 },
      recentEvents: [
        { kind: 'curator-run', timestamp: MEMORY_NOW - 3 * 3_600_000 },
        { kind: 'idle-trigger', timestamp: MEMORY_NOW - 3 * 3_600_000 - 1_000 },
      ],
      dbHealth: {
        memories: CORPUS_SIZE,
        memory_chunks: 3_120,
        memory_chunks_vec: 3_120,
        memory_chunks_fts: 3_120,
        code_symbols: 67_489,
        code_symbols_vec: 67_489,
        coherent: true,
        mismatches: [],
      },
      storage: {
        dbBytes: 412_000_000,
        reclaimableBytes: 3_000_000,
        autoVacuumIncremental: true,
        observations: {
          pendingRows: 0,
          pendingBytes: 0,
          oldestPendingAt: null,
          pendingSessions: 0,
          stuckEligibleRows: 0,
          processedRows: 1_200,
          processedBytesEstimate: 900_000,
          measuredAt: MEMORY_NOW - 86_400_000,
          quarantineLedgerRows: 0,
          bootScanFailuresPending: 0,
          bootScanFailuresGivenUp: 0,
        },
        retention: {
          healthVerdict: 'healthy',
          enabled: true,
          processedDays: 14,
          stuckDays: 7,
          lastRun: null,
          lastCompletedAt: MEMORY_NOW - 86_400_000,
          nextDueAt: MEMORY_NOW + 86_400_000,
          lastSkippedAt: null,
          lastSkipReason: null,
        },
        memoryLifecycle: {
          enabled: false,
          archiveAfterDays: 90,
          deleteAfterDays: 365,
          maxPerWorkspace: 5_000,
          lastNote: null,
          preview: null,
        },
      },
      triggers,
    },
    'corpus:list': {
      corpora: [
        ['billing decisions', 84],
        ['auth incidents', 31],
        ['release checklist', 22],
      ].map(([name, count], index) => ({
        id: `corpus-${index}`,
        name,
        count,
        builtAt: MEMORY_NOW - (index + 2) * 86_400_000,
        rebuiltAt: null,
        workspaceRoot: MEMORY_WORKSPACE,
      })),
    },
    'corpus:suggest': { suggestions: [] },
    'knowledge:listBases': {
      bases: [
        {
          id: 'base-demo',
          name: 'Product handbook',
          description: 'Invented handbook for the capture.',
          sourceCount: 0,
          documentCount: 0,
          chunkCount: 0,
          conceptCount: 0,
          lastPreparedAt: null,
          createdAt: MEMORY_NOW - 10 * 86_400_000,
        },
      ],
    },
    'knowledge:listSources': { sources: [] },
    'knowledge:getBinding': {
      baseId: 'base-demo',
      enabled: false,
      disclosureAckAt: null,
      decisionBranch: null,
    },
    'knowledge:listDecisionStates': { areas: [], states: [] },
    'knowledge:coverage': {
      rows: [],
      documentOnlyCount: 0,
      codeOnlyCount: 0,
      bothCount: 0,
    },
  };
}
