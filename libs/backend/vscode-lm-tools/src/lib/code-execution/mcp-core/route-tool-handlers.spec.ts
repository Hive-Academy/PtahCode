import 'reflect-metadata';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  DecisionBriefSchema,
  DecisionGuard,
  RouteDecideArgsSchema,
  ROUTE_DEADLINE_MS,
  RouteDecideService,
  RouteDecideWireSchema,
  toPreflightWire,
  type DecisionBrief,
  type DecisionModelConfig,
  type RouteCandidateSource,
  type RouteDecideOutput,
  type RouteDecideResult,
} from '@ptah-extension/lane-routing';
import { referenceRouteBrief } from '@ptah-extension/lane-routing/testing';
import type { CliDetectionResult, RoutingRule } from '@ptah-extension/shared';
import {
  countTokens,
  countTokensPiecewise,
} from '@ptah-extension/tool-output-reducers';
import {
  applyToolResultBudget,
  getToolResultBudget,
  ROUTE_DECIDE_RESULT_BUDGET,
} from './tool-result-budget';
import {
  ROUTING_UNAVAILABLE_MESSAGE,
  RoutingUnavailableError,
  buildRouteNamespace,
  type RouteNamespace,
} from '../namespace-builders/route-namespace.builder';
import { buildRouteDecideTool } from './route-tools';
import {
  handleRouteToolCall,
  routeFailureText,
  type RouteToolLogger,
} from './route-tool-handlers';

const RESULT: RouteDecideResult = {
  stage: 'pre-flight',
  taskType: {
    value: null,
    source: 'skill-table',
    confidence: null,
    fallbackCause: null,
    modelProposal: null,
  },
  depth: {
    value: null,
    source: 'skill-table',
    confidence: null,
    fallbackCause: null,
    modelProposal: null,
  },
  overallConfidence: null,
  reasons: [],
  usage: {
    requests: 0,
    inputTokens: null,
    outputTokens: null,
    costUsd: null,
  },
};

function logger(): RouteToolLogger & { warn: jest.Mock } {
  return { warn: jest.fn() };
}

function route(
  decide: RouteNamespace['decide'] = jest.fn().mockResolvedValue(RESULT),
): RouteNamespace & { decide: jest.Mock } {
  const mock = jest.fn(decide);
  return { decide: mock };
}

describe('handleRouteToolCall', () => {
  it('names the invalid field and does not call the service', async () => {
    const log = logger();
    const api = route();

    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'x', extra: true },
      api,
      log,
    );

    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('extra');
    expect(reply.text).toContain('ptah_route_decide');
    expect(api.decide).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('names a missing field at the root when the argument is not an object', async () => {
    const api = route();
    const reply = await handleRouteToolCall(null, api, logger());
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('(root)');
    expect(api.decide).not.toHaveBeenCalled();
  });

  it('names a duplicate phase id and does not call the service', async () => {
    const api = route();
    const reply = await handleRouteToolCall(
      {
        stage: 'gate-0.1',
        request: 'staff it',
        taskType: 'FEATURE',
        depth: 'Full',
        phases: [
          { id: 'build', kind: 'implement' },
          { id: 'build', kind: 'review' },
        ],
      },
      api,
      logger(),
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('phases.1.id');
    expect(api.decide).not.toHaveBeenCalled();
  });

  it('passes the parsed arguments through and returns the result JSON', async () => {
    const api = route();
    const started = performance.now();
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: '  ship the parser  ' },
      api,
      logger(),
    );
    expect(reply).toEqual({ isError: false, text: JSON.stringify(RESULT) });
    expect(api.decide).toHaveBeenCalledTimes(1);
    expect(api.decide).toHaveBeenCalledWith({
      stage: 'pre-flight',
      request: 'ship the parser',
    }, { deadlineAtMs: expect.any(Number) });
    expect(api.decide.mock.calls[0]?.[1].deadlineAtMs).toBeGreaterThanOrEqual(started + 4000);
    expect(api.decide.mock.calls[0]?.[1].deadlineAtMs).toBeLessThanOrEqual(performance.now() + 4000);
  });

  const cachedSessionKey = 'private-session-key';
  const cachedResult: RouteDecideResult = {
    ...RESULT,
    reasons: ['reused host pre-flight result'],
  };
  const freshResult: RouteDecideResult = {
    ...RESULT,
    usage: { ...RESULT.usage, requests: 1 },
  };

  function routeWithSessionAwareService() {
    const decide = jest.fn(
      async (
        _args: unknown,
        _source: unknown,
        context?: { readonly sessionKey?: string },
      ): Promise<RouteDecideResult> =>
        context?.sessionKey === cachedSessionKey ? cachedResult : freshResult,
    );
    const namespace = buildRouteNamespace({ hasIDECapabilities: false,
      agent: {
        list: jest.fn(),
        limits: jest.fn(),
        listRoles: jest.fn(),
      },
      container: {
        isRegistered: () => true,
        resolve: jest.fn().mockReturnValue({ decide }),
      },
    });
    return { namespace, decide };
  }

  it('forwards a matching session key for host pre-flight reuse without exposing it', async () => {
    const { namespace, decide } = routeWithSessionAwareService();
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'ship the parser' },
      namespace,
      logger(),
      { sessionKey: cachedSessionKey },
    );

    expect(decide).toHaveBeenCalledWith(
      { stage: 'pre-flight', request: 'ship the parser' },
      expect.anything(),
      { sessionKey: cachedSessionKey, deadlineAtMs: expect.any(Number) },
    );
    expect(reply).toEqual({
      isError: false,
      text: JSON.stringify(cachedResult),
    });
    expect(reply.text).not.toContain(cachedSessionKey);
  });

  it('forwards a different session key and returns the fresh pre-flight result', async () => {
    const { namespace, decide } = routeWithSessionAwareService();
    const sessionKey = 'other-private-session-key';
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'ship the parser' },
      namespace,
      logger(),
      { sessionKey },
    );

    expect(decide).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      sessionKey,
      deadlineAtMs: expect.any(Number),
    });
    expect(reply).toEqual({
      isError: false,
      text: JSON.stringify(freshResult),
    });
    expect(reply.text).not.toContain(sessionKey);
  });

  it('forwards a deadline without a session key', async () => {
    const { namespace, decide } = routeWithSessionAwareService();
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'ship the parser' },
      namespace,
      logger(),
    );

    expect(decide).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      { deadlineAtMs: expect.any(Number) },
    );
    expect(reply).toEqual({
      isError: false,
      text: JSON.stringify(freshResult),
    });
  });

  const hundredPhases = Array.from({ length: 100 }, (_, index) => ({
    id: `phase-${index}`,
    kind: 'implement' as const,
  }));

  const MAX_CHARS = ROUTE_DECIDE_RESULT_BUDGET.chars;
  const MAX_TOKENS = ROUTE_DECIDE_RESULT_BUDGET.tokens;
  const BRIEF = referenceRouteBrief();

  const CLIS = ['codex', 'grok', 'gemini', 'copilot', 'ptah-cli'];

  /**
   * Text as `compile-reasons` writes it: scores, ranks and quota numbers
   * that differ per entry. Such text is token-dense (about 2.4 chars/token),
   * far denser than the 4 chars/token a char-derived budget assumes.
   */
  function scoredReason(phase: number, length: number): string {
    let text = '';
    let k = phase * 31 + 7;
    while (text.length < length) {
      text += `${CLIS[k % CLIS.length]} ${(k * 37) % 100}/${(k * 11) % 97}=0.${(k * 7919) % 1000}; `;
      k++;
    }
    return text.slice(0, length);
  }

  /**
   * A brief whose cards carry nothing rung (b) can cut, padded with
   * token-dense `decidedBy.asked` entries of `length` characters each.
   */
  function denseBrief(length: number): DecisionBrief {
    const card = BRIEF.phases.find((entry) => entry.status === 'chosen');
    if (card === undefined) throw new Error('reference brief has no chosen card');
    return {
      ...BRIEF,
      phases: [{ ...card, fallbacks: [], warnings: [] }],
      decidedBy: {
        ...BRIEF.decidedBy,
        asked: Array.from({ length: 200 }, (_, index) => scoredReason(index, length)),
      },
    };
  }

  /** The longest padding whose serialized brief stays within `limit` by `measure`. */
  function longestWithin(measure: (text: string) => number, limit: number): number {
    let low = 0;
    let high = 400;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (measure(JSON.stringify(denseBrief(mid))) <= limit) low = mid;
      else high = mid - 1;
    }
    return low;
  }

  function callWith(result: RouteDecideOutput) {
    return handleRouteToolCall(
      {
        stage: 'gate-0.1',
        request: 'staff the implementation',
        taskType: 'FEATURE',
        depth: 'Full',
        phases: hundredPhases,
      },
      route(jest.fn().mockResolvedValue(result)),
      logger(),
    );
  }

  it('returns a fitting brief whole', async () => {
    const reply = await callWith(BRIEF);
    expect(reply).toEqual({ isError: false, text: JSON.stringify(BRIEF) });
  });

  // The namespace projects pre-flight (route-namespace.builder.spec.ts); the
  // handler returns that wire unchanged.
  it('returns pre-flight with decoded proposals and never the option label (R18.1)', async () => {
    const proposal = { option: 'o3', value: 'BUGFIX', confidence: 0.91, threshold: 0.7 };
    if (RESULT.stage !== 'pre-flight') throw new Error('pre-flight fixture expected');
    const result = {
      ...RESULT,
      taskType: { ...RESULT.taskType, modelProposal: proposal },
    };
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'fix the parser' },
      route(jest.fn().mockResolvedValue(toPreflightWire(result))),
      logger(),
    );

    expect(reply.isError).toBe(false);
    const parsed = RouteDecideWireSchema.parse(JSON.parse(reply.text));
    if (parsed.stage !== 'pre-flight') throw new Error('pre-flight expected');
    expect(parsed.taskType.modelProposal).toEqual({ value: 'BUGFIX', confidence: 0.91, threshold: 0.7 });
    expect(reply.text).not.toContain('"option"');
  });

  it.each([
    [{ stage: 'pre-flight', request: 'x', detail: 'brief' }, 'detail'],
    [{ stage: 'gate-0.1', request: 'x', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement' }], detail: 'full' }, 'detail'],
  ])('rejects an invalid detail naming the allowed values and stage (R1.3)', async (args, field) => {
    const api = route();
    const reply = await handleRouteToolCall(args, api, logger());
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain(field);
    expect(reply.text).toMatch(/brief/);
    expect(reply.text).toMatch(/trace/);
    expect(api.decide).not.toHaveBeenCalled();
  });

  it('passes detail trace through to the service', async () => {
    const api = route(jest.fn().mockResolvedValue(BRIEF));
    await handleRouteToolCall({
      stage: 'gate-0.1', request: 'staff it', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement' }], detail: 'trace',
    }, api, logger());
    expect(api.decide.mock.calls[0]?.[0]).toMatchObject({ detail: 'trace' });
  });

  it('forwards the gate deadline', async () => {
    const api = route(jest.fn().mockResolvedValue(BRIEF));
    const started = performance.now();
    await handleRouteToolCall({
      stage: 'gate-0.1', request: 'staff it', taskType: 'FEATURE', depth: 'Full', phases: hundredPhases,
    }, api, logger(), { sessionKey: 'gate-session' });
    expect(api.decide).toHaveBeenCalledWith(expect.anything(), {
      sessionKey: 'gate-session', deadlineAtMs: expect.any(Number),
    });
    expect(api.decide.mock.calls[0]?.[1].deadlineAtMs).toBeGreaterThanOrEqual(started + ROUTE_DEADLINE_MS['gate-0.1']);
    expect(api.decide.mock.calls[0]?.[1].deadlineAtMs).toBeLessThanOrEqual(performance.now() + ROUTE_DEADLINE_MS['gate-0.1']);
  });

  describe('token-dense results (P6 re-review N-1)', () => {
    let spoolRoot: string;

    beforeAll(() => {
      spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'route-budget-'));
    });

    afterAll(() => {
      fs.rmSync(spoolRoot, { recursive: true, force: true });
    });

    it('returns a token-dense brief whole on success and through the tool budget', async () => {
      const result = denseBrief(longestWithin(countTokens, MAX_TOKENS));
      const text = JSON.stringify(result);
      expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
      // Over a 4 chars/token budget (16,000 tokens), within the route budget.
      expect(countTokens(text)).toBeGreaterThan(MAX_CHARS / 4);
      expect(countTokens(text)).toBeLessThanOrEqual(MAX_TOKENS);

      const reply = await callWith(result);
      expect(reply).toEqual({ isError: false, text });

      expect(getToolResultBudget('ptah_route_decide')).toBe(
        ROUTE_DECIDE_RESULT_BUDGET,
      );
      const budgeted = await applyToolResultBudget({
        text: reply.text,
        toolName: 'ptah_route_decide',
        requestId: 'route-n1',
        spoolRoot,
      });
      expect(budgeted.truncated).toBe(false);
      expect(budgeted.reduced).toBe(false);
      expect(budgeted.text).toBe(text);
      expect(JSON.parse(budgeted.text)).toEqual(result);
    });

    it('returns a tool error for a brief under the char limit but over the token limit', async () => {
      const result = denseBrief(longestWithin((text) => text.length, MAX_CHARS));
      const text = JSON.stringify(result);
      expect(text.length).toBeLessThanOrEqual(MAX_CHARS);
      expect(countTokens(text)).toBeGreaterThan(MAX_TOKENS);

      const reply = await callWith(result);
      expect(reply).toEqual({
        isError: true,
        text: `ptah_route_decide failed: result exceeds the ${MAX_CHARS}-character / ${MAX_TOKENS}-token tool limit`,
      });
    });

    it('returns a non-error result under countTokensPiecewise for ten distinct rules with 32 unknown 200-char exclude selectors each', async () => {
      const phases = Array.from({ length: 10 }, (_, idx) => ({
        id: `phase-${idx}`,
        kind: 'implement' as const,
        role: `custom-role-${idx}`,
      }));
      const rules: RoutingRule[] = Array.from({ length: 10 }, (_, idx) => ({
        id: `rule-${idx}`,
        match: { role: `custom-role-${idx}` },
        set: {
          exclude: Array.from({ length: 32 }, (_, selIdx) =>
            `unknown/rule_${idx}:sel_${selIdx}_${idx * 37 + selIdx}_${'x9/a7='.repeat(30)}`.slice(
              0,
              200,
            ),
          ),
        },
      }));
      const cliRows: CliDetectionResult[] = [
        { cli: 'codex', installed: true, messagingMode: 'none' },
        { cli: 'grok', installed: true, messagingMode: 'none' },
        { cli: 'opencode', installed: true, messagingMode: 'none' },
        { cli: 'cursor', installed: true, messagingMode: 'none' },
        { cli: 'copilot', installed: true, messagingMode: 'none' },
        { cli: 'claude', installed: true, messagingMode: 'none' },
      ];
      const source: RouteCandidateSource = {
        rows: async () => cliRows,
        limits: async () => new Map(),
        roles: async () => [],
      };
      const service = new RouteDecideService({
        guard: new DecisionGuard({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }, {
          fetch: () => Promise.reject(new Error('unexpected guard probe')),
        }),
        config: {
          getSelection: () => ({ kind: 'unset' as const }),
        } as unknown as DecisionModelConfig,
        routingRulesSetting: {
          read: () => ({ rules, diagnostics: [] }),
        },
        rotationSetting: { isEnabled: () => false },
        matrix: {
          load: async () => ({
            outcomeFigures: () => null,
            reasons: [],
            resolve: (family, model, taskKind) => ({
              family,
              model,
              profileModel: '*',
              taskKind,
              layers: {},
              cell: { kind: 'unknown' as const },
              score: 50,
              noProfile: true,
            }),
          }),
        },
        rotation: {
          load: () => ({ state: { version: 1, entries: [] }, reason: null }),
          save: async () => ({ persisted: true }),
        },
        logger: {
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        },
      });

      const reply = await handleRouteToolCall(
        {
          stage: 'gate-0.1',
          request: 'Implement ten phases with dense rule exclude diagnostics',
          taskType: 'FEATURE',
          depth: 'Full',
          phases,
          detail: 'trace',
        },
        // The namespace projects pre-flight to wire; a gate result is already wire.
        route(async (parsed, context) => {
          const decided = await service.decide(parsed, source, context);
          return decided.stage === 'pre-flight' ? toPreflightWire(decided) : decided;
        }),
        logger(),
      );

      expect(reply.isError).toBe(false);
      expect(reply.text.length).toBeLessThanOrEqual(MAX_CHARS);
      expect(countTokensPiecewise(reply.text, MAX_TOKENS)).toBeLessThanOrEqual(
        MAX_TOKENS,
      );
      const parsed = DecisionBriefSchema.parse(JSON.parse(reply.text));
      expect(parsed.phases).toHaveLength(10);
      expect(parsed.reasons?.[parsed.reasons.length - 1]).toMatch(
        /^and \d+ more diagnostic entries omitted$/,
      );
      expect(reply.text).not.toContain(rules[0].set.exclude?.[0] ?? '');
    });
  });

  it('documents detail once in the flattened input schema and the description (R20.2)', () => {
    const tool = buildRouteDecideTool();
    const properties = tool.inputSchema.properties as Record<string, { enum?: unknown }>;
    expect(properties['detail']?.enum).toEqual(['brief', 'trace']);
    expect(tool.inputSchema.required).not.toContain('detail');
    expect(tool.description).toContain('Decision Brief');
    expect(tool.description).toContain('detail "trace"');
    expect(tool.description).not.toContain('modelTier');
    expect(RouteDecideArgsSchema.safeParse({
      stage: 'gate-0.1', request: 'x', taskType: 'FEATURE', depth: 'Full',
      phases: [{ id: 'build', kind: 'implement' }], detail: 'trace',
    }).success).toBe(true);
  });

  it('returns the F9 sentence when routing is not registered', async () => {
    const log = logger();
    const api = route(() => Promise.reject(new RoutingUnavailableError()));
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'ship the parser' },
      api,
      log,
    );
    expect(reply).toEqual({
      isError: true,
      text: ROUTING_UNAVAILABLE_MESSAGE,
    });
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(String(log.warn.mock.calls[0]?.[0])).toContain(
      ROUTING_UNAVAILABLE_MESSAGE,
    );
  });

  it('redacts a thrown secret and still returns a tool error', async () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const api = route(() =>
      Promise.reject(new Error(`auth failed for ${secret}`)),
    );
    const reply = await handleRouteToolCall(
      { stage: 'pre-flight', request: 'ship the parser' },
      api,
      logger(),
    );
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('[REDACTED]');
    expect(reply.text).not.toContain(secret);
    expect(reply.text.startsWith('ptah_route_decide failed:')).toBe(true);
  });
});

describe('routeFailureText', () => {
  it('keeps the F9 sentence and redacts a bearer token', () => {
    expect(routeFailureText(new Error(ROUTING_UNAVAILABLE_MESSAGE))).toBe(
      ROUTING_UNAVAILABLE_MESSAGE,
    );
    const text = routeFailureText(
      new Error('denied Bearer super-secret-token-value'),
    );
    expect(text).not.toContain('super-secret-token-value');
    expect(text).toContain('[REDACTED]');
  });

  it('keeps a field-named service error', () => {
    const message =
      'route decide result failed schema at roster.0.model: invalid';
    expect(routeFailureText(new Error(message))).toBe(
      `ptah_route_decide failed: ${message}`,
    );
  });
});
