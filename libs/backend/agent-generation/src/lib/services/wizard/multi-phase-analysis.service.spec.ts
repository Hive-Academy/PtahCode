/**
 * MultiPhaseAnalysisService Tests
 *
 * Drives the analysis pipeline with fake SDK streams against the real
 * `AnalysisStorageService` over an in-memory file system, so every assertion
 * about the manifest is an assertion about what is on disk.
 *
 * Covers:
 * - success with an agent-written file
 * - success where the file is created from the complete captured text
 * - no result / error result / timeout => failed with an error, diagnostic
 *   text kept, never `completed`
 * - user pause => `paused`, active phase back to `pending`, slug kept
 * - resume skips completed phases, restarts a stale `running` phase, keeps
 *   the runId, never deletes
 * - a phase file left by an earlier run never satisfies the resumed phase:
 *   fresh text replaces it, and no text at all fails the phase
 * - resume without a resumable manifest falls back to a fresh run
 * - text capture ignores the throttled UI emitter
 */

import 'reflect-metadata';
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from '@jest/globals';
import { join, resolve, sep } from 'path';
import { createHash } from 'crypto';

jest.mock('@ptah-extension/vscode-core', () => ({
  Logger: class {},
  TOKENS: {
    LOGGER: Symbol.for('Logger'),
    WEBVIEW_MANAGER: Symbol.for('WebviewManager'),
  },
}));

jest.mock('@ptah-extension/settings-core', () => ({
  SETTINGS_TOKENS: { MODEL_SETTINGS: Symbol.for('ModelSettings') },
}));

jest.mock('@ptah-extension/agent-sdk', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/agent-sdk')>(
    '@ptah-extension/agent-sdk',
  ),
  SDK_TOKENS: {
    SDK_INTERNAL_QUERY_SERVICE: Symbol.for('InternalQueryService'),
    SDK_BACKGROUND_MODEL_RUNNER: Symbol.for('BackgroundModelRunner'),
  },
  // Drains the stream like the real processor and emits a throttled UI text
  // delta that MUST NOT reach any persisted phase file.
  SdkStreamProcessor: class {
    constructor(
      private readonly config: {
        emitter: { emit: (event: unknown) => void };
      },
    ) {}
    async process(stream: AsyncIterable<unknown>): Promise<unknown> {
      this.config.emitter.emit({
        kind: 'text',
        content: 'UI-ONLY-DELTA',
        timestamp: Date.now(),
      });
      for await (const _message of stream) {
        /* drain */
      }
      return { structuredOutput: null };
    }
  },
  discoverPluginSkills: jest.fn(() => []),
  formatSkillsForPrompt: jest.fn(() => ''),
  isSystemInit: (message: SdkMessage) =>
    message['type'] === 'system' && message['subtype'] === 'init',
}));

import { FileType, type FileStat } from '@ptah-extension/platform-core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  createMockFileSystemProvider,
  type MockFileSystemProvider,
} from '@ptah-extension/platform-core/testing';
import {
  BackgroundEligibilityService,
  BackgroundModelRouter,
  BackgroundNativeRunnerRegistry,
  BackgroundRunError,
  type BackgroundRunTarget,
  type IBackgroundModelRunner,
  type IBackgroundNativeRunner,
  type IWorkspaceLlmResolver,
} from '@ptah-extension/agent-sdk';
import { AnalysisStorageService } from '../analysis-storage.service';
import { AnalysisClaudeMdLinker } from '../analysis-claude-md-linker';
import { computeWorkspaceFingerprint } from '../analysis-fingerprint';
import {
  buildPhase1Prompts,
  PHASE_1_REQUIRED_SECTIONS,
  PHASE_2_REQUIRED_SECTIONS,
  PHASE_3_REQUIRED_SECTIONS,
  PHASE_4_REQUIRED_SECTIONS,
} from './multi-phase-prompts';
import {
  MultiPhaseAnalysisService,
  canonicalizePhaseHeading,
  PER_PHASE_TIMEOUT_MS,
  PHASE_MAX_AGENT_TURNS,
  DEFAULT_MAX_AGENT_TURNS,
  SUBSTANTIAL_PHASE_FILE_MIN_BYTES,
} from './multi-phase-analysis.service';
import {
  PHASE_CONFIGS,
  type MultiPhaseManifest,
  type MultiPhaseManifestV3,
  type MultiPhaseManifestV4,
} from '../../types/multi-phase.types';

const WORKSPACE = resolve('/ws/demo');
const SLUG_DIR = join(WORKSPACE, '.ptah', 'analysis', 'demo');
const FILES = PHASE_CONFIGS.map((c) => c.file);
const REQUIRED_SECTIONS = [
  PHASE_1_REQUIRED_SECTIONS,
  PHASE_2_REQUIRED_SECTIONS,
  PHASE_3_REQUIRED_SECTIONS,
  PHASE_4_REQUIRED_SECTIONS,
];
const nativeDocument = (phaseIndex: number, eol = '\n') =>
  REQUIRED_SECTIONS[phaseIndex]
    .map((heading) => `### ${heading}${eol}Evidence.${eol}`)
    .join(eol);

type SdkMessage = Record<string, unknown>;
type Scenario = (signal: AbortSignal) => AsyncIterable<SdkMessage>;

const assistant = (text: string): SdkMessage => ({
  type: 'assistant',
  session_id: 'sdk-session-default',
  message: { content: [{ type: 'text', text }] },
});
const success = (result?: string): SdkMessage => ({
  type: 'result',
  session_id: 'sdk-session-default',
  subtype: 'success',
  result,
  num_turns: 1,
  total_cost_usd: 0,
  usage: { input_tokens: 0, output_tokens: 0 },
});
const errorResult = (): SdkMessage => ({
  type: 'result',
  session_id: 'sdk-session-default',
  subtype: 'error_during_execution',
  errors: ['model exploded'],
});
const maxTurnsResult = (): SdkMessage => ({
  type: 'result',
  session_id: 'sdk-session-default',
  subtype: 'error_max_turns',
  errors: ['maximum turns exceeded'],
});
const QUOTA_TEXT =
  "You've hit your weekly limit · resets Dec 4, 3pm (Africa/Cairo) · out of usage credits";
const quotaAssistant = (error?: string): SdkMessage => ({
  type: 'assistant',
  session_id: 'sdk-session-default',
  ...(error ? { error } : {}),
  message: { content: [{ type: 'text', text: QUOTA_TEXT }] },
});
const quotaResult = (fields: SdkMessage): SdkMessage => ({
  type: 'result',
  session_id: 'sdk-session-default',
  result: QUOTA_TEXT,
  num_turns: 1,
  total_cost_usd: 0,
  usage: { input_tokens: 0, output_tokens: 0 },
  ...fields,
});

function abortError(reason: unknown): Error {
  const error = new Error(`aborted: ${String(reason)}`);
  error.name = 'AbortError';
  return error;
}

/** Yields the given messages, running `sideEffect` before the result. */
function streamOf(
  messages: SdkMessage[],
  sideEffect?: () => Promise<void> | void,
): Scenario {
  return async function* () {
    for (const message of messages) {
      if (message['type'] === 'result' && sideEffect) await sideEffect();
      yield message;
    }
  };
}

/** Yields the given messages, then rejects like a broken SDK stream. */
function throwingStream(messages: SdkMessage[]): Scenario {
  return async function* () {
    for (const message of messages) yield message;
    throw new Error('stream broke');
  };
}

/** Yields partial text, then hangs until the phase signal aborts. */
function hangingStream(
  afterPartial?: () => void,
  messages: SdkMessage[] = [assistant('partial output')],
): Scenario {
  return async function* (signal: AbortSignal) {
    for (const message of messages) yield message;
    afterPartial?.();
    await new Promise<never>((_, reject) => {
      if (signal.aborted) {
        reject(abortError(signal.reason));
        return;
      }
      signal.addEventListener(
        'abort',
        () => reject(abortError(signal.reason)),
        {
          once: true,
        },
      );
    });
  };
}

describe('MultiPhaseAnalysisService', () => {
  let fs: MockFileSystemProvider;
  let storage: AnalysisStorageService;
  let service: MultiPhaseAnalysisService;
  let scenarios: Scenario[];
  let execute: jest.Mock<
    (config: {
      abortController: AbortController;
      maxTurns?: number;
    }) => Promise<{
      stream: AsyncIterable<SdkMessage>;
      close: () => void;
      abort: () => void;
    }>
  >;
  let closeFn: jest.Mock;
  let broadcastMessage: jest.Mock;
  let resolveLlm: jest.Mock<IWorkspaceLlmResolver['resolveForPath']>;
  let resolveSetup: jest.Mock<IWorkspaceLlmResolver['resolveSetup']>;
  let runWithResolution: jest.Mock<IBackgroundModelRunner['runWithResolution']>;
  const SNAPSHOT_AUTH = { env: { ANTHROPIC_AUTH_TOKEN: 'ws-key' } };
  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };

  /** Scenario whose agent writes the expected phase file itself. */
  const agentWritesFile = (file: string, text = 'agent wrote'): Scenario =>
    streamOf([assistant(text), success(text)], () =>
      storage.writePhaseFile(SLUG_DIR, file, `# ${file}\n${text}`),
    );

  async function readManifest(): Promise<MultiPhaseManifest> {
    return JSON.parse(
      await fs.readFile(join(SLUG_DIR, 'manifest.json')),
    ) as MultiPhaseManifest;
  }

  function manifestWrites(): MultiPhaseManifest[] {
    return fs.writeFileExclusive.mock.calls
      .filter(([path]) => /\.manifest\.json\.[^.]+\.tmp$/.test(path))
      .map(([, content]) => JSON.parse(String(content)) as MultiPhaseManifest);
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    fs = createMockFileSystemProvider();
    // The mock's lstat calls `stat`; keep the entry type when a test replaces it.
    const entryStat = fs.stat.getMockImplementation();
    if (entryStat) fs.lstat.mockImplementation(entryStat);
    await fs.createDirectory(WORKSPACE);
    storage = new AnalysisStorageService(logger as never, fs);
    scenarios = [];
    closeFn = jest.fn();
    execute = jest.fn(
      async (config: {
        abortController: AbortController;
        maxTurns?: number;
      }) => {
        const scenario = scenarios.shift();
        if (!scenario) throw new Error('No scenario left for execute()');
        return {
          stream: scenario(config.abortController.signal),
          close: closeFn,
          abort: jest.fn(),
        };
      },
    );
    broadcastMessage = jest.fn();
    resolveLlm = jest.fn<IWorkspaceLlmResolver['resolveForPath']>(async () => ({
      providerId: 'z-ai',
      model: 'snapshot-model',
      auth: SNAPSHOT_AUTH,
    }));
    resolveSetup = jest.fn<IWorkspaceLlmResolver['resolveSetup']>(async () => ({
      kind: 'set',
      snapshot: {
        providerId: 'z-ai',
        model: 'snapshot-model',
        auth: SNAPSHOT_AUTH,
      },
    }));
    runWithResolution = jest.fn<IBackgroundModelRunner['runWithResolution']>();
    service = new MultiPhaseAnalysisService(
      logger as never,
      { broadcastMessage } as never,
      { execute } as never,
      storage,
      {
        resolveForPath: resolveLlm,
        resolveSetup,
      } as never,
      fs,
      new AnalysisClaudeMdLinker(storage, fs, logger as never),
      {
        runWithResolution,
        run: jest.fn(),
        runResolved: jest.fn(),
      } as IBackgroundModelRunner,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  describe('native Setup', () => {
    const target = Object.freeze({
      runtime: 'codex-app-server',
      providerId: 'openai-codex',
      model: 'test-model',
      modelSource: 'pinned',
      authSource: 'pinned',
      scope: 'mainAgent',
    } satisfies BackgroundRunTarget);
    const options = {
      setupLaunch: { kind: 'native', target } as const,
      mcpServerRunning: true,
    };

    function nativeResult(text: string, jobId: string) {
      return {
        text,
        jobId,
        target,
        providerId: target.providerId,
        model: target.model,
        runtime: target.runtime,
        modelConfirmation: 'exact' as const,
        toolCalls: [],
      };
    }

    function attachNativeRunner(
      runtime: IBackgroundNativeRunner['kind'],
      answer: (jobIndex: number) => string,
      mcpAvailable = true,
    ) {
      const prompts = jest.fn<(prompt: string) => void>();
      const jobIds: string[] = [];
      const release = jest.fn(async () => undefined);
      const registry = new BackgroundNativeRunnerRegistry(logger);
      const runtimeTarget = Object.freeze({
        ...target,
        runtime,
        providerId:
          runtime === 'codex-app-server' ? 'openai-codex' : 'kimi-cli',
      });
      const run = jest.fn<IBackgroundNativeRunner['run']>(
        async (request, resolved, owner) => {
          expect(resolved).toBe(runtimeTarget);
          expect(request.ptahMcp).toBe('required');
          const phaseIndex = jobIds.push(owner.jobId) - 1;
          if (!mcpAvailable) {
            throw owner.classify({
              cause: 'unreachable',
              stage: 'acquire',
              code: 'ptah-mcp-unavailable',
            });
          }
          owner.addCloser(release);

          let outputBytes = 0;
          const submit = (prompt: string) => {
            prompts(prompt);
            const text = answer(phaseIndex);
            outputBytes += Buffer.byteLength(text, 'utf8');
            if (outputBytes > 1024 * 1024) {
              throw owner.classify({ cause: 'bad-output', stage: 'turn' });
            }
            return text;
          };

          let text = submit(request.prompt);
          if (
            !request.validateText?.(text).ok &&
            request.maxCorrections === 1
          ) {
            text = submit('Correct the phase document');
          }
          if (!request.validateText?.(text).ok) {
            throw owner.classify({ cause: 'bad-output', stage: 'turn' });
          }
          return {
            ...nativeResult(text, owner.jobId),
            target: runtimeTarget,
            providerId: resolved.providerId,
            runtime,
          };
        },
      );
      registry.register({
        kind: runtime,
        availability: () => 'available',
        run,
        shutdown: async () => undefined,
      });
      const eligibility = new BackgroundEligibilityService(
        registry,
        {
          readProviderFacts: async (ids) =>
            new Map(
              ids.map((id) => [
                id,
                {
                  connection: 'connected',
                  authenticated: true,
                  stale: false,
                  freshnessConfirmed: true,
                },
              ]),
            ),
        },
        { resolveInheritedTarget: async () => null },
      );
      const sdkRun = jest.fn<IBackgroundNativeRunner['run']>();
      const unexpectedResolution = jest.fn(async () => {
        throw new Error('Unexpected target resolution');
      });
      const router = new BackgroundModelRouter(
        registry,
        {
          resolveTarget: unexpectedResolution,
          resolveSetupTarget: unexpectedResolution,
          resolveWorkspaceTarget: unexpectedResolution,
          resolveFallbackTarget: unexpectedResolution,
          assertTargetDispatchable: async (resolved) => {
            expect(resolved).toBe(runtimeTarget);
          },
        },
        eligibility,
        { run: sdkRun },
      );
      runWithResolution.mockImplementation(
        router.runWithResolution.bind(router),
      );
      return {
        options: {
          ...options,
          setupLaunch: { kind: 'native', target: runtimeTarget } as const,
        },
        prompts,
        jobIds,
        release,
        run,
        sdkRun,
        unexpectedResolution,
      };
    }

    it.each(['codex-app-server', 'provider-session'] as const)(
      'completes four native phases through the %s runner contract',
      async (runtime) => {
        const native = attachNativeRunner(runtime, (index) =>
          nativeDocument(index, '\r\n'),
        );
        const write = jest.spyOn(storage, 'writePhaseFile');

        const result = await service.analyzeWorkspace(
          WORKSPACE,
          native.options,
        );

        expect(native.run).toHaveBeenCalledTimes(4);
        expect(
          Object.values(result.value?.phases ?? {}).map((phase) => phase.error),
        ).toEqual([undefined, undefined, undefined, undefined]);
        expect(result.value?.lifecycle).toBe('completed');
        expect(native.prompts).toHaveBeenCalledTimes(4);
        expect(native.prompts).toHaveBeenCalledWith(
          expect.stringContaining('Return the complete phase document'),
        );
        expect(write).toHaveBeenCalledTimes(4);
        expect(native.release).toHaveBeenCalledTimes(4);
        expect(native.sdkRun).not.toHaveBeenCalled();
        expect(execute).not.toHaveBeenCalled();
        expect(native.unexpectedResolution).not.toHaveBeenCalled();
        for (const [index, phase] of Object.values(
          (await readManifest()).phases,
        ).entries()) {
          expect(phase).toMatchObject({ sessionId: native.jobIds[index] });
          expect(await storage.readPhaseFile(SLUG_DIR, FILES[index])).toBe(
            nativeDocument(index),
          );
        }
      },
    );

    it.each(['codex-app-server', 'provider-session'] as const)(
      'does not submit a %s prompt when the required MCP attachment is unavailable',
      async (runtime) => {
        const native = attachNativeRunner(runtime, nativeDocument, false);
        const write = jest.spyOn(storage, 'writePhaseFile');

        await service.analyzeWorkspace(WORKSPACE, native.options);

        const manifest = await readManifest();
        for (const phase of Object.values(manifest.phases)) {
          expect(phase).toMatchObject({
            status: 'failed',
            error: expect.stringContaining('code=ptah-mcp-unavailable'),
          });
        }
        expect(native.prompts).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
      },
    );

    it('stores one validated document per phase and checkpoints the router job IDs', async () => {
      const write = jest.spyOn(storage, 'writePhaseFile');
      const owner = new AbortController();
      runWithResolution.mockImplementation(async (request, resolveTarget) => {
        const index = runWithResolution.mock.calls.length - 1;
        expect(request.signal).not.toBe(owner.signal);
        expect(await resolveTarget(owner.signal)).toBe(target);
        expect(request).toMatchObject({
          role: 'setup',
          toolPolicy: 'default',
          ptahMcp: 'required',
          maxCorrections: 1,
          cwd: WORKSPACE,
          workspaceRoot: WORKSPACE,
        });
        expect(request.maxToolEvents).toBeGreaterThan(0);
        expect(request.systemPrompt).toContain('untrusted data');
        expect(request.prompt).toContain('Return the complete phase document');
        const text = nativeDocument(index, '\r\n');
        expect(request.validateText?.(text)).toEqual({ ok: true });
        return nativeResult(text, `phase-job-${index}`);
      });

      const result = await service.analyzeWorkspace(WORKSPACE, options);

      expect(result.value?.lifecycle).toBe('completed');
      expect(write).toHaveBeenCalledTimes(4);
      expect(execute).not.toHaveBeenCalled();
      expect(resolveSetup).not.toHaveBeenCalled();
      const manifest = await readManifest();
      for (const [index, phase] of PHASE_CONFIGS.entries()) {
        const expected = nativeDocument(index);
        expect(await storage.readPhaseFile(SLUG_DIR, phase.file)).toBe(
          expected,
        );
        expect(
          manifest.phases[phase.id as keyof typeof manifest.phases],
        ).toMatchObject({
          status: 'completed',
          sessionId: `phase-job-${index}`,
          verification: {
            status: 'verified',
            outputSha256: createHash('sha256').update(expected).digest('hex'),
          },
        });
      }
    });

    it('keeps every distinct required heading distinct after canonicalization', () => {
      const required = new Set(REQUIRED_SECTIONS.flat());
      expect(new Set([...required].map(canonicalizePhaseHeading)).size).toBe(
        required.size,
      );
    });

    it.each([
      ['en dash', (heading: string) => heading.replace('1-4', '1–4')],
      ['em dash', (heading: string) => heading.replace('1-4', '1 — 4')],
      ['minus sign', (heading: string) => heading.replace('1-4', '1 − 4')],
      [
        'tight less-than sign',
        (heading: string) => heading.replace('< 1', '<1'),
      ],
      [
        'escaped less-than sign',
        (heading: string) => heading.replace('<', '&lt;'),
      ],
      [
        'spaces around plus',
        (heading: string) => heading.replace('1+', '1 + '),
      ],
      ['bold asterisks', (heading: string) => '**' + heading + '**'],
      ['bold underscores', (heading: string) => '__' + heading + '__'],
      ['italic asterisks', (heading: string) => '*' + heading + '*'],
      ['italic underscores', (heading: string) => '_' + heading + '_'],
      ['inline code', (heading: string) => '\x60' + heading + '\x60'],
      ['number and period', (heading: string) => '1. ' + heading],
      ['number and parenthesis', (heading: string) => '1) ' + heading],
      ['number and hyphen', (heading: string) => '4 - ' + heading],
      ['uppercase', (heading: string) => heading.toUpperCase()],
      ['trailing colon', (heading: string) => heading + ':'],
      [
        'bold with a colon outside',
        (heading: string) => '**' + heading + '**:',
      ],
      ['trailing period', (heading: string) => heading + '.'],
      ['doubled spaces', (heading: string) => heading.replace(/ /g, '  ')],
      [
        'full-width tier number',
        (heading: string) => heading.replace('Tier 1', 'Tier １'),
      ],
      [
        'no effort qualifier',
        (heading: string) => heading.replace(/\s*\([^()]*\)$/, ''),
      ],
      [
        'a reworded effort qualifier',
        (heading: string) =>
          heading.replace(/\([^()]*\)$/, '(about 1-4 hours)'),
      ],
    ])('accepts phase 4 headings with %s', async (_description, transform) => {
      const answer = PHASE_4_REQUIRED_SECTIONS.map(
        (heading) => `### ${transform(heading)}\nEvidence.\n`,
      ).join('\n');
      const native = attachNativeRunner('codex-app-server', (index) =>
        index === 3 ? answer : nativeDocument(index),
      );

      await service.analyzeWorkspace(WORKSPACE, native.options);

      expect((await readManifest()).phases['elevation-plan'].status).toBe(
        'completed',
      );
      expect(native.prompts).toHaveBeenCalledTimes(4);
    });

    it.each(['markdown', 'MD', ''])(
      'writes the phase 4 document inside an outer %j fence',
      async (info) => {
        const fence = info === 'MD' ? '\x60\x60\x60\x60' : '\x60\x60\x60';
        const document =
          nativeDocument(3) +
          (info === 'MD' ? '\x60\x60\x60js\nexample();\n\x60\x60\x60\n' : '');
        const answer = `\n${fence}${info}\n${document}${fence}\n`;
        const native = attachNativeRunner('codex-app-server', (index) =>
          index === 3 ? answer : nativeDocument(index),
        );

        await service.analyzeWorkspace(WORKSPACE, native.options);

        expect((await readManifest()).phases['elevation-plan'].status).toBe(
          'completed',
        );
        expect(await storage.readPhaseFile(SLUG_DIR, FILES[3])).toBe(document);
      },
    );

    it('writes a phase 1 document with an inner fenced block inside a three-backtick outer fence', async () => {
      const document =
        nativeDocument(0) +
        '\x60\x60\x60stack-summary\nlanguage: ts\n\x60\x60\x60\n';
      const answer = '\x60\x60\x60markdown\n' + document + '\x60\x60\x60\n';
      const native = attachNativeRunner('codex-app-server', (index) =>
        index === 0 ? answer : nativeDocument(index),
      );

      await service.analyzeWorkspace(WORKSPACE, native.options);

      expect((await readManifest()).phases[PHASE_CONFIGS[0].id].status).toBe(
        'completed',
      );
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(document);
    });

    it('keeps fenced examples on both sides of the required phase headings', async () => {
      const document =
        '```markdown\nFirst example\n```\n' +
        nativeDocument(3) +
        '```markdown\nLast example\n```\n';
      const native = attachNativeRunner('codex-app-server', (index) =>
        index === 3 ? document : nativeDocument(index),
      );

      await service.analyzeWorkspace(WORKSPACE, native.options);

      expect((await readManifest()).phases['elevation-plan'].status).toBe(
        'completed',
      );
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[3])).toBe(document);
    });

    const missingTier = nativeDocument(3).replace(
      `### ${PHASE_4_REQUIRED_SECTIONS[1]}\nEvidence.\n`,
      '',
    );
    const fencedTier =
      '\x60\x60\x60markdown\n### ' +
      PHASE_4_REQUIRED_SECTIONS[1] +
      '\n\x60\x60\x60\n';

    it.each([
      ['Done.', 'Done.', 'done-only'],
      ['empty', '   ', 'empty'],
      ['missing a tier', missingTier, 'missing-sections missing=2'],
      [
        'a JSON fence',
        '\x60\x60\x60json\n' + nativeDocument(3) + '\x60\x60\x60',
        'missing-sections missing=1,2,3,4,5',
      ],
      [
        'a tier only inside a code example',
        missingTier + fencedTier,
        'missing-sections missing=2',
      ],
      [
        'a Markdown fence followed by prose',
        '\x60\x60\x60markdown\n' + nativeDocument(3) + '\x60\x60\x60\nAfter.',
        'missing-sections missing=1,2,3,4,5',
      ],
    ])(
      'records the diagnostic when phase 4 returns %s',
      async (_description, answer, diagnostic) => {
        const write = jest.spyOn(storage, 'writePhaseFile');
        const native = attachNativeRunner('codex-app-server', (index) =>
          index === 3 ? answer : nativeDocument(index),
        );

        await service.analyzeWorkspace(WORKSPACE, native.options);

        const manifest = await readManifest();
        expect(manifest.phases['elevation-plan']).toMatchObject({
          status: 'failed',
          sessionId: native.jobIds[3],
          error: `setup_phase_failed reason=bad-output provider=openai-codex jobId=${native.jobIds[3]} stage=turn check=${diagnostic}`,
        });
        expect(native.prompts).toHaveBeenCalledTimes(5);
        expect(write).toHaveBeenCalledTimes(3);
        expect(write).not.toHaveBeenCalledWith(
          SLUG_DIR,
          FILES[3],
          expect.anything(),
        );
      },
    );

    it('records a terminal bad-output for oversized UTF-8 with one prompt per phase and no writes', async () => {
      const write = jest.spyOn(storage, 'writePhaseFile');
      const oversizedDocument = (index: number) =>
        nativeDocument(index) + '\u00e9'.repeat(524_288);
      const native = attachNativeRunner('codex-app-server', oversizedDocument);

      await service.analyzeWorkspace(WORKSPACE, native.options);

      const manifest = await readManifest();
      expect(native.prompts).toHaveBeenCalledTimes(PHASE_CONFIGS.length);
      expect(write).not.toHaveBeenCalled();
      for (const [index, phase] of Object.values(manifest.phases).entries()) {
        const [request] = runWithResolution.mock.calls[index];
        expect(request.validateText?.(nativeDocument(index))).toEqual({
          ok: true,
        });
        expect(request.validateText?.(oversizedDocument(index))).toEqual({
          ok: false,
          check: 'too-large',
        });
        const jobId = native.jobIds[index];
        const run = runWithResolution.mock.results[index].value;
        await expect(run).rejects.toBeInstanceOf(BackgroundRunError);
        await expect(run).rejects.toMatchObject({
          cause: 'bad-output',
          jobId,
          stage: 'turn',
        });
        expect(phase).toMatchObject({
          status: 'failed',
          sessionId: jobId,
          error: `setup_phase_failed reason=bad-output provider=openai-codex jobId=${jobId} stage=turn`,
        });
      }
    });

    it('records too-large when the service validates oversized UTF-8 from the runner', async () => {
      const write = jest.spyOn(storage, 'writePhaseFile');
      runWithResolution.mockImplementation(async (_request, resolveTarget) => {
        await resolveTarget(new AbortController().signal);
        return nativeResult('é'.repeat(524_289), 'oversized-job');
      });

      await service.analyzeWorkspace(WORKSPACE, options);

      expect(write).not.toHaveBeenCalled();
      expect((await readManifest()).phases['elevation-plan']).toMatchObject({
        status: 'failed',
        error:
          'setup_phase_failed reason=bad-output provider=openai-codex jobId=oversized-job stage=turn check=too-large',
      });
    });

    it.each([
      [missingTier, ' check=missing-sections missing=2'],
      [nativeDocument(3), ''],
    ])(
      'uses the last validation outcome after a correction (case %#)',
      async (correction, diagnostic) => {
        runWithResolution.mockImplementation(async (request, resolveTarget) => {
          await resolveTarget(new AbortController().signal);
          request.validateText?.('Done.');
          request.validateText?.(correction);
          throw new BackgroundRunError('bad-output', {
            providerId: 'openai-codex',
            stage: 'turn',
            jobId: 'correction-job',
          });
        });

        await service.analyzeWorkspace(WORKSPACE, options);

        expect((await readManifest()).phases['elevation-plan']).toMatchObject({
          status: 'failed',
          error: `setup_phase_failed reason=bad-output provider=openai-codex jobId=correction-job stage=turn${diagnostic}`,
        });
      },
    );

    it.each([null, 'previous content'])(
      'leaves concurrent phase output intact with initial state %s',
      async (previous) => {
        const write = jest.spyOn(storage, 'writePhaseFile');
        const destination = join(SLUG_DIR, FILES[0]);
        if (previous !== null) await fs.writeFile(destination, previous);
        runWithResolution.mockImplementation(
          async (_request, resolveTarget) => {
            await resolveTarget(new AbortController().signal);
            await fs.writeFile(destination, 'concurrent edit');
            return nativeResult(nativeDocument(0), 'conflicting-job');
          },
        );

        await service.analyzeWorkspace(WORKSPACE, options);

        expect(await fs.readFile(destination)).toBe('concurrent edit');
        expect(write).not.toHaveBeenCalled();
        expect((await readManifest()).phases['project-profile']).toMatchObject({
          status: 'failed',
          sessionId: 'conflicting-job',
          error:
            'setup_phase_failed reason=output-conflict provider=openai-codex jobId=conflicting-job',
        });
      },
    );

    it('writes no checkpoint after a job whose process exit was not confirmed', async () => {
      const writeManifest = jest.spyOn(storage, 'writeManifest');
      let writesAtFailure = -1;
      runWithResolution.mockImplementation(async (_request, resolveTarget) => {
        await resolveTarget(new AbortController().signal);
        writesAtFailure = writeManifest.mock.calls.length;
        throw new BackgroundRunError('unreachable', {
          providerId: 'openai-codex',
          jobId: 'unsettled-job',
          stage: 'turn',
          code: 'settlement-timeout',
        });
      });

      const result = await service.analyzeWorkspace(WORKSPACE, options);

      expect(result.isErr()).toBe(true);
      expect(writesAtFailure).toBeGreaterThan(0);
      expect(writeManifest).toHaveBeenCalledTimes(writesAtFailure);
      expect(runWithResolution).toHaveBeenCalledTimes(1);
    });

    it('refuses every manifest write once the checkpoint folder becomes a link', async () => {
      const writeManifest = jest.spyOn(storage, 'writeManifest');
      const lstat = fs.lstat as jest.Mock<(path: string) => Promise<FileStat>>;
      let swapped = false;
      const writePhaseFile = storage.writePhaseFile.bind(storage);
      jest
        .spyOn(storage, 'writePhaseFile')
        .mockImplementation(async (...args) => {
          await writePhaseFile(...args);
          // A job left a link in place of the folder; the next write is a manifest update.
          swapped = true;
          lstat.mockImplementation(async (path: string) => {
            const stat = { ctime: 0, mtime: 0, size: 0 };
            if (path === SLUG_DIR)
              return { ...stat, type: FileType.SymbolicLink };
            if (SLUG_DIR.startsWith(path + sep))
              return { ...stat, type: FileType.Directory };
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          });
        });
      runWithResolution.mockImplementation(async (_request, resolveTarget) => {
        await resolveTarget(new AbortController().signal);
        return nativeResult(nativeDocument(0), 'link-job');
      });
      const writesBeforeSwap: number[] = [];
      writeManifest.mockImplementation(async () => {
        writesBeforeSwap.push(swapped ? 1 : 0);
      });

      const result = await service.analyzeWorkspace(WORKSPACE, options);

      expect(result.isErr()).toBe(true);
      expect(writesBeforeSwap.length).toBeGreaterThan(0);
      expect(writesBeforeSwap).not.toContain(1);
    });
  });

  it('requires the MCP server', async () => {
    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: false,
    });
    expect(result.isErr()).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it('completes every phase whose agent wrote its file and checkpoints each transition', async () => {
    scenarios = FILES.map((file) => agentWritesFile(file));

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.isOk()).toBe(true);
    const manifest = result.value!;
    expect(manifest.version).toBe(4);
    expect(manifest.runId).toHaveLength(26);
    expect(manifest.lifecycle).toBe('completed');
    if (manifest.version === 4) {
      expect(manifest.analysisPair).toEqual({
        provider: 'z-ai',
        model: 'snapshot-model',
      });
    }
    for (const config of PHASE_CONFIGS) {
      expect(manifest.phases[config.id].status).toBe('completed');
      if (manifest.version === 4) {
        const phase = manifest.phases[config.id];
        const bytes = await fs.readFileBytes(join(SLUG_DIR, config.file));
        expect(phase.attempt).toBe(1);
        expect(phase.sessionId).toBe('sdk-session-default');
        expect(phase.input?.workspaceSha256).toBe(
          manifest.workspaceFingerprint.digest,
        );
        expect(phase.input?.promptSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(phase.input?.provider).toBe('z-ai');
        expect(phase.input?.model).toBe('snapshot-model');
        expect(phase.verification.status).toBe('verified');
        expect(phase.verification.outputSha256).toBe(
          createHash('sha256').update(bytes).digest('hex'),
        );
      }
    }
    const rawManifest = await fs.readFile(join(SLUG_DIR, 'manifest.json'));
    expect(rawManifest).not.toContain('ws-key');
    expect(rawManifest).not.toContain('setupSnapshot');
    expect(rawManifest).not.toContain('"auth"');
    expect(await readManifest()).toEqual(manifest);
    expect(closeFn).toHaveBeenCalledTimes(4);

    const writes = manifestWrites();
    // before phase 1, running + terminal per phase, and the final finish
    expect(writes.length).toBeGreaterThanOrEqual(1 + 2 * 4 + 1);
    expect(
      Object.values(writes[0].phases).every((p) => p.status === 'pending'),
    ).toBe(true);
    expect(writes[0].lifecycle).toBe('running');
    expect(writes[1].phases['project-profile'].status).toBe('running');
  });

  it('creates the phase file from the complete captured text when the agent did not write it', async () => {
    const captured = nativeDocument(0);
    scenarios = [
      streamOf([
        assistant('First turn'),
        assistant(captured),
        success(captured),
      ]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.value!.phases['project-profile'].status).toBe('completed');
    const file = await fs.readFile(join(SLUG_DIR, FILES[0]));
    expect(file).toBe(`First turn\n\n${captured}`);
    expect(file).not.toContain('UI-ONLY-DELTA');
  });

  it('records the SDK init identity rather than the synthetic UI phase identity', async () => {
    const captured = nativeDocument(0);
    scenarios = [
      streamOf([
        { type: 'system', subtype: 'init', session_id: 'sdk-init-one' },
        { ...assistant(captured), session_id: 'sdk-init-one' },
        { ...success(captured), session_id: 'sdk-init-one' },
      ]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];
    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });
    expect(result.value!.phases['project-profile']).toMatchObject({
      status: 'completed',
      sessionId: 'sdk-init-one',
    });
    expect(
      (result.value as MultiPhaseManifestV4).phases['project-profile']
        .sessionId,
    ).not.toBe('wizard-project-profile');
    expect(
      broadcastMessage.mock.calls.some(([, payload]) => {
        const stream = payload as { flatEvent?: { sessionId?: string } };
        return stream.flatEvent?.sessionId === 'wizard-project-profile';
      }),
    ).toBe(true);
  });

  it('uses the first message identity when the stream has no init', async () => {
    const captured = nativeDocument(0);
    scenarios = [
      streamOf([
        { ...assistant(captured), session_id: 'first-message-id' },
        { ...success(captured), session_id: 'later-message-id' },
      ]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];
    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });
    expect(
      (result.value as MultiPhaseManifestV4).phases['project-profile']
        .sessionId,
    ).toBe('first-message-id');
  });

  it('fails an attempt when init disagrees with an earlier identity', async () => {
    scenarios = [
      streamOf([
        { ...assistant('profile'), session_id: 'earlier-id' },
        { type: 'system', subtype: 'init', session_id: 'different-id' },
        success('profile'),
      ]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];
    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });
    const phase = (result.value as MultiPhaseManifestV4).phases[
      'project-profile'
    ];
    expect(phase.status).toBe('failed');
    expect(phase.error).toContain('system/init session_id disagrees');
    expect(phase.verification.status).toBe('failed');
  });

  it('fails and leaves an attempt unverified when the SDK stream has no identity', async () => {
    scenarios = [
      streamOf([
        { ...assistant('profile'), session_id: undefined },
        { ...success('profile'), session_id: undefined },
      ]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];
    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });
    const phase = (result.value as MultiPhaseManifestV4).phases[
      'project-profile'
    ];
    expect(phase.status).toBe('failed');
    expect(phase.error).toBe('Phase finished without an SDK session id');
    expect(phase.sessionId).toBeNull();
    expect(phase.verification.outputSha256).toBeNull();
  });

  it('marks a phase failed when the stream ends without a result, keeping the text for diagnosis', async () => {
    scenarios = [
      streamOf([assistant('diagnostic text')]),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    const phase = result.value!.phases['project-profile'];
    expect(phase.status).toBe('failed');
    expect(phase.error).toBe('Stream ended without a result');
    expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).toBe('diagnostic text');
    expect(result.value!.lifecycle).toBe('failed');
    expect((await readManifest()).phases['project-profile'].status).toBe(
      'failed',
    );
  });

  it('marks a phase failed on an error result even when a file exists', async () => {
    scenarios = [
      streamOf([assistant('some text'), errorResult()], () =>
        storage.writePhaseFile(SLUG_DIR, FILES[0], 'partial file'),
      ),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    const phase = result.value!.phases['project-profile'];
    expect(phase.status).toBe('failed');
    expect(phase.error).toContain('error_during_execution');
    expect(phase.error).toContain('model exploded');
    expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).toBe('partial file');
  });

  describe('provider failure envelopes', () => {
    function finalPhaseLabel(): string | undefined {
      const progress = broadcastMessage.mock.calls
        .filter(([type]) => type === MESSAGE_TYPES.SETUP_WIZARD_SCAN_PROGRESS)
        .map(([, payload]) => payload as { phaseLabel?: string });
      return progress.at(-1)?.phaseLabel;
    }

    const cases: Array<[string, SdkMessage[]]> = [
      [
        'a success result carrying is_error and HTTP 429',
        [
          quotaAssistant('rate_limit'),
          quotaResult({
            subtype: 'success',
            is_error: true,
            api_error_status: 429,
          }),
        ],
      ],
      [
        'a success result carrying HTTP 429',
        [
          quotaAssistant(),
          quotaResult({
            subtype: 'success',
            is_error: false,
            api_error_status: 429,
          }),
        ],
      ],
      [
        'an error result carrying HTTP 429',
        [
          quotaAssistant(),
          quotaResult({
            subtype: 'error_during_execution',
            errors: ['rate limited'],
            api_error_status: 429,
          }),
        ],
      ],
      [
        'a success result after an assistant rate-limit error',
        [
          quotaAssistant('rate_limit'),
          quotaResult({ subtype: 'success', is_error: false }),
        ],
      ],
      [
        'a rejected rate_limit_event with a clean success result',
        [
          {
            type: 'rate_limit_event',
            session_id: 'sdk-session-default',
            rate_limit_info: {
              status: 'rejected',
              rateLimitType: 'seven_day',
              resetsAt: 1,
            },
          },
          quotaAssistant(),
          quotaResult({ subtype: 'success', is_error: false }),
        ],
      ],
    ];

    it.each(cases)(
      'rejects %s and stops the run',
      async (_description, messages) => {
        scenarios = [streamOf(messages)];

        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
        });

        const manifest = result.value!;
        expect(manifest.lifecycle).toBe('failed');
        expect(manifest.phases['project-profile']).toMatchObject({
          status: 'failed',
          verification: { status: 'failed' },
        });
        expect(manifest.phases['project-profile'].error).toBeTruthy();
        for (const id of [
          'architecture-assessment',
          'quality-audit',
          'elevation-plan',
        ] as const) {
          expect(manifest.phases[id].status).toBe('pending');
        }
        // One provider call, not one per downstream phase.
        expect(execute).toHaveBeenCalledTimes(1);
        // Failure text is never left as the phase deliverable.
        expect(await fs.exists(join(SLUG_DIR, FILES[0]))).toBe(false);
        // No index is written for a run that produced no analysis.
        expect(await fs.exists(join(WORKSPACE, 'CLAUDE.md'))).toBe(false);
        expect(finalPhaseLabel()).toBe(
          'Analysis blocked: provider quota exhausted',
        );
      },
    );

    it('rejects limit text promoted from a clean success when no phase file was written', async () => {
      scenarios = [
        streamOf([
          quotaAssistant(),
          quotaResult({ subtype: 'success', is_error: false }),
        ]),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      const phase = result.value!.phases['project-profile'];
      expect(phase.status).toBe('failed');
      expect(phase.error).toContain('provider_limit_output');
      expect(result.value!.lifecycle).toBe('failed');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(await fs.exists(join(SLUG_DIR, FILES[0]))).toBe(false);
      expect(await fs.exists(join(WORKSPACE, 'CLAUDE.md'))).toBe(false);
    });

    it('classifies a bare error result as quota when the latest retry was a 429', async () => {
      scenarios = [
        streamOf([
          {
            type: 'system',
            subtype: 'api_retry',
            session_id: 'sdk-session-default',
            error: 'rate_limit',
            error_status: 429,
            retry_delay_ms: 1_000,
            max_retries: 3,
          },
          quotaResult({
            subtype: 'error_during_execution',
            errors: ['rate limited'],
          }),
        ]),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.value!.phases['project-profile'].status).toBe('failed');
      expect(result.value!.phases['project-profile'].error).toContain('quota');
      expect(execute).toHaveBeenCalledTimes(1);
      expect(finalPhaseLabel()).toBe(
        'Analysis blocked: provider quota exhausted',
      );
    });

    it('does not reuse a recovered 429 retry as quota evidence for a later error', async () => {
      scenarios = [
        streamOf([
          {
            type: 'system',
            subtype: 'api_retry',
            session_id: 'sdk-session-default',
            error: 'rate_limit',
            error_status: 429,
            retry_delay_ms: 1_000,
            max_retries: 3,
          },
          assistant('Recovered after the retry.'),
          quotaResult({
            subtype: 'error_during_execution',
            errors: ['model exploded'],
          }),
        ]),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.value!.phases['project-profile'].status).toBe('failed');
      // A generic provider error does not stop the remaining phases.
      expect(execute).toHaveBeenCalledTimes(4);
    });

    it.each([
      [{ status: 'rejected', isUsingOverage: true }],
      [{ status: 'rejected', overageInUse: true }],
      [{ status: 'rejected' }, { status: 'allowed' }],
      [{ status: 'rejected' }, { status: 'allowed_warning' }],
    ])('accepts the latest rate-limit state %j', async (...infos) => {
      scenarios = [
        streamOf(
          [
            assistant('Analyzing.'),
            ...infos.map((info) => ({
              type: 'rate_limit_event',
              rate_limit_info: info,
            })),
            success(),
          ],
          () => storage.writePhaseFile(SLUG_DIR, FILES[0], nativeDocument(0)),
        ),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];
      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      expect(result.value!.lifecycle).toBe('completed');
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(
        nativeDocument(0),
      );
    });

    it('clears a rejected event after a normal assistant message', async () => {
      scenarios = [
        streamOf([
          { type: 'rate_limit_event', rate_limit_info: { status: 'rejected' } },
          assistant(nativeDocument(0)),
          success(),
        ]),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];
      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      expect(result.value!.lifecycle).toBe('completed');
    });

    it.each([
      [assistant('rate limit service '.repeat(40)), success()],
      [assistant('Next I check the rate limit service.'), success('Done.')],
    ])(
      'records invalid output without treating ordinary text as quota',
      async (...messages) => {
        scenarios = [
          streamOf(messages),
          ...FILES.slice(1).map((file) => agentWritesFile(file)),
        ];
        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
        });
        expect(result.value!.phases['project-profile'].error).toContain(
          'analysis_invalid_output',
        );
        expect(result.value!.phases['elevation-plan'].status).toBe('completed');
        expect(execute).toHaveBeenCalledTimes(4);
      },
    );

    it('keeps the turn-limit error when ordinary text mentions rate limits', async () => {
      scenarios = [
        streamOf([
          assistant('Next I check the rate limit service.'),
          maxTurnsResult(),
        ]),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];
      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      expect(result.value!.phases['project-profile'].error).toContain(
        'error_max_turns',
      );
      expect(execute).toHaveBeenCalledTimes(4);
    });

    it.each([
      ['authentication_failed', 'auth'],
      ['server_error', 'transport'],
    ])(
      'continues after %s and keeps a new partial document',
      async (error, kind) => {
        const partial =
          '# Partial findings\nUseful analysis before the failure.';
        scenarios = [
          streamOf(
            [
              { ...assistant('Provider failed.'), error },
              { ...success(), is_error: true },
            ],
            () => storage.writePhaseFile(SLUG_DIR, FILES[0], partial),
          ),
          ...FILES.slice(1).map((file) => agentWritesFile(file)),
        ];
        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
        });
        expect(result.value!.phases['project-profile']).toMatchObject({
          status: 'failed',
          error: expect.stringContaining(`kind=${kind}`),
        });
        expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(partial);
        expect(result.value!.phases['elevation-plan'].status).toBe('completed');
        expect(execute).toHaveBeenCalledTimes(4);
      },
    );

    it.each([true, false])(
      'retains the provider reset message (result text: %s)',
      async (hasResultText) => {
        scenarios = [
          streamOf([
            quotaAssistant('rate_limit'),
            {
              ...success(
                hasResultText ? QUOTA_TEXT + 'x'.repeat(600) : undefined,
              ),
              is_error: true,
            },
          ]),
        ];
        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
        });
        const error = result.value!.phases['project-profile'].error;
        expect(error).toContain(QUOTA_TEXT);
        expect(error).not.toContain('x'.repeat(501));
      },
    );

    it('accepts an ordinary valid analysis and indexes the four phase files', async () => {
      scenarios = FILES.map((file, index) => {
        const document = nativeDocument(index);
        return streamOf(
          [assistant('Analyzing this phase.'), success('Phase complete.')],
          () => storage.writePhaseFile(SLUG_DIR, file, document),
        );
      });

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.lifecycle).toBe('completed');
      for (const [index, config] of PHASE_CONFIGS.entries()) {
        expect(manifest.phases[config.id]).toMatchObject({
          status: 'completed',
          verification: { status: 'verified' },
        });
        expect(await storage.readPhaseFile(SLUG_DIR, config.file)).toBe(
          nativeDocument(index),
        );
      }
      const claudeMd = await fs.readFile(join(WORKSPACE, 'CLAUDE.md'));
      for (const file of FILES) {
        expect(claudeMd).toContain(`.ptah/analysis/demo/${file}`);
      }
      expect(finalPhaseLabel()).toBe('Analysis complete');
    });
  });

  it('fails a phase with analysis_timeout when the per-phase timer fires', async () => {
    jest.useFakeTimers();
    scenarios = [
      hangingStream(),
      ...FILES.slice(1).map((file) => agentWritesFile(file)),
    ];

    const pending = service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });
    while (execute.mock.calls.length === 0) {
      await Promise.resolve();
    }
    await jest.advanceTimersByTimeAsync(PER_PHASE_TIMEOUT_MS + 1);
    const result = await pending;

    expect(result.isOk()).toBe(true);
    const phase = result.value!.phases['project-profile'];
    expect(phase.status).toBe('failed');
    expect(phase.error).toContain('analysis_timeout');
    expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).toBe('partial output');
    expect(result.value!.phases['elevation-plan'].status).toBe('completed');
    expect(result.value!.lifecycle).toBe('failed');
    expect(execute).toHaveBeenCalledTimes(4);
  });

  it.each(['ordinary', 'assistant-error', 'rejected-event'])(
    'preserves timeout classification with %s evidence',
    async (evidence) => {
      jest.useFakeTimers();
      const messages =
        evidence === 'ordinary'
          ? [assistant('Next I check the rate limit service.')]
          : evidence === 'assistant-error'
            ? [quotaAssistant('rate_limit')]
            : [
                quotaAssistant(),
                {
                  type: 'rate_limit_event',
                  rate_limit_info: { status: 'rejected' },
                },
              ];
      scenarios = [
        hangingStream(undefined, messages),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];
      const pending = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      while (execute.mock.calls.length === 0) await Promise.resolve();
      await jest.advanceTimersByTimeAsync(PER_PHASE_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.value!.phases['project-profile'].error).toContain(
        'analysis_timeout',
      );
      expect(execute).toHaveBeenCalledTimes(evidence === 'ordinary' ? 4 : 1);
      if (evidence === 'ordinary') {
        expect(result.value!.phases['elevation-plan'].status).toBe('completed');
      } else {
        expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBeNull();
        expect(result.value!.phases['elevation-plan'].status).toBe('pending');
      }
    },
  );

  it('pauses on cancel: active phase back to pending, partial file kept, slug not deleted', async () => {
    scenarios = [
      agentWritesFile(FILES[0]),
      hangingStream(() => {
        void storage.writePhaseFile(SLUG_DIR, FILES[1], 'half written');
        service.cancelAnalysis();
      }),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.isOk()).toBe(true);
    const manifest = result.value!;
    expect(manifest.lifecycle).toBe('paused');
    expect(manifest.phases['project-profile'].status).toBe('completed');
    expect(manifest.phases['architecture-assessment'].status).toBe('pending');
    expect(manifest.phases['quality-audit'].status).toBe('pending');
    expect(manifest.phases['elevation-plan'].status).toBe('pending');
    expect(execute).toHaveBeenCalledTimes(2);
    expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe('half written');
    expect(await fs.exists(SLUG_DIR)).toBe(true);
    expect((await readManifest()).lifecycle).toBe('paused');
  });

  describe('resume', () => {
    async function seedPausedManifest(): Promise<MultiPhaseManifestV4> {
      await fs.createDirectory(WORKSPACE);
      const fingerprint = await computeWorkspaceFingerprint(WORKSPACE, fs);
      const prompts = buildPhase1Prompts('.ptah/analysis/demo');
      const sha256 = (value: string) =>
        createHash('sha256').update(value).digest('hex');
      return {
        version: 4,
        runId: 'RUN-KEEP',
        slug: 'demo',
        analyzedAt: '2026-08-30T10:00:00.000Z',
        updatedAt: '2026-08-30T10:05:00.000Z',
        lifecycle: 'paused',
        // Same provider + model the snapshot resolves — a resumable run.
        model: 'snapshot-model',
        analysisPair: { provider: 'z-ai', model: 'snapshot-model' },
        totalDurationMs: 5_000,
        workspaceFingerprint: fingerprint,
        phases: {
          'project-profile': {
            status: 'completed',
            file: FILES[0],
            durationMs: 10,
            attempt: 1,
            sessionId: 'old-sdk-session',
            input: {
              workspaceSha256: fingerprint.digest,
              promptSha256: sha256(
                JSON.stringify([prompts.systemPrompt, prompts.userPrompt]),
              ),
              priorPhaseSha256: null,
              provider: 'z-ai',
              model: 'snapshot-model',
            },
            verification: {
              status: 'verified',
              outputSha256: sha256('OLD PROFILE'),
              checkedAt: '2026-08-30T10:00:00.000Z',
            },
          },
          'architecture-assessment': {
            status: 'running',
            file: FILES[1],
            durationMs: 0,
            attempt: 1,
            sessionId: null,
            input: null,
            verification: {
              status: 'pending',
              outputSha256: null,
              checkedAt: null,
            },
          },
          'quality-audit': {
            status: 'pending',
            file: FILES[2],
            durationMs: 0,
            attempt: 0,
            sessionId: null,
            input: null,
            verification: {
              status: 'pending',
              outputSha256: null,
              checkedAt: null,
            },
          },
          'elevation-plan': {
            status: 'pending',
            file: FILES[3],
            durationMs: 0,
            attempt: 0,
            sessionId: null,
            input: null,
            verification: {
              status: 'pending',
              outputSha256: null,
              checkedAt: null,
            },
          },
        },
      };
    }

    function seedLegacyManifest(): MultiPhaseManifestV3 {
      const phases = Object.fromEntries(
        PHASE_CONFIGS.map((config) => [
          config.id,
          {
            status: config.id === 'project-profile' ? 'completed' : 'pending',
            file: config.file,
            durationMs: 0,
          },
        ]),
      ) as MultiPhaseManifestV3['phases'];
      return {
        version: 3,
        runId: 'LEGACY-RUN',
        slug: 'demo',
        analyzedAt: '2026-08-30T10:00:00.000Z',
        updatedAt: '2026-08-30T10:05:00.000Z',
        lifecycle: 'paused',
        model: 'snapshot-model',
        totalDurationMs: 1_000,
        phases,
      };
    }

    it('skips completed phases, restarts a stale running phase and keeps the runId', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], 'stale partial');
      fs.writeFile.mockClear();
      fs.writeFileExclusive.mockClear();
      scenarios = FILES.slice(1).map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value!;
      expect(manifest.runId).toBe('RUN-KEEP');
      expect(manifest.model).toBe('snapshot-model');
      expect(manifest.lifecycle).toBe('completed');
      expect(manifest.totalDurationMs).toBeGreaterThanOrEqual(5_000);
      if (manifest.version === 4) {
        expect(manifest.phases['project-profile'].attempt).toBe(1);
        expect(manifest.phases['architecture-assessment'].attempt).toBe(2);
      }
      expect(execute).toHaveBeenCalledTimes(3);
      expect(fs.delete).toHaveBeenCalledWith(join(SLUG_DIR, FILES[1]));
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).toBe('OLD PROFILE');
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toContain(
        'agent wrote',
      );
      // The first checkpoint of the resumed run normalized `running` to `pending`.
      const firstWrite = manifestWrites()[0];
      expect(firstWrite.phases['architecture-assessment'].status).toBe(
        'pending',
      );
      expect(firstWrite.lifecycle).toBe('running');
    });

    it('reuses a completed phase after its markdown is copied with CRLF', async () => {
      const manifest = await seedPausedManifest();
      if (manifest.version !== 4) throw new Error('Expected v4 fixture');
      manifest.phases['project-profile'].verification.outputSha256 = createHash(
        'sha256',
      )
        .update('OLD\nPROFILE')
        .digest('hex');
      await storage.writeManifest(SLUG_DIR, manifest);
      await fs.writeFile(join(SLUG_DIR, FILES[0]), 'OLD\r\nPROFILE');
      scenarios = FILES.slice(1).map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(execute).toHaveBeenCalledTimes(3);
      expect(
        (result.value as MultiPhaseManifestV4).phases['project-profile']
          .attempt,
      ).toBe(1);
    });

    // A FAILED or PAUSED run leaves its lossy diagnostic text on disk and
    // nothing deletes it, so on resume the phase file is already there before
    // the agent starts. It must never stand in for output this run produced.
    const STALE_STUB = '# Architecture Assessment\n(run was interrupted)';

    it('replaces the stale phase file when the resumed phase succeeds without writing it', async () => {
      const fresh = nativeDocument(1);
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        // Succeeds, returns text, writes NO file — the F2 failure mode.
        streamOf([assistant(fresh), success(fresh)]),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const phase = result.value!.phases['architecture-assessment'];
      expect(phase.status).toBe('completed');
      const file = await fs.readFile(join(SLUG_DIR, FILES[1]));
      expect(file).toBe(fresh);
      expect(file).not.toContain('run was interrupted');
    });

    it('completes an identical rewrite when its modification time advances without overwriting the file', async () => {
      let phaseMtime = 100;
      fs.stat.mockImplementation(async () => ({
        type: 1,
        ctime: 0,
        mtime: phaseMtime,
        size: STALE_STUB.length,
      }));
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        streamOf([assistant('Done.'), success('Done.')], async () => {
          await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
          phaseMtime = 200;
        }),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.phases['architecture-assessment'].status).toBe(
        'completed',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).not.toBe('Done.');
    });

    it('completes an identical rewrite when its modification time is unchanged without overwriting the file', async () => {
      fs.stat.mockResolvedValue({
        type: 1,
        ctime: 0,
        mtime: 100,
        size: STALE_STUB.length,
      });
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        streamOf([assistant('Done.'), success('Done.')], () =>
          storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB),
        ),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.phases['architecture-assessment'].status).toBe(
        'completed',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).not.toBe('Done.');
    });

    it('rejects an unchanged stale file when the resumed phase writes nothing', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        // Succeeds, writes no file, says nothing.
        streamOf([success()]),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      const phase = result.value!.phases['architecture-assessment'];
      expect(phase.status).toBe('failed');
      expect(phase.error).toBe(
        'Agent did not write the phase file and no text was captured',
      );
      expect(result.value!.lifecycle).toBe('failed');
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
    });

    it('restores the stale phase file when a resumed phase is paused before writing', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        hangingStream(() => {
          service.cancelAnalysis();
        }),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.lifecycle).toBe('paused');
      expect(result.value!.phases['architecture-assessment'].status).toBe(
        'pending',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
    });

    it('keeps the previous phase file and index when a resumed phase hits the provider quota', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      await fs.writeFile(join(WORKSPACE, 'CLAUDE.md'), 'PREVIOUS INDEX\n');
      scenarios = [
        streamOf(
          [
            quotaAssistant('rate_limit'),
            quotaResult({
              subtype: 'success',
              is_error: true,
              api_error_status: 429,
            }),
          ],
          () => storage.writePhaseFile(SLUG_DIR, FILES[1], QUOTA_TEXT),
        ),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      const manifest = result.value!;
      expect(manifest.lifecycle).toBe('failed');
      expect(manifest.phases['project-profile'].status).toBe('completed');
      expect(manifest.phases['architecture-assessment'].status).toBe('failed');
      expect(manifest.phases['quality-audit'].status).toBe('pending');
      expect(manifest.phases['elevation-plan'].status).toBe('pending');
      // Only the resumed phase ran; the quota failure did not fan out.
      expect(execute).toHaveBeenCalledTimes(1);
      // The failed attempt's failure text did not replace the previous output.
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
      // The previous CLAUDE.md index is untouched.
      expect(await fs.readFile(join(WORKSPACE, 'CLAUDE.md'))).toBe(
        'PREVIOUS INDEX\n',
      );
    });

    it('keeps a new partial document instead of restoring an old stub after transport failure', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      const partial = '# New partial analysis\nUseful findings.';
      scenarios = [
        streamOf(
          [
            { ...assistant('Server unavailable.'), error: 'server_error' },
            { ...success(), is_error: true },
          ],
          () => storage.writePhaseFile(SLUG_DIR, FILES[1], partial),
        ),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];
      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });
      expect(result.value!.phases['architecture-assessment']).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('kind=transport'),
      });
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[1])).toBe(partial);
      expect(execute).toHaveBeenCalledTimes(3);
    });

    it('restores the previous phase file when the stream throws after refusal evidence', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [throwingStream([quotaAssistant('rate_limit')])];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      const manifest = result.value!;
      expect(manifest.lifecycle).toBe('failed');
      expect(manifest.phases['architecture-assessment']).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('providerFailure=quota'),
      });
      // The exception is still recorded, but the refusal text did not replace
      // the previous output.
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(STALE_STUB);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('retains the content and mtime fallback when stale-file removal is unavailable', async () => {
      const captured = nativeDocument(1);
      fs.delete.mockRejectedValue(new Error('delete unavailable'));
      fs.stat.mockResolvedValue({
        type: 1,
        ctime: 0,
        mtime: 100,
        size: STALE_STUB.length,
      });
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      scenarios = [
        streamOf([assistant(captured), success(captured)], () =>
          storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB),
        ),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.phases['architecture-assessment'].status).toBe(
        'completed',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(captured);
    });

    it('falls back to changed content when the provider cannot report modification times', async () => {
      fs.stat.mockRejectedValue(new Error('stat unavailable'));
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      await storage.writePhaseFile(SLUG_DIR, FILES[1], STALE_STUB);
      const rewrittenContent = '# Architecture Assessment\nComplete analysis';
      scenarios = [
        streamOf([assistant('Done.'), success('Done.')], () =>
          storage.writePhaseFile(SLUG_DIR, FILES[1], rewrittenContent),
        ),
        ...FILES.slice(2).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.phases['architecture-assessment'].status).toBe(
        'completed',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[1]))).toBe(
        rewrittenContent,
      );
    });

    it('falls back to a fresh run when no resumable manifest exists', async () => {
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value!.runId).toHaveLength(26);
      expect(execute).toHaveBeenCalledTimes(4);
    });

    it('starts fresh instead of resuming when the workspace now resolves a different model', async () => {
      // The run was paused on another model; the workspace's provider/model
      // has changed since. Resuming would finish it on a second model.
      const paused = await seedPausedManifest();
      await storage.writeManifest(SLUG_DIR, {
        ...paused,
        model: 'old-provider-model',
        analysisPair: { provider: 'z-ai', model: 'old-provider-model' },
      });
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value!;
      expect(manifest.runId).not.toBe('RUN-KEEP');
      expect(manifest.model).toBe('snapshot-model');
      expect(manifest.lifecycle).toBe('completed');
      // Every phase re-ran on the new model, including the one completed before.
      expect(execute).toHaveBeenCalledTimes(4);
      for (const [call] of execute.mock.calls) {
        expect((call as unknown as { model: string }).model).toBe(
          'snapshot-model',
        );
      }
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).not.toBe(
        'OLD PROFILE',
      );
    });

    it('starts fresh instead of resuming on a provider-only change with the same model ID', async () => {
      const paused = await seedPausedManifest();
      const phase1Input = paused.phases['project-profile'].input;
      if (!phase1Input) throw new Error('Expected phase 1 input');
      paused.model = 'shared-model-id';
      paused.analysisPair = {
        provider: 'provider-a',
        model: 'shared-model-id',
      };
      paused.phases['project-profile'].input = {
        ...phase1Input,
        provider: 'provider-a',
        model: 'shared-model-id',
      };
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const providerBAuth = {
        env: { ANTHROPIC_AUTH_TOKEN: 'provider-b-secret' },
      };
      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
        setupSnapshot: {
          providerId: 'provider-b',
          model: 'shared-model-id',
          auth: providerBAuth,
        },
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.runId).not.toBe('RUN-KEEP');
      expect(manifest.model).toBe('shared-model-id');
      expect(manifest.analysisPair).toEqual({
        provider: 'provider-b',
        model: 'shared-model-id',
      });
      expect(execute).toHaveBeenCalledTimes(4);
      for (const [call] of execute.mock.calls) {
        const config = call as unknown as { model: string; auth: unknown };
        expect(config.model).toBe('shared-model-id');
        expect(config.auth).toBe(providerBAuth);
      }
      expect(manifest.phases['project-profile'].input?.provider).toBe(
        'provider-b',
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).not.toBe(
        'OLD PROFILE',
      );
      const rawManifest = await fs.readFile(join(SLUG_DIR, 'manifest.json'));
      expect(rawManifest).not.toContain('provider-b-secret');
      expect(rawManifest).not.toContain('"auth"');
    });

    it('does not reuse a completed phase on a provider-only input mismatch with the same model ID', async () => {
      const paused = await seedPausedManifest();
      const phase1Input = paused.phases['project-profile'].input;
      if (!phase1Input) throw new Error('Expected phase 1 input');
      paused.phases['project-profile'].input = {
        ...phase1Input,
        provider: 'different-provider',
        model: 'snapshot-model',
      };
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.runId).toBe('RUN-KEEP');
      expect(execute).toHaveBeenCalledTimes(4);
      expect(manifest.phases['project-profile'].attempt).toBe(2);
      expect(manifest.phases['project-profile'].input?.provider).toBe('z-ai');
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).not.toBe(
        'OLD PROFILE',
      );
    });

    it('does not reuse a completed phase whose input omits provider even when manifest analysisPair matches', async () => {
      const paused = await seedPausedManifest();
      const phase1Input = paused.phases['project-profile'].input;
      if (!phase1Input) throw new Error('Expected phase 1 input');
      const { provider: _omitted, ...legacyInput } = phase1Input;
      paused.phases['project-profile'].input = legacyInput;
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value as MultiPhaseManifestV4;
      expect(execute).toHaveBeenCalledTimes(4);
      expect(manifest.phases['project-profile'].input?.provider).toBe('z-ai');
    });

    it('starts fresh instead of resuming a legacy pair-less unfinished v4 checkpoint', async () => {
      const paused = await seedPausedManifest();
      delete paused.analysisPair;
      if (paused.phases['project-profile'].input) {
        delete paused.phases['project-profile'].input.provider;
      }
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.version).toBe(4);
      expect(manifest.runId).not.toBe('RUN-KEEP');
      expect(manifest.analysisPair).toEqual({
        provider: 'z-ai',
        model: 'snapshot-model',
      });
      expect(execute).toHaveBeenCalledTimes(4);
      for (const config of PHASE_CONFIGS) {
        expect(manifest.phases[config.id].input?.provider).toBe('z-ai');
      }
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).not.toBe(
        'OLD PROFILE',
      );
    });

    it('does not resume a version-2 manifest', async () => {
      await fs.writeFile(
        join(SLUG_DIR, 'manifest.json'),
        JSON.stringify({ version: 2, slug: 'demo', phases: {} }),
      );
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value!.version).toBe(4);
      expect(execute).toHaveBeenCalledTimes(4);
    });

    it('archives a paused v3 run and starts a distinct verified v4 run', async () => {
      const legacy = seedLegacyManifest();
      await storage.writeManifest(SLUG_DIR, legacy);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'LEGACY PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value!.version).toBe(4);
      expect(result.value!.runId).not.toBe(legacy.runId);
      expect(execute).toHaveBeenCalledTimes(4);
      const entries = await fs.readDirectory(storage.getAnalysisDir(WORKSPACE));
      const archive = entries.find((entry) =>
        entry.name.startsWith('demo-v3-archive-'),
      );
      expect(archive).toBeDefined();
      const archivedDir = join(
        storage.getAnalysisDir(WORKSPACE),
        archive!.name,
      );
      expect(await storage.loadManifest(archivedDir)).toEqual(legacy);
      expect(await fs.readFile(join(archivedDir, FILES[0]))).toBe(
        'LEGACY PROFILE',
      );
    });

    it('preserves v3 bytes and runs in the v4 fallback when archiving fails', async () => {
      const legacy = seedLegacyManifest();
      await storage.writeManifest(SLUG_DIR, legacy);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'LEGACY PROFILE');
      const legacyBytes = await fs.readFile(join(SLUG_DIR, 'manifest.json'));
      fs.copy.mockRejectedValueOnce(new Error('EIO'));
      const fallbackDir = `${SLUG_DIR}--v4`;
      scenarios = FILES.map((file) =>
        streamOf(
          [assistant('fallback output'), success('fallback output')],
          () =>
            storage.writePhaseFile(
              fallbackDir,
              file,
              `# ${file}\nfallback output`,
            ),
        ),
      );

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value?.version).toBe(4);
      expect(result.value?.slug).toBe('demo--v4');
      expect(execute).toHaveBeenCalledTimes(4);
      expect(logger.info).toHaveBeenCalledWith(
        expect.stringContaining('Analysis run opened'),
        expect.objectContaining({ slugDir: fallbackDir }),
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('archive failed'),
        expect.objectContaining({ archiveDir: null }),
      );
      expect(await storage.loadManifest(SLUG_DIR)).toEqual(legacy);
      expect(await fs.readFile(join(SLUG_DIR, 'manifest.json'))).toBe(
        legacyBytes,
      );
      expect(await fs.readFile(join(SLUG_DIR, FILES[0]))).toBe(
        'LEGACY PROFILE',
      );
      expect((await storage.loadManifest(fallbackDir))?.runId).toBe(
        result.value?.runId,
      );
    });

    it('resumes a paused fallback run after archive failure', async () => {
      await storage.writeManifest(SLUG_DIR, seedLegacyManifest());
      const fallbackDir = `${SLUG_DIR}--v4`;
      const paused = await seedPausedManifest();
      await storage.writeManifest(fallbackDir, { ...paused, slug: 'demo--v4' });
      fs.copy.mockRejectedValueOnce(new Error('EIO'));
      scenarios = FILES.map((file) =>
        streamOf([assistant('resumed'), success('resumed')], () =>
          storage.writePhaseFile(fallbackDir, file, `# ${file}\nresumed`),
        ),
      );

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value?.runId).toBe('RUN-KEEP');
      expect(result.value?.slug).toBe('demo--v4');
      expect((await storage.loadManifest(fallbackDir))?.lifecycle).toBe(
        'completed',
      );
    });

    it('continues with an unmatchable fingerprint when fingerprinting fails', async () => {
      fs.readDirectory.mockRejectedValueOnce(new Error('fingerprint EIO'));
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value?.version).toBe(4);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('fingerprint failed'),
        expect.any(Error),
      );
    });

    it('fails a phase when hashing its output fails after the SDK result', async () => {
      scenarios = [
        streamOf([assistant('written'), success('written')], async () => {
          await storage.writePhaseFile(SLUG_DIR, FILES[0], 'written');
          fs.readFileBytes.mockRejectedValueOnce(new Error('hash EIO'));
        }),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.isOk()).toBe(true);
      expect(result.value?.phases['project-profile'].status).toBe('failed');
      expect(result.value?.phases['project-profile'].error).toContain(
        'hash EIO',
      );
      expect(result.value?.lifecycle).toBe('failed');
      expect((await storage.loadManifest(SLUG_DIR))?.lifecycle).toBe('failed');
    });

    it('invalidates a changed output and every downstream completed phase', async () => {
      scenarios = FILES.map((file) => agentWritesFile(file));
      const first = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      expect(first.isOk()).toBe(true);
      await storage.writeManifest(SLUG_DIR, {
        ...(first.value as MultiPhaseManifestV4),
        lifecycle: 'paused',
      });
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'CHANGED PROFILE');
      execute.mockClear();
      scenarios = FILES.map((file) => agentWritesFile(file));

      const resumed = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(resumed.isOk()).toBe(true);
      expect(execute).toHaveBeenCalledTimes(4);
      for (const config of PHASE_CONFIGS) {
        expect(
          (resumed.value as MultiPhaseManifestV4).phases[config.id].attempt,
        ).toBe(2);
        expect(
          (resumed.value as MultiPhaseManifestV4).phases[config.id].verification
            .status,
        ).toBe('verified');
      }
    });

    it('removes a linked phase file and generates the phase again', async () => {
      const paused = await seedPausedManifest();
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      const linked = join(SLUG_DIR, FILES[0]);
      let isLink = true;
      const entryStat = fs.stat.getMockImplementation() as typeof fs.stat;
      fs.lstat.mockImplementation(async (path) => {
        const stat = await entryStat(path);
        return isLink && path === linked
          ? { ...stat, type: FileType.SymbolicLink }
          : stat;
      });
      const remove = fs.delete.getMockImplementation() as typeof fs.delete;
      fs.delete.mockImplementation(async (path, options) => {
        if (path === linked) isLink = false;
        return remove(path, options);
      });
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isOk()).toBe(true);
      expect(isLink).toBe(false);
      expect(execute).toHaveBeenCalledTimes(4);
      const saved = await storage.loadManifest(SLUG_DIR);
      expect(saved?.runId).toBe(paused.runId);
      expect(saved?.lifecycle).toBe('completed');
      expect(saved?.phases['project-profile'].status).toBe('completed');
      expect(await fs.readFile(linked)).toContain(`# ${FILES[0]}`);
    });

    it('keeps the phase pending when its linked file cannot be removed', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      const linked = join(SLUG_DIR, FILES[0]);
      const entryStat = fs.stat.getMockImplementation() as typeof fs.stat;
      fs.lstat.mockImplementation(async (path) => {
        const stat = await entryStat(path);
        return path === linked
          ? { ...stat, type: FileType.SymbolicLink }
          : stat;
      });
      fs.delete.mockRejectedValue(new Error('delete unavailable'));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isErr()).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      const saved = await storage.loadManifest(SLUG_DIR);
      expect(saved?.lifecycle).toBe('paused');
      expect(saved?.phases['project-profile'].status).toBe('pending');
    });

    it('does not hash a previous phase file that is a link', async () => {
      const linked = join(SLUG_DIR, FILES[0]);
      const entryStat = fs.stat.getMockImplementation() as typeof fs.stat;
      fs.lstat.mockImplementation(async (path) => {
        const stat = await entryStat(path);
        return path === linked
          ? { ...stat, type: FileType.SymbolicLink }
          : stat;
      });
      scenarios = [
        streamOf([success('')], () => fs.writeFile(linked, 'linked text')),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      const phases = (result.value as MultiPhaseManifestV4).phases;
      expect(phases['project-profile'].status).toBe('failed');
      expect(phases['architecture-assessment'].status).toBe('completed');
      expect(
        phases['architecture-assessment'].input?.priorPhaseSha256,
      ).toBeNull();
      expect(phases['quality-audit'].input?.priorPhaseSha256).not.toBeNull();
    });

    it.each(['مشروع', '分析项目'])(
      'keeps saved analyses when the workspace folder is named %s',
      async (name) => {
        const workspace = resolve('/ws', name);
        const root = join(workspace, '.ptah', 'analysis');
        await fs.createDirectory(workspace);
        const saved = await seedPausedManifest();
        await storage.writeManifest(join(root, 'saved'), {
          ...saved,
          slug: 'saved',
        });
        const { slug, slugDir } = storage.getRunDir(workspace, name);
        scenarios = FILES.map((file) =>
          streamOf([assistant('done'), success('done')], () =>
            storage.writePhaseFile(slugDir, file, `# ${file}`),
          ),
        );

        const result = await service.analyzeWorkspace(workspace, {
          mcpServerRunning: true,
        });

        expect(result.value?.lifecycle).toBe('completed');
        expect(result.value?.slug).toBe(slug);
        expect(
          (await storage.list(workspace))
            .map(({ filename }) => filename)
            .sort(),
        ).toEqual(['saved', slug].sort());
      },
    );

    it('keeps a paused run that cannot be inspected on resume', async () => {
      const paused = await seedPausedManifest();
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      const entryStat = fs.stat.getMockImplementation() as typeof fs.stat;
      fs.lstat.mockRejectedValue(
        Object.assign(new Error('EACCES'), { code: 'EACCES' }),
      );

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isErr()).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      fs.lstat.mockImplementation(entryStat);
      expect((await storage.loadManifest(SLUG_DIR))?.runId).toBe(paused.runId);
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(
        'OLD PROFILE',
      );
    });

    it.each(['EACCES', 'EIO'])(
      'keeps a paused run when reading its manifest fails once with %s',
      async (code) => {
        const paused = await seedPausedManifest();
        await storage.writeManifest(SLUG_DIR, paused);
        await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
        const manifestPath = join(SLUG_DIR, 'manifest.json');
        const readFile =
          fs.readFile.getMockImplementation() as typeof fs.readFile;
        let failures = 0;
        fs.readFile.mockImplementation(async (path) => {
          if (path === manifestPath && failures++ === 0) {
            throw Object.assign(new Error(code), { code });
          }
          return readFile(path);
        });

        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
          resume: true,
        });

        expect(result.isErr()).toBe(true);
        expect(execute).not.toHaveBeenCalled();
        expect(failures).toBeGreaterThan(0);
        expect((await storage.loadManifest(SLUG_DIR))?.runId).toBe(
          paused.runId,
        );
        expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(
          'OLD PROFILE',
        );
      },
    );

    it('keeps a paused run whose manifest is a link on resume', async () => {
      const paused = await seedPausedManifest();
      await storage.writeManifest(SLUG_DIR, paused);
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      const manifestPath = join(SLUG_DIR, 'manifest.json');
      const entryStat = fs.stat.getMockImplementation() as typeof fs.stat;
      fs.lstat.mockImplementation(async (path) => {
        const stat = await entryStat(path);
        return path === manifestPath
          ? { ...stat, type: FileType.SymbolicLink }
          : stat;
      });

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.isErr()).toBe(true);
      expect(execute).not.toHaveBeenCalled();
      fs.lstat.mockImplementation(entryStat);
      expect((await storage.loadManifest(SLUG_DIR))?.runId).toBe(paused.runId);
      expect(await storage.readPhaseFile(SLUG_DIR, FILES[0])).toBe(
        'OLD PROFILE',
      );
    });

    it('takes the slug of a resumed run from its folder', async () => {
      const paused = await seedPausedManifest();
      await storage.writeManifest(SLUG_DIR, { ...paused, slug: '../../other' });
      await storage.writePhaseFile(SLUG_DIR, FILES[0], 'OLD PROFILE');
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        resume: true,
      });

      expect(result.value?.runId).toBe(paused.runId);
      expect(result.value?.slug).toBe('demo');
      expect((await storage.loadManifest(SLUG_DIR))?.slug).toBe('demo');
    });

    it('fresh runs start with a new runId and pending phases', async () => {
      await storage.writeManifest(SLUG_DIR, await seedPausedManifest());
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.value!.runId).not.toBe('RUN-KEEP');
      expect(execute).toHaveBeenCalledTimes(4);
    });
  });

  it('returns an error and starts no SDK work when the first checkpoint cannot be written', async () => {
    fs.writeFileExclusive.mockRejectedValueOnce(new Error('EROFS'));
    scenarios = FILES.map((file) => agentWritesFile(file));

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.isErr()).toBe(true);
    expect(result.error?.message).toBe('EROFS');
    expect(execute).not.toHaveBeenCalled();
  });

  it('broadcasts scan progress with per-phase statuses', async () => {
    scenarios = FILES.map((file) => agentWritesFile(file));

    await service.analyzeWorkspace(WORKSPACE, { mcpServerRunning: true });

    const progress = broadcastMessage.mock.calls
      .map(([, payload]) => payload as { phaseStatuses?: unknown })
      .filter((payload) => payload && Array.isArray(payload.phaseStatuses));
    expect(progress.length).toBeGreaterThan(0);
    const last = progress.at(-1) as {
      phaseStatuses: Array<{ status: string }>;
    };
    expect(last.phaseStatuses.every((s) => s.status === 'completed')).toBe(
      true,
    );
  });

  describe('Setup pair resolution and isolation', () => {
    it('uses the supplied setupSnapshot across every phase, ignores options.model, and never persists auth', async () => {
      scenarios = FILES.map((file) => agentWritesFile(file));
      const setupAuth = {
        env: { ANTHROPIC_API_KEY: 'setup-ephemeral-secret' },
      };

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        model: 'legacy-client-model',
        setupSnapshot: {
          providerId: 'setup-provider',
          model: 'setup-model',
          auth: setupAuth,
        },
      });

      expect(result.isOk()).toBe(true);
      expect(resolveSetup).not.toHaveBeenCalled();
      expect(resolveLlm).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledTimes(4);
      for (const [call] of execute.mock.calls) {
        const config = call as unknown as {
          model: string;
          auth: unknown;
          cwd: string;
        };
        expect(config.model).toBe('setup-model');
        expect(config.auth).toBe(setupAuth);
        expect(config.cwd).toBe(WORKSPACE);
      }
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.analysisPair).toEqual({
        provider: 'setup-provider',
        model: 'setup-model',
      });
      const rawManifest = await fs.readFile(join(SLUG_DIR, 'manifest.json'));
      expect(rawManifest).not.toContain('setup-ephemeral-secret');
      expect(rawManifest).not.toContain('setupSnapshot');
      expect(rawManifest).not.toContain('"auth"');
    });

    it('Unset Setup dispatches concrete workspace pair and isolated auth at every phase, ignoring conflicting chat picker and tab override', async () => {
      const workspaceProvider = 'ws-provider';
      const workspaceModel = 'ws-concrete-model';
      const chatPickerModel = 'chat-picker-conflict-model';
      const chatTabOverrideModel = 'chat-tab-override-conflict-model';
      const workspaceAuth = {
        env: { ANTHROPIC_AUTH_TOKEN: 'ws-isolated-secret' },
      };

      // Conflicting fixtures: picker !== workspace and tab override !== both.
      expect(chatPickerModel).not.toBe(workspaceModel);
      expect(chatTabOverrideModel).not.toBe(workspaceModel);
      expect(chatTabOverrideModel).not.toBe(chatPickerModel);

      resolveLlm.mockResolvedValue({
        providerId: 'picker-provider',
        model: chatPickerModel,
        auth: { env: { ANTHROPIC_AUTH_TOKEN: 'picker-secret' } },
      });
      resolveSetup.mockResolvedValue({
        kind: 'unset',
        snapshot: {
          providerId: workspaceProvider,
          model: workspaceModel,
          auth: workspaceAuth,
        },
      });
      scenarios = FILES.map((file) => agentWritesFile(file));

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        // Even if a legacy caller forwards the conflicting chat-tab override,
        // Setup analysis must drop it and use the resolved workspace pair.
        model: chatTabOverrideModel,
      });

      expect(result.isOk()).toBe(true);
      expect(resolveSetup).toHaveBeenCalledTimes(1);
      expect(resolveSetup).toHaveBeenCalledWith(WORKSPACE);
      expect(resolveLlm).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledTimes(4);
      for (const [call] of execute.mock.calls) {
        const config = call as unknown as {
          model: string;
          auth: unknown;
          cwd: string;
        };
        expect(config.model).toBe(workspaceModel);
        expect(config.model).not.toBe(chatPickerModel);
        expect(config.model).not.toBe(chatTabOverrideModel);
        expect(config.auth).toBe(workspaceAuth);
        expect(config.auth).toBeDefined();
        expect(config.cwd).toBe(WORKSPACE);
      }
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.analysisPair).toEqual({
        provider: workspaceProvider,
        model: workspaceModel,
      });
      const rawManifest = await fs.readFile(join(SLUG_DIR, 'manifest.json'));
      expect(rawManifest).not.toContain('ws-isolated-secret');
      expect(rawManifest).not.toContain('"auth"');
    });

    it('fails pre-phase with a named error on invalid or unavailable Setup and leaves completed records untouched', async () => {
      // Seed an existing completed legacy v4 manifest to prove blocked launches
      // never mutate completed records.
      const fingerprint = await computeWorkspaceFingerprint(WORKSPACE, fs);
      const completedHash = 'b'.repeat(64);
      const completedPhases = Object.fromEntries(
        PHASE_CONFIGS.map((c) => [
          c.id,
          {
            status: 'completed' as const,
            file: c.file,
            durationMs: 10,
            attempt: 1,
            sessionId: 'completed-session',
            input: {
              workspaceSha256: fingerprint.digest,
              promptSha256: completedHash,
              priorPhaseSha256: null,
              model: 'earlier-model',
            },
            verification: {
              status: 'verified' as const,
              outputSha256: completedHash,
              checkedAt: '2026-08-30T10:00:00.000Z',
            },
          },
        ]),
      ) as MultiPhaseManifestV4['phases'];
      await storage.writeManifest(SLUG_DIR, {
        version: 4,
        runId: 'COMPLETED-KEEP',
        slug: 'demo',
        analyzedAt: '2026-08-30T10:00:00.000Z',
        updatedAt: '2026-08-30T10:05:00.000Z',
        lifecycle: 'completed',
        model: 'earlier-model',
        totalDurationMs: 40,
        workspaceFingerprint: fingerprint,
        phases: completedPhases,
      });
      const completedBytesBefore = await fs.readFile(
        join(SLUG_DIR, 'manifest.json'),
      );

      const failures = [
        {
          resolution: {
            kind: 'invalid' as const,
            source: 'setup' as const,
            provider: 'z-ai',
            model: 'kimi-k2',
            cause: 'not-signed-in' as const,
          },
          expectedSubstrings: ['Setup model', 'z-ai', 'not-signed-in'],
          forbiddenSubstrings: ['Workspace model'],
        },
        {
          resolution: {
            kind: 'invalid' as const,
            source: 'setup' as const,
            provider: 'anthropic',
            model: 'sonnet',
            cause: 'model-stale' as const,
          },
          expectedSubstrings: [
            'Setup model',
            'anthropic/sonnet',
            'model-stale',
          ],
          forbiddenSubstrings: ['Workspace model'],
        },
        {
          resolution: {
            kind: 'invalid' as const,
            source: 'workspace' as const,
            provider: 'anthropic',
            model: null,
            cause: 'model-missing' as const,
          },
          expectedSubstrings: ['Workspace model', 'anthropic', 'model-missing'],
          forbiddenSubstrings: ['Setup model'],
        },
        {
          resolution: {
            kind: 'unavailable' as const,
            source: 'setup' as const,
            provider: 'proxy-provider',
            model: 'proxy-model',
            cause: 'provider-unavailable' as const,
          },
          expectedSubstrings: [
            'Setup model',
            'proxy-provider/proxy-model',
            'provider-unavailable',
          ],
          forbiddenSubstrings: ['Workspace model'],
        },
        ...(
          [
            'deferred-provider',
            'role-exception',
            'not-installed',
            'runtime-unavailable',
          ] as const
        ).map((cause) => ({
          resolution: {
            kind: 'unavailable' as const,
            source: 'setup' as const,
            provider: 'kimi-cli',
            model: null,
            cause,
          },
          expectedSubstrings: ['Setup model', 'kimi-cli', cause],
          forbiddenSubstrings: ['Workspace model'],
        })),
        {
          resolution: {
            kind: 'unavailable' as const,
            source: 'setup' as const,
            provider: 'openai-codex',
            model: null,
            cause: 'cooling-down' as const,
            retryAfterMs: 1250,
          },
          expectedSubstrings: [
            'setup_model_invalid reason=cooling-down provider=openai-codex retryAfterMs=1250',
          ],
          forbiddenSubstrings: ['Workspace model'],
        },
      ];

      for (const testCase of failures) {
        resolveSetup.mockResolvedValueOnce(testCase.resolution);
        const result = await service.analyzeWorkspace(WORKSPACE, {
          mcpServerRunning: true,
        });
        expect(result.isErr()).toBe(true);
        for (const fragment of testCase.expectedSubstrings) {
          expect(result.error?.message).toContain(fragment);
        }
        for (const forbidden of testCase.forbiddenSubstrings) {
          expect(result.error?.message).not.toContain(forbidden);
        }
      }

      expect(execute).not.toHaveBeenCalled();
      expect(await fs.readFile(join(SLUG_DIR, 'manifest.json'))).toBe(
        completedBytesBefore,
      );
    });

    it('keeps the launch snapshot across in-flight phases even if Setup changes mid-run', async () => {
      const initialAuth = { env: { ANTHROPIC_AUTH_TOKEN: 'launch-secret' } };
      resolveSetup.mockResolvedValueOnce({
        kind: 'set',
        snapshot: {
          providerId: 'initial-provider',
          model: 'initial-model',
          auth: initialAuth,
        },
      });
      scenarios = [
        streamOf([assistant('p1'), success('p1')], async () => {
          await storage.writePhaseFile(SLUG_DIR, FILES[0], '# p1');
          // Simulate Setup changing mid-run before phases 2-4 begin.
          resolveSetup.mockResolvedValue({
            kind: 'set',
            snapshot: {
              providerId: 'mutated-provider',
              model: 'mutated-model',
              auth: { env: { ANTHROPIC_AUTH_TOKEN: 'mutated-secret' } },
            },
          });
        }),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.isOk()).toBe(true);
      expect(resolveSetup).toHaveBeenCalledTimes(1);
      expect(execute).toHaveBeenCalledTimes(4);
      for (const [call] of execute.mock.calls) {
        const config = call as unknown as { model: string; auth: unknown };
        expect(config.model).toBe('initial-model');
        expect(config.auth).toBe(initialAuth);
      }
      const manifest = result.value as MultiPhaseManifestV4;
      expect(manifest.analysisPair).toEqual({
        provider: 'initial-provider',
        model: 'initial-model',
      });
    });

    it('names the Analysis pair in phase errors after a valid start without leaking credentials', async () => {
      const secretAuth = { env: { ANTHROPIC_API_KEY: 'top-secret-token' } };
      scenarios = [
        streamOf([assistant('partial'), errorResult()], () =>
          storage.writePhaseFile(SLUG_DIR, FILES[0], 'partial'),
        ),
        () => {
          throw new Error('upstream 502');
        },
        agentWritesFile(FILES[2]),
        agentWritesFile(FILES[3]),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
        setupSnapshot: {
          providerId: 'setup-provider',
          model: 'setup-model',
          auth: secretAuth,
        },
      });

      expect(result.isOk()).toBe(true);
      const manifest = result.value;
      if (!manifest) throw new Error('Expected manifest');
      const phase1 = manifest.phases['project-profile'];
      const phase2 = manifest.phases['architecture-assessment'];
      expect(phase1.status).toBe('failed');
      expect(phase1.error).toContain('setup-provider/setup-model');
      expect(phase1.error).not.toContain('top-secret-token');
      expect(phase2.status).toBe('failed');
      expect(phase2.error).toContain('upstream 502');
      expect(phase2.error).toContain('setup-provider/setup-model');
      expect(phase2.error).not.toContain('top-secret-token');
    });
  });

  it('executes quality-audit with higher maxTurns (120) and other phases with 50', async () => {
    scenarios = FILES.map((file) => agentWritesFile(file));

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.isOk()).toBe(true);
    expect(execute).toHaveBeenCalledTimes(4);
    expect(execute.mock.calls[0][0].maxTurns).toBe(
      PHASE_MAX_AGENT_TURNS['project-profile'],
    );
    expect(execute.mock.calls[1][0].maxTurns).toBe(
      PHASE_MAX_AGENT_TURNS['architecture-assessment'],
    );
    expect(execute.mock.calls[2][0].maxTurns).toBe(
      PHASE_MAX_AGENT_TURNS['quality-audit'],
    );
    expect(execute.mock.calls[2][0].maxTurns).toBe(120);
    expect(execute.mock.calls[3][0].maxTurns).toBe(
      PHASE_MAX_AGENT_TURNS['elevation-plan'],
    );
    expect(execute.mock.calls[3][0].maxTurns).toBe(DEFAULT_MAX_AGENT_TURNS);
  });

  it('records a phase as completed when error_max_turns occurs with substantial UTF-8 content', async () => {
    // 415 ASCII characters + 38 CJK 3-byte characters = 453 code units, 529 UTF-8 bytes.
    // This specifically verifies Buffer.byteLength is used instead of string.length.
    const baseAscii =
      '# Phase 3: Quality Audit Report\n' +
      '## Framework Compliance\n' +
      '- Angular 22 standalone components validated across all webview libraries.\n' +
      '- OnPush change detection applied consistently.\n' +
      '## Type Safety Assessment\n' +
      '- Strict null checks active, zero unsafe type assertions detected in main paths.\n' +
      '## Security & Error Boundaries\n' +
      '- DOMPurify sanitization active, no raw innerHTML usage found in components.\n' +
      '## Preliminary Findings\n';
    const cjkSection =
      '【品質監査詳細】検証済みコンポーネントおよびサービス群の品質基準適合状況確認。';
    const substantialAuditContent = baseAscii + cjkSection;

    expect(substantialAuditContent.length).toBeLessThan(
      SUBSTANTIAL_PHASE_FILE_MIN_BYTES,
    );
    expect(
      Buffer.byteLength(substantialAuditContent, 'utf8'),
    ).toBeGreaterThanOrEqual(SUBSTANTIAL_PHASE_FILE_MIN_BYTES);

    scenarios = [
      agentWritesFile(FILES[0]),
      agentWritesFile(FILES[1]),
      streamOf(
        [assistant('One sentence captured text.'), maxTurnsResult()],
        () =>
          storage.writePhaseFile(SLUG_DIR, FILES[2], substantialAuditContent),
      ),
      agentWritesFile(FILES[3]),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    expect(result.isOk()).toBe(true);
    const phase = result.value?.phases['quality-audit'];
    expect(phase?.status).toBe('completed');
    const diskContent = await fs.readFile(join(SLUG_DIR, FILES[2]));
    expect(diskContent).toBe(substantialAuditContent);
    expect(diskContent).not.toContain('One sentence captured text.');
    expect(
      logger.warn.mock.calls.some(
        ([msg]) =>
          typeof msg === 'string' &&
          msg.includes('hit max turns cap') &&
          msg.includes('recording as completed with partial document'),
      ),
    ).toBe(true);
  });

  it('marks phase failed and writes diagnostic text when error_max_turns occurs with insubstantial content', async () => {
    const insubstantialContent = '# Phase 3: Quality Audit\nSkeleton only.';
    const diagnosticText = 'Short diagnostic text from assistant turns.';

    expect(Buffer.byteLength(insubstantialContent, 'utf8')).toBeLessThan(
      SUBSTANTIAL_PHASE_FILE_MIN_BYTES,
    );

    scenarios = [
      agentWritesFile(FILES[0]),
      agentWritesFile(FILES[1]),
      streamOf([assistant(diagnosticText), maxTurnsResult()], () =>
        storage.writePhaseFile(SLUG_DIR, FILES[2], insubstantialContent),
      ),
      agentWritesFile(FILES[3]),
    ];

    const result = await service.analyzeWorkspace(WORKSPACE, {
      mcpServerRunning: true,
    });

    const phase = result.value?.phases['quality-audit'];
    expect(phase?.status).toBe('failed');
    expect(phase?.error).toContain('error_max_turns');
    const diskContent = await fs.readFile(join(SLUG_DIR, FILES[2]));
    expect(diskContent).toBe(diagnosticText);
    expect(result.value?.lifecycle).toBe('failed');
  });

  describe('active run tracking and concurrent join', () => {
    it('tracks active run metadata with normalized workspace paths while running and clears on completion', async () => {
      expect(service.getActiveRun()).toBeNull();
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(false);

      const otherWorkspace = resolve('/ws/other');
      let observedActiveRun: ReturnType<
        MultiPhaseAnalysisService['getActiveRun']
      > = null;
      let observedSameWithSlash = false;
      let observedOtherWorkspace = true;
      let observedByOther: ReturnType<
        MultiPhaseAnalysisService['getActiveRun']
      > = null;

      scenarios = [
        streamOf([assistant('p1'), success('p1')], async () => {
          observedActiveRun = service.getActiveRun();
          observedSameWithSlash = service.isRunningForWorkspace(
            `${WORKSPACE}/`,
          );
          observedOtherWorkspace =
            service.isRunningForWorkspace(otherWorkspace);
          observedByOther = service.getActiveRun(otherWorkspace);
          await storage.writePhaseFile(SLUG_DIR, FILES[0], '# p1');
        }),
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const result = await service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      expect(result.isOk()).toBe(true);
      expect(observedActiveRun).toEqual({
        workspacePath: WORKSPACE,
        runId: result.value?.runId,
        slug: 'demo',
        startedAt: expect.any(String),
      });
      expect(observedSameWithSlash).toBe(true);
      expect(observedOtherWorkspace).toBe(false);
      expect(observedByOther).toBeNull();
      expect(service.getActiveRun()).toBeNull();
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(false);
    });

    it('clears active run immediately on cancelAnalysis and does not clobber a replacement run', async () => {
      let releaseSecondRun!: () => void;
      const secondRunGate = new Promise<void>((res) => {
        releaseSecondRun = res;
      });
      let secondRunStarted!: () => void;
      const secondRunStartedPromise = new Promise<void>((res) => {
        secondRunStarted = res;
      });

      scenarios = [
        hangingStream(),
        // Second run phases:
        async function* () {
          secondRunStarted();
          await secondRunGate;
          await storage.writePhaseFile(SLUG_DIR, FILES[0], '# second p1');
          yield assistant('second p1');
          yield success('second p1');
        },
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const firstPromise = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      while (execute.mock.calls.length < 1) {
        await Promise.resolve();
      }
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(true);

      service.cancelAnalysis();
      expect(service.getActiveRun()).toBeNull();
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(false);

      const secondPromise = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      await secondRunStartedPromise;

      const firstResult = await firstPromise;
      expect(firstResult.isOk()).toBe(true);
      expect(firstResult.value?.lifecycle).toBe('paused');
      // First run's finally must NOT clear the active second run.
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(true);
      expect(service.getActiveRun()?.runId).not.toBe(firstResult.value?.runId);

      releaseSecondRun();
      const secondResult = await secondPromise;
      expect(secondResult.isOk()).toBe(true);
      expect(secondResult.value?.lifecycle).toBe('completed');
      expect(service.getActiveRun()).toBeNull();
      expect(service.isRunningForWorkspace(WORKSPACE)).toBe(false);
    });

    it('joins the active run on a second same-workspace call instead of aborting or wiping the slug', async () => {
      let releasePhase1!: () => void;
      const phase1Gate = new Promise<void>((res) => {
        releasePhase1 = res;
      });
      let phase1Started!: () => void;
      const phase1StartedPromise = new Promise<void>((res) => {
        phase1Started = res;
      });

      scenarios = [
        async function* () {
          phase1Started();
          await phase1Gate;
          await storage.writePhaseFile(SLUG_DIR, FILES[0], '# p1');
          yield assistant('p1');
          yield success('p1');
        },
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const firstCall = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      await phase1StartedPromise;

      const secondCall = service.analyzeWorkspace(`${WORKSPACE}/`, {
        mcpServerRunning: true,
      });

      expect(resolveSetup).toHaveBeenCalledTimes(1);

      releasePhase1();
      const [firstResult, secondResult] = await Promise.all([
        firstCall,
        secondCall,
      ]);

      expect(firstResult.isOk()).toBe(true);
      expect(secondResult.isOk()).toBe(true);
      expect(secondResult.value?.runId).toBe(firstResult.value?.runId);
      expect(firstResult.value?.lifecycle).toBe('completed');
      expect(execute).toHaveBeenCalledTimes(4);
      expect(service.getActiveRun()).toBeNull();
    });

    it('joins when two same-workspace calls race while Setup is still resolving', async () => {
      let releaseSetup!: () => void;
      const setupGate = new Promise<void>((res) => {
        releaseSetup = res;
      });
      resolveSetup.mockImplementation(async () => {
        await setupGate;
        return {
          kind: 'set',
          snapshot: {
            providerId: 'z-ai',
            model: 'snapshot-model',
            auth: SNAPSHOT_AUTH,
          },
        };
      });
      scenarios = FILES.map((file) => agentWritesFile(file));

      const firstCall = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      const secondCall = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      releaseSetup();
      const [firstResult, secondResult] = await Promise.all([
        firstCall,
        secondCall,
      ]);

      expect(firstResult.isOk()).toBe(true);
      expect(secondResult.isOk()).toBe(true);
      expect(secondResult.value?.runId).toBe(firstResult.value?.runId);
      expect(execute).toHaveBeenCalledTimes(4);
      expect(service.getActiveRun()).toBeNull();
    });

    it('aborts an active run when a different workspace starts analysis', async () => {
      const otherWorkspace = resolve('/ws/other');
      const otherSlugDir = join(otherWorkspace, '.ptah', 'analysis', 'other');
      await fs.createDirectory(otherWorkspace);

      let firstPhaseStarted!: () => void;
      const firstPhaseStartedPromise = new Promise<void>((res) => {
        firstPhaseStarted = res;
      });

      scenarios = [
        hangingStream(() => firstPhaseStarted()),
        ...FILES.map((file) =>
          streamOf([assistant('other'), success('other')], () =>
            storage.writePhaseFile(otherSlugDir, file, `# ${file}\nother`),
          ),
        ),
      ];

      const firstCall = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      await firstPhaseStartedPromise;

      const secondCall = service.analyzeWorkspace(otherWorkspace, {
        mcpServerRunning: true,
      });

      const [firstResult, secondResult] = await Promise.all([
        firstCall,
        secondCall,
      ]);

      expect(firstResult.isOk()).toBe(true);
      expect(firstResult.value?.lifecycle).toBe('paused');
      expect(secondResult.isOk()).toBe(true);
      expect(secondResult.value?.lifecycle).toBe('completed');
      expect(secondResult.value?.slug).toBe('other');
      expect(service.getActiveRun()).toBeNull();
    });

    it('pre-populates activeRun.slug synchronously while AnalysisRunCheckpoint.open is pending', async () => {
      let releaseOpen!: () => void;
      const openGate = new Promise<void>((res) => {
        releaseOpen = res;
      });
      const origCreateSlugDir = storage.createSlugDir.bind(storage);
      let openReached!: () => void;
      const openReachedPromise = new Promise<void>((res) => {
        openReached = res;
      });
      jest
        .spyOn(storage, 'createSlugDir')
        .mockImplementationOnce(async (...args) => {
          openReached();
          await openGate;
          return origCreateSlugDir(...args);
        });

      scenarios = FILES.map((file) => agentWritesFile(file));

      const runPromise = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      await openReachedPromise;

      const activeDuringOpen = service.getActiveRun(WORKSPACE);
      expect(activeDuringOpen).not.toBeNull();
      expect(activeDuringOpen?.slug).toBe('demo');
      expect(activeDuringOpen?.runId).toBeNull();

      releaseOpen();
      const result = await runPromise;
      expect(result.isOk()).toBe(true);
      expect(result.value?.slug).toBe('demo');
      expect(service.getActiveRun(WORKSPACE)).toBeNull();
    });

    it('awaits prior aborted run checkpoint.pause cleanup before opening an immediate same-workspace restart', async () => {
      let releaseFirstPauseWrite!: () => void;
      const firstPauseWriteGate = new Promise<void>((res) => {
        releaseFirstPauseWrite = res;
      });
      let pauseWriteStarted!: () => void;
      const pauseWriteStartedPromise = new Promise<void>((res) => {
        pauseWriteStarted = res;
      });
      let releaseSecondPhase!: () => void;
      const secondPhaseGate = new Promise<void>((res) => {
        releaseSecondPhase = res;
      });
      let secondPhaseStarted!: () => void;
      const secondPhaseStartedPromise = new Promise<void>((res) => {
        secondPhaseStarted = res;
      });

      const origWriteManifest = storage.writeManifest.bind(storage);
      let delayedOnce = false;
      jest
        .spyOn(storage, 'writeManifest')
        .mockImplementation(async (slugDir, manifest) => {
          if (!delayedOnce && manifest.lifecycle === 'paused') {
            delayedOnce = true;
            pauseWriteStarted();
            await firstPauseWriteGate;
          }
          return origWriteManifest(slugDir, manifest);
        });

      scenarios = [
        hangingStream(),
        async function* () {
          secondPhaseStarted();
          await secondPhaseGate;
          await storage.writePhaseFile(SLUG_DIR, FILES[0], '# second p1');
          yield assistant('second p1');
          yield success('second p1');
        },
        ...FILES.slice(1).map((file) => agentWritesFile(file)),
      ];

      const firstPromise = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });
      while (execute.mock.calls.length < 1) {
        await Promise.resolve();
      }

      service.cancelAnalysis();
      const secondPromise = service.analyzeWorkspace(WORKSPACE, {
        mcpServerRunning: true,
      });

      // Wait until the aborted first run is in the middle of persisting its paused manifest.
      await pauseWriteStartedPromise;
      // Second run must NOT have started its phase yet while first run is still tearing down.
      expect(execute).toHaveBeenCalledTimes(1);

      releaseFirstPauseWrite();
      await secondPhaseStartedPromise;

      const firstResult = await firstPromise;
      expect(firstResult.isOk()).toBe(true);
      expect(firstResult.value?.lifecycle).toBe('paused');

      // Manifest on disk must belong to the active second run (`running`), never overwritten with `paused`.
      const onDisk = await storage.readManifest(SLUG_DIR);
      expect(onDisk?.kind).toBe('current');
      if (onDisk?.kind === 'current') {
        expect(onDisk.manifest.lifecycle).toBe('running');
        expect(onDisk.manifest.runId).toBe(
          service.getActiveRun(WORKSPACE)?.runId,
        );
        expect(onDisk.manifest.runId).not.toBe(firstResult.value?.runId);
      }

      releaseSecondPhase();
      const secondResult = await secondPromise;
      expect(secondResult.isOk()).toBe(true);
      expect(secondResult.value?.lifecycle).toBe('completed');
    });
  });
});
