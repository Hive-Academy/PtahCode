/**
 * JobRunner — the three terminal outcomes a handler that actually RAN can
 * produce, and which store call each one lands on.
 *
 * The defect this file pins (TASK_2026_315 / C2): `markSucceeded` was called
 * unconditionally after `dispatch` resolved, so a `skills:drain:*` handler that
 * stopped at its daily token budget was recorded as `succeeded`. The captured
 * log has four pairs of
 *
 *   [skill-synthesis] drain skipped: {"reason":"daily-token-budget-exhausted"}
 *   [cron-scheduler]  run succeeded: {"jobId":"@ptah/skills-drain-frequent"}
 *
 * roughly a minute apart. `cron:runs` is exactly where a user looks to find out
 * why background synthesis stopped, and it was the one surface claiming it had
 * not.
 *
 * The three cases below are asserted TOGETHER on purpose: the fix is a branch,
 * and a branch can be wrong in both directions. Skipped-not-succeeded is the
 * regression; succeeded-still-succeeded is the guard against over-widening it;
 * failed-still-failed is the guard against swallowing a real error as "did
 * nothing". The two skips the RUNNER owns (concurrency cap, abort) are pinned
 * here too, because the handler-declared skip must not disturb them.
 *
 * Collaborators are hand-rolled fakes rather than a tsyringe graph: `JobRunner`
 * takes its five dependencies by constructor, and better-sqlite3 cannot load in
 * the Jest runner anyway (this repo rebuilds it against Electron's ABI) — the
 * same reason `run.store.spec.ts` and `job.store.spec.ts` fake the driver.
 */
import 'reflect-metadata';
import { mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  JobId,
  RunId,
  type ScheduledModelCapPort,
} from '@ptah-extension/shared';
import type {
  IMcpGateway,
  IWorkspaceProvider,
  McpGatewayServerStatus,
} from '@ptah-extension/platform-core';
import {
  AuthRequiredError,
  CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
} from '@ptah-extension/agent-sdk';
import { JobRunner, STORED_SUMMARY_CAP, lineMatchesMarker } from './job-runner';
import type { IJobStore } from './job.store';
import type { IRunStore } from './run.store';
import { SlotAlreadyClaimedError } from './run.store';
import type {
  IHandlerRegistry,
  JobHandler,
  JobHandlerResult,
  ScheduledJob,
} from './types';

const JOB_ID = JobId.from('01ARZ3NDEKTSV4RRFFQ69G5FAV');
const RUN_ID = RunId.from('01ARZ3NDEKTSV4RRFFQ69G5FAW');

function drainJob(): ScheduledJob {
  return {
    id: JOB_ID,
    name: 'Skill Synthesis Drain (frequent)',
    cronExpr: '*/15 * * * *',
    timezone: 'UTC',
    prompt: 'handler:skills:drain:frequent',
    workspaceRoot: null,
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
    lastRunAt: null,
    nextRunAt: null,
    createdBy: { kind: 'user' },
    lastRunStatus: null,
    maxTurns: null,
    providerId: null,
    model: null,
  };
}

interface Harness {
  runner: JobRunner;
  runs: {
    tryClaim: jest.Mock;
    markStarted: jest.Mock;
    markSucceeded: jest.Mock;
    markFailed: jest.Mock;
    markSkipped: jest.Mock;
    setTerminalFacts: jest.Mock;
    setSessionId: jest.Mock;
    setToolTrace: jest.Mock;
    list: jest.Mock;
    get: jest.Mock;
    latestForJob: jest.Mock;
  };
  jobs: { update: jest.Mock };
  internalQuery: { execute: jest.Mock };
  workspaceLlm: {
    resolveForPath: jest.Mock;
    resolveForProvider: jest.Mock;
    resolveSetup: jest.Mock;
  };
  logger: {
    debug: jest.Mock;
    info: jest.Mock;
    warn: jest.Mock;
    error: jest.Mock;
    logWithContext: jest.Mock;
  };
  logWithContext: jest.Mock;
}

/**
 * @param handler - what the registry resolves for `skills:drain:frequent`.
 *   Pass `null` to leave the registry empty.
 */
function makeHarness(
  handler: JobHandler | null,
  mcpGateway?: IMcpGateway,
  workspaceSettings?: IWorkspaceProvider | null,
  modelCap?: ScheduledModelCapPort | null,
): Harness {
  const runs = {
    tryClaim: jest.fn(() => ({
      id: RUN_ID,
      jobId: JOB_ID,
      scheduledFor: 0,
      startedAt: null,
      endedAt: null,
      status: 'pending' as const,
      resultSummary: null,
      errorMessage: null,
      sessionId: null,
    })),
    markStarted: jest.fn(),
    markSucceeded: jest.fn(),
    markFailed: jest.fn(),
    markSkipped: jest.fn(),
    setTerminalFacts: jest.fn(),
    setSessionId: jest.fn(),
    setToolTrace: jest.fn(),
    list: jest.fn(() => []),
    get: jest.fn(() => null),
    latestForJob: jest.fn(() => null),
  };
  const jobs = { update: jest.fn() };
  const internalQuery = { execute: jest.fn() };
  const workspaceLlm = {
    resolveForPath: jest.fn(async () => ({
      providerId: 'z-ai',
      model: 'glm-5.3',
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'ws-a-key' } },
    })),
    resolveForProvider: jest.fn(async (providerId: string) => ({
      providerId,
      model: 'glm-5.3',
      auth: { env: { ANTHROPIC_AUTH_TOKEN: 'pinned-key' } },
    })),
    resolveSetup: jest.fn(),
  };
  const handlers: IHandlerRegistry = {
    register: jest.fn(),
    unregister: jest.fn(),
    has: jest.fn(() => handler !== null),
    resolve: jest.fn(() => handler ?? undefined),
  };
  const logWithContext = jest.fn();
  const loggerMocks = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    logWithContext,
  };
  const logger = loggerMocks as unknown as Logger;

  const runner = new JobRunner(
    runs as unknown as IRunStore,
    jobs as unknown as IJobStore,
    internalQuery,
    handlers,
    logger,
    workspaceLlm,
    null,
    mcpGateway,
    workspaceSettings,
    modelCap,
  );
  return {
    runner,
    runs,
    jobs,
    internalQuery,
    workspaceLlm,
    logger: loggerMocks,
    logWithContext,
  };
}

describe('JobRunner outcomes', () => {
  it('records a handler that deliberately did nothing as SKIPPED, not succeeded', async () => {
    // Exactly what the skill-drain seam returns when the daily token budget
    // gate closes before any queue row is claimed.
    const result: JobHandlerResult = {
      outcome: 'skipped',
      reason: 'daily-token-budget-exhausted',
    };
    const { runner, runs } = makeHarness(async () => result);

    await runner.run(drainJob(), 1_700_000_000_000);

    expect(runs.markSucceeded).not.toHaveBeenCalled();
    expect(runs.markFailed).not.toHaveBeenCalled();
    expect(runs.markSkipped).toHaveBeenCalledTimes(1);
    // The reason is the payload, not decoration: `markSkipped` writes it into
    // `job_runs.result_summary`, which is the string the run-history drawer
    // renders. A user asking "why did synthesis stop" reads this exact token.
    expect(runs.markSkipped).toHaveBeenCalledWith(
      RUN_ID,
      'daily-token-budget-exhausted',
    );
  });

  it('still records a handler that did real work as SUCCEEDED', async () => {
    const { runner, runs, jobs } = makeHarness(async () => ({
      summary: 'claimed 4, done 4, failed 0',
    }));

    await runner.run(drainJob(), 1_700_000_000_000);

    expect(runs.markSkipped).not.toHaveBeenCalled();
    expect(runs.markFailed).not.toHaveBeenCalled();
    expect(runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'claimed 4, done 4, failed 0',
    );
    expect(jobs.update).toHaveBeenCalledWith(JOB_ID, {
      lastRunAt: expect.any(Number),
    });
  });

  it('treats a handler that omits `outcome` as succeeded', async () => {
    // Every handler predating the channel returns a bare `{ summary }`; the
    // daily backup still does. Absent must keep meaning success.
    const { runner, runs } = makeHarness(async () => ({
      summary: 'backup written to /backups/daily.db',
    }));

    await runner.run(drainJob(), 1_700_000_000_000);

    expect(runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'backup written to /backups/daily.db',
    );
    expect(runs.markSkipped).not.toHaveBeenCalled();
  });

  it('still records a thrown handler as FAILED', async () => {
    const { runner, runs } = makeHarness(async () => {
      throw new Error('drain exploded');
    });

    await runner.run(drainJob(), 1_700_000_000_000);

    expect(runs.markSucceeded).not.toHaveBeenCalled();
    expect(runs.markSkipped).not.toHaveBeenCalled();
    expect(runs.markFailed).toHaveBeenCalledWith(RUN_ID, 'drain exploded');
  });

  it('falls back to the summary, then a token, when a skip carries no reason', async () => {
    const { runner, runs } = makeHarness(async () => ({
      outcome: 'skipped' as const,
    }));

    await runner.run(drainJob(), 1_700_000_000_000);

    // Never `null` — a blank run row in the history is the same dead end as
    // the wrong status.
    expect(runs.markSkipped).toHaveBeenCalledWith(RUN_ID, 'handler-skipped');
  });
});

describe('JobRunner skips the RUNNER owns (unchanged by the handler channel)', () => {
  it('marks the concurrency cap as skipped without entering the handler', async () => {
    // The first run parks inside the handler, so the second finds the single
    // slot occupied. Two runs on ONE runner is what the cap guards.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const handler = jest.fn(async () => {
      await gate;
      return { summary: 'claimed 4, done 4, failed 0' };
    });
    const { runner, runs, jobs } = makeHarness(handler);
    runner.setMaxConcurrent(1);

    const first = runner.run(drainJob(), 1);
    const second = runner.run(drainJob(), 2);
    release();
    await Promise.all([first, second]);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(runs.markSkipped).toHaveBeenCalledWith(RUN_ID, 'concurrency-limit');
    expect(runs.markSucceeded).toHaveBeenCalledTimes(1);
    // The capped slot never reached the handler, so only the run that actually
    // executed bumped the job row.
    expect(jobs.update).toHaveBeenCalledTimes(1);
  });

  it('marks an aborted run as skipped with reason `aborted`', async () => {
    const ctl = new AbortController();
    const { runner, runs, jobs } = makeHarness(async (ctx) => {
      ctl.abort();
      // Mirror a cooperative handler: it observes the signal and throws.
      if (ctx.signal.aborted) throw new Error('aborted mid-flight');
      return { summary: 'unreachable' };
    });

    await runner.run(drainJob(), 1_700_000_000_000, { signal: ctl.signal });

    expect(runs.markSkipped).toHaveBeenCalledWith(
      RUN_ID,
      'aborted',
      undefined,
      'caller-signal',
    );
    expect(runs.markFailed).not.toHaveBeenCalled();
    // An abort is not evidence the job ran, so the timestamp stays put.
    expect(jobs.update).not.toHaveBeenCalled();
  });

  it('returns quietly when another runner already claimed the slot', async () => {
    const handler = jest.fn(async () => ({ summary: 'should not run' }));
    const { runner, runs } = makeHarness(handler);
    runs.tryClaim.mockImplementation(() => {
      throw new SlotAlreadyClaimedError(JOB_ID, 1);
    });

    await runner.run(drainJob(), 1);

    expect(handler).not.toHaveBeenCalled();
    expect(runs.markSkipped).not.toHaveBeenCalled();
    expect(runs.markSucceeded).not.toHaveBeenCalled();
    expect(runs.markFailed).not.toHaveBeenCalled();
  });
});

describe('JobRunner prompt jobs — workspace provider and model', () => {
  function emptyHandle() {
    return {
      stream: (async function* () {
        yield { type: 'result', subtype: 'success', result: 'done' };
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    };
  }

  it('runs on the provider AND model of one snapshot for the job workspace', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(emptyHandle());

    await h.runner.run(
      { ...drainJob(), prompt: 'Summarise the repo', workspaceRoot: '/ws/a' },
      1_700_000_000_000,
    );

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a');
    const config = h.internalQuery.execute.mock.calls[0][0];
    expect(config.cwd).toBe('/ws/a');
    expect(config.model).toBe('glm-5.3');
    expect(config.auth).toEqual({
      env: { ANTHROPIC_AUTH_TOKEN: 'ws-a-key' },
    });
  });

  it('a rootless job resolves the app/global snapshot explicitly', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(emptyHandle());

    await h.runner.run(
      { ...drainJob(), prompt: 'Summarise', workspaceRoot: null },
      1_700_000_000_000,
    );

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith(undefined);
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe('glm-5.3');
  });

  /**
   * #1530: a job whose workspace resolves to Codex (or a provider-session id)
   * used to fail on EVERY fire with "Codex chat requires a host with the
   * native Codex runtime.", because `resolveForPath` deliberately throws for
   * those providers instead of handing back a usable snapshot — the same
   * refusal the SDK's one-shot launch guards against. Interactive Codex chat
   * never hits this: it reaches Codex's native runtime directly and never
   * calls `resolveForPath` at all. No retry fixes this on any host, so the
   * run is skipped with a clear reason instead of recorded as a failure.
   */
  it('skips (not fails) a job whose workspace provider has no background route', async () => {
    const h = makeHarness(null);
    h.workspaceLlm.resolveForPath.mockRejectedValue(
      new AuthRequiredError(CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE, {
        providerId: 'openai-codex',
      }),
    );

    await h.runner.run(
      { ...drainJob(), prompt: 'Summarise the repo', workspaceRoot: '/ws/a' },
      1_700_000_000_000,
    );

    expect(h.internalQuery.execute).not.toHaveBeenCalled();
    expect(h.runs.markFailed).not.toHaveBeenCalled();
    expect(h.runs.markSucceeded).not.toHaveBeenCalled();
    expect(h.runs.markSkipped).toHaveBeenCalledTimes(1);
    const [, reason] = h.runs.markSkipped.mock.calls[0];
    expect(reason).toContain('openai-codex');
    expect(reason).toContain('background');
  });
});

describe('JobRunner prompt jobs — run session id', () => {
  const SESSION_ID = '5b2c1d4e-0000-4000-8000-0000000000aa';

  function handleOf(messages: readonly unknown[]) {
    return {
      stream: (async function* () {
        for (const message of messages) yield message;
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    };
  }

  function promptJob(): ScheduledJob {
    return {
      ...drainJob(),
      prompt: 'Summarise the repo',
      workspaceRoot: '/ws/a',
    };
  }

  it('records an internal abort when the SDK stream ends quietly', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockImplementation(
      async ({ abortController }: { abortController: AbortController }) => {
        abortController.abort();
        return handleOf([]);
      },
    );
    await h.runner.run(promptJob(), 0);
    expect(h.runs.markSkipped).toHaveBeenCalledWith(
      RUN_ID,
      'aborted',
      undefined,
      'runner-abort',
    );
    expect(h.runs.markFailed).not.toHaveBeenCalled();
  });

  it('fails an exhausted stream without a result', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(handleOf([]));
    await h.runner.run(promptJob(), 0);
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'stream ended without a terminal result',
    );
  });

  it('persists error facts and gives the subtype precedence over prose', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'result',
          subtype: 'error_budget',
          result: 'done',
          num_turns: 7,
          stop_reason: 'limit',
        },
      ]),
    );
    await h.runner.run(promptJob(), 0);
    expect(h.runs.setTerminalFacts).toHaveBeenCalledWith(
      RUN_ID,
      'error_budget',
      7,
      'limit',
    );
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'SDK reported error_budget: done',
    );
  });

  it.each([
    [
      {
        subtype: 'success',
        is_error: true,
        result: 'API Error: ' + 'x'.repeat(600),
      },
      'SDK reported error result: ' +
        ('API Error: ' + 'x'.repeat(600)).slice(0, 500),
    ],
    [
      { subtype: 'future', result: 'done' },
      'SDK reported unknown terminal subtype future',
    ],
    [{}, 'SDK reported unknown terminal subtype <missing>'],
    [
      {
        subtype: 'error_budget',
        errors: [1, 'first', 'Bearer secret-value ' + 'x'.repeat(600)],
        result: 'ignored',
      },
      'SDK reported error_budget: ' +
        ('first\nBearer ***redacted*** ' + 'x'.repeat(600)).slice(0, 500),
    ],
  ])('fails ambiguous and error terminal results', async (fields, message) => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', ...fields }]),
    );
    await h.runner.run(promptJob(), 0);
    expect(h.runs.markFailed).toHaveBeenCalledWith(RUN_ID, message);
    expect(h.runs.markSucceeded).not.toHaveBeenCalled();
  });

  it('fails before dispatch when stored outputs are unreadable', async () => {
    const h = makeHarness(null);
    await h.runner.run({ ...promptJob(), requiredOutputsInvalid: true }, 0);
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'required outputs unreadable',
    );
    expect(h.internalQuery.execute).not.toHaveBeenCalled();
  });

  it('records missing files and verdicts', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        { type: 'result', subtype: 'success', result: 'could not emit PASS' },
      ]),
    );
    await h.runner.run(
      {
        ...promptJob(),
        requiredOutputs: [
          { kind: 'file', path: '../outside' },
          { kind: 'file', path: 'absent-report.md' },
          { kind: 'verdict', marker: 'PASS' },
        ],
      },
      0,
    );
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'missing required outputs: ../outside, absent-report.md, PASS',
      undefined,
      ['../outside', 'absent-report.md', 'PASS'],
      'could not emit PASS',
    );
  });

  it.each([
    ['PASS', 'PASS', true],
    ['  PASS  ', 'PASS', true],
    ['PASS: 13/13', 'PASS', true],
    ['PASS:13/13', 'PASS', true],
    ['PASS 13', 'PASS', true],
    ['PASS\t13', 'PASS', true],
    ['  PREP-DONE: 13/13 scheduled  ', 'PREP-DONE', true],
    ['PASSED', 'PASS', false],
    ['xPASS', 'PASS', false],
    ['PREP-DONEX', 'PREP-DONE', false],
    ['prefix PREP-DONE: 13/13', 'PREP-DONE', false],
    ['', 'PASS', false],
  ])('lineMatchesMarker(%j, %j) -> %s', (line, marker, expected) => {
    expect(lineMatchesMarker(line, marker)).toBe(expected);
  });

  it.each([
    ['PREP-DONE: 13/13 scheduled', 'PREP-DONE'],
    ['PASS: 13/13', 'PASS'],
    ['PASS 13', 'PASS'],
  ])(
    'accepts verdict marker prefix match for %j with marker %j',
    async (line, marker) => {
      const h = makeHarness(null);
      h.internalQuery.execute.mockResolvedValue(
        handleOf([
          { type: 'result', subtype: 'success', result: `summary\n${line}\n` },
        ]),
      );
      await h.runner.run(
        {
          ...promptJob(),
          requiredOutputs: [{ kind: 'verdict', marker }],
        },
        0,
      );
      expect(h.runs.markSucceeded).toHaveBeenCalledTimes(1);
      expect(h.runs.markFailed).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['PASSED', 'PASS'],
    ['xPASS', 'PASS'],
    ['PREP-DONEX', 'PREP-DONE'],
  ])(
    'rejects non-boundary verdict line %j for marker %j and records failed tail',
    async (line, marker) => {
      const h = makeHarness(null);
      h.internalQuery.execute.mockResolvedValue(
        handleOf([{ type: 'result', subtype: 'success', result: line }]),
      );
      await h.runner.run(
        {
          ...promptJob(),
          requiredOutputs: [{ kind: 'verdict', marker }],
        },
        0,
      );
      expect(h.runs.markSucceeded).not.toHaveBeenCalled();
      expect(h.runs.markFailed).toHaveBeenCalledWith(
        RUN_ID,
        `missing required outputs: ${marker}`,
        undefined,
        [marker],
        line,
      );
    },
  );

  it('caps and redacts the failed-run tail passed to markFailed on missing outputs', async () => {
    const h = makeHarness(null);
    const longOutput =
      'head '.repeat(200) +
      'Authorization: Bearer super-secret-token\nfinal diagnostic line';
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: longOutput }]),
    );
    await h.runner.run(
      {
        ...promptJob(),
        requiredOutputs: [{ kind: 'verdict', marker: 'PREP-DONE' }],
      },
      0,
    );
    expect(h.runs.markFailed).toHaveBeenCalledTimes(1);
    const [runId, errorMessage, endedAt, missingOutputs, resultSummary] = h.runs
      .markFailed.mock.calls[0] as [
      unknown,
      string,
      unknown,
      string[],
      string | undefined,
    ];
    expect(runId).toBe(RUN_ID);
    expect(errorMessage).toBe('missing required outputs: PREP-DONE');
    expect(endedAt).toBeUndefined();
    expect(missingOutputs).toEqual(['PREP-DONE']);
    expect(typeof resultSummary).toBe('string');
    expect((resultSummary as string).length).toBeLessThanOrEqual(500);
    expect(resultSummary).toContain('final diagnostic line');
    expect(resultSummary).not.toContain('super-secret-token');
  });

  it('M1: redacts secrets straddling the 500-char tail boundary and bare provider tokens before slicing', async () => {
    const h = makeHarness(null);
    const secretTail = 'boundary-secret-999';
    const bareTokens = [
      'sk-ant-api03-secret123456',
      'sk-proj-secret123456',
      'ghp_secret1234567890abcdef',
      'AKIAIOSFODNN7EXAMPLE',
    ];
    const trailing = ' ' + bareTokens.join(' ') + ' end-marker';
    // Position `Bearer ` so it straddles the 500-char tail boundary: raw
    // `slice(-500)` cuts through `Bearer` while leaving `secretTail` intact.
    const fillerLen = 500 - secretTail.length - trailing.length - 4;
    const boundaryOutput =
      'prefix '.repeat(40) +
      `Bearer ${secretTail} ` +
      'z'.repeat(fillerLen) +
      trailing;
    expect(boundaryOutput.slice(-500)).toContain(secretTail);
    expect(boundaryOutput.slice(-500)).not.toContain('Bearer ');
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        { type: 'result', subtype: 'success', result: boundaryOutput },
      ]),
    );
    await h.runner.run(
      {
        ...promptJob(),
        requiredOutputs: [{ kind: 'verdict', marker: 'PREP-DONE' }],
      },
      0,
    );
    expect(h.runs.markFailed).toHaveBeenCalledTimes(1);
    const resultSummary = h.runs.markFailed.mock.calls[0][4] as string;
    expect(resultSummary.length).toBeLessThanOrEqual(500);
    expect(resultSummary).toContain('end-marker');
    expect(resultSummary).not.toContain(secretTail);
    for (const token of bareTokens) {
      expect(resultSummary).not.toContain(token);
    }
    expect(resultSummary).toContain('***redacted***');
  });

  it('passes undefined resultSummary when missing outputs fail with empty output', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: '' }]),
    );
    await h.runner.run(
      {
        ...promptJob(),
        requiredOutputs: [{ kind: 'verdict', marker: 'PREP-DONE' }],
      },
      0,
    );
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'missing required outputs: PREP-DONE',
      undefined,
      ['PREP-DONE'],
      undefined,
    );
  });

  it('checks the full result and a nonempty workspace file despite a metadata write failure', async () => {
    const h = makeHarness(null);
    h.runs.setTerminalFacts.mockImplementation(() => {
      throw new Error('write failed');
    });
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'result',
          subtype: 'success',
          num_turns: 3,
          result: 'x'.repeat(500) + '\n  PASS  \r\n',
        },
      ]),
    );
    const root = await mkdtemp(join(tmpdir(), 'cron-output-'));
    const file = join(root, 'report');
    try {
      await writeFile(file, 'complete');
      const job = {
        ...promptJob(),
        workspaceRoot: root,
        requiredOutputs: [
          { kind: 'file' as const, path: 'report' },
          { kind: 'verdict' as const, marker: 'PASS' },
        ],
      };
      await h.runner.run(job, 0);
      expect(h.runs.setTerminalFacts).toHaveBeenCalledWith(
        RUN_ID,
        'success',
        3,
        null,
      );
      expect(h.runs.markSucceeded).toHaveBeenCalledWith(
        RUN_ID,
        'x'.repeat(500) + '\n  PASS  \r\n',
      );
      await utimes(file, new Date(0), new Date(0));
      h.internalQuery.execute.mockResolvedValue(
        handleOf([{ type: 'result', subtype: 'success', result: 'PASS' }]),
      );
      await h.runner.run(job, 1);
      expect(h.runs.markFailed).toHaveBeenCalledWith(
        RUN_ID,
        'missing required outputs: report',
        undefined,
        ['report'],
        'PASS',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('records the SDK session id once, from the first message that carries it', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        { type: 'system', subtype: 'init', session_id: SESSION_ID },
        { type: 'assistant', session_id: SESSION_ID },
        // A later message naming another session must not replace the link.
        { type: 'assistant', session_id: 'another-session' },
        {
          type: 'result',
          subtype: 'success',
          result: 'done',
          session_id: SESSION_ID,
        },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.setSessionId).toHaveBeenCalledTimes(1);
    expect(h.runs.setSessionId).toHaveBeenCalledWith(RUN_ID, SESSION_ID);
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('skips messages without a usable session id and records the first real one', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        null,
        'not-an-object',
        { type: 'system', subtype: 'init' },
        { type: 'system', session_id: '' },
        { type: 'system', session_id: 42 },
        { type: 'assistant', session_id: SESSION_ID },
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.setSessionId).toHaveBeenCalledTimes(1);
    expect(h.runs.setSessionId).toHaveBeenCalledWith(RUN_ID, SESSION_ID);
  });

  it('does not write a session id when the stream never reports one', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: 'done' }]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.setSessionId).not.toHaveBeenCalled();
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('a throwing setSessionId is logged and does not fail the run', async () => {
    const h = makeHarness(null);
    const storeError = new Error('database is locked');
    h.runs.setSessionId.mockImplementation(() => {
      throw storeError;
    });
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        { type: 'system', subtype: 'init', session_id: SESSION_ID },
        { type: 'assistant', session_id: SESSION_ID },
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    // One attempt only: the failed write is not retried on later messages.
    expect(h.runs.setSessionId).toHaveBeenCalledTimes(1);
    expect(h.runs.markFailed).not.toHaveBeenCalled();
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
    expect(h.jobs.update).toHaveBeenCalledTimes(1);
    expect(h.logWithContext).toHaveBeenCalledWith(
      'warn',
      '[cron-scheduler] could not record the run session id',
      { error: storeError, metadata: { jobId: JOB_ID, runId: RUN_ID } },
    );
  });

  it('a handler run has no SDK stream and never writes a session id', async () => {
    const h = makeHarness(async () => ({ summary: 'claimed 1, done 1' }));

    await h.runner.run(drainJob(), 1_700_000_000_000);

    expect(h.internalQuery.execute).not.toHaveBeenCalled();
    expect(h.runs.setSessionId).not.toHaveBeenCalled();
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'claimed 1, done 1',
    );
  });
});

describe('JobRunner prompt jobs — refused tool calls (issue #1687)', () => {
  const REJECTION =
    'Permission to use Bash has been denied: the user does not want to run this command.';

  function handleOf(messages: readonly unknown[]) {
    return {
      stream: (async function* () {
        for (const message of messages) yield message;
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    };
  }

  function promptJob(): ScheduledJob {
    return {
      ...drainJob(),
      prompt: 'Summarise the repo',
      workspaceRoot: '/ws/a',
    };
  }

  /**
   * One refused Bash call, reported the way the SDK reports it: the rejection
   * tool result, the advisory permission message, and the authoritative
   * `permission_denials` list on a terminal result that is still `success`.
   */
  function refusalMessages(result: Record<string, unknown> = {}) {
    return [
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'tu-1',
              name: 'Bash',
              input: { command: 'rm -rf build' },
            },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'tu-1',
              is_error: true,
              content: REJECTION,
            },
          ],
        },
      },
      {
        type: 'system',
        subtype: 'permission_denied',
        tool_name: 'Bash',
        tool_use_id: 'tu-1',
        decision_reason_type: 'rule',
        decision_reason: 'Bash(rm:*) is denied by a permission rule',
        message: REJECTION,
      },
      {
        type: 'result',
        subtype: 'success',
        result: "I've stopped because you declined my last command.",
        num_turns: 8,
        stop_reason: 'end_turn',
        permission_denials: [
          {
            tool_name: 'Bash',
            tool_use_id: 'tu-1',
            tool_input: { command: 'rm -rf build' },
          },
        ],
        ...result,
      },
    ];
  }

  it('records a run stopped by a refusal as FAILED, with turns, stop reason and the full summary', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(handleOf(refusalMessages()));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    // The stop reason and turns are the SDK's, recorded before the verdict.
    expect(h.runs.setTerminalFacts).toHaveBeenCalledWith(
      RUN_ID,
      'success',
      8,
      'end_turn',
    );
    expect(h.runs.markSucceeded).not.toHaveBeenCalled();
    expect(h.runs.markFailed).toHaveBeenCalledTimes(1);
    const [id, message, , missingOutputs, summary] =
      h.runs.markFailed.mock.calls[0];
    expect(id).toBe(RUN_ID);
    expect(message).toContain('run stopped early');
    expect(message).toContain('Bash');
    expect(message).toContain('Permission to use Bash');
    expect(missingOutputs).toBeUndefined();
    // The model's own account is kept beside the refusal, in full.
    expect(summary).toBe("I've stopped because you declined my last command.");
  });

  it('logs the tool use and the rejection text of a refusal, once', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(handleOf(refusalMessages()));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] tool call refused under bypassPermissions',
      expect.objectContaining({
        jobId: JOB_ID,
        runId: RUN_ID,
        tool: 'Bash',
        toolUseId: 'tu-1',
        decisionReasonType: 'rule',
        decisionReason: 'Bash(rm:*) is denied by a permission rule',
        message: REJECTION,
      }),
    );
    // The advisory message and the result list describe the same call.
    const refusalLogs = h.logger.warn.mock.calls.filter(
      (call) =>
        call[0] ===
        '[cron-scheduler] tool call refused under bypassPermissions',
    );
    expect(refusalLogs).toHaveLength(1);
  });

  it('persists the last tool calls and results, redacted and capped', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-1',
                name: 'Bash',
                input: {
                  command:
                    'curl -H "Authorization: Bearer secret-token" sk-ant-abcdef123456',
                },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu-1',
                is_error: true,
                content: REJECTION,
              },
            ],
          },
        },
        {
          type: 'result',
          subtype: 'success',
          result: 'stopped',
          num_turns: 2,
          stop_reason: 'end_turn',
          permission_denials: [
            { tool_name: 'Bash', tool_use_id: 'tu-1', tool_input: {} },
          ],
        },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.setToolTrace).toHaveBeenCalledTimes(1);
    const [, raw] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    const trace = JSON.parse(raw) as Array<Record<string, unknown>>;
    expect(trace).toHaveLength(1);
    expect(trace[0]).toMatchObject({
      tool: 'Bash',
      toolUseId: 'tu-1',
      isError: true,
    });
    expect(trace[0].result).toBe(REJECTION);
    const input = trace[0].input as string;
    expect(input).toContain('curl');
    expect(input).not.toContain('secret-token');
    expect(input).not.toContain('sk-ant-abcdef123456');
  });

  it('a refusal reported only on the terminal result is still logged, traced and failed', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'result',
          subtype: 'success',
          result: 'stopped',
          num_turns: 3,
          stop_reason: 'end_turn',
          permission_denials: [
            { tool_name: 'Write', tool_use_id: 'tu-9', tool_input: {} },
          ],
        },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] tool call refused under bypassPermissions',
      expect.objectContaining({ tool: 'Write', toolUseId: 'tu-9' }),
    );
    expect(h.runs.setToolTrace).toHaveBeenCalledTimes(1);
    const [, rawTrace] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    expect(JSON.parse(rawTrace)).toEqual([
      {
        tool: 'Write',
        toolUseId: 'tu-9',
        input: '{}',
        isError: true,
      },
    ]);
    expect(h.runs.markSucceeded).not.toHaveBeenCalled();
    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      expect.stringContaining('Write'),
      undefined,
      undefined,
      'stopped',
    );
  });

  it('redacts quoted env assignments and nested JSON in both trace and refusal inputs', async () => {
    const h = makeHarness(null);
    const secretInput = {
      command:
        'export DB_PASSWORD="fake-pw-alpha-99" && curl -d \'{"password":"fake-pw-beta-88"}\'',
      nested: { api_key: 'fake-key-gamma-77' },
    };
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-sec',
                name: 'Bash',
                input: secretInput,
              },
            ],
          },
        },
        {
          type: 'result',
          subtype: 'success',
          result: 'stopped',
          permission_denials: [
            {
              tool_name: 'Bash',
              tool_use_id: 'tu-sec',
              tool_input: secretInput,
            },
          ],
        },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    const [, rawTrace] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    for (const secret of [
      'fake-pw-alpha-99',
      'fake-pw-beta-88',
      'fake-key-gamma-77',
    ]) {
      expect(rawTrace).not.toContain(secret);
    }
    const refusalLog = h.logger.warn.mock.calls.find(
      (call) =>
        call[0] ===
        '[cron-scheduler] tool call refused under bypassPermissions',
    )?.[1] as { input?: string };
    expect(refusalLog?.input).toBeDefined();
    for (const secret of [
      'fake-pw-alpha-99',
      'fake-pw-beta-88',
      'fake-key-gamma-77',
    ]) {
      expect(refusalLog.input).not.toContain(secret);
    }
  });

  it('redacts backslash-escaped and multi-word quoted secrets in trace inputs, trace results, refusal inputs and summaries', async () => {
    const h = makeHarness(null);
    const escapedInput = {
      command:
        'curl -d "{\\"password\\":\\"fake-curl-esc-11\\"}" && ' +
        'bash -c "export DB_PASSWORD=\\"fake-bash-esc-22\\"" && ' +
        'DB_PASSWORD="two words fake-multi-33"',
    };
    const nestedResult = '{"stdout":"{\\"password\\":\\"fake-res-nest-44\\"}"}';
    const rawSummary =
      'Ran curl -d "{\\"password\\":\\"fake-sum-curl-55\\"}" and ' +
      'bash -c "export DB_PASSWORD=\\"fake-sum-bash-66\\"" with ' +
      'DB_PASSWORD="two words fake-sum-77" and {"stdout":"{\\"password\\":\\"fake-sum-nest-88\\"}"}';

    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-esc',
                name: 'Bash',
                input: escapedInput,
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              {
                type: 'tool_result',
                tool_use_id: 'tu-esc',
                is_error: false,
                content: nestedResult,
              },
            ],
          },
        },
        {
          type: 'result',
          subtype: 'success',
          result: rawSummary,
          permission_denials: [
            {
              tool_name: 'Bash',
              tool_use_id: 'tu-esc',
              tool_input: escapedInput,
            },
          ],
        },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    const [, rawTrace] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    const refusalLog = h.logger.warn.mock.calls.find(
      (call) =>
        call[0] ===
        '[cron-scheduler] tool call refused under bypassPermissions',
    )?.[1] as { input?: string };
    const storedFailSummary = h.runs.markFailed.mock.calls[0][4] as string;

    for (const secret of [
      'fake-curl-esc-11',
      'fake-bash-esc-22',
      'fake-multi-33',
      'fake-res-nest-44',
      'two words',
    ]) {
      expect(rawTrace).not.toContain(secret);
    }
    for (const secret of [
      'fake-curl-esc-11',
      'fake-bash-esc-22',
      'fake-multi-33',
      'two words',
    ]) {
      expect(refusalLog?.input).not.toContain(secret);
    }
    for (const secret of [
      'fake-sum-curl-55',
      'fake-sum-bash-66',
      'fake-sum-77',
      'fake-sum-nest-88',
      'two words',
    ]) {
      expect(storedFailSummary).not.toContain(secret);
    }
    expect(storedFailSummary).toContain('DB_PASSWORD="***redacted***"');
  });

  it('keeps both refusal text, missingOutputs and full redacted summary when requiredOutputs are missing', async () => {
    const h = makeHarness(null);
    const root = await mkdtemp(join(tmpdir(), 'cron-refusal-output-'));
    const longSummary =
      'A'.repeat(700) + ' stopped because Bearer fake-tok-delta-55 failed';
    try {
      h.internalQuery.execute.mockResolvedValue(
        handleOf(refusalMessages({ result: longSummary })),
      );

      await h.runner.run(
        {
          ...promptJob(),
          workspaceRoot: root,
          requiredOutputs: [{ kind: 'file', path: 'report' }],
        },
        1_700_000_000_000,
      );

      expect(h.runs.markFailed).toHaveBeenCalledTimes(1);
      const [, message, , missingOutputs, summary] =
        h.runs.markFailed.mock.calls[0];
      expect(message).toContain('run stopped early');
      expect(message).toContain('Permission to use Bash');
      expect(message).toContain('missing required outputs: report');
      expect(missingOutputs).toEqual(['report']);
      expect(summary).toHaveLength(
        ('A'.repeat(700) + ' stopped because Bearer ***redacted*** failed')
          .length,
      );
      expect(summary).not.toContain('fake-tok-delta-55');
      expect(summary).toContain('***redacted***');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('redacts and caps stored summaries on both succeeded and stopped-early runs', async () => {
    const raw =
      'Authorization: Bearer fake-bearer-11\nsk-ant-fake000001\n' +
      'x'.repeat(STORED_SUMMARY_CAP + 500);

    const hOk = makeHarness(null);
    hOk.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: raw }]),
    );
    await hOk.runner.run(promptJob(), 1_700_000_000_000);
    const okSummary = hOk.runs.markSucceeded.mock.calls[0][1] as string;
    expect(okSummary).toHaveLength(STORED_SUMMARY_CAP);
    expect(okSummary).not.toContain('fake-bearer-11');
    expect(okSummary).not.toContain('sk-ant-fake000001');
    expect(okSummary).toContain('***redacted***');

    const hFail = makeHarness(null);
    hFail.internalQuery.execute.mockResolvedValue(
      handleOf(refusalMessages({ result: raw })),
    );
    await hFail.runner.run(promptJob(), 1_700_000_000_000);
    const failSummary = hFail.runs.markFailed.mock.calls[0][4] as string;
    expect(failSummary).toHaveLength(STORED_SUMMARY_CAP);
    expect(failSummary).not.toContain('fake-bearer-11');
    expect(failSummary).not.toContain('sk-ant-fake000001');
    expect(failSummary).toContain('***redacted***');
  });

  it('keeps an aborted run skipped even after a refusal occurred', async () => {
    const h = makeHarness(null);
    const caller = new AbortController();
    h.internalQuery.execute.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'system',
          subtype: 'permission_denied',
          tool_name: 'Bash',
          tool_use_id: 'tu-1',
          message: REJECTION,
        };
        caller.abort();
        yield { type: 'result', subtype: 'success', result: 'done' };
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    });

    await h.runner.run(promptJob(), 1_700_000_000_000, {
      signal: caller.signal,
    });

    expect(h.runs.markSkipped).toHaveBeenCalledWith(
      RUN_ID,
      'aborted',
      undefined,
      'caller-signal',
    );
    expect(h.runs.markFailed).not.toHaveBeenCalled();
  });

  it('persists the tool trace even when the stream throws', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue({
      stream: (async function* () {
        yield {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-throw',
                name: 'Read',
                input: { file: 'a.ts' },
              },
            ],
          },
        };
        throw new Error('stream failed');
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    });

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.setToolTrace).toHaveBeenCalledTimes(1);
    const [, rawTrace] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    expect(JSON.parse(rawTrace)).toEqual([
      { tool: 'Read', toolUseId: 'tu-throw', input: '{"file":"a.ts"}' },
    ]);
    expect(h.runs.markFailed).toHaveBeenCalledWith(RUN_ID, 'stream failed');
  });

  it('logs a throwing setToolTrace without changing the run verdict', async () => {
    const h = makeHarness(null);
    h.runs.setToolTrace.mockImplementation(() => {
      throw new Error('disk full');
    });
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'assistant',
          message: {
            content: [
              { type: 'tool_use', id: 'tu-1', name: 'Read', input: {} },
            ],
          },
        },
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
    expect(h.logWithContext).toHaveBeenCalledWith(
      'warn',
      '[cron-scheduler] could not record the run tool trace',
      expect.objectContaining({
        metadata: { jobId: JOB_ID, runId: RUN_ID },
      }),
    );
  });

  it('a successful run without refusals still succeeds, with its trace', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        {
          type: 'assistant',
          message: {
            content: [
              {
                type: 'tool_use',
                id: 'tu-2',
                name: 'Read',
                input: { file: 'a' },
              },
            ],
          },
        },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'tu-2', content: 'contents' },
            ],
          },
        },
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
    const [, raw] = h.runs.setToolTrace.mock.calls[0] as [unknown, string];
    expect(JSON.parse(raw)).toEqual([
      {
        tool: 'Read',
        toolUseId: 'tu-2',
        input: '{"file":"a"}',
        result: 'contents',
      },
    ]);
  });
});

describe('JobRunner prompt jobs — connectors opt-in and MCP warning', () => {
  function handleOf(messages: readonly unknown[]) {
    return {
      stream: (async function* () {
        for (const message of messages) yield message;
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    };
  }

  function promptJob(): ScheduledJob {
    return {
      ...drainJob(),
      prompt: 'Summarise the repo',
      workspaceRoot: '/ws/a',
    };
  }

  function gatewayOf(
    statuses: McpGatewayServerStatus[] | (() => never),
  ): IMcpGateway & { status: jest.Mock } {
    return {
      registerHostToolNames: jest.fn(),
      isGatewayTool: jest.fn(() => false),
      listTools: jest.fn(async () => []),
      callTool: jest.fn(),
      status: jest.fn(
        typeof statuses === 'function' ? statuses : () => statuses,
      ),
      onToolsChanged: jest.fn(() => ({ dispose: jest.fn() })),
      refresh: jest.fn(async () => undefined),
      dispose: jest.fn(),
    };
  }

  const init = (servers: unknown[]) => ({
    type: 'system',
    subtype: 'init',
    session_id: 'sess-1',
    mcp_servers: servers,
  });

  it('opts the one-shot run in to connectors', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: 'done' }]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.internalQuery.execute.mock.calls[0][0].includeConnectors).toBe(
      true,
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('names a needs-auth init server and a cold-start pending gateway server', async () => {
    const gateway = gatewayOf([
      {
        key: 'https://ok.example/mcp',
        display: 'ok-server',
        status: 'connected',
      },
      {
        key: 'https://slow.example/mcp',
        display: 'slow-server',
        status: 'pending',
        detail: 'tools/list timed out after 12s',
      },
    ]);
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        init([
          { name: 'ptah', status: 'connected' },
          { name: 'off-server', status: 'disabled' },
          { name: 'linear', status: 'needs-auth' },
        ]),
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(gateway.status).toHaveBeenCalledWith({
      kind: 'internal-query',
      capability: 'privileged',
      includeConnectors: true,
      workspaceRoot: '/ws/a',
    });
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'done\n[warning] MCP unavailable: linear(needs-auth), ' +
        'slow-server(pending: tools/list timed out after 12s)',
    );
    expect(h.runs.markFailed).not.toHaveBeenCalled();
    expect(h.runs.markSkipped).not.toHaveBeenCalled();
  });

  it('carries the failed init server error as detail and dedups by name', async () => {
    const gateway = gatewayOf([
      { key: 'k', display: 'broken', status: 'failed', detail: 'gateway copy' },
    ]);
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        init([{ name: 'broken', status: 'failed', error: 'spawn ENOENT' }]),
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'done\n[warning] MCP unavailable: broken(failed: spawn ENOENT)',
    );
  });

  it('keeps the full base summary and caps only the warning at 300 characters', async () => {
    const gateway = gatewayOf(
      Array.from({ length: 40 }, (_, i) => ({
        key: `k${i}`,
        display: `server-${i}`,
        status: 'failed' as const,
        detail: 'connection refused',
      })),
    );
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        { type: 'result', subtype: 'success', result: 'x'.repeat(900) },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    // Issue #1687: the summary is stored in full; the MCP warning keeps its
    // own 300-character budget so a long server list cannot bloat the row.
    const summary = h.runs.markSucceeded.mock.calls[0][1] as string;
    expect(summary.slice(0, 900)).toBe('x'.repeat(900));
    const warning = summary.slice(900);
    expect(warning.startsWith('\n[warning] MCP unavailable: server-0(')).toBe(
      true,
    );
    expect(warning).toHaveLength(300);
    expect(summary).toHaveLength(1200);
  });

  it('leaves the summary unchanged when every server is connected', async () => {
    const gateway = gatewayOf([
      { key: 'k', display: 'ok-server', status: 'connected' },
    ]);
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        init([{ name: 'ptah', status: 'connected' }]),
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('a throwing gateway status is logged and keeps the run succeeded', async () => {
    const statusError = new Error('cache unavailable');
    const gateway = gatewayOf(() => {
      throw statusError;
    });
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'success', result: 'done' }]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
    expect(h.logWithContext).toHaveBeenCalledWith(
      'warn',
      '[cron-scheduler] could not read MCP gateway status',
      { error: statusError, metadata: { jobId: JOB_ID, runId: RUN_ID } },
    );
  });

  it('M8: appends the MCP warning to a failed run and keeps it failed', async () => {
    const gateway = gatewayOf([
      {
        key: 'https://slow.example/mcp',
        display: 'slow-server',
        status: 'pending',
        detail: 'tools/list timed out after 12s',
      },
    ]);
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        init([{ name: 'linear', status: 'needs-auth' }]),
        { type: 'result', subtype: 'error_max_turns' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'SDK reported error_max_turns\n[warning] MCP unavailable: ' +
        'linear(needs-auth), slow-server(pending: tools/list timed out after 12s)',
    );
    expect(h.runs.markSucceeded).not.toHaveBeenCalled();
    expect(h.runs.markSkipped).not.toHaveBeenCalled();
    const logged = h.logWithContext.mock.calls.find(
      ([, message]) => message === '[cron-scheduler] run failed',
    );
    expect((logged?.[2] as { error: Error }).error.cause).toEqual(
      new Error('SDK reported error_max_turns'),
    );
  });

  it('M8: a failed run with every server connected keeps its own message', async () => {
    const h = makeHarness(
      null,
      gatewayOf([{ key: 'k', display: 'ok-server', status: 'connected' }]),
    );
    h.internalQuery.execute.mockResolvedValue(
      handleOf([{ type: 'result', subtype: 'error_during_execution' }]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.runs.markFailed).toHaveBeenCalledWith(
      RUN_ID,
      'SDK reported error_during_execution',
    );
  });

  it('M8: an aborted run that throws stays skipped', async () => {
    const h = makeHarness(
      null,
      gatewayOf([{ key: 'k', display: 'down', status: 'failed' }]),
    );
    const caller = new AbortController();
    h.internalQuery.execute.mockResolvedValue({
      stream: {
        [Symbol.asyncIterator]: () => ({
          next: async () => {
            caller.abort();
            throw new Error('stream torn down');
          },
        }),
      },
      close: jest.fn(),
      abort: jest.fn(),
    });

    await h.runner.run(promptJob(), 1_700_000_000_000, {
      signal: caller.signal,
    });

    expect(h.runs.markSkipped).toHaveBeenCalledWith(
      RUN_ID,
      'aborted',
      undefined,
      'caller-signal',
    );
    expect(h.runs.markFailed).not.toHaveBeenCalled();
  });

  it('M8: redacts URL queries, tokens and header values in the warning', async () => {
    const gateway = gatewayOf([
      {
        key: 'k',
        display: 'hosted',
        status: 'failed',
        detail: 'HTTP 401 from https://mcp.example/v1?api_key=GW-SECRET-1',
      },
    ]);
    const h = makeHarness(null, gateway);
    h.internalQuery.execute.mockResolvedValue(
      handleOf([
        init([
          {
            name: 'broken',
            status: 'failed',
            error:
              'connect https://user:pw-SECRET-2@srv.example/mcp?token=SECRET-3 ' +
              'failed; Authorization: Token SECRET-4',
          },
        ]),
        { type: 'result', subtype: 'success', result: 'done' },
      ]),
    );

    await h.runner.run(promptJob(), 1_700_000_000_000);

    const summary = h.runs.markSucceeded.mock.calls[0][1] as string;
    for (const secret of ['GW-SECRET-1', 'SECRET-2', 'SECRET-3', 'SECRET-4']) {
      expect(summary).not.toContain(secret);
    }
    expect(summary).toContain('https://srv.example/mcp?***redacted***');
    expect(summary).toContain('https://mcp.example/v1?***redacted***');
  });
});

describe('JobRunner prompt jobs — cron.defaultModel and routing-rule model cap (B6b)', () => {
  function successHandle(result = 'done') {
    return {
      stream: (async function* () {
        yield { type: 'result', subtype: 'success', result };
      })(),
      close: jest.fn(),
      abort: jest.fn(),
    };
  }

  function settingsWith(defaultModel: unknown): IWorkspaceProvider {
    return {
      getConfiguration: jest.fn((section: string, key: string) =>
        section === 'ptah' && key === 'cron.defaultModel'
          ? defaultModel
          : undefined,
      ),
    } as unknown as IWorkspaceProvider;
  }

  function promptJob(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
    return {
      ...drainJob(),
      prompt: 'Summarise the repo',
      workspaceRoot: '/ws/a',
      ...overrides,
    };
  }

  it('uses cron.defaultModel when job.model is unset', async () => {
    const settings = settingsWith('claude-sonnet-4-6');
    const h = makeHarness(null, undefined, settings, null);
    h.workspaceLlm.resolveForPath.mockResolvedValue({
      providerId: 'anthropic',
      model: 'claude-sonnet-4-6',
      auth: { env: { ANTHROPIC_API_KEY: 'k' } },
    });
    h.internalQuery.execute.mockResolvedValue(successHandle());

    await h.runner.run(promptJob({ model: null }), 1_700_000_000_000);

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a', {
      requestedModel: 'claude-sonnet-4-6',
    });
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-sonnet-4-6',
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('gives job.model precedence over cron.defaultModel and workspace default', async () => {
    const settings = settingsWith('claude-haiku-4-5');
    const h = makeHarness(null, undefined, settings, null);
    h.workspaceLlm.resolveForPath.mockResolvedValue({
      providerId: 'anthropic',
      model: 'claude-sonnet-4-6',
      auth: { env: { ANTHROPIC_API_KEY: 'k' } },
    });
    h.internalQuery.execute.mockResolvedValue(successHandle());

    await h.runner.run(
      promptJob({ model: 'claude-sonnet-4-6' }),
      1_700_000_000_000,
    );

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a', {
      requestedModel: 'claude-sonnet-4-6',
    });
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-sonnet-4-6',
    );
  });

  it('falls back to workspace default when cron.defaultModel is empty or whitespace', async () => {
    const settings = settingsWith('   ');
    const h = makeHarness(null, undefined, settings, null);
    h.internalQuery.execute.mockResolvedValue(successHandle());

    await h.runner.run(promptJob({ model: null }), 1_700_000_000_000);

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a');
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe('glm-5.3');
  });

  it('keeps job.providerId resolution unchanged and does not apply cron.defaultModel to it', async () => {
    const settings = settingsWith('claude-haiku-4-5');
    const h = makeHarness(null, undefined, settings, null);
    h.internalQuery.execute.mockResolvedValue(successHandle());

    await h.runner.run(
      promptJob({ providerId: 'z-ai', model: null }),
      1_700_000_000_000,
    );

    expect(h.workspaceLlm.resolveForProvider).toHaveBeenCalledWith(
      'z-ai',
      '/ws/a',
      undefined,
    );
    expect(h.workspaceLlm.resolveForPath).not.toHaveBeenCalled();
  });

  it('degrades to workspace default when reading cron.defaultModel throws', async () => {
    const settings = {
      getConfiguration: jest.fn(() => {
        throw new Error('settings store locked');
      }),
    } as unknown as IWorkspaceProvider;
    const h = makeHarness(null, undefined, settings, null);
    h.internalQuery.execute.mockResolvedValue(successHandle());

    await h.runner.run(promptJob({ model: null }), 1_700_000_000_000);

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a');
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] could not read cron.defaultModel setting',
      { error: 'settings store locked' },
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('clamps an opus model to the sonnet alias via modelCap, re-resolves concrete id, logs, and notes it in the run summary', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => ({ model: 'sonnet', capped: true })),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForPath.mockImplementation(
      async (_root: string | undefined, opts?: { requestedModel?: string }) =>
        opts?.requestedModel === 'sonnet'
          ? {
              providerId: 'anthropic',
              model: 'claude-sonnet-4-6',
              auth: { env: { ANTHROPIC_API_KEY: 'sonnet-key' } },
            }
          : {
              providerId: 'anthropic',
              model: 'claude-opus-4-6',
              auth: { env: { ANTHROPIC_API_KEY: 'opus-key' } },
            },
    );
    h.internalQuery.execute.mockResolvedValue(successHandle('PASS: all good'));

    await h.runner.run(
      promptJob({
        model: 'claude-opus-4-6',
        requiredOutputs: [{ kind: 'verdict', marker: 'PASS' }],
      }),
      1_700_000_000_000,
    );

    expect(modelCap.capModel).toHaveBeenCalledWith('claude-opus-4-6', '/ws/a');
    expect(h.workspaceLlm.resolveForPath).toHaveBeenNthCalledWith(1, '/ws/a', {
      requestedModel: 'claude-opus-4-6',
    });
    expect(h.workspaceLlm.resolveForPath).toHaveBeenNthCalledWith(2, '/ws/a', {
      requestedModel: 'sonnet',
    });
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-sonnet-4-6',
    );
    expect(h.internalQuery.execute.mock.calls[0][0].auth).toEqual({
      env: { ANTHROPIC_API_KEY: 'sonnet-key' },
    });
    expect(h.logger.info).toHaveBeenCalledWith(
      '[cron-scheduler] cron model capped by routing rules',
      {
        jobId: JOB_ID,
        runId: RUN_ID,
        originalModel: 'claude-opus-4-6',
        cappedAlias: 'sonnet',
        resolvedModel: 'claude-sonnet-4-6',
      },
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'PASS: all good\n[model-cap] capped claude-opus-4-6 -> claude-sonnet-4-6 (sonnet)',
    );
  });

  it('re-resolves through resolveForProvider when a provider-pinned job is capped', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => ({ model: 'sonnet', capped: true })),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForProvider.mockImplementation(
      async (
        providerId: string,
        _root: string | undefined,
        requestedModel?: string,
      ) =>
        requestedModel === 'sonnet'
          ? {
              providerId,
              model: 'provider-sonnet',
              auth: { env: { ANTHROPIC_AUTH_TOKEN: 'pinned-sonnet' } },
            }
          : {
              providerId,
              model: 'claude-opus-4-6',
              auth: { env: { ANTHROPIC_AUTH_TOKEN: 'pinned-opus' } },
            },
    );
    h.internalQuery.execute.mockResolvedValue(successHandle('ok'));

    await h.runner.run(
      promptJob({ providerId: 'openrouter', model: 'claude-opus-4-6' }),
      1_700_000_000_000,
    );

    expect(h.workspaceLlm.resolveForProvider).toHaveBeenNthCalledWith(
      1,
      'openrouter',
      '/ws/a',
      'claude-opus-4-6',
    );
    expect(h.workspaceLlm.resolveForProvider).toHaveBeenNthCalledWith(
      2,
      'openrouter',
      '/ws/a',
      'sonnet',
    );
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'provider-sonnet',
    );
  });

  it('S1: uses capped snapshot model and auth without [model-cap] note when re-resolution maps to the same concrete model', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => ({ model: 'sonnet', capped: true })),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForPath
      .mockResolvedValueOnce({
        providerId: 'openrouter',
        model: 'claude-opus-4-6',
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'or-key-1' } },
      })
      .mockResolvedValueOnce({
        providerId: 'openrouter',
        model: 'claude-opus-4-6',
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'or-key-2' } },
      });
    h.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-opus-4-6',
    );
    expect(h.internalQuery.execute.mock.calls[0][0].auth).toEqual({
      env: { ANTHROPIC_AUTH_TOKEN: 'or-key-2' },
    });
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('S1: keeps original model, warns, and omits [model-cap] note when capped alias re-resolution throws or returns undefined', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => ({ model: 'sonnet', capped: true })),
    };

    // Case 1: re-resolution throws
    const hThrow = makeHarness(null, undefined, null, modelCap);
    hThrow.workspaceLlm.resolveForPath
      .mockResolvedValueOnce({
        providerId: 'openrouter',
        model: 'claude-opus-4-6',
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'or-key' } },
      })
      .mockRejectedValueOnce(new Error('provider lookup failed'));
    hThrow.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await hThrow.runner.run(promptJob(), 1_700_000_000_000);

    expect(hThrow.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-opus-4-6',
    );
    expect(hThrow.internalQuery.execute.mock.calls[0][0].auth).toEqual({
      env: { ANTHROPIC_AUTH_TOKEN: 'or-key' },
    });
    expect(hThrow.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] failed to re-resolve capped model alias; keeping original model',
      expect.objectContaining({
        originalModel: 'claude-opus-4-6',
        cappedAlias: 'sonnet',
        error: 'provider lookup failed',
      }),
    );
    expect(hThrow.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');

    // Case 2: re-resolution returns undefined
    const hUndef = makeHarness(null, undefined, null, modelCap);
    hUndef.workspaceLlm.resolveForProvider
      .mockResolvedValueOnce({
        providerId: 'openrouter',
        model: 'claude-opus-4-6',
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'or-key' } },
      })
      .mockResolvedValueOnce(undefined);
    hUndef.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await hUndef.runner.run(
      promptJob({ providerId: 'openrouter', model: 'claude-opus-4-6' }),
      1_700_000_000_000,
    );

    expect(hUndef.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-opus-4-6',
    );
    expect(hUndef.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] could not re-resolve capped model alias; keeping original model',
      expect.objectContaining({
        originalModel: 'claude-opus-4-6',
        cappedAlias: 'sonnet',
      }),
    );
    expect(hUndef.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('S1: uses a bare alias only when the resolver itself returns it in the capped snapshot', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => ({ model: 'sonnet', capped: true })),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForPath
      .mockResolvedValueOnce({
        providerId: 'anthropic',
        model: 'claude-opus-4-6',
        auth: { env: { ANTHROPIC_API_KEY: 'opus-key' } },
      })
      .mockResolvedValueOnce({
        providerId: 'anthropic',
        model: 'sonnet',
        auth: { env: { ANTHROPIC_API_KEY: 'sonnet-key' } },
      });
    h.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe('sonnet');
    expect(h.internalQuery.execute.mock.calls[0][0].auth).toEqual({
      env: { ANTHROPIC_API_KEY: 'sonnet-key' },
    });
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(
      RUN_ID,
      'done\n[model-cap] capped claude-opus-4-6 -> sonnet',
    );
  });

  it('does not re-resolve or annotate summary when modelCap leaves model uncapped', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async (model: string) => ({ model, capped: false })),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForPath.mockResolvedValue({
      providerId: 'anthropic',
      model: 'claude-haiku-4-5',
      auth: { env: { ANTHROPIC_API_KEY: 'k' } },
    });
    h.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(modelCap.capModel).toHaveBeenCalledWith('claude-haiku-4-5', '/ws/a');
    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledTimes(1);
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-haiku-4-5',
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('leaves the resolved model uncapped and warns when modelCap throws', async () => {
    const modelCap: ScheduledModelCapPort = {
      capModel: jest.fn(async () => {
        throw new Error('cap read failed');
      }),
    };
    const h = makeHarness(null, undefined, null, modelCap);
    h.workspaceLlm.resolveForPath.mockResolvedValue({
      providerId: 'anthropic',
      model: 'claude-opus-4-6',
      auth: { env: { ANTHROPIC_API_KEY: 'k' } },
    });
    h.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.logger.warn).toHaveBeenCalledWith(
      '[cron-scheduler] model cap check failed',
      {
        jobId: JOB_ID,
        runId: RUN_ID,
        model: 'claude-opus-4-6',
        error: 'cap read failed',
      },
    );
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe(
      'claude-opus-4-6',
    );
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });

  it('keeps no-optional-deps behavior unchanged for CLI hosts', async () => {
    const h = makeHarness(null);
    h.internalQuery.execute.mockResolvedValue(successHandle('done'));

    await h.runner.run(promptJob(), 1_700_000_000_000);

    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledTimes(1);
    expect(h.workspaceLlm.resolveForPath).toHaveBeenCalledWith('/ws/a');
    expect(h.internalQuery.execute.mock.calls[0][0].model).toBe('glm-5.3');
    expect(h.runs.markSucceeded).toHaveBeenCalledWith(RUN_ID, 'done');
  });
});
