import {
  CandidateFindingSchema,
  DEFAULT_MAX_CONCURRENT_PRS,
  IdentityVerdictSchema,
  LensOutputSchema,
  OperatorSettingsSchema,
  RepoReviewConfigV1Schema,
  ReviewRpcSchemas,
  ReviewFindingSchema,
  REVIEW_STAGE_USAGE_RUNS_MAX,
  ReviewRunSchema,
  ReviewUsageTotalSchema,
  StageRecordSchema,
  VerifierVerdictSchema,
} from '../index';

const sha = 'a'.repeat(40);
describe('respond to finding RPC', () => {
  const params = {
    attemptId: 'attempt-1',
    path: 'src/save.ts',
    line: 3,
    title: 'Lost update',
  };
  it('accepts actions and optional notes', () => {
    const schema = ReviewRpcSchemas['review:respondToFinding'].params;
    expect(schema.safeParse({ ...params, action: 'accept' }).success).toBe(
      true,
    );
    expect(
      schema.safeParse({ ...params, action: 'dismiss', body: ' reason ' })
        .success,
    ).toBe(true);
    expect(
      schema.safeParse({ ...params, action: 'reply', body: ' reply ' }).success,
    ).toBe(true);
  });
  it('rejects unsafe paths and replies without text', () => {
    const schema = ReviewRpcSchemas['review:respondToFinding'].params;
    expect(
      schema.safeParse({ ...params, path: '../secret', action: 'accept' })
        .success,
    ).toBe(false);
    expect(schema.safeParse({ ...params, action: 'reply' }).success).toBe(
      false,
    );
    expect(
      schema.safeParse({ ...params, action: 'reply', body: '   ' }).success,
    ).toBe(false);
    expect(
      ReviewRpcSchemas['review:respondToFinding'].result.safeParse({
        ok: false,
      }).success,
    ).toBe(false);
  });
});
const finding = {
  schemaVersion: 1,
  lens: 'correctness-lifecycle',
  title: 'Lost update',
  failureMode: 'State is overwritten',
  affectedBehavior: 'Save loses data',
  scenario: 'Two writers save',
  path: 'src/save.ts',
  line: 3,
  evidence: [{ path: 'src/save.ts', line: 3, excerpt: 'save()' }],
  affectedCaller: null,
  severity: 'Minor',
  category: 'functional',
  confidence: 0.8,
  suggestedDiff: null,
  fixPrompt: 'Check version before save',
};

describe('review contracts', () => {
  it('applies canonical config defaults and rejects unsafe keys and paths', () => {
    const parsed = RepoReviewConfigV1Schema.parse({ version: 1 });
    expect(parsed.minimumSeverity).toBe('Minor');
    expect(parsed.checks).toEqual({ eslint: true, degradationAudit: true });
    expect(parsed.workflowArtifactExcludes).toEqual([
      '.ptah/specs/**',
      '.ptah/analysis/**',
    ]);
    expect(
      RepoReviewConfigV1Schema.parse({
        version: 1,
        workflowArtifactExcludes: [],
      }).workflowArtifactExcludes,
    ).toEqual([]);
    expect(
      RepoReviewConfigV1Schema.parse({
        version: 1,
        workflowArtifactExcludes: ['docs/**'],
      }).workflowArtifactExcludes,
    ).toEqual(['docs/**']);
    expect(
      RepoReviewConfigV1Schema.parse({
        version: 1,
        checks: { eslint: false, degradationAudit: true },
      }).checks.eslint,
    ).toBe(false);
    expect(Object.keys(parsed.lenses)).toEqual([
      'correctness-lifecycle',
      'contracts-callers',
      'security-privacy',
      'host-di-config',
    ]);
    expect(
      RepoReviewConfigV1Schema.safeParse({ version: 1, extra: true }).success,
    ).toBe(false);
    expect(
      RepoReviewConfigV1Schema.safeParse({ version: 1, include: ['../secret'] })
        .success,
    ).toBe(false);
  });
  it('bounds settings and rejects duplicate logins regardless of case', () => {
    const settings = {
      repositories: [
        {
          owner: 'Hive-Academy',
          name: 'PtahCode',
          enabled: true,
          dryRun: true,
          publicationPaused: false,
        },
      ],
      maintainerLogins: ['Alice'],
      pollMinutes: 5,
      globalPublicationPaused: false,
      fallbackFamilies: [],
    };
    expect(OperatorSettingsSchema.parse(settings).laneCapPerPr).toBe(6);
    const legacy = OperatorSettingsSchema.parse(settings);
    expect(legacy).not.toHaveProperty('maxConcurrentPrs');
    expect(legacy.maxConcurrentPrs ?? DEFAULT_MAX_CONCURRENT_PRS).toBe(2);
    expect(legacy.mentionReviewsEnabled).toBeUndefined();
    for (const mentionReviewsEnabled of [true, false]) {
      expect(
        OperatorSettingsSchema.parse({ ...settings, mentionReviewsEnabled })
          .mentionReviewsEnabled,
      ).toBe(mentionReviewsEnabled);
    }
    expect(
      OperatorSettingsSchema.safeParse({
        ...settings,
        mentionReviewsEnabled: 'true',
      }).success,
    ).toBe(false);
    for (const cap of [1, 8])
      expect(
        OperatorSettingsSchema.parse({ ...settings, maxConcurrentPrs: cap })
          .maxConcurrentPrs,
      ).toBe(cap);
    for (const cap of [0, 1.5, 9])
      expect(
        OperatorSettingsSchema.safeParse({ ...settings, maxConcurrentPrs: cap })
          .success,
      ).toBe(false);
    expect(
      OperatorSettingsSchema.safeParse({
        ...settings,
        maintainerLogins: ['Alice', 'alice'],
      }).success,
    ).toBe(false);
    expect(
      OperatorSettingsSchema.safeParse({ ...settings, pollMinutes: 1441 })
        .success,
    ).toBe(false);
  });
  it('requires exact SHA, valid evidence and bounded lane payload', () => {
    expect(CandidateFindingSchema.safeParse(finding).success).toBe(true);
    expect(
      LensOutputSchema.safeParse({
        schemaVersion: 1,
        headSha: sha,
        findings: [finding],
        coverage: [],
      }).success,
    ).toBe(true);
    expect(
      LensOutputSchema.safeParse({
        schemaVersion: 1,
        headSha: 'bad',
        findings: [],
        coverage: [],
      }).success,
    ).toBe(false);
    expect(
      CandidateFindingSchema.safeParse({ ...finding, confidence: 1.1 }).success,
    ).toBe(false);
    expect(
      CandidateFindingSchema.safeParse({ ...finding, title: 'x'.repeat(257) })
        .success,
    ).toBe(false);
    expect(
      VerifierVerdictSchema.safeParse({
        schemaVersion: 1,
        candidateId: 'c',
        headSha: sha,
        verdict: 'accepted',
        checkedEvidence: [],
        reason: 'r',
        confidence: 1,
        verifierFamily: 'codex',
      }).success,
    ).toBe(false);
  });
  it('requires prior ID for same identity and strict run/RPC keys', () => {
    const identity = {
      candidateId: 'c',
      priorFindingId: null,
      relation: 'same',
      evidence: {
        path: 'src/x.ts',
        symbol: 'f',
        behavior: 'fails',
        reason: 'same behavior',
      },
    };
    expect(IdentityVerdictSchema.safeParse(identity).success).toBe(false);
    expect(
      IdentityVerdictSchema.safeParse({ ...identity, relation: 'distinct' })
        .success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:replaceBotToken'].result.safeParse({
        ok: true,
        token: 'secret',
      }).success,
    ).toBe(false);
    expect(
      ReviewRpcSchemas['review:listRuns'].params.safeParse({ limit: 101 })
        .success,
    ).toBe(false);
    expect(ReviewRunSchema.safeParse({}).success).toBe(false);
    expect(
      ReviewRpcSchemas['review:listRuns'].params.safeParse({
        state: 'interrupted',
      }).success,
    ).toBe(true);
    expect(
      CandidateFindingSchema.safeParse({
        ...finding,
        verification: 'cross-family',
      }).success,
    ).toBe(true);
    expect(
      CandidateFindingSchema.safeParse({
        ...finding,
        verification: 'unverified',
      }).success,
    ).toBe(false);
    expect(ReviewFindingSchema.safeParse(finding).success).toBe(false);
    expect(
      ReviewFindingSchema.safeParse({
        ...finding,
        verification: 'same-family-weaker',
      }).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:listFindings'].params.safeParse({
        attemptId: 'attempt-1',
      }).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:updateSettings'].params.safeParse({
        settings: {},
        token: 'secret',
      }).success,
    ).toBe(false);
    expect(
      ReviewRpcSchemas['review:getSettings'].result.safeParse({
        settings: {},
        hasToken: true,
        token: 'secret',
      }).success,
    ).toBe(false);
  });
});

describe('review repository allowlist', () => {
  it('accepts different repositories and rejects case-insensitive duplicates', () => {
    const settings = {
      repositories: [
        {
          owner: 'Acme',
          name: 'Widget',
          enabled: false,
          dryRun: true,
          publicationPaused: false,
        },
        {
          owner: 'Other',
          name: 'Tools',
          enabled: false,
          dryRun: true,
          publicationPaused: false,
        },
      ],
      maintainerLogins: [],
      pollMinutes: 10,
      globalPublicationPaused: false,
      fallbackFamilies: [],
    };
    expect(OperatorSettingsSchema.safeParse(settings).success).toBe(true);
    expect(
      OperatorSettingsSchema.safeParse({
        ...settings,
        repositories: [
          ...settings.repositories,
          { ...settings.repositories[0], owner: 'acme', name: 'widget' },
        ],
      }).success,
    ).toBe(false);
  });
});
import { ReviewFailureSchema } from './review-run.schema';

describe('review failure contract', () => {
  it('accepts safe failure details and rejects unknown codes', () => {
    const failure = {
      stage: 'context',
      code: 'checkout-missing',
      message: 'Checkout unavailable',
    };
    expect(ReviewFailureSchema.parse(failure)).toEqual(failure);
    expect(
      ReviewFailureSchema.safeParse({ ...failure, code: 'secret' }).success,
    ).toBe(false);
    expect(
      ReviewFailureSchema.safeParse({ ...failure, message: 'x'.repeat(301) })
        .success,
    ).toBe(false);
  });
});

describe('review lane RPC contracts', () => {
  const settings = {
    repositories: [],
    maintainerLogins: [],
    pollMinutes: 30,
    globalPublicationPaused: true,
    laneCapPerPr: 6,
    confidenceFloor: 0.8,
    maxNewInline: 10,
    fallbackFamilies: [],
  };
  const lanes = {
    pool: [{ lane: 'codex', model: 'gpt-5.3-codex' }],
    pins: { verifier: { lane: 'claude', model: null } },
  };
  const read = {
    settings: null,
    hasToken: false,
    tokenStorage: 'encrypted',
  } as const;

  it('keeps lanes optional on getSettings and updateSettings (A14)', () => {
    expect(
      ReviewRpcSchemas['review:getSettings'].result.safeParse(read).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:getSettings'].result.safeParse({
        ...read,
        lanes,
      }).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:getSettings'].result.safeParse({
        ...read,
        lanes,
        lanesCorrupt: true,
      }).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:getSettings'].result.safeParse({
        ...read,
        lanesCorrupt: 'yes',
      }).success,
    ).toBe(false);
    expect(
      ReviewRpcSchemas['review:updateSettings'].params.safeParse({ settings })
        .success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:updateSettings'].params.safeParse({
        settings,
        lanes,
      }).success,
    ).toBe(true);
    expect(
      ReviewRpcSchemas['review:updateSettings'].result.safeParse(settings)
        .success,
    ).toBe(true);
  });

  it('rejects invalid lanes in an update', () => {
    const params = ReviewRpcSchemas['review:updateSettings'].params;
    expect(
      params.safeParse({
        settings,
        lanes: { pool: [lanes.pool[0], lanes.pool[0]], pins: {} },
      }).success,
    ).toBe(false);
    expect(
      params.safeParse({
        settings,
        lanes: { pool: [], pins: { coordinator: lanes.pins.verifier } },
      }).success,
    ).toBe(false);
  });

  it('describes the lane listing', () => {
    const schema = ReviewRpcSchemas['review:listLanes'];
    expect(schema.params.safeParse({}).success).toBe(true);
    expect(schema.params.safeParse({ refresh: true }).success).toBe(false);
    const listing = {
      lanes: [
        {
          id: 'ptah-cli:pc-1',
          label: 'My CLI',
          family: 'claude',
          limitState: 'unknown',
          catalog: {
            status: 'failed',
            models: [],
            truncated: false,
            verifiable: false,
          },
        },
      ],
      blockedModels: ['gpt-5.3-codex'],
    };
    expect(schema.result.safeParse(listing).success).toBe(true);
    expect(schema.result.safeParse({ ...listing, extra: 1 }).success).toBe(
      false,
    );
    expect(
      schema.result.safeParse({
        ...listing,
        lanes: [{ ...listing.lanes[0], limitState: 'busy' }],
      }).success,
    ).toBe(false);
  });
});

describe('review usage totals', () => {
  const total = {
    inputTokens: 1200,
    outputTokens: 300,
    cacheReadTokens: 50,
    cacheWriteTokens: 0,
    totalTokens: 1550,
    costUsd: 0.0123,
    tokensPartial: false,
    costPartial: true,
    runs: 3,
  };
  const stage = {
    name: 'lenses',
    status: 'succeeded',
    family: null,
    scope: null,
    durationMs: 10,
    error: null,
    artifactPath: null,
  };
  const run = {
    repo: { owner: 'octo', name: 'repo' },
    prNumber: 7,
    headSha: sha,
    attemptId: 'attempt-1',
    trigger: 'manual',
    configHash: null,
    status: 'succeeded',
    createdAt: '2026-11-01T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    deadlineAt: null,
    coverage: [],
    stages: [stage],
  };

  it('accepts only supported review triggers', () => {
    for (const trigger of ['poll', 'manual', 'mention']) {
      expect(ReviewRunSchema.parse({ ...run, trigger }).trigger).toBe(trigger);
    }
    expect(
      ReviewRunSchema.safeParse({ ...run, trigger: 'unknown' }).success,
    ).toBe(false);
  });

  it('keeps the per-document run bound at 16', () => {
    expect(REVIEW_STAGE_USAGE_RUNS_MAX).toBe(16);
  });

  it('accepts known, unknown and large run totals', () => {
    expect(ReviewUsageTotalSchema.parse(total)).toEqual(total);
    const unknown = {
      ...total,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      totalTokens: null,
      costUsd: null,
    };
    expect(ReviewUsageTotalSchema.safeParse(unknown).success).toBe(true);
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, runs: 10_000 }).success,
    ).toBe(true);
  });

  it('rejects negative cost, non-integer or unsafe tokens and unknown keys', () => {
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, costUsd: -1 }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({
        ...total,
        costUsd: Number.POSITIVE_INFINITY,
      }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, inputTokens: 1.5 }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, outputTokens: -1 }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({
        ...total,
        totalTokens: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, runs: 1.5 }).success,
    ).toBe(false);
    expect(
      ReviewUsageTotalSchema.safeParse({ ...total, extra: 1 }).success,
    ).toBe(false);
    const { costPartial: _omitted, ...missing } = total;
    expect(ReviewUsageTotalSchema.safeParse(missing).success).toBe(false);
  });

  it('parses old stage records and runs without usage', () => {
    expect(StageRecordSchema.parse(stage)).toEqual(stage);
    expect(ReviewRunSchema.parse(run)).toEqual(run);
  });

  it('accepts additive queue state and a fixed-shape re-steer summary', () => {
    const summary = {
      generation: 1,
      fromHeadSha: sha,
      toHeadSha: 'b'.repeat(40),
      requestedAt: run.createdAt,
      appliedAt: null,
      phase: 'queued',
      outcome: 'requested',
    };
    const queued = {
      ...run,
      firstQueuedAt: run.createdAt,
      queuePosition: null,
      targetHeadSha: summary.toHeadSha,
      autoRetry: { count: 1, dueAt: run.createdAt },
      lastResteer: summary,
    };
    expect(ReviewRunSchema.parse(queued)).toEqual(queued);
    expect(
      ReviewRunSchema.safeParse({ ...queued, queuePosition: 0 }).success,
    ).toBe(false);
    expect(
      ReviewRunSchema.safeParse({
        ...queued,
        lastResteer: { ...summary, prompt: 'private' },
      }).success,
    ).toBe(false);
  });

  it('parses stage and run usage, and accepts null', () => {
    const withUsage = {
      ...run,
      usage: total,
      stages: [{ ...stage, usage: total }],
    };
    expect(ReviewRunSchema.parse(withUsage)).toEqual(withUsage);
    expect(
      ReviewRunSchema.safeParse({
        ...run,
        usage: null,
        stages: [{ ...stage, usage: null }],
      }).success,
    ).toBe(true);
  });

  it('rejects a run or stage with a malformed usage total', () => {
    expect(
      ReviewRunSchema.safeParse({ ...run, usage: { ...total, costUsd: -1 } })
        .success,
    ).toBe(false);
    expect(
      StageRecordSchema.safeParse({
        ...stage,
        usage: { ...total, inputTokens: 2.5 },
      }).success,
    ).toBe(false);
  });
});

describe('review insight fields', () => {
  const stage = {
    name: 'lenses',
    status: 'failed',
    family: null,
    scope: null,
    durationMs: null,
    error: null,
    artifactPath: null,
  };
  const run = {
    repo: { owner: 'owner', name: 'repo' },
    prNumber: 1,
    headSha: sha,
    attemptId: 'a',
    trigger: 'manual',
    configHash: null,
    status: 'failed',
    createdAt: '2026-12-02T18:00:00.000Z',
    startedAt: null,
    completedAt: null,
    deadlineAt: null,
    coverage: [],
    stages: [],
  };
  const stop = {
    cause: 'usage-limit',
    resetAt: null,
    limitCheckSkipped: false,
  };
  const sync = {
    state: 'pending',
    description: '',
    syncedState: null,
    pending: true,
    retryAt: null,
    error: null,
    kind: null,
  };
  it('accepts absent, null and populated fields', () => {
    for (const fields of [
      {},
      { stop: null, ranModels: null },
      { stop, ranModels: ['model'] },
    ])
      expect(StageRecordSchema.safeParse({ ...stage, ...fields }).success).toBe(
        true,
      );
    for (const fields of [{}, { statusSync: null }, { statusSync: sync }])
      expect(ReviewRunSchema.safeParse({ ...run, ...fields }).success).toBe(
        true,
      );
  });
  it('rejects invalid values and extra keys', () => {
    for (const value of [
      { ...stop, cause: 'unknown' },
      { ...stop, extra: true },
    ])
      expect(
        StageRecordSchema.safeParse({ ...stage, stop: value }).success,
      ).toBe(false);
    expect(
      StageRecordSchema.safeParse({
        ...stage,
        ranModels: Array(17).fill('model'),
      }).success,
    ).toBe(false);
    for (const value of [
      { ...sync, kind: 'unknown' },
      { ...sync, extra: true },
    ])
      expect(
        ReviewRunSchema.safeParse({ ...run, statusSync: value }).success,
      ).toBe(false);
  });
});
