/**
 * Provider sessions (Antigravity, Gemini API, Pi) and Codex (API) as source
 * and target of a carry-over, the saved copy, and the tab's own turns as the
 * fallback for a history the host cannot read.
 */

import 'reflect-metadata';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `chat-session.service` (imported for its constants) pulls the
// workspace-intelligence barrel, whose `import.meta.url` ts-jest cannot parse.
jest.mock('@ptah-extension/workspace-intelligence', () => ({
  ProjectType: {},
  Framework: {},
  MonorepoType: {},
  FileType: {},
  TreeSitterParserService: class TreeSitterParserServiceStub {},
  AstAnalysisService: class AstAnalysisServiceStub {},
  DependencyGraphService: class DependencyGraphServiceStub {},
  WorkspaceAnalyzerService: class WorkspaceAnalyzerServiceStub {},
  ContextService: class ContextServiceStub {},
  ContextOrchestrationService: class ContextOrchestrationServiceStub {},
  WorkspaceService: class WorkspaceServiceStub {},
  TokenCounterService: class TokenCounterServiceStub {},
  FileSystemService: class FileSystemServiceStub {},
  FileSystemError: class FileSystemErrorStub extends Error {},
  ProjectDetectorService: class ProjectDetectorServiceStub {},
  FrameworkDetectorService: class FrameworkDetectorServiceStub {},
  DependencyAnalyzerService: class DependencyAnalyzerServiceStub {},
  MonorepoDetectorService: class MonorepoDetectorServiceStub {},
  PatternMatcherService: class PatternMatcherServiceStub {},
  IgnorePatternResolverService: class IgnorePatternResolverServiceStub {},
  WorkspaceIndexerService: class WorkspaceIndexerServiceStub {},
  FileTypeClassifierService: class FileTypeClassifierServiceStub {},
  FileRelevanceScorerService: class FileRelevanceScorerServiceStub {},
  ContextSizeOptimizerService: class ContextSizeOptimizerServiceStub {},
  ContextEnrichmentService: class ContextEnrichmentServiceStub {},
}));

import {
  SessionRegistry,
  SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import {
  MESSAGE_TYPES,
  type BatchMessagePayload,
  type FlatStreamEventUnion,
  type SessionId,
} from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import { createMockModelSettings } from '../../../test-utils/mock-settings';
import { ChatStreamBroadcaster } from '../streaming/chat-stream-broadcaster.service';
import { ChatCarryOverOldSession } from './chat-carry-over-old-session';
import { ChatCarryOverService } from './chat-carry-over.service';
import { CARRY_OVER_SESSION_BUSY } from './chat-session.service';
import {
  CARRY_OVER_PROVIDER_SESSION_READ_TIMEOUT_MS,
  CARRY_OVER_READ_TIMEOUT_MS,
  type CarryOverTranscript,
} from './chat-carry-over-transcript';

const TEST_ROOT = mkdtempSync(join(tmpdir(), 'ptah-carry-over-ps-'));
afterAll(() => rmSync(TEST_ROOT, { recursive: true, force: true }));
const FOLDER = join(TEST_ROOT, 'project');
const PTAH = join(FOLDER, '.ptah');
beforeEach(() => {
  rmSync(FOLDER, { recursive: true, force: true });
  mkdirSync(FOLDER);
});
const SESSION_ID = '0d4c3f0e-6a51-4c55-9a8e-2d3f8c1b7a10' as SessionId;
const TAB_ID = '5b0f6c2e-1d7a-4f3b-8e9c-a1b2c3d4e5f6';
const COPY = `.ptah/carry-over/${SESSION_ID}.md`;
const SECRET = 'sk-ant-REDACTME0123456789abcdef';

const providerSession = (providerId: string, profile: string) => ({
  runtime: 'provider-session',
  seed: { providerId, profile },
});
const codex = (providerId: string) => ({
  runtime: 'codex-app-server',
  seed: { providerId },
});
const claude = {
  runtime: 'claude-sdk',
  model: 'default',
  providerProfile: undefined,
};

const providerSessionMetadata = (providerId: string, profile: string) => ({
  workspaceId: FOLDER,
  providerSessionExecution: {
    version: 1,
    runtime: 'provider-session',
    sessionId: SESSION_ID,
    providerId,
    workspaceId: FOLDER,
    providerSession: { profile },
  },
});
const codexMetadata = (providerId: string) => ({
  workspaceId: FOLDER,
  codexExecution: {
    version: 1,
    runtime: 'codex-app-server',
    sessionId: SESSION_ID,
    providerId,
    workspaceId: FOLDER,
    codex: { normalizedHome: '/home/u/.codex' },
  },
});

const transcript = (
  extra: Partial<CarryOverTranscript> = {},
): CarryOverTranscript => ({
  turns: [
    { role: 'user', text: 'Fix the parser', compactionSummary: false },
    { role: 'assistant', text: `Use ${SECRET}`, compactionSummary: false },
  ],
  windowCoversWholeHistory: true,
  startsAtCompactionSummary: false,
  ...extra,
});

interface Options {
  active: string;
  /** The live switch of a custom agent says off, whatever the stored record holds. */
  liveBackgroundUseOff?: boolean;
  execution?: unknown;
  prepareError?: Error;
  metadata?: unknown;
  keyStatus?: string;
  /** The host's last observation of the CLI; none by default. */
  observed?: unknown;
  /** The rows a new check answers with. */
  rows?: unknown;
  authBound?: boolean;
  read?: () => Promise<CarryOverTranscript>;
  /** One answer per busy check of the old session; idle after the last. */
  busy?: boolean[];
  oldSession?: ChatCarryOverOldSession;
}

function harness(opts: Options) {
  const logger = createMockLogger();
  const prepare = jest.fn(async () => {
    if (opts.prepareError) throw opts.prepareError;
    return opts.execution;
  });
  const isAuthenticated = jest.fn(async () => false);
  // As the real one: a hook that throws refuses the start with its fixed text.
  const startSession = jest.fn(
    async (
      _params: unknown,
      start: { onAdmitted: () => void },
    ): Promise<{ success: boolean; error?: string }> => {
      try {
        start.onAdmitted();
      } catch (error) {
        return { success: false, error: (error as Error).message };
      }
      return { success: true };
    },
  );
  const read = jest.fn(opts.read ?? (async () => transcript()));
  const status = jest.fn(async () => ({ status: opts.keyStatus ?? 'missing' }));
  const probe = jest.fn(async () => opts.rows ?? {});
  const busy = [...(opts.busy ?? [])];
  const isBusy = jest.fn(() => busy.shift() ?? false);
  // Set by a test for a turn that starts and ends between two busy checks.
  const turns = { newer: false, stop: jest.fn() };
  const watchTurns = jest.fn(() => ({
    started: () => turns.newer,
    stop: turns.stop,
  }));
  const release = jest.fn(async () => undefined);
  const detached = { reattach: jest.fn(), ended: jest.fn() };
  const detach = jest.fn(() => detached);
  const service = new ChatCarryOverService(
    logger as never,
    { startSession } as never,
    { resolveSessionFolder: jest.fn(async () => FOLDER) } as never,
    (opts.oldSession ?? { isBusy, watchTurns, detach, release }) as never,
    {
      get: jest.fn(
        async () =>
          opts.metadata ?? { providerId: 'anthropic', workspaceId: FOLDER },
      ),
      isBackgroundUseOff: jest.fn(
        async () => opts.liveBackgroundUseOff ?? false,
      ),
    } as never,
    { readCarryOverTranscript: read } as never,
    {} as never,
    createMockModelSettings() as never,
    {
      resolveActiveAuthForPath: () => ({
        authMethod: 'thirdParty',
        providerId: opts.active,
      }),
    } as never,
    { prepare, assertAuthorizedFolder: jest.fn() } as never,
    { isAuthenticated } as never,
    { status } as never,
    opts.authBound === false
      ? null
      : { readEligibility: () => opts.observed as never, probe },
  );
  const prompt = (): string =>
    (startSession.mock.calls as unknown as [{ prompt: string }][])[0][0].prompt;
  return {
    service,
    logger,
    prepare,
    isAuthenticated,
    startSession,
    read,
    status,
    probe,
    prompt,
    isBusy,
    turns,
    watchTurns,
    detach,
    detached,
    release,
  };
}

const check = { sessionId: SESSION_ID, workspacePath: FOLDER };
const launch = { ...check, tabId: TAB_ID };
const ANTIGRAVITY = {
  active: 'antigravity-cli',
  execution: providerSession('antigravity-cli', 'antigravity'),
};
const CHECKED_ON_OPEN = {
  installed: true,
  authenticated: false,
  authenticationCheckedOnOpen: true,
};

describe('ChatCarryOverService: provider sessions as target', () => {
  it.each([
    ['Antigravity', ANTIGRAVITY],
    [
      'Gemini (API)',
      {
        active: 'gemini-api',
        execution: providerSession('gemini-api', 'antigravity'),
      },
    ],
  ])(
    '%s is offered on the last observation, with no new check',
    async (_label, target) => {
      const h = harness({ ...target, observed: CHECKED_ON_OPEN });
      await expect(h.service.check(check)).resolves.toMatchObject({
        eligible: true,
        providerId: target.active,
      });
      expect(h.probe).not.toHaveBeenCalled();
      expect(h.startSession).not.toHaveBeenCalled();
      await expect(h.service.carryOver(launch)).resolves.toMatchObject({
        success: true,
        providerId: target.active,
        historyComplete: true,
      });
      expect(h.startSession).toHaveBeenCalledWith(
        expect.objectContaining({ tabId: TAB_ID, workspacePath: FOLDER }),
        expect.objectContaining({ expectedProviderId: target.active }),
      );
    },
  );

  it('Pi needs no CLI check: the resolution proves its model', async () => {
    const h = harness({
      active: 'ptah-pi',
      execution: providerSession('ptah-pi', 'pi'),
      authBound: false,
    });
    await expect(h.service.check(check)).resolves.toMatchObject({
      eligible: true,
    });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: true,
    });
    expect(h.probe).not.toHaveBeenCalled();
  });

  it.each([
    [
      'a CLI that is not installed',
      { observed: { installed: false, authenticated: false } },
    ],
    [
      'a signed-out CLI',
      { observed: { installed: true, authenticated: false } },
    ],
    ['no bound status probe', { authBound: false }],
    [
      'a refused resolution (no key, no Pi model)',
      { prepareError: new Error('AuthRequired') },
    ],
  ])('refuses %s, on the check and on the click', async (_label, options) => {
    const h = harness({ ...ANTIGRAVITY, ...options });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'NOT_ELIGIBLE',
    });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
  });

  it.each([
    [
      'starts when it is installed',
      { antigravity: CHECKED_ON_OPEN },
      { success: true },
    ],
    [
      'refuses when it is missing',
      { antigravity: { installed: false, authenticated: false } },
      {
        reason: 'NOT_ELIGIBLE',
      },
    ],
    ['refuses when the host has no row for it', {}, { reason: 'NOT_ELIGIBLE' }],
  ])(
    'without an observation the click checks the CLI and %s',
    async (_label, rows, expected) => {
      const h = harness({ ...ANTIGRAVITY, rows });
      await expect(h.service.check(check)).resolves.toMatchObject({
        eligible: true,
      });
      expect(h.probe).not.toHaveBeenCalled();
      await expect(h.service.carryOver(launch)).resolves.toMatchObject(
        expected,
      );
      expect(h.probe).toHaveBeenCalledTimes(1);
    },
  );
});

describe('ChatCarryOverService: Codex (API) as target', () => {
  it.each([
    ['saved', true],
    ['missing', false],
    ['unreadable', false],
  ])(
    'a %s key decides, not the ChatGPT sign-in',
    async (keyStatus, eligible) => {
      const h = harness({
        active: 'codex-api',
        execution: codex('codex-api'),
        keyStatus,
      });
      await expect(h.service.check(check)).resolves.toMatchObject({ eligible });
      expect(h.status).toHaveBeenCalledWith('codex-api');
      expect(h.isAuthenticated).not.toHaveBeenCalled();
    },
  );

  it('a saved API key does not make the ChatGPT connection ready', async () => {
    const h = harness({
      active: 'openai-codex',
      execution: codex('openai-codex'),
      keyStatus: 'saved',
    });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    expect(h.isAuthenticated).toHaveBeenCalledTimes(1);
  });
});

describe('ChatCarryOverService: native sessions as source', () => {
  it.each([
    [
      'Antigravity',
      () => providerSessionMetadata('antigravity-cli', 'antigravity'),
      'provider-session',
    ],
    [
      'Gemini (API)',
      () => providerSessionMetadata('gemini-api', 'antigravity'),
      'provider-session',
    ],
    ['Pi', () => providerSessionMetadata('ptah-pi', 'pi'), 'provider-session'],
    ['Codex (API)', () => codexMetadata('codex-api'), 'codex-native'],
  ])('%s continues on Claude', async (_label, metadata, source) => {
    const h = harness({
      active: 'anthropic',
      execution: claude,
      metadata: metadata(),
    });
    await expect(h.service.check(check)).resolves.toMatchObject({
      eligible: true,
    });
    expect(h.read).not.toHaveBeenCalled();
    await expect(h.service.carryOver(launch)).resolves.toEqual({
      success: true,
      providerId: 'anthropic',
      providerName: 'Claude',
      historyComplete: true,
    });
    expect(h.read).toHaveBeenCalledTimes(1);
    expect(h.logger.info).toHaveBeenCalledWith(
      '[carry-over] started',
      expect.objectContaining({ source }),
    );
  });

  it('refuses an identity the host cannot restore', async () => {
    const h = harness({
      active: 'anthropic',
      execution: claude,
      metadata: providerSessionMetadata('antigravity-cli', 'pi'),
    });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    expect(h.prepare).not.toHaveBeenCalled();
  });
});

describe('ChatCarryOverService: saved copy', () => {
  const claudeToCodexApi = {
    active: 'codex-api',
    execution: codex('codex-api'),
    keyStatus: 'saved',
  };
  const long = () =>
    transcript({
      turns: Array.from({ length: 60 }, (_, i) => ({
        role: i % 2 ? ('assistant' as const) : ('user' as const),
        text: `turn-${i} ` + 'x'.repeat(2_000),
        compactionSummary: false,
      })),
    });

  it('is written redacted and named in the prompt, from one read', async () => {
    const h = harness(claudeToCodexApi);
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      historyComplete: true,
    });
    const copy = readFileSync(join(FOLDER, COPY), 'utf8');
    expect(copy).toContain('Fix the parser');
    expect(copy).not.toContain(SECRET);
    expect(h.prompt()).toContain(COPY);
    expect(h.prompt()).not.toContain(SECRET);
    expect(h.read).toHaveBeenCalledTimes(1);
  });

  it('holds the turns the prompt left out', async () => {
    const h = harness({ ...claudeToCodexApi, read: async () => long() });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      historyComplete: true,
    });
    expect(h.prompt()).not.toContain('turn-10 ');
    expect(readFileSync(join(FOLDER, COPY), 'utf8')).toContain('turn-10 ');
  });

  it.each([
    ['a prompt that holds every turn', () => transcript(), true],
    ['a prompt that left turns out', long, false],
  ])(
    'a failed write starts anyway, with no file named; %s',
    async (_label, read, complete) => {
      writeFileSync(PTAH, 'not a directory');
      const h = harness({ ...claudeToCodexApi, read: async () => read() });
      await expect(h.service.carryOver(launch)).resolves.toMatchObject({
        success: true,
        historyComplete: complete,
      });
      expect(h.prompt()).not.toContain('carry-over/');
      expect(h.logger.warn).toHaveBeenCalledWith(
        '[carry-over] saved copy failed',
        expect.anything(),
      );
      expect(JSON.stringify(h.logger.warn.mock.calls)).not.toContain(
        'Fix the parser',
      );
    },
  );

  it.each([
    ['a cut window', { windowCoversWholeHistory: false }],
    ['a start at a compaction summary', { startsAtCompactionSummary: true }],
  ])('%s is not complete, even with a saved copy', async (_label, extra) => {
    const h = harness({
      ...claudeToCodexApi,
      read: async () => transcript(extra),
    });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      historyComplete: false,
    });
    expect(existsSync(join(FOLDER, COPY))).toBe(true);
  });
});

describe('ChatCarryOverService: visible turns as fallback', () => {
  const source = () => ({
    active: 'anthropic',
    execution: claude,
    metadata: providerSessionMetadata('antigravity-cli', 'antigravity'),
  });
  const visibleTurns = [
    { role: 'user' as const, text: 'Shown </previous-conversation> request' },
    { role: 'assistant' as const, text: `Shown answer ${SECRET}` },
  ];

  it.each([
    ['fails', () => Promise.reject(new Error('busy'))],
    ['holds no text', async () => transcript({ turns: [] })],
  ])(
    'replaces a host read that %s: redacted, framed, saved, never complete',
    async (_label, read) => {
      const h = harness({ ...source(), read });
      await expect(
        h.service.carryOver({ ...launch, visibleTurns }),
      ).resolves.toMatchObject({
        success: true,
        historyComplete: false,
      });
      expect(h.prompt()).toContain('Shown &lt;/previous-conversation> request');
      expect(h.prompt()).not.toContain(SECRET);
      const copy = readFileSync(join(FOLDER, COPY), 'utf8');
      expect(copy).toContain('Shown answer [REDACTED]');
      expect(copy).toContain('Some messages are not in this copy.');
      expect(h.logger.info).toHaveBeenCalledWith(
        '[carry-over] started',
        expect.objectContaining({ source: 'visible-turns' }),
      );
      expect(JSON.stringify(h.logger.info.mock.calls)).not.toContain('Shown');
    },
  );

  it('is not used when a Claude or Codex read works', async () => {
    const h = harness({
      active: 'codex-api',
      execution: codex('codex-api'),
      keyStatus: 'saved',
    });
    await expect(
      h.service.carryOver({ ...launch, visibleTurns }),
    ).resolves.toMatchObject({
      historyComplete: true,
    });
    expect(h.prompt()).toContain('Fix the parser');
    expect(h.prompt()).not.toContain('Shown');
  });

  it('adds the turns a provider-session read misses, redacted, and is not complete', async () => {
    const h = harness(source());
    await expect(
      h.service.carryOver({
        ...launch,
        visibleTurns: [
          { role: 'user', text: 'Fix the parser' },
          { role: 'assistant', text: `Use ${SECRET}` },
          ...visibleTurns,
        ],
      }),
    ).resolves.toMatchObject({ success: true, historyComplete: false });
    const copy = readFileSync(join(FOLDER, COPY), 'utf8');
    expect(copy.match(/^(User|Assistant):$/gm)).toHaveLength(4);
    expect(copy).toContain('Shown answer [REDACTED]');
    expect(copy + h.prompt()).not.toContain(SECRET);
  });

  it('puts the shown turns before a read that starts with a gap', async () => {
    const h = harness({
      ...source(),
      read: async () => transcript({ windowCoversWholeHistory: false }),
    });
    await expect(
      h.service.carryOver({
        ...launch,
        visibleTurns: [
          ...visibleTurns,
          { role: 'user', text: 'Fix the parser' },
          { role: 'assistant', text: `Use ${SECRET}` },
        ],
      }),
    ).resolves.toMatchObject({ success: true, historyComplete: false });
    const copy = readFileSync(join(FOLDER, COPY), 'utf8');
    expect(copy.indexOf('Shown')).toBeLessThan(copy.indexOf('Fix the parser'));
    expect(h.prompt().indexOf('Shown')).toBeLessThan(
      h.prompt().indexOf('Fix the parser'),
    );
  });

  it('leaves a provider-session read that holds every shown turn complete', async () => {
    const h = harness(source());
    await expect(
      h.service.carryOver({
        ...launch,
        visibleTurns: [{ role: 'user', text: 'Fix the parser' }],
      }),
    ).resolves.toMatchObject({ historyComplete: true });
  });

  it.each([undefined, [], [{ role: 'user' as const, text: '  ' }]])(
    'an unreadable history stays HISTORY_UNREADABLE with %j',
    async (turns) => {
      const h = harness({
        ...source(),
        read: () => Promise.reject(new Error('busy')),
      });
      await expect(
        h.service.carryOver({
          ...launch,
          ...(turns ? { visibleTurns: turns } : {}),
        }),
      ).resolves.toMatchObject({
        success: false,
        reason: 'HISTORY_UNREADABLE',
      });
      expect(h.startSession).not.toHaveBeenCalled();
      expect(existsSync(PTAH)).toBe(false);
    },
  );

  it.each([
    ['a provider session', source, CARRY_OVER_PROVIDER_SESSION_READ_TIMEOUT_MS],
    [
      'a Claude session',
      () => ({
        active: 'codex-api',
        execution: codex('codex-api'),
        keyStatus: 'saved',
      }),
      CARRY_OVER_READ_TIMEOUT_MS,
    ],
  ])(
    'a hanging read of %s is aborted at its bound',
    async (_label, options, bound) => {
      const timeouts = jest.spyOn(globalThis, 'setTimeout');
      try {
        let signal: AbortSignal | undefined;
        const h = harness(options());
        h.read.mockImplementation(((
          _id: string,
          _folder: string,
          o: { signal: AbortSignal },
        ) => {
          signal = o.signal;
          return new Promise(() => undefined);
        }) as never);
        const pending = h.service.carryOver({ ...launch, visibleTurns });
        while (!signal) await new Promise((resolve) => setImmediate(resolve));
        const expire = timeouts.mock.calls.find(
          ([, ms]) => ms === bound,
        )?.[0] as () => void;
        expect(signal.aborted).toBe(false);
        expire();
        await expect(pending).resolves.toMatchObject({
          success: true,
          historyComplete: false,
        });
        expect(signal.aborted).toBe(true);
      } finally {
        timeouts.mockRestore();
      }
    },
  );
});

describe('ChatCarryOverService: the old session', () => {
  const provider = {
    active: 'anthropic',
    execution: claude,
    metadata: providerSessionMetadata('antigravity-cli', 'antigravity'),
  };
  const claudeSource = {
    active: 'codex-api',
    execution: codex('codex-api'),
    keyStatus: 'saved',
  };
  const codexSource = {
    active: 'anthropic',
    execution: claude,
    metadata: codexMetadata('openai-codex'),
  };

  it.each([
    ['provider', provider],
    ['Claude', claudeSource],
    ['Codex', codexSource],
  ])(
    'a %s session is ended after the new chat started',
    async (_label, source) => {
      const h = harness(source);
      await expect(h.service.carryOver(launch)).resolves.toMatchObject({
        success: true,
      });
      expect(h.release).toHaveBeenCalledWith(SESSION_ID, TAB_ID);
      expect(h.release.mock.invocationCallOrder[0]).toBeGreaterThan(
        h.startSession.mock.invocationCallOrder[0],
      );
    },
  );

  it('an end that fails is logged and does not fail the switch', async () => {
    const h = harness(provider);
    h.release.mockRejectedValue(new Error('gone'));
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: true,
    });
    await new Promise((settled) => setImmediate(settled));
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[carry-over] old session release failed',
      expect.objectContaining({ sessionId: SESSION_ID }),
    );
  });

  it('stays when the new chat did not start', async () => {
    const h = harness(provider);
    h.startSession.mockResolvedValue({ success: false });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: false,
    });
    expect(h.release).not.toHaveBeenCalled();
  });

  it.each([
    ['is refused', async () => ({ success: false })],
    [
      'throws',
      async () => {
        throw new Error('gone');
      },
    ],
  ])(
    'gets the tab back when the admitted start %s',
    async (_label, outcome) => {
      const h = harness(claudeSource);
      h.startSession.mockImplementation((async (
        _params: unknown,
        start: { onAdmitted: () => void },
      ) => {
        start.onAdmitted();
        return outcome();
      }) as never);
      await expect(h.service.carryOver(launch)).resolves.toMatchObject({
        reason: 'START_FAILED',
      });
      expect(h.detach).toHaveBeenCalledWith(SESSION_ID, TAB_ID);
      expect(h.detached.reattach).toHaveBeenCalledTimes(1);
      expect(h.detached.ended).not.toHaveBeenCalled();
    },
  );

  it('a turn that began while the launch was prepared refuses it', async () => {
    const h = harness({ ...claudeSource, busy: [false, false, true] });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'IN_FLIGHT',
    });
    expect(h.startSession).toHaveBeenCalled();
    expect(h.detach).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it('a turn that began after the admission is ended with its session, and logged', async () => {
    const h = harness({ ...claudeSource, busy: [false, false, false, true] });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: true,
    });
    await new Promise((settled) => setImmediate(settled));
    expect(h.release).toHaveBeenCalledWith(SESSION_ID, TAB_ID);
    expect(h.detached.ended).toHaveBeenCalledTimes(1);
    expect(h.detached.reattach).not.toHaveBeenCalled();
    expect(h.logger.warn).toHaveBeenCalledWith(
      '[carry-over] old session was in a turn or had queued input at its release',
      { sessionId: SESSION_ID, tabId: TAB_ID },
    );
  });

  it('a running turn refuses the launch before anything is read', async () => {
    const h = harness({ ...claudeSource, busy: [true] });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'IN_FLIGHT',
    });
    expect(h.isBusy).toHaveBeenCalledWith(SESSION_ID);
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
    // The refusal holds nothing: the next click works.
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: true,
    });
  });

  it('a turn that started and ended during the read refuses the start', async () => {
    const h = harness(claudeSource);
    h.read.mockImplementationOnce(async () => {
      expect(h.watchTurns).toHaveBeenCalledWith(SESSION_ID);
      h.turns.newer = true;
      return transcript();
    });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'IN_FLIGHT',
    });
    expect(h.startSession).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
    expect(h.turns.stop).toHaveBeenCalledTimes(1);
  });

  it('a turn that started and ended while the launch was prepared refuses it', async () => {
    const h = harness(claudeSource);
    h.startSession.mockImplementationOnce(async (_params, start) => {
      h.turns.newer = true;
      expect(() => start.onAdmitted()).toThrow();
      return { success: false, error: CARRY_OVER_SESSION_BUSY };
    });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'IN_FLIGHT',
    });
    expect(h.detach).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });

  it('a turn that began during the read refuses the start', async () => {
    const h = harness({ ...claudeSource, busy: [false, true] });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'IN_FLIGHT',
    });
    expect(h.read).toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
    expect(h.release).not.toHaveBeenCalled();
  });
});

describe('ChatCarryOverService: Claude to another Claude-SDK provider on one tab', () => {
  const NEW_ID = '1e5d4a1f-7b62-4d66-8b9f-3e4a9d2c8b21' as SessionId;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

  /** A session's stream: the test sends events, the record's abort ends it. */
  function liveStream(sessionId: SessionId, signal: AbortSignal) {
    const queue: FlatStreamEventUnion[] = [];
    let wake = () => undefined as void;
    signal.addEventListener('abort', () => wake());
    const send = (eventType: string) => {
      queue.push({
        id: `${sessionId}:${eventType}`,
        eventType,
        timestamp: 1,
        sessionId,
        messageId: 'm',
      } as unknown as FlatStreamEventUnion);
      wake();
    };
    async function* stream(): AsyncGenerator<FlatStreamEventUnion> {
      while (!signal.aborted) {
        const event = queue.shift();
        if (event) yield event;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
      throw new Error('Operation aborted');
    }
    return { send, stream: stream() };
  }

  /** The real registry, broadcaster and old-session service, with one idle old chat. */
  async function liveTab(keyedBy: 'tab' | 'session') {
    const logger = createMockLogger();
    const registry = new SessionRegistry(logger as never);
    const sent: [string, Record<string, unknown>][] = [];
    const adapter = {
      getSessionToken: (id: string) => registry.getToken(id),
      isSessionActive: (id: string) => registry.find(id) !== undefined,
      endSession: async () => undefined,
      endSessionIfTokenMatches: async (id: string, token: string) => {
        const record = registry.find(id);
        if (record?.token !== token) return false;
        record.abortController.abort();
        registry.remove(record);
        return true;
      },
    };
    const broadcaster = new ChatStreamBroadcaster(
      logger as never,
      {
        sendMessage: async () => undefined,
        broadcastMessage: async (
          type: string,
          payload: Record<string, unknown>,
        ) => {
          // Two or more chunks travel in one envelope.
          if (type !== MESSAGE_TYPES.BATCH) sent.push([type, payload]);
          else
            for (const inner of (payload as unknown as BatchMessagePayload)
              .events)
              sent.push([inner.type, inner.payload as Record<string, unknown>]);
        },
      } as never,
      adapter as never,
      { update: jest.fn() } as never,
      { captureException: jest.fn() } as never,
      {} as never,
      { hasSession: () => false, deleteSession: () => undefined } as never,
      new SessionTurnStateRegistry(),
    );
    const start = (id: SessionId, key: 'tab' | 'session') => {
      const controller = new AbortController();
      registry.register(
        TAB_ID,
        {} as never,
        controller,
        key === 'session' ? id : undefined,
      );
      if (key === 'tab') registry.bindRealSessionId(TAB_ID, id);
      const live = liveStream(id, controller.signal);
      const running = broadcaster.streamEventsToWebview(
        (key === 'tab' ? TAB_ID : id) as SessionId,
        live.stream,
        TAB_ID,
      );
      live.send('message_start');
      live.send('message_complete');
      return { ...live, running };
    };
    const old = start(SESSION_ID, keyedBy);
    await settle();
    sent.length = 0;
    const h = harness({
      active: 'openrouter',
      execution: claude,
      metadata: { providerId: 'anthropic', workspaceId: FOLDER },
      oldSession: new ChatCarryOverOldSession(
        { findMatches: (id: string) => registry.findMatches(id) },
        adapter as never,
        broadcaster,
      ),
    });
    /** What names the tab, without the new session's own events. */
    const oldOnTab = () =>
      sent.filter(([, payload]) => {
        const event = payload['event'] as { sessionId?: string } | undefined;
        return payload['tabId'] === TAB_ID && event?.sessionId !== NEW_ID;
      });
    return { h, registry, broadcaster, sent, start, old, oldOnTab };
  }

  it.each(['tab', 'session'] as const)(
    'the displaced chat (stream keyed by %s id) sends the tab nothing',
    async (keyedBy) => {
      const t = await liveTab(keyedBy);
      t.h.startSession.mockImplementation(async (_params, launched) => {
        launched.onAdmitted();
        t.start(NEW_ID, 'tab').send('message_start');
        return { success: true };
      });
      await expect(t.h.service.carryOver(launch)).resolves.toMatchObject({
        success: true,
      });
      await t.old.running;
      await settle();

      // The new loop is keyed by the tab id, so its own completion names that id.
      const completions = t
        .oldOnTab()
        .filter(([type]) => type === 'chat:complete');
      expect(completions).toHaveLength(1);
      expect(t.oldOnTab()).toEqual(completions);
      expect(t.sent).toContainEqual([
        'chat:sessionEnded',
        { sessionId: SESSION_ID },
      ]);
      expect(t.registry.find(SESSION_ID)).toBeUndefined();
      expect(t.registry.find(TAB_ID)?.realSessionId).toBe(NEW_ID);
      expect(t.broadcaster.isStreaming(TAB_ID)).toBe(true);
      t.registry.find(TAB_ID)?.abortController.abort();
    },
  );

  it.each(['tab', 'session'] as const)(
    'the old chat (stream keyed by %s id) still streams after a failed start',
    async (keyedBy) => {
      const t = await liveTab(keyedBy);
      t.h.startSession.mockImplementation(async (_params, launched) => {
        launched.onAdmitted();
        return { success: false };
      });
      await expect(t.h.service.carryOver(launch)).resolves.toMatchObject({
        success: false,
      });
      t.old.send('message_start');
      t.old.send('message_complete');
      await settle();
      expect(t.oldOnTab().map(([type]) => type)).toEqual([
        'chat:chunk',
        'chat:chunk',
        'chat:complete',
      ]);
      t.registry.find(TAB_ID)?.abortController.abort();
      await t.old.running;
      expect(t.sent).toContainEqual([
        'chat:sessionEnded',
        { tabId: TAB_ID, sessionId: SESSION_ID },
      ]);
    },
  );
});

describe('ChatCarryOverService: sessions closed to background use', () => {
  const open = providerSessionMetadata('kimi', 'kimi');

  it('does not offer, read or carry a marked session', async () => {
    const h = harness({
      ...ANTIGRAVITY,
      observed: CHECKED_ON_OPEN,
      metadata: { ...open, backgroundUse: 'off' },
    });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      success: false,
      reason: 'NOT_ELIGIBLE',
    });
    expect(h.read).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
  });

  it('does not offer a session whose live switch says off', async () => {
    const h = harness({
      ...ANTIGRAVITY,
      observed: CHECKED_ON_OPEN,
      metadata: open,
      liveBackgroundUseOff: true,
    });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    expect(h.read).not.toHaveBeenCalled();
  });

  it('offers the same session without the mark', async () => {
    const h = harness({
      ...ANTIGRAVITY,
      observed: CHECKED_ON_OPEN,
      metadata: open,
    });
    await expect(h.service.check(check)).resolves.toMatchObject({
      eligible: true,
    });
  });
});

describe('a custom ACP agent as the target', () => {
  it('is refused before the old chat is read', async () => {
    const h = harness({
      active: 'acp-mine',
      execution: providerSession('acp-mine', 'custom-acp'),
      metadata: codexMetadata('openai-codex'),
      rows: { 'custom-acp': { installed: true, authenticated: true } },
    });
    await expect(h.service.check(check)).resolves.toEqual({ eligible: false });
    await expect(h.service.carryOver(launch)).resolves.toMatchObject({
      reason: 'NOT_ELIGIBLE',
    });
    expect(h.prepare).not.toHaveBeenCalled();
    expect(h.read).not.toHaveBeenCalled();
    expect(h.startSession).not.toHaveBeenCalled();
  });
});
