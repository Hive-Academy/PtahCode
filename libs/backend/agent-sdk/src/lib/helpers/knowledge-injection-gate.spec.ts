/**
 * The knowledge `PreToolUse` seam, proved against PTAH'S REAL HOOK BUILDER.
 *
 * The SDK spike already showed that a `PreToolUse` matcher fires and that its
 * `additionalContext` reaches the model. That is not the question these specs
 * answer. Ptah composes SIX `PreToolUse` hooks — the command-center gate, the
 * SendMessage budget gate, the matcher-less paused-tool gate, the gateway gate,
 * the cron approval gate and this one — and five of them exist to DECIDE a
 * permission. So the question is whether the knowledge block survives that
 * merge, and whether a deny can drop it.
 *
 * Every spec here therefore runs `SdkQueryOptionsBuilder.build()` — the real
 * one, with the real composition order — and then drives the composed array the
 * way the CLI does: every matcher whose pattern matches the tool name (a
 * matcher-less entry matches everything), each of its hooks called with the
 * same `PreToolUse` input.
 */
import 'reflect-metadata';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IKnowledgeDecisionResolver,
  KnowledgeDecisionContext,
} from '@ptah-extension/knowledge-contracts';
import type { AISessionConfig, AuthEnv } from '@ptah-extension/shared';
import type {
  HookCallbackMatcher,
  HookInput,
  SyncHookJSONOutput,
} from '../types/sdk-types/claude-sdk.types';
import { SdkQueryOptionsBuilder } from './sdk-query-options-builder';
import {
  KNOWLEDGE_INJECTION_HOOK_MATCHER,
  isKnowledgeInjectionTool,
  knowledgeQueryFromToolInput,
} from './knowledge-injection-gate';

const BLOCK = '<<knowledge>>\nTenancy: pooled [doc:a#1]\n<</knowledge>>';
const DENIED_TOOL = 'AskUserQuestion';

interface SpecLogger {
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
  debug: jest.Mock;
}

function makeSpecLogger(): SpecLogger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
}

function acceptedDecision(): KnowledgeDecisionContext {
  return {
    branch: 'product-accepted',
    tenancyModel: 'pooled',
    classes: {},
    choice: 'pooled',
    conditions: [],
    resolvedByFallback: false,
    provenance: 'record',
  };
}

interface Harness {
  readonly builder: SdkQueryOptionsBuilder;
  readonly logger: SpecLogger;
  readonly buildBlock: jest.Mock;
  readonly resolveForTool: jest.Mock;
  /** True once the matcher-less paused-tool gate has denied a call. */
  readonly denials: string[];
}

/**
 * The real builder with real collaborators where it matters.
 *
 * `budgetToolDenial` denies `AskUserQuestion`, so the deny-coexistence specs
 * exercise the genuine `pausedToolGate` and not a stand-in for it.
 */
function makeHarness(
  options: {
    readonly injector?: boolean;
    readonly decisions?: boolean;
    readonly block?: string;
    readonly decisionError?: Error;
  } = {},
): Harness {
  const logger = makeSpecLogger();
  const denials: string[] = [];
  const buildBlock = jest.fn().mockResolvedValue(options.block ?? BLOCK);
  const resolveForTool = options.decisionError
    ? jest.fn().mockRejectedValue(options.decisionError)
    : jest.fn().mockResolvedValue(acceptedDecision());

  const permissionHandler = {
    createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    budgetSendMessageRefusal: jest.fn(() => undefined),
    budgetToolDenial: jest.fn(async (toolName: string) => {
      if (toolName !== DENIED_TOOL) return undefined;
      denials.push(toolName);
      return 'Ptah budget monitor paused new work tools.';
    }),
    logBudgetSendMessageHookDenial: jest.fn(),
  };
  const noHooks = { createHooks: jest.fn().mockReturnValue({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const injector = options.injector === false ? undefined : { buildBlock };
  const decisions: IKnowledgeDecisionResolver | undefined =
    options.decisions === false
      ? undefined
      : ({ resolveForTool } as unknown as IKnowledgeDecisionResolver);

  const builder = Object.assign(
    new ctor(
      logger as unknown as Logger,
      permissionHandler,
      noHooks,
      {
        getConfig: jest
          .fn()
          .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
      },
      noHooks,
      noHooks,
      fakeProviderEnvResolver({} as AuthEnv),
      { resolveModelId: jest.fn((m: string) => m || 'claude-sonnet-4') },
      {
        buildBlock: jest.fn().mockResolvedValue(''),
        buildSessionStartBlock: jest.fn().mockResolvedValue(''),
        buildCorpusBlock: jest.fn().mockResolvedValue(''),
      },
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      noHooks,
      // codeSymbolPromptInjector … authEnvProvider: absent on this host.
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      injector,
      decisions,
    ),
    {
      mcpCallerCredentials: {
        issue: jest.fn().mockReturnValue('test-token'),
        revokeSubject: jest.fn(),
      },
    },
  );
  return { builder, logger, buildBlock, resolveForTool, denials };
}

async function buildPreToolUse(
  harness: Harness,
): Promise<readonly HookCallbackMatcher[]> {
  const sessionConfig = {
    model: 'claude-sonnet-4',
    projectPath: '/tmp/ws',
    tabId: 'tab-fixture',
  } as AISessionConfig;
  const userMessageStream = (async function* () {
    // Intentionally empty: `build()` attaches the stream, it does not read it.
  })();
  const cfg = await harness.builder.build({
    userMessageStream,
    abortController: new AbortController(),
    sessionConfig,
    sessionId: 'session-1',
  });
  return cfg.options.hooks?.PreToolUse ?? [];
}

/**
 * Drive the composed array the way the CLI does, and return EVERY output in
 * composition order. Nothing is merged here: the point of these specs is what
 * each hook contributed, so a later spec can prove nothing overwrote anything.
 */
async function runPreToolUse(
  matchers: readonly HookCallbackMatcher[],
  toolName: string,
  toolInput: Record<string, unknown>,
): Promise<readonly SyncHookJSONOutput[]> {
  const hookInput = {
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    tool_use_id: 'toolu_1',
    session_id: 'session-1',
    transcript_path: '/tmp/t.jsonl',
    cwd: '/tmp/ws',
    permission_mode: 'default',
  } as unknown as HookInput;
  const controller = new AbortController();
  const outputs: SyncHookJSONOutput[] = [];
  for (const entry of matchers) {
    if (
      entry.matcher !== undefined &&
      !new RegExp(entry.matcher).test(toolName)
    ) {
      continue;
    }
    for (const hook of entry.hooks) {
      outputs.push(
        (await hook(hookInput, 'toolu_1', {
          signal: controller.signal,
        })) as SyncHookJSONOutput,
      );
    }
  }
  return outputs;
}

function contextsOf(outputs: readonly SyncHookJSONOutput[]): readonly string[] {
  return outputs
    .map((output) => {
      const specific = output.hookSpecificOutput;
      return specific && 'additionalContext' in specific
        ? specific.additionalContext
        : undefined;
    })
    .filter((value): value is string => typeof value === 'string');
}

function decisionsOf(
  outputs: readonly SyncHookJSONOutput[],
): readonly string[] {
  return outputs
    .map((output) => {
      const specific = output.hookSpecificOutput;
      return specific && 'permissionDecision' in specific
        ? (specific.permissionDecision as string | undefined)
        : undefined;
    })
    .filter((value): value is string => typeof value === 'string');
}

const ASK = {
  questions: [
    {
      question: 'Which tenancy model should the service use?',
      header: 'Tenancy',
      options: [{ label: 'Pooled' }, { label: 'Silo' }],
    },
  ],
};

describe('knowledge PreToolUse seam in the real SdkQueryOptionsBuilder', () => {
  it('composes a knowledge matcher after every permission gate', async () => {
    const matchers = await buildPreToolUse(makeHarness());
    const index = matchers.findIndex(
      (entry) => entry.matcher === KNOWLEDGE_INJECTION_HOOK_MATCHER,
    );
    expect(index).toBeGreaterThan(-1);
    // The matcher-less paused-tool gate is the permission hook that runs on
    // every call; knowledge must not be composed ahead of it.
    const pausedGate = matchers.findIndex(
      (entry) => entry.matcher === undefined,
    );
    expect(pausedGate).toBeGreaterThan(-1);
    expect(index).toBeGreaterThan(pausedGate);
  });

  it('composes no knowledge matcher without an injector', async () => {
    const matchers = await buildPreToolUse(makeHarness({ injector: false }));
    expect(
      matchers.some((e) => e.matcher === KNOWLEDGE_INJECTION_HOOK_MATCHER),
    ).toBe(false);
  });

  it('composes no knowledge matcher without a decision resolver', async () => {
    const matchers = await buildPreToolUse(makeHarness({ decisions: false }));
    expect(
      matchers.some((e) => e.matcher === KNOWLEDGE_INJECTION_HOOK_MATCHER),
    ).toBe(false);
  });

  it('delivers additionalContext through the composed array for AskUserQuestion', async () => {
    const harness = makeHarness();
    const matchers = await buildPreToolUse(harness);
    const outputs = await runPreToolUse(matchers, 'AskUserQuestion', ASK);
    expect(contextsOf(outputs)).toEqual([BLOCK]);
    expect(harness.buildBlock).toHaveBeenCalledWith(
      expect.objectContaining({
        seam: 'ask-user-question',
        toolName: 'AskUserQuestion',
        sessionId: 'session-1',
        workspaceRoot: '/tmp/ws',
      }),
    );
  });

  it('keeps the block when a permission gate denies the very same call', async () => {
    const harness = makeHarness();
    const matchers = await buildPreToolUse(harness);
    const outputs = await runPreToolUse(matchers, DENIED_TOOL, ASK);
    // The real paused-tool gate denied this call …
    expect(harness.denials).toEqual([DENIED_TOOL]);
    expect(decisionsOf(outputs)).toEqual(['deny']);
    // … and the knowledge block is still there, in its own output.
    expect(contextsOf(outputs)).toEqual([BLOCK]);
    const knowledgeOutput = outputs.find((output) => {
      const specific = output.hookSpecificOutput;
      return specific && 'additionalContext' in specific;
    });
    // The two never share an output object, so neither can overwrite the other.
    expect(knowledgeOutput?.hookSpecificOutput).not.toHaveProperty(
      'permissionDecision',
    );
  });

  it('never returns a permission decision of its own', async () => {
    const harness = makeHarness();
    const matchers = await buildPreToolUse(harness);
    const knowledge = matchers.find(
      (entry) => entry.matcher === KNOWLEDGE_INJECTION_HOOK_MATCHER,
    );
    const outputs = await runPreToolUse(
      knowledge ? [knowledge] : [],
      'AskUserQuestion',
      ASK,
    );
    expect(decisionsOf(outputs)).toEqual([]);
    expect(contextsOf(outputs)).toEqual([BLOCK]);
  });

  it.each(['ptah_artifact_publish', 'mcp__ptah__ptah_artifact_publish'])(
    'injects on the wizard decision page published as %s',
    async (toolName) => {
      const harness = makeHarness();
      const matchers = await buildPreToolUse(harness);
      const outputs = await runPreToolUse(matchers, toolName, {
        title: 'Tenancy model for the new service',
        markdown: '# Pick one',
      });
      expect(contextsOf(outputs)).toEqual([BLOCK]);
      expect(harness.buildBlock).toHaveBeenCalledWith(
        expect.objectContaining({
          seam: 'artifact-publish',
          query: 'Tenancy model for the new service',
        }),
      );
    },
  );

  it('adds nothing for a tool neither seam owns', async () => {
    const harness = makeHarness();
    const matchers = await buildPreToolUse(harness);
    const outputs = await runPreToolUse(matchers, 'Read', { file_path: '/a' });
    expect(contextsOf(outputs)).toEqual([]);
    expect(harness.buildBlock).not.toHaveBeenCalled();
  });

  it('adds nothing, and warns, when the decision record cannot be read', async () => {
    const harness = makeHarness({
      decisionError: new Error('record unreadable'),
    });
    const matchers = await buildPreToolUse(harness);
    const outputs = await runPreToolUse(matchers, 'AskUserQuestion', ASK);
    expect(contextsOf(outputs)).toEqual([]);
    expect(harness.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('Knowledge injection failed'),
      expect.objectContaining({ toolName: 'AskUserQuestion' }),
    );
  });

  it('adds nothing when the injector returns an empty block', async () => {
    const harness = makeHarness({ block: '' });
    const matchers = await buildPreToolUse(harness);
    const outputs = await runPreToolUse(matchers, 'AskUserQuestion', ASK);
    expect(contextsOf(outputs)).toEqual([]);
  });
});

describe('knowledge seam tool matching', () => {
  it.each([
    ['AskUserQuestion', true],
    ['ptah_artifact_publish', true],
    ['mcp__ptah__ptah_artifact_publish', true],
    ['Bash', false],
    ['ptah_artifact_publish_v2', false],
    ['AskUserQuestionNow', false],
  ])('%s is a knowledge seam tool: %s', (toolName, expected) => {
    expect(isKnowledgeInjectionTool(toolName)).toBe(expected);
    expect(new RegExp(KNOWLEDGE_INJECTION_HOOK_MATCHER).test(toolName)).toBe(
      expected,
    );
  });

  it('builds the query from the question, header and option labels', () => {
    expect(knowledgeQueryFromToolInput('AskUserQuestion', ASK)).toBe(
      'Which tenancy model should the service use? Tenancy Pooled Silo',
    );
  });

  it('builds the publish query from the title and never the body', () => {
    const query = knowledgeQueryFromToolInput('ptah_artifact_publish', {
      title: 'Billing model',
      html: '<h1>do not retrieve this</h1>',
    });
    expect(query).toBe('Billing model');
  });

  it('returns an empty query for input with nothing to search on', () => {
    expect(knowledgeQueryFromToolInput('AskUserQuestion', {})).toBe('');
    expect(knowledgeQueryFromToolInput('AskUserQuestion', null)).toBe('');
    expect(
      knowledgeQueryFromToolInput('ptah_artifact_publish', { html: 'x' }),
    ).toBe('');
  });
});
