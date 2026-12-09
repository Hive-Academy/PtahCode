import 'reflect-metadata';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  type AuthEnv,
} from '@ptah-extension/shared';
import {
  SdkQueryOptionsBuilder,
  type QueryOptionsInput,
} from './sdk-query-options-builder';

const WORKSPACE = join(tmpdir(), 'ptah-claude-prompt-golden-workspace');
const FIXTURE_PATH = join(
  __dirname,
  '__fixtures__',
  'sdk-query-options-builder.golden.json',
);

interface GoldenFixture {
  sha256: Record<string, string>;
  representativePayloads: Record<string, unknown>;
}

// Captured from main at 491682c8e5 before the B1 prompt refactor.
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8')) as GoldenFixture;
const representativeCases = [
  'preset/openrouter/ui/user-padded/style-padded/guidance-padded/both',
  'full/anthropic/ui/user-padded/style-padded/guidance-padded/both',
];

const authByProvider = {
  anthropic: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' },
  openrouter: {
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:4567',
    ANTHROPIC_AUTH_TOKEN: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  },
} satisfies Record<string, AuthEnv>;

function textVariants(padded: string) {
  return { absent: undefined, blank: ' \t\n ', padded };
}

const userPrompts = textVariants(' \tUser instructions — café\n ');
const styles = textVariants('\n Style body — blå \t');
const guidance = textVariants('\t Workspace guidance — 東京 \n ');
const memory = {
  empty: ['', ''],
  'session-only': [' Session-start memory — ä\n', ''],
  'corpus-only': ['', '\tCorpus memory — 文 '],
  both: [' Session-start memory — ä\n', '\tCorpus memory — 文 '],
} as const;

interface PromptCase {
  id: string;
  route: 'preset' | 'full';
  provider: keyof typeof authByProvider;
  ui: boolean;
  user: keyof typeof userPrompts;
  style: keyof typeof styles;
  guidance: keyof typeof guidance;
  memory: keyof typeof memory;
  enhanced?: boolean;
  corpusConfigured?: boolean;
}

function matrixCases(
  route: PromptCase['route'],
  providers: PromptCase['provider'][],
  guidanceVariants: PromptCase['guidance'][],
): PromptCase[] {
  const cases: PromptCase[] = [];
  for (const provider of providers) {
    for (const ui of [false, true]) {
      for (const user of ['absent', 'blank', 'padded'] as const) {
        for (const style of ['absent', 'blank', 'padded'] as const) {
          for (const guidance of guidanceVariants) {
            for (const memory of [
              'empty',
              'session-only',
              'corpus-only',
              'both',
            ] as const) {
              cases.push({
                id: `${route}/${provider}/${ui ? 'ui' : 'no-ui'}/user-${user}/style-${style}/guidance-${guidance}/${memory}`,
                route,
                provider,
                ui,
                user,
                style,
                guidance,
                memory,
              });
            }
          }
        }
      }
    }
  }
  return cases;
}

const extraCases: PromptCase[] = [
  {
    id: 'preset/enhanced-without-guidance',
    route: 'preset',
    provider: 'anthropic',
    ui: false,
    user: 'absent',
    style: 'absent',
    guidance: 'absent',
    memory: 'empty',
    enhanced: true,
  },
  {
    id: 'preset/enhanced-with-blank-guidance',
    route: 'preset',
    provider: 'anthropic',
    ui: true,
    user: 'blank',
    style: 'blank',
    guidance: 'blank',
    memory: 'both',
    enhanced: true,
  },
  {
    id: 'preset/enhanced-via-third-party-proxy',
    route: 'preset',
    provider: 'openrouter',
    ui: true,
    user: 'padded',
    style: 'padded',
    guidance: 'padded',
    memory: 'both',
    enhanced: true,
  },
  ...(['preset', 'full'] as const).map((route): PromptCase => ({
    id: `${route}/corpus-name-absent`,
    route,
    provider: 'anthropic',
    ui: false,
    user: 'absent',
    style: 'absent',
    guidance: 'padded',
    memory: 'both',
    corpusConfigured: false,
  })),
];

function makeBuilder(
  authEnv: AuthEnv,
  [sessionStart, corpus]: readonly [string, string],
) {
  const injector = {
    buildBlock: jest.fn().mockResolvedValue(''),
    buildSessionStartBlock: jest.fn().mockResolvedValue(sessionStart),
    buildCorpusBlock: jest.fn().mockResolvedValue(corpus),
  };
  const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = new ctor(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    },
    noopHooks, // subagent
    {
      getConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, contextTokenThreshold: null }),
    },
    noopHooks, // compaction
    noopHooks, // worktree
    fakeProviderEnvResolver(authEnv),
    {
      resolveModelId: jest.fn((model: string) => model),
      hasCachedModels: jest.fn().mockReturnValue(false),
    },
    injector,
    noopHooks, // post tool use
    noopHooks, // user prompt submit
    noopHooks, // user prompt expansion
    noopHooks, // stop
    noopHooks, // stop failure
    noopHooks, // session end
    noopHooks, // tool failure
    noopHooks, // session start
    noopHooks, // subagent stop
    noopHooks, // teammate lifecycle
    undefined, // code symbol injector
    undefined, // MCP status callback
    undefined, // MCP backoff
    undefined, // workspace provider
    'electron',
  );
  return { builder, injector };
}

describe('SdkQueryOptionsBuilder Claude system prompt golden baseline', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date(2026, 0, 17, 12) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const cases = [
    ...matrixCases(
      'preset',
      ['anthropic', 'openrouter'],
      ['absent', 'blank', 'padded'],
    ),
    ...matrixCases('full', ['anthropic'], ['padded']),
    ...extraCases,
  ];

  it.each(cases)(
    '$id preserves the query system prompt bytes',
    async (testCase) => {
      const {
        route,
        provider,
        ui,
        user,
        style,
        enhanced,
        corpusConfigured = true,
      } = testCase;
      const { builder, injector } = makeBuilder(
        authByProvider[provider],
        memory[testCase.memory],
      );
      const input: QueryOptionsInput = {
        userMessageStream: (async function* () {
          /* Empty fixture stream. */
        })(),
        abortController: new AbortController(),
        mcpServerRunning: false,
        sessionConfig: {
          projectPath: WORKSPACE,
          tabId: 'claude-golden-tab',
          model:
            provider === 'anthropic' ? 'claude-sonnet-4' : 'qwen/qwen3-coder',
          preset: route === 'full' || enhanced ? 'enhanced' : undefined,
          ptahUiFence: ui,
          systemPrompt: userPrompts[user],
          outputStyleBody: styles[style],
          corpusName: corpusConfigured ? ' golden-corpus ' : undefined,
        },
        enhancedPromptsContent: guidance[testCase.guidance],
      };

      const {
        options: { systemPrompt },
      } = await builder.build(input);

      if (route === 'preset') {
        expect(systemPrompt).toEqual({
          type: 'preset',
          preset: 'claude_code',
          append: expect.any(String),
        });
      } else {
        expect(Array.isArray(systemPrompt)).toBe(true);
        expect(systemPrompt).toContain("Today's date: 2026-01-17");
      }
      expect(injector.buildSessionStartBlock).toHaveBeenCalledTimes(1);
      expect(injector.buildSessionStartBlock).toHaveBeenCalledWith(WORKSPACE);
      if (corpusConfigured) {
        expect(injector.buildCorpusBlock).toHaveBeenCalledTimes(1);
        expect(injector.buildCorpusBlock).toHaveBeenCalledWith('golden-corpus');
      } else {
        expect(injector.buildCorpusBlock).not.toHaveBeenCalled();
      }

      // Serialize the SDK value as-is to retain array boundaries and every
      // character of prompt text, including tabs, newlines and padding.
      const serialized = JSON.stringify(systemPrompt);
      const digest = createHash('sha256')
        .update(serialized, 'utf8')
        .digest('hex');
      if (representativeCases.includes(testCase.id)) {
        expect(serialized).toBe(
          JSON.stringify(fixture.representativePayloads[testCase.id]),
        );
      }
      expect(digest).toBe(fixture.sha256[testCase.id]);
    },
  );
});
