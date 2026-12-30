import 'reflect-metadata';
import { fakeProviderEnvResolver } from '../auth/testing/fake-provider-env-resolver';

import type { AISessionConfig, AuthEnv } from '@ptah-extension/shared';
import type { HostKind } from '@ptah-extension/platform-core';
import {
  PTAH_UI_HINT,
  VISUAL_REPORTS_TEXT,
  VISUAL_REPORTS_TEXT_CODEX,
} from '../prompt-harness';
import {
  assembleSystemPrompt,
  SdkQueryOptionsBuilder,
} from './sdk-query-options-builder';

/**
 * The "Visual reports" switch in the Claude builder (TASK_2026_2652): the text
 * follows the ptah-ui hint on both prompt routes only when the gate is true.
 */
interface BuilderWithSystemPrompt {
  buildSystemPrompt(
    sessionConfig: AISessionConfig | undefined,
    enhancedPromptsContent: string | undefined,
    mcpServerRunning: boolean,
    cwd: string | undefined,
    authEnv: AuthEnv,
    resolvedModel?: string,
    fullPrompt?: { outputStyleBody?: string },
    lengths?: Record<string, number>,
  ): Promise<{ append?: string } | string[]>;
}

function makeBuilder(hostKind?: HostKind): BuilderWithSystemPrompt {
  const noopHooks = { createHooks: jest.fn().mockReturnValue({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = new ctor(
    { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    {
      createCallback: jest.fn().mockReturnValue(() => ({ behavior: 'allow' })),
    },
    noopHooks,
    { getConfig: jest.fn().mockReturnValue({ enabled: true }) },
    noopHooks,
    noopHooks,
    fakeProviderEnvResolver({}),
    {
      resolveModelId: jest.fn(),
      hasCachedModels: jest.fn(),
      getSupportedModels: jest.fn(),
    },
    {
      buildBlock: jest.fn().mockResolvedValue(''),
      buildSessionStartBlock: jest.fn().mockResolvedValue(''),
      buildCorpusBlock: jest.fn().mockResolvedValue(''),
    },
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    noopHooks,
    undefined,
    undefined,
    undefined,
    undefined,
    hostKind,
  );
  return builder as unknown as BuilderWithSystemPrompt;
}

type Route = 'append' | 'full';

async function promptFor(
  route: Route,
  hostKind: HostKind | undefined,
  sessionConfig: Partial<AISessionConfig>,
  lengths: Record<string, number> = {},
): Promise<string> {
  const result = await makeBuilder(hostKind).buildSystemPrompt(
    sessionConfig as AISessionConfig,
    undefined,
    true,
    undefined,
    {},
    undefined,
    route === 'full' ? {} : undefined,
    lengths,
  );
  return Array.isArray(result) ? result.join('\n\n') : (result.append ?? '');
}

const ON = { enabled: true, selectedStyleName: null } as const;
const USER_CHAT: Partial<AISessionConfig> = {
  mcpToolProfile: 'coding',
  ptahUiFence: true,
  answerAudience: 'user',
  visualReports: ON,
};

describe.each<Route>(['append', 'full'])(
  'SdkQueryOptionsBuilder visual reports switch (%s route)',
  (route) => {
    it('appends the text right after the hint for a user chat with the switch on', async () => {
      const prompt = await promptFor(route, 'electron', USER_CHAT);
      expect(prompt).toContain(`${PTAH_UI_HINT}\n\n${VISUAL_REPORTS_TEXT}`);
      expect(prompt.split(VISUAL_REPORTS_TEXT)).toHaveLength(2);
      expect(prompt).not.toContain(VISUAL_REPORTS_TEXT_CODEX);
    });

    it('counts the text in ui_chars', async () => {
      const on: Record<string, number> = {};
      const off: Record<string, number> = {};
      await promptFor(route, 'electron', USER_CHAT, on);
      await promptFor(
        route,
        'electron',
        {
          ...USER_CHAT,
          visualReports: { enabled: false, selectedStyleName: null },
        },
        off,
      );
      expect(off['ui_chars']).toBe(PTAH_UI_HINT.length);
      expect(on['ui_chars']).toBe(
        PTAH_UI_HINT.length + VISUAL_REPORTS_TEXT.length,
      );
    });

    it.each<[string, HostKind | undefined, Partial<AISessionConfig>]>([
      [
        'answerAudience absent',
        'electron',
        { ...USER_CHAT, answerAudience: undefined },
      ],
      [
        'answerAudience agent',
        'electron',
        { ...USER_CHAT, answerAudience: 'agent' },
      ],
      [
        'the switch off',
        'electron',
        {
          ...USER_CHAT,
          visualReports: { enabled: false, selectedStyleName: null },
        },
      ],
      [
        'no switch snapshot',
        'electron',
        { ...USER_CHAT, visualReports: undefined },
      ],
      ['a vscode host', 'vscode', USER_CHAT],
      ['an unknown host', undefined, USER_CHAT],
      [
        'the apps profile',
        'electron',
        { ...USER_CHAT, mcpToolProfile: 'apps' },
      ],
      ['no ptah-ui fence', 'electron', { ...USER_CHAT, ptahUiFence: false }],
      [
        'the "Visual Reports" style selected',
        'electron',
        {
          ...USER_CHAT,
          visualReports: { enabled: true, selectedStyleName: 'Visual Reports' },
        },
      ],
    ])('adds no text with %s', async (_label, hostKind, config) => {
      const prompt = await promptFor(route, hostKind, config);
      expect(prompt).not.toContain(VISUAL_REPORTS_TEXT);
      expect(prompt).not.toContain('# Visual reports');
    });
  },
);

describe('assembleSystemPrompt visual reports input', () => {
  const base = {
    providerId: null,
    resolvedModel: undefined,
    mcpServerRunning: true,
  };

  it('omits the text when the caller leaves visualReports unset (lane callers)', () => {
    const { content } = assembleSystemPrompt({ ...base, ptahUiHint: true });
    expect(content).toContain(PTAH_UI_HINT);
    expect(content).not.toContain(VISUAL_REPORTS_TEXT);
  });

  it('places the text right after the hint when the caller passes true', () => {
    const lengths: Record<string, number> = {};
    const { content } = assembleSystemPrompt(
      {
        ...base,
        ptahUiHint: true,
        visualReports: true,
        userSystemPrompt: 'Spec prompt.',
      },
      lengths as never,
    );
    expect(content).toContain(
      `${PTAH_UI_HINT}\n\n${VISUAL_REPORTS_TEXT}\n\nSpec prompt.`,
    );
    expect(lengths['ui_chars']).toBe(
      PTAH_UI_HINT.length + VISUAL_REPORTS_TEXT.length,
    );
  });
});
