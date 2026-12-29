import 'reflect-metadata';
import {
  FIRST_CALL_FIELDS,
  type FirstCallMetrics,
} from '@ptah-extension/platform-core';
import { fakeProviderEnvResolver } from '../../auth/testing/fake-provider-env-resolver';
import type { SDKMessage } from '../../types/sdk-types/claude-sdk.types';
import {
  SdkQueryOptionsBuilder,
  withPhaseDelivery,
  type QueryOptionsInput,
} from '../sdk-query-options-builder';
import { emptySections, FirstCallMetricsTap } from './first-call-metrics';

const logger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};

async function build(full: boolean, extra: Record<string, unknown> = {}) {
  const hooks = { createHooks: () => ({}) };
  const ctor = SdkQueryOptionsBuilder as unknown as new (
    ...args: unknown[]
  ) => SdkQueryOptionsBuilder;
  const builder = new ctor(
    logger,
    { createCallback: () => () => ({ behavior: 'allow' }) },
    hooks,
    { getConfig: () => ({ enabled: true, contextTokenThreshold: null }) },
    hooks,
    hooks,
    fakeProviderEnvResolver({
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
    }),
    { resolveModelId: (model: string) => model, hasCachedModels: () => false },
    {
      buildBlock: async () => 'secret-recall',
      buildSessionStartBlock: async () => 'secret-memory',
      buildCorpusBlock: async () => 'secret-corpus',
    },
    ...Array(10).fill(hooks),
    { buildBlock: async () => 'secret-symbol' },
    undefined,
    undefined,
    undefined,
    'electron',
  );
  return builder.build({
    userMessageStream: (async function* () {
      /* Empty input. */
    })(),
    abortController: new AbortController(),
    mcpServerRunning: false,
    initialUserQuery: 'secret-query',
    sessionConfig: {
      projectPath: '/secret-path',
      tabId: 'secret-tab',
      model: 'claude-sonnet-4',
      preset: full ? 'enhanced' : undefined,
      systemPrompt: 'secret-prompt😀',
      outputStyleBody: 'secret-style',
      corpusName: 'secret-name',
      ...extra,
    },
    enhancedPromptsContent: 'secret-guidance',
  });
}

function assistant(
  usage?: unknown,
  overrides: Record<string, unknown> = {},
): SDKMessage {
  return {
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      usage,
      content: [
        {
          text: 'secret-output',
          input: 'secret-argument',
          schema: 'secret-schema',
        },
      ],
    },
    ...overrides,
  } as unknown as SDKMessage;
}

afterEach(() => jest.restoreAllMocks());

it('stores only numeric first-call fields and never logs or uploads', async () => {
  const upload = jest
    .spyOn(globalThis, 'fetch')
    .mockRejectedValue(new Error('unexpected upload'));
  const consoles = (['info', 'warn', 'error', 'log', 'debug'] as const).map(
    (key) => jest.spyOn(console, key).mockImplementation(() => undefined),
  );
  const { options, firstCallSections } = await build(false);
  expect(options).not.toHaveProperty('firstCallSections');
  expect(firstCallSections).toMatchObject({
    user_system_chars: 'secret-prompt😀'.length,
    style_chars: 'secret-style'.length,
    guidance_chars: 'secret-guidance'.length,
    memory_snapshot_chars: 'secret-memory'.length,
    named_corpus_chars: 'secret-corpus'.length,
    recall_chars: 'secret-recall'.length,
    symbols_chars: 'secret-symbol'.length,
    sdk_preset_chars: null,
  });
  const preset = options.systemPrompt;
  if (
    !preset ||
    typeof preset !== 'object' ||
    Array.isArray(preset) ||
    preset.type !== 'preset'
  ) {
    throw new Error('Expected preset');
  }
  expect(firstCallSections?.host_system_chars).toBe(preset.append?.length);
  for (const spy of Object.values(logger)) {
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(
      /System prompt assembled|_chars|PromptsLength|BlockLength|AppendLength/,
    );
    spy.mockClear();
  }

  const recordFirstCall = jest
    .fn<Promise<void>, [FirstCallMetrics]>()
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => {
      throw new Error('secret-sync');
    })
    .mockRejectedValueOnce(new Error('secret-async'));
  const message = assistant({
    input_tokens: 123456,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 345678,
    output_tokens: 987654,
  });
  for (let i = 0; i < 3; i++) {
    const tap = new FirstCallMetricsTap({ recordFirstCall });
    tap.observe(message, firstCallSections);
    tap.observe(assistant({ input_tokens: 99 }), firstCallSections);
  }
  await Promise.resolve();
  expect(recordFirstCall).toHaveBeenCalledTimes(3);
  for (const [sample] of recordFirstCall.mock.calls) {
    expect(Object.isFrozen(sample)).toBe(true);
    expect(Object.keys(sample).sort()).toEqual([...FIRST_CALL_FIELDS].sort());
    expect(
      Object.values(sample).every((v) => v === null || Number.isSafeInteger(v)),
    ).toBe(true);
    expect(sample).toMatchObject({
      input_tokens: 123456,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 345678,
    });
    expect(JSON.stringify(sample)).not.toMatch(/secret-|987654/);
  }
  for (const spy of [...Object.values(logger), ...consoles, upload]) {
    expect(spy).not.toHaveBeenCalled();
  }
});

it('measures only materialized phase and skill text', () => {
  const sections = emptySections();
  const phase = { text: 'phase' } as QueryOptionsInput['phase'];
  const delivered = withPhaseDelivery(
    { type: 'preset', preset: 'claude_code', append: 'core' },
    '/workspace',
    phase,
    [
      { name: 'check', text: 'test' },
      { name: 'absent', path: '' },
    ],
    sections,
  );
  expect(delivered).toMatchObject({
    append: 'core\n\nphase\n\nSkill check: test',
  });
  expect(sections.phase_chars).toBe(5);
  expect(sections.skills_chars).toBe('Skill check: test'.length);
});

it('counts full blocks once and separates the preamble from its embedded core', async () => {
  const { options, firstCallSections } = await build(true);
  const blocks = options.systemPrompt;
  if (!Array.isArray(blocks)) throw new Error('Expected full blocks');
  expect(firstCallSections?.host_system_chars).toBe(blocks.join('').length);
  expect(firstCallSections?.full_preamble_chars).toBe(
    blocks[0].length - Number(firstCallSections?.core_chars),
  );
  expect(firstCallSections?.sdk_preset_chars).toBe(0);
});

it('skips replay, errors, subagents, streams and totals and latches even absent or partial usage', () => {
  const sections = emptySections();
  const recordFirstCall = jest.fn().mockResolvedValue(undefined);
  for (const usage of [
    undefined,
    { input_tokens: 4, cache_read_input_tokens: -1 },
  ]) {
    const tap = new FirstCallMetricsTap({ recordFirstCall });
    for (const overrides of [
      { isReplay: true },
      { error: 'billing_error' },
      { message: { model: '<synthetic>' } },
      { parent_tool_use_id: 'child' },
      { type: 'stream_event' },
      { type: 'result' },
    ]) {
      tap.observe(assistant({ input_tokens: 99 }, overrides), sections);
    }
    tap.observe(assistant(usage), sections);
    tap.observe(assistant({ input_tokens: 100 }), sections);
  }
  expect(
    recordFirstCall.mock.calls.map(([sample]) => sample.input_tokens),
  ).toEqual([null, 4]);
  expect(recordFirstCall.mock.calls[1][0].cache_read_input_tokens).toBeNull();
  new FirstCallMetricsTap(null).observe(assistant(), sections);
  new FirstCallMetricsTap({}).observe(assistant(), sections);
});

it('treats the default output style sentinel as no flag style', async () => {
  const named = await build(false, {
    outputStyleName: 'custom-style',
    outputStyleBody: undefined,
  });
  const sentinel = await build(false, {
    outputStyleName: 'default',
    outputStyleBody: undefined,
  });
  expect(named.firstCallSections?.style_chars).toBeNull();
  expect(sentinel.firstCallSections?.style_chars).not.toBeNull();
});
